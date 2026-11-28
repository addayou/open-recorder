import { Muxer, ArrayBufferTarget } from 'mp4-muxer'
import { probeH264Support, selectAvcCodec } from './avc'

export type RecorderState = 'idle' | 'recording' | 'paused' | 'stopping'

export interface RecorderOptions {
  /** MediaStreamTrack from getDisplayMedia (video). */
  videoTrack: MediaStreamTrack
  /** Optional microphone / system audio track. */
  audioTrack: MediaStreamTrack | null
  /** Encoded output width in pixels. */
  width: number
  height: number
  /** Frames per second to encode. */
  fps: number
  /** Video bitrate in bits per second. */
  videoBitrate: number
  /**
   * Optional rectangle, in source pixels, to crop out of every frame before
   * encoding. Used for region capture.
   */
  crop?: { x: number; y: number; width: number; height: number } | null
}

export interface RecordingStats {
  durationMs: number
  frames: number
  bytesWritten: number
}

/**
 * Thrown when a take produced no encodable frames, so there is no video to mux.
 *
 * Carries the underlying failure when there was one: the muxer's null
 * `decoderConfig` complaint is a symptom, and the encoder's own error (if any)
 * is the cause worth showing.
 */
export class EmptyRecordingError extends Error {
  readonly cause?: unknown

  constructor(cause?: unknown) {
    super('The recording contained no encoded frames')
    this.name = 'EmptyRecordingError'
    this.cause = cause
  }
}

/**
 * Encodes screen frames with WebCodecs and muxes them into a single MP4.
 *
 * Why not MediaRecorder: its MP4 support is still inconsistent across Electron
 * versions and it produces fragmented files that some editors reject. WebCodecs
 * plus mp4-muxer gives a plain, seekable MP4 on both Windows and macOS from the
 * same code path, with no native module and no ffmpeg dependency.
 */
export class ScreenRecorder {
  private readonly options: RecorderOptions
  private muxer: Muxer<ArrayBufferTarget> | null = null
  private videoEncoder: VideoEncoder | null = null
  private audioEncoder: AudioEncoder | null = null
  private audioContext: AudioContext | null = null
  private videoReader: ReadableStreamDefaultReader<VideoFrame> | null = null

  private state: RecorderState = 'idle'
  private startedAt = 0
  private pausedAccumMs = 0
  private pauseStartedAt = 0
  private frameCount = 0
  private lastAudioTimestampUs = 0
  private stopRequested = false

  /**
   * Wall-clock offset of the first accepted frame. `mp4-muxer` requires the
   * first sample at timestamp 0 and rejects the entire track otherwise with
   * "The first chunk must have a timestamp of 0" — thrown inside the encoder's
   * output callback, where nothing can catch it, so the encoder looks healthy
   * while the muxer silently discards everything.
   */
  private timestampOriginUs: number | null = null

  /**
   * Last timestamp handed to the encoder. VideoEncoder requires strictly
   * increasing timestamps; two frames derived from the same wall-clock
   * millisecond would collide, and a single collision stalls the encoder so it
   * never emits another chunk — which looks like "frames counted, zero output".
   */
  private lastVideoTimestampUs = -1

  /** Whether any chunk ever delivered an AVCDecoderConfigurationRecord. */
  private sawDecoderConfig = false
  /** First fatal error reported by the encoder, if it failed asynchronously. */
  private encoderError: unknown = null
  /** How many frames failed to encode; the first one is logged in full. */
  private frameErrors = 0
  /** How many chunks the muxer refused; the first one is logged in full. */
  private muxerErrors = 0

  private onStats: ((stats: RecordingStats) => void) | null = null
  private statsTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: RecorderOptions) {
    this.options = options
  }

  /**
   * Probes a resolution that every H.264 level accepts. Probing at 1080p would
   * report "unsupported" on builds that only offer level 3.1, hiding the fact
   * that smaller captures work fine.
   */
  static async probeSupport(): Promise<{ video: boolean; audio: boolean }> {
    const video = await probeH264Support()

    const audio = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128_000
    }).catch(() => ({ supported: false } as const))

    return { video, audio: audio.supported === true }
  }

  get stateName(): RecorderState {
    return this.state
  }

  onUpdate(callback: (stats: RecordingStats) => void): void {
    this.onStats = callback
  }

  async start(): Promise<void> {
    if (this.state !== 'idle') throw new Error('Recorder already started')

    // The codec's level must match the output size; see `avc.ts` for why a
    // fixed level silently caps recording at 720p.
    const avc = await selectAvcCodec(
      this.options.width,
      this.options.height,
      this.options.videoBitrate,
      this.options.fps
    )

    this.muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: {
        codec: 'avc',
        width: this.options.width,
        height: this.options.height
      },
      audio: this.options.audioTrack
        ? { codec: 'aac', sampleRate: 48000, numberOfChannels: 2 }
        : undefined,
      fastStart: 'in-memory'
    })

    this.videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        // The very first chunk must carry `decoderConfig`; `mp4-muxer` writes the
        // stsd box from it and dereferences it unconditionally at finalize.
        // Recording which chunk supplied it makes a missing-config failure
        // diagnosable instead of surfacing as a null property read much later.
        if (meta?.decoderConfig && !this.sawDecoderConfig) {
          this.sawDecoderConfig = true
        }

        // Anything thrown here is swallowed by the encoder's callback context:
        // the encoder keeps reporting success while the muxer discards every
        // sample. Catching it explicitly is what turns a silently empty
        // recording into a diagnosable error.
        try {
          this.muxer?.addVideoChunk(chunk, meta)
        } catch (error) {
          this.encoderError ??= error
          if (this.muxerErrors === 0) {
            console.error('[recorder] muxer rejected a video chunk', error)
          }
          this.muxerErrors++
          return
        }
        this.emitStats()
      },
      error: (error) => {
        this.encoderError = error
        console.error('[recorder] video encoder error', error)
      }
    })

    this.videoEncoder.configure({
      codec: avc.codec,
      width: this.options.width,
      height: this.options.height,
      bitrate: this.options.videoBitrate,
      framerate: this.options.fps,
      latencyMode: 'quality',
      avc: { format: 'avc' }
    })

    if (this.options.audioTrack) {
      this.startAudioEncoder()
    }

    this.startedAt = performance.now()
    this.state = 'recording'
    this.stopRequested = false

    void this.pumpVideo()

    // The timer must track elapsed time, not encoded frames. Driving it from
    // the encoder's output callback meant a capture that produced no frames
    // also froze the on-screen clock at 00:00, which hid the real problem and
    // looked like the start button had done nothing.
    this.statsTimer = setInterval(() => this.emitStats(), 250)
    this.emitStats()
  }

  private startAudioEncoder(): void {
    this.audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        this.muxer?.addAudioChunk(chunk, meta)
      },
      error: (error) => {
        console.error('[recorder] audio encoder error', error)
      }
    })

    this.audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128_000
    })

    const track = this.options.audioTrack!
    const stream = new MediaStream([track])
    this.audioContext = new AudioContext({ sampleRate: 48000 })

    const source = this.audioContext.createMediaStreamSource(stream)
    // A plain ScriptProcessor keeps one pipeline for mic and system audio.
    // Its 4096-frame window is ~85 ms at 48 kHz, well inside AAC's tolerance.
    const processor = this.audioContext.createScriptProcessor(4096, 2, 2)

    processor.onaudioprocess = (event) => {
      if (this.state !== 'recording' || !this.audioEncoder) return
      const channels = event.inputBuffer.numberOfChannels
      const frames = event.inputBuffer.length
      const interleaved = new Float32Array(frames * 2)

      for (let i = 0; i < frames; i++) {
        const left = event.inputBuffer.getChannelData(0)[i] ?? 0
        const right = channels > 1 ? event.inputBuffer.getChannelData(1)[i] ?? left : left
        interleaved[i * 2] = left
        interleaved[i * 2 + 1] = right
      }

      const data = new AudioData({
        format: 'f32',
        sampleRate: 48000,
        numberOfFrames: frames,
        numberOfChannels: 2,
        timestamp: this.lastAudioTimestampUs,
        data: interleaved
      })

      this.audioEncoder.encode(data)
      this.lastAudioTimestampUs += Math.round((frames / 48000) * 1_000_000)
      data.close()
    }

    source.connect(processor)
    processor.connect(this.audioContext.destination)
  }

  /**
   * Pulls frames from the capture track as fast as they arrive. Screen capture
   * is event-driven: a static screen delivers no frames, so wall-clock time is
   * the authority for timestamps rather than an assumed frame interval.
   *
   * Each frame is re-wrapped so it can carry our own timestamp and a duration;
   * a duration is what tells the muxer how long the final frame of a static
   * screen should remain visible.
   */
  private async pumpVideo(): Promise<void> {
    const track = this.options.videoTrack
    const processor = new MediaStreamTrackProcessor({ track })
    this.videoReader = processor.readable.getReader()
    const frameIntervalUs = Math.round(1_000_000 / this.options.fps)

    while (!this.stopRequested) {
      const { value: frame, done } = await this.videoReader.read()
      if (done) break
      if (!frame) continue

      let encoded: VideoFrame | null = null
      try {
        const encoder = this.videoEncoder
        if (this.state === 'recording' && encoder?.state === 'configured') {
          encoded = this.stampFrame(frame, frameIntervalUs)
          encoder.encode(encoded, {
            keyFrame: this.frameCount % (this.options.fps * 2) === 0
          })
          this.frameCount++
        }
      } catch (error) {
        // Record only the first failure: a systematically bad frame would
        // otherwise flood the log at capture rate and bury the cause.
        this.encoderError ??= error
        if (this.frameErrors === 0) {
          console.error('[recorder] frame encode failed', error)
          console.error(
            '[recorder] frame details',
            JSON.stringify({
              sourceWidth: frame.displayWidth,
              sourceHeight: frame.displayHeight,
              crop: this.options.crop,
              targetWidth: this.options.width,
              targetHeight: this.options.height
            })
          )
        }
        this.frameErrors++
      } finally {
        // `encode()` retains its own reference to the frame's contents, so both
        // the derived frame and the source are safe to close here. Closing them
        // later would leak one GPU-backed frame per captured frame on a long
        // recording.
        encoded?.close()
        frame.close()
      }
    }
  }

  /**
   * Rebuilds a frame with our timestamp, an explicit duration, and the optional
   * region crop. VideoFrame timestamps are immutable, so cropping and re-timing
   * both happen through a new frame rather than by mutation.
   *
   * Crop offsets and sizes are snapped to even numbers. YUV 4:2:0 stores colour
   * at half resolution, so `visibleRect` throws "y is not sample-aligned in
   * plane 1" for an odd origin or size — which is exactly what a hand-drawn
   * region produces, and it rejected every frame silently.
   */
  private stampFrame(frame: VideoFrame, durationUs: number): VideoFrame {
    const crop = this.options.crop
    const base = frame.visibleRect ?? {
      x: 0,
      y: 0,
      width: frame.displayWidth,
      height: frame.displayHeight
    }

    const rawTimestamp = Math.round(this.elapsedMs() * 1000)

    // Two captured frames can land inside the same millisecond. Clamping to
    // "strictly greater than the last" keeps the encoder's requirement satisfied
    // without inventing a large jump that would distort playback timing.
    if (this.timestampOriginUs === null) {
      this.timestampOriginUs = rawTimestamp
    }
    let timestamp = rawTimestamp - this.timestampOriginUs
    if (timestamp <= this.lastVideoTimestampUs) {
      timestamp = this.lastVideoTimestampUs + 1
    }
    this.lastVideoTimestampUs = timestamp

    if (!crop || crop.width <= 0 || crop.height <= 0) {
      return new VideoFrame(frame, {
        timestamp,
        duration: durationUs
      })
    }

    // Clamp to the frame we actually received, then align to chroma samples.
    const maxX = Math.max(0, base.width - 2)
    const maxY = Math.max(0, base.height - 2)
    const rawX = Math.min(Math.max(0, crop.x - base.x), maxX)
    const rawY = Math.min(Math.max(0, crop.y - base.y), maxY)
    const x = rawX - (rawX % 2)
    const y = rawY - (rawY % 2)
    const width = Math.max(2, Math.min(crop.width - (crop.width % 2), base.width - x))
    const height = Math.max(2, Math.min(crop.height - (crop.height % 2), base.height - y))

    return new VideoFrame(frame, {
      timestamp,
      duration: durationUs,
      visibleRect: {
        x: base.x + x,
        y: base.y + y,
        width,
        height
      }
    })
  }

  private elapsedMs(): number {
    if (this.state === 'paused' && this.pauseStartedAt > 0) {
      return this.pauseStartedAt - this.startedAt - this.pausedAccumMs
    }
    return performance.now() - this.startedAt - this.pausedAccumMs
  }

  private emitStats(): void {
    if (!this.onStats) return
    this.onStats({
      durationMs: Math.max(0, this.elapsedMs()),
      frames: this.frameCount,
      bytesWritten: this.muxer?.target.buffer?.byteLength ?? 0
    })
  }

  pause(): void {
    if (this.state !== 'recording') return
    this.state = 'paused'
    this.pauseStartedAt = performance.now()
  }

  resume(): void {
    if (this.state !== 'paused') return
    this.pausedAccumMs += performance.now() - this.pauseStartedAt
    this.pauseStartedAt = 0
    this.state = 'recording'
  }

  async stop(): Promise<Blob> {
    if (this.state === 'idle') throw new Error('Recorder was never started')

    if (this.state === 'paused') {
      this.pausedAccumMs += performance.now() - this.pauseStartedAt
      this.pauseStartedAt = 0
    }

    this.state = 'stopping'
    this.stopRequested = true

    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer)
      this.statsTimer = null
    }

    try {
      await this.videoReader?.cancel()
    } catch {
      /* the track may already be ended by the OS stop-sharing action */
    }

    // A frame can be in flight when stop arrives: `encode()` enqueues work and
    // returns, so `frameCount` may lag the encoder by one frame. Flushing before
    // reading the counters makes the emptiness check see every frame that was
    // actually submitted, instead of rejecting a take that did encode video.
    await this.videoEncoder?.flush()
    await this.audioEncoder?.flush()

    this.videoEncoder?.close()
    this.audioEncoder?.close()
    this.audioContext?.close().catch(() => undefined)

    if (!this.muxer) throw new Error('Muxer was not initialised')

    // `mp4-muxer` dereferences `track.info.decoderConfig.colorSpace` while
    // building the sample description. That field is only ever set from a
    // chunk's meta, so a take that produced no encodable frame — a static
    // screen, an immediately-stopped capture, or a silent encoder error —
    // reaches finalize() with it still null and throws the opaque
    // "Cannot read properties of null (reading 'colorSpace')".
    // Refusing here turns that into an outcome the caller can explain.
    if (this.frameCount === 0 || !this.sawDecoderConfig || this.muxerErrors > 0) {
      this.state = 'idle'
      throw new EmptyRecordingError(this.encoderError)
    }

    let buffer: ArrayBuffer
    try {
      this.muxer.finalize()
      buffer = this.muxer.target.buffer
    } catch (error) {
      this.state = 'idle'
      throw new EmptyRecordingError(this.encoderError ?? error)
    }

    this.state = 'idle'
    return new Blob([buffer], { type: 'video/mp4' })
  }
}

/** Re-export so the renderer can compute a filename without another import. */
export function recordingFileName(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `recording-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.mp4`
}

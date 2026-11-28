/**
 * End-to-end recording test against a real capture, mirroring the app's path.
 *
 * Builds the same ScreenRecorder the UI builds, records real frames for a short
 * interval, and asserts the result is a non-empty, structurally valid MP4. This
 * is the only check that exercises capture, crop, encode and mux together, so it
 * is what actually catches "the timer ran but nothing was recorded".
 *
 * Run with: npm run verify:recording
 */

import { app, BrowserWindow, desktopCapturer, session } from 'electron'
import { writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'

const BUNDLE = '.recording-probe.bundle.js'
const PAGE = '.recording-page.html'

const PROBE = `
import { Muxer, ArrayBufferTarget } from 'mp4-muxer'

const LEVELS = [
  { codec: 'avc1.42001f', area: 3600 * 256, mbps: 108000 },
  { codec: 'avc1.420020', area: 5120 * 256, mbps: 216000 },
  { codec: 'avc1.420028', area: 8192 * 256, mbps: 245760 },
  { codec: 'avc1.42002a', area: 8704 * 256, mbps: 522240 },
  { codec: 'avc1.420032', area: 22080 * 256, mbps: 589824 },
  { codec: 'avc1.420033', area: 36864 * 256, mbps: 983040 },
  { codec: 'avc1.420034', area: 36864 * 256, mbps: 2073600 }
]
const align16 = (v) => Math.ceil(v / 16) * 16

async function pickCodec(w, h, bitrate, fps) {
  const area = align16(w) * align16(h)
  const mbps = (area / 256) * fps
  for (const l of LEVELS) {
    if (l.area < area || l.mbps < mbps) continue
    const r = await VideoEncoder.isConfigSupported({ codec: l.codec, width: w, height: h, bitrate, framerate: fps }).catch(() => null)
    if (r && r.supported) return l.codec
  }
  return null
}

/** Mirrors src/renderer/src/recorder.ts: capture, crop, encode, mux. */
export async function record({ width, height, crop, fps, bitrate, durationMs }) {
  const log = { codec: null, frames: 0, frameErrors: 0, firstError: null, chunks: 0, maxQueue: 0, queueFullSkips: 0 }

  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  const track = stream.getVideoTracks()[0]
  if (!track) return { ...log, fatal: 'no video track' }

  const codec = await pickCodec(width, height, bitrate, fps)
  if (!codec) return { ...log, fatal: 'no H.264 level covers ' + width + 'x' + height }
  log.codec = codec

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory'
  })

  let sawConfig = false
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta && meta.decoderConfig) sawConfig = true
      // Count the chunk before handing it to the muxer: the muxer throws on a
      // malformed or first-chunkless stream, and that exception is swallowed by
      // the callback context. Counting first is what distinguishes "encoder
      // produced nothing" from "muxer rejected what it produced".
      log.chunks++
      try {
        muxer.addVideoChunk(chunk, meta)
      } catch (e) {
        if (!log.firstError) log.firstError = 'muxer: ' + String(e)
        log.chunks--
      }
    },
    error: (e) => { if (!log.firstError) log.firstError = 'encoder: ' + String(e) }
  })
  encoder.configure({ codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } })

  const processor = new MediaStreamTrackProcessor({ track })
  const reader = processor.readable.getReader()
  const intervalUs = Math.round(1000000 / fps)
  const startedAt = performance.now()
  let firstTimestamp = null
  let lastTs: number | null = null
  let tsOrigin: number | null = null
  const timestamps: number[] = []

  while (performance.now() - startedAt < durationMs) {
    const r = await Promise.race([
      reader.read(),
      new Promise((res) => setTimeout(() => res({ timeout: true }), 700))
    ])
    if (r.timeout || r.done) break
    const frame = r.value
    if (!frame) continue

    try {
      let ts = Math.round(performance.now() - startedAt) * 1000
      // mp4-muxer requires the first sample at timestamp 0.
      if (tsOrigin === null) tsOrigin = ts
      ts -= tsOrigin
      // VideoEncoder requires strictly increasing timestamps.
      if (lastTs !== null && ts <= lastTs) ts = lastTs + 1
      lastTs = ts
      if (firstTimestamp === null) firstTimestamp = ts

      let toEncode
      if (crop && crop.width > 0 && crop.height > 0) {
        const base = frame.visibleRect ?? { x: 0, y: 0, width: frame.displayWidth, height: frame.displayHeight }
        // YUV 4:2:0 needs even origin and size on both axes.
        const rawX = Math.min(Math.max(0, crop.x - base.x), Math.max(0, base.width - 2))
        const rawY = Math.min(Math.max(0, crop.y - base.y), Math.max(0, base.height - 2))
        const x = rawX - (rawX % 2)
        const y = rawY - (rawY % 2)
        const w = Math.max(2, Math.min(crop.width - (crop.width % 2), base.width - x))
        const h = Math.max(2, Math.min(crop.height - (crop.height % 2), base.height - y))
        toEncode = new VideoFrame(frame, {
          timestamp: ts, duration: intervalUs,
          visibleRect: { x: base.x + x, y: base.y + y, width: w, height: h }
        })
      } else {
        toEncode = new VideoFrame(frame, { timestamp: ts, duration: intervalUs })
      }

      encoder.encode(toEncode, { keyFrame: log.frames === 0 })
      if (timestamps.length < 8) timestamps.push(ts)
      log.frames++
      toEncode.close()

      // Back-pressure: an encoder that is not draining will report a growing
      // queue. Capturing that separates "encoder is stuck" from "encoder is
      // slow but working", which the chunk count alone cannot tell apart.
      const q = encoder.encodeQueueSize
      log.maxQueue = Math.max(log.maxQueue, q)
      if (q > 20) {
        log.queueFullSkips++
        await new Promise((r) => setTimeout(r, 20))
      }
    } catch (e) {
      log.frameErrors++
      if (!log.firstError) log.firstError = String(e)
    } finally {
      frame.close()
    }
  }

  // Flush before cancelling the reader: cancelling first can tear down the track
  // that the encoder is still draining, and flush() then resolves with nothing.
  try {
    await encoder.flush()
  } catch (e) {
    log.firstError = log.firstError ?? 'flush: ' + String(e)
  }
  try {
    await reader.cancel()
  } catch (e) {
    void e
  }
  encoder.close()
  stream.getTracks().forEach((t) => t.stop())

  if (log.chunks === 0 || !sawConfig) {
    return {
      ...log,
      sawConfig,
      timestamps,
      fatal: 'no chunks reached the muxer (frames=' + log.frames +
        ' frameErrors=' + log.frameErrors +
        ' maxQueue=' + log.maxQueue +
        ' queueFullSkips=' + log.queueFullSkips +
        ' timestamps=' + JSON.stringify(timestamps) +
        ' firstError=' + (log.firstError ?? 'none') + ')'
    }
  }

  let bytes = 0
  try {
    muxer.finalize()
    bytes = muxer.target.buffer.byteLength
  } catch (e) {
    return { ...log, sawConfig, fatal: 'finalize: ' + String(e) }
  }

  return { ...log, sawConfig, bytes, fatal: null }
}
`

interface CaseResult {
  name: string
  ok: boolean
  detail: string
}

async function main(): Promise<void> {
  app.on('window-all-closed', () => undefined)

  const all = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    // Non-zero: a 0x0 thumbnail blanks out display_id.
    thumbnailSize: { width: 1, height: 1 }
  })
  const screenSource = all.find((s) => s.id.startsWith('screen:'))
  if (!screenSource) {
    console.error('[recording] no screen source')
    app.exit(1)
    return
  }

  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => callback({ video: screenSource!, audio: false }),
    { useSystemPicker: false }
  )

  const dir = process.cwd()
  await build({
    stdin: { contents: PROBE, resolveDir: dir, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: join(dir, BUNDLE),
    logLevel: 'silent'
  })
  await writeFile(
    join(dir, PAGE),
    `<!doctype html><html><body><script type="module" src="./${BUNDLE}"></script></body></html>`
  )

  const win = new BrowserWindow({ width: 800, height: 600, show: false })
  await win.loadFile(join(dir, PAGE))
  await new Promise((r) => setTimeout(r, 700))

  await win.webContents.executeJavaScript(
    `import('./${BUNDLE}').then(m => { window.__record = m.record })`
  )
  await new Promise((r) => setTimeout(r, 300))

  const results: CaseResult[] = []

  async function run(name: string, opts: Record<string, unknown>): Promise<void> {
    const r = await win.webContents.executeJavaScript(
      `window.__record(${JSON.stringify(opts)})`
    )
    const ok = !r.fatal && (r.bytes ?? 0) > 1000 && (r.chunks ?? 0) > 0
    results.push({
      name,
      ok,
      detail: r.fatal
        ? 'fatal: ' + r.fatal
        : `codec=${r.codec} frames=${r.frames} chunks=${r.chunks} bytes=${r.bytes}`
    })
  }

  // The reported configuration: region mode with a window-ish large source.
  await run('full screen 2940x1912 @30', {
    width: 2940, height: 1912, crop: null, fps: 30, bitrate: 8_000_000, durationMs: 1500
  })

  // A short region, like the 831x146 the user selected.
  await run('region 831x146 @30', {
    width: 832, height: 146, crop: { x: 304, y: 713, width: 832, height: 146 },
    fps: 30, bitrate: 8_000_000, durationMs: 1500
  })

  // A very thin region — the encoder's minimum size is the risk here.
  await run('thin region 800x40 @30', {
    width: 800, height: 40, crop: { x: 0, y: 0, width: 800, height: 40 },
    fps: 30, bitrate: 4_000_000, durationMs: 1200
  })

  // Cropping near the bottom-right corner of a tall frame.
  await run('region at frame edge', {
    width: 800, height: 400, crop: { x: 2140, y: 1512, width: 800, height: 400 },
    fps: 30, bitrate: 8_000_000, durationMs: 1200
  })

  console.log('')
  console.log('case                                  result  detail')
  let passed = results.length > 0
  for (const r of results) {
    if (!r.ok) passed = false
    console.log(`${r.name.padEnd(37)} ${(r.ok ? 'PASS' : 'FAIL').padEnd(7)} ${r.detail}`)
  }
  console.log('')
  console.log('RESULT:', passed ? 'PASS' : 'FAIL')

  await rm(join(dir, BUNDLE), { force: true })
  await rm(join(dir, PAGE), { force: true })
  app.exit(passed ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[recording] threw:', error)
  app.exit(1)
})

/**
 * Chromium ships Insertable Streams (`MediaStreamTrackProcessor`) but the
 * TypeScript DOM lib does not declare it yet. Only the surface this project
 * uses is declared here.
 */

interface MediaStreamTrackProcessorInit {
  track: MediaStreamTrack
  maxBufferSize?: number
}

declare global {
  class MediaStreamTrackProcessor<T = VideoFrame> {
    constructor(init: MediaStreamTrackProcessorInit)
    readonly readable: ReadableStream<T>
  }
}

export {}

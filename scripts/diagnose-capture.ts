/**
 * Diagnoses why a recording produces no frames.
 *
 * Runs the real capture path — getDisplayMedia with the app's display-media
 * handler — and reports, step by step, where frames stop arriving. This exists
 * because "timer stays at 0 then stop throws" can mean several different
 * failures and the UI cannot distinguish between them.
 *
 * Run with: npm run diagnose:capture
 */

import { app, BrowserWindow, desktopCapturer, ipcMain, session } from 'electron'
import { join } from 'node:path'

async function main(): Promise<void> {
  // Prevent the harness from quitting when the window closes.
  app.on('window-all-closed', () => undefined)

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 }
  })

  console.log('sources found:', sources.length)
  const screenSource = sources[0]
  if (!screenSource) {
    console.error('no screen source available')
    app.exit(1)
    return
  }
  console.log('using source:', screenSource.id, screenSource.name)

  const chosenId = screenSource.id

  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      callback({ video: screenSource, audio: 'loopback' })
    },
    { useSystemPicker: false }
  )

  ipcMain.handle('diag:noop', () => null)

  const win = new BrowserWindow({
    width: 900,
    height: 700,
    show: true,
    webPreferences: {
      preload: join(process.cwd(), 'out', 'preload', 'index.js'),
      sandbox: false
    }
  })

  await win.loadFile(join(process.cwd(), 'out', 'renderer', 'index.html'))
  await new Promise((r) => setTimeout(r, 1200))

  const report = await win.webContents.executeJavaScript(`(async () => {
    const out = { steps: [], errors: [] }
    const step = (name, ok, detail) => out.steps.push({ name, ok, detail })

    // 1. Is the API surface present at all?
    step(
      'MediaStreamTrackProcessor exists',
      typeof MediaStreamTrackProcessor !== 'undefined',
      typeof MediaStreamTrackProcessor
    )
    step('VideoEncoder exists', typeof VideoEncoder !== 'undefined', typeof VideoEncoder)
    step('getDisplayMedia exists', typeof navigator.mediaDevices?.getDisplayMedia === 'function', 'n/a')

    if (typeof MediaStreamTrackProcessor === 'undefined') {
      out.errors.push('MediaStreamTrackProcessor missing — the frame pump cannot run')
      return out
    }

    // 2. Can we obtain a capture stream?
    let stream
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      step('getDisplayMedia resolved', true, 'tracks: ' + stream.getTracks().map(t => t.kind).join(','))
    } catch (e) {
      step('getDisplayMedia resolved', false, String(e))
      out.errors.push('capture stream failed: ' + String(e))
      return out
    }

    const track = stream.getVideoTracks()[0]
    if (!track) {
      out.errors.push('no video track in stream')
      return out
    }

    const settings = track.getSettings()
    step('video track settings', true,
      'w=' + settings.width + ' h=' + settings.height + ' fps=' + settings.frameRate)
    step('track readyState', track.readyState === 'live', track.readyState)
    step('track muted', track.muted !== true, 'muted=' + track.muted)

    // 3. Do frames arrive from the track processor?
    let framesSeen = 0
    let firstFrameInfo = null
    try {
      const processor = new MediaStreamTrackProcessor({ track })
      const reader = processor.readable.getReader()

      const deadline = Date.now() + 3000
      while (Date.now() < deadline && framesSeen < 5) {
        const result = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 800))
        ])
        if (result && result.timeout) break
        if (result.done) break
        if (result.value) {
          framesSeen++
          if (!firstFrameInfo) {
            const f = result.value
            firstFrameInfo = f.displayWidth + 'x' + f.displayHeight + ' ts=' + f.timestamp
          }
          result.value.close()
        }
      }
      try { await reader.cancel() } catch {}
      step('frames arrived from track processor', framesSeen > 0, 'count=' + framesSeen)
      if (firstFrameInfo) step('first frame', true, firstFrameInfo)
    } catch (e) {
      step('frames arrived from track processor', false, String(e))
      out.errors.push('track processor failed: ' + String(e))
    }

    // 4. Does the encoder accept and emit a frame we construct ourselves?
    try {
      let emitted = 0
      const encoder = new VideoEncoder({
        output: (chunk, meta) => { emitted++; if (meta) out.encoderMeta = Object.keys(meta) },
        error: (e) => out.errors.push('encoder error: ' + String(e))
      })
      encoder.configure({
        codec: 'avc1.42001f', width: 640, height: 360, bitrate: 2000000, framerate: 30,
        avc: { format: 'avc' }
      })
      const canvas = new OffscreenCanvas(640, 360)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#123456'
      ctx.fillRect(0, 0, 640, 360)
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = i % 2 ? '#ffffff' : '#123456'
        ctx.fillRect(0, 0, 640, 360)
        const frame = new VideoFrame(canvas, { timestamp: i * 33333, duration: 33333 })
        encoder.encode(frame, { keyFrame: i === 0 })
        frame.close()
      }
      await encoder.flush()
      encoder.close()
      step('synthetic frames encoded', emitted > 0, 'chunks=' + emitted)
    } catch (e) {
      step('synthetic frames encoded', false, String(e))
      out.errors.push('synthetic encode failed: ' + String(e))
    }

    stream.getTracks().forEach(t => t.stop())
    return out
  })()`)

  console.log('')
  for (const s of report.steps) {
    console.log(`${(s.ok ? 'OK  ' : 'FAIL')} ${s.name.padEnd(42)} ${s.detail}`)
  }
  if (report.encoderMeta) console.log('encoder meta keys:', JSON.stringify(report.encoderMeta))
  if (report.errors?.length) {
    console.log('')
    console.log('errors:')
    for (const e of report.errors) console.log('  - ' + e)
  }

  const fatal = report.steps.filter((s) => !s.ok)
  console.log('')
  console.log('RESULT:', fatal.length === 0 ? 'PASS' : `FAIL (${fatal.length} step(s))`)
  app.exit(fatal.length === 0 ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[diagnose] threw:', error)
  app.exit(1)
})

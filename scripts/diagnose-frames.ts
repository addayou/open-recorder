/**
 * Reproduces the exact capture path a region recording uses, including the
 * frame re-wrapping step, and reports where it breaks.
 *
 * The recording UI can fail silently here: `pumpVideo` catches per-frame
 * exceptions so one bad frame cannot kill the pump, but that also means a
 * systematic failure looks like "no frames at all". This probe surfaces the
 * first real exception.
 *
 * Run with: npm run diagnose:frames
 */

import { app, BrowserWindow, desktopCapturer, session } from 'electron'
import { join } from 'node:path'

async function main(): Promise<void> {
  app.on('window-all-closed', () => undefined)

  const all = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 0, height: 0 }
  })

  const screen = all.find((s) => s.id.startsWith('screen:'))
  const windowSource = all.find((s) => s.id.startsWith('window:') && s.name.length > 0)

  console.log('screen source :', screen?.id, '/', screen?.name)
  console.log('window source :', windowSource?.id, '/', windowSource?.name)
  console.log('window display_id:', JSON.stringify(windowSource?.display_id))

  let useSource = windowSource ?? screen
  if (!useSource) {
    console.error('no source available')
    app.exit(1)
    return
  }

  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => callback({ video: useSource!, audio: false }),
    { useSystemPicker: false }
  )

  const win = new BrowserWindow({
    width: 900,
    height: 700,
    show: false,
    webPreferences: { preload: join(process.cwd(), 'out', 'preload', 'index.js'), sandbox: false }
  })
  await win.loadFile(join(process.cwd(), 'out', 'renderer', 'index.html'))
  await new Promise((r) => setTimeout(r, 1000))

  const report = await win.webContents.executeJavaScript(`(async () => {
    const out = { source: null, track: null, frames: [], rewraps: [], encode: null, errors: [] }

    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    const track = stream.getVideoTracks()[0]
    const s = track.getSettings()
    out.track = { width: s.width, height: s.height, frameRate: s.frameRate, displaySurface: s.displaySurface }
    out.source = track.label

    const processor = new MediaStreamTrackProcessor({ track })
    const reader = processor.readable.getReader()

    for (let i = 0; i < 3; i++) {
      const { value: frame, done } = await Promise.race([
        reader.read(),
        new Promise((r) => setTimeout(() => r({ timeout: true }), 1500))
      ])
      if (!frame || done) { out.errors.push('no frame ' + i); break }

      const vr = frame.visibleRect
      out.frames.push({
        displayWidth: frame.displayWidth,
        displayHeight: frame.displayHeight,
        codedWidth: frame.codedWidth,
        codedHeight: frame.codedHeight,
        visibleRect: vr ? { x: vr.x, y: vr.y, w: vr.width, h: vr.height } : null,
        format: frame.format,
        colorSpace: frame.colorSpace ? {
          primaries: frame.colorSpace.primaries,
          transfer: frame.colorSpace.transfer,
          matrix: frame.colorSpace.matrix,
          fullRange: frame.colorSpace.fullRange
        } : null
      })

      // Exactly what stampFrame does when no crop is set.
      try {
        const clone = new VideoFrame(frame, { timestamp: 1000 * i, duration: 33333 })
        out.rewraps.push({ mode: 'no-crop', ok: true, w: clone.displayWidth, h: clone.displayHeight })
        clone.close()
      } catch (e) {
        out.rewraps.push({ mode: 'no-crop', ok: false, error: String(e) })
      }

      // Exactly what stampFrame does with a crop rectangle applied.
      if (vr) {
        try {
          const clone = new VideoFrame(frame, {
            timestamp: 1000 * i,
            duration: 33333,
            visibleRect: { x: vr.x, y: vr.y, width: Math.max(2, vr.width - 4), height: Math.max(2, vr.height - 4) }
          })
          out.rewraps.push({ mode: 'crop-inset', ok: true, w: clone.displayWidth, h: clone.displayHeight })
          clone.close()
        } catch (e) {
          out.rewraps.push({ mode: 'crop-inset', ok: false, error: String(e) })
        }
      }
      frame.close()
    }

    try { await reader.cancel() } catch {}

    // Now encode one real captured frame and inspect the emitted metadata.
    const stream2 = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    const track2 = stream2.getVideoTracks()[0]
    const proc2 = new MediaStreamTrackProcessor({ track: track2 })
    const reader2 = proc2.readable.getReader()
    const { value: realFrame } = await reader2.read()

    if (realFrame) {
      const encoded = []
      const enc = new VideoEncoder({
        output: (chunk, meta) => encoded.push({
          type: chunk.type,
          metaKeys: meta ? Object.keys(meta) : null,
          hasDecoderConfig: !!(meta && meta.decoderConfig),
          decoderConfigKeys: meta && meta.decoderConfig ? Object.keys(meta.decoderConfig) : null
        }),
        error: (e) => out.errors.push('encoder: ' + String(e))
      })
      const w = Math.max(2, Math.floor(realFrame.displayWidth / 2) * 2)
      const h = Math.max(2, Math.floor(realFrame.displayHeight / 2) * 2)
      enc.configure({
        codec: 'avc1.420028', width: w, height: h, bitrate: 8000000, framerate: 30,
        avc: { format: 'avc' }
      })
      const clone = new VideoFrame(realFrame, { timestamp: 0, duration: 33333 })
      enc.encode(clone, { keyFrame: true })
      clone.close()
      realFrame.close()
      await enc.flush()
      enc.close()
      out.encode = { width: w, height: h, chunks: encoded }
      try { await reader2.cancel() } catch {}
    }

    stream.getTracks().forEach(t => t.stop())
    stream2.getTracks().forEach(t => t.stop())
    return out
  })()`)

  console.log('')
  console.log('track     :', JSON.stringify(report.track))
  console.log('source    :', report.source)
  console.log('')
  console.log('captured frames:')
  for (const f of report.frames) console.log('  ' + JSON.stringify(f))
  console.log('')
  console.log('frame re-wrapping:')
  for (const r of report.rewraps) console.log('  ' + JSON.stringify(r))
  console.log('')
  console.log('real-frame encode:', JSON.stringify(report.encode, null, 2))
  if (report.errors.length) {
    console.log('')
    console.log('errors:')
    for (const e of report.errors) console.log('  - ' + e)
  }

  const rewrapsOk = report.rewraps.length > 0 && report.rewraps.every((r: { ok: boolean }) => r.ok)
  const encodeOk = !!report.encode && report.encode.chunks.length > 0
  const configOk = !!report.encode && report.encode.chunks.some((c: { hasDecoderConfig: boolean }) => c.hasDecoderConfig)

  console.log('')
  console.log('rewrap ok :', rewrapsOk)
  console.log('encode ok :', encodeOk)
  console.log('config ok :', configOk)
  console.log('RESULT    :', rewrapsOk && encodeOk && configOk ? 'PASS' : 'FAIL')
  app.exit(rewrapsOk && encodeOk && configOk ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[diagnose:frames] threw:', error)
  app.exit(1)
})

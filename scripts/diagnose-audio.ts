/**
 * Tests whether requesting system audio breaks a *window* capture on macOS.
 *
 * The app asks for `audio: 'loopback'` for every source. Loopback captures the
 * whole system output device, which has no meaning for a single window, and on
 * macOS the combination can leave the request unsatisfied — the track is live
 * but never delivers a frame. That is the reported symptom: the timer runs and
 * the output is 0 bytes.
 *
 * Run with: npm run diagnose:audio
 */

import { app, BrowserWindow, desktopCapturer, session } from 'electron'
import { join } from 'node:path'

async function main(): Promise<void> {
  app.on('window-all-closed', () => undefined)

  const all = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 1, height: 1 }
  })
  const windowSource = all.find((s) => s.id.startsWith('window:'))
  const screenSource = all.find((s) => s.id.startsWith('screen:'))

  if (!windowSource || !screenSource) {
    console.log('need both a window and a screen source; have', all.map((s) => s.id))
    app.exit(0)
    return
  }

  console.log('window source:', windowSource.id, '/', windowSource.name.slice(0, 40))
  console.log('screen source:', screenSource.id, '/', screenSource.name)

  const win = new BrowserWindow({
    width: 700,
    height: 500,
    show: false,
    webPreferences: { preload: join(process.cwd(), 'out', 'preload', 'index.js'), sandbox: false }
  })
  await win.loadFile(join(process.cwd(), 'out', 'renderer', 'index.html'))
  await new Promise((r) => setTimeout(r, 700))

  /** Runs one capture and reports whether frames actually arrive. */
  async function attempt(
    label: string,
    source: Electron.DesktopCapturerSource,
    wantAudio: 'loopback' | false,
    requestAudio: boolean
  ): Promise<{ label: string; ok: boolean; detail: string }> {
    session.defaultSession.setDisplayMediaRequestHandler(
      (_request, callback) => {
        callback(wantAudio ? { video: source, audio: 'loopback' } : { video: source })
      },
      { useSystemPicker: false }
    )

    const probe = await win.webContents.executeJavaScript(`(async () => {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: ${requestAudio}
        })
        const track = stream.getVideoTracks()[0]
        if (!track) return { frames: 0, audio: 0, error: 'no video track' }

        let frames = 0
        const processor = new MediaStreamTrackProcessor({ track })
        const reader = processor.readable.getReader()
        const deadline = Date.now() + 2500
        while (Date.now() < deadline && frames < 3) {
          const r = await Promise.race([
            reader.read(),
            new Promise((res) => setTimeout(() => res({ timeout: true }), 800))
          ])
          if (r.timeout || r.done) break
          if (r.value) { frames++; r.value.close() }
        }
        try { await reader.cancel() } catch {}
        const audio = stream.getAudioTracks().length
        const settings = track.getSettings()
        stream.getTracks().forEach((t) => t.stop())
        return { frames, audio, size: settings.width + 'x' + settings.height, muted: track.muted }
      } catch (e) {
        return { frames: 0, audio: 0, error: String(e) }
      }
    })()`)

    const ok = probe.frames > 0
    return {
      label,
      ok,
      detail: `frames=${probe.frames} audioTracks=${probe.audio} ${probe.size ?? ''} ${probe.muted ? 'muted' : ''}${probe.error ? ' error=' + probe.error : ''}`
    }
  }

  const rows = [
    await attempt('window, no audio request      ', windowSource, false, false),
    await attempt('window, audio:false in request ', windowSource, false, true),
    await attempt('window, loopback + audio request', windowSource, 'loopback', true),
    await attempt('screen, no audio request      ', screenSource, false, false),
    await attempt('screen, loopback + audio request', screenSource, 'loopback', true)
  ]

  console.log('')
  console.log('case                               result  detail')
  for (const r of rows) {
    console.log(`${r.label} ${(r.ok ? 'PASS' : 'FAIL').padEnd(7)} ${r.detail}`)
  }

  const windowWithLoopback = rows.find((r) => r.label.startsWith('window, loopback'))
  const windowNoAudio = rows.find((r) => r.label.startsWith('window, no audio'))
  console.log('')
  console.log(
    'loopback breaks window capture:',
    windowNoAudio?.ok === true && windowWithLoopback?.ok !== true
  )
  app.exit(0)
}

app.whenReady().then(main).catch((error) => {
  console.error('[diagnose:audio] threw:', error)
  app.exit(1)
})

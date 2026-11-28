/**
 * Checks whether a *window* source actually delivers frames.
 *
 * Screen sources demonstrably work (see verify-frames). The UI also offers
 * window sources, and a window capture can yield a live track that never
 * produces frames — macOS does not capture an occluded, minimized, or
 * off-screen window, and the app has no way to tell that apart from a working
 * one until the user stops and saves nothing.
 *
 * Run with: npm run diagnose:window
 */

import { app, BrowserWindow, desktopCapturer, session } from 'electron'
import { join } from 'node:path'

async function main(): Promise<void> {
  app.on('window-all-closed', () => undefined)

  const all = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    // A non-zero size keeps display_id populated; 0x0 blanks it.
    thumbnailSize: { width: 1, height: 1 }
  })

  console.log('=== all sources (thumbnailSize 1x1) ===')
  for (const s of all) {
    console.log('  ', s.id.padEnd(16), 'display_id=' + JSON.stringify(s.display_id).padEnd(6), s.name.slice(0, 40))
  }

  const windowSources = all.filter((s) => s.id.startsWith('window:'))
  if (windowSources.length === 0) {
    console.log('')
    console.log('no window sources available to test')
    app.exit(0)
    return
  }

  const win = new BrowserWindow({
    width: 700,
    height: 500,
    show: false,
    webPreferences: { preload: join(process.cwd(), 'out', 'preload', 'index.js'), sandbox: false }
  })
  await win.loadFile(join(process.cwd(), 'out', 'renderer', 'index.html'))
  await new Promise((r) => setTimeout(r, 700))

  const results: Array<{ id: string; name: string; frames: number; muted: boolean; settings: unknown; error?: string }> = []

  for (const source of windowSources.slice(0, 4)) {
    session.defaultSession.setDisplayMediaRequestHandler(
      (_request, callback) => callback({ video: source, audio: false }),
      { useSystemPicker: false }
    )

    const probe = await win.webContents.executeJavaScript(`(async () => {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        const track = stream.getVideoTracks()[0]
        if (!track) return { frames: 0, muted: true, settings: null, error: 'no video track' }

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
        const out = { frames, muted: track.muted, settings: track.getSettings() }
        stream.getTracks().forEach((t) => t.stop())
        return out
      } catch (e) {
        return { frames: 0, muted: true, settings: null, error: String(e) }
      }
    })()`)

    results.push({ id: source.id, name: source.name, ...probe })
  }

  console.log('')
  console.log('=== window capture frame counts ===')
  let anyWorks = false
  for (const r of results) {
    if (r.frames > 0) anyWorks = true
    console.log(
      `${r.id.padEnd(16)} frames=${String(r.frames).padEnd(3)} muted=${String(r.muted).padEnd(6)} ` +
        `size=${(r.settings as { width?: number; height?: number } | null)?.width ?? '?'}x` +
        `${(r.settings as { width?: number; height?: number } | null)?.height ?? '?'} ` +
        `${r.error ? 'error=' + r.error : ''} ${r.name.slice(0, 30)}`
    )
  }

  console.log('')
  console.log('any window produced frames:', anyWorks)
  app.exit(0)
}

app.whenReady().then(main).catch((error) => {
  console.error('[diagnose:window] threw:', error)
  app.exit(1)
})

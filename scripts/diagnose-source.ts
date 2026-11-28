/**
 * Reproduces the "timer runs but 0 bytes captured" failure.
 *
 * The likely cause is source-id staleness: window ids from desktopCapturer are
 * positional (`window:<n>:0`) and are reassigned as windows come and go. The UI
 * enumerates once, the user spends time dragging a region, and by the time
 * recording starts the stored id may point at nothing — the display-media
 * handler then returns an empty stream, the track never produces frames, and
 * the recording is empty.
 *
 * This probe checks how ids behave over time and with different thumbnail sizes.
 *
 * Run with: npm run diagnose:source
 */

import { app, BrowserWindow, desktopCapturer, session } from 'electron'
import { join } from 'node:path'

async function list(): Promise<Array<{ id: string; name: string }>> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 0, height: 0 }
  })
  return sources.map((s) => ({ id: s.id, name: s.name }))
}

async function main(): Promise<void> {
  app.on('window-all-closed', () => undefined)

  console.log('=== enumeration with thumbnailSize 0x0 ===')
  const first = await list()
  console.log('count:', first.length)
  for (const s of first.slice(0, 8)) console.log('  ', s.id, '/', s.name)

  // Does a 0x0 thumbnail produce a usable source object at all?
  const zeroThumb = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 0, height: 0 }
  })
  const realThumb = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 1, height: 1 }
  })

  console.log('')
  console.log('=== source object shape ===')
  const z0 = zeroThumb[0]
  const z1 = realThumb[0]
  console.log('0x0  : id=', z0?.id, 'emptyThumb=', z0?.thumbnail?.isEmpty?.(), 'display_id=', JSON.stringify(z0?.display_id))
  console.log('1x1  : id=', z1?.id, 'emptyThumb=', z1?.thumbnail?.isEmpty?.(), 'display_id=', JSON.stringify(z1?.display_id))

  // Ids are positional. Confirm they shift when the set of windows changes.
  console.log('')
  console.log('=== id stability across a window opening ===')
  const before = await list()
  const probeWin = new BrowserWindow({ width: 400, height: 300, show: true, title: 'id-stability-probe' })
  await probeWin.loadURL('data:text/html,<html><body>probe</body></html>')
  await new Promise((r) => setTimeout(r, 800))
  const after = await list()

  const beforeIds = new Set(before.map((s) => s.id))
  const afterIds = new Set(after.map((s) => s.id))
  const appeared = [...afterIds].filter((id) => !beforeIds.has(id))
  const vanished = [...beforeIds].filter((id) => !afterIds.has(id))
  console.log('windows before:', before.length, 'after:', after.length)
  console.log('ids that appeared:', appeared.length, appeared.slice(0, 5))
  console.log('ids that vanished:', vanished.length, vanished.slice(0, 5))

  // A captured window id that no longer resolves is the failure the UI hits.
  const stale = vanished[0] ?? 'window:999999:0'
  probeWin.destroy()
  await new Promise((r) => setTimeout(r, 500))
  const current = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 0, height: 0 }
  })
  const stillThere = current.some((s) => s.id === stale)
  console.log('')
  console.log('stale id example:', stale)
  console.log('stale id still resolvable:', stillThere)

  // What does the display-media handler do with a stale id?
  let handlerResult = 'not called'
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      const chosen = current.find((s) => s.id === stale)
      handlerResult = chosen ? 'resolved to ' + chosen.name : 'returned empty {}'
      callback(chosen ? { video: chosen, audio: 'loopback' } : {})
    },
    { useSystemPicker: false }
  )

  const win = new BrowserWindow({
    width: 640,
    height: 480,
    show: false,
    webPreferences: { preload: join(process.cwd(), 'out', 'preload', 'index.js'), sandbox: false }
  })
  await win.loadFile(join(process.cwd(), 'out', 'renderer', 'index.html'))
  await new Promise((r) => setTimeout(r, 700))

  const captureResult = await win.webContents.executeJavaScript(`(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      const track = stream.getVideoTracks()[0]
      if (!track) return { ok: false, reason: 'stream had no video track' }
      // A stream whose source was never resolved yields a track that stays muted
      // and never produces frames.
      let frames = 0
      const processor = new MediaStreamTrackProcessor({ track })
      const reader = processor.readable.getReader()
      const deadline = Date.now() + 2500
      while (Date.now() < deadline && frames < 2) {
        const r = await Promise.race([
          reader.read(),
          new Promise((res) => setTimeout(() => res({ timeout: true }), 700))
        ])
        if (r.timeout) break
        if (r.done) break
        if (r.value) { frames++; r.value.close() }
      }
      try { await reader.cancel() } catch {}
      return {
        ok: frames > 0,
        frames,
        label: track.label,
        muted: track.muted,
        state: track.readyState,
        settings: track.getSettings()
      }
    } catch (e) {
      return { ok: false, reason: String(e) }
    }
  })()`)

  console.log('')
  console.log('handler outcome :', handlerResult)
  console.log('capture result  :', JSON.stringify(captureResult))

  const idsUnstable = appeared.length > 0 || vanished.length > 0
  console.log('')
  console.log('window ids shift when windows open/close:', idsUnstable)
  console.log('stale id yields a working stream        :', captureResult.ok === true)
  console.log('RESULT:', idsUnstable && captureResult.ok !== true ? 'REPRODUCED' : 'NOT REPRODUCED')
  app.exit(0)
}

app.whenReady().then(main).catch((error) => {
  console.error('[diagnose:source] threw:', error)
  app.exit(1)
})

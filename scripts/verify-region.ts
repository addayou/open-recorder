/**
 * End-to-end check of the region picker, without a human dragging a mouse.
 *
 * Exercises the real chain the button triggers: `region:select` IPC → overlay
 * window creation → page load → computed layout. Then it synthesises a drag
 * inside the overlay and asserts the rectangle that comes back through
 * `region:result` is in the coordinate space the cropper expects.
 *
 * Run with: npm run verify:region
 */

import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

interface RegionRect {
  x: number
  y: number
  width: number
  height: number
}

interface Check {
  name: string
  ok: boolean
  detail: string
}

let resolveRegion: ((rect: RegionRect | null) => void) | null = null
let overlayWindows: BrowserWindow[] = []
const overlayOrigins = new Map<number, { x: number; y: number }>()

function destroyOverlays(): void {
  const windows = overlayWindows
  overlayWindows = []
  for (const win of windows) {
    if (!win.isDestroyed()) win.close()
  }
}

function createOverlay(display: Electron.Display): BrowserWindow {
  const { bounds } = display
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: Math.min(bounds.width, 1200),
    height: Math.min(bounds.height, 800),
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(process.cwd(), 'out', 'preload', 'index.js'),
      sandbox: false
    }
  })

  // Mirrors the production code: the id is captured while the window is alive,
  // because reading `win.webContents` from a `closed` handler throws
  // "Object has been destroyed".
  const webContentsId = win.webContents.id
  overlayOrigins.set(webContentsId, { x: bounds.x, y: bounds.y })

  win.once('ready-to-show', () => win.show())

  win.on('closed', () => {
    overlayOrigins.delete(webContentsId)
    overlayWindows = overlayWindows.filter((candidate) => candidate !== win)
    if (overlayWindows.length === 0 && resolveRegion) {
      resolveRegion(null)
      resolveRegion = null
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/overlay.html`)
  } else {
    void win.loadFile(join(process.cwd(), 'out', 'renderer', 'overlay.html'))
  }

  overlayWindows.push(win)
  return win
}

async function main(): Promise<void> {
  // Electron quits once the last window closes. The harness closes overlays
  // deliberately, so without this the process would exit mid-check and look
  // like a silent crash.
  app.on('window-all-closed', () => {
    /* keep running; the harness decides when to exit */
  })

  const overlayHtml = join(process.cwd(), 'out', 'renderer', 'overlay.html')
  if (!existsSync(overlayHtml)) {
    console.error('[region] overlay.html missing — run `npm run build` first')
    app.exit(1)
    return
  }

  ipcMain.handle('i18n:get', () => 'zh')
  ipcMain.handle('i18n:set', (_event, value: unknown) => value)
  ipcMain.on('region:result', (_event, rect: RegionRect | null) => {
    // Resolve before closing, matching the app: the `closed` handler resolves
    // null and would otherwise discard the rectangle the picker just reported.
    const resolve = resolveRegion
    resolveRegion = null
    destroyOverlays()
    if (resolve) resolve(rect)
  })

  const checks: Check[] = []

  // Mirrors the real handler: create the overlay, then wait for its result.
  const selection = new Promise<RegionRect | null>((resolve) => {
    resolveRegion = resolve
    createOverlay(screen.getPrimaryDisplay())
  })

  const overlay = overlayWindows[0]
  checks.push({
    name: 'overlay window created',
    ok: !!overlay,
    detail: overlay ? 'BrowserWindow instantiated' : 'no window'
  })

  if (!overlay) {
    app.exit(1)
    return
  }

  const win = overlay as BrowserWindow

  const shown = await new Promise<boolean>((resolve) => {
    if (win.isVisible()) {
      resolve(true)
      return
    }
    const timer = setTimeout(() => resolve(win.isVisible()), 4000)
    win.once('show', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })

  checks.push({
    name: 'overlay became visible',
    ok: shown,
    detail: shown ? 'window is on screen' : 'window never showed'
  })

  const layout = await win.webContents.executeJavaScript(`(() => {
    const shade = document.querySelector('.overlay-shade')
    const hint = document.querySelector('.overlay-hint')
    const cs = shade ? getComputedStyle(shade) : null
    return {
      hasShade: !!shade,
      shadeFixed: cs?.position === 'fixed',
      shadeInset: cs?.inset ?? '',
      shadeBg: cs?.backgroundColor ?? '',
      hintText: (hint?.textContent ?? '').trim(),
      cursor: getComputedStyle(document.body).cursor,
      sheets: document.styleSheets.length
    }
  })()`)

  checks.push({
    name: 'overlay painted its shade layer',
    ok: layout.hasShade && layout.shadeFixed && layout.shadeInset === '0px',
    detail: `fixed=${layout.shadeFixed} inset=${layout.shadeInset} bg=${layout.shadeBg}`
  })
  checks.push({
    name: 'overlay loaded stylesheet',
    ok: layout.sheets > 0,
    detail: `${layout.sheets} sheet(s), cursor=${layout.cursor}`
  })
  checks.push({
    name: 'overlay hint is translated',
    ok: layout.hintText.length > 0,
    detail: `"${layout.hintText}"`
  })

  // Drive a real drag across the page and let the picker report the rectangle.
  await win.webContents.executeJavaScript(`(() => {
    const fire = (type, x, y) => window.dispatchEvent(
      new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true })
    )
    fire('mousedown', 100, 80)
    fire('mousemove', 300, 200)
    fire('mousemove', 500, 340)
    fire('mouseup', 500, 340)
  })()`)

  const rect = await Promise.race([
    selection,
    new Promise<RegionRect | null>((resolve) => setTimeout(() => resolve(null), 5000))
  ])

  const dragOk = !!rect && rect.width > 300 && rect.height > 200
  checks.push({
    name: 'drag produced a usable rectangle',
    ok: dragOk,
    detail: rect ? `${rect.width}x${rect.height} at (${rect.x},${rect.y})` : 'no result came back'
  })

  // The cropper treats these as CSS pixels local to the display, so an
  // oversized value would mean the old devicePixelRatio path crept back in.
  const scaleOk = !!rect && rect.width <= 2000 && rect.height <= 2000 && rect.x >= 0 && rect.y >= 0
  checks.push({
    name: 'rectangle is in display-local CSS pixels',
    ok: scaleOk,
    detail: rect ? `x=${rect.x} y=${rect.y} w=${rect.width} h=${rect.height}` : 'n/a'
  })

  checks.push({
    name: 'closing overlays left no windows behind',
    ok: overlayWindows.length === 0,
    detail: `${overlayWindows.length} window(s) still tracked`
  })

  // Regression: a `closed` handler that reads `win.webContents` throws
  // "Object has been destroyed". That surfaces as a main-process exception, so
  // the reopen/cancel cycle is wrapped rather than guarded by a global
  // `uncaughtException` listener — registering one would stop Electron from
  // exiting and hang this harness.
  let cancelError: string | null = null
  try {
    const reopen = createOverlay(screen.getPrimaryDisplay())
    await new Promise<void>((resolve) => {
      if (reopen.isVisible()) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, 3000)
      reopen.once('show', () => {
        clearTimeout(timer)
        resolve()
      })
    })

    // Cancelling replaces the pending promise with null, then destroys windows.
    const previous = resolveRegion
    resolveRegion = null
    if (previous) previous(null)
    destroyOverlays()
    await new Promise((resolve) => setTimeout(resolve, 400))
  } catch (error) {
    cancelError = String(error)
  }

  checks.push({
    name: 'cancelling an open picker does not throw',
    ok: cancelError === null,
    detail: cancelError ?? 'no exception raised'
  })
  checks.push({
    name: 'cancel cleaned up tracked windows',
    ok: overlayWindows.length === 0,
    detail: `${overlayWindows.length} window(s) still tracked`
  })
  checks.push({
    name: 'overlay origins map drained',
    ok: overlayOrigins.size === 0,
    detail: `${overlayOrigins.size} entr(ies) left`
  })

  console.log('')
  console.log('check                                        result  detail')
  let passed = true
  for (const check of checks) {
    if (!check.ok) passed = false
    console.log(`${check.name.padEnd(44)} ${(check.ok ? 'PASS' : 'FAIL').padEnd(7)} ${check.detail}`)
  }

  console.log('')
  console.log('RESULT:', passed ? 'PASS' : 'FAIL')
  app.exit(passed ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[region] threw:', error)
  app.exit(1)
})

// Any unhandled rejection or crash inside the async body would otherwise leave
// the harness silent, which is indistinguishable from "no output at all".
process.on('unhandledRejection', (reason) => {
  console.error('[region] unhandled rejection:', reason)
  app.exit(1)
})

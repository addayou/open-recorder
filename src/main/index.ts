import {
  app,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  session,
  dialog,
  shell,
  Menu,
  nativeTheme,
  screen
} from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import {
  detectLanguage,
  isLanguage,
  translate,
  type Language,
  type MessageKey
} from '../shared/i18n'

let mainWindow: BrowserWindow | null = null
let overlayWindows: BrowserWindow[] = []
let pendingSourceId: string | null = null
let overlayResolve: ((rect: RegionRect | null) => void) | null = null

/** Display bounds origin per overlay window, keyed by webContents id. */
const overlayOrigins = new Map<number, { x: number; y: number }>()

/** Display id of the currently selected capture source, when known. */
const state: { selectedSourceDisplayId: string | null } = {
  selectedSourceDisplayId: null
}

let language: Language = 'en'

export interface RegionRect {
  x: number
  y: number
  width: number
  height: number
}

export interface CaptureSource {
  id: string
  name: string
  kind: 'screen' | 'window'
  thumbnail: string
  displayId: string
}

/** Translations for process-level chrome: menus and native dialogs. */
function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(language, key, params)
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

/**
 * The language preference outlives a session, so it is read before any window
 * exists. A corrupt or missing file is not an error: it just means "detect".
 */
function loadLanguage(): Language {
  try {
    const raw = readFileSync(settingsPath(), 'utf8')
    const parsed = JSON.parse(raw) as { language?: unknown }
    if (isLanguage(parsed.language)) return parsed.language
  } catch {
    /* first run, or unreadable file */
  }
  return detectLanguage(app.getLocale())
}

function saveLanguage(next: Language): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(settingsPath(), JSON.stringify({ language: next }, null, 2), 'utf8')
  } catch (error) {
    console.error('[settings] could not persist language', error)
  }
}

/** Rebuilt on every language change; Electron menus are immutable once set. */
function buildMenu(): void {
  const appName = t('app.title')
  const template: MenuItemConstructorOptions[] = []

  if (process.platform === 'darwin') {
    template.push({
      label: appName,
      submenu: [
        { role: 'about', label: t('menu.about', { app: appName }) },
        { type: 'separator' },
        { role: 'hide', label: t('menu.hide', { app: appName }) },
        { role: 'hideOthers', label: t('menu.hideOthers') },
        { role: 'unhide', label: t('menu.showAll') },
        { type: 'separator' },
        { role: 'quit', label: t('menu.quit', { app: appName }) }
      ]
    })
  }

  template.push(
    {
      label: t('menu.edit'),
      submenu: [
        { role: 'undo', label: t('menu.undo') },
        { role: 'redo', label: t('menu.redo') },
        { type: 'separator' },
        { role: 'cut', label: t('menu.cut') },
        { role: 'copy', label: t('menu.copy') },
        { role: 'paste', label: t('menu.paste') },
        { role: 'selectAll', label: t('menu.selectAll') }
      ]
    },
    {
      label: t('menu.view'),
      submenu: [
        { role: 'reload', label: t('menu.reload') },
        { role: 'toggleDevTools', label: t('menu.devTools') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('menu.actualSize') },
        { role: 'zoomIn', label: t('menu.zoomIn') },
        { role: 'zoomOut', label: t('menu.zoomOut') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.fullscreen') }
      ]
    },
    {
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.minimize') },
        { role: 'zoom', label: t('menu.zoom') },
        ...(process.platform === 'darwin'
          ? [
              { type: 'separator' as const },
              { role: 'front' as const, label: t('menu.front') }
            ]
          : [{ role: 'close' as const, label: t('menu.close') }])
      ]
    }
  )

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 740,
    minWidth: 860,
    minHeight: 620,
    show: false,
    backgroundColor: '#0e1116',
    title: t('app.title'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * A borderless, transparent overlay used to pick a capture region.
 *
 * One overlay is created per display rather than only on the primary one: with
 * a multi-monitor setup the user's chosen source may live on any screen, and a
 * single primary-display overlay would silently cover the wrong area.
 *
 * The window starts hidden and is shown on `ready-to-show`. Showing a
 * transparent window before its first paint is what makes the overlay appear as
 * an inert black or invisible rectangle.
 */
function createOverlay(): void {
  const displays = screen.getAllDisplays()
  const primary = screen.getPrimaryDisplay()
  overlayWindows = displays.map((display) => {
    const { bounds } = display
    const isPrimary = display.id === primary.id

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: isPrimary,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      backgroundColor: '#00000000',
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false
      }
    })

    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    win.setIgnoreMouseEvents(false)

    // Each overlay reports the rectangle in its own display's coordinates; the
    // main process adds the display origin so a secondary-screen pick still maps
    // onto the correct part of that display.
    //
    // The webContents id is captured once, while the window is alive. Reading
    // `win.webContents` from the `closed` handler would touch a destroyed object
    // and throw "Object has been destroyed".
    const webContentsId = win.webContents.id
    overlayOrigins.set(webContentsId, { x: bounds.x, y: bounds.y })

    win.once('ready-to-show', () => {
      win.show()
      if (isPrimary) win.focus()
    })

    win.on('closed', () => {
      overlayOrigins.delete(webContentsId)
      overlayWindows = overlayWindows.filter((candidate) => candidate !== win)
      if (overlayWindows.length === 0 && overlayResolve) {
        overlayResolve(null)
        overlayResolve = null
      }
    })

    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/overlay.html`)
    } else {
      void win.loadFile(join(__dirname, '../renderer/overlay.html'))
    }

    return win
  })

  if (overlayWindows.length === 0 && overlayResolve) {
    overlayResolve(null)
    overlayResolve = null
  }
}

/**
 * Maps a `desktopCapturer` source id to the display it belongs to.
 *
 * Screen sources carry the display id as `screen:<id>`. Window sources do not,
 * so the caller falls back to the primary display, which is also where the
 * window's own overlay lives.
 */
function displayIdForSource(sourceId: string): string | null {
  const match = /^screen:(\d+)$/.exec(sourceId)
  return match ? match[1] : null
}

/**
 * Closes every picker window without resolving the pending selection.
 *
 * Resolution is deliberately not handled here: closing a window fires `closed`,
 * and that handler would otherwise resolve `null` and overwrite the rectangle
 * the picker just produced. Callers resolve first, then close.
 */
function destroyOverlays(): void {
  const windows = overlayWindows
  overlayWindows = []
  for (const win of windows) {
    if (!win.isDestroyed()) win.close()
  }
}

function registerIpc(): void {
  ipcMain.handle('capture:list-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 400, height: 260 },
      fetchWindowIcons: false
    })

    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.id.startsWith('screen:') ? ('screen' as const) : ('window' as const),
      thumbnail: source.thumbnail.toDataURL(),
      displayId: source.display_id
    }))
  })

  ipcMain.handle('capture:select-source', (_event, sourceId: string) => {
    pendingSourceId = sourceId
    // The region crop is expressed relative to the display that the source
    // lives on, so remember which one that was.
    state.selectedSourceDisplayId = displayIdForSource(sourceId)
    return { ok: true }
  })

  ipcMain.handle('capture:clear-source', () => {
    pendingSourceId = null
    state.selectedSourceDisplayId = null
    return { ok: true }
  })

  ipcMain.handle('display:css-sizes', () => {
    // CSS pixels are device pixels divided by the display's scale factor. The
    // renderer needs this to convert a region drawn in CSS pixels into capture
    // pixels, which follow the display's device resolution.
    return screen.getAllDisplays().map((display) => ({
      id: String(display.id),
      width: Math.round(display.size.width),
      height: Math.round(display.size.height)
    }))
  })

  ipcMain.handle('region:select', (): Promise<RegionRect | null> => {
    // A second picker request while one is open would leak the first promise
    // and leave an orphaned transparent window on top of everything. Cancel the
    // previous request first, then tear down its windows.
    if (overlayWindows.length > 0) {
      const previous = overlayResolve
      overlayResolve = null
      if (previous) previous(null)
      destroyOverlays()
    }

    return new Promise((resolve) => {
      overlayResolve = resolve
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.blur()
      createOverlay()
    })
  })

  ipcMain.on('region:result', (_event, rect: RegionRect | null) => {
    // The overlay reports coordinates local to its own display, but the cropper
    // needs them relative to the display holding the capture source, whose
    // bounds may start at a non-zero origin on a multi-monitor layout.
    const chosenDisplay = state.selectedSourceDisplayId
      ? screen.getAllDisplays().find((display) => String(display.id) === state.selectedSourceDisplayId)
      : undefined

    let normalized = rect
    if (rect && chosenDisplay) {
      const origin = overlayOrigins.get(_event.sender.id)
      if (origin) {
        normalized = {
          x: rect.x + origin.x - chosenDisplay.bounds.x,
          y: rect.y + origin.y - chosenDisplay.bounds.y,
          width: rect.width,
          height: rect.height
        }
      }
    }

    // Resolve before closing: the `closed` handler resolves `null` once the last
    // overlay goes away, which would overwrite this result if it ran first.
    const resolve = overlayResolve
    overlayResolve = null
    destroyOverlays()

    if (resolve) resolve(normalized)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus()
  })

  ipcMain.handle('file:save', async (_event, payload: { name: string; data: ArrayBuffer }) => {
    const options = {
      title: t('dialog.saveTitle'),
      defaultPath: join(defaultRecordingDir(), payload.name),
      filters: [{ name: t('dialog.mp4Filter'), extensions: ['mp4'] }]
    }

    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)

    if (result.canceled || !result.filePath) {
      return { saved: false as const }
    }

    await writeFile(result.filePath, Buffer.from(payload.data))
    return { saved: true as const, path: result.filePath }
  })

  ipcMain.handle('shell:reveal', async (_event, target: string) => {
    shell.showItemInFolder(target)
  })

  ipcMain.handle('i18n:get', () => language)

  ipcMain.handle('i18n:set', (_event, next: unknown) => {
    if (!isLanguage(next) || next === language) return language

    language = next
    saveLanguage(next)
    buildMenu()
    return language
  })
}

/**
 * Where a new recording should land by default.
 *
 * `app.getPath('videos')` resolves reliably on macOS but throws on Windows and
 * some Linux installs where the known-folder lookup is unavailable, so the
 * Documents folder and finally the home directory act as fallbacks rather than
 * letting the save dialog fail to open.
 */
function defaultRecordingDir(): string {
  for (const candidate of ['videos', 'documents', 'home'] as const) {
    try {
      const dir = app.getPath(candidate)
      if (dir) return dir
    } catch {
      /* known folder unavailable on this platform */
    }
  }
  return app.getPath('temp')
}

/**
 * One handler routes both the video and audio tracks. `loopback` delivers system
 * audio on Windows and macOS 13+; elsewhere Electron reports no audio track and
 * the renderer records silence there.
 */
function configureDisplayMedia(): void {
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      if (!pendingSourceId) {
        callback({})
        return
      }

      desktopCapturer
        .getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const chosen = sources.find((source) => source.id === pendingSourceId)
          if (!chosen) {
            callback({})
            return
          }
          callback({ video: chosen, audio: 'loopback' })
        })
        .catch(() => callback({}))
    },
    { useSystemPicker: false }
  )
}

app.whenReady().then(() => {
  language = loadLanguage()
  buildMenu()
  configureDisplayMedia()
  registerIpc()
  createMainWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

// Keeps the window background matching the theme on Windows before first paint.
nativeTheme.themeSource = 'dark'

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

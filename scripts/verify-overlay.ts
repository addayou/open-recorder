/**
 * Renders the region-picker page in a real window and reports what it looks
 * like, so a layout regression is visible without a human dragging a mouse.
 *
 * The previous failure was silent: the overlay window opened, but its entry
 * point never imported any CSS, so the transparent window painted nothing and
 * "select region" appeared to do nothing. This checks the computed styles that
 * would have caught it.
 *
 * Run with: npm run verify:overlay
 */

import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

interface Check {
  name: string
  ok: boolean
  detail: string
}

async function main(): Promise<void> {
  const overlayHtml = join(process.cwd(), 'out', 'renderer', 'overlay.html')

  if (!existsSync(overlayHtml)) {
    console.error('[overlay] overlay.html missing — run `npm run build` first')
    app.exit(1)
    return
  }

  // The overlay asks the main process for the UI language on load. This harness
  // loads the page without the full app, so it supplies a stub for that one
  // channel rather than letting the page log an unhandled rejection.
  ipcMain.handle('i18n:get', () => 'zh')
  ipcMain.handle('i18n:set', (_event, value: unknown) => value)
  ipcMain.on('region:result', () => undefined)

  const win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    webPreferences: {
      preload: join(process.cwd(), 'out', 'preload', 'index.js'),
      sandbox: false
    }
  })

  const consoleErrors: string[] = []
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') consoleErrors.push(event.message)
  })

  await win.loadFile(overlayHtml)
  await new Promise((resolve) => setTimeout(resolve, 800))

  const checks: Check[] = await win.webContents.executeJavaScript(`(() => {
    const out = []
    const body = document.body
    const shade = document.querySelector('.overlay-shade')
    const hint = document.querySelector('.overlay-hint')
    const selection = document.querySelector('.overlay-selection')

    const exists = (el, name) => out.push({
      name: name + ' exists',
      ok: !!el,
      detail: el ? el.className : 'element not found'
    })

    exists(shade, 'shade')
    exists(hint, 'hint')
    exists(selection, 'selection')

    if (shade) {
      const cs = getComputedStyle(shade)
      out.push({
        name: 'shade is full-viewport',
        ok: cs.position === 'fixed' && cs.inset === '0px',
        detail: 'position=' + cs.position + ' inset=' + cs.inset
      })
      out.push({
        name: 'shade is visible (has a background)',
        ok: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent',
        detail: 'background=' + cs.backgroundColor
      })
    }

    if (body) {
      const bs = getComputedStyle(body)
      out.push({
        name: 'body cursor is crosshair',
        ok: bs.cursor === 'crosshair',
        detail: 'cursor=' + bs.cursor
      })
    }

    if (hint) {
      const hs = getComputedStyle(hint)
      out.push({
        name: 'hint has readable text and is positioned',
        ok: hs.position === 'fixed' && (hint.textContent || '').trim().length > 0,
        detail: 'position=' + hs.position + ' text="' + (hint.textContent || '').slice(0, 40) + '"'
      })
    }

    const stylesheets = Array.from(document.styleSheets).length
    out.push({
      name: 'page loaded at least one stylesheet',
      ok: stylesheets > 0,
      detail: stylesheets + ' stylesheet(s)'
    })

    return out
  })()`)

  const apiPresent: Check = await win.webContents.executeJavaScript(
    `({ name: 'preload API present', ok: typeof window.recorderApi?.submitRegion === 'function', detail: typeof window.recorderApi })`
  )
  checks.push(apiPresent)

  console.log('')
  console.log('check                                      result  detail')
  let passed = true
  for (const check of checks) {
    if (!check.ok) passed = false
    console.log(
      `${check.name.padEnd(42)} ${(check.ok ? 'PASS' : 'FAIL').padEnd(7)} ${check.detail}`
    )
  }

  if (consoleErrors.length > 0) {
    passed = false
    console.log('')
    console.log('renderer errors:')
    for (const message of consoleErrors) console.log('  ' + message)
  }

  console.log('')
  console.log('RESULT:', passed ? 'PASS' : 'FAIL')
  app.exit(passed ? 0 : 1)
}

app.whenReady().then(main).catch((error) => {
  console.error('[overlay] threw:', error)
  app.exit(1)
})

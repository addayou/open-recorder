/**
 * Full-display transparent overlay used to drag out a capture region.
 * Communicates the chosen rectangle back through the preload bridge, which
 * forwards it to the main process where the promise waiting on it resolves.
 */

import './overlay.css'
import { adoptLanguage, currentLanguage, t } from './i18n'

interface Point {
  x: number
  y: number
}

const root = document.querySelector<HTMLDivElement>('#overlay')!
root.innerHTML = `
  <div class="overlay-shade"></div>
  <div class="overlay-selection" hidden></div>
  <div class="overlay-hint"></div>
  <div class="overlay-size" hidden></div>
`

const selection = root.querySelector<HTMLDivElement>('.overlay-selection')!
const sizeLabel = root.querySelector<HTMLDivElement>('.overlay-size')!
const hint = root.querySelector<HTMLDivElement>('.overlay-hint')!

/** Filled once the shared language is known; keeps the raw key out of the UI. */
hint.textContent = t('overlay.hint')

void window.recorderApi.getLanguage().then((language) => {
  adoptLanguage(language)
  hint.textContent = t('overlay.hint')
  document.documentElement.lang = currentLanguage() === 'zh' ? 'zh-CN' : 'en'
})

let start: Point | null = null
let current: Point | null = null
let dragging = false

function normalize(a: Point, b: Point): { x: number; y: number; width: number; height: number } {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(Math.abs(b.x - a.x)),
    height: Math.round(Math.abs(b.y - a.y))
  }
}

function paint(): void {
  if (!start || !current) return
  const rect = normalize(start, current)

  selection.hidden = false
  selection.style.left = `${rect.x}px`
  selection.style.top = `${rect.y}px`
  selection.style.width = `${rect.width}px`
  selection.style.height = `${rect.height}px`

  sizeLabel.hidden = false
  sizeLabel.textContent = `${rect.width} × ${rect.height}`
  sizeLabel.style.left = `${rect.x + rect.width / 2 - 30}px`
  sizeLabel.style.top = `${Math.max(8, rect.y - 28)}px`

  hint.hidden = true
}

function finish(cancel: boolean): void {
  if (cancel || !start || !current) {
    window.recorderApi.submitRegion(null)
    return
  }

  const rect = normalize(start, current)
  if (rect.width < 8 || rect.height < 8) {
    window.recorderApi.submitRegion(null)
    return
  }

  // Reported in CSS pixels, relative to this overlay's display. The main process
  // converts them to capture-source pixels, because only it knows the scale
  // factor the capture track actually reports for that display.
  window.recorderApi.submitRegion({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height
  })
}

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return
  dragging = true
  start = { x: event.clientX, y: event.clientY }
  current = { ...start }
})

window.addEventListener('mousemove', (event) => {
  if (!dragging) return
  current = { x: event.clientX, y: event.clientY }
  paint()
})

window.addEventListener('mouseup', (event) => {
  if (!dragging) return
  dragging = false
  current = { x: event.clientX, y: event.clientY }
  finish(false)
})

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') finish(true)
})

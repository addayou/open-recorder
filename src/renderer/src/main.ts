import './style.css'
import { ScreenRecorder, EmptyRecordingError, recordingFileName, type RecordingStats } from './recorder'
import { LANGUAGES, adoptLanguage, currentLanguage, requestLanguage, t } from './i18n'
import type { CaptureSource, RegionRect } from '../../preload/index'
import type { Language } from '../../shared/i18n'

type Mode = 'screen' | 'window' | 'region'

interface AppState {
  sources: CaptureSource[]
  selected: CaptureSource | null
  mode: Mode
  region: RegionRect | null
  includeMic: boolean
  includeSystemAudio: boolean
  fps: number
  bitrateMbps: number
  recorder: ScreenRecorder | null
  previewStream: MediaStream | null
  lastSavedPath: string | null
}

const state: AppState = {
  sources: [],
  selected: null,
  mode: 'screen',
  region: null,
  includeMic: false,
  includeSystemAudio: true,
  fps: 30,
  bitrateMbps: 8,
  recorder: null,
  previewStream: null,
  lastSavedPath: null
}

const app = document.querySelector<HTMLDivElement>('#app')!
let toastTimer: number | undefined

/** CSS-pixel size per display id, filled once at startup. */
const displayCssSizes = new Map<string, { width: number; height: number }>()

function toast(message: string, isError = false): void {
  let el = document.querySelector<HTMLDivElement>('.toast')
  if (!el) {
    el = document.createElement('div')
    el.className = 'toast'
    document.body.appendChild(el)
  }
  el.textContent = message
  el.classList.toggle('error', isError)
  el.classList.add('show')
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => el?.classList.remove('show'), 3200)
}

function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function languageSwitcher(isRecording: boolean): string {
  const active = currentLanguage()
  return `
    <div class="lang-switch" role="group" aria-label="${escapeHtml(t('lang.label'))}">
      ${LANGUAGES.map(
        (item) => `
        <button
          class="lang-btn ${item.id === active ? 'active' : ''}"
          data-lang="${item.id}"
          ${isRecording ? 'disabled' : ''}
          title="${escapeHtml(item.label)}"
        >${escapeHtml(item.label)}</button>
      `
      ).join('')}
    </div>
  `
}

function render(): void {
  const isRecording = state.recorder !== null
  const isPaused = state.recorder?.stateName === 'paused'
  const screens = state.sources.filter((source) => source.kind === 'screen')
  const windows = state.sources.filter((source) => source.kind === 'window')

  app.innerHTML = `
    <div class="titlebar">
      <h1>${escapeHtml(t('app.title'))}</h1>
      <span class="badge">${escapeHtml(t('app.badge'))}</span>
      <div class="spacer"></div>
      ${languageSwitcher(isRecording)}
    </div>
    <div class="layout">
      <aside class="sidebar">
        <div class="sidebar-header">
          <h2>${escapeHtml(t('sidebar.captureSource'))}</h2>
          <div class="settings" style="gap: 10px;">
            <label class="field" style="gap: 5px;">
              <input type="radio" name="mode" value="screen" ${state.mode === 'screen' ? 'checked' : ''} ${isRecording ? 'disabled' : ''} />
              ${escapeHtml(t('mode.screen'))}
            </label>
            <label class="field" style="gap: 5px;">
              <input type="radio" name="mode" value="window" ${state.mode === 'window' ? 'checked' : ''} ${isRecording ? 'disabled' : ''} />
              ${escapeHtml(t('mode.window'))}
            </label>
            <label class="field" style="gap: 5px;">
              <input type="radio" name="mode" value="region" ${state.mode === 'region' ? 'checked' : ''} ${isRecording ? 'disabled' : ''} />
              ${escapeHtml(t('mode.region'))}
            </label>
          </div>
        </div>
        <div class="source-list">
          ${
            state.mode === 'region'
              ? `
                <div class="source-group-label">${escapeHtml(t('region.title'))}</div>
                <div style="padding: 10px 6px;">
                  <p style="font-size: 12px; color: var(--muted); line-height: 1.6; margin-bottom: 12px;">
                    ${
                      state.region
                        ? escapeHtml(
                            t('region.selected', {
                              width: state.region.width,
                              height: state.region.height,
                              x: state.region.x,
                              y: state.region.y
                            })
                          )
                        : escapeHtml(t('region.prompt'))
                    }
                  </p>
                  <button class="btn" id="pick-region" ${isRecording ? 'disabled' : ''}>
                    ${escapeHtml(state.region ? t('region.pickAgain') : t('region.select'))}
                  </button>
                </div>
              `
              : ''
          }
          ${
            state.mode !== 'window'
              ? `
                <div class="source-group-label">${escapeHtml(t('group.displays'))}</div>
                ${screens.map((source) => sourceItem(source)).join('')}
              `
              : ''
          }
          ${
            state.mode !== 'screen'
              ? `
                <div class="source-group-label">${escapeHtml(t('group.windows'))}</div>
                ${
                  windows.length > 0
                    ? windows.map((source) => sourceItem(source)).join('')
                    : `<p style="padding: 10px 6px; font-size: 12px; color: var(--muted);">${escapeHtml(t('windows.empty'))}</p>`
                }
              `
              : ''
          }
        </div>
        <div class="hint">${escapeHtml(t('sidebar.hint'))}</div>
      </aside>
      <main class="main">
        <div class="preview">
          ${
            isRecording
              ? `
                <div class="timer">
                  <span class="rec-dot ${isPaused ? 'paused' : ''}"></span>
                  <span id="timer-text">00:00</span>
                  <span style="color: var(--muted); font-weight: 400; font-size: 12px;" id="stats-text"></span>
                </div>
              `
              : ''
          }
          <video id="preview-video" autoplay muted playsinline style="${isRecording ? '' : 'display:none;'}"></video>
          ${
            isRecording
              ? ''
              : `
                <div class="empty-state">
                  <div class="icon">◉</div>
                  <p>${escapeHtml(t('empty.line1'))}<br />${escapeHtml(t('empty.line2'))}</p>
                </div>
              `
          }
        </div>
        <div class="controls">
          <div class="control-row">
            ${
              isRecording
                ? `
                  <button class="btn btn-danger" id="btn-stop">${escapeHtml(t('btn.stop'))}</button>
                  <button class="btn" id="btn-pause">${escapeHtml(isPaused ? t('btn.resume') : t('btn.pause'))}</button>
                `
                : `
                  <button class="btn btn-primary" id="btn-start">${escapeHtml(t('btn.start'))}</button>
                  <button class="btn" id="btn-refresh">${escapeHtml(t('btn.refresh'))}</button>
                `
            }
            <div class="spacer"></div>
            ${
              !isRecording && state.lastSavedPath
                ? `<button class="btn" id="btn-reveal">${escapeHtml(t('btn.reveal'))}</button>`
                : ''
            }
          </div>
          <div class="control-row">
            <div class="settings">
              <label class="switch">
                <input type="checkbox" id="opt-mic" ${state.includeMic ? 'checked' : ''} ${isRecording ? 'disabled' : ''} />
                ${escapeHtml(t('opt.microphone'))}
              </label>
              <label class="switch">
                <input type="checkbox" id="opt-sys" ${state.includeSystemAudio ? 'checked' : ''} ${isRecording ? 'disabled' : ''} />
                ${escapeHtml(t('opt.systemAudio'))}
              </label>
              <label class="field">
                ${escapeHtml(t('opt.fps'))}
                <select id="opt-fps" ${isRecording ? 'disabled' : ''}>
                  ${[15, 24, 30, 60].map((value) => `<option value="${value}" ${state.fps === value ? 'selected' : ''}>${value}</option>`).join('')}
                </select>
              </label>
              <label class="field">
                ${escapeHtml(t('opt.bitrate'))}
                <select id="opt-bitrate" ${isRecording ? 'disabled' : ''}>
                  ${[4, 8, 12, 20]
                    .map(
                      (value) =>
                        `<option value="${value}" ${state.bitrateMbps === value ? 'selected' : ''}>${escapeHtml(t('unit.mbps', { value }))}</option>`
                    )
                    .join('')}
                </select>
              </label>
            </div>
          </div>
        </div>
      </main>
    </div>
  `

  bindEvents()
  if (isRecording) attachPreview()
}

function sourceItem(source: CaptureSource): string {
  const selected = state.selected?.id === source.id
  return `
    <div class="source-item ${selected ? 'selected' : ''}" data-id="${escapeHtml(source.id)}">
      <img src="${source.thumbnail}" alt="" />
      <div class="source-meta">
        <span class="source-name">${escapeHtml(source.name)}</span>
        <span class="source-kind">${escapeHtml(t(source.kind === 'screen' ? 'kind.screen' : 'kind.window'))}</span>
      </div>
    </div>
  `
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function attachPreview(): void {
  const video = document.querySelector<HTMLVideoElement>('#preview-video')
  if (video && state.previewStream) {
    video.srcObject = state.previewStream
    video.style.display = ''
  }
}

async function changeLanguage(next: Language): Promise<void> {
  if (next === currentLanguage() || state.recorder) return

  const applied = await requestLanguage(next)
  document.documentElement.lang = applied === 'zh' ? 'zh-CN' : 'en'
  render()
}

function bindEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('.lang-btn').forEach((button) => {
    button.addEventListener('click', () => {
      void changeLanguage(button.dataset.lang as Language)
    })
  })

  document.querySelectorAll<HTMLInputElement>('input[name="mode"]').forEach((input) => {
    input.addEventListener('change', () => {
      state.mode = input.value as Mode
      if (state.mode !== 'region') state.region = null
      render()
    })
  })

  document.querySelectorAll<HTMLDivElement>('.source-item').forEach((item) => {
    item.addEventListener('click', () => {
      const id = item.dataset.id
      const found = state.sources.find((source) => source.id === id) ?? null
      state.selected = found
      render()
    })
  })

  document.querySelector('#btn-refresh')?.addEventListener('click', () => {
    void loadSources()
  })

  document.querySelector('#pick-region')?.addEventListener('click', () => {
    void pickRegion()
  })

  document.querySelector('#btn-start')?.addEventListener('click', () => {
    void startRecording()
  })

  document.querySelector('#btn-stop')?.addEventListener('click', () => {
    void stopRecording()
  })

  document.querySelector('#btn-pause')?.addEventListener('click', () => {
    const recorder = state.recorder
    if (!recorder) return
    if (recorder.stateName === 'paused') {
      recorder.resume()
    } else {
      recorder.pause()
    }
    render()
  })

  document.querySelector('#btn-reveal')?.addEventListener('click', () => {
    if (state.lastSavedPath) void window.recorderApi.reveal(state.lastSavedPath)
  })

  document.querySelector<HTMLInputElement>('#opt-mic')?.addEventListener('change', (event) => {
    state.includeMic = (event.target as HTMLInputElement).checked
  })

  document.querySelector<HTMLInputElement>('#opt-sys')?.addEventListener('change', (event) => {
    state.includeSystemAudio = (event.target as HTMLInputElement).checked
  })

  document.querySelector<HTMLSelectElement>('#opt-fps')?.addEventListener('change', (event) => {
    state.fps = Number((event.target as HTMLSelectElement).value)
  })

  document.querySelector<HTMLSelectElement>('#opt-bitrate')?.addEventListener('change', (event) => {
    state.bitrateMbps = Number((event.target as HTMLSelectElement).value)
  })
}

async function loadSources(): Promise<void> {
  try {
    state.sources = await window.recorderApi.listSources()
    if (!state.selected && state.sources.length > 0) {
      state.selected = state.sources[0]
    }
    if (state.selected) {
      state.selected =
        state.sources.find((source) => source.id === state.selected!.id) ?? state.sources[0] ?? null
    }
    render()
  } catch (error) {
    toast(t('toast.sourcesFailed', { error: String(error) }), true)
  }
}

async function pickRegion(): Promise<void> {
  const rect = await window.recorderApi.selectRegion()
  if (rect && rect.width > 4 && rect.height > 4) {
    state.region = rect
    render()
    toast(t('toast.regionSet', { width: rect.width, height: rect.height }))
  }
}

async function acquireStream(): Promise<{
  stream: MediaStream
  width: number
  height: number
  crop: RegionRect | null
}> {
  if (!state.selected) throw new Error(t('error.chooseSource'))

  if (state.mode === 'region' && !state.region) {
    throw new Error(t('error.pickRegion'))
  }

  await window.recorderApi.selectSource(state.selected.id)

  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: state.fps } as MediaTrackConstraints,
    audio: state.includeSystemAudio
  })

  const videoTrack = stream.getVideoTracks()[0]
  if (!videoTrack) throw new Error(t('error.noVideoTrack'))
  const settings = videoTrack.getSettings()

  const fullWidth = settings.width ?? 1920
  const fullHeight = settings.height ?? 1080

  // Region mode still captures the whole display, then crops each frame before
  // encoding. Cropping at capture time is not portable across platforms, while
  // cropping a VideoFrame is one code path everywhere.
  let crop: RegionRect | null = null
  let width = fullWidth
  let height = fullHeight

  const isWindowSource = state.selected?.kind === 'window'
  const wantsCrop = state.mode === 'region' && state.region

  if (wantsCrop && isWindowSource) {
    // A dragged region is a rectangle in screen space; a window capture is
    // already sized to that window, so the coordinates do not describe it.
    // Cropping here would slice an unrelated part of the window — and with a
    // scale factor derived from the display, it produced a near-zero crop that
    // the encoder silently refused, which is what surfaced as "no frames".
    // Recording the whole window is the meaningful result.
    console.warn(
      '[capture] ignoring the region selection because the source is a window; ' +
        'recording the full window instead'
    )
  } else if (wantsCrop && state.region) {
    // `state.region` is in CSS pixels of the display being recorded. The capture
    // track reports device pixels for that same display, so the scale factor is
    // the ratio of the two — deriving it from `window.screen` would be wrong
    // whenever the main window sits on a different display than the source.
    const display = state.selected?.displayId
      ? displayCssSize(state.selected.displayId)
      : { width: window.screen.width, height: window.screen.height }

    const scaleX = display.width > 0 ? fullWidth / display.width : 1
    const scaleY = display.height > 0 ? fullHeight / display.height : 1

    // YUV 4:2:0 keeps colour at half resolution, so a crop origin or size with
    // an odd component makes VideoFrame construction throw. Snapping here keeps
    // the whole pipeline even rather than only correcting at encode time.
    const even = (value: number): number => value - (value % 2)

    const cropX = even(Math.max(0, Math.min(Math.round(state.region.x * scaleX), fullWidth - 2)))
    const cropY = even(Math.max(0, Math.min(Math.round(state.region.y * scaleY), fullHeight - 2)))
    const cropW = Math.max(2, even(Math.min(Math.round(state.region.width * scaleX), fullWidth - cropX)))
    const cropH = Math.max(2, even(Math.min(Math.round(state.region.height * scaleY), fullHeight - cropY)))

    // A crop smaller than a few pixels cannot be encoded; treat it as "no crop"
    // rather than handing the encoder a degenerate frame size.
    if (cropW >= 16 && cropH >= 16) {
      crop = { x: cropX, y: cropY, width: cropW, height: cropH }
      width = cropW
      height = cropH
    }
  }

  return { stream, width, height, crop }
}

/** CSS-pixel size of one display, so region maths can undo the capture scale. */
function displayCssSize(displayId: string): { width: number; height: number } {
  const known = displayCssSizes.get(displayId)
  if (known) return known

  // `window.screen` does not identify which display it describes, so it is only
  // a safe fallback when the app has a single screen.
  return { width: window.screen.width, height: window.screen.height }
}

async function startRecording(): Promise<void> {
  let acquired: Awaited<ReturnType<typeof acquireStream>> | null = null

  try {
    acquired = await acquireStream()
    const videoTrack = acquired.stream.getVideoTracks()[0]

    let audioTrack: MediaStreamTrack | null = acquired.stream.getAudioTracks()[0] ?? null

    if (state.includeMic) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true })
        const micTrack = mic.getAudioTracks()[0]
        if (micTrack) {
          if (audioTrack) {
            // Mix system audio and microphone into one track so the muxer keeps
            // a single AAC stream, which every editor accepts.
            const ctx = new AudioContext({ sampleRate: 48000 })
            const destination = ctx.createMediaStreamDestination()
            ctx.createMediaStreamSource(new MediaStream([audioTrack])).connect(destination)
            ctx.createMediaStreamSource(new MediaStream([micTrack])).connect(destination)
            audioTrack = destination.stream.getAudioTracks()[0]
          } else {
            audioTrack = micTrack
          }
        }
      } catch {
        toast(t('toast.micUnavailable'), true)
      }
    }

    if (!state.includeSystemAudio && !state.includeMic) {
      audioTrack = null
    }

    // Even dimensions keep H.264/AVC happy across encoders.
    const width = Math.max(2, Math.floor(acquired.width / 2) * 2)
    const height = Math.max(2, Math.floor(acquired.height / 2) * 2)

    console.info(
      '[record] starting',
      JSON.stringify({
        mode: state.mode,
        sourceKind: state.selected?.kind,
        sourceName: state.selected?.name,
        capture: `${acquired.width}x${acquired.height}`,
        output: `${width}x${height}`,
        crop: acquired.crop,
        fps: state.fps,
        hasAudio: !!audioTrack
      })
    )

    const recorder = new ScreenRecorder({
      videoTrack,
      audioTrack,
      width,
      height,
      fps: state.fps,
      videoBitrate: state.bitrateMbps * 1_000_000,
      crop: acquired.crop
    })

    recorder.onUpdate((stats) => renderStats(stats))

    state.previewStream = acquired.stream
    state.recorder = recorder

    await recorder.start()

    videoTrack.addEventListener('ended', () => {
      void stopRecording()
    })

    render()
  } catch (error) {
    acquired?.stream.getTracks().forEach((track) => track.stop())
    state.recorder = null
    state.previewStream = null
    render()
    toast(describeCaptureError(error), true)
  }
}

function describeCaptureError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/permission|denied|NotAllowed/i.test(message)) {
    return t('error.permissionDenied')
  }
  if (/NotFound|Requested device not found/i.test(message)) {
    return t('error.sourceNotFound')
  }
  return t('error.startFailed', { message })
}

function renderStats(stats: RecordingStats): void {
  const timer = document.querySelector('#timer-text')
  const meta = document.querySelector('#stats-text')
  if (timer) timer.textContent = formatDuration(stats.durationMs)
  if (meta) meta.textContent = `· ${formatBytes(stats.bytesWritten)}`
}

async function stopRecording(): Promise<void> {
  const recorder = state.recorder
  if (!recorder) return

  try {
    const blob = await recorder.stop()
    state.recorder = null
    state.previewStream?.getTracks().forEach((track) => track.stop())
    state.previewStream = null

    const buffer = await blob.arrayBuffer()
    const result = await window.recorderApi.saveFile(recordingFileName(), buffer)

    if (result.saved && result.path) {
      state.lastSavedPath = result.path
      toast(t('toast.saved', { size: formatBytes(buffer.byteLength) }))
    } else {
      toast(t('toast.discarded'))
    }
  } catch (error) {
    // A take with no encoded frames is a normal outcome, not a bug, so it gets
    // an explanation instead of a raw exception string.
    if (error instanceof EmptyRecordingError) {
      toast(t('toast.emptyRecording'), true)
    } else {
      toast(t('toast.finishFailed', { error: String(error) }), true)
    }
    state.recorder = null
    state.previewStream?.getTracks().forEach((track) => track.stop())
    state.previewStream = null
  } finally {
    render()
  }
}

async function bootstrap(): Promise<void> {
  adoptLanguage(await window.recorderApi.getLanguage())
  document.documentElement.lang = currentLanguage() === 'zh' ? 'zh-CN' : 'en'

  // Drives title-bar metrics: only macOS reserves space for traffic lights.
  document.body.classList.add(`platform-${window.recorderApi.platform}`)

  for (const display of await window.recorderApi.getDisplaySizes()) {
    displayCssSizes.set(display.id, { width: display.width, height: display.height })
  }

  const support = await ScreenRecorder.probeSupport()
  if (!support.video) {
    toast(t('toast.noH264'), true)
  }

  await loadSources()
}

void bootstrap()

/**
 * Shared message catalogue and lookup for both the main and renderer processes.
 *
 * Kept dependency-free and environment-agnostic on purpose: the main process has
 * no `document`, the renderer has no `app`, and both need the same strings. Any
 * process-specific behaviour (persistence, menu rebuilds) lives in the caller.
 */

export type Language = 'en' | 'zh'

export const LANGUAGES: ReadonlyArray<{ id: Language; label: string }> = [
  { id: 'en', label: 'English' },
  { id: 'zh', label: '中文' }
]

const en = {
  'app.title': 'Open Recorder',
  'app.badge': 'No login · No limits',
  'lang.label': 'Language',

  'sidebar.captureSource': 'Capture source',
  'mode.screen': 'Screen',
  'mode.window': 'Window',
  'mode.region': 'Region',

  'region.title': 'Region',
  'region.selected': 'Selected {width} × {height} at ({x}, {y})',
  'region.prompt': 'Drag on the screen to pick an area.',
  'region.select': 'Select region',
  'region.pickAgain': 'Pick again',

  'group.displays': 'Displays',
  'group.windows': 'Windows',
  'windows.empty': 'No shareable windows found.',
  'sidebar.hint':
    'Recording runs entirely on this machine. Nothing is uploaded, and there is no account, trial timer, or watermark.',

  'kind.screen': 'screen',
  'kind.window': 'window',

  'empty.line1': 'Pick a source on the left, then press Start.',
  'empty.line2': 'Full screen, a single window, or a region.',

  'btn.stop': 'Stop & save',
  'btn.pause': 'Pause',
  'btn.resume': 'Resume',
  'btn.start': 'Start recording',
  'btn.refresh': 'Refresh sources',
  'btn.reveal': 'Show last file',

  'opt.microphone': 'Microphone',
  'opt.systemAudio': 'System audio',
  'opt.fps': 'FPS',
  'opt.bitrate': 'Bitrate',
  'unit.mbps': '{value} Mbps',

  'toast.sourcesFailed': 'Could not list sources: {error}',
  'toast.regionSet': 'Region set: {width} × {height}',
  'toast.micUnavailable': 'Microphone unavailable — recording screen only',
  'toast.saved': 'Saved {size}',
  'toast.discarded': 'Recording discarded',
  'toast.finishFailed': 'Could not finish recording: {error}',
  'toast.emptyRecording':
    'Nothing was captured — no frames were encoded. This happens when the screen never changed or capture stopped immediately. Try recording again and make sure something moves on screen.',
  'toast.noH264': 'This build of Electron cannot encode H.264. Recording is unavailable.',

  'error.chooseSource': 'Choose a capture source first',
  'error.pickRegion': 'Pick a region first',
  'error.noVideoTrack': 'No video track available',
  'error.permissionDenied':
    'Screen recording permission denied. Grant it in System Settings → Privacy & Security → Screen Recording, then restart the app.',
  'error.sourceNotFound': 'No capture source matched. Press Refresh sources and try again.',
  'error.startFailed': 'Could not start recording: {message}',

  'overlay.hint': 'Drag to select an area · Esc to cancel',

  'dialog.saveTitle': 'Save recording',
  'dialog.mp4Filter': 'MP4 Video',

  'menu.about': 'About {app}',
  'menu.hide': 'Hide {app}',
  'menu.hideOthers': 'Hide Others',
  'menu.showAll': 'Show All',
  'menu.quit': 'Quit {app}',
  'menu.edit': 'Edit',
  'menu.undo': 'Undo',
  'menu.redo': 'Redo',
  'menu.cut': 'Cut',
  'menu.copy': 'Copy',
  'menu.paste': 'Paste',
  'menu.selectAll': 'Select All',
  'menu.view': 'View',
  'menu.reload': 'Reload',
  'menu.devTools': 'Toggle Developer Tools',
  'menu.actualSize': 'Actual Size',
  'menu.zoomIn': 'Zoom In',
  'menu.zoomOut': 'Zoom Out',
  'menu.fullscreen': 'Toggle Full Screen',
  'menu.window': 'Window',
  'menu.minimize': 'Minimize',
  'menu.zoom': 'Zoom',
  'menu.front': 'Bring All to Front',
  'menu.close': 'Close'
} as const

export type MessageKey = keyof typeof en

const zh: Record<MessageKey, string> = {
  'app.title': 'Open Recorder',
  'app.badge': '免登录 · 无限制',
  'lang.label': '界面语言',

  'sidebar.captureSource': '录制源',
  'mode.screen': '全屏',
  'mode.window': '窗口',
  'mode.region': '区域',

  'region.title': '区域',
  'region.selected': '已选择 {width} × {height}，位置 ({x}, {y})',
  'region.prompt': '在屏幕上拖拽以框选区域。',
  'region.select': '框选区域',
  'region.pickAgain': '重新框选',

  'group.displays': '显示器',
  'group.windows': '窗口',
  'windows.empty': '没有找到可共享的窗口。',
  'sidebar.hint': '录制完全在本机进行，不上传任何内容，也没有账号、试用倒计时或水印。',

  'kind.screen': '显示器',
  'kind.window': '窗口',

  'empty.line1': '在左侧选择一个源，然后点击开始。',
  'empty.line2': '支持全屏、单个窗口或自定义区域。',

  'btn.stop': '停止并保存',
  'btn.pause': '暂停',
  'btn.resume': '继续',
  'btn.start': '开始录制',
  'btn.refresh': '刷新录制源',
  'btn.reveal': '显示上次文件',

  'opt.microphone': '麦克风',
  'opt.systemAudio': '系统声音',
  'opt.fps': '帧率',
  'opt.bitrate': '码率',
  'unit.mbps': '{value} Mbps',

  'toast.sourcesFailed': '无法获取录制源：{error}',
  'toast.regionSet': '区域已设置：{width} × {height}',
  'toast.micUnavailable': '麦克风不可用，仅录制画面',
  'toast.saved': '已保存 {size}',
  'toast.discarded': '已放弃本次录制',
  'toast.finishFailed': '无法完成录制：{error}',
  'toast.emptyRecording': '没有录到任何画面 —— 编码器未产生任何帧。屏幕没有任何变化或录制被立即停止时会出现这种情况。请重新录制，并确保录制期间屏幕上有变化。',
  'toast.noH264': '当前 Electron 构建无法编码 H.264，录制不可用。',

  'error.chooseSource': '请先选择一个录制源',
  'error.pickRegion': '请先框选区域',
  'error.noVideoTrack': '没有可用的视频轨道',
  'error.permissionDenied':
    '屏幕录制权限被拒绝。请在「系统设置 → 隐私与安全性 → 屏幕录制」中授权，然后重启应用。',
  'error.sourceNotFound': '没有匹配的录制源，请点击「刷新录制源」后重试。',
  'error.startFailed': '无法开始录制：{message}',

  'overlay.hint': '拖拽框选区域 · Esc 取消',

  'dialog.saveTitle': '保存录制文件',
  'dialog.mp4Filter': 'MP4 视频',

  'menu.about': '关于 {app}',
  'menu.hide': '隐藏 {app}',
  'menu.hideOthers': '隐藏其他',
  'menu.showAll': '显示全部',
  'menu.quit': '退出 {app}',
  'menu.edit': '编辑',
  'menu.undo': '撤销',
  'menu.redo': '重做',
  'menu.cut': '剪切',
  'menu.copy': '复制',
  'menu.paste': '粘贴',
  'menu.selectAll': '全选',
  'menu.view': '显示',
  'menu.reload': '重新载入',
  'menu.devTools': '开发者工具',
  'menu.actualSize': '实际大小',
  'menu.zoomIn': '放大',
  'menu.zoomOut': '缩小',
  'menu.fullscreen': '进入全屏',
  'menu.window': '窗口',
  'menu.minimize': '最小化',
  'menu.zoom': '缩放',
  'menu.front': '前置全部窗口',
  'menu.close': '关闭'
}

const dictionaries: Record<Language, Record<MessageKey, string>> = { en, zh }

export function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'zh'
}

/** True when the tag names a Chinese locale, e.g. `zh-CN` or `zh-Hans`. */
export function isChineseLocale(tag: string): boolean {
  return /^zh\b/i.test(tag)
}

/**
 * Picks a starting language from an explicit preference, then the OS locale,
 * then English. Accepts either a single tag or an Electron locale string.
 */
export function detectLanguage(osLocale?: string): Language {
  if (osLocale && isChineseLocale(osLocale)) return 'zh'

  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return isChineseLocale(navigator.language) ? 'zh' : 'en'
  }

  return 'en'
}

/**
 * Looks up a message and substitutes `{name}` placeholders. A missing key falls
 * back to English rather than showing the raw key, and an unknown placeholder is
 * left untouched so a typo is visible instead of silently dropped.
 */
export function translate(
  language: Language,
  key: MessageKey,
  params?: Record<string, string | number>
): string {
  const template = dictionaries[language]?.[key] ?? en[key] ?? key
  if (!params) return template

  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole
  )
}

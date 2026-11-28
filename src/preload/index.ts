import { contextBridge, ipcRenderer } from 'electron'
import type { Language } from '../shared/i18n'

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

const api = {
  listSources: (): Promise<CaptureSource[]> => ipcRenderer.invoke('capture:list-sources'),
  selectSource: (sourceId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('capture:select-source', sourceId),
  clearSource: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('capture:clear-source'),
  selectRegion: (): Promise<RegionRect | null> => ipcRenderer.invoke('region:select'),
  submitRegion: (rect: RegionRect | null): void => ipcRenderer.send('region:result', rect),

  /**
   * CSS-pixel size of every display, keyed by display id. Used to turn a region
   * drawn in CSS pixels into the device pixels a capture track reports.
   */
  getDisplaySizes: (): Promise<Array<{ id: string; width: number; height: number }>> =>
    ipcRenderer.invoke('display:css-sizes'),
  saveFile: (
    name: string,
    data: ArrayBuffer
  ): Promise<{ saved: boolean; path?: string }> => ipcRenderer.invoke('file:save', { name, data }),
  reveal: (path: string): Promise<void> => ipcRenderer.invoke('shell:reveal', path),

  /** Current UI language, resolved and persisted by the main process. */
  getLanguage: (): Promise<Language> => ipcRenderer.invoke('i18n:get'),
  /** Persists the choice, rebuilds the native menu, returns the applied value. */
  setLanguage: (language: Language): Promise<Language> => ipcRenderer.invoke('i18n:set', language),

  /**
   * Host platform, read synchronously so the first paint already has the right
   * title-bar metrics. Layout depends on it: macOS draws traffic lights inside
   * the content area, Windows and Linux use the native frame above it.
   */
  platform: process.platform
}

contextBridge.exposeInMainWorld('recorderApi', api)

export type RecorderApi = typeof api

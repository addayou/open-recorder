import type { RecorderApi } from '../../preload/index'

declare global {
  interface Window {
    recorderApi: RecorderApi
  }
}

export {}

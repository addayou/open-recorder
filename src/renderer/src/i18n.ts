/**
 * Renderer-side view of the shared catalogue.
 *
 * The main process owns the persisted choice, so this module just caches the
 * current language and re-renders on change. Keeping the lookup in `shared/`
 * means the native menu and the DOM can never disagree about a string.
 */

import {
  detectLanguage,
  isLanguage,
  translate,
  LANGUAGES,
  type Language,
  type MessageKey
} from '../../shared/i18n'

export { LANGUAGES }
export type { Language, MessageKey }

let current: Language = detectLanguage()

export function currentLanguage(): Language {
  return current
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(current, key, params)
}

/**
 * Adopts the language resolved by the main process. Called once at startup so a
 * saved preference wins over `navigator.language`.
 */
export function adoptLanguage(language: unknown): void {
  if (isLanguage(language)) current = language
}

/**
 * Persists through the main process and only adopts the value it confirms, so a
 * failed save cannot leave the UI in a language the menu is not using.
 */
export async function requestLanguage(language: Language): Promise<Language> {
  const applied = await window.recorderApi.setLanguage(language)
  adoptLanguage(applied)
  return current
}

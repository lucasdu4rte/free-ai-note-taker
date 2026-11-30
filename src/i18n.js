// Pure code shared by the main process, the windows and the transcription worker, so it must not import Node or Electron modules.
import { MESSAGES } from './messages.js'

export const UI_LANGUAGES = { 'pt-BR': 'Português (Brasil)', en: 'English' }
export const UI_LANGUAGE_PREFERENCES = ['system', ...Object.keys(UI_LANGUAGES)]
const DEFAULT_LOCALE = 'pt-BR'
const FALLBACK_LOCALE = 'en'

// Languages offered for the meeting audio and the summary. Whisper and the chat models handle all of them.
export const CONTENT_LANGUAGES = ['pt', 'en', 'es', 'fr', 'de', 'it', 'nl', 'pl', 'ru', 'uk', 'tr', 'ar', 'hi', 'zh', 'ja', 'ko']
export const isContentLanguage = (code) => CONTENT_LANGUAGES.includes(code)

let locale = DEFAULT_LOCALE

export const getLocale = () => locale
export const setLocale = (next) => (locale = UI_LANGUAGES[next] ? next : FALLBACK_LOCALE)

const baseLanguage = (tag) => tag.split(/[-_]/)[0].toLowerCase()

export function resolveUiLocale(preference, systemLanguages = []) {
  if (UI_LANGUAGES[preference]) return preference
  for (const language of systemLanguages) {
    const match = Object.keys(UI_LANGUAGES).find((candidate) => baseLanguage(candidate) === baseLanguage(language))
    if (match) return match
  }
  return FALLBACK_LOCALE
}

export const hasMessage = (key) => key in MESSAGES[locale] || key in MESSAGES[DEFAULT_LOCALE]

export function t(key, params = {}) {
  const template = MESSAGES[locale][key] ?? MESSAGES[DEFAULT_LOCALE][key] ?? key
  return template.replace(/\{(\w+)\}/g, (placeholder, name) => (name in params ? String(params[name]) : placeholder))
}

export const languageName = (code, displayLocale = locale) => new Intl.DisplayNames([displayLocale], { type: 'language' }).of(code)

export function languageLabel(code) {
  const name = languageName(code)
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
}

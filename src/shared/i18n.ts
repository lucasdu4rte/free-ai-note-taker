// Pure code shared by the main process, the windows and the transcription worker, so it must not import Node or Electron modules.
import { MESSAGES } from './messages.ts'

export const UI_LANGUAGES: Record<string, string> = { 'pt-BR': 'Português (Brasil)', en: 'English' }
const messages: Record<string, Record<string, string>> = MESSAGES
export const UI_LANGUAGE_PREFERENCES = ['system', ...Object.keys(UI_LANGUAGES)]
const DEFAULT_LOCALE = 'pt-BR'
const FALLBACK_LOCALE = 'en'

// Languages offered for the meeting audio and the summary. Whisper and the chat models handle all of them.
export const CONTENT_LANGUAGES = ['pt', 'en', 'es', 'fr', 'de', 'it', 'nl', 'pl', 'ru', 'uk', 'tr', 'ar', 'hi', 'zh', 'ja', 'ko']
export const isContentLanguage = (code: unknown): code is string => typeof code === 'string' && CONTENT_LANGUAGES.includes(code)

let locale = DEFAULT_LOCALE

export const getLocale = () => locale
export const setLocale = (next: string) => (locale = UI_LANGUAGES[next] ? next : FALLBACK_LOCALE)

const baseLanguage = (tag: string) => tag.split(/[-_]/)[0].toLowerCase()

export function resolveUiLocale(preference: string, systemLanguages: string[] = []): string {
  if (UI_LANGUAGES[preference]) return preference
  for (const language of systemLanguages) {
    const match = Object.keys(UI_LANGUAGES).find((candidate) => baseLanguage(candidate) === baseLanguage(language))
    if (match) return match
  }
  return FALLBACK_LOCALE
}

export const hasMessage = (key: string) => key in messages[locale]! || key in messages[DEFAULT_LOCALE]!

export type MessageParams = Record<string, string | number | null | undefined>

export function t(key: string, params: MessageParams = {}): string {
  const template = messages[locale]?.[key] ?? messages[DEFAULT_LOCALE]?.[key] ?? key
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => (name in params ? String(params[name]) : placeholder))
}

export const languageName = (code: string, displayLocale = locale) => new Intl.DisplayNames([displayLocale], { type: 'language' }).of(code) ?? code

export function languageLabel(code: string) {
  const name = languageName(code)
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
}

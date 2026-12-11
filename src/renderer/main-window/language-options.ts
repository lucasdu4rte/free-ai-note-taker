import { CONTENT_LANGUAGES, getLocale, languageLabel, t } from '../../shared/i18n.ts'

export const sortedLanguageOptions = () => CONTENT_LANGUAGES.map((code) => new Option(languageLabel(code), code)).sort((a, b) => a.text.localeCompare(b.text, getLocale()))
export const summaryLanguageName = (code: string) => (code ? languageLabel(code) : t('summaryLanguage.auto'))

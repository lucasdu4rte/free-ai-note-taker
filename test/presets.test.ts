import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withSettingsDefaults } from '../src/shared/presets.ts'
import type { SavedSettings } from '../src/shared/presets.ts'

const settingsFromDisk = (saved: object) => withSettingsDefaults(saved as SavedSettings)

test('settings saved before reserves existed get none and the time limit of their service', () => {
  const transcription = { provider: 'local', apiKey: '' }
  const saved = { transcription, llm: { provider: 'gemini', apiKey: 'k', model: 'gemini-3.8-flash', baseURL: 'u', mode: '' } }

  const settings = settingsFromDisk(saved)

  assert.deepEqual(settings.llmFallbacks, [])
  assert.equal(settings.llm.timeoutSeconds, '30')
  assert.equal(settings.llm.apiKey, 'k')
  assert.equal(settings.transcription, transcription)
  assert.equal(settingsFromDisk({ ...saved, llm: { provider: 'ollama' } }).llm.timeoutSeconds, '0')
  assert.equal(settingsFromDisk({ ...saved, llm: { provider: 'removed-service' } }).llm.timeoutSeconds, '30')
})

test('a time limit and reserves the user chose are kept', () => {
  const settings = settingsFromDisk({
    transcription: {},
    llm: { provider: 'gemini', timeoutSeconds: '0' },
    llmFallbacks: [{ provider: 'groq' }],
  })

  assert.equal(settings.llm.timeoutSeconds, '0')
  assert.deepEqual(settings.llmFallbacks, [{ timeoutSeconds: '30', provider: 'groq' }])
})

test('each provider keeps its last config, and the providers in use win over older ones', () => {
  const settings = settingsFromDisk({
    transcription: {},
    llm: { provider: 'gemini', apiKey: 'new' },
    llmProfiles: { gemini: { provider: 'gemini', apiKey: 'old' }, anthropic: { provider: 'anthropic', apiKey: 'a' } },
  })

  assert.equal(settings.llmProfiles.gemini.apiKey, 'new')
  assert.notEqual(settings.llmProfiles.gemini, settings.llm)
  assert.equal(settings.llmProfiles.anthropic.apiKey, 'a')
  assert.equal(settings.llmProfiles.anthropic.timeoutSeconds, '30')
})

test('each transcription provider keeps its last config too', () => {
  const settings = settingsFromDisk({
    transcription: { provider: 'groq', apiKey: 'new' },
    transcriptionProfiles: { groq: { provider: 'groq', apiKey: 'old' }, openai: { provider: 'openai', apiKey: 'o' } },
    llm: { provider: 'gemini' },
  })

  assert.equal(settings.transcriptionProfiles.groq.apiKey, 'new')
  assert.notEqual(settings.transcriptionProfiles.groq, settings.transcription)
  assert.equal(settings.transcriptionProfiles.openai.apiKey, 'o')
  assert.deepEqual(settingsFromDisk({ transcription: {}, llm: { provider: 'gemini' } }).transcriptionProfiles, {})
})

test('the summary language is kept only when it is one the app offers', () => {
  assert.equal(settingsFromDisk({ transcription: {}, llm: { provider: 'gemini' } }).summaryLanguage, '')
  assert.equal(settingsFromDisk({ transcription: {}, llm: { provider: 'gemini' }, summaryLanguage: 'en' }).summaryLanguage, 'en')
  assert.equal(settingsFromDisk({ transcription: {}, llm: { provider: 'gemini' }, summaryLanguage: 'xx' }).summaryLanguage, '')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSettingsStore } from '../src/main/app/settings-store.ts'
import { DEFAULT_SETTINGS, TRANSCRIPTION_PRESETS, fromPreset, llmFromPreset, withSettingsDefaults } from '../src/shared/presets.ts'
import type { Settings } from '../src/shared/types.ts'

const LLM_KEY = 'sk-llm-secret'
const FALLBACK_KEY = 'sk-fallback-secret'
const TRANSCRIPTION_KEY = 'gsk-transcription-secret'
const PLAIN_KEYS = [LLM_KEY, FALLBACK_KEY, TRANSCRIPTION_KEY]

const toHex = (text: string) => Buffer.from(text).toString('hex')
const fromHex = (stored: string) => Buffer.from(stored, 'hex').toString()

function storeInTempDir() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-store-test-')), 'user-data', 'settings.json')
  const encrypted: string[] = []
  const decrypted: string[] = []
  const store = createSettingsStore({
    file: () => file,
    encrypt: async (text) => {
      encrypted.push(text)
      return toHex(text)
    },
    decrypt: async (stored) => {
      decrypted.push(stored)
      return fromHex(stored)
    },
  })
  return { file, encrypted, decrypted, ...store }
}

const settingsWithKeys = (): Settings => ({
  ...DEFAULT_SETTINGS,
  transcription: { ...fromPreset(TRANSCRIPTION_PRESETS, 'groq'), apiKey: TRANSCRIPTION_KEY },
  llm: { ...llmFromPreset('gemini'), apiKey: LLM_KEY },
  llmFallbacks: [{ ...llmFromPreset('openai'), apiKey: FALLBACK_KEY }],
})

const storedConfigs = (file: string) => {
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Settings
  return [stored.transcription, ...Object.values(stored.transcriptionProfiles), stored.llm, ...stored.llmFallbacks, ...Object.values(stored.llmProfiles)]
}

test('without a settings file the defaults are loaded', async () => {
  const { file, decrypted, loadSettings } = storeInTempDir()

  const settings = await loadSettings()

  assert.deepEqual(settings, DEFAULT_SETTINGS)
  assert.deepEqual(decrypted, [])
  assert.equal(fs.existsSync(file), false)
})

test('saved API keys come back through the injected encrypt and decrypt', async () => {
  const { encrypted, decrypted, loadSettings, saveSettings } = storeInTempDir()

  await saveSettings(settingsWithKeys())
  const settings = await loadSettings()

  assert.deepEqual(settings, withSettingsDefaults(settingsWithKeys()))
  assert.equal(settings.transcription.apiKey, TRANSCRIPTION_KEY)
  assert.equal(settings.transcriptionProfiles.groq.apiKey, TRANSCRIPTION_KEY)
  assert.equal(settings.llm.apiKey, LLM_KEY)
  assert.equal(settings.llmProfiles.gemini.apiKey, LLM_KEY)
  assert.equal(settings.llmFallbacks[0].apiKey, FALLBACK_KEY)
  assert.equal(settings.llmProfiles.openai.apiKey, FALLBACK_KEY)
  assert.deepEqual([...new Set(encrypted)].sort(), [...PLAIN_KEYS].sort())
  assert.deepEqual([...new Set(decrypted)].sort(), PLAIN_KEYS.map(toHex).sort())
})

test('the settings file holds only encrypted API keys', async () => {
  const { file, saveSettings } = storeInTempDir()

  await saveSettings(settingsWithKeys())

  const text = fs.readFileSync(file, 'utf8')
  for (const key of PLAIN_KEYS) assert.equal(text.includes(key), false, `${key} was stored as plain text`)
  assert.deepEqual([...new Set(storedConfigs(file).map((config) => config.apiKey))].sort(), PLAIN_KEYS.map(toHex).sort())
})

test('saving does not change the settings it was given', async () => {
  const { saveSettings } = storeInTempDir()
  const settings = settingsWithKeys()

  await saveSettings(settings)

  assert.deepEqual(settings, settingsWithKeys())
})

test('empty API keys stay empty and are never encrypted or decrypted', async () => {
  const { file, encrypted, decrypted, loadSettings, saveSettings } = storeInTempDir()

  await saveSettings(DEFAULT_SETTINGS)
  const settings = await loadSettings()

  assert.deepEqual(
    storedConfigs(file).map((config) => config.apiKey),
    ['', '', '', ''],
  )
  assert.equal(settings.transcription.apiKey, '')
  assert.equal(settings.llm.apiKey, '')
  assert.deepEqual(encrypted, [])
  assert.deepEqual(decrypted, [])
})

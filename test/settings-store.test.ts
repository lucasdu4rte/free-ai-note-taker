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

const DAMAGED_AT = new Date('2026-03-04T05:06:07.000Z')
const DAMAGED_COPY = 'settings.damaged-2026-03-04T05-06-07-000Z.json'

function storeInTempDir({ unreadable = [] }: { unreadable?: string[] } = {}) {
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
      if (unreadable.includes(fromHex(stored))) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.')
      return fromHex(stored)
    },
    now: () => DAMAGED_AT,
  })
  return { file, encrypted, decrypted, ...store }
}

function writeSettingsFile(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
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

test('a settings file cut short loads the defaults and is kept aside under another name', async () => {
  const { file, loadSettings, takeProblems } = storeInTempDir()
  const damaged = '{ "transcription": { "provider": "gro'
  writeSettingsFile(file, damaged)

  const settings = await loadSettings()

  const keptAt = path.join(path.dirname(file), DAMAGED_COPY)
  assert.deepEqual(settings, DEFAULT_SETTINGS)
  assert.equal(fs.existsSync(file), false)
  assert.equal(fs.readFileSync(keptAt, 'utf8'), damaged)
  assert.deepEqual(takeProblems(), [{ kind: 'damaged-file', keptAt }])
})

test('an empty settings file and one that holds something else are treated as damaged too', async () => {
  for (const content of ['', '[]', '{}', '"settings"', '{ "transcription": {}, "llm": {} }']) {
    const { file, loadSettings, takeProblems } = storeInTempDir()
    writeSettingsFile(file, content)

    assert.deepEqual(await loadSettings(), DEFAULT_SETTINGS, content)
    assert.deepEqual(
      takeProblems().map((problem) => problem.kind),
      ['damaged-file'],
      content,
    )
  }
})

test('saving after a damaged file does not touch the copy kept aside', async () => {
  const { file, loadSettings, saveSettings } = storeInTempDir()
  writeSettingsFile(file, '{ not json')
  await loadSettings()

  await saveSettings(settingsWithKeys())

  assert.equal(fs.readFileSync(path.join(path.dirname(file), DAMAGED_COPY), 'utf8'), '{ not json')
  assert.equal((await loadSettings()).llm.apiKey, LLM_KEY)
})

test('a damaged file is reported once, however many times the settings are loaded', async () => {
  const { file, loadSettings, takeProblems } = storeInTempDir()
  writeSettingsFile(file, '{ not json')

  await loadSettings()
  await loadSettings()

  assert.equal(takeProblems().length, 1)
  await loadSettings()
  assert.deepEqual(takeProblems(), [])
})

test('an API key that cannot be decrypted comes back empty and the rest of the settings still load', async () => {
  const { loadSettings, saveSettings, takeProblems } = storeInTempDir({ unreadable: [LLM_KEY] })
  await saveSettings({ ...settingsWithKeys(), summaryLanguage: 'en' })

  const settings = await loadSettings()

  assert.equal(settings.llm.apiKey, '')
  assert.equal(settings.llmProfiles.gemini.apiKey, '')
  assert.equal(settings.llm.model, llmFromPreset('gemini').model)
  assert.equal(settings.transcription.apiKey, TRANSCRIPTION_KEY)
  assert.equal(settings.llmFallbacks[0].apiKey, FALLBACK_KEY)
  assert.equal(settings.summaryLanguage, 'en')
  assert.deepEqual(takeProblems(), [{ kind: 'unreadable-key', section: 'llm', provider: 'gemini' }])
})

test('saving while an API key cannot be read keeps the stored key, which works again once it can be read', async () => {
  const unreadable = [LLM_KEY]
  const { file, loadSettings, saveSettings } = storeInTempDir({ unreadable })
  await saveSettings(settingsWithKeys())

  const loaded = await loadSettings()
  await saveSettings({ ...loaded, summaryLanguage: 'en' })

  assert.ok(storedConfigs(file).some((config) => config.apiKey === toHex(LLM_KEY)))
  unreadable.length = 0
  const later = await loadSettings()
  assert.equal(later.llm.apiKey, LLM_KEY)
  assert.equal(later.summaryLanguage, 'en')
})

test('a key typed again replaces the one that could not be read', async () => {
  const { file, loadSettings, saveSettings } = storeInTempDir({ unreadable: [LLM_KEY] })
  await saveSettings(settingsWithKeys())

  const loaded = await loadSettings()
  await saveSettings({ ...loaded, llm: { ...loaded.llm, apiKey: 'sk-typed-again' }, llmProfiles: {} })
  await saveSettings({ ...(await loadSettings()), llm: { ...loaded.llm, apiKey: '' }, llmProfiles: {} })

  assert.equal(
    storedConfigs(file).some((config) => config.apiKey === toHex(LLM_KEY)),
    false,
  )
})

test('an unreadable API key is reported once per run, not on every load', async () => {
  const { loadSettings, saveSettings, takeProblems } = storeInTempDir({ unreadable: [LLM_KEY, TRANSCRIPTION_KEY] })
  await saveSettings(settingsWithKeys())

  await loadSettings()
  assert.deepEqual(takeProblems(), [
    { kind: 'unreadable-key', section: 'transcription', provider: 'groq' },
    { kind: 'unreadable-key', section: 'llm', provider: 'gemini' },
  ])

  await loadSettings()
  assert.deepEqual(takeProblems(), [])
})

test('saving replaces the file in one step and leaves no temporary file behind', async () => {
  const { file, loadSettings, saveSettings } = storeInTempDir()
  await saveSettings(DEFAULT_SETTINGS)
  // What a crash in the middle of an earlier save would leave next to the settings.
  fs.writeFileSync(`${file}.tmp`, '{ "transcription": { "prov')

  await saveSettings(settingsWithKeys())

  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json'])
  assert.equal((await loadSettings()).llm.apiKey, LLM_KEY)
})

test('a save that fails halfway leaves the previous settings readable', async () => {
  const { file, loadSettings, saveSettings, takeProblems } = storeInTempDir()
  await saveSettings(settingsWithKeys())
  // A folder where the temporary file goes makes the write fail before the settings are replaced.
  fs.mkdirSync(`${file}.tmp`)

  await assert.rejects(saveSettings({ ...settingsWithKeys(), summaryLanguage: 'en' }))

  const settings = await loadSettings()
  assert.equal(settings.summaryLanguage, '')
  assert.equal(settings.llm.apiKey, LLM_KEY)
  assert.deepEqual(takeProblems(), [])
})

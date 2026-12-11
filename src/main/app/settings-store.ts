import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, withSettingsDefaults } from '../../shared/presets.ts'
import { readIfExists } from '../meetings/meeting-files.ts'
import type { SavedSettings } from '../../shared/presets.ts'
import type { Settings } from '../../shared/types.ts'

export interface SettingsStoreOptions {
  file: () => string
  encrypt: (text: string) => Promise<string>
  decrypt: (stored: string) => Promise<string>
}

export interface SettingsStore {
  loadSettings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<void>
}

const configsWithKeys = (settings: Settings) => [
  settings.transcription,
  ...Object.values(settings.transcriptionProfiles),
  settings.llm,
  ...settings.llmFallbacks,
  ...Object.values(settings.llmProfiles),
]

export function createSettingsStore({ file, encrypt, decrypt }: SettingsStoreOptions): SettingsStore {
  async function loadSettings() {
    const saved = JSON.parse(readIfExists(file()) ?? 'null') as SavedSettings | null
    if (!saved) return DEFAULT_SETTINGS
    const settings = withSettingsDefaults(saved)
    for (const config of configsWithKeys(settings)) {
      config.apiKey = config.apiKey ? await decrypt(config.apiKey) : ''
    }
    return settings
  }

  async function saveSettings(settings: Settings) {
    const stored = withSettingsDefaults(structuredClone(settings))
    for (const config of configsWithKeys(stored)) {
      config.apiKey = config.apiKey ? await encrypt(config.apiKey) : ''
    }
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), JSON.stringify(stored, null, 2))
  }

  return { loadSettings, saveSettings }
}

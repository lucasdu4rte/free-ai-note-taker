import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, withSettingsDefaults } from '../../shared/presets.ts'
import { readIfExists } from '../meetings/meeting-files.ts'
import type { SavedSettings } from '../../shared/presets.ts'
import type { LlmConfig, Settings, SettingsProblem, SettingsSection, TranscriptionConfig } from '../../shared/types.ts'

export interface SettingsStoreOptions {
  file: () => string
  encrypt: (text: string) => Promise<string>
  decrypt: (stored: string) => Promise<string>
  now?: () => Date
}

export interface SettingsStore {
  loadSettings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<void>
  /** What loading could not read since the last call. Each problem is handed out once, so the user is told once. */
  takeProblems(): SettingsProblem[]
}

interface ConfigWithKey {
  section: SettingsSection
  config: TranscriptionConfig | LlmConfig
}

const inSection = (section: SettingsSection, configs: (TranscriptionConfig | LlmConfig)[]): ConfigWithKey[] => configs.map((config) => ({ section, config }))

const configsWithKeys = (settings: Settings) => [
  ...inSection('transcription', [settings.transcription, ...Object.values(settings.transcriptionProfiles)]),
  ...inSection('llm', [settings.llm, ...settings.llmFallbacks, ...Object.values(settings.llmProfiles)]),
]

const hasProvider = (config: unknown) => typeof config === 'object' && config !== null && 'provider' in config && typeof config.provider === 'string'

const looksLikeSettings = (saved: unknown): saved is SavedSettings =>
  typeof saved === 'object' && saved !== null && 'transcription' in saved && 'llm' in saved && hasProvider(saved.transcription) && hasProvider(saved.llm)

function parseSettings(text: string | undefined) {
  const saved: unknown = JSON.parse(text ?? 'null')
  if (saved === null) return null
  if (!looksLikeSettings(saved)) throw new Error('The settings file does not hold settings')
  return withSettingsDefaults(saved)
}

// The temporary file sits in the same folder so the rename never crosses disks, and a crash mid-write leaves the old file whole.
function writeAtomically(target: string, text: string) {
  const temporary = `${target}.tmp`
  const fd = fs.openSync(temporary, 'w')
  try {
    fs.writeSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(temporary, target)
}

export function createSettingsStore({ file, encrypt, decrypt, now = () => new Date() }: SettingsStoreOptions): SettingsStore {
  const knownProblems = new Set<string>()
  const untoldProblems: SettingsProblem[] = []

  function noteProblem(problem: SettingsProblem) {
    const identity = JSON.stringify(problem)
    if (knownProblems.has(identity)) return
    knownProblems.add(identity)
    untoldProblems.push(problem)
  }

  // Moved under a name no save writes to, so the user can still recover what was in it.
  function setDamagedFileAside() {
    const { dir, name, ext } = path.parse(file())
    const aside = path.join(dir, `${name}.damaged-${now().toISOString().replace(/[:.]/g, '-')}${ext}`)
    try {
      fs.renameSync(file(), aside)
      return aside
    } catch {
      return file()
    }
  }

  function readSavedSettings() {
    try {
      return parseSettings(readIfExists(file()))
    } catch {
      noteProblem({ kind: 'damaged-file', keptAt: setDamagedFileAside() })
      return null
    }
  }

  // A key that could not be decrypted is written back as it was stored: the refusal may be temporary (a keychain
  // prompt the user dismissed), and saving an empty key in its place would erase a key that still works.
  const unreadableKeys = new Map<string, string>()
  const slotOf = ({ section, config }: ConfigWithKey) => `${section}:${config.provider}`

  // A key encrypted by another computer or another system account cannot be decrypted here.
  async function readableKey(keyed: ConfigWithKey) {
    const { section, config } = keyed
    if (!config.apiKey) return ''
    try {
      return await decrypt(config.apiKey)
    } catch {
      unreadableKeys.set(slotOf(keyed), config.apiKey)
      noteProblem({ kind: 'unreadable-key', section, provider: config.provider })
      return ''
    }
  }

  async function storedKey(keyed: ConfigWithKey) {
    if (keyed.config.apiKey) return encrypt(keyed.config.apiKey)
    return unreadableKeys.get(slotOf(keyed)) ?? ''
  }

  async function loadSettings() {
    const settings = readSavedSettings()
    if (!settings) return DEFAULT_SETTINGS
    for (const keyed of configsWithKeys(settings)) keyed.config.apiKey = await readableKey(keyed)
    return settings
  }

  async function saveSettings(settings: Settings) {
    const stored = withSettingsDefaults(structuredClone(settings))
    const keyed = configsWithKeys(stored)
    const typedAgain = keyed.filter(({ config }) => config.apiKey).map(slotOf)
    for (const entry of keyed) entry.config.apiKey = await storedKey(entry)
    for (const slot of typedAgain) unreadableKeys.delete(slot)
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    writeAtomically(file(), JSON.stringify(stored, null, 2))
  }

  return { loadSettings, saveSettings, takeProblems: () => untoldProblems.splice(0) }
}

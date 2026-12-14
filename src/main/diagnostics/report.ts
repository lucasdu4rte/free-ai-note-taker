import { localModelId } from '../../shared/local-models.ts'
import type { LlmConfig, Settings, TranscriptionConfig } from '../../shared/types.ts'
import { sanitizeLogText } from './sanitize.ts'

export interface AppEnvironment {
  version: string
  packaged: boolean
  /** Name and version, like "macOS 15.2.0". */
  os: string
  arch: string
  electron: string
  chromium: string
  uiLanguage: string
  systemLanguage: string
}

/** Whatever could not be found out comes as null, and the report says so instead of failing. */
export interface DiagnosticsInput {
  generatedAt: Date
  environment: AppEnvironment
  settings: Settings | null
  localModels: Record<string, boolean> | null
  meetingCount: number | null
  freeDiskBytes: number | null
  backupConnected: boolean | null
  logTail: string[]
  homeDir?: string
}

const UNKNOWN = 'unknown'
const BYTES_PER_GIGABYTE = 1024 ** 3

function yesNo(value: boolean | null) {
  if (value === null) return UNKNOWN
  return value ? 'yes' : 'no'
}

const build = (packaged: boolean) => (packaged ? 'installed' : 'development')

export const appStartLine = ({ version, packaged, os, arch, electron, chromium, uiLanguage, systemLanguage }: AppEnvironment) =>
  `app started version=${version} build=${build(packaged)} os=${os} arch=${arch} electron=${electron} chromium=${chromium} language=${uiLanguage} system-language=${systemLanguage}`

// Only the names and whether a key exists: never the key, and never the address, which may carry a password or a private host.
const withKey = (config: TranscriptionConfig | LlmConfig) => `key: ${yesNo(Boolean(config.apiKey))}`

function transcriptionLine(config: TranscriptionConfig) {
  if (config.provider === 'local') return `local · model ${localModelId(config.localModel)}`
  return `${config.provider} · model ${config.model || '(none)'} · ${withKey(config)}`
}

const llmLine = (config: LlmConfig, position: number) => `${position}. ${config.provider} · model ${config.model || '(none)'} · ${withKey(config)}`

function settingsLines(settings: Settings | null) {
  if (!settings) return ['Settings: could not be read (see the log below)']
  return [
    `Transcription: ${transcriptionLine(settings.transcription)}`,
    'AI services, in the order they are tried:',
    ...[settings.llm, ...settings.llmFallbacks].map((config, index) => `  ${llmLine(config, index + 1)}`),
    `Summary language: ${settings.summaryLanguage || 'the one spoken in the meeting'}`,
  ]
}

function localModelLines(localModels: Record<string, boolean> | null) {
  if (!localModels) return [`Local models: ${UNKNOWN}`]
  return ['Local models:', ...Object.entries(localModels).map(([id, downloaded]) => `  ${id}: ${downloaded ? 'downloaded' : 'not downloaded'}`)]
}

const freeDisk = (bytes: number | null) => (bytes === null ? UNKNOWN : `${(bytes / BYTES_PER_GIGABYTE).toFixed(1)} GB`)

// Every line is sanitized once more at the end: a key typed into the wrong field, such as the model name, would
// otherwise travel in a line that is not an error message.
export function diagnosticsReport({ generatedAt, environment, settings, localModels, meetingCount, freeDiskBytes, backupConnected, logTail, homeDir }: DiagnosticsInput) {
  const lines = [
    'Free AI Note Taker: diagnostics',
    `Generated: ${generatedAt.toISOString()}`,
    '',
    `App version: ${environment.version} (${build(environment.packaged)})`,
    `System: ${environment.os}`,
    `Architecture: ${environment.arch}`,
    `Electron: ${environment.electron}`,
    `Chromium: ${environment.chromium}`,
    `App language: ${environment.uiLanguage} (system: ${environment.systemLanguage || UNKNOWN})`,
    '',
    ...settingsLines(settings),
    ...localModelLines(localModels),
    '',
    `Meetings: ${meetingCount ?? UNKNOWN}`,
    `Free disk space where the meetings are stored: ${freeDisk(freeDiskBytes)}`,
    `Backup connected: ${yesNo(backupConnected)}`,
    '',
    `Log, last ${logTail.length} lines:`,
    ...(logTail.length ? logTail : ['(empty)']),
  ]
  return lines.map((line) => sanitizeLogText(line, { maxChars: Number.POSITIVE_INFINITY, homeDir })).join('\n')
}

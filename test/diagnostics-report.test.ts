import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appStartLine, diagnosticsReport } from '../src/main/diagnostics/report.ts'
import { DEFAULT_SETTINGS, TRANSCRIPTION_PRESETS, fromPreset, llmFromPreset, withSettingsDefaults } from '../src/shared/presets.ts'
import type { AppEnvironment, DiagnosticsInput } from '../src/main/diagnostics/report.ts'
import type { Settings } from '../src/shared/types.ts'

const TRANSCRIPTION_KEY = 'gsk_8hT2mB7nC4zL8wP1yR6uE3aS5dF0gH2jK4lP7oI9uY1tR3eW5q'
const LLM_KEY = 'AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY'
const FALLBACK_KEY = 'sk-proj-Zx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4lP7oI9uY1tR3eW5q'
const OLD_PROFILE_KEY = 'sk-ant-api03-Hq3-kV9xT2mB7nC4zL8wP1yR6uE3aS5dF0gH2jK4lP7oI9uY_1tR3eW5qAA'
const SHORT_KEY = 'minha-chave-curta'
const PROXY_PASSWORD = 's3nh4-do-proxy'
const PRIVATE_HOST = 'llm.interno.empresa.example'
const KEY_TYPED_AS_MODEL = 'sk-or-v1-9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928'
const SECRETS = [TRANSCRIPTION_KEY, LLM_KEY, FALLBACK_KEY, OLD_PROFILE_KEY, SHORT_KEY, PROXY_PASSWORD, PRIVATE_HOST, KEY_TYPED_AS_MODEL]

const ENVIRONMENT: AppEnvironment = {
  version: '0.19.1',
  packaged: true,
  os: 'Windows 10.0.26100',
  arch: 'x64',
  electron: '45.0.0',
  chromium: '140.0.7339.41',
  uiLanguage: 'pt-BR',
  systemLanguage: 'pt-BR',
}

const settingsFullOfSecrets = (): Settings =>
  withSettingsDefaults({
    ...DEFAULT_SETTINGS,
    transcription: { ...fromPreset(TRANSCRIPTION_PRESETS, 'groq'), apiKey: TRANSCRIPTION_KEY },
    transcriptionProfiles: { openai: { ...fromPreset(TRANSCRIPTION_PRESETS, 'openai'), apiKey: OLD_PROFILE_KEY } },
    llm: { ...llmFromPreset('gemini'), apiKey: LLM_KEY },
    llmFallbacks: [
      { ...llmFromPreset('openai'), apiKey: FALLBACK_KEY },
      { ...llmFromPreset('custom'), baseURL: `https://lucas:${PROXY_PASSWORD}@${PRIVATE_HOST}/v1`, model: 'llama3', apiKey: SHORT_KEY },
      { ...llmFromPreset('ollama'), model: KEY_TYPED_AS_MODEL },
    ],
    llmProfiles: { anthropic: { ...llmFromPreset('anthropic'), apiKey: OLD_PROFILE_KEY } },
  })

const input = (overrides: Partial<DiagnosticsInput> = {}): DiagnosticsInput => ({
  generatedAt: new Date('2026-12-10T12:00:00.000Z'),
  environment: ENVIRONMENT,
  settings: settingsFullOfSecrets(),
  localModels: { 'parakeet-v3': true, 'whisper-turbo': false },
  meetingCount: 42,
  freeDiskBytes: 153.26 * 1024 ** 3,
  backupConnected: true,
  logTail: ['2026-12-10T11:59:00.000Z INFO  app started version=0.19.1', '2026-12-10T11:59:30.000Z ERROR meeting 2026-12-10 09-00-00 clean: failed after 2.0s: api.groq.com respondeu HTTP 429: quota'],
  ...overrides,
})

test('settings full of secrets produce a report with none of them', () => {
  const report = diagnosticsReport(input())

  for (const secret of SECRETS) assert.equal(report.includes(secret), false, `"${secret}" is in the report:\n${report}`)
  assert.equal(/apiKey|baseURL|https?:\/\//.test(report), false)
})

test('the report says which services are set up, by name, model and whether there is a key', () => {
  const report = diagnosticsReport(input())

  assert.match(report, /^Transcription: groq · model whisper-large-v3-turbo · key: yes$/m)
  assert.match(report, /^ {2}1\. gemini · model \S+ · key: yes$/m)
  assert.match(report, /^ {2}2\. openai · model \S+ · key: yes$/m)
  assert.match(report, /^ {2}3\. custom · model llama3 · key: yes$/m)
  assert.match(report, /^ {2}4\. ollama · model \[removed\] · key: no$/m)
  assert.match(report, /^Summary language: the one spoken in the meeting$/m)
})

test('the report carries the app, the system, the meetings, the disk, the backup and the log', () => {
  const report = diagnosticsReport(input())

  assert.match(report, /^Free AI Note Taker: diagnostics\nGenerated: 2026-12-10T12:00:00\.000Z$/m)
  assert.match(report, /^App version: 0\.19\.1 \(installed\)$/m)
  assert.match(report, /^System: Windows 10\.0\.26100$/m)
  assert.match(report, /^Architecture: x64$/m)
  assert.match(report, /^Electron: 45\.0\.0$/m)
  assert.match(report, /^Chromium: 140\.0\.7339\.41$/m)
  assert.match(report, /^App language: pt-BR \(system: pt-BR\)$/m)
  assert.match(report, /^Local models:\n {2}parakeet-v3: downloaded\n {2}whisper-turbo: not downloaded$/m)
  assert.match(report, /^Meetings: 42$/m)
  assert.match(report, /^Free disk space where the meetings are stored: 153\.3 GB$/m)
  assert.match(report, /^Backup connected: yes$/m)
  assert.match(report, /^Log, last 2 lines:\n2026-12-10T11:59:00\.000Z INFO {2}app started version=0\.19\.1\n2026-12-10T11:59:30\.000Z ERROR meeting 2026-12-10 09-00-00 clean: failed/m)
})

test('local transcription shows the local model and no key', () => {
  const report = diagnosticsReport(input({ settings: DEFAULT_SETTINGS }))

  assert.match(report, /^Transcription: local · model parakeet-v3$/m)
  assert.match(report, /^ {2}1\. gemini · model \S+ · key: no$/m)
})

test('a summary language the user chose is named', () => {
  assert.match(diagnosticsReport(input({ settings: { ...DEFAULT_SETTINGS, summaryLanguage: 'en' } })), /^Summary language: en$/m)
})

test('what could not be found out is reported as unknown instead of breaking the report', () => {
  const report = diagnosticsReport(input({ settings: null, localModels: null, meetingCount: null, freeDiskBytes: null, backupConnected: null, logTail: [] }))

  assert.match(report, /^Settings: could not be read \(see the log below\)$/m)
  assert.match(report, /^Local models: unknown$/m)
  assert.match(report, /^Meetings: unknown$/m)
  assert.match(report, /^Free disk space where the meetings are stored: unknown$/m)
  assert.match(report, /^Backup connected: unknown$/m)
  assert.match(report, /^Log, last 0 lines:\n\(empty\)$/m)
  assert.match(report, /^App version: 0\.19\.1/m)
})

test('a backup that is not connected and a development build are said in words', () => {
  const report = diagnosticsReport(input({ backupConnected: false, environment: { ...ENVIRONMENT, packaged: false } }))

  assert.match(report, /^Backup connected: no$/m)
  assert.match(report, /^App version: 0\.19\.1 \(development\)$/m)
})

test('a secret that slipped into the log tail or a path with the user name is removed from the report', () => {
  const report = diagnosticsReport(
    input({
      homeDir: 'C:\\Users\\Ana Souza',
      logTail: [`2026-12-10T11:59:30.000Z ERROR update: headers {"authorization":"Bearer ${FALLBACK_KEY}"} at C:\\Users\\Ana Souza\\AppData\\Local\\app.asar for ana@empresa.com`],
    }),
  )

  assert.equal(report.includes(FALLBACK_KEY), false)
  assert.equal(report.includes('Ana Souza'), false)
  assert.equal(report.includes('ana@empresa.com'), false)
  assert.match(report, /at ~\\AppData\\Local\\app\.asar for \[e-mail\]/)
})

test('a long log tail is not cut', () => {
  const logTail = Array.from({ length: 200 }, (_, i) => `2026-12-10T11:59:30.000Z INFO  meeting 2026-12-10 09-00-00 clean: finished in ${i}.0s asked=gemini-2.5-flash`)

  const report = diagnosticsReport(input({ logTail }))

  assert.ok(report.endsWith(logTail.at(-1) ?? 'no last line'))
  assert.equal(report.split('\n').filter((line) => line.includes('clean: finished')).length, 200)
})

test('the app start line names the version, the system and the languages', () => {
  assert.equal(appStartLine(ENVIRONMENT), 'app started version=0.19.1 build=installed os=Windows 10.0.26100 arch=x64 electron=45.0.0 chromium=140.0.7339.41 language=pt-BR system-language=pt-BR')
})

import { t } from '../../../shared/i18n.ts'
import { LLM_PRESETS, TRANSCRIPTION_PRESETS, fromPreset, llmFromPreset, providerLabel } from '../../../shared/presets.ts'
import type { LlmConfig, Settings, SettingsSection, TranscriptionConfig } from '../../../shared/types.ts'
import { syncCombobox, upgradeSelects } from '../combobox.ts'
import { $, icon } from '../dom.ts'
import type { IconName } from '../dom.ts'

export type ProviderStatus = 'ok' | 'ready' | 'checking' | 'downloading' | 'needsKey' | 'invalid' | 'setup' | 'unreachable' | 'download' | 'unknown'
export type ProviderConfig = TranscriptionConfig & LlmConfig

interface StatusView {
  icon?: IconName
  tone: string
  label: string
  notice?: string
}

export interface ProviderRow extends HTMLElement {
  readonly dataset: DOMStringMap & { section: SettingsSection; provider: string; status?: ProviderStatus }
  modelsTimer?: number
  modelsRun?: number
  modelsKey?: string
  testRun?: number
}

interface Selection {
  activeTranscription: string
  llmChain: string[]
  pendingLlm: string | undefined
}

export const selection: Selection = { activeTranscription: '', llmChain: [], pendingLlm: undefined }

const PRESETS = { transcription: TRANSCRIPTION_PRESETS, llm: LLM_PRESETS }
export const form = $<HTMLFormElement>('#settings-form')
export const groupsOf = (section: SettingsSection) => [...document.querySelectorAll<ProviderRow>(`.provider[data-section=${section}]`)]
export const groupOf = (section: SettingsSection, provider: string) => $<ProviderRow>(`.provider[data-section=${section}][data-provider="${provider}"]`)
export const allGroups = () => [...groupsOf('transcription'), ...groupsOf('llm')]

function writeConfig(group: ProviderRow, config: Partial<ProviderConfig>) {
  for (const input of group.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')) input.value = config[input.name as keyof ProviderConfig] ?? ''
  group.querySelectorAll('select').forEach(syncCombobox)
  group.querySelectorAll<HTMLElement>('.cloud').forEach((row) => (row.hidden = config.provider === 'local'))
}

export function readConfig(group: ProviderRow) {
  return Object.fromEntries([...group.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name]')].map((input) => [input.name, input.value.trim()])) as unknown as ProviderConfig
}

const PROVIDER_MARKS: Record<string, [mark: string, color: string]> = {
  local: [icon('monitor'), '#5f9a00'],
  groq: ['GQ', '#e2492f'],
  gemini: ['G', '#3b78e7'],
  openai: ['OA', '#10a37f'],
  anthropic: ['AN', '#c96442'],
  ollama: ['OL', '#3a3c42'],
  custom: ['+', '#5b606a'],
  'anthropic-compatible': ['+', '#7a5a4a'],
}
const ON_DEVICE_PROVIDERS = new Set(['local', 'ollama'])
export const COMPATIBLE_PROVIDERS = new Set(['custom', 'anthropic-compatible'])
// The rows a provider rarely needs stay behind its advanced button.
const ADVANCED_ROWS: Record<SettingsSection, (provider: string) => string[]> = {
  transcription: (provider) => (provider === 'custom' ? [] : ['.model-row', '.url-row']),
  llm: (provider) => [...(COMPATIBLE_PROVIDERS.has(provider) ? [] : ['.url-row']), ...(provider === 'ollama' ? ['.key-row'] : []), '.timeout-row'],
}
const UNUSED_PARTS: Record<SettingsSection, (provider: string) => string[]> = {
  transcription: (provider) => ['.timeout-row', '.grip', '.pos', '.switch', ...(provider === 'local' ? [] : ['.local-models', '[name=localModel]'])],
  llm: () => ['.radio', '.local-models', '[name=mode]', '[name=localModel]'],
}
const STATUS_VIEWS: Record<ProviderStatus, StatusView> = {
  ok: { icon: 'ok', tone: 'ok', label: 'providerStatus.connected' },
  ready: { icon: 'ok', tone: 'ok', label: 'state.ready' },
  checking: { tone: 'loading', label: 'providerStatus.checking' },
  downloading: { tone: 'loading', label: 'providerStatus.downloading' },
  needsKey: { icon: 'key', tone: '', label: 'providerStatus.needsKey', notice: 'notice.needsKey' },
  invalid: { icon: 'alert', tone: 'error', label: 'providerStatus.invalidKey', notice: 'notice.invalidKey' },
  setup: { icon: 'alert', tone: '', label: 'providerStatus.needsSetup', notice: 'notice.needsSetup' },
  unreachable: { icon: 'alert', tone: '', label: 'providerStatus.unreachable', notice: 'notice.unreachable' },
  download: { icon: 'download', tone: 'warn', label: 'providerStatus.needsDownload', notice: 'notice.needsDownload' },
  unknown: { tone: '', label: '' },
}
export const MISSING_FIELDS: Partial<Record<ProviderStatus, string[]>> = { needsKey: ['apiKey'], invalid: ['apiKey'], setup: ['baseURL', 'model'] }

function providerGroup(section: SettingsSection, provider: string, config: Partial<ProviderConfig>) {
  const group = $<HTMLTemplateElement>('#provider-template').content.firstElementChild!.cloneNode(true) as ProviderRow
  group.dataset.section = section
  group.dataset.provider = provider
  const [mark, color] = PROVIDER_MARKS[provider]
  const logo = group.querySelector<HTMLElement>('.logo')!
  logo.innerHTML = mark
  logo.style.background = color
  group.querySelector('.provider-place')!.innerHTML = icon(ON_DEVICE_PROVIDERS.has(provider) ? 'monitor' : 'cloud', 14)
  for (const selector of UNUSED_PARTS[section](provider)) group.querySelector(selector)!.remove()
  const advanced = provider === 'local' ? [] : ADVANCED_ROWS[section](provider)
  for (const selector of advanced) group.querySelector(selector)!.classList.add('advanced')
  group.querySelector<HTMLElement>('[data-action=advanced]')!.hidden = !advanced.length
  const main = group.querySelector('.provider-main')!
  if (section === 'transcription') main.setAttribute('role', 'radio')
  else main.setAttribute('aria-expanded', 'false')
  renderProviderRow(group)
  upgradeSelects(group)
  writeConfig(group, config)
  return group
}

export function renderProviderRow(group: ProviderRow) {
  const { section, provider } = group.dataset
  group.ariaLabel = providerLabel(PRESETS[section], provider)
  group.querySelector('.provider-name b')!.textContent = group.ariaLabel
  group.querySelector<HTMLElement>('.provider-place')!.title = t(ON_DEVICE_PROVIDERS.has(provider) ? 'place.local' : 'place.cloud')
  renderStatus(group)
}

export function buildProviderGroups(settings: Settings) {
  for (const provider of Object.keys(TRANSCRIPTION_PRESETS)) {
    const saved = provider === settings.transcription.provider ? settings.transcription : settings.transcriptionProfiles?.[provider]
    $('#transcription-list').append(providerGroup('transcription', provider, { ...fromPreset(TRANSCRIPTION_PRESETS, provider), ...saved }))
  }
  const inUse = Object.fromEntries([settings.llm, ...settings.llmFallbacks].map((config) => [config.provider, config]))
  for (const provider of Object.keys(LLM_PRESETS)) {
    $('#llm-list').append(providerGroup('llm', provider, inUse[provider] ?? settings.llmProfiles[provider] ?? llmFromPreset(provider)))
  }
  selection.activeTranscription = TRANSCRIPTION_PRESETS[settings.transcription.provider] ? settings.transcription.provider : 'local'
  // Settings saved by older versions could repeat a provider or name one that no longer exists.
  selection.llmChain = [...new Set(Object.keys(inUse).filter((provider) => LLM_PRESETS[provider]))]
  if (!selection.llmChain.length) selection.llmChain = [Object.keys(LLM_PRESETS)[0]]
}

export function renderStatus(group: ProviderRow) {
  const view = STATUS_VIEWS[group.dataset.status!] ?? STATUS_VIEWS.unknown
  const slot = group.querySelector<HTMLElement>('.provider-status')!
  slot.className = `provider-status ${view.tone}`
  slot.innerHTML = view.icon ? icon(view.icon) : ''
  slot.title = view.label ? t(view.label) : ''
}

const primaryGroup = (section: SettingsSection) => groupOf(section, section === 'llm' ? selection.llmChain[0] : selection.activeTranscription)

// The notice and the dot in the menu only speak for the provider that will actually run.
export function renderAttention() {
  for (const section of Object.keys(PRESETS) as SettingsSection[]) {
    const group = primaryGroup(section)
    const key = STATUS_VIEWS[group.dataset.status!]?.notice
    const notice = $(`#${section}-notice`)
    notice.hidden = !key
    notice.querySelector('span')!.textContent = key ? t(key, { provider: group.ariaLabel }) : ''
    $(`.subnav-item[data-page=${section}] .need`).hidden = !key
  }
}

export function toggleAdvanced(group: ProviderRow, button: HTMLButtonElement) {
  const shown = group.classList.toggle('show-advanced')
  button.setAttribute('aria-pressed', String(shown))
}

export function toggleSecret(_group: ProviderRow, button: HTMLButtonElement) {
  const input = button.previousElementSibling as HTMLInputElement
  const reveal = input.type === 'password'
  input.type = reveal ? 'text' : 'password'
  button.setAttribute('aria-pressed', String(reveal))
  const key = reveal ? 'key.hide' : 'key.show'
  button.setAttribute('data-i18n-aria-label', key)
  button.setAttribute('data-i18n-title', key)
  button.ariaLabel = t(key)
  button.title = t(key)
}

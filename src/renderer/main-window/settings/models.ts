import { t } from '../../../shared/i18n.ts'
import { comboboxOf, syncCombobox } from '../combobox.ts'
import { api } from '../dom.ts'
import { countText, errorText } from '../format.ts'
import { setStatus } from './provider-status.ts'
import { COMPATIBLE_PROVIDERS, readConfig } from './providers.ts'
import type { ProviderRow, ProviderStatus } from './providers.ts'
import { SAVE_DELAY_MS } from './save.ts'
import { localStatus } from './transcription.ts'

const KEY_REQUIRED_PROVIDERS = new Set(['gemini', 'anthropic', 'openai', 'groq'])
const INVALID_KEY_ERROR = /^HTTP (400|401|403)\b/
const NO_MODELS_ENDPOINT_ERROR = /^HTTP (404|405|501)\b/
export const modelsKeyOf = (group: ProviderRow) => {
  const { provider, baseURL, apiKey } = readConfig(group)
  return `${provider}\n${baseURL}\n${apiKey}`
}

function showModelHint(hint: HTMLElement, text: string, { loading = false } = {}) {
  hint.hidden = !text
  hint.textContent = text ?? ''
  hint.classList.toggle('loading', loading)
}

function showModelField(group: ProviderRow, field: 'picker' | 'input') {
  const picker = group.querySelector<HTMLSelectElement>('.model-picker')!
  picker.disabled = false
  syncCombobox(picker)
  comboboxOf(picker)!.element.hidden = field !== 'picker'
  group.querySelector<HTMLInputElement>('[name=model]')!.hidden = field === 'picker'
}

function lockModelPicker(group: ProviderRow) {
  const picker = group.querySelector<HTMLSelectElement>('.model-picker')!
  picker.disabled = true
  syncCombobox(picker)
}

function modelFailureHint(provider: string, baseURL: string, apiKey: string, error: unknown) {
  const reason = errorText(error)
  if (NO_MODELS_ENDPOINT_ERROR.test(reason)) return ''
  if (INVALID_KEY_ERROR.test(reason)) return t(apiKey ? 'models.invalidKey' : 'models.needsKey')
  if (COMPATIBLE_PROVIDERS.has(provider)) return ''
  return t(provider === 'ollama' ? 'ollama.noAnswer' : 'models.noAnswer', { url: baseURL })
}

function emptyModelsHint(provider: string) {
  if (COMPATIBLE_PROVIDERS.has(provider)) return ''
  return t(provider === 'ollama' ? 'ollama.none' : 'models.none')
}

export function scheduleLoadModels(group: ProviderRow) {
  clearTimeout(group.modelsTimer)
  group.modelsTimer = setTimeout(() => loadModels(group), SAVE_DELAY_MS)
}

export async function loadModels(group: ProviderRow) {
  clearTimeout(group.modelsTimer)
  const run = (group.modelsRun = (group.modelsRun ?? 0) + 1)
  group.modelsKey = modelsKeyOf(group)
  const hint = group.querySelector<HTMLElement>('.model-hint')!
  const picker = group.querySelector<HTMLSelectElement>('.model-picker')!
  const input = group.querySelector<HTMLInputElement>('[name=model]')!
  const { provider, baseURL, apiKey } = readConfig(group)
  showModelHint(hint, '')
  if (provider === 'local') return setStatus(group, localStatus())
  if (!baseURL) {
    showModelField(group, 'input')
    return setStatus(group, 'setup')
  }
  if (KEY_REQUIRED_PROVIDERS.has(provider) && !apiKey) {
    showModelField(group, 'input')
    showModelHint(hint, t('models.needsKey'))
    return setStatus(group, 'needsKey')
  }
  setStatus(group, 'checking')
  // The field on screen stays put while the list loads, so a slow API does not flash the text input before the picker.
  lockModelPicker(group)
  showModelHint(hint, t(provider === 'ollama' ? 'ollama.searching' : 'models.searching'), { loading: true })
  let names!: string[]
  let failure: unknown
  try {
    names = await api.listModels({ provider, baseURL, apiKey, section: group.dataset.section })
  } catch (error) {
    failure = error
  }
  if (group.modelsRun !== run) return
  if (failure) {
    showModelField(group, 'input')
    showModelHint(hint, modelFailureHint(provider, baseURL, apiKey, failure))
    return setStatus(group, failureStatus(group, failure))
  }
  if (!names.length) {
    showModelField(group, 'input')
    showModelHint(hint, emptyModelsHint(provider))
    return setStatus(group, connectedStatus(group))
  }
  const current = readConfig(group)
  showModelHint(hint, countText(provider === 'ollama' ? 'ollama' : 'models', names.length))
  // A typed model discovery does not know yet keeps its place in the list instead of being silently replaced.
  if (current.model && !names.includes(current.model)) names = [current.model, ...names]
  picker.replaceChildren(...names.map((name) => new Option(name)))
  picker.value = current.model || names[0]
  input.value = picker.value
  showModelField(group, 'picker')
  setStatus(group, 'ok')
}

// A provider that answers but has no model chosen still cannot run.
const connectedStatus = (group: ProviderRow, status: ProviderStatus = 'ok') => (readConfig(group).model ? status : 'setup')

function failureStatus(group: ProviderRow, error: unknown) {
  const reason = errorText(error)
  if (INVALID_KEY_ERROR.test(reason)) return readConfig(group).apiKey ? 'invalid' : 'needsKey'
  if (NO_MODELS_ENDPOINT_ERROR.test(reason)) return connectedStatus(group, 'unknown')
  return 'unreachable'
}

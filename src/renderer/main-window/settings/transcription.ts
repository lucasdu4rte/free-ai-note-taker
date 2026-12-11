import { getLocale, t } from '../../../shared/i18n.ts'
import { DEFAULT_LOCAL_MODEL, LOCAL_MODELS, acceptsLanguageHint, localModelId } from '../../../shared/local-models.ts'
import { syncCombobox } from '../combobox.ts'
import { $, api, el, icon, iconButton } from '../dom.ts'
import type { IconName } from '../dom.ts'
import { errorText } from '../format.ts'
import { showSaveState } from '../save-state.ts'
import { setStatus } from './provider-status.ts'
import { groupOf, groupsOf, selection } from './providers.ts'
import { saveSoon } from './save.ts'

interface ModelDownload {
  id: string
  percent: number
  cancelled?: boolean
}

let localModels: Record<string, boolean> = {}
let modelDownload: ModelDownload | undefined
let pickingLocalModel = false

// Parakeet has no language option: it detects the language of each stretch of speech by itself.
function renderAudioLanguageAvailability() {
  const fixed = selection.activeTranscription === 'local' && !acceptsLanguageHint(activeLocalModel())
  const language = $<HTMLSelectElement>('#audio-language')
  language.disabled = fixed
  syncCombobox(language)
  $('#audio-language-hint').textContent = t(fixed ? 'audioLanguage.localHint' : 'audioLanguage.hint')
}

export function renderTranscriptionList() {
  for (const group of groupsOf('transcription')) {
    const active = group.dataset.provider === selection.activeTranscription
    group.classList.toggle('on', active)
    group.querySelector('.provider-main')!.setAttribute('aria-checked', String(active))
    group.querySelector<HTMLElement>('.provider-body')!.hidden = !active
  }
  renderLocalModels()
  renderAudioLanguageAvailability()
}

export function selectTranscription(provider: string) {
  if (provider === selection.activeTranscription) return
  selection.activeTranscription = provider
  pickingLocalModel = false
  renderTranscriptionList()
  saveSoon()
}

const localGroup = () => groupOf('transcription', 'local')
const activeLocalModel = () => localModelId(localGroup().querySelector<HTMLInputElement>('[name=localModel]')!.value)

export function localStatus() {
  if (modelDownload) return 'downloading'
  return localModels[activeLocalModel()] ? 'ready' : 'download'
}

function modelSizeText(bytes: number) {
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`
  return `${(bytes / 1e9).toLocaleString(getLocale(), { maximumFractionDigits: 1 })} GB`
}

// With a model ready the list folds into one row, so the choice only takes space while it is being made.
function renderLocalModels() {
  const current = activeLocalModel()
  const folded = localModels[current] && !pickingLocalModel && !modelDownload
  const rows = folded ? [currentLocalModelRow(current)] : [el('div', { className: 'list-label', textContent: t('local.models') }), ...Object.keys(LOCAL_MODELS).map(localModelRow)]
  const group = localGroup()
  group.querySelector('.local-models')!.replaceChildren(...rows)
  group.querySelector('.provider-name small')!.textContent = localModels[current] ? LOCAL_MODELS[current].name : t('local.free')
  setStatus(group, localStatus())
}

function currentLocalModelRow(id: string) {
  const model = LOCAL_MODELS[id]
  const label = el('span', {}, t('field.model'), el('small', { textContent: `${model.name} · ${modelSizeText(model.bytes)}` }))
  const change = el('button', { type: 'button', className: 'test-btn', textContent: t('local.change'), onclick: showLocalModels })
  return el('div', { className: 'setting', innerHTML: icon('box') }, label, change)
}

function showLocalModels() {
  pickingLocalModel = true
  renderLocalModels()
}

function ratingDots(iconName: IconName, value: number, label: string) {
  const dots = [1, 2, 3].map((level) => el('i', { className: level <= value ? 'on' : '' }))
  return el('span', { className: 'rating', title: label, innerHTML: icon(iconName, 11) }, ...dots)
}

function localModelRow(id: string) {
  const model = LOCAL_MODELS[id]
  const current = id === activeLocalModel()
  const tag = id === DEFAULT_LOCAL_MODEL ? el('span', { className: 'tag', textContent: t('local.recommended') }) : undefined
  const details = `${modelSizeText(model.bytes)} · ${t('local.languages', { n: model.languages })}`
  const name = el('span', { className: 'provider-name' }, el('b', { textContent: model.name }, tag), el('small', { textContent: details }))
  const pick = el('button', { type: 'button', className: 'model-pick', disabled: !localModels[id], onclick: () => useLocalModel(id) }, el('span', { className: 'radio' }), name)
  pick.setAttribute('role', 'radio')
  pick.setAttribute('aria-checked', String(current))
  const ratings = el('span', { className: 'ratings' }, ratingDots('bolt', model.speed, t('rating.speed')), ratingDots('target', model.accuracy, t('rating.accuracy')))
  return el('div', { className: 'local-model' }, pick, ratings, localModelAction(id, current))
}

function localModelAction(id: string, current: boolean) {
  if (modelDownload?.id === id) return downloadProgress()
  if (!localModels[id]) return downloadButton(id, current)
  if (current) return undefined
  return iconButton('trash', t('local.delete', { name: LOCAL_MODELS[id].name }), () => deleteModel(id))
}

function downloadButton(id: string, current: boolean) {
  const button = el('button', { type: 'button', className: 'test-btn', disabled: Boolean(modelDownload), innerHTML: icon('download', 14), onclick: () => downloadModel(id) }, t('local.download'))
  button.classList.toggle('primary-btn', current)
  return button
}

function downloadProgress() {
  const { id, percent } = modelDownload!
  const cancel = iconButton('x', t('local.cancelDownload'), () => cancelModelDownload(id))
  return el('span', { className: 'model-progress' }, el('progress', { max: 100, value: percent }), el('span', { textContent: `${percent}%` }), cancel)
}

function useLocalModel(id: string) {
  localGroup().querySelector<HTMLInputElement>('[name=localModel]')!.value = id
  pickingLocalModel = false
  renderTranscriptionList()
  saveSoon()
}

async function downloadModel(id: string) {
  const download: ModelDownload = (modelDownload = { id, percent: 0 })
  renderLocalModels()
  try {
    await api.downloadLocalModel(id)
    localModels[id] = true
  } catch (error) {
    if (!download.cancelled) showSaveState(t('local.downloadFailed', { error: errorText(error) }), true)
  }
  modelDownload = undefined
  if (localModels[id]) return useLocalModel(id)
  renderTranscriptionList()
}

function cancelModelDownload(id: string) {
  modelDownload!.cancelled = true
  api.cancelLocalModelDownload(id)
}

async function deleteModel(id: string) {
  const model = LOCAL_MODELS[id]
  if (!confirm(t('local.confirmDelete', { name: model.name, size: modelSizeText(model.bytes) }))) return
  await api.deleteLocalModel(id)
  localModels[id] = false
  renderLocalModels()
}

export function initLocalModels() {
  api.onLocalModelProgress((id, percent) => {
    if (modelDownload?.id !== id) return
    modelDownload.percent = percent
    const progress: HTMLElement | null = $('.model-progress')
    if (!progress) return
    progress.querySelector('progress')!.value = percent
    progress.querySelector('span')!.textContent = `${percent}%`
  })
}

export async function loadLocalModels() {
  localModels = await api.localModels()
}

import { t } from '../../../shared/i18n.ts'
import { LLM_PRESETS } from '../../../shared/presets.ts'
import { $, el } from '../dom.ts'
import { MISSING_FIELDS, groupOf, groupsOf, renderAttention, selection } from './providers.ts'
import type { ProviderRow } from './providers.ts'
import { saveSoon } from './save.ts'

let draggedLlm: string | undefined

export function renderLlmList() {
  const focused = document.activeElement as HTMLElement | null
  const inactive = Object.keys(LLM_PRESETS).filter((provider) => !selection.llmChain.includes(provider))
  const label = inactive.length ? [el('div', { className: 'list-label', textContent: t('llm.inactive') })] : []
  $('#llm-list').replaceChildren(...selection.llmChain.map((provider) => groupOf('llm', provider)), ...label, ...inactive.map((provider) => groupOf('llm', provider)))
  selection.llmChain.forEach((provider, position) => renderLlmRow(groupOf('llm', provider), position))
  for (const provider of inactive) renderLlmRow(groupOf('llm', provider), -1)
  if (focused?.isConnected) focused.focus()
  renderAttention()
}

function llmRole(position: number) {
  if (position === -1) return ''
  return t(position === 0 ? 'llm.primary' : 'llm.fallbackRole')
}

function renderLlmRow(group: ProviderRow, position: number) {
  const active = position !== -1
  const reorderable = active && selection.llmChain.length > 1
  group.classList.toggle('on', active)
  group.querySelector<HTMLElement>('.grip')!.hidden = !reorderable
  group.querySelector<HTMLElement>('.provider-head')!.draggable = reorderable
  const badge = group.querySelector<HTMLElement>('.pos')!
  badge.hidden = !active
  badge.textContent = String(position + 1)
  badge.classList.toggle('first', position === 0)
  group.querySelector('.provider-name small')!.textContent = llmRole(position)
  const toggle = group.querySelector<HTMLInputElement>('.switch')!
  toggle.checked = active
  toggle.disabled = active && selection.llmChain.length === 1
  toggle.ariaLabel = t('llm.enable', { provider: group.ariaLabel })
  toggle.title = toggle.disabled ? t('llm.keepOne') : ''
}

function llmChainChanged() {
  renderLlmList()
  saveSoon()
}

export function activateLlm(provider: string) {
  selection.pendingLlm = undefined
  selection.llmChain.push(provider)
  llmChainChanged()
}

// A provider missing its key opens for the user to fill it and joins the order once the key is accepted.
export function toggleLlm(group: ProviderRow, toggle: HTMLInputElement) {
  const { provider, status } = group.dataset
  if (!toggle.checked) {
    selection.llmChain = selection.llmChain.filter((other) => other !== provider)
    return llmChainChanged()
  }
  const missing = MISSING_FIELDS[status!]
  if (!missing) return activateLlm(provider)
  toggle.checked = false
  selection.pendingLlm = provider
  toggleLlmBody(group, true)
  missing
    .map((name) => group.querySelector<HTMLInputElement>(`[name=${name}]`)!)
    .find((input) => !input.value || status === 'invalid')
    ?.focus()
}

export function toggleLlmBody(group: ProviderRow, open = group.querySelector<HTMLElement>('.provider-body')!.hidden) {
  for (const other of groupsOf('llm')) {
    const shown = other === group && open
    other.querySelector<HTMLElement>('.provider-body')!.hidden = !shown
    other.querySelector('.provider-main')!.setAttribute('aria-expanded', String(shown))
  }
}

function moveLlm(provider: string, position: number) {
  const from = selection.llmChain.indexOf(provider)
  if (position < 0 || position >= selection.llmChain.length || position === from) return
  selection.llmChain.splice(from, 1)
  selection.llmChain.splice(position, 0, provider)
  llmChainChanged()
}

const llmList = $('#llm-list')
const activeLlmRow = (event: DragEvent) => (event.target as HTMLElement).closest<ProviderRow>('.provider.on')
const clearDropTarget = () => llmList.querySelector('.drop-target')?.classList.remove('drop-target')

export function initLlmChain() {
  llmList.addEventListener('dragstart', (event) => {
    const group = (event.target as HTMLElement).closest<ProviderRow>('.provider')!
    draggedLlm = group.dataset.provider
    group.classList.add('dragging')
    event.dataTransfer!.effectAllowed = 'move'
  })
  llmList.addEventListener('dragover', (event) => {
    const target = activeLlmRow(event)
    if (!draggedLlm || !target) return
    event.preventDefault()
    clearDropTarget()
    target.classList.add('drop-target')
  })
  llmList.addEventListener('drop', (event) => {
    const target = activeLlmRow(event)
    if (!draggedLlm || !target) return
    event.preventDefault()
    moveLlm(draggedLlm, selection.llmChain.indexOf(target.dataset.provider))
  })
  llmList.addEventListener('dragend', () => {
    clearDropTarget()
    llmList.querySelector('.dragging')?.classList.remove('dragging')
    draggedLlm = undefined
  })
  llmList.addEventListener('keydown', (event) => {
    const step = ({ ArrowUp: -1, ArrowDown: 1 } as Record<string, number | undefined>)[event.key]
    if (!step || !(event.target as HTMLElement).classList.contains('grip')) return
    event.preventDefault()
    const { provider } = (event.target as HTMLElement).closest<ProviderRow>('.provider')!.dataset
    moveLlm(provider, selection.llmChain.indexOf(provider) + step)
  })
}

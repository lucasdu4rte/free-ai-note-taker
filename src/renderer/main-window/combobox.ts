import { t } from '../../shared/i18n.ts'
import { $, el } from './dom.ts'

interface Combobox {
  element: HTMLDivElement
  render: () => void
}

let comboCount = 0
const combos = new WeakMap<HTMLSelectElement, Combobox>()

export const comboboxOf = (select: HTMLSelectElement) => combos.get(select)
export const syncCombobox = (select: HTMLSelectElement) => comboboxOf(select)?.render()
const SEARCH_FROM_OPTIONS = 6
const fieldLabel = (select: HTMLSelectElement) => select.getAttribute('aria-label') ?? select.closest('.setting')?.querySelector('span')?.firstChild?.textContent?.trim() ?? ''

export function upgradeSelects(root: ParentNode) {
  for (const select of root.querySelectorAll('select')) {
    if (combos.has(select)) continue
    select.hidden = true
    select.before(combobox(select))
  }
}

export function fillSelect(select: HTMLSelectElement, options: HTMLOptionElement[], value: string) {
  select.replaceChildren(...options)
  select.value = value
  syncCombobox(select)
}

const CHEVRON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5"></path><path d="m7 9 5-5 5 5"></path></svg>'

// Stands in for a hidden <select>, which keeps the value: picking an option sets it and fires the same input and change events.
// Lists long enough to scan get a search field; short ones take the keys on the list itself.
function combobox(select: HTMLSelectElement) {
  const listId = `combo-${++comboCount}`
  const trigger = el('button', { type: 'button', className: 'combo-trigger' })
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  const search = el('input', { className: 'combo-search', autocomplete: 'off', spellcheck: false })
  search.setAttribute('role', 'combobox')
  search.setAttribute('aria-controls', listId)
  search.setAttribute('aria-expanded', 'true')
  search.setAttribute('aria-autocomplete', 'list')
  const list = el('ul', { id: listId, className: 'combo-list', role: 'listbox', tabIndex: -1 })
  const popup = el('div', { className: 'combo-popup', hidden: true }, search, list)
  const combo = el('div', { className: 'combo' }, trigger, popup)
  let active = 0

  const searchable = () => select.options.length >= SEARCH_FROM_OPTIONS
  const keyTarget = () => (searchable() ? search : list)
  const matches = () => [...select.options].filter((option) => option.text.toLowerCase().includes(search.value.trim().toLowerCase()))
  const optionId = (option: HTMLOptionElement) => `${listId}-${[...select.options].indexOf(option)}`

  // Labels are read on every render, so a change of the app language reaches them.
  function renderTrigger() {
    const label = fieldLabel(select)
    search.placeholder = t('combo.search')
    search.setAttribute('aria-label', t('combo.searchField', { field: label.toLowerCase() }))
    list.setAttribute('aria-label', label)
    trigger.disabled = select.disabled
    const option = select.selectedOptions[0]
    if (!option) return
    trigger.replaceChildren(el('span', { className: 'combo-name', textContent: option.text }))
    trigger.insertAdjacentHTML('beforeend', CHEVRON)
    trigger.lastElementChild!.classList.add('combo-chevron')
    trigger.setAttribute('aria-label', `${label}: ${option.text}`)
  }

  function renderList() {
    const options = matches()
    active = Math.max(0, Math.min(active, options.length - 1))
    list.replaceChildren(
      ...options.map((option, index) => {
        const item = el(
          'li',
          { id: optionId(option), className: index === active ? 'combo-option active' : 'combo-option', role: 'option' },
          el('span', { className: 'combo-check', textContent: '✓', ariaHidden: 'true' }),
          el('span', { className: 'combo-name', textContent: option.text }),
        )
        item.setAttribute('aria-selected', String(option.value === select.value))
        item.onmousedown = (event) => event.preventDefault()
        item.onmousemove = () => {
          if (active === index) return
          active = index
          renderList()
        }
        item.onclick = () => choose(option.value)
        return item
      }),
    )
    if (!options.length) list.append(el('li', { className: 'combo-empty', textContent: t('combo.noMatch') }))
    keyTarget().setAttribute('aria-activedescendant', options[active] ? optionId(options[active]) : '')
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }

  function open() {
    popup.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    search.value = ''
    search.hidden = !searchable()
    active = [...select.options].findIndex((option) => option.value === select.value)
    renderList()
    keyTarget().focus()
  }

  function close({ focusTrigger = true } = {}) {
    if (popup.hidden) return
    popup.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    if (focusTrigger) trigger.focus()
  }

  function choose(value: string) {
    close()
    if (value === select.value) return
    select.value = value
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
    renderTrigger()
  }

  const moveActive = (step: number) => {
    active += step
    renderList()
  }
  const SEARCH_KEYS: Record<string, () => void> = {
    ArrowDown: () => moveActive(1),
    ArrowUp: () => moveActive(-1),
    Home: () => moveActive(-active),
    End: () => moveActive(Infinity),
    Enter: () => matches()[active] && choose(matches()[active].value),
    Escape: () => close(),
  }

  trigger.onclick = () => (popup.hidden ? open() : close())
  trigger.onkeydown = (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open()
  }
  search.oninput = (event) => {
    event.stopPropagation()
    active = 0
    renderList()
  }
  const onListKey = (event: KeyboardEvent) => {
    if (event.key === 'Tab') return close({ focusTrigger: false })
    if (!SEARCH_KEYS[event.key]) return
    event.preventDefault()
    SEARCH_KEYS[event.key]()
  }
  search.onkeydown = onListKey
  list.onkeydown = onListKey
  combo.addEventListener('focusout', (event) => {
    if (!combo.contains(event.relatedTarget as Node | null)) close({ focusTrigger: false })
  })

  combos.set(select, { element: combo, render: renderTrigger })
  renderTrigger()
  return combo
}

export function initComboboxes() {
  upgradeSelects($('#settings-form'))
  upgradeSelects($('#meeting'))
}

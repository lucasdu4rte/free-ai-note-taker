import { t } from '../../shared/i18n.ts'
import { acceleratorFromKey } from '../../shared/notes.ts'
import { $, api } from './dom.ts'
import { showSaveState } from './save-state.ts'

let shortcutView: [label?: string | null, hintKey?: string] = []

function renderShortcut(label?: string | null, hintKey = 'shortcut.hint') {
  shortcutView = [label, hintKey]
  $('#shortcut').hidden = !label
  $('#shortcut').textContent = label ?? ''
  $('#shortcut-setting').textContent = label ?? t('shortcut.unavailable')
  $('#shortcut-hint').textContent = t(hintKey)
}

export const redrawShortcut = () => renderShortcut(...shortcutView)

function nextShortcut() {
  return new Promise<string | null>((resolve) => {
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault()
      const cancelled = event.key === 'Escape'
      const accelerator = acceleratorFromKey(event)
      if (!cancelled && !accelerator) return
      window.removeEventListener('keydown', onKey, true)
      resolve(cancelled ? null : accelerator)
    }
    window.addEventListener('keydown', onKey, true)
  })
}

async function changeShortcut() {
  const button = $('#change-shortcut')
  await api.pauseShortcut()
  button.textContent = t('shortcut.press')
  const accelerator = await nextShortcut()
  button.textContent = t('shortcut.change')
  const { label, taken } = await api.setShortcut(accelerator)
  renderShortcut(label, taken ? 'shortcut.taken' : undefined)
  if (accelerator && label && !taken) showSaveState(t('save.done'))
}

export function initShortcut() {
  $('#change-shortcut').onclick = changeShortcut
}

export async function loadShortcut() {
  renderShortcut(await api.shortcut())
}

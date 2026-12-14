import { t } from '../../shared/i18n.ts'
import { $ } from './dom.ts'
import { errorText } from './format.ts'

const SAVED_BADGE_MS = 2500
let saveStateTimer: number | undefined

export function showSaveState(text: string, failed = false) {
  const badge = $('#save-state')
  badge.textContent = text
  badge.classList.toggle('error', failed)
  badge.hidden = false
  clearTimeout(saveStateTimer)
  if (!failed) saveStateTimer = setTimeout(() => (badge.hidden = true), SAVED_BADGE_MS)
}

export async function confirmSaved(write: Promise<unknown>) {
  try {
    await write
    showSaveState(t('save.done'))
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
  }
}

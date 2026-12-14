import { t } from '../../../shared/i18n.ts'
import { $, el } from '../dom.ts'
import { selectedMeeting } from '../state.ts'

const LOCK_SVG =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>'

export function lockIcon() {
  const icon = el('span', { className: 'row-lock', role: 'img', ariaLabel: t('lock.badge'), title: t('lock.protect') })
  icon.innerHTML = LOCK_SVG
  return icon
}

export function renderLock() {
  const locked = Boolean(selectedMeeting()?.locked)
  const label = t(locked ? 'lock.unprotect' : 'lock.protect')
  $('#lock').setAttribute('aria-pressed', String(locked))
  $('#lock').setAttribute('aria-label', label)
  $('#lock').title = label
  $('#delete').title = t(locked ? 'meeting.deleteLocked' : 'meeting.delete')
  $('#delete').ariaLabel = t('meeting.delete')
}

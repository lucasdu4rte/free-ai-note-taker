import { t } from '../../../shared/i18n.ts'
import { downloadSize } from '../../../shared/notes.ts'
import type { RestorableMeeting } from '../../../shared/types.ts'
import { $, el } from '../dom.ts'
import { formatWhen, titleOf } from '../format.ts'

const restoreChoice: { meetings: RestorableMeeting[]; selected: Set<string> } = { meetings: [], selected: new Set() }

export function showRestoreDialog(meetings: RestorableMeeting[]) {
  restoreChoice.meetings = meetings
  restoreChoice.selected = new Set(meetings.filter((meeting) => !meeting.deletedHere).map((meeting) => meeting.id))
  $<HTMLInputElement>('#restore-show-deleted').checked = false
  renderRestoreDialog()
  $<HTMLDialogElement>('#restore-dialog').showModal()
}

const visibleRestorable = () => restoreChoice.meetings.filter((meeting) => !meeting.deletedHere || $<HTMLInputElement>('#restore-show-deleted').checked)
export const chosenRestorable = () => visibleRestorable().filter((meeting) => restoreChoice.selected.has(meeting.id))

export function renderRestoreDialog() {
  const visible = visibleRestorable()
  $('#restore-show-deleted-row').hidden = !restoreChoice.meetings.some((meeting) => meeting.deletedHere)
  const emptyState = el('p', { className: 'empty', textContent: t('backup.nothingToRestore') })
  $('#restore-list').replaceChildren(...(visible.length ? visible.map(restoreItem) : [emptyState]))
  renderRestoreConfirm()
}

function renderRestoreConfirm() {
  const count = chosenRestorable().length
  $('#restore-confirm').textContent = t('backup.restoreCount', { n: count })
  $<HTMLButtonElement>('#restore-confirm').disabled = !count
}

function restoreItem(meeting: RestorableMeeting) {
  const checkbox = el('input', { type: 'checkbox', checked: restoreChoice.selected.has(meeting.id) })
  checkbox.onchange = () => {
    if (checkbox.checked) restoreChoice.selected.add(meeting.id)
    else restoreChoice.selected.delete(meeting.id)
    renderRestoreConfirm()
  }
  const details = `${formatWhen(meeting.id)} · ${meeting.minutes} min · ${downloadSize(meeting.bytes)}`
  return el(
    'label',
    { className: meeting.deletedHere ? 'restore-item deleted' : 'restore-item' },
    checkbox,
    el('span', { className: 'row-body' }, el('span', { className: 'row-title', textContent: titleOf(meeting) }), el('span', { className: 'row-meta', textContent: details })),
  )
}

// Hiding the meetings deleted here again also unticks them, so nothing hidden gets restored.
export function toggleDeletedHere() {
  if (!$<HTMLInputElement>('#restore-show-deleted').checked) restoreChoice.meetings.filter((meeting) => meeting.deletedHere).forEach((meeting) => restoreChoice.selected.delete(meeting.id))
  renderRestoreDialog()
}

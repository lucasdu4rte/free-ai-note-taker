import { t } from '../../../shared/i18n.ts'
import { momentPlaysFrom } from '../../../shared/moments.ts'
import type { Moment } from '../../../shared/moments.ts'
import { formatTime, lineAtTime } from '../../../shared/notes.ts'
import { api, el } from '../dom.ts'
import { state } from '../state.ts'
import { playFrom } from './playback.ts'
import { shown } from './shown-meeting.ts'

let showAgain = async (_meetingId: string) => {}

/** `afterRemove` shows the meeting again, without the moment that was removed. */
export function initMoments(afterRemove: (meetingId: string) => Promise<void>) {
  showAgain = afterRemove
}

// A note is something the user wrote; a bare mark is one click to make again.
async function remove(moment: Moment, index: number) {
  const meetingId = state.selectedId
  if (!meetingId) return
  if (moment.note && !confirm(t('moment.confirmRemove', { note: moment.note }))) return
  await api.removeMoment(meetingId, index)
  await showAgain(meetingId)
}

function momentTime(moment: Moment) {
  const time = el('time', { textContent: formatTime(moment.seconds) })
  if (!shown.hasAudio) return time
  const label = t('moment.playFrom', { time: time.textContent })
  return el('button', { type: 'button', className: 'time-mark', ariaLabel: label, title: label, onclick: () => playFrom(momentPlaysFrom(moment)) }, time)
}

function momentRow(moment: Moment, index: number) {
  const removeLabel = t('moment.remove', { time: formatTime(moment.seconds) })
  const note = el('span', { className: moment.note ? 'moment-note' : 'moment-note bare', textContent: moment.note || t('moment.label') })
  const removeButton = el('button', { type: 'button', className: 'moment-remove', textContent: '×', ariaLabel: removeLabel, title: removeLabel, onclick: () => remove(moment, index) })
  return el('p', { className: 'moment' }, momentTime(moment), note, removeButton)
}

/** The transcript's rows with each marked moment after the line that was being said when it was marked. */
export function withMoments(rows: HTMLElement[], lineStarts: (number | undefined)[]): HTMLElement[] {
  const after = shown.moments.map((moment) => lineAtTime(lineStarts, moment.seconds))
  const momentsAfter = (line: number) => shown.moments.flatMap((moment, index) => (after[index] === line ? [momentRow(moment, index)] : []))
  return [...momentsAfter(-1), ...rows.flatMap((row, line) => [row, ...momentsAfter(line)])]
}

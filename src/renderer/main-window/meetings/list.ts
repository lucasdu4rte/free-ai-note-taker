import { t } from '../../../shared/i18n.ts'
import type { MeetingInfo } from '../../../shared/types.ts'
import { $, api, el } from '../dom.ts'
import { formatWhen, stepLabel, titleOf } from '../format.ts'
import { isProcessing, runs, state } from '../state.ts'
import { lockIcon } from './lock.ts'

interface ListHooks {
  openMeeting: (id: string) => void
}

let openMeeting: ListHooks['openMeeting'] = () => {}

function dotClass(meeting: MeetingInfo) {
  if (isProcessing(meeting.id)) return 'dot busy'
  return meeting.hasSummary ? 'dot ok' : 'dot warn'
}

function previewOf(meeting: MeetingInfo) {
  const run = runs.get(meeting.id)
  if (isProcessing(meeting.id)) return run!.detail || stepLabel(run!.step)
  return meeting.preview || t('meeting.noSummaryYet')
}

export async function refreshList() {
  state.meetings = await api.listMeetings()
  renderList()
}

export function renderList() {
  const query = $<HTMLInputElement>('#search').value.trim().toLowerCase()
  const visible = state.meetings.filter((m) => `${titleOf(m)} ${m.preview}`.toLowerCase().includes(query))
  $('#count').textContent = String(state.meetings.length || '')
  $('#no-meeting').hidden = Boolean(state.selectedId)
  if (!visible.length) {
    $('#meetings').replaceChildren(el('p', { className: 'empty', textContent: t(query ? 'list.noMatch' : 'list.empty') }))
    return
  }
  $('#meetings').replaceChildren(
    ...visible.map((meeting) => {
      const row = el(
        'button',
        {
          className: meeting.id === state.selectedId ? 'row on' : 'row',
          onclick: () => openMeeting(meeting.id),
          oncontextmenu: () => api.meetingMenu(meeting.id, !isProcessing(meeting.id), meeting.locked),
        },
        el('span', { className: dotClass(meeting), ariaHidden: 'true' }),
        el(
          'span',
          { className: 'row-body' },
          el('span', { className: 'row-title', textContent: titleOf(meeting) }, meeting.locked ? lockIcon() : undefined),
          el('span', { className: 'row-meta', textContent: `${formatWhen(meeting.id)} · ${meeting.minutes} min` }),
          el('span', { className: 'row-preview', textContent: previewOf(meeting) }),
        ),
      )
      if (meeting.id === state.selectedId) row.setAttribute('aria-current', 'true')
      return row
    }),
  )
}

export function initMeetingList(hooks: ListHooks) {
  openMeeting = hooks.openMeeting
  $('#search').oninput = renderList
}

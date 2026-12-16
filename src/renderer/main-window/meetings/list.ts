import { t } from '../../../shared/i18n.ts'
import { parseSummary, parseTranscript } from '../../../shared/notes.ts'
import { excerptAround, matchRanges } from '../../../shared/search.ts'
import { withSpeaker } from '../../../shared/speakers.ts'
import type { SpeakerNames } from '../../../shared/speakers.ts'
import type { MeetingInfo, MeetingSearchHit, MeetingSearchHits } from '../../../shared/types.ts'
import { renderLibraryAsk } from '../ask/ask-library.ts'
import { $, api, el } from '../dom.ts'
import { countText, formatWhen, stepLabel, titleOf } from '../format.ts'
import { isProcessing, runs, state } from '../state.ts'
import { tasksChanged } from '../tasks/changes.ts'
import { refreshCompression } from './compression.ts'
import type { MeetingSpot } from './content.ts'
import { lockIcon } from './lock.ts'
import { currentSearch, initSearch, refreshSearch } from './search.ts'
import type { ShownSearch } from './search.ts'

interface ListHooks {
  openMeeting: (id: string, spot?: MeetingSpot) => void
}

type RowText = (Node | string)[]

const MAX_HITS_SHOWN = 3
const HIT_CONTEXT_CHARS = 30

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
  refreshSearch()
  refreshCompression()
  tasksChanged()
  if (!$('#view-ask').hidden) renderLibraryAsk()
}

function meetingRow(meeting: MeetingInfo, title: RowText, details: Node[], open: () => void) {
  const row = el(
    'button',
    {
      className: meeting.id === state.selectedId ? 'row on' : 'row',
      onclick: open,
      oncontextmenu: () => api.meetingMenu(meeting.id, !isProcessing(meeting.id), meeting.locked),
    },
    el('span', { className: dotClass(meeting), ariaHidden: 'true' }),
    el(
      'span',
      { className: 'row-body' },
      el('span', { className: 'row-title' }, ...title, meeting.locked ? lockIcon() : undefined),
      el('span', { className: 'row-meta', textContent: `${formatWhen(meeting.id)} · ${meeting.minutes} min` }),
      ...details,
    ),
  )
  if (meeting.id === state.selectedId) row.setAttribute('aria-current', 'true')
  return row
}

function highlighted(text: string, query: string): RowText {
  const pieces: RowText = []
  let rest = 0
  for (const { start, end } of matchRanges(text, query)) {
    pieces.push(text.slice(rest, start), el('mark', { textContent: text.slice(start, end) }))
    rest = end
  }
  return [...pieces, text.slice(rest)]
}

// A line of the summary as the summary tab shows it: without the Markdown marks around it.
function summaryLineText(line: string) {
  const { title, sections } = parseSummary(line)
  return title || sections[0]?.heading || sections[0]?.items[0]?.text || line
}

// The search looked at what was said, not at who said it, so the speaker's name comes before the excerpt and is never highlighted.
function hitRow(hit: MeetingSearchHit, query: string, speakers: SpeakerNames | undefined) {
  if (hit.source !== 'transcript') return el('span', { className: 'row-hit' }, ...highlighted(excerptAround(summaryLineText(hit.text), query, HIT_CONTEXT_CHARS), query))
  const [line = { time: '', text: hit.text }] = parseTranscript(hit.text, speakers)
  const saidBy = withSpeaker('', line.speaker && speakers?.[line.speaker])
  return el('span', { className: 'row-hit' }, line.time ? el('time', { textContent: line.time }) : undefined, saidBy, ...highlighted(excerptAround(line.text, query, HIT_CONTEXT_CHARS), query))
}

// The summary is what opens first, so only a match that exists nowhere but in the transcript takes the reader there.
function spotOf(hits: MeetingSearchHit[]): MeetingSpot | undefined {
  if (hits.some((hit) => hit.source === 'summary')) return { tab: 'summary' }
  const spoken = hits.find((hit) => hit.source === 'transcript')
  return spoken && { tab: 'transcript', line: spoken.line }
}

function resultRow(meeting: MeetingInfo, { hits, speakers }: MeetingSearchHits, query: string) {
  const title = titleOf(meeting)
  // The title is already on the row, so it is not repeated as a line found in the summary.
  const lines = hits.filter((hit) => hit.source !== 'title' && summaryLineText(hit.text) !== title)
  const details = lines.slice(0, MAX_HITS_SHOWN).map((hit) => hitRow(hit, query, speakers))
  return meetingRow(meeting, highlighted(title, query), details, () => openMeeting(meeting.id, spotOf(hits)))
}

function announce(text: string) {
  if ($('#search-status').textContent !== text) $('#search-status').textContent = text
}

function renderSearch({ query, results, error }: ShownSearch) {
  const found = results.flatMap((result) => {
    const meeting = state.meetings.find((each) => each.id === result.id)
    return meeting ? [resultRow(meeting, result, query)] : []
  })
  if (found.length) {
    announce(countText('search.found', found.length))
    $('#meetings').replaceChildren(...found)
    return
  }
  const nothing = error ? t('search.failed', { error }) : t('list.noMatch', { query })
  announce(nothing)
  $('#meetings').replaceChildren(el('p', { className: 'empty', textContent: nothing }))
}

export function renderList() {
  $('#count').textContent = String(state.meetings.length || '')
  $('#no-meeting').hidden = Boolean(state.selectedId)
  const search = currentSearch()
  if (search) return renderSearch(search)
  announce('')
  if (!state.meetings.length) {
    $('#meetings').replaceChildren(el('p', { className: 'empty', textContent: t('list.empty') }))
    return
  }
  const rows = state.meetings.map((meeting) => meetingRow(meeting, [titleOf(meeting)], [el('span', { className: 'row-preview', textContent: previewOf(meeting) })], () => openMeeting(meeting.id)))
  $('#meetings').replaceChildren(...rows)
}

function showListOrResults() {
  renderList()
  if (!currentSearch()) $('#meetings').querySelector('.row.on')?.scrollIntoView({ block: 'nearest' })
}

export function initMeetingList(hooks: ListHooks) {
  openMeeting = hooks.openMeeting
  initSearch(showListOrResults)
}

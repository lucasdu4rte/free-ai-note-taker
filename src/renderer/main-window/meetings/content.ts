import { t } from '../../../shared/i18n.ts'
import { meetingHtml } from '../../../shared/meeting-html.ts'
import { parseSummary, parseTranscript, splitTimeMarks, timeMarkSeconds, transcriptRowOfLine } from '../../../shared/notes.ts'
import type { SummarySection, TranscriptLine } from '../../../shared/notes.ts'
import { $, api, el } from '../dom.ts'
import { tasksChanged } from '../tasks/changes.ts'
import { bringIntoView, initPlayback, markPlayingLine, timeMark } from './playback.ts'
import { shown } from './shown-meeting.ts'
import { flashMeetingStatus } from './status.ts'

type MeetingTab = 'summary' | 'transcript'
/** Where a search result opens the meeting: on its summary, or on the line of the transcript that was found. */
export type MeetingSpot = { tab: 'summary' } | { tab: 'transcript'; line: number }
type TaskItem = Extract<SummarySection['items'][number], { kind: 'task' }>

let tab: MeetingTab = 'summary'

export function renderSummary(id: string, markdown: string | undefined) {
  if (!markdown) {
    $('#panel-summary').replaceChildren(el('div', { className: 'card no-summary' }, el('p', { textContent: t('summary.empty') })))
    return
  }
  const cards = parseSummary(markdown).sections.map((section) => {
    const card = el('section', { className: 'card' })
    if (section.heading) card.append(el('h2', { textContent: section.heading }))
    let list: HTMLUListElement | undefined
    for (const item of section.items) {
      if (item.kind === 'task') {
        card.append(taskRow(id, item))
        continue
      }
      if (item.kind === 'bullet') {
        list ??= card.appendChild(el('ul'))
        list.append(el('li', {}, ...withTimeMarks(item.text)))
        continue
      }
      list = undefined
      card.append(el('p', {}, ...withTimeMarks(item.text)))
    }
    return card
  })
  $('#panel-summary').replaceChildren(...cards)
}

function taskRow(id: string, item: TaskItem) {
  const checkbox = el('input', { type: 'checkbox', checked: item.done })
  const row = el('label', { className: item.done ? 'task done' : 'task' }, checkbox, el('span', {}, ...withTimeMarks(item.text)))
  checkbox.onchange = async () => {
    row.classList.toggle('done', checkbox.checked)
    await api.toggleTask(id, item.index, checkbox.checked)
    shown.summaryText = (await api.readMeeting(id)).summary
    tasksChanged()
  }
  return row
}

// A summary may quote the transcript's time marks; without the audio there is nothing for them to play.
function withTimeMarks(text: string) {
  if (!shown.hasAudio) return [text]
  return splitTimeMarks(text).map((part) => (part.seconds === undefined ? part.text : timeMark(part.text, part.seconds)))
}

// In a transcript that says who spoke, a line nobody could be named for keeps the empty column, so every sentence starts at the same place.
function speakerTag({ speaker }: TranscriptLine) {
  if (!shown.speakers) return undefined
  if (!speaker) return el('span', { className: 'speaker' })
  const name = shown.speakers[speaker]
  return el('span', { className: `speaker ${speaker}`, title: name }, el('b', { textContent: name }))
}

function transcriptRow(line: TranscriptLine) {
  const { time, text } = line
  const seconds = timeMarkSeconds(time)
  const canPlay = seconds !== undefined && shown.hasAudio
  const row = el('p', { className: 'line' }, canPlay ? timeMark(time, seconds) : el('time', { textContent: time }), speakerTag(line), el('span', { textContent: text }))
  if (seconds !== undefined) row.dataset.seconds = String(seconds)
  return row
}

export function renderTranscript(transcript: string | undefined) {
  const lines = parseTranscript(transcript, shown.speakers)
  if (!lines.length) {
    $('#panel-transcript').replaceChildren(el('p', { className: 'muted', textContent: t('transcript.empty') }))
    return
  }
  $('#panel-transcript').replaceChildren(el('div', { className: 'card' }, ...lines.map(transcriptRow)))
  markPlayingLine()
}

const copyLabel = () => t(tab === 'summary' ? 'copy.summary' : 'copy.transcript')

export function renderTab() {
  for (const [name, button, panel] of [
    ['summary', '#tab-summary', '#panel-summary'],
    ['transcript', '#tab-transcript', '#panel-transcript'],
  ]) {
    $(button).classList.toggle('on', tab === name)
    $(button).setAttribute('aria-selected', String(tab === name))
    $(panel).hidden = tab !== name
  }
  $('#copy').ariaLabel = copyLabel()
  $('#copy').title = copyLabel()
  $<HTMLButtonElement>('#copy').disabled = !(tab === 'summary' ? shown.summaryText : shown.transcriptText)
  $<HTMLButtonElement>('#export-pdf').disabled = !(shown.summaryText || shown.transcriptText)
}

const selectTab = (name: MeetingTab) => () => {
  tab = name
  renderTab()
}

export function showMeetingSpot(spot: MeetingSpot) {
  selectTab(spot.tab)()
  if (spot.tab !== 'transcript') return
  const found = $('#panel-transcript').querySelectorAll<HTMLElement>('.line')[transcriptRowOfLine(shown.transcriptText ?? '', spot.line)]
  if (!found) return
  found.classList.add('found')
  bringIntoView(found)
}

// Rich editors (Teams, Outlook, Word) take the formatted flavour; plain ones still get the Markdown.
async function copyShownTab() {
  const markdown = (tab === 'summary' ? shown.summaryText : shown.transcriptText) ?? ''
  const html = meetingHtml(tab === 'summary' ? { summary: markdown } : { transcript: markdown, speakers: shown.speakers })
  const flavours = { 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([markdown], { type: 'text/plain' }) }
  await navigator.clipboard.write([new ClipboardItem(flavours)])
  flashMeetingStatus(t(tab === 'summary' ? 'copied.summary' : 'copied.transcript'))
}

export function initMeetingContent() {
  $('#tab-summary').onclick = selectTab('summary')
  $('#tab-transcript').onclick = selectTab('transcript')
  $('#copy').onclick = copyShownTab
  initPlayback()
}

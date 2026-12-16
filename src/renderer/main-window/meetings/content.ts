import { t } from '../../../shared/i18n.ts'
import { meetingHtml } from '../../../shared/meeting-html.ts'
import { questionsText } from '../../../shared/meeting-questions.ts'
import { parseSummary, parseTranscript, splitTimeMarks, timeMarkSeconds, transcriptRowOfLine } from '../../../shared/notes.ts'
import type { SummarySection, TranscriptLine } from '../../../shared/notes.ts'
import { isParticipant } from '../../../shared/speakers.ts'
import type { ParticipantKey } from '../../../shared/speakers.ts'
import { $, api, el } from '../dom.ts'
import { tasksChanged } from '../tasks/changes.ts'
import { bringIntoView, initPlayback, markPlayingLine, timeMark } from './playback.ts'
import { shown } from './shown-meeting.ts'
import { withMoments } from './moments.ts'
import { askSpeakerName } from './speaker-name.ts'
import { flashMeetingStatus } from './status.ts'

type MeetingTab = 'summary' | 'transcript' | 'ask'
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
export function withTimeMarks(text: string) {
  if (!shown.hasAudio) return [text]
  return splitTimeMarks(text).map((part) => (part.seconds === undefined ? part.text : timeMark(part.text, part.seconds)))
}

// In a transcript that says who spoke, a line nobody could be named for keeps the empty column, so every sentence starts at the same place.
function speakerTag({ speaker }: TranscriptLine) {
  if (!shown.speakers) return undefined
  if (!speaker) return el('span', { className: 'speaker' })
  const name = shown.speakers[speaker]
  const rename = t('speaker.rename', { name })
  const button = el('button', { type: 'button', className: 'speaker-name', textContent: name, title: rename, ariaLabel: rename, onclick: () => askSpeakerName(speaker) })
  const tag = el('span', { className: `speaker ${isParticipant(speaker) ? 'participant' : speaker}` }, button)
  if (isParticipant(speaker)) tag.style.setProperty('--voice-hue', String(voiceHue(speaker)))
  return tag
}

// Blue is the user's own colour; these keep away from it and from each other.
const VOICE_HUES = [150, 25, 285, 340, 185, 55]
const voiceHue = (participant: ParticipantKey) => VOICE_HUES[(Number(participant.slice(1)) - 1) % VOICE_HUES.length]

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
  const starts = lines.map((line) => timeMarkSeconds(line.time))
  $('#panel-transcript').replaceChildren(el('div', { className: 'card' }, ...withMoments(lines.map(transcriptRow), starts)))
  markPlayingLine()
}

// What the copy button takes from each tab. The questions have no formatted flavour: they are copied as plain text.
const COPIED: Record<MeetingTab, { text: () => string | undefined; html?: (text: string) => string }> = {
  summary: { text: () => shown.summaryText, html: (summary) => meetingHtml({ summary }) },
  transcript: { text: () => shown.transcriptText, html: (transcript) => meetingHtml({ transcript, speakers: shown.speakers }) },
  ask: { text: () => questionsText(shown.questions) },
}

const copyLabel = () => t(`copy.${tab}`)

export function renderTab() {
  for (const [name, button, panel] of [
    ['summary', '#tab-summary', '#panel-summary'],
    ['transcript', '#tab-transcript', '#panel-transcript'],
    ['ask', '#tab-ask', '#panel-ask'],
  ]) {
    $(button).classList.toggle('on', tab === name)
    $(button).setAttribute('aria-selected', String(tab === name))
    $(panel).hidden = tab !== name
  }
  $('#copy').ariaLabel = copyLabel()
  $('#copy').title = copyLabel()
  $<HTMLButtonElement>('#copy').disabled = !COPIED[tab].text()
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

/** Opens the transcript on the line that starts at `seconds`, for whoever comes from an answer that cites that moment. */
export function showTranscriptMoment(seconds: number) {
  selectTab('transcript')()
  const line = [...$('#panel-transcript').querySelectorAll<HTMLElement>('.line')].find((each) => Number(each.dataset.seconds) === seconds)
  if (!line) return
  line.classList.add('found')
  bringIntoView(line)
}

// Rich editors (Teams, Outlook, Word) take the formatted flavour; plain ones still get the Markdown.
async function copyShownTab() {
  const { text, html } = COPIED[tab]
  const copied = text() ?? ''
  const flavours: Record<string, Blob> = { 'text/plain': new Blob([copied], { type: 'text/plain' }) }
  if (html) flavours['text/html'] = new Blob([html(copied)], { type: 'text/html' })
  await navigator.clipboard.write([new ClipboardItem(flavours)])
  flashMeetingStatus(t(`copied.${tab}`))
}

export function initMeetingContent() {
  $('#tab-summary').onclick = selectTab('summary')
  $('#tab-transcript').onclick = selectTab('transcript')
  $('#tab-ask').onclick = selectTab('ask')
  $('#copy').onclick = copyShownTab
  initPlayback()
}

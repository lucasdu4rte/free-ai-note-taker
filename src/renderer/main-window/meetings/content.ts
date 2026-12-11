import { t } from '../../../shared/i18n.ts'
import { parseSummary, parseTranscript } from '../../../shared/notes.ts'
import type { SummarySection } from '../../../shared/notes.ts'
import { $, api, el } from '../dom.ts'
import { shown } from './shown-meeting.ts'

type MeetingTab = 'summary' | 'transcript'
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
        list.append(el('li', { textContent: item.text }))
        continue
      }
      list = undefined
      card.append(el('p', { textContent: item.text }))
    }
    return card
  })
  $('#panel-summary').replaceChildren(...cards)
}

function taskRow(id: string, item: TaskItem) {
  const checkbox = el('input', { type: 'checkbox', checked: item.done })
  const row = el('label', { className: item.done ? 'task done' : 'task' }, checkbox, el('span', { textContent: item.text }))
  checkbox.onchange = async () => {
    row.classList.toggle('done', checkbox.checked)
    await api.toggleTask(id, item.index, checkbox.checked)
    shown.summaryText = (await api.readMeeting(id)).summary
  }
  return row
}

export function renderTranscript(transcript: string | undefined) {
  const lines = parseTranscript(transcript)
  if (!lines.length) {
    $('#panel-transcript').replaceChildren(el('p', { className: 'muted', textContent: t('transcript.empty') }))
    return
  }
  $('#panel-transcript').replaceChildren(
    el('div', { className: 'card' }, ...lines.map((line) => el('p', { className: 'line' }, el('time', { textContent: line.time }), el('span', { textContent: line.text })))),
  )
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
}

const selectTab = (name: MeetingTab) => () => {
  tab = name
  renderTab()
}

export function initMeetingContent() {
  $('#tab-summary').onclick = selectTab('summary')
  $('#tab-transcript').onclick = selectTab('transcript')
  $('#copy').onclick = async () => {
    await navigator.clipboard.writeText((tab === 'summary' ? shown.summaryText : shown.transcriptText)!)
    $('#meeting-status').textContent = t(tab === 'summary' ? 'copied.summary' : 'copied.transcript')
    setTimeout(() => ($('#meeting-status').textContent = ''), 1500)
  }
}

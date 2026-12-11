import { t } from '../../../shared/i18n.ts'
import { splitTimeMarks } from '../../../shared/notes.ts'
import { foldText, latestOnly } from '../../../shared/search.ts'
import type { MeetingTask, MeetingTasks } from '../../../shared/types.ts'
import { showAppNotice } from '../app-notices.ts'
import { $, api, el } from '../dom.ts'
import { countText, errorText, formatWhen, titleOf } from '../format.ts'
import { renderSummary } from '../meetings/content.ts'
import { showMeeting } from '../meetings/detail.ts'
import { playFrom } from '../meetings/playback.ts'
import { shown } from '../meetings/shown-meeting.ts'
import { showView } from '../navigation.ts'
import { state } from '../state.ts'
import { onTasksChanged } from './changes.ts'

let meetings: MeetingTasks[] = []

const filterBox = () => $<HTMLInputElement>('#tasks-filter')
const showsDone = () => $<HTMLInputElement>('#tasks-show-done').checked
const openCount = () => meetings.reduce((total, meeting) => total + meeting.tasks.filter((task) => !task.done).length, 0)

async function openMeeting(id: string) {
  showView('meetings')
  await showMeeting(id)
}

async function listenInMeeting(id: string, seconds: number) {
  await openMeeting(id)
  playFrom(seconds)
}

// The player belongs to the open meeting, so a time mark here first opens the meeting the task came from.
function timeMark(meeting: MeetingTasks, time: string, seconds: number) {
  const label = t('tasks.playFrom', { time })
  return el('button', { type: 'button', className: 'time-mark', ariaLabel: label, title: label, onclick: () => listenInMeeting(meeting.id, seconds) }, el('time', { textContent: time }))
}

function withTimeMarks(meeting: MeetingTasks, text: string) {
  if (!meeting.hasAudio) return [text]
  return splitTimeMarks(text).map((part) => (part.seconds === undefined ? part.text : timeMark(meeting, part.text, part.seconds)))
}

async function redrawIfOpen(id: string) {
  if (id !== state.selectedId) return
  const { summary } = await api.readMeeting(id)
  if (id !== state.selectedId) return
  shown.summaryText = summary
  renderSummary(id, summary)
}

function renderCount() {
  $('#tasks-count').textContent = String(openCount() || '')
}

// A ticked task stays where it is, crossed out, until the list is drawn again: vanishing under the pointer would
// leave no way to undo a wrong click.
async function tick(meeting: MeetingTasks, task: MeetingTask, checkbox: HTMLInputElement, row: HTMLElement) {
  const done = checkbox.checked
  row.classList.toggle('done', done)
  try {
    await api.toggleTask(meeting.id, task.index, done)
    task.done = done
    await redrawIfOpen(meeting.id)
  } catch (error) {
    checkbox.checked = task.done
    row.classList.toggle('done', task.done)
    showAppNotice(t('tasks.saveFailed', { error: errorText(error) }))
  }
  renderCount()
}

function taskRow(meeting: MeetingTasks, task: MeetingTask) {
  const checkbox = el('input', { type: 'checkbox', checked: task.done })
  const row = el('label', { className: task.done ? 'task done' : 'task' }, checkbox, el('span', {}, ...withTimeMarks(meeting, task.text)))
  checkbox.onchange = () => tick(meeting, task, checkbox, row)
  return row
}

function meetingCard(meeting: MeetingTasks, tasks: MeetingTask[]) {
  const title = titleOf(meeting)
  const open = el('button', { type: 'button', className: 'task-meeting', textContent: title, title: t('tasks.openMeeting'), onclick: () => openMeeting(meeting.id) })
  const head = el('h2', { className: 'task-group-head' }, open, el('span', { textContent: formatWhen(meeting.id) }))
  return el('section', { className: 'card', ariaLabel: title }, head, ...tasks.map((task) => taskRow(meeting, task)))
}

function shownTasks(meeting: MeetingTasks, needle: string) {
  const wanted = meeting.tasks.filter((task) => showsDone() || !task.done)
  if (!needle || foldText(titleOf(meeting)).includes(needle)) return wanted
  return wanted.filter((task) => foldText(task.text).includes(needle))
}

function emptyText(query: string) {
  if (query) return t('tasks.noMatch', { query })
  return t(meetings.length ? 'tasks.allDone' : 'tasks.empty')
}

function announce(text: string) {
  if ($('#tasks-status').textContent !== text) $('#tasks-status').textContent = text
}

function renderTasks() {
  renderCount()
  const query = filterBox().value.trim()
  const groups = meetings.map((meeting) => ({ meeting, tasks: shownTasks(meeting, foldText(query)) })).filter(({ tasks }) => tasks.length)
  if (!groups.length) {
    announce(emptyText(query))
    $('#tasks').replaceChildren(el('p', { className: 'empty', textContent: emptyText(query) }))
    return
  }
  const shownCount = groups.reduce((total, { tasks }) => total + tasks.length, 0)
  announce(countText('tasks.shown', shownCount))
  $('#tasks').replaceChildren(...groups.map(({ meeting, tasks }) => meetingCard(meeting, tasks)))
}

const answers = latestOnly(
  () => api.listTasks(),
  (_question: undefined, found) => {
    meetings = found
    renderTasks()
  },
)

export const loadTasks = () => answers.ask(undefined)

const refreshTasks = () => loadTasks().catch((error: unknown) => console.error('Could not read the tasks:', error))

export function redrawTasks() {
  renderTasks()
}

export function initTasks() {
  filterBox().oninput = renderTasks
  filterBox().onkeydown = (event) => {
    if (event.key !== 'Escape' || !filterBox().value) return
    event.preventDefault()
    filterBox().value = ''
    renderTasks()
  }
  $('#tasks-show-done').onchange = renderTasks
  document.querySelector('.nav[data-view="tasks"]')?.addEventListener('click', refreshTasks)
  onTasksChanged(refreshTasks)
}

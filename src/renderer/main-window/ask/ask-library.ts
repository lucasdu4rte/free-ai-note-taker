import { t } from '../../../shared/i18n.ts'
import { LIBRARY_SUGGESTED_QUESTIONS, splitSourceMarks } from '../../../shared/library-questions.ts'
import type { SourceMark } from '../../../shared/library-questions.ts'
import { MAX_QUESTION_CHARS, cleanQuestion } from '../../../shared/meeting-questions.ts'
import { timeMarkSeconds } from '../../../shared/notes.ts'
import type { AskResult, LibraryQuestion, QuestionSource } from '../../../shared/types.ts'
import { showAppNotice } from '../app-notices.ts'
import { $, api, el } from '../dom.ts'
import { errorText, titleOf } from '../format.ts'
import { LONG_WAIT_MS, exchangeCard, problemNotice, suggestionsCard, waitingCard, waitingText } from '../meetings/ask-cards.ts'
import type { Wait } from '../meetings/ask-cards.ts'
import { showTranscriptMoment } from '../meetings/content.ts'
import { showMeeting } from '../meetings/detail.ts'
import { playFrom } from '../meetings/playback.ts'
import { shown } from '../meetings/shown-meeting.ts'
import { showView } from '../navigation.ts'
import { state } from '../state.ts'

let questions: LibraryQuestion[] = []
let wait: Wait | undefined
let problem: string | undefined

const log = () => $('#ask-all-log')
const input = () => $<HTMLInputElement>('#ask-all-input')
const sendButton = () => $<HTMLButtonElement>('#ask-all-send')
const cancelButton = () => $<HTMLButtonElement>('#ask-all-cancel')
const clearButton = () => $<HTMLButtonElement>('#ask-all-clear')

async function openSource(id: string, seconds: number | undefined) {
  showView('meetings')
  await showMeeting(id, { tab: 'summary' })
  if (seconds === undefined || state.selectedId !== id) return
  showTranscriptMoment(seconds)
  if (shown.hasAudio) playFrom(seconds)
}

// The meeting may have been renamed or deleted since the answer was written.
function sourceMark(source: QuestionSource, time?: string) {
  const meeting = state.meetings.find((each) => each.id === source.id)
  const title = meeting ? titleOf(meeting) : source.title || t('askAll.deletedMeeting')
  const name = el('span', { className: 'source-title', textContent: title })
  const moment = time ? el('time', { textContent: time }) : undefined
  if (!meeting) return el('span', { className: 'source-mark gone', title: t('askAll.deletedMeeting') }, name, moment)
  const label = time ? t('askAll.openAt', { title, time }) : t('askAll.open', { title })
  return el('button', { type: 'button', className: 'source-mark', ariaLabel: label, title: label, onclick: () => openSource(source.id, timeMarkSeconds(time ?? '')) }, name, moment)
}

const cited = (sources: QuestionSource[], { ref, time }: SourceMark) => {
  const source = sources.find((each) => each.ref === ref)
  return source ? sourceMark(source, time) : ''
}

const withSources = (sources: QuestionSource[]) => (text: string) => splitSourceMarks(text).map((part) => (part.mark ? cited(sources, part.mark) : part.text))

const consulted = (sources: QuestionSource[]) => el('p', { className: 'ask-sources' }, el('span', { textContent: t('askAll.consulted') }), ...sources.map((source) => sourceMark(source)))

const answeredCard = ({ question, answer, sources }: LibraryQuestion) => exchangeCard(question, answer, withSources(sources), ...(sources.length ? [consulted(sources)] : []))

const suggestions = () =>
  suggestionsCard(
    t('askAll.intro'),
    LIBRARY_SUGGESTED_QUESTIONS.map((name) => t(`askAll.suggestion.${name}`)),
    ask,
  )

function logContent() {
  if (!state.meetings.length && !questions.length) return [el('p', { className: 'muted', textContent: t('askAll.noMeetings') })]
  const cards = questions.map(answeredCard)
  if (!cards.length && !wait) cards.push(suggestions())
  if (wait) cards.push(waitingCard(wait, 'askAll.waiting'))
  if (problem) cards.push(problemNotice(problem))
  if (!state.meetings.length) cards.push(el('p', { className: 'muted', textContent: t('askAll.noMeetings') }))
  return cards
}

export function renderLibraryAsk() {
  log().replaceChildren(...logContent())
  log().scrollTop = log().scrollHeight
  input().disabled = Boolean(wait) || !state.meetings.length
  sendButton().hidden = Boolean(wait)
  sendButton().disabled = input().disabled
  cancelButton().hidden = !wait
  cancelButton().disabled = false
  cancelButton().textContent = t('action.cancel')
  clearButton().hidden = !questions.length
  clearButton().disabled = Boolean(wait)
}

function explainLongWait() {
  const shownWait = log().querySelector('.ask-waiting')
  if (wait && shownWait) shownWait.textContent = waitingText(wait, 'askAll.waiting')
}

// Disabling the field or hiding a button drops the focus to the top of the window; whoever was here is kept here.
const hasFocus = () => $('#view-ask').contains(document.activeElement)

function giveBack(question: string) {
  if (!input().value) input().value = question
}

function showResult(question: string, result: AskResult<LibraryQuestion>) {
  if (result.status === 'answered') {
    questions = [...questions, result.exchange]
    return
  }
  giveBack(question)
  if (result.status === 'no-service') problem = t('ask.noService')
}

async function ask(asked: string) {
  const question = cleanQuestion(asked)
  if (!question || wait) return
  const askedFromTheView = hasFocus()
  wait = { question, since: Date.now() }
  problem = undefined
  input().value = ''
  renderLibraryAsk()
  if (askedFromTheView) cancelButton().focus()
  const longWait = setTimeout(explainLongWait, LONG_WAIT_MS)
  try {
    showResult(question, await api.askLibrary(question))
  } catch (error) {
    giveBack(question)
    problem = t('ask.failed', { error: errorText(error) })
  }
  clearTimeout(longWait)
  wait = undefined
  const waitedOnTheView = hasFocus()
  renderLibraryAsk()
  if (waitedOnTheView) input().focus()
}

function cancelAsking() {
  cancelButton().disabled = true
  cancelButton().textContent = t('action.cancelling')
  api.cancelAskingLibrary()
}

async function clearQuestions() {
  if (!confirm(t('askAll.confirmClear'))) return
  try {
    await api.clearLibraryQuestions()
  } catch (error) {
    showAppNotice(t('ask.clearFailed', { error: errorText(error) }))
    return
  }
  questions = []
  problem = undefined
  renderLibraryAsk()
  input().focus()
}

export async function loadLibraryAsk() {
  questions = await api.libraryQuestions()
  renderLibraryAsk()
}

export function initLibraryAsk() {
  input().maxLength = MAX_QUESTION_CHARS
  $('#ask-all-form').onsubmit = (event) => {
    event.preventDefault()
    ask(input().value)
  }
  cancelButton().onclick = cancelAsking
  clearButton().onclick = clearQuestions
  // The meetings may have been recorded, renamed or deleted since the answers were drawn.
  $('.nav[data-view="ask"]').addEventListener('click', renderLibraryAsk)
}

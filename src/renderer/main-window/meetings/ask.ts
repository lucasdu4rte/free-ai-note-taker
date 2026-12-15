import { t } from '../../../shared/i18n.ts'
import { MAX_QUESTION_CHARS, SUGGESTED_QUESTIONS, cleanQuestion } from '../../../shared/meeting-questions.ts'
import type { AskResult } from '../../../shared/types.ts'
import { $, api, el } from '../dom.ts'
import { errorText } from '../format.ts'
import { state } from '../state.ts'
import { LONG_WAIT_MS, exchangeCard, problemNotice, suggestionsCard, waitingCard, waitingText } from './ask-cards.ts'
import type { Wait } from './ask-cards.ts'
import { renderTab, withTimeMarks } from './content.ts'
import { shown } from './shown-meeting.ts'
import { flashMeetingStatus } from './status.ts'

// Per meeting, so an answer that arrives after another meeting was opened is not shown in the wrong one.
const waiting = new Map<string, Wait>()
const problems = new Map<string, string>()
let renderedId: string | undefined

const log = () => $('#ask-log')
const input = () => $<HTMLInputElement>('#ask-input')
const sendButton = () => $<HTMLButtonElement>('#ask-send')
const cancelButton = () => $<HTMLButtonElement>('#ask-cancel')
const clearButton = () => $<HTMLButtonElement>('#ask-clear')

const meetingSuggestions = () =>
  suggestionsCard(
    t('ask.intro'),
    SUGGESTED_QUESTIONS.map((name) => t(`ask.suggestion.${name}`)),
    ask,
  )

function logContent(id: string) {
  if (!shown.transcriptText?.trim()) return [el('p', { className: 'muted', textContent: t('ask.noTranscript') })]
  const wait = waiting.get(id)
  const problem = problems.get(id)
  const cards = shown.questions.map(({ question, answer }) => exchangeCard(question, answer, withTimeMarks))
  if (!cards.length && !wait) cards.push(meetingSuggestions())
  if (wait) cards.push(waitingCard(wait, 'ask.waiting'))
  if (problem) cards.push(problemNotice(problem))
  return cards
}

export function renderMeetingAsk() {
  const id = state.selectedId
  if (!id) return
  if (id !== renderedId) input().value = ''
  renderedId = id
  const isWaiting = waiting.has(id)
  log().replaceChildren(...logContent(id))
  log().scrollTop = log().scrollHeight
  input().disabled = isWaiting || !shown.transcriptText?.trim()
  sendButton().hidden = isWaiting
  sendButton().disabled = input().disabled
  cancelButton().hidden = !isWaiting
  cancelButton().disabled = false
  cancelButton().textContent = t('action.cancel')
  clearButton().hidden = !shown.questions.length
  clearButton().disabled = isWaiting
  renderTab()
}

const isShown = (id: string) => id === state.selectedId

function explainLongWait(id: string) {
  const wait = waiting.get(id)
  const shownWait = log().querySelector('.ask-waiting')
  if (wait && shownWait && isShown(id)) shownWait.textContent = waitingText(wait, 'ask.waiting')
}

// Disabling the field or hiding a button drops the focus to the top of the window; whoever was here is kept here.
const hasFocus = () => $('#panel-ask').contains(document.activeElement)

function giveBack(id: string, question: string) {
  if (isShown(id) && !input().value) input().value = question
}

function showResult(id: string, question: string, result: AskResult) {
  if (result.status === 'answered') {
    if (isShown(id)) shown.questions = [...shown.questions, result.exchange]
    return
  }
  giveBack(id, question)
  if (result.status === 'no-service') problems.set(id, t('ask.noService'))
  else if (isShown(id)) flashMeetingStatus(t('ask.cancelled'))
}

async function ask(asked: string) {
  const id = state.selectedId
  const question = cleanQuestion(asked)
  if (!id || !question || waiting.has(id)) return
  const askedFromThePanel = hasFocus()
  waiting.set(id, { question, since: Date.now() })
  problems.delete(id)
  input().value = ''
  renderMeetingAsk()
  if (askedFromThePanel) cancelButton().focus()
  const longWait = setTimeout(() => explainLongWait(id), LONG_WAIT_MS)
  try {
    showResult(id, question, await api.askMeeting(id, question))
  } catch (error) {
    giveBack(id, question)
    problems.set(id, t('ask.failed', { error: errorText(error) }))
  }
  clearTimeout(longWait)
  waiting.delete(id)
  if (!isShown(id)) return
  const waitedOnThePanel = hasFocus()
  renderMeetingAsk()
  if (waitedOnThePanel) input().focus()
}

function cancelAsking() {
  if (!state.selectedId) return
  cancelButton().disabled = true
  cancelButton().textContent = t('action.cancelling')
  api.cancelAsking(state.selectedId)
}

async function clearQuestions() {
  const id = state.selectedId
  if (!id || !confirm(t('ask.confirmClear'))) return
  try {
    await api.clearMeetingQuestions(id)
  } catch (error) {
    flashMeetingStatus(t('ask.clearFailed', { error: errorText(error) }), 5000)
    return
  }
  problems.delete(id)
  if (!isShown(id)) return
  shown.questions = []
  renderMeetingAsk()
  input().focus()
}

export function initMeetingAsk() {
  input().maxLength = MAX_QUESTION_CHARS
  $('#ask-form').onsubmit = (event) => {
    event.preventDefault()
    ask(input().value)
  }
  cancelButton().onclick = cancelAsking
  clearButton().onclick = clearQuestions
}

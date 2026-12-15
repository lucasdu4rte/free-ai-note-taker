import { t } from '../../../shared/i18n.ts'
import { answerLines } from '../../../shared/meeting-questions.ts'
import { $, el } from '../dom.ts'
import { showView } from '../navigation.ts'

// A service out of quota is retried for about a minute before the question fails; past this, the wait is explained.
export const LONG_WAIT_MS = 12_000

export interface Wait {
  question: string
  since: number
}

type Inline = (text: string) => (Node | string)[]

/** An answer as paragraphs and lists. `inline` turns what a line cites (a moment, a meeting) into something to click. */
function answerNodes(answer: string, inline: Inline) {
  const nodes: HTMLElement[] = []
  let list: HTMLUListElement | undefined
  for (const { kind, text } of answerLines(answer)) {
    if (kind === 'text') {
      list = undefined
      nodes.push(el('p', {}, ...inline(text)))
      continue
    }
    if (!list) {
      list = el('ul')
      nodes.push(list)
    }
    list.append(el('li', {}, ...inline(text)))
  }
  return nodes
}

export const exchangeCard = (question: string, answer: string, inline: Inline, ...after: HTMLElement[]) =>
  el('section', { className: 'card' }, el('h2', { textContent: question }), ...answerNodes(answer, inline), ...after)

export const waitingText = ({ since }: Wait, key: string) => t(Date.now() - since >= LONG_WAIT_MS ? 'ask.waitingLong' : key)

export const waitingCard = (wait: Wait, key: string) =>
  el('section', { className: 'card' }, el('h2', { textContent: wait.question }), el('p', { className: 'ask-waiting loading', textContent: waitingText(wait, key) }))

export function suggestionsCard(intro: string, questions: string[], ask: (question: string) => void) {
  const suggestions = questions.map((question) => el('button', { type: 'button', className: 'test-btn', textContent: question, onclick: () => ask(question) }))
  const group = el('div', { className: 'ask-suggestions', role: 'group', ariaLabel: t('ask.suggestions') }, ...suggestions)
  return el('section', { className: 'card' }, el('p', { textContent: intro }), group)
}

function openAiSettings() {
  showView('settings')
  $('.subnav-item[data-page=llm]').click()
}

export function problemNotice(text: string) {
  const openSettings = el('button', { type: 'button', className: 'test-btn', textContent: t('ask.openSettings'), onclick: openAiSettings })
  return el('div', { className: 'notice ask-problem', role: 'alert' }, el('span', { textContent: text }), openSettings)
}

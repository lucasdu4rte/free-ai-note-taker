// Pure code shared by the main process (which asks the AI and keeps the answers) and the window (which shows them), so it must not import Node or DOM modules.
import type { MeetingQuestion } from './types.ts'

export const MAX_QUESTION_CHARS = 500

/** The first questions offered about a meeting, as the endings of their `ask.suggestion.*` messages. */
export const SUGGESTED_QUESTIONS = ['decisions', 'tasks', 'topics', 'open']

/** A question as it is asked and kept: one line, without the spaces around it. Anything that is not text is no question. */
export const cleanQuestion = (asked: unknown) => (typeof asked === 'string' ? asked.replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION_CHARS) : '')

const isText = (value: unknown): value is string => typeof value === 'string'

export const isMeetingQuestion = (saved: unknown): saved is MeetingQuestion =>
  typeof saved === 'object' && saved !== null && 'question' in saved && 'answer' in saved && 'askedAt' in saved && isText(saved.question) && isText(saved.answer) && isText(saved.askedAt)

export interface AnswerLine {
  kind: 'bullet' | 'text'
  text: string
}

const BULLET = /^(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/
const HEADING_MARK = /^#{1,6}\s+/
const BOLD = /\*\*(.+?)\*\*/g

function answerLine(line: string): AnswerLine {
  const bullet = line.match(BULLET)
  const text = (bullet?.[1] ?? line.replace(HEADING_MARK, '')).replace(BOLD, '$1')
  return { kind: bullet ? 'bullet' : 'text', text }
}

/** An answer as the lines the window shows. The AI writes Markdown: its list items stay list items and the rest becomes plain paragraphs. */
export const answerLines = (answer: string): AnswerLine[] =>
  answer
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(answerLine)
    .filter((line) => line.text)

export const questionsText = (questions: MeetingQuestion[]) => questions.map(({ question, answer }) => `${question}\n${answer}`).join('\n\n')

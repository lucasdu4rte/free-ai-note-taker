// Pure code shared by the main process (which asks the AI about every meeting at once) and the window (which shows the
// answers), so it must not import Node or DOM modules.
import { isMeetingQuestion } from './meeting-questions.ts'
import type { LibraryQuestion, QuestionSource } from './types.ts'

/** The questions kept across the meetings: past this, the oldest ones go. */
export const MAX_LIBRARY_QUESTIONS = 50

/** The first questions offered about every meeting, as the endings of their `askAll.suggestion.*` messages. */
export const LIBRARY_SUGGESTED_QUESTIONS = ['decisions', 'tasks', 'open']

const isSource = (saved: unknown): saved is QuestionSource =>
  typeof saved === 'object' && saved !== null && 'ref' in saved && 'id' in saved && 'title' in saved && typeof saved.ref === 'number' && typeof saved.id === 'string' && typeof saved.title === 'string'

export const isLibraryQuestion = (saved: unknown): saved is LibraryQuestion => isMeetingQuestion(saved) && 'sources' in saved && Array.isArray(saved.sources) && saved.sources.every(isSource)

/** Where an answer says something came from: the meeting it was given as R1, R2… and, from a transcript, the time of the line. */
export interface SourceMark {
  ref: number
  time?: string
}

export interface SourcePart {
  text: string
  mark?: SourceMark
}

const TIME = String.raw`(?:\d+:)?\d{1,3}:[0-5]\d`
// The AI is asked for [R1 12:34] and also writes [R1, 12:34], [R1 12:34, 13:10] and [R1; R2].
const MARKS = new RegExp(String.raw`(\s*)\[(R\d+(?:[\s,;]+(?:R\d+|${TIME}))*)\]`, 'g')
const REF_OR_TIME = new RegExp(String.raw`R(\d+)|(${TIME})`, 'g')

function marksIn(written: string) {
  const marks: SourceMark[] = []
  for (const [, ref, time] of written.matchAll(REF_OR_TIME)) {
    const last = marks.at(-1)
    if (ref) marks.push({ ref: Number(ref) })
    else if (last && last.time === undefined) last.time = time
    else if (last) marks.push({ ref: last.ref, time })
  }
  return marks
}

export const sourceMarkText = ({ ref, time }: SourceMark) => (time ? `[R${ref} ${time}]` : `[R${ref}]`)

/** Writes each group of source marks again as `shown` says. Nothing shown takes the group out, with the space before it. */
export const replaceSourceMarks = (text: string, shown: (marks: SourceMark[]) => string) =>
  text.replace(MARKS, (_written, space: string, marks: string) => {
    const replaced = shown(marksIn(marks))
    return replaced ? `${space}${replaced}` : ''
  })

/** Keeps of each source mark what `known` returns for it, written the one way the window reads. */
export const rewriteSourceMarks = (text: string, known: (mark: SourceMark) => SourceMark | undefined) =>
  replaceSourceMarks(text, (marks) => [...new Set(marks.flatMap((mark) => known(mark) ?? []).map(sourceMarkText))].join(' '))

export function splitSourceMarks(text: string): SourcePart[] {
  const parts: SourcePart[] = []
  let rest = 0
  for (const found of text.matchAll(MARKS)) {
    const before = text.slice(rest, found.index) + (found[1] ?? '')
    if (before) parts.push({ text: before })
    marksIn(found[2] ?? '').forEach((mark, index) => parts.push(...(index ? [{ text: ' ' }] : []), { text: sourceMarkText(mark), mark }))
    rest = found.index + found[0].length
  }
  if (rest < text.length) parts.push({ text: text.slice(rest) })
  return parts
}

/** A source mark for someone who does not have the list of meetings at hand: the title in the place of R1. */
export function citedAs({ ref, time }: SourceMark, sources: QuestionSource[]) {
  const title = sources.find((source) => source.ref === ref)?.title || `R${ref}`
  return time ? `${title}, ${time}` : title
}

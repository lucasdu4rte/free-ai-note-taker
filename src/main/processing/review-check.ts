// Decides whether a block the AI reviewed can replace the raw block it came from.
import { splitSpeaker } from '../../shared/speakers.ts'
import type { SpeakerNames } from '../../shared/speakers.ts'

// Every reviewed block in the test fixtures is as long as its raw block or longer (punctuation is added), and taking
// out filler words and repetitions trims a block of speech, it does not halve it. Half the text gone means the block
// was summarized or cut short.
export const MIN_KEPT_TEXT_RATIO = 0.5

// Taking out a line that is only a filler ("é...", "uhum") or joining a line to the one before is honest cleanup, and
// refusing it would leave whole blocks unrevised. One line in five is far more than that needs.
export const MIN_KEPT_LINES_RATIO = 0.8

const TIME_MARK = /^\[\d+(?::\d{2}){1,2}\]/

const linesOf = (block: string) =>
  block
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

// What a review must hand back untouched at the start of a line: its time mark and, when the line says who spoke, the
// speaker. Without `speakers` the meeting names nobody, and the start of a line is only its time mark.
function lineStart(line: string, speakers: SpeakerNames | undefined) {
  const [mark] = line.match(TIME_MARK) ?? []
  if (!mark) return []
  const { speaker = '' } = splitSpeaker(line.slice(mark.length).trimStart(), speakers)
  return [`${mark}${speaker}`]
}

const lineStarts = (block: string, speakers: SpeakerNames | undefined) => linesOf(block).flatMap((line) => lineStart(line, speakers))

const spokenChars = (block: string) => linesOf(block).reduce((total, line) => total + line.replace(TIME_MARK, '').trim().length, 0)

const unmarkedLines = (block: string) => linesOf(block).filter((line) => !TIME_MARK.test(line)).length

function keepsOrderOf(rawStarts: string[], reviewedStarts: string[]) {
  let next = 0
  for (const start of reviewedStarts) {
    next = rawStarts.indexOf(start, next) + 1
    if (!next) return false
  }
  return true
}

// A block cut short loses its last lines, so the last mark has to be there; a comment in place of the transcript, or
// before it, shows up as a line without a mark; a mark the raw block does not have was made up. A line whose speaker
// was dropped, swapped or made up starts in a way no raw line does, so it fails like a made-up mark.
function keepsTheLineStarts(rawBlock: string, reviewedBlock: string, speakers: SpeakerNames | undefined) {
  const rawStarts = lineStarts(rawBlock, speakers)
  const reviewedStarts = lineStarts(reviewedBlock, speakers)
  if (unmarkedLines(reviewedBlock) > unmarkedLines(rawBlock)) return false
  if (reviewedStarts.at(0) !== rawStarts.at(0) || reviewedStarts.at(-1) !== rawStarts.at(-1)) return false
  if (reviewedStarts.length < rawStarts.length * MIN_KEPT_LINES_RATIO) return false
  return keepsOrderOf(rawStarts, reviewedStarts)
}

/** `speakers` are the names saved with the meeting's transcript, when it says who spoke. */
export function isAcceptableReview(rawBlock: string, reviewedBlock: string, speakers?: SpeakerNames) {
  if (!keepsTheLineStarts(rawBlock, reviewedBlock, speakers)) return false
  return spokenChars(reviewedBlock) >= spokenChars(rawBlock) * MIN_KEPT_TEXT_RATIO
}

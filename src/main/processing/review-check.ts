// Decides whether a block the AI reviewed can replace the raw block it came from.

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

const timeMarks = (block: string) => linesOf(block).flatMap((line) => line.match(TIME_MARK) ?? [])

const spokenChars = (block: string) => linesOf(block).reduce((total, line) => total + line.replace(TIME_MARK, '').trim().length, 0)

const unmarkedLines = (block: string) => linesOf(block).filter((line) => !TIME_MARK.test(line)).length

function keepsOrderOf(rawMarks: string[], reviewedMarks: string[]) {
  let next = 0
  for (const mark of reviewedMarks) {
    next = rawMarks.indexOf(mark, next) + 1
    if (!next) return false
  }
  return true
}

// A block cut short loses its last lines, so the last mark has to be there; a comment in place of the transcript, or
// before it, shows up as a line without a mark; a mark the raw block does not have was made up.
function keepsTheMarks(rawBlock: string, reviewedBlock: string) {
  const rawMarks = timeMarks(rawBlock)
  const reviewedMarks = timeMarks(reviewedBlock)
  if (unmarkedLines(reviewedBlock) > unmarkedLines(rawBlock)) return false
  if (reviewedMarks.at(0) !== rawMarks.at(0) || reviewedMarks.at(-1) !== rawMarks.at(-1)) return false
  if (reviewedMarks.length < rawMarks.length * MIN_KEPT_LINES_RATIO) return false
  return keepsOrderOf(rawMarks, reviewedMarks)
}

export function isAcceptableReview(rawBlock: string, reviewedBlock: string) {
  if (!keepsTheMarks(rawBlock, reviewedBlock)) return false
  return spokenChars(reviewedBlock) >= spokenChars(rawBlock) * MIN_KEPT_TEXT_RATIO
}

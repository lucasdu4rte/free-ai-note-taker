// Decides whether a block the AI reviewed can replace the raw block it came from.

// Every reviewed block in the test fixtures is as long as its raw block or longer (punctuation is added), and taking
// out filler words and repetitions trims a block of speech, it does not halve it. Half the text gone means the block
// was summarized or cut short.
export const MIN_KEPT_TEXT_RATIO = 0.5

const TIME_MARK = /^\[\d+(?::\d{2}){1,2}\]/

const linesOf = (block: string) =>
  block
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

const timeMarks = (block: string) => linesOf(block).flatMap((line) => line.match(TIME_MARK) ?? [])

const spokenChars = (block: string) => linesOf(block).reduce((total, line) => total + line.replace(TIME_MARK, '').trim().length, 0)

// The marks are compared line by line: the transcript view reads one mark at the start of each line, so a review
// that joins two lines, drops one or answers with a comment has lost a mark even when the words are all there.
export function isAcceptableReview(rawBlock: string, reviewedBlock: string) {
  if (timeMarks(reviewedBlock).join() !== timeMarks(rawBlock).join()) return false
  return spokenChars(reviewedBlock) >= spokenChars(rawBlock) * MIN_KEPT_TEXT_RATIO
}

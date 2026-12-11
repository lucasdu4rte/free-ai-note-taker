// Pure code shared by the main process (which searches the files) and the window (which highlights what was found).

export interface TextRange {
  start: number
  end: number
}

const COMBINING_MARKS = /\p{M}/gu

// Lowercasing writes a word-final sigma differently, which would make the same word fold in two ways.
export const foldText = (text: string) => text.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase().replaceAll('ς', 'σ')

// Folding changes the length of the text ("ç" may be one character or two), so each folded character remembers where it came from.
function foldWithOrigins(text: string) {
  const origins: number[] = []
  let folded = ''
  let offset = 0
  for (const character of text) {
    const piece = foldText(character)
    folded += piece
    for (let i = 0; i < piece.length; i++) origins.push(offset)
    offset += character.length
  }
  origins.push(text.length)
  return { folded, origins }
}

export function matchRanges(text: string, query: string): TextRange[] {
  const needle = foldText(query.trim())
  if (!needle) return []
  const { folded, origins } = foldWithOrigins(text)
  const ranges: TextRange[] = []
  for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + needle.length)) {
    ranges.push({ start: origins[at] ?? 0, end: origins[at + needle.length] ?? text.length })
  }
  return ranges
}

/** The text cut to `radius` characters around its first match, at word boundaries, so a long line still shows what was found. */
export function excerptAround(text: string, query: string, radius = 40) {
  const [first = { start: 0, end: 0 }] = matchRanges(text, query)
  let start = Math.max(0, first.start - radius)
  let end = Math.min(text.length, first.end + radius)
  const nextWord = text.indexOf(' ', start) + 1
  const lastSpace = text.lastIndexOf(' ', end)
  if (start > 0 && text[start - 1] !== ' ' && nextWord > 0 && nextWord <= first.start) start = nextWord
  if (end < text.length && lastSpace >= first.end) end = lastSpace
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`
}

/** Runs one search per question and delivers only the answer to the most recent one, whatever order the answers arrive in. */
export function latestOnly<Query, Answer>(search: (query: Query) => Promise<Answer>, deliver: (query: Query, answer: Answer) => void) {
  let latest = 0
  return {
    async ask(query: Query) {
      const ticket = ++latest
      try {
        const answer = await search(query)
        if (ticket === latest) deliver(query, answer)
      } catch (error) {
        if (ticket === latest) throw error
      }
    },
    cancel() {
      latest++
    },
  }
}

// Pure code shared by the main process (which writes the prompts) and the settings window (which counts and warns), so it must not import Node or DOM modules.

export const SUMMARY_STYLES = ['general', 'one-on-one', 'standup', 'client', 'interview']
export const DEFAULT_SUMMARY_STYLE = 'general'

export const isSummaryStyle = (style: unknown): style is string => typeof style === 'string' && SUMMARY_STYLES.includes(style)

// A meeting's own choice: a style, or '' to follow the settings.
export const isMeetingSummaryStyle = (choice: unknown): choice is string => choice === '' || isSummaryStyle(choice)

export function summaryStyleFor(meetingChoice: string | undefined, settingsStyle: string | undefined) {
  if (isSummaryStyle(meetingChoice)) return meetingChoice
  return isSummaryStyle(settingsStyle) ? settingsStyle : DEFAULT_SUMMARY_STYLE
}

// The vocabulary and the instructions travel in every request to the AI, so they are kept short: a free tier counts every word.
export const MAX_VOCABULARY_TERMS = 100
export const MAX_VOCABULARY_LINE_CHARS = 60
export const MAX_SUMMARY_INSTRUCTIONS_CHARS = 500
// What the field holds, so the lines left out stay there for the user to fix instead of vanishing.
export const MAX_VOCABULARY_TEXT_CHARS = 20_000

/** A name or term as it should be written, and the wrong forms the transcription tends to give it. */
export interface VocabularyEntry {
  term: string
  heardAs: string[]
}

export interface ParsedVocabulary {
  entries: VocabularyEntry[]
  /** Line numbers, counted from 1, left out for being longer than the limit. */
  tooLong: number[]
  /** How many terms were left out for coming after the last one that fits. */
  beyondLimit: number
}

const HEARD_AS_SEPARATOR = /\s*(?::|←|<-)\s*/
// Apostrophes stay: they are part of names like O'Brien.
const QUOTES = /["“”]/g
const UNSAFE_IN_PROMPT = /[<>\p{Cc}]/gu

// Angle brackets are taken out so nothing the user types can close the block that marks it as data in a prompt.
const promptSafe = (text: string) => text.replace(UNSAFE_IN_PROMPT, ' ').replace(/\s+/g, ' ').trim()

const termKey = (term: string) => term.toLocaleLowerCase()

function parseVocabularyLine(line: string): VocabularyEntry {
  const [term = '', ...heardAs] = line.split(HEARD_AS_SEPARATOR)
  const forms = heardAs
    .join(',')
    .split(',')
    .map((form) => promptSafe(form.replace(QUOTES, '')))
  return { term: promptSafe(term.replace(QUOTES, '')), heardAs: forms.filter(Boolean) }
}

/** One term per line, optionally followed by a colon and the wrong forms it tends to come out as: `Kubernetes: cubernetes, kubernets`. */
export function parseVocabulary(text = ''): ParsedVocabulary {
  const parsed: ParsedVocabulary = { entries: [], tooLong: [], beyondLimit: 0 }
  const seen = new Set<string>()
  for (const [index, rawLine] of String(text).split('\n').entries()) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.length > MAX_VOCABULARY_LINE_CHARS) {
      parsed.tooLong.push(index + 1)
      continue
    }
    const entry = parseVocabularyLine(line)
    if (!entry.term || seen.has(termKey(entry.term))) continue
    seen.add(termKey(entry.term))
    if (parsed.entries.length < MAX_VOCABULARY_TERMS) parsed.entries.push(entry)
    else parsed.beyondLimit++
  }
  return parsed
}

export const cleanSummaryInstructions = (text = '') => String(text).replace(UNSAFE_IN_PROMPT, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_INSTRUCTIONS_CHARS)

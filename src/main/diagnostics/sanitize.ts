// Everything that reaches the log file or the diagnostics report goes through sanitizeLogText: a user sends that text to
// someone else, so it must never carry an API key, a token or an e-mail address, even when a service echoes one back.

export const REMOVED = '[removed]'
export const REMOVED_EMAIL = '[e-mail]'
export const REMOVED_REQUEST = '… (the request the service sent back was removed)'

/** A stack trace or a failed update check, with its request headers, fits. */
export const MAX_LINE_CHARS = 4000
/** A service's answer says what went wrong in its first sentences; the rest may echo the request, meeting text included. */
export const MAX_ERROR_CHARS = 600

export interface SanitizeOptions {
  maxChars?: number
  /** The user's home folder, which usually carries their name. */
  homeDir?: string
}

const SECRET_FIELD = 'x-goog-api-key|x-api-key|api[-_ ]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|client[-_]?secret|set-cookie|cookie'
const SECRET_URL_PARAMETER = 'key|code|token|state|code_verifier|signature|sig'
const KEY_PREFIX = 'sk-|pk-|rk-|gsk_|xai-|hf_|ghp_|gho_|ghs_|github_pat_|AIza|ya29\\.|1//|4/0|GOCSPX-'

const REDACTIONS: [pattern: RegExp, replacement: string][] = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REMOVED}@`],
  [/(authorization["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic|token)\s+)?[^\s"',;}]+/gi, `$1${REMOVED}`],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REMOVED}`],
  [new RegExp(`((?:${SECRET_FIELD})(?: provided)?["']?\\s*[:=]\\s*["']?)[^\\s"'&,;}]{8,}`, 'gi'), `$1${REMOVED}`],
  [/(password["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, `$1${REMOVED}`],
  [new RegExp(`([?&](?:${SECRET_URL_PARAMETER})=)[^\\s&#"']+`, 'gi'), `$1${REMOVED}`],
  [new RegExp(`(?<![A-Za-z0-9])(?:${KEY_PREFIX})[A-Za-z0-9._*/-]{12,}`, 'g'), REMOVED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REMOVED],
  // Keys of services this app has never heard of: a long unbroken run of letters and digits. Model names and file names
  // are broken by hyphens and dots long before 24 characters.
  [/(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{24,}(?![A-Za-z0-9])/g, REMOVED],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, REMOVED_EMAIL],
]

// A proxy or a local server may answer an error with the request it received, which carries the prompt and the meeting
// text. Nothing an error needs to say comes after that, so the text ends where the echo starts.
const REQUEST_ECHO = /["'](?:messages|contents?|input|prompt|system|parts|text)["']\s*:|\b(?:messages|prompt|input)\s*=\s*[[{'"]/i

function withoutRequestEcho(text: string) {
  const echo = text.search(REQUEST_ECHO)
  return echo < 0 ? text : `${text.slice(0, echo)}${REMOVED_REQUEST}`
}

function withoutHomeDir(text: string, homeDir: string | undefined) {
  if (!homeDir || homeDir.length < 2) return text
  return text.replaceAll(homeDir, '~')
}

function trimmed(text: string, maxChars: number) {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}… (+${text.length - maxChars} characters)`
}

// Trimming comes last, so a key cut in half never slips past the patterns.
export function sanitizeLogText(text: string, { maxChars = MAX_LINE_CHARS, homeDir }: SanitizeOptions = {}) {
  const redacted = REDACTIONS.reduce((current, [pattern, replacement]) => current.replace(pattern, replacement), withoutHomeDir(withoutRequestEcho(text), homeDir))
  return trimmed(redacted, maxChars)
}

const causeOf = (error: Error) => (error.cause instanceof Error ? ` (cause: ${error.cause.message})` : '')

// "fetch failed" says nothing by itself: the reason (no internet, name not found) is in the cause.
export const errorMessage = (error: unknown) => (error instanceof Error ? `${error.message}${causeOf(error)}` : String(error))

export const errorWithStack = (error: unknown) => (error instanceof Error && error.stack ? `${error.stack}${causeOf(error)}` : errorMessage(error))

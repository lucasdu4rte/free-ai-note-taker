// Pure code shared by the main process and the renderer, so it must not import Node or Electron modules.
import { getLocale, t } from './i18n.ts'
import { splitSpeaker } from './speakers.ts'
import type { Speaker, SpeakerNames } from './speakers.ts'
import type { DownloadProgress, Step, UpdateCheck } from './types.ts'

export const STEPS: Step[] = ['transcribe', 'clean', 'summarize']

/** A meeting's processing as the window follows it: `detail` while a step runs, `error` after it fails. */
export interface StepRun {
  step: Step
  detail?: string
  error?: string
}

export type StepState = 'pending' | 'running' | 'done' | 'error'

export type SummaryItem = { kind: 'task'; done: boolean; text: string } | { kind: 'bullet' | 'text'; text: string }

export interface SummarySection {
  heading: string
  items: (SummaryItem & { index: number })[]
}

export interface TranscriptLine {
  time: string
  text: string
  /** Only on a line that names who said it; `text` then comes without the name. */
  speaker?: Speaker
}

export interface ShortcutKey {
  code: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export interface GithubRelease {
  tag_name: string
  assets: { name: string; size: number }[]
}

// During a run the later steps will be redone, so their old files on disk do not count as done.
export function stepStates(done: Step[], run?: StepRun): StepState[] {
  const runIndex = run ? STEPS.indexOf(run.step) : -1
  return STEPS.map((step, i) => {
    if (run && i === runIndex) return run.error ? 'error' : 'running'
    if (run && !run.error) return i < runIndex ? 'done' : 'pending'
    return done.includes(step) ? 'done' : 'pending'
  })
}

// `inline` turns the text of each item into what the caller shows; by default the bold markers are dropped.
export function parseSummary(markdown = '', inline: (text: string) => string = plain) {
  const lines = markdown.split('\n')
  let title = ''
  const sections: SummarySection[] = []
  lines.forEach((line, index) => {
    if (!title && !sections.length && line.startsWith('# ')) {
      title = line.slice(2).trim()
      return
    }
    if (line.startsWith('## ')) {
      sections.push({ heading: line.slice(3).trim(), items: [] })
      return
    }
    if (!line.trim()) return
    if (!sections.length) sections.push({ heading: '', items: [] })
    sections.at(-1)!.items.push({ ...parseItem(line, inline), index })
  })
  return { title, sections }
}

function parseItem(line: string, inline: (text: string) => string): SummaryItem {
  const task = line.match(/^\s*[-*] \[([ xX])\] (.*)$/)
  if (task) return { kind: 'task', done: task[1] !== ' ', text: inline(task[2] ?? '') }
  const bullet = line.match(/^\s*(?:[-*]|\d+\.) (.*)$/)
  if (bullet) return { kind: 'bullet', text: inline(bullet[1] ?? '') }
  return { kind: 'text', text: inline(line.trim()) }
}

const plain = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1')

export function summaryPreview(markdown?: string) {
  const first = parseSummary(markdown).sections.flatMap((section) => section.items)[0]
  return first?.text ?? ''
}

export function toggleTask(markdown: string, index: number, done: boolean) {
  const lines = markdown.split('\n')
  lines[index] = (lines[index] ?? '').replace(/\[[ xX]\]/, done ? '[x]' : '[ ]')
  return lines.join('\n')
}

// `speakers` are the names saved with the meeting; without them every line is plain text, as in a meeting that has no speakers.
export function parseTranscript(text = '', speakers?: SpeakerNames): TranscriptLine[] {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const match = line.match(/^\[([\d:]+)\]\s*(.*)$/)
      return match ? { time: match[1] ?? '', ...splitSpeaker(match[2] ?? '', speakers) } : { time: '', text: line.trim() }
    })
}

/** A time of the recording as the transcript writes it: `mm:ss`, or `h:mm:ss` from the first hour on. */
export function formatTime(seconds: number) {
  const s = Math.floor(seconds)
  const hh = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
}

const TIME_MARK = /^(?:(\d+):)?(\d{1,3}):([0-5]\d)$/
const TIME_MARK_IN_TEXT = /\[((?:\d+:)?\d{1,3}:[0-5]\d)\]/g

/** How many seconds into the recording a mark like `12:34` or `1:02:05` is; undefined when the text is not a time. */
export function timeMarkSeconds(time: string) {
  const match = time.match(TIME_MARK)
  if (!match) return undefined
  const [hours = 0, minutes = 0, seconds = 0] = [match[1] ?? '0', match[2], match[3]].map(Number)
  return hours * 3600 + minutes * 60 + seconds
}

/** A sentence cut at its `[mm:ss]` marks: the parts with `seconds` are the marks, without the brackets. */
export interface TextPart {
  text: string
  seconds?: number
}

export function splitTimeMarks(text: string): TextPart[] {
  const parts: TextPart[] = []
  let rest = 0
  for (const mark of text.matchAll(TIME_MARK_IN_TEXT)) {
    if (mark.index > rest) parts.push({ text: text.slice(rest, mark.index) })
    parts.push({ text: mark[1] ?? '', seconds: timeMarkSeconds(mark[1] ?? '') })
    rest = mark.index + mark[0].length
  }
  if (rest < text.length) parts.push({ text: text.slice(rest) })
  return parts
}

/** The line being spoken at `seconds`: the last one that had started by then, or -1 before the first. A line without a time mark is never it. */
export function lineAtTime(starts: (number | undefined)[], seconds: number) {
  return starts.findLastIndex((start) => start !== undefined && start <= seconds)
}

// parseTranscript gives no row to a blank line, so a line number of the file is not the number of its row.
export const transcriptRowOfLine = (text: string, line: number) =>
  text
    .split('\n')
    .slice(0, line)
    .filter((each) => each.trim()).length

const MAC_SYMBOLS: Record<string, string> = { CommandOrControl: '⌘', Alt: '⌥', Shift: '⇧' }

export function shortcutLabel(accelerator: string, platform: string) {
  const parts = accelerator.split('+')
  if (platform === 'darwin') return parts.map((part) => MAC_SYMBOLS[part] ?? part).join('')
  return parts.map((part) => (part === 'CommandOrControl' ? 'Ctrl' : part)).join('+')
}

// A global shortcut needs Ctrl/⌘ or Alt, otherwise it would swallow that key in every other app.
export function acceleratorFromKey({ code, ctrlKey, metaKey, altKey, shiftKey }: ShortcutKey) {
  const key = code.match(/^(?:Key|Digit)(\w)$/)?.[1] ?? code.match(/^F\d{1,2}$/)?.[0]
  if (!key || !(ctrlKey || metaKey || altKey)) return null
  const modifiers = [ctrlKey || metaKey ? 'CommandOrControl' : '', altKey ? 'Alt' : '', shiftKey ? 'Shift' : '']
  return [...modifiers.filter(Boolean), key].join('+')
}

// A mic the system has switched off (a MacBook's built-in one with the lid closed) delivers exact zeros;
// even a quiet room with noise suppression stays above this.
const DIGITAL_SILENCE_LEVEL = 1e-6

export const isDigitalSilence = (samples: Float32Array) => samples.length > 0 && samples.every((sample) => Math.abs(sample) < DIGITAL_SILENCE_LEVEL)

export function isNewerVersion(candidate: string, current: string) {
  const parts = (version: string) => version.replace(/^v/, '').split('.').map(Number)
  const [a, b] = [parts(candidate), parts(current)]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}

// A release only counts as an update for this Mac when it has a .dmg built for its processor.
export function releaseUpdate(release: GithubRelease, currentVersion: string, arch: string): UpdateCheck {
  const latest = release.tag_name.replace(/^v/, '')
  const dmg = release.assets.find((asset) => asset.name.endsWith(`-${arch}.dmg`))
  return { latest, available: Boolean(dmg) && isNewerVersion(latest, currentVersion), bytes: dmg?.size ?? 0, manual: true }
}

const megabytes = (bytes: number) => `${(bytes / 1e6).toLocaleString(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`

export const downloadSize = megabytes

/** For an estimate, where more digits would promise more than is known. */
export function roughSize(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toLocaleString(getLocale(), { maximumFractionDigits: 1 })} GB`
  const step = bytes >= 100e6 ? 10 : 1
  return `${Math.max(1, Math.round(bytes / 1e6 / step) * step)} MB`
}

export function downloadProgressText({ transferred, total, bytesPerSecond }: DownloadProgress) {
  const left = Math.max(0, total - transferred)
  const parts = [t('progress.amount', { done: megabytes(transferred), total: megabytes(total) }), t('progress.left', { left: megabytes(left) })]
  if (bytesPerSecond > 0) parts.push(`${megabytes(bytesPerSecond)}/s`, `~${Math.ceil(left / bytesPerSecond)} s`)
  return parts.join(' · ')
}

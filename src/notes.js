// Pure code shared by the main process and the renderer, so it must not import Node or Electron modules.
import { getLocale, t } from './i18n.js'

export const STEPS = ['transcribe', 'clean', 'summarize']

// During a run the later steps will be redone, so their old files on disk do not count as done.
export function stepStates(done, run) {
  const runIndex = STEPS.indexOf(run?.step)
  return STEPS.map((step, i) => {
    if (i === runIndex) return run.error ? 'error' : 'running'
    if (run && !run.error) return i < runIndex ? 'done' : 'pending'
    return done.includes(step) ? 'done' : 'pending'
  })
}

export function parseSummary(markdown = '') {
  const lines = markdown.split('\n')
  let title = ''
  const sections = []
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
    sections.at(-1).items.push({ ...parseItem(line), index })
  })
  return { title, sections }
}

function parseItem(line) {
  const task = line.match(/^\s*[-*] \[([ xX])\] (.*)$/)
  if (task) return { kind: 'task', done: task[1] !== ' ', text: plain(task[2]) }
  const bullet = line.match(/^\s*(?:[-*]|\d+\.) (.*)$/)
  if (bullet) return { kind: 'bullet', text: plain(bullet[1]) }
  return { kind: 'text', text: plain(line.trim()) }
}

const plain = (text) => text.replace(/\*\*(.+?)\*\*/g, '$1')

export function summaryPreview(markdown) {
  const first = parseSummary(markdown).sections.flatMap((section) => section.items)[0]
  return first?.text ?? ''
}

export function toggleTask(markdown, index, done) {
  const lines = markdown.split('\n')
  lines[index] = lines[index].replace(/\[[ xX]\]/, done ? '[x]' : '[ ]')
  return lines.join('\n')
}

export function parseTranscript(text = '') {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const match = line.match(/^\[([\d:]+)\]\s*(.*)$/)
      return match ? { time: match[1], text: match[2] } : { time: '', text: line.trim() }
    })
}

const MAC_SYMBOLS = { CommandOrControl: '⌘', Alt: '⌥', Shift: '⇧' }

export function shortcutLabel(accelerator, platform) {
  const parts = accelerator.split('+')
  if (platform === 'darwin') return parts.map((part) => MAC_SYMBOLS[part] ?? part).join('')
  return parts.map((part) => (part === 'CommandOrControl' ? 'Ctrl' : part)).join('+')
}

// A global shortcut needs Ctrl/⌘ or Alt, otherwise it would swallow that key in every other app.
export function acceleratorFromKey({ code, ctrlKey, metaKey, altKey, shiftKey }) {
  const key = code.match(/^(?:Key|Digit)(\w)$/)?.[1] ?? code.match(/^F\d{1,2}$/)?.[0]
  if (!key || !(ctrlKey || metaKey || altKey)) return null
  const modifiers = [ctrlKey || metaKey ? 'CommandOrControl' : '', altKey ? 'Alt' : '', shiftKey ? 'Shift' : '']
  return [...modifiers.filter(Boolean), key].join('+')
}

// A mic the system has switched off (a MacBook's built-in one with the lid closed) delivers exact zeros;
// even a quiet room with noise suppression stays above this.
const DIGITAL_SILENCE_LEVEL = 1e-6

export const isDigitalSilence = (samples) => samples.length > 0 && samples.every((sample) => Math.abs(sample) < DIGITAL_SILENCE_LEVEL)

export function isNewerVersion(candidate, current) {
  const parts = (version) => version.replace(/^v/, '').split('.').map(Number)
  const [a, b] = [parts(candidate), parts(current)]
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}

// A release only counts as an update for this Mac when it has a .dmg built for its processor.
export function releaseUpdate(release, currentVersion, arch) {
  const latest = release.tag_name.replace(/^v/, '')
  const dmg = release.assets.find((asset) => asset.name.endsWith(`-${arch}.dmg`))
  return { latest, available: Boolean(dmg) && isNewerVersion(latest, currentVersion), bytes: dmg?.size ?? 0, manual: true }
}

const megabytes = (bytes) => `${(bytes / 1e6).toLocaleString(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`

export const downloadSize = megabytes

export function downloadProgressText({ transferred, total, bytesPerSecond }) {
  const left = Math.max(0, total - transferred)
  const parts = [t('progress.amount', { done: megabytes(transferred), total: megabytes(total) }), t('progress.left', { left: megabytes(left) })]
  if (bytesPerSecond > 0) parts.push(`${megabytes(bytesPerSecond)}/s`, `~${Math.ceil(left / bytesPerSecond)} s`)
  return parts.join(' · ')
}

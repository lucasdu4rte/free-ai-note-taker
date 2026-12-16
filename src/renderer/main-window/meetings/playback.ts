import { t } from '../../../shared/i18n.ts'
import { lineAtTime } from '../../../shared/notes.ts'
import { $, el } from '../dom.ts'
import { flashMeetingStatus } from './status.ts'

const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']

// The page only goes after the audio from a click on a time mark until the reader pauses or scrolls on their own.
let following = false
let playingLine: HTMLElement | undefined

const player = () => $<HTMLAudioElement>('#player')
const transcriptPanel = () => $('#panel-transcript')
const startOf = (line: HTMLElement) => (line.dataset.seconds === undefined ? undefined : Number(line.dataset.seconds))

export function bringIntoView(line: HTMLElement) {
  const panel = transcriptPanel().getBoundingClientRect()
  const { top, bottom } = line.getBoundingClientRect()
  if (top >= panel.top && bottom <= panel.bottom) return
  line.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}

function showPlayingLine(line: HTMLElement | undefined) {
  if (line === playingLine) return
  playingLine?.classList.remove('playing')
  playingLine?.removeAttribute('aria-current')
  playingLine = line
  if (!line) return
  line.classList.add('playing')
  line.setAttribute('aria-current', 'time')
  if (following) bringIntoView(line)
}

export function markPlayingLine() {
  const audio = player()
  const lines = [...transcriptPanel().querySelectorAll<HTMLElement>('.line')]
  const untouched = audio.ended || (audio.paused && audio.currentTime === 0)
  showPlayingLine(untouched ? undefined : lines[lineAtTime(lines.map(startOf), audio.currentTime)])
}

function playbackFailed(error: unknown) {
  following = false
  // Opening another meeting while this one was about to play is not a failure worth telling.
  if (error instanceof DOMException && error.name === 'AbortError') return
  flashMeetingStatus(t('audio.cannotPlay'), 5000)
}

export const keepPlaying = () => player().play().catch(playbackFailed)

export function playFrom(seconds: number) {
  following = true
  player().currentTime = seconds
  keepPlaying()
}

export function timeMark(time: string, seconds: number) {
  const label = t('transcript.playFrom', { time })
  return el('button', { type: 'button', className: 'time-mark', ariaLabel: label, title: label, onclick: () => playFrom(seconds) }, el('time', { textContent: time }))
}

const stopFollowing = () => (following = false)

export function initPlayback() {
  for (const moved of ['timeupdate', 'seeked', 'play', 'ended', 'emptied']) player().addEventListener(moved, markPlayingLine)
  player().addEventListener('pause', stopFollowing)
  transcriptPanel().addEventListener('wheel', stopFollowing, { passive: true })
  transcriptPanel().addEventListener('touchmove', stopFollowing, { passive: true })
  transcriptPanel().addEventListener('keydown', (event) => SCROLL_KEYS.includes(event.key) && stopFollowing())
  // A press on the panel itself, not on a line, is a press on its scrollbar.
  transcriptPanel().addEventListener('pointerdown', (event) => event.target === transcriptPanel() && stopFollowing())
}

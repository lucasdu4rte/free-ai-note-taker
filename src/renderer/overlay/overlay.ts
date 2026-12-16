import { setLocale, t } from '../../shared/i18n.ts'
import { MAX_MOMENT_NOTE_LENGTH } from '../../shared/moments.ts'
import { formatTime } from '../../shared/notes.ts'
import { reportUncaughtErrors } from '../error-reports.ts'
import { translateStatic } from '../i18n-dom.ts'
import type { MarkedMoment, OverlayState } from '../../shared/types.ts'

type RecordingState = Extract<OverlayState, { phase: 'recording' }>

reportUncaughtErrors()

const { overlay } = window.api
const $ = (id: string) => document.getElementById(id)!
const BARS = 20
const BALL_BARS = 4
const bars = Array.from({ length: BARS }, () => document.createElement('span'))
const ballBars = Array.from({ length: BALL_BARS }, () => document.createElement('span'))
const PARTS = ['chips', 'badge', 'wave', 'sources', 'timer', 'stop']
let smoothedLevel = 0
let state: OverlayState = { phase: 'hidden' }
let clock: number | undefined

$('wave').append(...bars)
$('eq').append(...ballBars)

const VIEWS = {
  recording(current: RecordingState) {
    const collapsed = Boolean(current.collapsed)
    $('bar').classList.remove('leaving')
    $('ball').classList.remove('leaving')
    $('bar').hidden = collapsed
    $('ball-wrap').hidden = !collapsed
    if (collapsed) return show()
    show('chips', 'badge', 'wave', 'sources', 'timer', 'stop')
    $('chip-llm').textContent = t('overlay.summaryBy', { llm: current.llm })
    const label = t(current.micMuted ? 'overlay.unmute' : 'overlay.mute')
    $('mic').setAttribute('aria-pressed', String(current.micMuted))
    $('mic').setAttribute('aria-label', label)
    $('mic').title = label
    // SVG elements have no `hidden` property, only the attribute.
    $('mic-on').toggleAttribute('hidden', current.micMuted)
    $('mic-off').toggleAttribute('hidden', !current.micMuted)
    $('speaker').toggleAttribute('hidden', !current.systemAudio)
    const tick = () => ($('timer').textContent = new Date(Date.now() - current.startedAt).toISOString().slice(11, 19))
    tick()
    clock = setInterval(tick, 1000)
  },
  hidden() {
    $('bar').hidden = false
    $('ball-wrap').hidden = true
    closeNote()
  },
}

const MARKED_FLASH_MS = 1200
// Most moments get no note: the field leaves by itself instead of waiting over the meeting for an Esc.
const UNTOUCHED_NOTE_MS = 8000
const noteField = () => $('moment-note') as HTMLInputElement
let noted: MarkedMoment | undefined
let untouchedNote: number | undefined

function closeNote() {
  clearTimeout(untouchedNote)
  noted = undefined
  $('moment-form').hidden = true
  $('chip-llm').hidden = false
}

async function saveNote() {
  const moment = noted
  const note = noteField().value
  closeNote()
  if (moment && note.trim()) await overlay.noteMoment(moment.index, note)
}

function askNote(moment: MarkedMoment) {
  const time = formatTime(moment.seconds)
  noted = moment
  $('moment-status').textContent = t('moment.marked', { time })
  $('chip-llm').hidden = true
  $('moment-form').hidden = false
  noteField().value = ''
  noteField().placeholder = t('moment.notePlaceholder', { time })
  noteField().focus()
  clearTimeout(untouchedNote)
  untouchedNote = setTimeout(() => noteField().value || closeNote(), UNTOUCHED_NOTE_MS)
}

// The moment is saved by the click; the note that may follow is an extra to it.
async function markMoment() {
  await saveNote()
  const moment = await overlay.markMoment().catch(() => null)
  if (!moment) {
    $('moment-status').textContent = t('moment.notMarked')
    return
  }
  $('moment').classList.add('marked')
  setTimeout(() => $('moment').classList.remove('marked'), MARKED_FLASH_MS)
  askNote(moment)
}

function show(...parts: string[]) {
  for (const part of PARTS) $(part).hidden = !parts.includes(part)
}

function render(next: OverlayState) {
  state = next
  clearInterval(clock)
  VIEWS[state.phase](state as RecordingState)
}

overlay.onState(render)

function applyLanguage(locale: string) {
  setLocale(locale)
  document.documentElement.lang = locale
  translateStatic(document)
  render(state)
}

overlay.onLanguage(applyLanguage)
const applyOpacity = (percent: number) => document.documentElement.style.setProperty('--opacity', String(percent / 100))
overlay.onOpacity(applyOpacity)
// Mirrored equalizer: bars rise from the center, with a little jitter so steady speech still looks alive.
const jitter = () => 0.7 + 0.3 * Math.random()
const centerWeight = (index: number) => 1 - Math.abs(index - (BARS - 1) / 2) / (BARS / 2)
overlay.onLevel((level) => {
  smoothedLevel += (level - smoothedLevel) * 0.5
  bars.forEach((bar, i) => (bar.style.height = `${3 + Math.round(smoothedLevel * 21 * (0.35 + 0.65 * centerWeight(i)) * jitter())}px`))
  ballBars.forEach((bar, i) => (bar.style.height = `${4 + Math.round(smoothedLevel * 18 * (i % 3 ? 1 : 0.7) * jitter())}px`))
})

$('stop').onclick = () => overlay.stop()
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

function leaveThen(element: HTMLElement, done: () => void) {
  if (reducedMotion.matches) return done()
  element.classList.add('leaving')
  // The class stays until the next render swaps the views, so the faded-out element never flashes back.
  element.addEventListener('animationend', done, { once: true })
}

$('minimize').onclick = () => leaveThen($('bar'), () => overlay.setCollapsed(true))

// The ball is both a button and a handle. The main process moves the window from the real cursor position:
// moving it from this page's pointer events fed back on itself, since every move shifted the pointer under the page.
$('ball').onpointerdown = (event) => {
  $('ball').setPointerCapture(event.pointerId)
  overlay.startDrag()
}
const endDrag = async () => {
  const { moved } = await overlay.endDrag()
  if (!moved) leaveThen($('ball'), () => overlay.setCollapsed(false))
}
$('ball').onpointerup = endDrag
$('ball').onpointercancel = () => overlay.endDrag()
$('ball').onlostpointercapture = () => overlay.endDrag()
// Mouse clicks are handled on pointerup; this covers Enter and Space, which click without a pointer (detail 0).
$('ball').onclick = (event) => {
  if (event.detail === 0) leaveThen($('ball'), () => overlay.setCollapsed(false))
}
$('mic').onclick = () => overlay.toggleMic()
$('moment').onclick = markMoment
noteField().maxLength = MAX_MOMENT_NOTE_LENGTH
noteField().oninput = () => clearTimeout(untouchedNote)
// addEventListener, because a handler set as a property cancels the key when it returns false, and nothing could be typed.
noteField().addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeNote()
})
// Clicking back on the meeting must not lose what was typed.
noteField().onblur = saveNote
$('moment-form').onsubmit = (event) => {
  event.preventDefault()
  saveNote()
}
$('chip-llm').onclick = () => overlay.openSettings()

applyOpacity(await overlay.getOpacity())
state = await overlay.getState()
applyLanguage((await overlay.uiLanguage()).locale)

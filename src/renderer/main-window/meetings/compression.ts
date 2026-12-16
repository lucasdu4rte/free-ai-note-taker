// Asks once, beside the list, whether to compress the meetings from before the app did it by itself, and shows how that goes.
import { t } from '../../../shared/i18n.ts'
import { roughSize } from '../../../shared/notes.ts'
import type { CompressionStatus } from '../../../shared/types.ts'
import { $, api } from '../dom.ts'
import type { Line } from '../dom.ts'
import { countText } from '../format.ts'
import { showView } from '../navigation.ts'
import { confirmSaved } from '../save-state.ts'
import { isProcessing, runs, state } from '../state.ts'
import { compressMeetings } from './audio-conversion.ts'

const DONE_SHOWN_MS = 8000

type Outcome = { kind: 'done'; meetings: number; bytes: number } | { kind: 'failed'; meetings: number }

let status: CompressionStatus | undefined
// What the user asked to compress, from the click until all of it is compressed or stopped.
let asked: { meetings: number; bytes: number } | undefined
let outcome: Outcome | undefined

const isComputerBusy = () => Boolean(state.recording) || [...runs.keys()].some(isProcessing)
const progressText = (left: number) => countText(isComputerBusy() ? 'compression.paused' : 'compression.running', left)

function outcomeLine(ended: Outcome): Line {
  if (ended.kind === 'failed') return [countText('compression.failed', ended.meetings), 'error']
  return [countText('compression.done', ended.meetings, { size: roughSize(ended.bytes) }), 'ok']
}

function cardText({ inLine, waiting }: CompressionStatus) {
  if (asked) return progressText(inLine)
  if (outcome) return outcomeLine(outcome)[0]
  return countText('compression.offer', waiting.meetings)
}

function renderCard(current: CompressionStatus) {
  const isOffer = current.offer && !asked && !outcome
  $('#compression-card').hidden = !isOffer && !asked && !outcome
  $('#compression-title').hidden = !isOffer
  $('#compression-title').textContent = t('compression.offerTitle', { size: roughSize(current.waiting.freeable) })
  $('#compression-text').textContent = cardText(current)
  $('#compression-next').hidden = !isOffer
  $('#compression-start').hidden = !isOffer
  $('#compression-keep').hidden = !isOffer
  $('#compression-stop').hidden = !asked
  $('#compression-close').hidden = Boolean(asked) || !outcome
}

function rowLine({ inLine, waiting, failed }: CompressionStatus): Line {
  if (inLine) return [progressText(inLine), 'busy']
  if (failed) return outcomeLine({ kind: 'failed', meetings: failed })
  if (outcome) return outcomeLine(outcome)
  return [countText('compression.waiting', waiting.meetings, { size: roughSize(waiting.freeable) }), '']
}

function renderSettings(current: CompressionStatus) {
  const { enabled, inLine, waiting, failed } = current
  const [text, tone] = rowLine(current)
  $<HTMLInputElement>('#compress-audio').checked = enabled
  $('#compression-row').hidden = !inLine && !waiting.meetings && !outcome
  $('#compression-hint').textContent = text
  $('#compression-hint').className = tone
  $('#compression-row-start').hidden = Boolean(inLine) || !waiting.meetings
  $('#compression-row-start').textContent = t(failed ? 'step.retry' : 'compression.start')
  $('#compression-row-stop').hidden = !inLine
}

export function redrawCompression() {
  if (!status) return
  renderCard(status)
  renderSettings(status)
}

// The count goes down every few seconds, so screen readers only hear it start and how it ended.
const announce = (text: string | null) => ($('#compression-announcer').textContent = text)

function showOutcome(ended: Outcome) {
  outcome = ended
  announce(outcomeLine(ended)[0])
  if (ended.kind === 'failed') return
  setTimeout(() => {
    if (outcome === ended) closeOutcome()
  }, DONE_SHOWN_MS)
}

function closeOutcome() {
  outcome = undefined
  redrawCompression()
}

function endIfAllCompressed({ inLine, failed }: CompressionStatus) {
  if (!asked || inLine) return
  const { meetings, bytes } = asked
  asked = undefined
  showOutcome(failed ? { kind: 'failed', meetings: failed } : { kind: 'done', meetings, bytes })
}

export async function refreshCompression() {
  status = await api.audioConversion.status()
  endIfAllCompressed(status)
  redrawCompression()
}

// The button that was pressed goes away, and the keyboard would be left nowhere.
function moveFocus(from: HTMLElement, to: HTMLElement | null) {
  if (document.activeElement === from || document.activeElement === document.body) to?.focus()
}

async function start(button: HTMLElement, stopButton: HTMLElement) {
  if (asked || !status) return
  const { meetings, freeable } = status.waiting
  status = await api.audioConversion.compressWaiting()
  asked = { meetings, bytes: freeable }
  outcome = undefined
  redrawCompression()
  announce(progressText(status.inLine))
  moveFocus(button, stopButton)
  compressMeetings()
}

async function stop(button: HTMLElement, startButton: HTMLElement | null) {
  asked = undefined
  await api.audioConversion.stop()
  await refreshCompression()
  announce(t('compression.stopped'))
  moveFocus(button, startButton)
}

async function keepAsWav() {
  await api.audioConversion.keepWaiting()
  await refreshCompression()
  moveFocus($('#compression-keep'), selectedRow())
}

const selectedRow = () => document.querySelector<HTMLElement>('#meetings .row.on')

export function initCompression() {
  $('#compression-start').onclick = () => start($('#compression-start'), $('#compression-stop'))
  $('#compression-row-start').onclick = () => start($('#compression-row-start'), $('#compression-row-stop'))
  $('#compression-stop').onclick = () => stop($('#compression-stop'), selectedRow())
  $('#compression-row-stop').onclick = () => stop($('#compression-row-stop'), $('#compression-row-start'))
  $('#compression-keep').onclick = keepAsWav
  $('#compression-close').onclick = closeOutcome
  $('#compression-settings').onclick = () => {
    showView('settings')
    $('.subnav-item[data-page=recording]').click()
  }
  $('#compress-audio').onchange = async () => {
    const enabled = $<HTMLInputElement>('#compress-audio').checked
    if (!enabled) asked = undefined
    await confirmSaved(api.audioConversion.setEnabled(enabled))
    await refreshCompression()
  }
}

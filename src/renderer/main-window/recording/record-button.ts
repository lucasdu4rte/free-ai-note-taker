import { t } from '../../../shared/i18n.ts'
import type { RecordingStopReason } from '../../../shared/types.ts'
import { showAppNotice } from '../app-notices.ts'
import { $, api } from '../dom.ts'
import { errorText } from '../format.ts'
import { isProcessing, runs, state } from '../state.ts'
import type { Recording } from '../state.ts'
import { StartCancelled, applyMicMute, followDefaultAudioDevices, releaseAudio, startRecording } from './capture.ts'
import type { StartAttempt } from './capture.ts'
import { refreshAudioDevices } from './devices.ts'

interface RecordingHooks {
  onRecorded: (id: string) => Promise<void>
}

const SHORT_RECORDING_NOTICE_MS = 4000
const DEVICE_SETTLE_MS = 800
const STOP_REASON_NOTICES: Record<RecordingStopReason, string> = { 'disk-full': 'recording.stoppedDiskFull', 'write-failed': 'recording.stoppedWriteFailed' }

let starting: StartAttempt | undefined
let pendingStart: Promise<Recording> | undefined
let toggling = false
let notice: string | undefined
let deviceChangeTimer: number | undefined
let onRecorded: RecordingHooks['onRecorded'] = async () => {}

async function toggleRecording() {
  if (starting) return cancelStarting()
  if (toggling) return
  if (!state.recording) return startWithFeedback()
  toggling = true
  $('#record').classList.add('loading')
  $<HTMLButtonElement>('#record').disabled = true
  $('#record-label').textContent = t('record.saving')
  try {
    await stopRecording()
  } catch (error) {
    alert(t('alert.saveRecording', { error: errorText(error) }))
  } finally {
    toggling = false
    $('#record').classList.remove('loading')
    $<HTMLButtonElement>('#record').disabled = false
    renderRecordState()
  }
}

async function startWithFeedback() {
  const attempt = { cancelled: false }
  starting = attempt
  renderRecordState()
  try {
    // A cancelled start may still be talking to the main process; a new one must not overlap it.
    await pendingStart?.catch(() => {})
    if (attempt.cancelled) return
    pendingStart = startRecording(attempt)
    state.recording = await pendingStart
  } catch (error) {
    if (!(error instanceof StartCancelled)) alert(t('alert.record', { error: errorText(error) }))
  } finally {
    if (starting === attempt) starting = undefined
    renderRecordState()
  }
}

// The main process asks for the stop when it cannot keep writing the audio. A plain toggle would start a recording if none were running.
async function stopOnRequest(reason: RecordingStopReason) {
  if (!state.recording || starting || toggling) return
  showAppNotice(t(STOP_REASON_NOTICES[reason]))
  await toggleRecording()
}

function cancelStarting() {
  starting!.cancelled = true
  starting = undefined
  renderRecordState()
}

async function stopRecording() {
  const { context, streams } = state.recording!
  state.recording = undefined
  await releaseAudio(context, streams)
  const id = await api.stopRecording()
  if (!id) return showNotice('notice.tooShort')
  await onRecorded(id)
}

export function showNotice(key: string) {
  notice = key
  setTimeout(() => {
    notice = undefined
    renderRecordState()
  }, SHORT_RECORDING_NOTICE_MS)
}

function appState() {
  if (starting) return { label: t('state.starting'), dot: 'busy' }
  if (state.recording) return { label: t('state.recording'), dot: 'rec' }
  if ([...runs.keys()].some(isProcessing)) return { label: t('state.processing'), dot: 'busy' }
  if (notice) return { label: t(notice), dot: 'warn' }
  return { label: t('state.ready'), dot: 'ok' }
}

export function renderRecordState() {
  const current = appState()
  $('#record').classList.toggle('on', Boolean(state.recording))
  $('#record').classList.toggle('loading', Boolean(starting) || toggling)
  $('#record').title = starting ? t('record.clickToCancel') : ''
  $('#record-label').textContent = recordLabel()
  $('#state').textContent = current.label
  $('#state-dot').className = `dot ${current.dot}`
  $<HTMLButtonElement>('#update-install').disabled = current.dot !== 'ok'
  $('#update-install').title = current.dot === 'ok' ? '' : t('update.waitIdle')
}

function recordLabel() {
  if (starting) return t('record.cancel')
  if (state.recording) return t('record.stop')
  return t('record.start')
}

export function initRecording(hooks: RecordingHooks) {
  onRecorded = hooks.onRecorded
  $('#record').onclick = toggleRecording
  api.onToggleRecording(toggleRecording)
  api.onStopRecording(stopOnRequest)
  // Only the mic track is disabled, so the PC audio keeps being recorded while the mic is muted.
  api.onMicMuted((muted) => {
    if (!state.recording) return
    state.recording.micMuted = muted
    applyMicMute(state.recording)
  })
  // Plugging a headset fires several devicechange events in a row; react once they settle.
  navigator.mediaDevices.ondevicechange = () => {
    clearTimeout(deviceChangeTimer)
    deviceChangeTimer = setTimeout(() => {
      refreshAudioDevices()
      followDefaultAudioDevices()
    }, DEVICE_SETTLE_MS)
  }
  renderRecordState()
}

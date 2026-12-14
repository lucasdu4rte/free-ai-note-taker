import { t } from '../../../shared/i18n.ts'
import { isDigitalSilence } from '../../../shared/notes.ts'
import { api } from '../dom.ts'
import { state } from '../state.ts'
import type { Recording } from '../state.ts'
import { captureSystemAudio, chosenMic, deviceName } from './devices.ts'

export interface StartAttempt {
  cancelled: boolean
}

const MIC_TEST_SECONDS = 5
const SOURCE_INPUTS = 2
const MIC_SILENCE_CHECK_MS = 4000
const MIC_SILENCE_POLL_MS = 200

export class StartCancelled extends Error {}

export async function startRecording(attempt: StartAttempt) {
  // Opening the audio device blocks this thread, so let the "Iniciando" state paint first.
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
  const throwIfCancelled = () => {
    if (attempt.cancelled) throw new StartCancelled()
  }
  const context = new AudioContext({ sampleRate: 16000 })
  const streams: MediaStream[] = []
  try {
    await context.audioWorklet.addModule('recorder-worklet.js')
    throwIfCancelled()
    streams.push(...(await captureAudio()))
    throwIfCancelled()
  } catch (error) {
    releaseAudio(context, streams)
    throw error
  }
  // channelCount 1 makes Web Audio mix each source down to mono; the recorder adds the two into one track and, having
  // them on separate inputs, also measures each one for the file that later tells who was speaking.
  const recorder = new AudioWorkletNode(context, 'recorder', { numberOfInputs: SOURCE_INPUTS, channelCount: 1, channelCountMode: 'explicit' })
  const sources = connectSources(context, streams, recorder)
  recorder.connect(context.destination)
  const id = await startInMainProcess(context, streams)
  if (attempt.cancelled) {
    await releaseAudio(context, streams)
    // No audio reached the file yet, so the main process discards this meeting as too short.
    await api.stopRecording()
    throw new StartCancelled()
  }
  recorder.port.onmessage = ({ data }: MessageEvent<number | Float32Array | Uint8Array>) => sendToMainProcess(data)
  const started: Recording = { id, context, streams, sources, recorder, micMuted: false }
  warnIfMicIsSilent(started)
  warnIfSystemAudioIsBlocked(streams)
  return started
}

// The worklet sends audio chunks every 250 ms, each followed by how loud the mic and the system audio were during it,
// and in between a level number every 50 ms for the overlay.
function sendToMainProcess(data: number | Float32Array | Uint8Array) {
  if (typeof data === 'number') return api.sendLevel(data)
  if (data instanceof Uint8Array) return api.sendActivity(data)
  api.sendAudio(data)
}

// The main process can refuse (a disk too full to record), and the devices opened for the recording must not stay in use.
async function startInMainProcess(context: AudioContext, streams: MediaStream[]) {
  try {
    return await api.startRecording()
  } catch (error) {
    await releaseAudio(context, streams)
    throw error
  }
}

// Without the System Audio Recording permission macOS still hands out a track, but an ended one that never plays.
function warnIfSystemAudioIsBlocked(streams: MediaStream[]) {
  if (api.platform !== 'darwin') return
  if (streams[1]?.getAudioTracks()[0]?.readyState === 'live') return
  const notification = new Notification(t('systemAudio.blockedTitle'), { body: t('systemAudio.blocked') })
  notification.onclick = () => api.openSoundSettings()
}

const micTrack = (streams: MediaStream[]) => streams[0].getAudioTracks()[0]

export function silentMicMessage(label: string) {
  const message = t('mic.silent', { device: deviceName({ label }) })
  if (api.platform !== 'darwin' || !/MacBook/i.test(label)) return message
  return `${message} ${t('mic.silentLid')}`
}

// Listens to the mic alone for the first seconds: the recording mixes in the PC audio, which would hide a dead mic.
async function warnIfMicIsSilent(current: Recording) {
  const { context, streams } = current
  const analyser = context.createAnalyser()
  const source = context.createMediaStreamSource(new MediaStream([micTrack(streams)]))
  source.connect(analyser)
  const buffer = new Float32Array(analyser.fftSize)
  let heardSomething = false
  for (let waited = 0; waited < MIC_SILENCE_CHECK_MS; waited += MIC_SILENCE_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, MIC_SILENCE_POLL_MS))
    if (state.recording !== current || current.streams !== streams || current.micMuted) return source.disconnect()
    analyser.getFloatTimeDomainData(buffer)
    heardSomething ||= !isDigitalSilence(buffer)
  }
  source.disconnect()
  if (heardSomething) return
  const notification = new Notification(t('mic.silentTitle'), { body: silentMicMessage(micTrack(streams).label) })
  notification.onclick = () => api.overlay.openSettings()
}

const MIC_PROCESSING = { echoCancellation: true, noiseSuppression: true }

// Chromium on macOS ignores a deviceId that is only `ideal` and opens the system default, so the chosen mic is asked
// for as `exact`. When it is unplugged, the system default keeps the recording going instead of failing it.
async function openMic() {
  if (!(await api.askMicrophoneAccess())) {
    api.openMicrophoneSettings()
    throw new Error(t('mic.denied'))
  }
  const micId = chosenMic()
  if (!micId) return navigator.mediaDevices.getUserMedia({ audio: MIC_PROCESSING })
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_PROCESSING, deviceId: { exact: micId } } })
  } catch (error) {
    if ((error as Error).name !== 'OverconstrainedError' && (error as Error).name !== 'NotFoundError') throw error
    return navigator.mediaDevices.getUserMedia({ audio: MIC_PROCESSING })
  }
}

// The mic comes first: muting disables streams[0], and the recorder takes its first input for the mic.
async function captureAudio() {
  const streams = [await openMic()]
  if (!captureSystemAudio) return streams
  try {
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
    screen.getVideoTracks().forEach((track) => track.stop())
    streams.push(screen)
    return streams
  } catch (error) {
    streams[0].getTracks().forEach((track) => track.stop())
    throw error
  }
}

function connectSources(context: AudioContext, streams: MediaStream[], recorder: AudioWorkletNode) {
  return streams.map((stream, input) => {
    const source = context.createMediaStreamSource(stream)
    source.connect(recorder, 0, input)
    return source
  })
}

export const applyMicMute = ({ streams, micMuted }: Recording) => streams[0].getAudioTracks().forEach((track) => (track.enabled = !micMuted))

// A capture stays tied to the devices that were default when it opened, so plugging or unplugging a headset
// left the recording silent. Reopening on the new defaults keeps the same file and recorder going.
export async function followDefaultAudioDevices() {
  const current = state.recording
  if (!current) return
  let streams: MediaStream[]
  try {
    streams = await captureAudio()
  } catch (error) {
    console.error('Could not switch the audio devices:', error)
    return
  }
  if (state.recording !== current) {
    streams.flatMap((stream) => stream.getTracks()).forEach((track) => track.stop())
    return
  }
  current.sources.forEach((source) => source.disconnect())
  current.streams.flatMap((stream) => stream.getTracks()).forEach((track) => track.stop())
  current.streams = streams
  current.sources = connectSources(current.context, streams, current.recorder)
  applyMicMute(current)
  warnIfMicIsSilent(current)
}

export async function recordMicSample(onSecondsLeft: (left: number) => void, isCancelled: () => boolean) {
  const context = new AudioContext({ sampleRate: 16000 })
  const streams: MediaStream[] = []
  try {
    await context.audioWorklet.addModule('recorder-worklet.js')
    streams.push(await openMic())
    const recorder = new AudioWorkletNode(context, 'recorder', { channelCount: 1, channelCountMode: 'explicit' })
    connectSources(context, streams, recorder)
    recorder.connect(context.destination)
    const chunks: Float32Array[] = []
    recorder.port.onmessage = ({ data }: MessageEvent<number | Float32Array>) => typeof data !== 'number' && chunks.push(data)
    for (let left = MIC_TEST_SECONDS; left > 0 && !isCancelled(); left--) {
      onSecondsLeft(left)
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    const samples = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
    let offset = 0
    for (const chunk of chunks) {
      samples.set(chunk, offset)
      offset += chunk.length
    }
    return { samples, micLabel: micTrack(streams).label }
  } finally {
    await releaseAudio(context, streams)
  }
}

export function releaseAudio(context: AudioContext, streams: MediaStream[]) {
  streams.flatMap((stream) => stream.getTracks()).forEach((track) => track.stop())
  return context.close()
}

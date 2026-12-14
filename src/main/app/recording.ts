import { desktopCapturer, ipcMain, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { activityHeader, isActivityChunk } from '../../shared/activity-track.ts'
import { LLM_PRESETS, providerLabel } from '../../shared/presets.ts'
import { freeMeetingId } from '../import/import-naming.ts'
import { FILES } from '../meetings/meeting-files.ts'
import { audioSeconds } from '../meetings/meeting-library.ts'
import { addMoment, noteMoment } from '../meetings/meeting-moments.ts'
import { clearProcessingMark, markProcessing } from '../meetings/processing-mark.ts'
import { SAMPLE_RATE, floatToInt16, repairWavHeader, wavHeader } from '../processing/wav.ts'
import { log } from './log.ts'
import { hideOverlay, isOverlayCollapsed, overlayWindow, showOverlay } from './overlay.ts'
import { meetingDir } from './paths.ts'
import { assertRoomToRecord, protectRecording } from './recording-protection.ts'
import { sendToMainWindow } from './windows.ts'
import type { MarkedMoment, RecordingStopReason, Settings } from '../../shared/types.ts'
import type { RecordingProtection } from './recording-protection.ts'

const MIN_RECORDING_SECONDS = 3

interface ActiveRecording {
  id: string
  fd: number
  /** The file with who was making sound when. Undefined once it could not be written, which never stops the recording. */
  activityFd: number | undefined
  protection: RecordingProtection
  writeFailed: boolean
  /** How much audio is in the file, which is where in the recording "now" is. */
  samplesWritten: number
}

let recording: ActiveRecording | null = null

// The window owns the audio capture, so it is the one that stops: it releases the devices and then calls recording:stop.
const askWindowToStop = (reason: RecordingStopReason) => sendToMainWindow('recording:stop-requested', reason)

export const isRecording = () => Boolean(recording)
export const recordingId = () => recording?.id

// Teams/Meet/Zoom audio comes out of the speakers: Windows records it as a WASAPI loopback and macOS 14.2+ through a
// CoreAudio tap, no driver needed. The video is thrown away, so on macOS it is the app's own window: any screen
// would need the Screen Recording permission on top of System Audio Recording.
export function allowSystemAudioCapture() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (process.platform === 'darwin') return callback({ video: request.frame!, audio: 'loopback' })
    // A zero thumbnail skips grabbing a full-screen image, which stalled the app on Windows when Gravar was clicked.
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    callback({ video: source, audio: 'loopback' })
  })
}

interface RecordingDependencies {
  loadSettings: () => Promise<Settings>
  onRecordingChanged: () => void
}

export function registerRecordingIpc({ loadSettings, onRecordingChanged }: RecordingDependencies) {
  // Nothing of a start that failed may stay behind: not the open file, not the recording state, not the empty meeting.
  function discardFailedStart(dir: string, openFiles: number[]) {
    recording?.protection.end()
    recording = null
    openFiles.forEach((fd) => fs.closeSync(fd))
    fs.rmSync(dir, { recursive: true, force: true })
    onRecordingChanged()
    hideOverlay()
  }

  ipcMain.handle('recording:start', async () => {
    await assertRoomToRecord()
    // A meeting imported or recorded in this same second keeps its folder.
    const id = freeMeetingId(new Date(), (taken) => fs.existsSync(meetingDir(taken)))
    const dir = meetingDir(id)
    fs.mkdirSync(dir, { recursive: true })
    const openFiles: number[] = []
    try {
      const fd = fs.openSync(path.join(dir, FILES.audio), 'w')
      openFiles.push(fd)
      fs.writeSync(fd, wavHeader(0))
      const activityFd = fs.openSync(path.join(dir, FILES.speakerActivity), 'w')
      openFiles.push(activityFd)
      fs.writeSync(activityFd, activityHeader())
      // If the app closes or crashes before the recording is stopped, the next start finds the mark and processes what was recorded.
      markProcessing(dir)
      recording = { id, fd, activityFd, protection: protectRecording(askWindowToStop), writeFailed: false, samplesWritten: 0 }
      log.info(`recording ${id} started`)
      onRecordingChanged()
      const { llm } = await loadSettings()
      const systemAudio = process.platform === 'win32' || process.platform === 'darwin'
      showOverlay({
        phase: 'recording',
        startedAt: Date.now(),
        systemAudio,
        micMuted: false,
        collapsed: isOverlayCollapsed(),
        llm: LLM_PRESETS[llm.provider] ? providerLabel(LLM_PRESETS, llm.provider).split(' (')[0] : llm.model,
      })
      return id
    } catch (error) {
      log.error(`recording ${id} could not start`, error)
      discardFailedStart(dir, openFiles)
      throw error
    }
  })

  // A write that fails (a disk that filled up between two checks) would otherwise throw four times a second in the main process.
  ipcMain.on('recording:chunk', (_event, samples: Float32Array) => {
    if (!recording || recording.writeFailed) return
    try {
      fs.writeSync(recording.fd, floatToInt16(samples))
      recording.samplesWritten += samples.length
    } catch (error) {
      log.error('Could not write the recording', error)
      recording.writeFailed = true
      askWindowToStop('write-failed')
    }
  })

  ipcMain.on('recording:activity', (_event, levels: unknown) => {
    const current = recording
    if (current?.activityFd === undefined || !isActivityChunk(levels)) return
    try {
      fs.writeSync(current.activityFd, levels)
    } catch (error) {
      log.error('Could not write who was speaking; the recording goes on without it', error)
      fs.closeSync(current.activityFd)
      current.activityFd = undefined
    }
  })

  // A moment that could not be saved is told to whoever marked it, and the recording goes on.
  ipcMain.handle('recording:mark-moment', (): MarkedMoment | null => {
    if (!recording) return null
    const seconds = Math.floor(recording.samplesWritten / SAMPLE_RATE)
    const index = addMoment(meetingDir(recording.id), seconds)
    return index === undefined ? null : { index, seconds }
  })

  ipcMain.handle('recording:note-moment', (_event, index: number, note: string) => {
    if (recording) noteMoment(meetingDir(recording.id), index, note)
  })

  ipcMain.on('recording:level', (_event, level: number) => {
    // The window keeps sending levels while the app closes, after the overlay is gone.
    if (!overlayWindow().isDestroyed()) overlayWindow().webContents.send('overlay:level', level)
    if (typeof level === 'number') recording?.protection.hearLevel(level)
  })

  ipcMain.handle('recording:stop', () => {
    if (!recording) return null
    const { id, fd, activityFd, protection } = recording
    recording = null
    protection.end()
    onRecordingChanged()
    fs.closeSync(fd)
    if (activityFd !== undefined) fs.closeSync(activityFd)
    clearProcessingMark(meetingDir(id))
    const audio = path.join(meetingDir(id), FILES.audio)
    repairWavHeader(audio)
    hideOverlay()
    log.info(`recording ${id} stopped duration=${audioSeconds(audio).toFixed(1)}s`)
    // A press-and-release of the shortcut leaves an empty meeting nobody wants in the list.
    if (audioSeconds(audio) >= MIN_RECORDING_SECONDS) return id
    log.info(`recording ${id} discarded: shorter than ${MIN_RECORDING_SECONDS}s`)
    fs.rmSync(meetingDir(id), { recursive: true, force: true })
    return null
  })
}

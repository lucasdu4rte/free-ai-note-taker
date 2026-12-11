import { desktopCapturer, ipcMain, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { LLM_PRESETS, providerLabel } from '../../shared/presets.ts'
import { FILES } from '../meetings/meeting-files.ts'
import { audioSeconds } from '../meetings/meeting-library.ts'
import { clearProcessingMark, markProcessing } from '../meetings/processing-mark.ts'
import { floatToInt16, repairWavHeader, wavHeader } from '../processing/wav.ts'
import { log } from './log.ts'
import { hideOverlay, isOverlayCollapsed, overlayWindow, showOverlay } from './overlay.ts'
import { meetingDir } from './paths.ts'
import { assertRoomToRecord, protectRecording } from './recording-protection.ts'
import { sendToMainWindow } from './windows.ts'
import type { RecordingStopReason, Settings } from '../../shared/types.ts'
import type { RecordingProtection } from './recording-protection.ts'

const MIN_RECORDING_SECONDS = 3

interface ActiveRecording {
  id: string
  fd: number
  protection: RecordingProtection
  writeFailed: boolean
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
  function discardFailedStart(dir: string, fd: number | undefined) {
    recording?.protection.end()
    recording = null
    if (fd !== undefined) fs.closeSync(fd)
    fs.rmSync(dir, { recursive: true, force: true })
    onRecordingChanged()
    hideOverlay()
  }

  ipcMain.handle('recording:start', async () => {
    await assertRoomToRecord()
    const id = new Date().toLocaleString('sv').replaceAll(':', '-')
    const dir = meetingDir(id)
    fs.mkdirSync(dir, { recursive: true })
    let fd: number | undefined
    try {
      fd = fs.openSync(path.join(dir, FILES.audio), 'w')
      fs.writeSync(fd, wavHeader(0))
      // If the app closes or crashes before the recording is stopped, the next start finds the mark and processes what was recorded.
      markProcessing(dir)
      recording = { id, fd, protection: protectRecording(askWindowToStop), writeFailed: false }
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
      discardFailedStart(dir, fd)
      throw error
    }
  })

  // A write that fails (a disk that filled up between two checks) would otherwise throw four times a second in the main process.
  ipcMain.on('recording:chunk', (_event, samples: Float32Array) => {
    if (!recording || recording.writeFailed) return
    try {
      fs.writeSync(recording.fd, floatToInt16(samples))
    } catch (error) {
      log.error('Could not write the recording', error)
      recording.writeFailed = true
      askWindowToStop('write-failed')
    }
  })

  ipcMain.on('recording:level', (_event, level: number) => {
    // The window keeps sending levels while the app closes, after the overlay is gone.
    if (!overlayWindow().isDestroyed()) overlayWindow().webContents.send('overlay:level', level)
    if (typeof level === 'number') recording?.protection.hearLevel(level)
  })

  ipcMain.handle('recording:stop', () => {
    if (!recording) return null
    const { id, fd, protection } = recording
    recording = null
    protection.end()
    onRecordingChanged()
    fs.closeSync(fd)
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

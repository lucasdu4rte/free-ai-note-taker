import { desktopCapturer, ipcMain, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { LLM_PRESETS, providerLabel } from '../../shared/presets.ts'
import { FILES } from '../meetings/meeting-files.ts'
import { audioSeconds } from '../meetings/meeting-library.ts'
import { floatToInt16, repairWavHeader, wavHeader } from '../processing/wav.ts'
import { hideOverlay, isOverlayCollapsed, overlayWindow, showOverlay } from './overlay.ts'
import { meetingDir } from './paths.ts'
import type { Settings } from '../../shared/types.ts'

const MIN_RECORDING_SECONDS = 3

let recording: { id: string; fd: number } | null = null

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
  ipcMain.handle('recording:start', async () => {
    const id = new Date().toLocaleString('sv').replaceAll(':', '-')
    fs.mkdirSync(meetingDir(id), { recursive: true })
    const fd = fs.openSync(path.join(meetingDir(id), FILES.audio), 'w')
    fs.writeSync(fd, wavHeader(0))
    recording = { id, fd }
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
  })

  ipcMain.on('recording:chunk', (_event, samples: Float32Array) => {
    if (recording) fs.writeSync(recording.fd, floatToInt16(samples))
  })

  ipcMain.on('recording:level', (_event, level: number) => overlayWindow().webContents.send('overlay:level', level))

  ipcMain.handle('recording:stop', () => {
    const { id, fd } = recording!
    recording = null
    onRecordingChanged()
    fs.closeSync(fd)
    const audio = path.join(meetingDir(id), FILES.audio)
    repairWavHeader(audio)
    hideOverlay()
    // A press-and-release of the shortcut leaves an empty meeting nobody wants in the list.
    if (audioSeconds(audio) >= MIN_RECORDING_SECONDS) return id
    fs.rmSync(meetingDir(id), { recursive: true, force: true })
    return null
  })
}

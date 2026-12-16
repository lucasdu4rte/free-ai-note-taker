import { BrowserWindow, Menu, ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { t } from '../../shared/i18n.ts'
import { toggleTask } from '../../shared/notes.ts'
import { isMeetingSummaryStyle } from '../../shared/summary-writing.ts'
import { meetingAudio } from '../meetings/meeting-audio.ts'
import { createMeetingLibrary, readMeetingText } from '../meetings/meeting-library.ts'
import { readMoments, removeMoment } from '../meetings/meeting-moments.ts'
import { readQuestions } from '../meetings/meeting-questions.ts'
import { renameMeetingSpeaker } from '../meetings/meeting-speakers.ts'
import { FILES, completedSteps, isMeetingSummaryLanguage, processMeeting, readIfExists } from '../processing/pipeline.ts'
import { compressOnceTranscribed, compressingId, restoreWav, stopCompressing } from './audio-conversion-ipc.ts'
import { logProcessing } from './log.ts'
import { exportMeetingPdf } from './meeting-pdf.ts'
import { meetingDir, modelsDir, notesDir } from './paths.ts'
import { interruptedMeetings, notifyProcessingEnded, whileProcessing } from './processing-runs.ts'
import { recordingId } from './recording.ts'
import { transcribeInWorker } from './transcribe-in-worker.ts'
import { voiceMemory } from './voices.ts'
import type { IpcMainInvokeEvent } from 'electron'
import { isParticipant } from '../../shared/speakers.ts'
import type { Speaker } from '../../shared/speakers.ts'
import type { MeetingVoiceprints } from '../processing/known-voices.ts'
import type { MeetingMenuAction, Settings, Step } from '../../shared/types.ts'

const MAX_TITLE_LENGTH = 120

const processing = new Map<string, AbortController>()

export const meetingsInUse = () => new Set([recordingId(), compressingId(), ...processing.keys()].filter(Boolean) as string[])

interface MeetingDependencies {
  loadSettings: () => Promise<Settings>
  requestBackup: () => void
  rememberDeletedMeeting: (id: string) => void
}

export function registerMeetingIpc({ loadSettings, requestBackup, rememberDeletedMeeting }: MeetingDependencies) {
  const meetingLibrary = createMeetingLibrary(notesDir, { hiddenIds: () => [recordingId()] })

  const thenBackUp =
    <Args extends unknown[], Result>(handler: (...args: Args) => Result) =>
    async (...args: Args) => {
      const result = await handler(...args)
      requestBackup()
      return result
    }

  ipcMain.handle('meeting:process', async (event, id: string, from: Step) => {
    // Processing the WAV still being written would cache a partial raw transcript for the real run after Parar.
    if (id === recordingId()) throw new Error(t('error.stopBeforeProcessing'))
    // The transcription keeps reporting while the app closes, after the window is gone.
    const report = (step: Step, detail?: string) => event.sender.isDestroyed() || event.sender.send('meeting:progress', id, step, detail)
    const controller = new AbortController()
    processing.set(id, controller)
    const steps = logProcessing(id, from)
    try {
      await whileProcessing(meetingDir(id), async () => {
        const settings = await loadSettings()
        steps.started(settings)
        const voices = { known: settings.recognizeVoices ? voiceMemory.known() : undefined, keep: (prints: MeetingVoiceprints | undefined) => voiceMemory.keepOfMeeting(id, prints) }
        if (from === 'transcribe') {
          stopCompressing(id)
          compressOnceTranscribed(id)
          await restoreWav(id, event.sender, controller.signal)
        }
        await processMeeting(meetingDir(id), settings, modelsDir(), steps.watching(report), from, transcribeInWorker, controller.signal, voices)
      })
      steps.finished()
      requestBackup()
      notifyProcessingEnded(id, 'done')
      return { cancelled: false }
    } catch (error) {
      steps.stopped(error, controller.signal.aborted)
      if (controller.signal.aborted) return { cancelled: true }
      notifyProcessingEnded(id, 'failed')
      throw error
    } finally {
      if (processing.get(id) === controller) processing.delete(id)
    }
  })

  ipcMain.on('meeting:cancel', (_event, id: string) => processing.get(id)?.abort())

  ipcMain.handle('meetings:interrupted', () => interruptedMeetings(meetingsInUse()))

  ipcMain.handle('meetings:list', () => {
    fs.mkdirSync(notesDir(), { recursive: true })
    return meetingLibrary.list()
  })

  ipcMain.handle('meetings:search', (_event, query: string) => meetingLibrary.searchLines(String(query)))

  ipcMain.handle('meetings:tasks', () => meetingLibrary.tasks())

  ipcMain.on('meeting:menu', (event, id: string, canDelete: boolean, locked: boolean) => {
    const choose = (action: MeetingMenuAction) => () => event.sender.send('meeting:menu-action', id, action)
    Menu.buildFromTemplate([
      { label: t('menu.rename'), click: choose('rename') },
      { label: t(locked ? 'menu.unprotect' : 'menu.protect'), click: choose('toggle-lock') },
      { label: t('menu.delete'), enabled: canDelete && !locked, click: choose('delete') },
    ]).popup({ window: BrowserWindow.fromWebContents(event.sender)! })
  })

  ipcMain.handle('meeting:read', (_event, id: string) => {
    const audio = meetingAudio(meetingDir(id))
    return {
      ...readMeetingText(meetingDir(id)),
      audioUrl: audio && pathToFileURL(audio).href,
      done: completedSteps(meetingDir(id)),
      summaryLanguage: readIfExists(path.join(meetingDir(id), FILES.summaryLanguage))?.trim() ?? '',
      summaryStyle: readIfExists(path.join(meetingDir(id), FILES.summaryStyle))?.trim() ?? '',
      questions: readQuestions(meetingDir(id)),
      moments: readMoments(meetingDir(id)),
    }
  })

  ipcMain.handle('meeting:export-pdf', (_event, id: string) => exportMeetingPdf(id))

  ipcMain.handle(
    'meeting:summary-language',
    thenBackUp((_event: IpcMainInvokeEvent, id: string, choice: string) => {
      if (!isMeetingSummaryLanguage(choice)) throw new Error(t('error.invalidLanguage', { language: choice }))
      const file = path.join(meetingDir(id), FILES.summaryLanguage)
      if (!choice) return fs.rmSync(file, { force: true })
      fs.writeFileSync(file, choice)
    }),
  )

  ipcMain.handle(
    'meeting:summary-style',
    thenBackUp((_event: IpcMainInvokeEvent, id: string, choice: string) => {
      if (!isMeetingSummaryStyle(choice)) throw new Error(t('error.invalidSummaryStyle', { style: String(choice).slice(0, 40) }))
      const file = path.join(meetingDir(id), FILES.summaryStyle)
      if (!choice) return fs.rmSync(file, { force: true })
      fs.writeFileSync(file, choice)
    }),
  )

  ipcMain.handle(
    'meeting:toggle-task',
    thenBackUp((_event: IpcMainInvokeEvent, id: string, index: number, done: boolean) => {
      const file = path.join(meetingDir(id), FILES.summary)
      fs.writeFileSync(file, toggleTask(fs.readFileSync(file, 'utf8'), index, done))
    }),
  )

  // The rename lives in its own file so reprocessing, which rewrites the summary, keeps the name the user chose.
  ipcMain.handle(
    'meeting:rename',
    thenBackUp((_event: IpcMainInvokeEvent, id: string, title: string) => {
      const file = path.join(meetingDir(id), FILES.title)
      const name = String(title).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH)
      if (!name) return fs.rmSync(file, { force: true })
      fs.writeFileSync(file, name)
    }),
  )

  ipcMain.handle(
    'meeting:rename-speaker',
    thenBackUp(async (_event: IpcMainInvokeEvent, id: string, speaker: Speaker, name: string) => {
      // A run in progress reads and rewrites the same files.
      if (processing.has(id)) throw new Error(t('error.renameWhileProcessing'))
      const { personNamed } = renameMeetingSpeaker(meetingDir(id), speaker, name)
      const voiceprint = isParticipant(speaker) && voiceMemory.ofMeeting(id)[speaker]
      if (personNamed && voiceprint && (await loadSettings()).recognizeVoices) voiceMemory.remember(personNamed, voiceprint)
    }),
  )

  ipcMain.handle(
    'meeting:remove-moment',
    thenBackUp((_event: IpcMainInvokeEvent, id: string, index: number) => removeMoment(meetingDir(id), index)),
  )

  ipcMain.handle('meeting:delete', async (_event, id: string) => {
    if (id === recordingId()) throw new Error(t('error.stopBeforeDeleting'))
    if (fs.existsSync(path.join(meetingDir(id), FILES.lock))) throw new Error(t('error.meetingLocked'))
    stopCompressing(id)
    await shell.trashItem(meetingDir(id))
    voiceMemory.keepOfMeeting(id, undefined)
    rememberDeletedMeeting(id)
  })

  ipcMain.handle(
    'meeting:lock',
    thenBackUp((_event: IpcMainInvokeEvent, id: string, locked: boolean) => {
      if (typeof locked !== 'boolean') throw new Error(t('error.invalidLock'))
      const file = path.join(meetingDir(id), FILES.lock)
      if (locked) fs.writeFileSync(file, 'Protegida contra exclusão no app.\n')
      else fs.rmSync(file, { force: true })
    }),
  )

  ipcMain.handle('meeting:open', (_event, id: string) => shell.openPath(meetingDir(id)))
}

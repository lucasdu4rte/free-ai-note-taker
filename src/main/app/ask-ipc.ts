import { ipcMain } from 'electron'
import fs from 'node:fs'
import { t } from '../../shared/i18n.ts'
import { cleanQuestion } from '../../shared/meeting-questions.ts'
import { addLibraryQuestion, clearLibraryQuestions, readLibraryQuestions } from '../meetings/library-questions.ts'
import { createMeetingLibrary, readMeetingText } from '../meetings/meeting-library.ts'
import { addQuestion, clearQuestions, readQuestions } from '../meetings/meeting-questions.ts'
import { answerQuestion, configuredServices } from '../processing/ask.ts'
import { answerLibraryQuestion, canBeAsked } from '../processing/ask-library.ts'
import { completeWithFallback } from '../processing/llm.ts'
import { log } from './log.ts'
import { libraryQuestionsFile, meetingDir, notesDir } from './paths.ts'
import { recordingId } from './recording.ts'
import type { AskResult, LibraryQuestion, MeetingContent, Settings } from '../../shared/types.ts'

interface AskDependencies {
  loadSettings: () => Promise<Settings>
  requestBackup: () => void
}

type MeetingText = MeetingContent & { transcript: string }

const asking = new Map<string, AbortController>()
let askingLibrary: AbortController | undefined

export function registerAskIpc({ loadSettings, requestBackup }: AskDependencies) {
  const library = createMeetingLibrary(notesDir, { hiddenIds: () => [recordingId()] })

  /** Undefined when no AI service is set up: asking is then a matter of opening the settings, not of trying again. */
  async function aiServices(signal: AbortSignal) {
    const settings = await loadSettings()
    const services = [settings.llm, ...settings.llmFallbacks]
    return configuredServices(services).length ? completeWithFallback(services.map((service) => ({ ...service, signal }))) : undefined
  }

  async function answerAndKeep(dir: string, meeting: MeetingText, question: string, signal: AbortSignal): Promise<AskResult> {
    const complete = await aiServices(signal)
    if (!complete) return { status: 'no-service' }
    const answer = await answerQuestion({ ...meeting, earlier: readQuestions(dir) }, question, complete)
    // The meeting may have been deleted, or its questions cleared, while the AI was answering.
    if (signal.aborted || !fs.existsSync(dir)) return { status: 'cancelled' }
    const exchange = { question, answer, askedAt: new Date().toISOString() }
    addQuestion(dir, exchange)
    requestBackup()
    return { status: 'answered', exchange }
  }

  ipcMain.handle('meeting:ask', async (_event, id: string, asked: unknown): Promise<AskResult> => {
    const dir = meetingDir(id)
    const question = cleanQuestion(asked)
    if (!question) throw new Error(t('error.emptyQuestion'))
    if (asking.has(id)) throw new Error(t('error.alreadyAsking'))
    const { summary, transcript, speakers } = readMeetingText(dir)
    if (!transcript?.trim()) throw new Error(t('ask.noTranscript'))
    const controller = new AbortController()
    asking.set(id, controller)
    try {
      return await answerAndKeep(dir, { summary, transcript, speakers }, question, controller.signal)
    } catch (error) {
      if (controller.signal.aborted) return { status: 'cancelled' }
      log.error('a question about a meeting was not answered', error)
      throw error
    } finally {
      asking.delete(id)
    }
  })

  async function answerFromEveryMeeting(question: string, signal: AbortSignal): Promise<AskResult<LibraryQuestion>> {
    const meetings = library.list().map(({ id, title }) => ({ id, title, ...library.read(id) }))
    if (!canBeAsked(meetings)) throw new Error(t('askAll.noMeetings'))
    const complete = await aiServices(signal)
    if (!complete) return { status: 'no-service' }
    const answered = await answerLibraryQuestion({ meetings, earlier: readLibraryQuestions(libraryQuestionsFile()), today: new Date() }, question, complete)
    if (signal.aborted) return { status: 'cancelled' }
    const exchange = { question, ...answered, askedAt: new Date().toISOString() }
    addLibraryQuestion(libraryQuestionsFile(), exchange)
    return { status: 'answered', exchange }
  }

  ipcMain.handle('library:ask', async (_event, asked: unknown): Promise<AskResult<LibraryQuestion>> => {
    const question = cleanQuestion(asked)
    if (!question) throw new Error(t('error.emptyQuestion'))
    if (askingLibrary) throw new Error(t('error.alreadyAsking'))
    const controller = new AbortController()
    askingLibrary = controller
    try {
      return await answerFromEveryMeeting(question, controller.signal)
    } catch (error) {
      if (controller.signal.aborted) return { status: 'cancelled' }
      log.error('a question about every meeting was not answered', error)
      throw error
    } finally {
      askingLibrary = undefined
    }
  })

  ipcMain.on('library:ask-cancel', () => askingLibrary?.abort())

  ipcMain.handle('library:questions', () => readLibraryQuestions(libraryQuestionsFile()))

  ipcMain.handle('library:questions-clear', () => {
    askingLibrary?.abort()
    clearLibraryQuestions(libraryQuestionsFile())
  })

  ipcMain.on('meeting:ask-cancel', (_event, id: string) => asking.get(id)?.abort())

  ipcMain.handle('meeting:questions-clear', (_event, id: string) => {
    const dir = meetingDir(id)
    asking.get(id)?.abort()
    clearQuestions(dir)
    requestBackup()
  })
}

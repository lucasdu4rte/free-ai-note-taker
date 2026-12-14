import { ipcMain } from 'electron'
import fs from 'node:fs'
import { t } from '../../shared/i18n.ts'
import { cleanQuestion } from '../../shared/meeting-questions.ts'
import { readMeetingText } from '../meetings/meeting-library.ts'
import { addQuestion, clearQuestions, readQuestions } from '../meetings/meeting-questions.ts'
import { answerQuestion, configuredServices } from '../processing/ask.ts'
import { completeWithFallback } from '../processing/llm.ts'
import { log } from './log.ts'
import { meetingDir } from './paths.ts'
import type { AskResult, MeetingContent, Settings } from '../../shared/types.ts'

interface AskDependencies {
  loadSettings: () => Promise<Settings>
  requestBackup: () => void
}

type MeetingText = MeetingContent & { transcript: string }

const asking = new Map<string, AbortController>()

export function registerAskIpc({ loadSettings, requestBackup }: AskDependencies) {
  async function answerAndKeep(dir: string, meeting: MeetingText, question: string, signal: AbortSignal): Promise<AskResult> {
    const settings = await loadSettings()
    const services = [settings.llm, ...settings.llmFallbacks]
    if (!configuredServices(services).length) return { status: 'no-service' }
    const complete = completeWithFallback(services.map((service) => ({ ...service, signal })))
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

  ipcMain.on('meeting:ask-cancel', (_event, id: string) => asking.get(id)?.abort())

  ipcMain.handle('meeting:questions-clear', (_event, id: string) => {
    const dir = meetingDir(id)
    asking.get(id)?.abort()
    clearQuestions(dir)
    requestBackup()
  })
}

import fs from 'node:fs'
import path from 'node:path'
import { isMeetingQuestion } from '../../shared/meeting-questions.ts'
import { FILES } from './meeting-files.ts'
import type { MeetingQuestion } from '../../shared/types.ts'

const questionsFile = (meetingDir: string) => path.join(meetingDir, FILES.questions)

/** The questions asked about a meeting, oldest first. A file that cannot be read counts as no questions, so the meeting still opens. */
export function readQuestions(meetingDir: string): MeetingQuestion[] {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(questionsFile(meetingDir), 'utf8'))
    return Array.isArray(saved) ? saved.filter(isMeetingQuestion) : []
  } catch {
    return []
  }
}

export function addQuestion(meetingDir: string, exchange: MeetingQuestion) {
  fs.writeFileSync(questionsFile(meetingDir), `${JSON.stringify([...readQuestions(meetingDir), exchange], null, 2)}\n`)
}

export const clearQuestions = (meetingDir: string) => fs.rmSync(questionsFile(meetingDir), { force: true })

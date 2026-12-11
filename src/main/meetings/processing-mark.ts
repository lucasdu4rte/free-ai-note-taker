// A meeting being processed carries a mark on disk. The run removes it when it ends, so a mark found when the app
// starts belongs to a run the app did not see the end of.
import fs from 'node:fs'
import path from 'node:path'
import { FILES, MEETING_ID } from './meeting-files.ts'

interface ProcessingMark {
  /** The run that left this mark was already picking up one that had been cut short. */
  resumed: boolean
}

interface InterruptedOptions {
  /** Meetings with a run going on right now: their marks are not leftovers. */
  inUse: Set<string>
  hasWorkLeft: (meetingDir: string) => boolean
}

const markFile = (meetingDir: string) => path.join(meetingDir, FILES.processing)

export const hasProcessingMark = (meetingDir: string) => fs.existsSync(markFile(meetingDir))

// A run that starts over a mark is the second try for that meeting, whoever started it.
export function markProcessing(meetingDir: string) {
  const mark: ProcessingMark = { resumed: hasProcessingMark(meetingDir) }
  fs.writeFileSync(markFile(meetingDir), JSON.stringify(mark))
}

export const clearProcessingMark = (meetingDir: string) => fs.rmSync(markFile(meetingDir), { force: true })

function wasResumedBefore(meetingDir: string) {
  try {
    return (JSON.parse(fs.readFileSync(markFile(meetingDir), 'utf8')) as Partial<ProcessingMark>).resumed === true
  } catch {
    return false
  }
}

// A meeting cut short twice is left for the user to start: resuming it on every start could close the app every time.
export function takeInterruptedMeetings(notesDir: string, { inUse, hasWorkLeft }: InterruptedOptions) {
  if (!fs.existsSync(notesDir)) return []
  const marked = fs
    .readdirSync(notesDir)
    .filter((id) => MEETING_ID.test(id) && !inUse.has(id) && hasProcessingMark(path.join(notesDir, id)))
    .sort()
  const toResume = marked.filter((id) => !wasResumedBefore(path.join(notesDir, id)) && hasWorkLeft(path.join(notesDir, id)))
  for (const id of marked.filter((id) => !toResume.includes(id))) clearProcessingMark(path.join(notesDir, id))
  return toResume
}

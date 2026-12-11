import { getLocale, t } from '../../shared/i18n.ts'
import { STEPS } from '../../shared/notes.ts'
import { createMeetingLibrary } from '../meetings/meeting-library.ts'
import { clearProcessingMark, markProcessing, takeInterruptedMeetings } from '../meetings/processing-mark.ts'
import { completedSteps } from '../processing/pipeline.ts'
import { log } from './log.ts'
import { notify } from './notify.ts'
import { notesDir } from './paths.ts'
import { stayAwake } from './stay-awake.ts'
import { focusMainWindow, isAppClosing, isMainWindowInFront } from './windows.ts'

type RunOutcome = 'done' | 'failed'

const library = createMeetingLibrary(notesDir)

/** Runs a meeting's processing with the computer kept awake and the meeting marked on disk as being processed. */
export async function whileProcessing<Result>(meetingDir: string, run: () => Promise<Result>) {
  const letSleep = stayAwake()
  try {
    markProcessing(meetingDir)
    return await run()
  } finally {
    letSleep()
    // Closing the app cuts the run short without the user seeing how it ended, so the mark stays and the next start resumes it.
    if (!isAppClosing()) clearProcessingMark(meetingDir)
  }
}

/** Meetings whose processing was cut short by the app closing, for the window to pick up again. */
export const interruptedMeetings = (inUse: Set<string>) => takeInterruptedMeetings(notesDir(), { inUse, hasWorkLeft: (dir) => completedSteps(dir).length < STEPS.length })

function whenText(id: string) {
  const [date, time] = id.split(' ')
  return new Date(`${date}T${time.replaceAll('-', ':')}`).toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' })
}

const titleOf = (id: string) => library.list().find((meeting) => meeting.id === id)?.title || t('meeting.untitled', { when: whenText(id) })

function showOutcome(id: string, outcome: RunOutcome) {
  const title = titleOf(id)
  const openMeeting = () => focusMainWindow('meeting:show', id)
  if (outcome === 'done') return notify(t('processing.doneTitle'), title, openMeeting)
  notify(t('processing.failedTitle'), t('processing.failed', { title }), openMeeting)
}

/** Tells whoever is in another app that a meeting finished or stopped on an error. Clicking opens that meeting. */
export function notifyProcessingEnded(id: string, outcome: RunOutcome) {
  if (isMainWindowInFront() || isAppClosing()) return
  // The run already ended: a notification that cannot be shown must not turn it into a failure.
  try {
    showOutcome(id, outcome)
  } catch (error) {
    log.error('Could not notify that the processing ended', error)
  }
}

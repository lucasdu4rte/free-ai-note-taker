import type { Moment } from '../../../shared/moments.ts'
import type { SpeakerNames } from '../../../shared/speakers.ts'
import type { MeetingQuestion, Step } from '../../../shared/types.ts'

interface ShownMeeting {
  doneSteps: Step[]
  summaryText: string | undefined
  transcriptText: string | undefined
  /** The names the transcript's lines start with, when it says who spoke. */
  speakers: SpeakerNames | undefined
  summaryLanguage: string
  summaryStyle: string
  questions: MeetingQuestion[]
  /** What the user marked while recording, in the order it happened. */
  moments: Moment[]
  hasAudio: boolean
}

export const shown: ShownMeeting = {
  doneSteps: [],
  summaryText: undefined,
  transcriptText: undefined,
  speakers: undefined,
  summaryLanguage: '',
  summaryStyle: '',
  questions: [],
  moments: [],
  hasAudio: false,
}

import type { SpeakerNames } from '../../../shared/speakers.ts'
import type { Step } from '../../../shared/types.ts'

interface ShownMeeting {
  doneSteps: Step[]
  summaryText: string | undefined
  transcriptText: string | undefined
  /** The names the transcript's lines start with, when it says who spoke. */
  speakers: SpeakerNames | undefined
  summaryLanguage: string
  hasAudio: boolean
}

export const shown: ShownMeeting = { doneSteps: [], summaryText: undefined, transcriptText: undefined, speakers: undefined, summaryLanguage: '', hasAudio: false }

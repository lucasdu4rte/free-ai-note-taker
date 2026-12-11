import type { Step } from '../../../shared/types.ts'

interface ShownMeeting {
  doneSteps: Step[]
  summaryText: string | undefined
  transcriptText: string | undefined
  summaryLanguage: string
  hasAudio: boolean
}

export const shown: ShownMeeting = { doneSteps: [], summaryText: undefined, transcriptText: undefined, summaryLanguage: '', hasAudio: false }

import type { StepRun } from '../../shared/notes.ts'
import type { MeetingInfo } from '../../shared/types.ts'

export interface Recording {
  id: string
  context: AudioContext
  streams: MediaStream[]
  sources: MediaStreamAudioSourceNode[]
  recorder: AudioWorkletNode
  micMuted: boolean
}

interface State {
  meetings: MeetingInfo[]
  selectedId: string | undefined
  recording: Recording | undefined
  settingsSummaryLanguage: string
  settingsSummaryStyle: string
  uiLanguagePreference: string
}

export const state: State = {
  meetings: [],
  selectedId: undefined,
  recording: undefined,
  settingsSummaryLanguage: '',
  settingsSummaryStyle: '',
  uiLanguagePreference: 'system',
}

// Per meeting: { step, detail } while it runs, { step, error } after it fails.
export const runs = new Map<string, StepRun>()

export const isProcessing = (id: string) => runs.has(id) && !runs.get(id)!.error

export const selectedMeeting = () => state.meetings.find((m) => m.id === state.selectedId)

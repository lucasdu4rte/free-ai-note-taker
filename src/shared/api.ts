// The IPC contract: everything the preload script exposes to the windows as `window.api`.
// The preload implements this interface and the main process answers each channel in src/main.
import type { Speaker } from './speakers.ts'
import type {
  AskResult,
  LibraryQuestion,
  AudioFileChoice,
  AudioPiecePart,
  BackupProgress,
  BackupRunResult,
  BackupStatus,
  CliPart,
  CliStatus,
  CompressionOutcome,
  CompressionStatus,
  KeptVoices,
  MarkedMoment,
  DownloadProgress,
  DragResult,
  ImportResult,
  LlmConfig,
  MeetingDetails,
  MeetingInfo,
  MeetingMenuAction,
  MeetingSearchHits,
  MeetingTasks,
  ModelListRequest,
  OverlayState,
  ProcessResult,
  RecordingStopReason,
  RestorableMeeting,
  RestoreResult,
  Settings,
  SettingsProblem,
  SettingsSection,
  ShortcutResult,
  Step,
  Theme,
  TranscriptionConfig,
  UiLanguageState,
  UpdateCheck,
  UpdateSummary,
  WindowError,
} from './types.ts'

type Listen<Args extends unknown[]> = (callback: (...args: Args) => void) => void

export interface BackupApi {
  status: () => Promise<BackupStatus>
  connect: () => Promise<BackupStatus>
  disconnect: () => Promise<BackupStatus>
  setAudio: (includeAudio: boolean) => Promise<BackupStatus>
  run: () => Promise<BackupRunResult>
  cancel: () => void
  restorable: () => Promise<RestorableMeeting[]>
  restore: (ids: string[]) => Promise<RestoreResult>
  onProgress: Listen<[progress: BackupProgress]>
  onChanged: Listen<[status: BackupStatus]>
}

/** Turns an audio or video file into a meeting. One file at a time: `begin`, then pieces out and audio back until `finish`. */
export interface AudioImportApi {
  /** Asks the user for files. Empty when the dialog was closed without choosing. */
  choose: () => Promise<AudioFileChoice[]>
  /** The files dropped on the window. Folders and anything that is not a file on this computer are left out. */
  dropped: (files: File[]) => Promise<AudioFileChoice[]>
  begin: (token: string) => Promise<void>
  /** null when the whole file was handed out. */
  nextPart: () => Promise<AudioPiecePart | null>
  /** Sends decoded audio back: 16 kHz mono samples. */
  write: (samples: Float32Array) => Promise<void>
  /** Answers the id of the new meeting. */
  finish: () => Promise<string>
  cancel: () => Promise<void>
}

/** The audio of the meetings, kept compressed. The window encodes and decodes; the files stay with the main process. */
export interface AudioConversionApi {
  status: () => Promise<CompressionStatus>
  /** Turning it off also stops what is being compressed. */
  setEnabled: (enabled: boolean) => Promise<void>
  /** Puts the waiting meetings in line. `nextToCompress` hands them out. */
  compressWaiting: () => Promise<CompressionStatus>
  /** Leaves the waiting meetings as WAV and does not offer again. */
  keepWaiting: () => Promise<void>
  /** Takes every meeting out of the line. The one being compressed stays as it was. */
  stop: () => Promise<void>
  /** Starts with the next meeting in line and answers its id, or null when none is or the computer is busy. */
  nextToCompress: () => Promise<string | null>
  /** 16-bit samples, or null when the recording ended. */
  readSound: () => Promise<Uint8Array | null>
  writePackets: (packets: Uint8Array[]) => Promise<void>
  /** The compressed file back, to check it. null when the whole file was handed out. */
  nextCompressedPart: () => Promise<AudioPiecePart | null>
  /** Only 'checked' puts the compressed file in the place of the recording. */
  finishCompression: (outcome: CompressionOutcome) => Promise<void>
  /** Takes the meeting out of the line. Answers false when it had been stopped, which is not a failure. */
  compressionFailed: (id: string) => Promise<boolean>
  onExpansionWanted: Listen<[id: string]>
  nextPartToExpand: (id: string) => Promise<AudioPiecePart | null>
  writeExpanded: (id: string, samples: Float32Array) => Promise<void>
  finishExpansion: (id: string) => Promise<void>
  expansionFailed: (id: string, reason: string) => void
}

export interface OverlayApi {
  getState: () => Promise<OverlayState>
  uiLanguage: () => Promise<UiLanguageState>
  onLanguage: Listen<[locale: string]>
  onState: Listen<[state: OverlayState]>
  onLevel: Listen<[level: number]>
  getOpacity: () => Promise<number>
  onOpacity: Listen<[percent: number]>
  stop: () => void
  toggleMic: () => void
  setCollapsed: (collapsed: boolean) => void
  startDrag: () => void
  endDrag: () => Promise<DragResult>
  openSettings: () => void
  /** Marks this moment of the recording under way. Null when nothing is being recorded or the meeting has too many moments. */
  markMoment: () => Promise<MarkedMoment | null>
  noteMoment: (index: number, note: string) => Promise<void>
}

export interface Api {
  platform: string
  shortcut: () => Promise<string | null>
  pauseShortcut: () => Promise<void>
  setShortcut: (accelerator: string | null) => Promise<ShortcutResult>
  version: () => Promise<string>
  uiLanguage: () => Promise<UiLanguageState>
  setUiLanguage: (preference: string) => Promise<string>
  theme: () => Promise<Theme>
  setTheme: (theme: string) => Promise<void>
  overlayOpacity: () => Promise<number>
  setOverlayOpacity: (percent: number) => Promise<void>
  keepRunning: () => Promise<boolean>
  setKeepRunning: (enabled: boolean) => Promise<void>
  cliStatus: () => Promise<CliStatus>
  setCli: (part: CliPart, installed: boolean) => Promise<CliStatus>
  checkForUpdate: () => Promise<UpdateCheck>
  deleteMeeting: (id: string) => Promise<void>
  startRecording: () => Promise<string>
  sendAudio: (samples: Float32Array) => void
  sendActivity: (levels: Uint8Array) => void
  sendLevel: (level: number) => void
  stopRecording: () => Promise<string | null>
  onStopRecording: Listen<[reason: RecordingStopReason]>
  processMeeting: (id: string, from: Step) => Promise<ProcessResult>
  cancelProcessing: (id: string) => void
  interruptedMeetings: () => Promise<string[]>
  onShowMeeting: Listen<[id: string]>
  listMeetings: () => Promise<MeetingInfo[]>
  searchMeetings: (query: string) => Promise<MeetingSearchHits[]>
  listTasks: () => Promise<MeetingTasks[]>
  readMeeting: (id: string) => Promise<MeetingDetails>
  toggleTask: (id: string, index: number, done: boolean) => Promise<void>
  renameMeeting: (id: string, title: string) => Promise<void>
  /** Calls one speaker of the meeting's transcript by another name. */
  renameSpeaker: (id: string, speaker: Speaker, name: string) => Promise<void>
  removeMoment: (id: string, index: number) => Promise<void>
  keptVoices: () => Promise<KeptVoices>
  forgetVoice: (name: string) => Promise<void>
  /** Forgets every known voice, and the voices of the participants nobody named yet. */
  forgetAllVoices: () => Promise<void>
  meetingMenu: (id: string, canDelete: boolean, locked: boolean) => void
  lockMeeting: (id: string, locked: boolean) => Promise<void>
  setMeetingSummaryLanguage: (id: string, choice: string) => Promise<void>
  setMeetingSummaryStyle: (id: string, choice: string) => Promise<void>
  askMeeting: (id: string, question: string) => Promise<AskResult>
  cancelAsking: (id: string) => void
  clearMeetingQuestions: (id: string) => Promise<void>
  /** Asks every meeting at once: the answer comes from the ones closest to the question. */
  askLibrary: (question: string) => Promise<AskResult<LibraryQuestion>>
  cancelAskingLibrary: () => void
  libraryQuestions: () => Promise<LibraryQuestion[]>
  clearLibraryQuestions: () => Promise<void>
  onMeetingMenuAction: Listen<[id: string, action: MeetingMenuAction]>
  openMeeting: (id: string) => Promise<string>
  /** Answers where the PDF was saved, or null when the user closed the dialog without choosing. */
  exportMeetingPdf: (id: string) => Promise<string | null>
  getSettings: () => Promise<Settings>
  saveSettings: (settings: Settings) => Promise<void>
  settingsProblems: () => Promise<SettingsProblem[]>
  testSettings: (section: SettingsSection, config: TranscriptionConfig | LlmConfig, samples?: Float32Array) => Promise<string>
  listModels: (config: ModelListRequest) => Promise<string[]>
  localModels: () => Promise<Record<string, boolean>>
  downloadLocalModel: (id: string) => Promise<void>
  cancelLocalModelDownload: (id: string) => void
  deleteLocalModel: (id: string) => Promise<void>
  onLocalModelProgress: Listen<[id: string, percent: number]>
  onTestStatus: Listen<[section: SettingsSection, status: string]>
  onUpdateReady: Listen<[version: string]>
  onUpdateAvailable: Listen<[update: UpdateSummary]>
  onUpdateProgress: Listen<[progress: DownloadProgress]>
  downloadUpdate: () => Promise<ProcessResult>
  cancelUpdate: () => void
  openSoundSettings: () => void
  askMicrophoneAccess: () => Promise<boolean>
  openMicrophoneSettings: () => void
  installUpdate: () => void
  openReleasePage: () => void
  copyDiagnostics: () => Promise<void>
  openLogsFolder: () => Promise<void>
  reportError: (error: WindowError) => void
  onMeetingProgress: Listen<[id: string, step: Step, detail?: string]>
  onToggleRecording: Listen<[]>
  onMicMuted: Listen<[muted: boolean]>
  onShowSettings: Listen<[]>
  importMeetings: () => Promise<ImportResult | null>
  audioImport: AudioImportApi
  audioConversion: AudioConversionApi
  backup: BackupApi
  overlay: OverlayApi
}

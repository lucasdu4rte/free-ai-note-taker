// Shapes that cross the process boundary (IPC) or are saved to disk. Pure types: no Node or DOM.
import type { Moment } from './moments.ts'
import type { SpeakerNames } from './speakers.ts'

export type Step = 'transcribe' | 'clean' | 'summarize'

export type TranscriptionMode = 'transcriptions' | 'chat-audio'

export interface TranscriptionConfig {
  provider: string
  apiKey: string
  baseURL?: string
  model?: string
  mode?: TranscriptionMode
  localModel?: string
  language?: string
}

export interface LlmConfig {
  provider: string
  apiKey: string
  baseURL: string
  model: string
  /** Seconds as text, as the settings form saves it; '0' means no limit. */
  timeoutSeconds: string
}

/** What the app keeps to recognize voices: the people the user named, and how many meetings have their participants' voices measured. */
export interface KeptVoices {
  names: string[]
  meetings: number
}

export interface Settings {
  transcription: TranscriptionConfig
  transcriptionProfiles: Record<string, TranscriptionConfig>
  llm: LlmConfig
  llmFallbacks: LlmConfig[]
  llmProfiles: Record<string, LlmConfig>
  summaryLanguage: string
  /** What the user's own lines are called in a transcript. Empty, or missing in settings from before it existed, calls them "Me". */
  userName?: string
  /** False keeps everyone heard through the computer as one group; anything else tells them apart by voice. */
  tellParticipantsApart?: boolean
  /** Keeps a measure of the voice of each participant the user names, to name them in the next meetings. */
  recognizeVoices?: boolean
  /** One of SUMMARY_STYLES: the kind of meeting the summaries are organized for. */
  summaryStyle: string
  /** What the user asks of every summary, as typed. */
  summaryInstructions: string
  /** Names and terms as typed, one per line (see parseVocabulary). */
  vocabulary: string
}

export type SettingsSection = 'transcription' | 'llm'

/** What loading the settings could not read: the whole file (kept aside at `keptAt`) or one provider's API key. */
export type SettingsProblem = { kind: 'damaged-file'; keptAt: string } | { kind: 'unreadable-key'; section: SettingsSection; provider: string }

export interface ModelListRequest {
  provider: string
  baseURL: string
  apiKey: string
  section?: SettingsSection
}

export interface MeetingInfo {
  id: string
  title: string
  preview: string
  minutes: number
  hasSummary: boolean
  locked: boolean
}

export interface MeetingContent {
  summary?: string
  transcript?: string
  /** Present when the transcript says who spoke: the names its lines start with. */
  speakers?: SpeakerNames
}

/** A question the user asked about a meeting and the answer the AI gave from its transcript. `askedAt` is an ISO date. */
export interface MeetingQuestion {
  question: string
  answer: string
  askedAt: string
}

/** A meeting the AI was given to answer a question asked across the meetings. The answer calls it R1, R2… by `ref`. */
export interface QuestionSource {
  ref: number
  id: string
  title: string
}

/** A question asked about every meeting at once. `sources` are the meetings the answer was written from. */
export interface LibraryQuestion extends MeetingQuestion {
  sources: QuestionSource[]
}

/** How asking ended. A failure of the AI services is not one of these: it rejects with the error. */
export type AskResult<Exchange = MeetingQuestion> = { status: 'answered'; exchange: Exchange } | { status: 'cancelled' } | { status: 'no-service' }

export interface MeetingDetails extends MeetingContent {
  audioUrl?: string
  done: Step[]
  summaryLanguage: string
  summaryStyle: string
  questions: MeetingQuestion[]
  /** The moments the user marked while recording, in the order they happened. */
  moments: Moment[]
}

export interface MeetingSearchResult {
  id: string
  title: string
  matches: string[]
}

export type MeetingSearchSource = 'title' | 'summary' | 'transcript'

export interface MeetingSearchHit {
  source: MeetingSearchSource
  /** Position of the line in the summary or the transcript, counted from 0. */
  line: number
  text: string
}

export interface MeetingSearchHits {
  id: string
  title: string
  hits: MeetingSearchHit[]
  speakers?: SpeakerNames
}

export interface MeetingTask {
  /** Position of the task's line in the summary file, counted from 0: what ticking it takes. */
  index: number
  done: boolean
  text: string
}

export interface MeetingTasks {
  id: string
  title: string
  hasAudio: boolean
  tasks: MeetingTask[]
}

export type MeetingMenuAction = 'rename' | 'toggle-lock' | 'delete'

export interface ProcessResult {
  cancelled: boolean
}

export type Theme = 'system' | 'light' | 'dark'

export interface UiLanguageState {
  preference: string
  locale: string
}

export interface ShortcutResult {
  label: string | null
  taken?: boolean
}

export interface CliPartStatus {
  installed: boolean
  path: string
}

export type CliPart = 'command' | 'skill'

export interface CliStatus {
  supported: boolean
  command: CliPartStatus
  skill: CliPartStatus
  wslCommand: string | null
  /** The settings an AI app needs to reach the meetings over the Model Context Protocol. Null in the portable app. */
  mcpConfig: string | null
}

export interface UpdateSummary {
  version: string
  bytes: number
  manual?: boolean
}

export interface UpdateCheck {
  latest: string
  available: boolean
  bytes: number
  manual: boolean
}

export interface DownloadProgress {
  transferred: number
  total: number
  bytesPerSecond: number
}

/** An error nobody caught in a window, sent to the main process to be written to the log. */
export interface WindowError {
  kind: 'error' | 'unhandledrejection'
  message: string
  stack?: string
}

export interface BackupStatus {
  available: boolean
  configured: boolean
  connected: boolean
  email: string | null
  includeAudio: boolean
  needsReconnect: boolean
  lastBackupAt: string | null
  meetingsOnDrive: number
  running: boolean
  error: string | null
  restorableCount: number
  restorableBytes: number
}

export type BackupPhase = 'backup' | 'restore'

export interface BackupProgress {
  phase: BackupPhase
  meeting: string
  index: number
  total: number
  file: string
  fraction: number
}

export interface RestorableMeeting {
  id: string
  folderId: string
  title: string
  minutes: number
  bytes: number
  deletedHere: boolean
}

/** `cancelled` only comes when the user stopped the round. */
export interface BackupRunResult {
  cancelled?: boolean
}

export interface RestoreResult {
  restored: string[]
  cancelled?: boolean
}

export interface ImportResult {
  imported: string[]
  existing: string[]
}

/** An audio or video file picked to become a meeting. The window never learns where the file is, only this ticket for it. */
export interface AudioFileChoice {
  token: string
  name: string
}

/**
 * Part of a stretch of an imported file that Chromium decodes on its own. `keepSeconds` comes with the last part: how
 * much at the end of the decoded stretch is new audio, when its start repeats the stretch before.
 */
export interface AudioPiecePart {
  bytes: Uint8Array
  last: boolean
  keepSeconds?: number
  /** How much of the file was read so far, from 0 to 1. */
  progress: number
}

/** How compressing a meeting ended: its copy was decoded and sounds like the recording, or it waits for another time. */
export type CompressionOutcome = 'checked' | 'postponed'

export interface CompressionStatus {
  /** Whether a meeting is compressed by itself after it is transcribed. */
  enabled: boolean
  /** Meetings being compressed or about to be. */
  inLine: number
  /** Transcribed meetings that stay as WAV until the user asks to compress them. `freeable` is an estimate, in bytes. */
  waiting: { meetings: number; freeable: number }
  /** How many of the waiting meetings could not be compressed since the app opened. */
  failed: number
  /** True until the user answers, while there is enough to free for the question to be worth it. */
  offer: boolean
}

/** Why the main process asked the window to stop the recording. */
/** A moment just marked in the recording under way: its place among the meeting's moments and where it is, in seconds. */
export interface MarkedMoment {
  index: number
  seconds: number
}

export type RecordingStopReason = 'disk-full' | 'write-failed'

export type OverlayState = { phase: 'hidden' } | { phase: 'recording'; startedAt: number; systemAudio: boolean; micMuted: boolean; collapsed: boolean; llm: string }

export interface DragResult {
  moved: boolean
}

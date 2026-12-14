import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sherpa from 'sherpa-onnx-node'
import { VAD_FILES, ensureModels, localAsrFiles } from './models.ts'
import { localModel } from '../../shared/local-models.ts'
import { speechSegments, transcribeCloud, transcribeLocal } from './transcribe.ts'
import { labelSpeakers } from './speaker-labels.ts'
import { ensureVoiceModels, voiceTurns } from './diarization.ts'
import { splitAtVoiceChanges, tellParticipantsApart } from './participants.ts'
import { recognize } from './known-voices.ts'
import { voiceprints } from './voiceprints.ts'
import type { KnownVoice, MeetingVoiceprints } from './known-voices.ts'
import type { ToldApart, VoiceTurn } from './participants.ts'
import { cleanTranscript, completeWithFallback, speakersInstruction, summarize, withTestLimits } from './llm.ts'
import { processingGuidance, withGuidance } from './summary-prompts.ts'
import { encodeWav, repairWavHeader } from './wav.ts'
import { STEPS } from '../../shared/notes.ts'
import { getLocale, isContentLanguage, t } from '../../shared/i18n.ts'
import { decodeActivityTrack } from '../../shared/activity-track.ts'
import { parseSpeakerNames, participantName, speakerNames, withSpeaker } from '../../shared/speakers.ts'
import { FILES, readIfExists } from '../meetings/meeting-files.ts'
import type { ActivityTrack } from '../../shared/activity-track.ts'
import type { Speaker, SpeakerNames } from '../../shared/speakers.ts'
import type { Settings, Step, TranscriptionConfig } from '../../shared/types.ts'
import type { OnStatus, ReviewedBlocks, TranscriptionRequestConfig } from './llm.ts'
import type { TranscribedLine } from './transcribe.ts'

/** Called when a step starts, then again with each `detail` of what the step is doing. */
export type OnProgress = (step: Step, detail?: string) => void

/**
 * A saved transcription config for one meeting. With `speakers`, the lines whose speaker can be told start with that
 * speaker's name. With `participantsLanguage` too, the people on the other side are told apart by voice and named in
 * that language ("Participante 1", "Participante 2"). With `knownVoices` too, even when there are none yet, each
 * participant's voice is measured, and the ones that sound like a known voice get its name.
 */
export type MeetingTranscriptionConfig = TranscriptionRequestConfig & { speakers?: SpeakerNames; participantsLanguage?: string; knownVoices?: KnownVoice[] }

export interface Transcription {
  /** Lines of `[mm:ss] text`; '' when nobody speaks. */
  text: string
  /** The names the lines start with, when at least one line says who spoke. */
  speakers?: SpeakerNames
  /** The measure of each participant's voice, when the config asked for known voices. */
  voiceprints?: MeetingVoiceprints
}

/** The voices the user named in other meetings, and where the measures of this meeting's participants are kept. */
export interface MeetingVoices {
  /** Undefined when the user did not ask for voices to be recognized. */
  known: KnownVoice[] | undefined
  keep: (voiceprints: MeetingVoiceprints | undefined) => void
}

/** Turns a recording into its transcript. main.ts passes one that runs in a worker. */
export type TranscribeAudio = (audioPath: string, config: MeetingTranscriptionConfig, modelsDir: string, onStatus: OnStatus, signal?: AbortSignal) => Promise<Transcription>

export { FILES, MEETING_ID, readIfExists } from '../meetings/meeting-files.ts'

// A meeting's own choice: a language code, 'auto' for the language spoken, or '' to follow the settings.
export const isMeetingSummaryLanguage = (choice: unknown): choice is string => choice === '' || choice === 'auto' || isContentLanguage(choice)

export function summaryLanguageFor(meetingChoice: string | undefined, settingsLanguage: string) {
  if (meetingChoice === 'auto') return ''
  if (isContentLanguage(meetingChoice)) return meetingChoice
  return isContentLanguage(settingsLanguage) ? settingsLanguage : ''
}

// The names are written in the language of the transcript: the one set for the audio, else the one the summary is
// written in, else the app's own, since nothing says which language was spoken when both are left to the meeting.
export const speakerLanguageFor = (audioLanguage: string | undefined, summaryLanguage: string, uiLocale: string) => [audioLanguage, summaryLanguage].find(isContentLanguage) ?? uiLocale.split('-')[0]

const SAMPLE_AUDIO = path.join(import.meta.dirname, 'sample.wav')

const STEP_OUTPUTS: Record<Step, string> = { transcribe: FILES.rawTranscript, clean: FILES.transcript, summarize: FILES.summary }

// Tied to the raw transcript it came from, so transcribing again never reuses blocks reviewed for the older text.
function reviewedBlocks(progressFile: string, rawTranscript: string): ReviewedBlocks {
  const source = createHash('sha256').update(rawTranscript).digest('hex')
  return {
    ...readProgress(progressFile, source),
    store: (blocks, unrevised) => fs.writeFileSync(progressFile, JSON.stringify({ source, blocks, unrevised })),
  }
}

function readProgress(progressFile: string, source: string) {
  try {
    const saved = JSON.parse(fs.readFileSync(progressFile, 'utf8')) as { source?: string; blocks?: string[]; unrevised?: number[] }
    if (saved.source !== source || !Array.isArray(saved.blocks)) return { blocks: [] }
    return { blocks: saved.blocks, unrevised: Array.isArray(saved.unrevised) ? saved.unrevised : [] }
  } catch {
    return { blocks: [] }
  }
}

export const completedSteps = (dir: string) => STEPS.filter((step) => fs.existsSync(path.join(dir, STEP_OUTPUTS[step])))

// Starting at `from` reuses the earlier outputs, so retrying a failed LLM step (e.g. a free-tier quota) never redoes the transcription.
// transcribeAudio is swappable so the app can run it in a separate process (see main.js transcribeInWorker).
// A step's file is written only when the step finishes, so cancelling (signal) keeps every earlier step and the next run resumes there.
// The review also keeps the blocks it finished, so a failure or a cancel on block 8 of 9 does not send the first 7 again.
export async function processMeeting(
  dir: string,
  settings: Settings,
  modelsDir: string,
  onProgress: OnProgress = () => {},
  from: Step = STEPS[0],
  transcribeAudio: TranscribeAudio = transcribe,
  signal: AbortSignal | undefined = undefined,
  voices: MeetingVoices | undefined = undefined,
) {
  if (!STEPS.includes(from)) throw new Error(t('error.invalidStep', { step: from }))
  const file = (name: string) => path.join(dir, name)
  const read = (step: Step) => fs.readFileSync(file(STEP_OUTPUTS[step]), 'utf8')
  const summaryLanguage = summaryLanguageFor(readIfExists(file(FILES.summaryLanguage))?.trim(), settings.summaryLanguage)
  const guidance = processingGuidance(settings, readIfExists(file(FILES.summaryStyle))?.trim(), summaryLanguage)
  const speakerLanguage = () => speakerLanguageFor(settings.transcription.language, summaryLanguage, getLocale())
  const speakers = () => speakerNames(speakerLanguage(), settings.userName)
  // The names the transcript on disk was written with, which are not the ones above after the user changes their name.
  const savedSpeakers = () => parseSpeakerNames(readIfExists(file(FILES.speakers)))
  const complete = completeWithFallback([settings.llm, ...settings.llmFallbacks].map((config) => ({ ...config, signal })))
  let transcribed: Transcription | undefined
  const run: Record<Step, (report: OnStatus) => Promise<string>> = {
    transcribe: async (report) => {
      const participantsLanguage = settings.tellParticipantsApart === false ? undefined : speakerLanguage()
      // Only the local transcription tells voices apart, and a config that goes to a service must not carry anyone's voice.
      const knownVoices = participantsLanguage && settings.transcription.provider === 'local' ? voices?.known : undefined
      const config = { ...settings.transcription, speakers: speakers(), participantsLanguage, knownVoices, expectedWords: guidance.expectedWords }
      transcribed = await transcribeAudio(file(FILES.audio), config, modelsDir, report, signal)
      if (!transcribed.text) throw new Error(t('error.noSpeech'))
      return transcribed.text
    },
    clean: (report) => {
      const rawTranscript = read('transcribe')
      return cleanTranscript(rawTranscript, withGuidance(complete, guidance.vocabulary), report, reviewedBlocks(file(FILES.cleanProgress), rawTranscript), savedSpeakers())
    },
    summarize: (report) => summarize(read('clean'), complete, report, summaryLanguage, { ...guidance.summary, transcriptGuidance: speakersInstruction(savedSpeakers()) }),
  }
  for (const step of STEPS.slice(STEPS.indexOf(from))) {
    signal?.throwIfAborted()
    onProgress(step)
    const output = await run[step]((detail) => onProgress(step, detail))
    signal?.throwIfAborted()
    fs.writeFileSync(file(STEP_OUTPUTS[step]), output)
    if (step === 'transcribe') saveSpeakers(file(FILES.speakers), transcribed?.speakers)
    if (step === 'transcribe') voices?.keep(transcribed?.voiceprints)
    if (step === 'clean') fs.rmSync(file(FILES.cleanProgress), { force: true })
  }
}

// A transcript without a single named line has no speakers file, and that is how every reader knows not to look for names in it.
function saveSpeakers(speakersFile: string, speakers: SpeakerNames | undefined) {
  if (speakers) fs.writeFileSync(speakersFile, JSON.stringify(speakers))
  else fs.rmSync(speakersFile, { force: true })
}

// samples is the user's own voice from the mic; without it the packaged sample is used.
export async function testTranscription(
  config: TranscriptionConfig,
  modelsDir: string,
  onStatus: OnStatus = () => {},
  transcribeAudio: TranscribeAudio = transcribe,
  samples: Float32Array | undefined = undefined,
) {
  // The packaged sample sits inside app.asar, which sherpa-onnx's native file reader cannot open.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-test-'))
  const audioPath = path.join(dir, FILES.audio)
  fs.writeFileSync(audioPath, samples instanceof Float32Array ? encodeWav(samples) : fs.readFileSync(SAMPLE_AUDIO))
  try {
    const { text } = await transcribeAudio(audioPath, withTestLimits(config), modelsDir, onStatus)
    if (!text) throw new Error(t('error.noSpeechTest'))
    return text.replace(/^\[[\d:]+\] /gm, '')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export async function transcribe(audioPath: string, config: MeetingTranscriptionConfig, modelsDir: string, onStatus: OnStatus): Promise<Transcription> {
  const local = config.provider === 'local'
  const models = await ensureModels(modelsDir, local ? localAsrFiles(config.localModel) : VAD_FILES, onStatus)

  repairWavHeader(audioPath)
  // Electron forbids external (native-owned) buffers, so ask sherpa-onnx for a copied one.
  const { samples } = sherpa.readWave(audioPath, false)
  onStatus(t('status.detectingSpeech'))
  const segments = await speechSegments(samples, models.vad)

  const lines = local
    ? await transcribeLocal(segments, models, onStatus, { engine: localModel(config.localModel).engine, language: config.language })
    : await transcribeCloud(segments, config, onStatus)
  const { speakers, participantsLanguage } = config
  if (!speakers) return { text: writtenTranscript(lines, [], undefined) }
  const activity = readActivityTrack(path.join(path.dirname(audioPath), FILES.speakerActivity))
  // A line from the cloud is minutes of talk by several people, and no single voice said it.
  const found = local && participantsLanguage ? await voicesIn(samples, modelsDir, onStatus) : undefined
  if (!found || !participantsLanguage) return namedTranscript(lines, labelSpeakers(lines.map(spansOfLine), activity), speakers)
  const eachByOneVoice = splitAtVoiceChanges(lines, found.turns)
  const sides = labelSpeakers(eachByOneVoice.map(spansOfLine), activity)
  const { saidBy, voices } = withParticipants(eachByOneVoice, sides, found.turns)
  const names = defaultNames(speakers, voices, participantsLanguage)
  const voiceprints = config.knownVoices && measured(samples, found, voices, onStatus)
  const recognized = recognize(voiceprints ?? {}, config.knownVoices ?? [], Object.values(names))
  return { ...namedTranscript(eachByOneVoice, saidBy, { ...names, ...recognized }), ...(voiceprints && { voiceprints }) }
}

const spansOfLine = (line: TranscribedLine) => line.spans ?? []

interface FoundVoices {
  turns: VoiceTurn[]
  voiceprintModel: string
}

// Telling the voices apart is an extra: without its models (no internet on the first use) or when it fails, the
// transcript still says which lines are the user's and which are the others'.
async function voicesIn(samples: Float32Array, modelsDir: string, onStatus: OnStatus): Promise<FoundVoices | undefined> {
  try {
    const models = await ensureVoiceModels(modelsDir, onStatus)
    return { turns: await voiceTurns(samples, models, onStatus), voiceprintModel: models.voiceprint }
  } catch (error) {
    onStatus(t('status.voicesNotToldApart', { error: errorMessage(error) }))
    return undefined
  }
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

function withParticipants(lines: TranscribedLine[], sides: (Speaker | undefined)[], turns: VoiceTurn[]): ToldApart {
  const told = tellParticipantsApart(lines.map(spansOfLine), sides, turns)
  // One voice in a file with nothing else to go by (a lecture, a voice memo) is not a meeting's participant.
  return told.voices.size === 1 && !sides.some(Boolean) ? { saidBy: sides, voices: new Map() } : told
}

function defaultNames(speakers: SpeakerNames, voices: ToldApart['voices'], language: string): SpeakerNames {
  return { ...speakers, ...Object.fromEntries([...voices.keys()].map((key) => [key, participantName(language, Number(key.slice(1)))])) }
}

// Without the measures the participants keep their numbers, which is what they would have with the option off.
function measured(samples: Float32Array, found: FoundVoices, voices: ToldApart['voices'], onStatus: OnStatus): MeetingVoiceprints {
  try {
    const prints = voiceprints(samples, found.turns, [...voices.values()], found.voiceprintModel)
    return Object.fromEntries([...voices].filter(([, voice]) => prints.has(voice)).map(([participant, voice]) => [participant, prints.get(voice)]))
  } catch (error) {
    onStatus(t('status.voicesNotRecognized', { error: errorMessage(error) }))
    return {}
  }
}

function namedTranscript(lines: TranscribedLine[], saidBy: (Speaker | undefined)[], names: SpeakerNames): Transcription {
  const text = writtenTranscript(lines, saidBy, names)
  return saidBy.some(Boolean) ? { text, speakers: names } : { text }
}

// A meeting recorded before the activity track existed, imported, or restored from a backup without it has no file to read.
function readActivityTrack(file: string) {
  return fs.existsSync(file) ? decodeActivityTrack(fs.readFileSync(file)) : undefined
}

function writtenTranscript(lines: TranscribedLine[], saidBy: (Speaker | undefined)[], names: SpeakerNames | undefined) {
  const nameOf = (speaker: Speaker | undefined) => speaker && names?.[speaker]
  return lines.map(({ start, text }, index) => `[${formatTime(start)}] ${withSpeaker(text, nameOf(saidBy[index]))}`).join('\n')
}

/** The transcript as it is saved: a `[mm:ss] text` line per stretch of speech, starting with who said it when `activity` can tell. */
export function transcriptText(lines: TranscribedLine[], activity?: ActivityTrack, speakers?: SpeakerNames) {
  return writtenTranscript(lines, labelSpeakers(lines.map(spansOfLine), speakers && activity), speakers)
}

export function formatTime(seconds: number) {
  const s = Math.floor(seconds)
  const hh = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
}

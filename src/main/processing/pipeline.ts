import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sherpa from 'sherpa-onnx-node'
import { VAD_FILES, ensureModels, localAsrFiles } from './models.ts'
import { localModel } from '../../shared/local-models.ts'
import { speechSegments, transcribeCloud, transcribeLocal } from './transcribe.ts'
import { cleanTranscript, completeWithFallback, summarize, withTestLimits } from './llm.ts'
import { encodeWav, repairWavHeader } from './wav.ts'
import { STEPS } from '../../shared/notes.ts'
import { isContentLanguage, t } from '../../shared/i18n.ts'
import { FILES, readIfExists } from '../meetings/meeting-files.ts'
import type { Settings, Step, TranscriptionConfig } from '../../shared/types.ts'
import type { OnStatus, ReviewedBlocks, TranscriptionRequestConfig } from './llm.ts'

/** Called when a step starts, then again with each `detail` of what the step is doing. */
export type OnProgress = (step: Step, detail?: string) => void

/** Turns a recording into lines of `[mm:ss] text`, or '' when nobody speaks. main.ts passes one that runs in a worker. */
export type TranscribeAudio = (audioPath: string, config: TranscriptionRequestConfig, modelsDir: string, onStatus: OnStatus, signal?: AbortSignal) => Promise<string>

export { FILES, MEETING_ID, readIfExists } from '../meetings/meeting-files.ts'

// A meeting's own choice: a language code, 'auto' for the language spoken, or '' to follow the settings.
export const isMeetingSummaryLanguage = (choice: unknown): choice is string => choice === '' || choice === 'auto' || isContentLanguage(choice)

export function summaryLanguageFor(meetingChoice: string | undefined, settingsLanguage: string) {
  if (meetingChoice === 'auto') return ''
  if (isContentLanguage(meetingChoice)) return meetingChoice
  return isContentLanguage(settingsLanguage) ? settingsLanguage : ''
}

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
) {
  if (!STEPS.includes(from)) throw new Error(t('error.invalidStep', { step: from }))
  const file = (name: string) => path.join(dir, name)
  const read = (step: Step) => fs.readFileSync(file(STEP_OUTPUTS[step]), 'utf8')
  const summaryLanguage = summaryLanguageFor(readIfExists(file(FILES.summaryLanguage))?.trim(), settings.summaryLanguage)
  const complete = completeWithFallback([settings.llm, ...settings.llmFallbacks].map((config) => ({ ...config, signal })))
  const run: Record<Step, (report: OnStatus) => Promise<string>> = {
    transcribe: async (report) => {
      const raw = await transcribeAudio(file(FILES.audio), settings.transcription, modelsDir, report, signal)
      if (!raw) throw new Error(t('error.noSpeech'))
      return raw
    },
    clean: (report) => {
      const rawTranscript = read('transcribe')
      return cleanTranscript(rawTranscript, complete, report, reviewedBlocks(file(FILES.cleanProgress), rawTranscript))
    },
    summarize: (report) => summarize(read('clean'), complete, report, summaryLanguage),
  }
  for (const step of STEPS.slice(STEPS.indexOf(from))) {
    signal?.throwIfAborted()
    onProgress(step)
    const output = await run[step]((detail) => onProgress(step, detail))
    signal?.throwIfAborted()
    fs.writeFileSync(file(STEP_OUTPUTS[step]), output)
    if (step === 'clean') fs.rmSync(file(FILES.cleanProgress), { force: true })
  }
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
    const transcript = await transcribeAudio(audioPath, withTestLimits(config), modelsDir, onStatus)
    if (!transcript) throw new Error(t('error.noSpeechTest'))
    return transcript.replace(/^\[[\d:]+\] /gm, '')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export async function transcribe(audioPath: string, config: TranscriptionRequestConfig, modelsDir: string, onStatus: OnStatus) {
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
  return lines.map(({ start, text }) => `[${formatTime(start)}] ${text}`).join('\n')
}

export function formatTime(seconds: number) {
  const s = Math.floor(seconds)
  const hh = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
}

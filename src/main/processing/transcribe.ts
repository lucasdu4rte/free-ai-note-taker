import os from 'node:os'
import sherpa from 'sherpa-onnx-node'
import type { OfflineModelConfig } from 'sherpa-onnx-node'
import { SAMPLE_RATE, encodeWav } from './wav.ts'
import { chat, postJson } from './llm.ts'
import { isContentLanguage, languageName, t } from '../../shared/i18n.ts'
import type { LocalEngine } from '../../shared/local-models.ts'
import type { OnStatus, TranscriptionRequestConfig } from './llm.ts'
import type { ModelFiles } from './models.ts'
import type { TimeSpan } from './speaker-labels.ts'

/** A stretch of speech found in the recording. `start` is in seconds. */
export interface SpeechSegment {
  start: number
  samples: Float32Array
  /** Where in the recording the samples came from, when they are several stretches joined without the silence between them. */
  spans?: TimeSpan[]
}

/** A word of a line and when it starts in the recording, in seconds. */
export interface TimedWord {
  start: number
  text: string
}

/**
 * What was said from `start` on, in seconds. `spans` are the stretches of the recording it was heard in, and `words`
 * the text word by word, when the engine times them: joined by spaces they are `text`.
 */
export interface TranscribedLine {
  start: number
  text: string
  spans?: TimeSpan[]
  words?: TimedWord[]
}

interface Chunk {
  start: number
  parts: Float32Array[]
  length: number
  spans: TimeSpan[]
}

export const spansOf = ({ start, samples, spans }: SpeechSegment): TimeSpan[] => spans ?? [{ start, end: start + samples.length / SAMPLE_RATE }]

const VAD_WINDOW = 512
// Each chunk becomes a ~9.6 MB WAV: under OpenAI's 25 MB upload limit and Gemini's 20 MB inline request limit.
const CLOUD_CHUNK_SECONDS = 300

export async function speechSegments(samples: Float32Array, vadModel: string) {
  const vad = new sherpa.Vad(
    {
      sileroVad: {
        model: vadModel,
        threshold: 0.5,
        minSilenceDuration: 0.5,
        minSpeechDuration: 0.25,
        maxSpeechDuration: 20,
        windowSize: VAD_WINDOW,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
    },
    60,
  )
  const segments: SpeechSegment[] = []
  const drain = () => {
    while (!vad.isEmpty()) {
      const segment = vad.front(false)
      segments.push({ start: segment.start / SAMPLE_RATE, samples: segment.samples })
      vad.pop()
    }
  }
  for (let i = 0; i < samples.length; i += VAD_WINDOW) {
    vad.acceptWaveform(samples.subarray(i, i + VAD_WINDOW))
    drain()
    // Yield every ~30 s of audio so the Electron main process keeps the window responsive.
    if (i % (SAMPLE_RATE * 30) < VAD_WINDOW) await new Promise(setImmediate)
  }
  vad.flush()
  drain()
  return segments
}

const ENGINE_CONFIG: Record<LocalEngine, (files: ModelFiles, language: string) => OfflineModelConfig> = {
  transducer: (files) => ({ transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner }, modelType: 'nemo_transducer' }),
  whisper: (files, language) => ({ whisper: { encoder: files.encoder, decoder: files.decoder, language: isContentLanguage(language) ? language : '', task: 'transcribe' } }),
}

export async function transcribeLocal(segments: SpeechSegment[], files: ModelFiles, onStatus: OnStatus, { engine = 'transducer', language = '' }: { engine?: LocalEngine; language?: string } = {}) {
  const recognizer = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      ...ENGINE_CONFIG[engine](files, language),
      tokens: files.tokens,
      numThreads: Math.min(4, os.availableParallelism()),
      provider: 'cpu',
    },
  })
  const lines: TranscribedLine[] = []
  for (const [i, segment] of segments.entries()) {
    onStatus(t('status.transcribingLocal', { i: i + 1, n: segments.length }))
    const stream = recognizer.createStream()
    stream.acceptWaveform({ samples: segment.samples, sampleRate: SAMPLE_RATE })
    const { text, tokens, timestamps } = await recognizer.decodeAsync(stream)
    if (text.trim()) lines.push({ start: segment.start, text: text.trim(), spans: spansOf(segment), words: timedWords(text.trim(), tokens, timestamps, segment.start) })
  }
  return lines
}

/**
 * The words of a line from the pieces the engine timed, each `timestamps` entry counted from `offset` seconds. A piece
 * that starts with a space starts a word. Undefined when the pieces are not timed or do not add up to the text, as
 * with Whisper or a language written without spaces.
 */
export function timedWords(text: string, tokens: string[] = [], timestamps: number[] = [], offset = 0): TimedWord[] | undefined {
  if (!tokens.length || tokens.length !== timestamps.length) return undefined
  const words: TimedWord[] = []
  tokens.forEach((token, index) => {
    const last = words.at(-1)
    if (last && !token.startsWith(' ')) last.text += token
    else words.push({ start: offset + timestamps[index], text: token.trimStart() })
  })
  return words.map((word) => word.text).join(' ') === text ? words : undefined
}

export async function transcribeCloud(segments: SpeechSegment[], config: TranscriptionRequestConfig, onStatus: OnStatus) {
  const chunks = groupSegments(segments, CLOUD_CHUNK_SECONDS)
  const lines: TranscribedLine[] = []
  for (const [i, chunk] of chunks.entries()) {
    onStatus(t('status.transcribingCloud', { i: i + 1, n: chunks.length }))
    const wav = encodeWav(chunk.samples)
    const text = config.mode === 'chat-audio' ? await transcribeWithChat(wav, config) : await transcribeWithApi(wav, config)
    if (text.trim()) lines.push({ start: chunk.start, text: text.trim(), spans: spansOf(chunk) })
  }
  return lines
}

export function groupSegments(segments: SpeechSegment[], maxSeconds: number): SpeechSegment[] {
  const chunks: Chunk[] = []
  let current: Chunk | undefined
  for (const segment of segments) {
    if (!current || current.length + segment.samples.length > maxSeconds * SAMPLE_RATE) {
      current = { start: segment.start, parts: [], length: 0, spans: [] }
      chunks.push(current)
    }
    current.parts.push(segment.samples)
    current.length += segment.samples.length
    current.spans.push(...spansOf(segment))
  }
  return chunks.map(({ start, parts, length, spans }) => {
    const samples = new Float32Array(length)
    let offset = 0
    for (const part of parts) {
      samples.set(part, offset)
      offset += part.length
    }
    return { start, samples, spans }
  })
}

async function transcribeWithApi(wav: Buffer, config: TranscriptionRequestConfig) {
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav')
  form.append('model', config.model!)
  if (isContentLanguage(config.language)) form.append('language', config.language)
  if (config.expectedWords) form.append('prompt', config.expectedWords)
  const data = (await postJson(`${config.baseURL}/audio/transcriptions`, config.apiKey, form, config)) as { text: string }
  return data.text
}

function transcribeWithChat(wav: Buffer, config: TranscriptionRequestConfig) {
  return chat(config, [
    {
      role: 'user',
      content: [
        { type: 'text', text: transcriptionPrompt(config.language, config.expectedWords) },
        { type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } },
      ],
    },
  ])
}

export function transcriptionPrompt(language: string | undefined, expectedWords = '') {
  const spoken = isContentLanguage(language) ? `O áudio está em ${languageName(language, 'pt-BR')}; transcreva nesse idioma.` : 'Transcreva no idioma falado.'
  const words = expectedWords
    ? ` Entre <vocabulario> e </vocabulario> estão nomes e termos que podem aparecer no áudio, só como referência de grafia: <vocabulario>${expectedWords}</vocabulario>.`
    : ''
  return `Transcreva este áudio literalmente. ${spoken}${words} Responda apenas com a transcrição.`
}

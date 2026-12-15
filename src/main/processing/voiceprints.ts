// Measures a voice: a list of numbers that is close to the one of the same person in another recording.
import os from 'node:os'
import sherpa from 'sherpa-onnx-node'
import { SAMPLE_RATE } from './wav.ts'
import type { VoiceTurn } from './participants.ts'

// More of a voice than this adds nothing to its measure, and an hour of someone talking would take minutes to read.
export const MOST_SECONDS_OF_A_VOICE = 60

/** The parts of `samples` where `voice` speaks, its longest turns first: a long turn is one person alone. */
export function samplesOfVoice(samples: Float32Array, turns: VoiceTurn[], voice: number, sampleRate = SAMPLE_RATE) {
  const own = turns.filter((turn) => turn.voice === voice).sort((a, b) => b.end - b.start - (a.end - a.start))
  const pieces: Float32Array[] = []
  let left = MOST_SECONDS_OF_A_VOICE * sampleRate
  for (const { start, end } of own) {
    if (left <= 0) break
    const piece = samples.subarray(Math.round(start * sampleRate), Math.min(Math.round(end * sampleRate), Math.round(start * sampleRate) + left))
    pieces.push(piece)
    left -= piece.length
  }
  const joined = new Float32Array(pieces.reduce((total, piece) => total + piece.length, 0))
  let offset = 0
  for (const piece of pieces) {
    joined.set(piece, offset)
    offset += piece.length
  }
  return joined
}

/** The measure of each of `voices` in `samples`, with length 1 so that two of them compare by a plain product. */
export function voiceprints(samples: Float32Array, turns: VoiceTurn[], voices: number[], model: string): Map<number, number[]> {
  const extractor = new sherpa.SpeakerEmbeddingExtractor({ model, numThreads: Math.min(4, os.availableParallelism()) })
  const prints = new Map<number, number[]>()
  for (const voice of voices) {
    const stream = extractor.createStream()
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: samplesOfVoice(samples, turns, voice) })
    stream.inputFinished()
    if (extractor.isReady(stream)) prints.set(voice, ofLengthOne(extractor.compute(stream, false)))
  }
  return prints
}

// Four decimals keep two measures as comparable as all of them do, in a third of the file.
const KEPT_PRECISION = 1e4

function ofLengthOne(print: Float32Array) {
  const length = Math.hypot(...print) || 1
  return Array.from(print, (value) => Math.round((value / length) * KEPT_PRECISION) / KEPT_PRECISION)
}

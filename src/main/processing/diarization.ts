// Finds the voices in a recording: which stretches are the same person speaking.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sherpa from 'sherpa-onnx-node'
import addon from 'sherpa-onnx-node/addon.js'
import { t } from '../../shared/i18n.ts'
import { downloadFile } from './models.ts'
import type { OnStatus } from './llm.ts'
import type { VoiceTurn } from './participants.ts'

interface VoiceModel {
  file: string
  url: string
}

/** The model that finds where each voice starts and stops, and the one that tells whose voice it is. 46 MB together. */
export const VOICE_MODELS: Record<'segmentation' | 'voiceprint', VoiceModel> = {
  segmentation: { file: 'pyannote-segmentation-3-0.onnx', url: 'https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.onnx' },
  voiceprint: { file: 'nemo-titanet-small.onnx', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_small.onnx' },
}

export type VoiceModelPaths = Record<keyof typeof VOICE_MODELS, string>

// How unlike two stretches may sound and still be the same voice. Measured on five recordings with two to four
// people: from 0.8 up two people become one, which nobody can undo afterwards, and under 0.7 one person becomes
// several. What is left of that at 0.75 are voices of a second or two, which MIN_PARTICIPANT_SECONDS drops.
const SAME_VOICE_THRESHOLD = 0.75
const SHORTEST_TURN_SECONDS = 0.3
const SHORTEST_PAUSE_SECONDS = 0.5

export async function ensureVoiceModels(dir: string, onStatus: OnStatus = () => {}): Promise<VoiceModelPaths> {
  fs.mkdirSync(dir, { recursive: true })
  const paths = { segmentation: '', voiceprint: '' }
  for (const [name, { file, url }] of Object.entries(VOICE_MODELS) as [keyof typeof VOICE_MODELS, VoiceModel][]) {
    paths[name] = path.join(dir, file)
    if (fs.existsSync(paths[name])) continue
    await downloadFile(url, paths[name], (percent) => onStatus(t('status.downloadingModel', { file, percent })))
  }
  return paths
}

/** The stretches of `samples` (16 kHz) where each voice speaks. Takes a few minutes for each hour of recording. */
export async function voiceTurns(samples: Float32Array, models: VoiceModelPaths, onStatus: OnStatus = () => {}): Promise<VoiceTurn[]> {
  const numThreads = Math.min(4, os.availableParallelism())
  const diarization = new sherpa.OfflineSpeakerDiarization({
    segmentation: { pyannote: { model: models.segmentation }, numThreads },
    embedding: { model: models.voiceprint, numThreads },
    clustering: { numClusters: -1, threshold: SAME_VOICE_THRESHOLD },
    minDurationOn: SHORTEST_TURN_SECONDS,
    minDurationOff: SHORTEST_PAUSE_SECONDS,
  })
  let lastPercent = -1
  const report = (processed: number, total: number) => {
    const percent = Math.floor((processed * 100) / total)
    if (percent !== lastPercent) onStatus(t('status.tellingVoicesApart', { percent: (lastPercent = percent) }))
  }
  report(0, 1)
  const segments = addon.offlineSpeakerDiarizationProcessAsync ? await addon.offlineSpeakerDiarizationProcessAsync(diarization.handle, samples, report) : diarization.process(samples)
  return segments.map(({ start, end, speaker }) => ({ start, end, voice: speaker }))
}

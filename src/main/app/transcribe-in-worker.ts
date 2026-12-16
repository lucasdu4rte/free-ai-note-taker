import { utilityProcess } from 'electron'
import { getLocale, t } from '../../shared/i18n.ts'
import { transcribeWorkerScript } from './paths.ts'
import type { OnStatus } from '../processing/llm.ts'
import type { MeetingTranscriptionConfig, Transcription } from '../processing/pipeline.ts'
import type { TranscribeReply, TranscribeRequest } from '../processing/transcribe-worker.ts'

// The Parakeet model and the meeting's audio take well over 1 GB of native memory that ONNX Runtime keeps after use.
// Transcribing in a child process that is killed afterwards gives all of it back to the system.
export function transcribeInWorker(audioPath: string, config: MeetingTranscriptionConfig, modelsDir: string, onStatus: OnStatus, signal?: AbortSignal) {
  return new Promise<Transcription>((resolve, reject) => {
    const child = utilityProcess.fork(transcribeWorkerScript)
    signal?.addEventListener(
      'abort',
      () => {
        reject(signal.reason)
        child.kill()
      },
      { once: true },
    )
    child.on('message', ({ status, transcription, error }: TranscribeReply) => {
      if (status) return onStatus(status)
      child.kill()
      if (error) reject(new Error(error))
      else resolve(transcription!)
    })
    child.on('exit', (code) => reject(new Error(t('error.transcriptionCrashed', { code }))))
    child.postMessage({ audioPath, config, modelsDir, locale: getLocale() } satisfies TranscribeRequest)
  })
}

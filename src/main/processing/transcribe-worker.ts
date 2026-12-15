import { net } from 'electron'
import { transcribe } from './pipeline.ts'
import { setLocale } from '../../shared/i18n.ts'
import type { MeetingTranscriptionConfig, Transcription } from './pipeline.ts'

/** What main.ts posts to start the transcription. */
export interface TranscribeRequest {
  audioPath: string
  config: MeetingTranscriptionConfig
  modelsDir: string
  locale: string
}

/** What the worker posts back: a `status` while it runs, then the `transcription` or the `error`. */
export interface TranscribeReply {
  status?: string
  transcription?: Transcription
  error?: string
}

// Same proxy-aware fetch as the main process, for cloud transcription behind corporate proxies.
globalThis.fetch = net.fetch as typeof fetch

process.parentPort.once('message', async ({ data: { audioPath, config, modelsDir, locale } }: { data: TranscribeRequest }) => {
  setLocale(locale)
  const send = (message: TranscribeReply) => process.parentPort.postMessage(message)
  try {
    send({ transcription: await transcribe(audioPath, config, modelsDir, (status) => send({ status })) })
  } catch (error) {
    send({ error: error instanceof Error ? error.message : String(error) })
  }
})

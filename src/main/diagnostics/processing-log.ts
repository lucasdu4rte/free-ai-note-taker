import { localModelId } from '../../shared/local-models.ts'
import { STEPS } from '../../shared/notes.ts'
import type { LlmConfig, Settings, Step, TranscriptionConfig } from '../../shared/types.ts'
import type { OnProgress } from '../processing/pipeline.ts'
import type { Logger } from './logger.ts'

export interface ProcessingLogOptions {
  log: Logger
  /** Milliseconds, as Date.now() gives. */
  now: () => number
  id: string
  from: Step
}

/** Follows one run of the pipeline from where it is called, so the pipeline itself needs no logger. */
export interface ProcessingLog {
  started(settings: Settings): void
  /** Wraps the pipeline's progress callback: every step that starts ends the one before it. */
  watching(report: OnProgress): OnProgress
  finished(): void
  stopped(error: unknown, cancelled: boolean): void
}

interface RunningStep {
  step: Step
  startedAt: number
  asked: string[]
}

// completeWithFallback ends each status with the model it is about to ask: "Reviewing the text 2/9 · gemini-2.5-flash (fallback)".
const MODEL_ASKED = / · (.+)$/

const describeLlm = ({ provider, model }: LlmConfig) => `${provider}/${model}`

function transcriptionService({ provider, model, localModel }: TranscriptionConfig) {
  if (provider === 'local') return `service=local model=${localModelId(localModel)}`
  return `service=${provider} model=${model ?? ''}`
}

function llmServices({ llm, llmFallbacks }: Settings) {
  const fallbacks = llmFallbacks.length ? ` fallbacks=${llmFallbacks.map(describeLlm).join(',')}` : ''
  return `service=${llm.provider} model=${llm.model}${fallbacks}`
}

const seconds = (milliseconds: number) => `${(milliseconds / 1000).toFixed(1)}s`

export function createProcessingLog({ log, now, id, from }: ProcessingLogOptions): ProcessingLog {
  const startedAt = now()
  const reused = STEPS.slice(0, Math.max(0, STEPS.indexOf(from)))
  let services: Record<Step, string> | null = null
  let running: RunningStep | null = null

  const line = (text: string) => `meeting ${id} ${text}`

  function endRunningStep() {
    if (!running) return
    const asked = running.asked.length ? ` asked=${running.asked.join(',')}` : ''
    log.info(line(`${running.step}: finished in ${seconds(now() - running.startedAt)}${asked}`))
    running = null
  }

  function startStep(step: Step) {
    endRunningStep()
    running = { step, startedAt: now(), asked: [] }
    log.info(line(`${step}: started ${services?.[step] ?? ''}`.trimEnd()))
  }

  function noteModelAsked(detail: string) {
    if (!running || running.step === 'transcribe') return
    const model = detail.match(MODEL_ASKED)?.[1]
    if (model && !running.asked.includes(model)) running.asked.push(model)
  }

  return {
    started(settings) {
      services = { transcribe: transcriptionService(settings.transcription), clean: llmServices(settings), summarize: llmServices(settings) }
      const cached = reused.length ? ` reused=${reused.join(',')}` : ''
      log.info(line(`processing started from=${STEPS.includes(from) ? from : '(unknown step)'}${cached}`))
    },
    watching: (report) => (step, detail) => {
      if (detail === undefined) startStep(step)
      else noteModelAsked(detail)
      report(step, detail)
    },
    finished() {
      endRunningStep()
      log.info(line(`processing finished in ${seconds(now() - startedAt)}`))
    },
    stopped(error, cancelled) {
      const where = running ? `${running.step}:` : 'processing'
      const after = seconds(now() - (running?.startedAt ?? startedAt))
      running = null
      if (cancelled) return log.info(line(`${where} cancelled after ${after}`))
      log.error(line(`${where} failed after ${after}`), error)
    },
  }
}

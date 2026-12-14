import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { createProcessingLog } from '../src/main/diagnostics/processing-log.ts'
import { completeWithFallback } from '../src/main/processing/llm.ts'
import { DEFAULT_SETTINGS, TRANSCRIPTION_PRESETS, fromPreset, llmFromPreset } from '../src/shared/presets.ts'
import type { Logger } from '../src/main/diagnostics/logger.ts'
import type { Settings, Step } from '../src/shared/types.ts'

const MEETING = '2026-11-30 14-02-11'

const cloudSettings = (): Settings => ({
  ...DEFAULT_SETTINGS,
  transcription: { ...fromPreset(TRANSCRIPTION_PRESETS, 'groq'), apiKey: 'gsk-transcription-secret' },
  llm: { ...llmFromPreset('gemini'), model: 'gemini-2.5-flash', apiKey: 'llm-secret' },
  llmFallbacks: [{ ...llmFromPreset('openai'), model: 'gpt-5.4-mini', apiKey: 'fallback-secret' }],
})

function processingLog(from: Step = 'transcribe') {
  const lines: string[] = []
  const errors: unknown[] = []
  const clock = { ms: 1_000_000 }
  const log: Logger = {
    info: (message) => void lines.push(`INFO ${message}`),
    warn: (message) => void lines.push(`WARN ${message}`),
    error(message, error) {
      lines.push(`ERROR ${message}`)
      errors.push(error)
    },
  }
  const sent: [step: Step, detail?: string][] = []
  const steps = createProcessingLog({ log, now: () => clock.ms, id: MEETING, from })
  const progress = steps.watching((step, detail) => void sent.push([step, detail]))
  const wait = (ms: number) => (clock.ms += ms)
  return { steps, progress, lines, errors, sent, wait }
}

test('a full run logs each step with its service, its model and how long it took', () => {
  const { steps, progress, lines, wait } = processingLog()

  steps.started(cloudSettings())
  progress('transcribe')
  progress('transcribe', 'Transcrevendo (nuvem) 1/2')
  wait(12_340)
  progress('clean')
  progress('clean', 'Revisando o texto 1/2 · gemini-2.5-flash')
  progress('clean', 'Revisando o texto 2/2 · gemini-2.5-flash')
  wait(4_000)
  progress('summarize')
  progress('summarize', 'Gerando o resumo · gemini-2.5-flash')
  wait(2_500)
  steps.finished()

  assert.deepEqual(lines, [
    `INFO meeting ${MEETING} processing started from=transcribe`,
    `INFO meeting ${MEETING} transcribe: started service=groq model=whisper-large-v3-turbo`,
    `INFO meeting ${MEETING} transcribe: finished in 12.3s`,
    `INFO meeting ${MEETING} clean: started service=gemini model=gemini-2.5-flash fallbacks=openai/gpt-5.4-mini`,
    `INFO meeting ${MEETING} clean: finished in 4.0s asked=gemini-2.5-flash`,
    `INFO meeting ${MEETING} summarize: started service=gemini model=gemini-2.5-flash fallbacks=openai/gpt-5.4-mini`,
    `INFO meeting ${MEETING} summarize: finished in 2.5s asked=gemini-2.5-flash`,
    `INFO meeting ${MEETING} processing finished in 18.8s`,
  ])
})

test('the window still gets every progress report, untouched', () => {
  const { steps, progress, sent } = processingLog()

  steps.started(cloudSettings())
  progress('transcribe')
  progress('transcribe', 'Detectando trechos de fala')

  assert.deepEqual(sent, [
    ['transcribe', undefined],
    ['transcribe', 'Detectando trechos de fala'],
  ])
})

test('the status text of a step, which names what the user is waiting for, is never logged', () => {
  const { steps, progress, lines } = processingLog()

  steps.started(cloudSettings())
  progress('transcribe')
  progress('transcribe', 'Baixando modelo encoder.int8.onnx: 40%')
  progress('transcribe', 'Transcrevendo (nuvem) 3/7')

  assert.equal(lines.join('\n').includes('Transcrevendo'), false)
  assert.equal(lines.join('\n').includes('Baixando'), false)
})

test('local transcription is logged with the local model in use', () => {
  const { steps, progress, lines } = processingLog()

  steps.started({ ...cloudSettings(), transcription: { ...fromPreset(TRANSCRIPTION_PRESETS, 'local'), localModel: 'whisper-small' } })
  progress('transcribe')

  assert.equal(lines.at(-1), `INFO meeting ${MEETING} transcribe: started service=local model=whisper-small`)
})

test('a run that resumes says which steps it reuses from the earlier run', () => {
  const { steps, lines } = processingLog('summarize')

  steps.started(cloudSettings())

  assert.deepEqual(lines, [`INFO meeting ${MEETING} processing started from=summarize reused=transcribe,clean`])
})

test('a step that fails is logged as an error with what was thrown and how long it ran', () => {
  const { steps, progress, lines, errors, wait } = processingLog('clean')
  const failure = new Error('gemini-2.5-flash: generativelanguage.googleapis.com respondeu HTTP 429: quota')

  steps.started(cloudSettings())
  progress('clean')
  progress('clean', 'Revisando o texto 1/9 · gemini-2.5-flash')
  progress('clean', 'Revisando o texto 1/9 · gpt-5.4-mini (fallback)')
  wait(31_000)
  steps.stopped(failure, false)

  assert.equal(lines.at(-1), `ERROR meeting ${MEETING} clean: failed after 31.0s`)
  assert.deepEqual(errors, [failure])
})

test('a cancelled run is logged as cancelled, not as an error', () => {
  const { steps, progress, lines, errors, wait } = processingLog()

  steps.started(cloudSettings())
  progress('transcribe')
  wait(3_200)
  steps.stopped(new DOMException('This operation was aborted', 'AbortError'), true)

  assert.equal(lines.at(-1), `INFO meeting ${MEETING} transcribe: cancelled after 3.2s`)
  assert.deepEqual(errors, [])
})

test('a failure before any step started, like settings that cannot be read, is logged too', () => {
  const { steps, lines, errors, wait } = processingLog()
  const failure = new SyntaxError('Unexpected token n in JSON')

  wait(100)
  steps.stopped(failure, false)

  assert.deepEqual(lines, [`ERROR meeting ${MEETING} processing failed after 0.1s`])
  assert.deepEqual(errors, [failure])
})

test('no API key of the settings reaches the log', () => {
  const { steps, progress, lines } = processingLog()

  steps.started(cloudSettings())
  for (const step of ['transcribe', 'clean', 'summarize'] as const) progress(step)
  steps.finished()

  assert.equal(/secret/.test(lines.join('\n')), false)
})

function chatApiFailingFor(brokenModel: string) {
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const { model } = JSON.parse(body) as { model: string }
      response.writeHead(model === brokenModel ? 500 : 200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(model === brokenModel ? { error: { message: 'overloaded' } } : { choices: [{ message: { content: 'ok' } }] }))
    })
  })
  return new Promise<{ url: string; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })),
  )
}

// The log learns which model was asked from the status text the fallback chain reports, so this pins that format.
test('the models the real fallback chain asks, main and reserve, are recognized from its status', async () => {
  const api = await chatApiFailingFor('gemini-2.5-flash')
  const { steps, progress, lines } = processingLog('clean')
  const service = { ...llmFromPreset('custom'), baseURL: api.url, apiKey: 'llm-secret' }
  const complete = completeWithFallback([
    { ...service, model: 'gemini-2.5-flash' },
    { ...service, model: 'gpt-5.4-mini' },
  ])

  try {
    steps.started(cloudSettings())
    progress('clean')
    await complete('system prompt', 'meeting text', 'Revisando o texto 1/1', (status) => progress('clean', status))
    steps.finished()
  } finally {
    api.close()
  }

  assert.equal(lines.at(-2), `INFO meeting ${MEETING} clean: finished in 0.0s asked=gemini-2.5-flash,gpt-5.4-mini (fallback)`)
})

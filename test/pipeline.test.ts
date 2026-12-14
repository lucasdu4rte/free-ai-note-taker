import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import sherpa from 'sherpa-onnx-node'
import { deleteLocalModel, downloadFile, ensureModels, localAsrFiles, localModelStatus } from '../src/main/processing/models.ts'
import { FILES, completedSteps, formatTime, isMeetingSummaryLanguage, processMeeting, summaryLanguageFor, testTranscription } from '../src/main/processing/pipeline.ts'
import { STEPS } from '../src/shared/notes.ts'
import { groupSegments, speechSegments, transcribeLocal } from '../src/main/processing/transcribe.ts'
import { chat, cleanTranscript, completeWithFallback, listModels, postJson, splitIntoBlocks, summarize, testLlm, withRequestLimits } from '../src/main/processing/llm.ts'
import { encodeWav, repairWavHeader, wavHeader } from '../src/main/processing/wav.ts'
import type { ChatMessage } from '../src/main/processing/llm.ts'
import type { LlmConfig, Settings, Step, TranscriptionConfig } from '../src/shared/types.ts'

const FIXTURE = path.join(import.meta.dirname, '..', 'src', 'main', 'processing', 'sample.wav')
// Set MODELS_DIR to the app's models folder to also run the local Parakeet test without re-downloading 650 MB.
const MODELS_DIR = process.env.MODELS_DIR ?? path.join(os.tmpdir(), 'free-ai-note-taker-models')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-'))

type FakeApi = http.Server & { url: string }

type Provider = TranscriptionConfig & LlmConfig

interface TextMessage {
  role: string
  content: string
}

interface ChatRequest {
  messages: TextMessage[]
  reasoning_effort?: string
}

interface ClaudeRequest {
  model: string
  system: string
  messages: TextMessage[]
  max_tokens: number
  output_config?: unknown
}

test('a recording cut short by a crash is readable after repairing its header', () => {
  const file = path.join(tmp(), FILES.audio)
  const samples = new Float32Array(16000).map((_, i) => Math.sin(i / 10) / 2)
  fs.writeFileSync(file, Buffer.concat([wavHeader(0), encodeWav(samples).subarray(44)]))

  repairWavHeader(file)

  const wave = sherpa.readWave(file)
  assert.equal(wave.sampleRate, 16000)
  assert.equal(wave.samples.length, samples.length)
  assert.ok(Math.abs(wave.samples[100] - samples[100]) < 1e-3)
})

test('speech segments are grouped into chunks no longer than the limit', () => {
  const second = (start: number) => ({ start, samples: new Float32Array(16000).fill(start) })
  const chunks = groupSegments([second(0), second(5), second(9), second(20)], 2)

  assert.deepEqual(
    chunks.map((c) => [c.start, c.samples.length]),
    [
      [0, 32000],
      [9, 32000],
    ],
  )
  assert.equal(chunks[0].samples[16000], 5)
})

test('long transcripts are split on line boundaries', () => {
  const blocks = splitIntoBlocks('aaaa\nbbbb\ncccc', 9)
  assert.deepEqual(blocks, ['aaaa\nbbbb', 'cccc'])
})

test('timestamps show hours only when needed', () => {
  assert.equal(formatTime(65.7), '01:05')
  assert.equal(formatTime(3725), '1:02:05')
})

test('rate-limited requests are retried', async () => {
  let calls = 0
  const server = await fakeApi((_req, res) => {
    if (++calls === 1) return res.writeHead(429, { 'retry-after': '0.1' }).end('{}')
    res.end(JSON.stringify({ ok: true }))
  })
  assert.deepEqual(await postJson(`${server.url}/x`, 'key', '{}'), { ok: true })
  assert.equal(calls, 2)
  server.close()
})

test('model downloads are retried when the server has a hiccup', async () => {
  let calls = 0
  const server = await fakeApi((_req, res) => {
    if (++calls === 1) return res.writeHead(504).end()
    res.end('model')
  })
  const file = path.join(tmp(), 'model.onnx')
  await downloadFile(`${server.url}/model.onnx`, file, () => {})
  assert.equal(fs.readFileSync(file, 'utf8'), 'model')
  assert.equal(calls, 2)
  server.close()
})

test('a missing model file is not retried', async () => {
  let calls = 0
  const server = await fakeApi((_req, res) => {
    calls++
    res.writeHead(404).end()
  })
  await assert.rejects(
    downloadFile(`${server.url}/x.onnx`, path.join(tmp(), 'x.onnx'), () => {}),
    /HTTP 404/,
  )
  assert.equal(calls, 1)
  server.close()
})

test('a cancelled model download stops at once and leaves no partial file', async () => {
  let calls = 0
  const server = await fakeApi((_req, res) => {
    calls++
    res.writeHead(200, { 'content-length': 10 })
    res.write('half')
  })
  const file = path.join(tmp(), 'model.onnx')
  const controller = new AbortController()
  const download = downloadFile(`${server.url}/model.onnx`, file, () => controller.abort(), controller.signal)
  await assert.rejects(download, { name: 'AbortError' })
  assert.equal(calls, 1)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [])
  server.closeAllConnections()
  server.close()
})

test('a local model counts as downloaded only with all of its files, and deleting it keeps the other models', () => {
  const dir = tmp()
  const files = (id: string) => Object.values(localAsrFiles(id)).map((url) => path.join(dir, path.basename(url)))
  for (const file of [...files('parakeet-v3'), ...files('whisper-small').slice(0, 2)]) fs.writeFileSync(file, 'x')

  assert.deepEqual(localModelStatus(dir), { 'parakeet-v3': true, 'whisper-turbo': false, 'whisper-small': false })

  deleteLocalModel(dir, 'parakeet-v3')

  assert.equal(localModelStatus(dir)['parakeet-v3'], false)
  assert.ok(fs.existsSync(path.join(dir, 'silero_vad.onnx')))
})

test('the connection test reports a rate limit at once instead of retrying', async () => {
  let calls = 0
  const server = await fakeApi((_req, res) => {
    calls++
    res.writeHead(429).end(JSON.stringify({ error: { message: 'quota exceeded' } }))
  })
  await assert.rejects(testLlm({ provider: 'custom', baseURL: server.url, model: 'm' } as LlmConfig), /HTTP 429: quota exceeded/)
  assert.equal(calls, 1)
  server.close()
})

test('a request that never answers gives up after its timeout', async () => {
  const server = await fakeApi(() => {})
  await assert.rejects(postJson(`${server.url}/x`, '', '{}', { timeoutMs: 100 }), /não respondeu em 0.1 s/)
  server.closeAllConnections()
  server.close()
})

test('a meeting goes from audio to transcript and summary with cloud providers', async () => {
  const requests: { url?: string; auth?: string; body: string }[] = []
  const server = await fakeApi(async (req, res) => {
    const body = await readBody(req)
    requests.push({ url: req.url, auth: req.headers.authorization, body })
    if (req.url === '/audio/transcriptions') return res.end(JSON.stringify({ text: 'bom dia pessoal' }))
    const { messages } = JSON.parse(body) as ChatRequest
    const isSummary = messages[0].content.includes('atas de reunião')
    res.end(JSON.stringify({ choices: [{ message: { content: isSummary ? '## Resumo\nReunião curta.' : messages[1].content.replace('bom dia pessoal', 'Bom dia, pessoal.') } }] }))
  })
  const dir = tmp()
  fs.copyFileSync(FIXTURE, path.join(dir, FILES.audio))
  const provider = { provider: 'custom', baseURL: server.url, apiKey: 'secret', model: 'm', mode: 'transcriptions' } as Provider

  const reportedSteps = new Set()
  await processMeeting(dir, { transcription: provider, llm: provider, llmFallbacks: [] } as unknown as Settings, MODELS_DIR, (step) => reportedSteps.add(step))

  assert.match(fs.readFileSync(path.join(dir, FILES.rawTranscript), 'utf8'), /^\[00:0\d\] bom dia pessoal$/)
  assert.match(fs.readFileSync(path.join(dir, FILES.transcript), 'utf8'), /^\[00:0\d\] Bom dia, pessoal\.$/)
  assert.equal(fs.readFileSync(path.join(dir, FILES.summary), 'utf8'), '## Resumo\nReunião curta.')
  assert.deepEqual(
    requests.map((r) => r.url),
    ['/audio/transcriptions', '/chat/completions', '/chat/completions'],
  )
  assert.ok(requests.every((r) => r.auth === 'Bearer secret'))
  assert.match(requests[0].body, /RIFF/)
  assert.deepEqual([...reportedSteps], STEPS)
  assert.deepEqual(completedSteps(dir), STEPS)
  server.close()
})

test('a failed step can be retried on its own', async () => {
  let summaryFails = true
  const calls: string[] = []
  const server = await fakeApi(async (req, res) => {
    const isSummary = (JSON.parse(await readBody(req)) as ChatRequest).messages[0].content.includes('atas de reunião')
    calls.push(isSummary ? 'summarize' : 'clean')
    if (isSummary && summaryFails) return res.writeHead(400).end(JSON.stringify({ error: { message: 'high demand' } }))
    res.end(JSON.stringify({ choices: [{ message: { content: isSummary ? '## Resumo\nNovo.' : '[00:01] Bom dia.' } }] }))
  })
  const dir = tmp()
  fs.writeFileSync(path.join(dir, FILES.rawTranscript), '[00:01] bom dia')
  const settings = { llm: { provider: 'custom', baseURL: server.url, model: 'm' }, llmFallbacks: [] } as unknown as Settings

  await assert.rejects(
    processMeeting(dir, settings, MODELS_DIR, () => {}, 'clean'),
    /HTTP 400: high demand/,
  )
  assert.deepEqual(completedSteps(dir), ['transcribe', 'clean'])

  summaryFails = false
  const reportedSteps = new Set()
  await processMeeting(dir, settings, MODELS_DIR, (step) => reportedSteps.add(step), 'summarize')

  assert.deepEqual(calls, ['clean', 'summarize', 'summarize'])
  assert.deepEqual([...reportedSteps], ['summarize'])
  assert.equal(fs.readFileSync(path.join(dir, FILES.summary), 'utf8'), '## Resumo\nNovo.')
  server.close()
})

test('cancelling stops a hanging AI request at once and keeps the earlier steps', async () => {
  const server = await fakeApi(() => {})
  const dir = tmp()
  fs.writeFileSync(path.join(dir, FILES.rawTranscript), '[00:01] bom dia')
  const settings = { llm: { provider: 'custom', baseURL: server.url, model: 'm', timeoutSeconds: '0' }, llmFallbacks: [] } as unknown as Settings
  const controller = new AbortController()

  const run = processMeeting(dir, settings, MODELS_DIR, (step) => step === 'clean' && setTimeout(() => controller.abort(), 50), 'clean', undefined, controller.signal)

  await assert.rejects(run, { name: 'AbortError' })
  assert.deepEqual(completedSteps(dir), ['transcribe'])
  server.closeAllConnections()
  server.close()
})

test('an unknown step is rejected', async () => {
  let calls = 0
  const server = await fakeApi((_req, res) => {
    calls++
    res.end('{}')
  })
  const provider = { provider: 'custom', baseURL: server.url, model: 'm' }

  await assert.rejects(
    processMeeting(tmp(), { transcription: provider, llm: provider } as unknown as Settings, MODELS_DIR, () => {}, 'x' as Step),
    /Etapa inválida: x/,
  )
  assert.equal(calls, 0)
  server.close()
})

test('the connection test transcribes the bundled sample and checks the AI', async () => {
  const server = await fakeApi(async (req, res) => {
    await readBody(req)
    if (req.url === '/audio/transcriptions') return res.end(JSON.stringify({ text: 'bom dia pessoal' }))
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))
  })
  const provider = { provider: 'custom', baseURL: server.url, apiKey: 'secret', model: 'm', mode: 'transcriptions' } as Provider

  assert.equal(await testTranscription(provider, MODELS_DIR), 'bom dia pessoal')
  assert.equal(await testLlm(provider), 'OK')
  server.close()
})

test('the chosen audio language goes to the transcription API and to audio sent to a chat model', async () => {
  const bodies: string[] = []
  const server = await fakeApi(async (req, res) => {
    bodies.push(await readBody(req))
    if (req.url === '/audio/transcriptions') return res.end(JSON.stringify({ text: 'good morning' }))
    res.end(JSON.stringify({ choices: [{ message: { content: 'good morning' } }] }))
  })
  const provider = { provider: 'custom', baseURL: server.url, apiKey: '', model: 'm', language: 'en' }

  await testTranscription({ ...provider, mode: 'transcriptions' }, MODELS_DIR)
  await testTranscription({ ...provider, mode: 'chat-audio' }, MODELS_DIR)
  await testTranscription({ ...provider, mode: 'transcriptions', language: '' }, MODELS_DIR)

  assert.match(bodies[0], /name="language"\r\n\r\nen\r\n/)
  assert.match((JSON.parse(bodies[1]) as { messages: { content: { text: string }[] }[] }).messages[0].content[0].text, /em inglês/)
  assert.doesNotMatch(bodies[2], /name="language"/)
  server.close()
})

test('the summary follows the meeting language, the settings, or the meeting own choice', async () => {
  const prompts: string[] = []
  const server = await fakeApi(async (req, res) => {
    prompts.push((JSON.parse(await readBody(req)) as ChatRequest).messages[0].content)
    res.end(JSON.stringify({ choices: [{ message: { content: '## Summary\nShort.' } }] }))
  })
  const provider = { provider: 'custom', baseURL: server.url, apiKey: '', model: 'm' }
  const dir = tmp()
  fs.writeFileSync(path.join(dir, FILES.transcript), '[00:01] good morning')
  const summaryPromptOf = async (settingsLanguage: string, meetingChoice: string | undefined) => {
    if (meetingChoice) fs.writeFileSync(path.join(dir, FILES.summaryLanguage), meetingChoice)
    else fs.rmSync(path.join(dir, FILES.summaryLanguage), { force: true })
    await processMeeting(dir, { transcription: provider, llm: provider, llmFallbacks: [], summaryLanguage: settingsLanguage } as unknown as Settings, MODELS_DIR, () => {}, 'summarize')
    return prompts.at(-1)!
  }

  assert.match(await summaryPromptOf('', undefined), /no idioma da reunião, inclusive os títulos/)
  assert.match(await summaryPromptOf('en', undefined), /em inglês, inclusive os títulos/)
  assert.match(await summaryPromptOf('en', 'es'), /em espanhol/)
  assert.match(await summaryPromptOf('en', 'auto'), /no idioma da reunião/)
  server.close()
})

test('a meeting choice of summary language is a language, auto or empty', () => {
  assert.equal(summaryLanguageFor('', 'de'), 'de')
  assert.equal(summaryLanguageFor('auto', 'de'), '')
  assert.equal(summaryLanguageFor('ja', 'de'), 'ja')
  assert.equal(summaryLanguageFor('klingon', ''), '')
  assert.ok(['', 'auto', 'pt'].every(isMeetingSummaryLanguage))
  assert.ok(!['klingon', 'auto ', undefined].some(isMeetingSummaryLanguage))
})

test('summaries can be written by Claude through the Anthropic API', async () => {
  let request!: { url?: string; headers: http.IncomingHttpHeaders; body: ClaudeRequest }
  const server = await fakeApi(async (req, res) => {
    request = { url: req.url, headers: req.headers, body: JSON.parse(await readBody(req)) as ClaudeRequest }
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify(
        claudeMessage([
          { type: 'thinking', thinking: '', signature: 's' },
          { type: 'text', text: '## Resumo\nOk.' },
        ]),
      ),
    )
  })
  const config = { provider: 'anthropic', baseURL: server.url, apiKey: 'sk-ant-test', model: 'claude-haiku-5-5' } as LlmConfig

  assert.equal(await summarize('[00:01] bom dia', completeWithFallback([config])), '## Resumo\nOk.')

  assert.equal(request.url, '/v1/messages')
  assert.ok([request.headers.authorization, request.headers['x-api-key']].some((h) => h?.includes('sk-ant-test')))
  assert.ok(request.headers['anthropic-version'])
  assert.equal(request.body.model, 'claude-haiku-5-5')
  assert.match(request.body.system, /atas de reunião/)
  assert.deepEqual(request.body.messages, [{ role: 'user', content: '[00:01] bom dia' }])
  server.close()
})

test('an Anthropic-compatible server gets the Messages API without Claude-only options', async () => {
  let request!: { url?: string; body: ClaudeRequest }
  const server = await fakeApi(async (req, res) => {
    request = { url: req.url, body: JSON.parse(await readBody(req)) as ClaudeRequest }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(claudeMessage([{ type: 'text', text: 'OK' }])))
  })
  const config = { provider: 'anthropic-compatible', baseURL: server.url, apiKey: 'k', model: 'deepseek-chat' } as LlmConfig

  assert.equal(await testLlm(config), 'OK')
  assert.equal(request.url, '/v1/messages')
  assert.equal(request.body.max_tokens, 8192)
  assert.equal(request.body.output_config, undefined)
  server.close()
})

test('a Claude refusal is reported instead of saved as a summary', async () => {
  const server = await fakeApi((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ ...claudeMessage([]), stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }))
  })
  const config = { provider: 'anthropic', baseURL: server.url, apiKey: 'k', model: 'claude-haiku-5-5' } as LlmConfig

  await assert.rejects(summarize('texto', completeWithFallback([config])), /recusou.*cyber/)
  server.close()
})

test('a failing service hands the rest of the meeting to the reserve', async () => {
  let primaryCalls = 0
  const primary = await fakeApi((_req, res) => {
    primaryCalls++
    res.writeHead(503).end(JSON.stringify({ error: { message: 'high demand' } }))
  })
  const reserve = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    res.end(JSON.stringify({ choices: [{ message: { content: messages[1].content.toUpperCase() } }] }))
  })
  const complete = completeWithFallback([
    { provider: 'custom', baseURL: primary.url, model: 'principal' },
    { provider: 'custom', baseURL: reserve.url, model: 'reserva' },
  ] as LlmConfig[])
  const statuses: string[] = []

  const twoBlocks = `${'a'.repeat(4000)}\n${'b'.repeat(4000)}`
  assert.equal(await cleanTranscript(twoBlocks, complete, (status) => statuses.push(status)), twoBlocks.toUpperCase())

  assert.equal(primaryCalls, 1)
  assert.deepEqual(statuses, ['Revisando o texto 1/2 · principal', 'Revisando o texto 1/2 · reserva (fallback)', 'Revisando o texto 2/2 · reserva (fallback)'])
  primary.close()
  reserve.close()
})

test('when every service fails the error names each one', async () => {
  const down = await fakeApi((_req, res) => res.writeHead(503).end(JSON.stringify({ error: { message: 'high demand' } })))
  const badKey = await fakeApi((_req, res) => res.writeHead(401).end(JSON.stringify({ error: { message: 'invalid key' } })))
  const complete = completeWithFallback(
    [
      { provider: 'custom', baseURL: down.url, model: 'principal' },
      { provider: 'custom', baseURL: badKey.url, model: 'reserva' },
    ] as LlmConfig[],
    { roundWaitMs: 1 },
  )

  await assert.rejects(summarize('texto', complete), /principal: .*HTTP 503: high demand · reserva: .*HTTP 401: invalid key/)
  down.close()
  badKey.close()
})

test('a service that only hiccuped is tried again when the reserves fail too', async () => {
  const calls: string[] = []
  const answer = (res: http.ServerResponse, content: string) => res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  const primary = await fakeApi(async (req, res) => {
    calls.push('principal')
    if (calls.filter((name) => name === 'principal').length === 1) return res.writeHead(503).end(JSON.stringify({ error: { message: 'high demand' } }))
    answer(res, (JSON.parse(await readBody(req)) as ChatRequest).messages[1].content.toUpperCase())
  })
  const noBalance = await fakeApi((_req, res) => {
    calls.push('reserva')
    res.writeHead(402).end(JSON.stringify({ error: { message: 'balance is empty' } }))
  })
  const complete = completeWithFallback(
    [
      { provider: 'custom', baseURL: primary.url, model: 'principal' },
      { provider: 'custom', baseURL: noBalance.url, model: 'reserva' },
    ] as LlmConfig[],
    { roundWaitMs: 1 },
  )

  const twoBlocks = `${'a'.repeat(4000)}\n${'b'.repeat(4000)}`
  assert.equal(await cleanTranscript(twoBlocks, complete, () => {}), twoBlocks.toUpperCase())

  assert.deepEqual(calls, ['principal', 'reserva', 'principal', 'principal'])
  primary.close()
  noBalance.close()
})

test('a review that failed halfway resumes from the blocks already reviewed', async () => {
  let failOnBlock = 'c'
  const reviewed: string[] = []
  const server = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    if (!messages[0].content.includes('transcrição automática')) return res.end(JSON.stringify({ choices: [{ message: { content: '## Resumo\nOk.' } }] }))
    const block = messages[1].content[0]
    if (block === failOnBlock) return res.writeHead(400).end(JSON.stringify({ error: { message: 'bad request' } }))
    reviewed.push(block)
    res.end(JSON.stringify({ choices: [{ message: { content: messages[1].content.toUpperCase() } }] }))
  })
  const dir = tmp()
  const rawTranscript = ['a', 'b', 'c'].map((letter) => letter.repeat(4000)).join('\n')
  fs.writeFileSync(path.join(dir, FILES.rawTranscript), rawTranscript)
  const settings = { llm: { provider: 'custom', baseURL: server.url, model: 'm' }, llmFallbacks: [] } as unknown as Settings

  await assert.rejects(
    processMeeting(dir, settings, MODELS_DIR, () => {}, 'clean'),
    /HTTP 400: bad request/,
  )
  assert.deepEqual(completedSteps(dir), ['transcribe'])

  failOnBlock = ''
  await processMeeting(dir, settings, MODELS_DIR, () => {}, 'clean')

  assert.deepEqual(reviewed, ['a', 'b', 'c'])
  assert.equal(fs.readFileSync(path.join(dir, FILES.transcript), 'utf8'), rawTranscript.toUpperCase())
  assert.equal(fs.existsSync(path.join(dir, FILES.cleanProgress)), false)
  server.close()
})

test('blocks reviewed for an older transcription are not reused', async () => {
  const reviewed: string[] = []
  const server = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    reviewed.push(messages[1].content)
    res.end(JSON.stringify({ choices: [{ message: { content: '[00:01] novo' } }] }))
  })
  const dir = tmp()
  fs.writeFileSync(path.join(dir, FILES.rawTranscript), '[00:01] bom dia')
  fs.writeFileSync(path.join(dir, FILES.cleanProgress), JSON.stringify({ source: 'outra transcrição', blocks: ['antigo'] }))
  const settings = { llm: { provider: 'custom', baseURL: server.url, model: 'm' }, llmFallbacks: [] } as unknown as Settings

  await processMeeting(dir, settings, MODELS_DIR, () => {}, 'clean')

  assert.equal(reviewed[0], '[00:01] bom dia')
  assert.equal(fs.readFileSync(path.join(dir, FILES.transcript), 'utf8'), '[00:01] novo')
  server.close()
})

test('the time limit setting becomes the request timeout, and Ilimitado sets none', () => {
  assert.equal(withRequestLimits({ timeoutSeconds: '30' } as LlmConfig, true).timeoutMs, 30_000)
  assert.equal(withRequestLimits({ timeoutSeconds: '0' } as LlmConfig, true).timeoutMs, undefined)
})

test('a service that does not answer in its time limit hands over to the reserve', async () => {
  const silent = await fakeApi(() => {})
  const slow = await fakeApi((_req, res) => setTimeout(() => res.end(JSON.stringify({ choices: [{ message: { content: 'devagar' } }] })), 200))
  const complete = completeWithFallback([
    { provider: 'custom', baseURL: silent.url, model: 'principal', timeoutSeconds: '0.1' },
    { provider: 'custom', baseURL: slow.url, model: 'reserva', timeoutSeconds: '0' },
  ] as LlmConfig[])

  assert.equal(await summarize('texto', complete), 'devagar')
  silent.closeAllConnections()
  silent.close()
  slow.close()
})

test('a long meeting is summarized in parts that are then joined', async () => {
  const requests: TextMessage[][] = []
  const isNotes = (messages: TextMessage[]) => messages[0].content.includes('parte da transcrição')
  const server = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    requests.push(messages)
    res.end(JSON.stringify({ choices: [{ message: { content: isNotes(messages) ? `notas ${requests.length}` : '## Resumo\nReunião longa.' } }] }))
  })
  const line = (i: number) => `[${formatTime(i * 10)}] ${'fala '.repeat(30)}`
  const transcript = Array.from({ length: 150 }, (_, i) => line(i)).join('\n')

  const summary = await summarize(transcript, completeWithFallback([{ provider: 'custom', baseURL: server.url, model: 'm' }] as LlmConfig[]))

  assert.equal(summary, '## Resumo\nReunião longa.')
  assert.equal(requests.length, 3)
  assert.equal(requests.filter(isNotes).length, 2)
  assert.equal(requests[2][1].content, 'notas 1\n\nnotas 2')
  server.close()
})

test('Gemini model discovery lists chat models across pages, newest first, and skips non-chat variants', async () => {
  const requests: { url?: string; key?: string | string[] }[] = []
  const server: FakeApi = await fakeApi((req, res) => {
    requests.push({ url: req.url, key: req.headers['x-goog-api-key'] })
    const url = new URL(req.url!, server.url)
    if (!url.searchParams.get('pageToken')) {
      res.end(
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
            { name: 'models/imagen-3.0-generate-002', supportedGenerationMethods: ['predict'] },
            { name: 'models/gemma-3-27b-it', supportedGenerationMethods: ['generateContent'] },
          ],
          nextPageToken: 'page-2',
        }),
      )
      return
    }
    res.end(
      JSON.stringify({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-2.5-flash-native-audio-preview', supportedGenerationMethods: ['bidiGenerateContent'] },
        ],
      }),
    )
  })

  const models = await listModels({ provider: 'gemini', baseURL: `${server.url}/v1beta/openai`, apiKey: 'goog-secret' })

  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-flash-latest'])
  assert.deepEqual(requests, [
    { url: '/v1beta/models?pageSize=1000', key: 'goog-secret' },
    { url: '/v1beta/models?pageSize=1000&pageToken=page-2', key: 'goog-secret' },
  ])
  server.close()
})

test('Gemini model discovery falls back to OpenAI /models on proxies and reports rejected keys directly', async () => {
  const proxy = await fakeApi((req, res) => {
    if (req.url!.startsWith('/v1beta/models')) return res.writeHead(404).end()
    assert.equal(req.headers.authorization, 'Bearer proxy-key')
    res.end(
      JSON.stringify({
        data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/gemini-3.8-flash' }, { id: 'models/text-embedding-004' }, { id: 'models/gemini-2.5-flash-preview-tts' }],
      }),
    )
  })
  let rejectedCalls = 0
  const rejected = await fakeApi((_req, res) => {
    rejectedCalls++
    res.writeHead(400).end(JSON.stringify({ error: { message: 'API key not valid' } }))
  })
  const ollama = await fakeApi((_req, res) => res.end(JSON.stringify({ data: [{ id: 'qwen3:8b' }, { id: 'gemma3:4b' }] })))

  assert.deepEqual(await listModels({ provider: 'gemini', baseURL: `${proxy.url}/v1beta/openai`, apiKey: 'proxy-key' }), ['gemini-3.8-flash', 'gemini-2.5-flash'])
  await assert.rejects(listModels({ provider: 'gemini', baseURL: `${rejected.url}/v1beta/openai`, apiKey: 'bad' }), /^Error: HTTP 400$/)
  assert.equal(rejectedCalls, 1)
  assert.deepEqual(await listModels({ provider: 'ollama', baseURL: `${ollama.url}/v1`, apiKey: '' }), ['gemma3:4b', 'qwen3:8b'])
  proxy.close()
  rejected.close()
  ollama.close()
})

test('Gemini model discovery works on the native baseURL without /openai', async () => {
  const server = await fakeApi((req, res) => {
    assert.equal(req.headers['x-goog-api-key'], 'goog-secret')
    res.end(
      JSON.stringify({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    )
  })

  assert.deepEqual(await listModels({ provider: 'gemini', baseURL: `${server.url}/v1beta`, apiKey: 'goog-secret' }), ['gemini-3.8-flash'])
  server.close()
})

test('Anthropic, OpenAI, Groq and compatible providers list task-appropriate models or report missing /models', async () => {
  const anthropic = await fakeApi((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        data: [
          { id: 'claude-sonnet-4-6', lifecycle: 'active' },
          { id: 'claude-haiku-5-5-20261001', lifecycle: 'active' },
          { id: 'claude-old', lifecycle: 'deprecated' },
          { id: 'claude-ancient', lifecycle: 'retired' },
        ],
        has_more: false,
      }),
    )
  })
  const openai = await fakeApi((_req, res) =>
    res.end(
      JSON.stringify({
        data: [
          { id: 'gpt-4o-mini', created: 100 },
          { id: 'gpt-5.4-mini', created: 300 },
          { id: 'o4-mini', created: 200 },
          { id: 'gpt-4o-mini-transcribe', created: 250 },
          { id: 'whisper-1', created: 50 },
          { id: 'text-embedding-3-small', created: 400 },
          { id: 'gpt-4o-realtime-preview', created: 350 },
        ],
      }),
    ),
  )
  const groq = await fakeApi((_req, res) =>
    res.end(
      JSON.stringify({
        data: [
          { id: 'llama-3.3-70b-versatile', created: 100, active: true },
          { id: 'openai/gpt-oss-120b', created: 200, active: true },
          { id: 'whisper-large-v3-turbo', created: 150, active: true },
          { id: 'llama-guard-3-8b', created: 300, active: true },
          { id: 'decommissioned-llm', created: 400, active: false },
        ],
      }),
    ),
  )
  const noModelsApi = await fakeApi((_req, res) => res.writeHead(404).end())

  assert.deepEqual(await listModels({ provider: 'anthropic', baseURL: anthropic.url, apiKey: 'sk-ant' }), ['claude-sonnet-4-6', 'claude-haiku-5-5-20261001'])
  assert.deepEqual(await listModels({ provider: 'openai', baseURL: openai.url, apiKey: 'sk', section: 'llm' }), ['gpt-5.4-mini', 'o4-mini', 'gpt-4o-mini'])
  assert.deepEqual(await listModels({ provider: 'openai', baseURL: openai.url, apiKey: 'sk', section: 'transcription' }), ['gpt-4o-mini-transcribe', 'whisper-1'])
  assert.deepEqual(await listModels({ provider: 'groq', baseURL: groq.url, apiKey: 'gsk', section: 'llm' }), ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'])
  assert.deepEqual(await listModels({ provider: 'groq', baseURL: groq.url, apiKey: 'gsk', section: 'transcription' }), ['whisper-large-v3-turbo'])
  await assert.rejects(listModels({ provider: 'custom', baseURL: noModelsApi.url, apiKey: '' }), /^Error: HTTP 404$/)
  await assert.rejects(listModels({ provider: 'anthropic-compatible', baseURL: noModelsApi.url, apiKey: 'k' }), /^Error: HTTP 404$/)
  anthropic.close()
  openai.close()
  groq.close()
  noModelsApi.close()
})

test('Gemini 2.5+ non-lite models cap reasoning_effort at low so long transcript blocks stay under the timeout', async () => {
  const bodies: ChatRequest[] = []
  const server = await fakeApi(async (req, res) => {
    bodies.push(JSON.parse(await readBody(req)) as ChatRequest)
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }))
  })
  const messages: ChatMessage[] = [{ role: 'user', content: 'oi' }]

  await chat({ provider: 'gemini', baseURL: server.url, apiKey: 'k', model: 'gemini-3.8-flash' }, messages)
  await chat({ provider: 'gemini', baseURL: server.url, apiKey: 'k', model: 'gemini-3.5-flash-lite' }, messages)
  await chat({ provider: 'gemini', baseURL: server.url, apiKey: 'k', model: 'gemini-2.0-flash' }, messages)
  await chat({ provider: 'openai', baseURL: server.url, apiKey: 'k', model: 'gpt-5.4-mini' }, messages)

  assert.equal(bodies[0].reasoning_effort, 'low')
  assert.equal(bodies[1].reasoning_effort, undefined)
  assert.equal(bodies[2].reasoning_effort, undefined)
  assert.equal(bodies[3].reasoning_effort, undefined)
  server.close()
})

function claudeMessage(content: object[]) {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content,
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 5 },
  }
}

const hasLocalModel = fs.existsSync(path.join(MODELS_DIR, 'encoder.int8.onnx'))

test('the local NVIDIA Parakeet model transcribes Portuguese', { skip: !hasLocalModel && 'set MODELS_DIR' }, async () => {
  const models = await ensureModels(MODELS_DIR, localAsrFiles('parakeet-v3'))
  const segments = await speechSegments(sherpa.readWave(FIXTURE).samples, models.vad)
  const lines = await transcribeLocal(segments, models, () => {})
  assert.match(
    lines
      .map((l) => l.text)
      .join(' ')
      .toLowerCase(),
    /bom dia.*reunião de planejamento/,
  )
})

async function fakeApi(handler: http.RequestListener): Promise<FakeApi> {
  const server = http.createServer(handler) as FakeApi
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  server.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return server
}

async function readBody(req: http.IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import sherpa from 'sherpa-onnx-node'
import { completeWithFallback, speakersInstruction, summarize, summaryPrompt } from '../src/main/processing/llm.ts'
import { FILES, formatTime, processMeeting, speakerLanguageFor, transcribe, transcriptText } from '../src/main/processing/pipeline.ts'
import { SAMPLE_RATE, encodeWav } from '../src/main/processing/wav.ts'
import { ACTIVITY_FRAME_SAMPLES, activityHeader, decodeActivityTrack, levelByte } from '../src/shared/activity-track.ts'
import { withSpeaker } from '../src/shared/speakers.ts'
import type { KnownVoice, MeetingVoiceprints } from '../src/main/processing/known-voices.ts'
import type { MeetingTranscriptionConfig, MeetingVoices, TranscribeAudio } from '../src/main/processing/pipeline.ts'
import type { TranscribedLine } from '../src/main/processing/transcribe.ts'
import type { LlmConfig, Settings } from '../src/shared/types.ts'

const FIXTURE = path.join(import.meta.dirname, '..', 'src', 'main', 'processing', 'sample.wav')
// Set MODELS_DIR to the app's models folder to also run the local Parakeet test without re-downloading 650 MB.
const MODELS_DIR = process.env.MODELS_DIR ?? path.join(os.tmpdir(), 'free-ai-note-taker-models')
const SPEAKERS = { me: 'Eu', others: 'Participantes' }
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-speakers-'))

type FakeApi = http.Server & { url: string }

interface ChatRequest {
  messages: { role: string; content: string }[]
}

const seconds = (duration: number) => new Float32Array(Math.round(duration * SAMPLE_RATE))
const voice = () => sherpa.readWave(FIXTURE).samples

function beep(duration: number) {
  const samples = seconds(duration)
  return samples.map((_, i) => 0.2 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE))
}

function oneAfterAnother(...parts: Float32Array[]) {
  const all = new Float32Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    all.set(part, offset)
    offset += part.length
  }
  return all
}

function frameLevel(samples: Float32Array, frame: number) {
  const heard = samples.subarray(frame * ACTIVITY_FRAME_SAMPLES, (frame + 1) * ACTIVITY_FRAME_SAMPLES)
  return levelByte(Math.sqrt(heard.reduce((sum, sample) => sum + sample * sample, 0) / ACTIVITY_FRAME_SAMPLES))
}

/** The activity track the recorder writes for these two sources: their levels, frame by frame, before they are mixed. */
function activityOf(mic: Float32Array, system: Float32Array) {
  const frames = Math.floor(Math.max(mic.length, system.length) / ACTIVITY_FRAME_SAMPLES)
  const levels = Array.from({ length: frames }, (_, frame) => [frameLevel(mic, frame), frameLevel(system, frame)])
  return Buffer.concat([activityHeader(), Uint8Array.from(levels.flat())])
}

/** A meeting folder with what a recording leaves in it: the two sources mixed in one file and, unless `tracked` is false, their activity track. */
function recordingOf(mic: Float32Array, system: Float32Array, tracked = true) {
  const dir = tmp()
  const mixed = new Float32Array(Math.max(mic.length, system.length))
  mixed.forEach((_, i) => (mixed[i] = (mic[i] ?? 0) + (system[i] ?? 0)))
  fs.writeFileSync(path.join(dir, FILES.audio), encodeWav(mixed))
  if (tracked) fs.writeFileSync(path.join(dir, FILES.speakerActivity), activityOf(mic, system))
  return dir
}

const cloudTranscription = (server: FakeApi): MeetingTranscriptionConfig => ({ provider: 'custom', baseURL: server.url, apiKey: '', model: 'm', mode: 'transcriptions', speakers: SPEAKERS })

test('each line of a transcript starts with who said it, when the activity track can tell', () => {
  const said = (start: number, end: number, text: string): TranscribedLine => ({ start, text, spans: [{ start, end }] })
  const lines = [said(0, 5, 'bom dia pessoal'), said(6, 11, 'bom dia tudo bem'), said(12, 13, 'hm'), said(14, 20, 'vamos começar')]
  const recorded = decodeActivityTrack(activityOf(oneAfterAnother(voice(), seconds(8), voice()), oneAfterAnother(seconds(6), voice())))

  assert.equal(transcriptText(lines, recorded, SPEAKERS), '[00:00] Eu: bom dia pessoal\n[00:06] Participantes: bom dia tudo bem\n[00:12] hm\n[00:14] Eu: vamos começar')
  assert.equal(transcriptText(lines, recorded, { me: 'Lucas', others: 'Others' }), '[00:00] Lucas: bom dia pessoal\n[00:06] Others: bom dia tudo bem\n[00:12] hm\n[00:14] Lucas: vamos começar')
})

test('without an activity track, without names or without spans the transcript is the one it always was', () => {
  const lines: TranscribedLine[] = [
    { start: 0, text: 'bom dia pessoal', spans: [{ start: 0, end: 5 }] },
    { start: 6, text: 'bom dia tudo bem', spans: [{ start: 6, end: 11 }] },
  ]
  const unlabelled = '[00:00] bom dia pessoal\n[00:06] bom dia tudo bem'
  const recorded = decodeActivityTrack(activityOf(voice(), oneAfterAnother(seconds(6), voice())))

  assert.equal(transcriptText(lines, undefined, SPEAKERS), unlabelled)
  assert.equal(transcriptText(lines, recorded), unlabelled)
  assert.equal(transcriptText(lines), unlabelled)
  assert.equal(
    transcriptText(
      lines.map(({ start, text }) => ({ start, text })),
      recorded,
      SPEAKERS,
    ),
    unlabelled,
  )
  assert.equal(transcriptText([], recorded, SPEAKERS), '')
})

test('transcribing hands over the known voices only when asked to recognize them, and keeps the voices it measured', async () => {
  const dir = tmp()
  const ana: KnownVoice = { name: 'Ana', prints: [[1, 0]] }
  const asked: MeetingTranscriptionConfig[] = []
  const kept: (MeetingVoiceprints | undefined)[] = []
  let measuredNow: MeetingVoiceprints | undefined = { p1: [0, 1] }
  const transcribeAudio: TranscribeAudio = async (_audioPath, config) => {
    asked.push(config)
    return { text: '[00:01] Ana: bom dia', speakers: { ...SPEAKERS, p1: 'Ana' }, ...(measuredNow && { voiceprints: measuredNow }) }
  }
  const settingsWith = (tellParticipantsApart: boolean, provider = 'local') =>
    ({ transcription: { provider }, llm: { provider: 'custom' }, llmFallbacks: [], tellParticipantsApart }) as unknown as Settings
  const transcribedWith = (settings: Settings, voices?: MeetingVoices) => processMeeting(dir, settings, MODELS_DIR, () => {}, 'transcribe', transcribeAudio, undefined, voices).catch(() => {})
  const keep = (voiceprints: MeetingVoiceprints | undefined) => kept.push(voiceprints)

  await transcribedWith(settingsWith(true), { known: [ana], keep })
  assert.deepEqual(asked.at(-1)?.knownVoices, [ana])
  assert.deepEqual(kept, [{ p1: [0, 1] }])

  // What was measured before is of participants that the new transcription may number differently.
  measuredNow = undefined
  await transcribedWith(settingsWith(true), { known: undefined, keep })
  assert.equal(asked.at(-1)?.knownVoices, undefined)
  assert.deepEqual(kept, [{ p1: [0, 1] }, undefined])

  await transcribedWith(settingsWith(false), { known: [ana], keep })
  assert.equal(asked.at(-1)?.knownVoices, undefined)

  await transcribedWith(settingsWith(true, 'groq'), { known: [ana], keep })
  assert.equal(asked.at(-1)?.knownVoices, undefined)

  await transcribedWith(settingsWith(true))
  assert.equal(asked.at(-1)?.knownVoices, undefined)
})

test('the names follow the language of the audio, then the language of the summary, then the language of the app', () => {
  assert.equal(speakerLanguageFor('en', 'es', 'pt-BR'), 'en')
  assert.equal(speakerLanguageFor('', 'es', 'pt-BR'), 'es')
  assert.equal(speakerLanguageFor(undefined, '', 'pt-BR'), 'pt')
  assert.equal(speakerLanguageFor('auto', '', 'en'), 'en')
})

test('transcribing a meeting asks for the names of its language and saves them only when a line got one', async () => {
  const dir = tmp()
  const asked: MeetingTranscriptionConfig[] = []
  let labelled = true
  const transcribeAudio: TranscribeAudio = async (_audioPath, config) => {
    asked.push(config)
    const text = `[00:01] ${withSpeaker('bom dia pessoal', labelled ? config.speakers?.me : undefined)}\n[00:05] ${withSpeaker('bom dia', labelled ? config.speakers?.others : undefined)}`
    return { text, ...(labelled && { speakers: config.speakers }) }
  }
  const server = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    res.end(JSON.stringify({ choices: [{ message: { content: messages[0].content.includes('atas de reunião') ? '## Resumo\nCurta.' : messages[1].content } }] }))
  })
  const llm = { provider: 'custom', baseURL: server.url, model: 'm' }
  const settingsWith = (language: string, summaryLanguage: string, userName: string) =>
    ({ transcription: { provider: 'local', language }, llm, llmFallbacks: [], summaryLanguage, userName }) as unknown as Settings
  const savedNames = () => fs.readFileSync(path.join(dir, FILES.speakers), 'utf8')
  const transcribed = async (settings: Settings) => {
    await processMeeting(dir, settings, MODELS_DIR, () => {}, 'transcribe', transcribeAudio)
    return fs.readFileSync(path.join(dir, FILES.rawTranscript), 'utf8')
  }

  assert.equal(await transcribed(settingsWith('', '', '')), '[00:01] Eu: bom dia pessoal\n[00:05] Participantes: bom dia')
  assert.deepEqual(JSON.parse(savedNames()), SPEAKERS)
  assert.equal(await transcribed(settingsWith('en', '', '  Lucas  Duarte ')), '[00:01] Lucas Duarte: bom dia pessoal\n[00:05] Others: bom dia')
  assert.deepEqual(JSON.parse(savedNames()), { me: 'Lucas Duarte', others: 'Others' })
  assert.deepEqual(asked.at(-1)?.speakers, { me: 'Lucas Duarte', others: 'Others' })
  assert.equal(asked.at(-1)?.participantsLanguage, 'en')
  assert.equal(asked.at(-1)?.provider, 'local')
  await transcribed({ ...settingsWith('en', '', ''), tellParticipantsApart: false })
  assert.equal(asked.at(-1)?.participantsLanguage, undefined)
  assert.equal((await transcribed(settingsWith('', 'es', 'Participantes'))).split('\n')[0], '[00:01] Yo: bom dia pessoal')

  labelled = false
  assert.equal(await transcribed(settingsWith('', '', 'Lucas')), '[00:01] bom dia pessoal\n[00:05] bom dia')
  assert.equal(fs.existsSync(path.join(dir, FILES.speakers)), false)
  server.close()
})

test('the review and the summary are told who is who with the names the transcript was written with', async () => {
  const dir = tmp()
  const raw = '[00:01] Lucas: bom dia pessoal eu eu mando a proposta\n[00:05] Participantes: combinado'
  fs.writeFileSync(path.join(dir, FILES.rawTranscript), raw)
  fs.writeFileSync(path.join(dir, FILES.speakers), JSON.stringify({ me: 'Lucas', others: 'Participantes' }))
  const prompts: { review: string[]; summary: string[] } = { review: [], summary: [] }
  let reviewDropsTheNames = true
  const server = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    const isSummary = messages[0].content.includes('atas de reunião')
    prompts[isSummary ? 'summary' : 'review'].push(messages[0].content)
    const reviewed = reviewDropsTheNames ? messages[1].content.replaceAll(/(Lucas|Participantes): /g, '') : messages[1].content.replace('eu eu', 'Eu')
    res.end(JSON.stringify({ choices: [{ message: { content: isSummary ? '## Resumo\nCurta.' : reviewed } }] }))
  })
  const settings = {
    transcription: { provider: 'local' },
    llm: { provider: 'custom', baseURL: server.url, model: 'm' },
    llmFallbacks: [],
    summaryLanguage: '',
    userName: 'Outro Nome',
  } as unknown as Settings
  const cleaned = async () => {
    await processMeeting(dir, settings, MODELS_DIR, () => {}, 'clean')
    return fs.readFileSync(path.join(dir, FILES.transcript), 'utf8')
  }

  assert.equal(await cleaned(), raw)
  assert.equal(prompts.review.length, 2)
  reviewDropsTheNames = false
  assert.equal(await cleaned(), raw.replace('eu eu', 'Eu'))
  assert.match(prompts.summary.at(-1) ?? '', /as linhas que começam com "Lucas:" são falas de Lucas, que gravou a reunião, e as que começam com "Participantes:" são das outras pessoas/)

  fs.rmSync(path.join(dir, FILES.speakers))
  await processMeeting(dir, settings, MODELS_DIR, () => {}, 'summarize')
  assert.doesNotMatch(prompts.summary.at(-1) ?? '', /as linhas que começam com/)
  server.close()
})

test('the summary prompt gains one sentence about the speakers, and none for a meeting that names nobody', () => {
  assert.equal(speakersInstruction(undefined), '')
  assert.match(
    speakersInstruction(SPEAKERS),
    /^\nNa transcrição, as linhas que começam com "Eu:" são falas de quem gravou a reunião e as que começam com "Participantes:" são das outras pessoas: [^.\n]+\.$/,
  )
  assert.match(speakersInstruction({ me: 'Me', others: 'Others' }), /"Me:" são falas de quem gravou a reunião/)
  assert.match(speakersInstruction({ me: 'Ana', others: 'Others' }), /"Ana:" são falas de Ana, que gravou a reunião,/)
})

test('the prompt names each participant told apart by voice as one person, and the group as whoever could not be told apart', () => {
  assert.equal(
    speakersInstruction({ me: 'Eu', others: 'Participantes', p2: 'Rui', p1: 'Participante 1' }),
    '\nNa transcrição, as linhas que começam com "Eu:" são falas de quem gravou a reunião e as que começam com "Participante 1:", "Rui:" são cada uma de uma pessoa diferente entre as outras, e as que começam com "Participantes:" são das outras pessoas que não deu para distinguir: use isso para atribuir cada tarefa e cada decisão a quem de fato a assumiu.',
  )
})

test('a long meeting tells who is who to each part it takes notes of, not to the request that joins the notes', async () => {
  const systems: string[] = []
  const server = await fakeApi(async (req, res) => {
    const { messages } = JSON.parse(await readBody(req)) as ChatRequest
    systems.push(messages[0].content)
    res.end(JSON.stringify({ choices: [{ message: { content: 'notas' } }] }))
  })
  const line = (i: number) => `[${formatTime(i * 10)}] ${i % 2 ? 'Eu' : 'Participantes'}: ${'fala '.repeat(30)}`
  const transcript = Array.from({ length: 150 }, (_, i) => line(i)).join('\n')
  const complete = completeWithFallback([{ provider: 'custom', baseURL: server.url, model: 'm' }] as LlmConfig[])

  await summarize(transcript, complete, undefined, '', { summary: summaryPrompt(''), notesGuidance: '', transcriptGuidance: speakersInstruction(SPEAKERS) })

  const toldWhoIsWho = systems.map((system) => system.includes('as linhas que começam com "Eu:"'))
  assert.ok(systems.length > 2)
  assert.deepEqual(toldWhoIsWho, [...systems.slice(1).map(() => true), false])
  server.close()
})

test('a recording transcribed in the cloud names the user when only the microphone spoke, and the others when it was the system audio', async () => {
  const server = await fakeApi((req, res) => {
    req.resume()
    res.end(JSON.stringify({ text: 'bom dia pessoal' }))
  })
  const afterwards = oneAfterAnother(seconds(8), beep(1), seconds(1))
  const transcribed = async (dir: string) => (await transcribe(path.join(dir, FILES.audio), cloudTranscription(server), MODELS_DIR, () => {})).text

  assert.match(await transcribed(recordingOf(voice(), afterwards)), /^\[00:0\d\] Eu: bom dia pessoal$/)
  assert.match(await transcribed(recordingOf(afterwards, voice())), /^\[00:0\d\] Participantes: bom dia pessoal$/)
  server.close()
})

test('a recording with no system audio, or with no activity track, is transcribed without names', async () => {
  const server = await fakeApi((req, res) => {
    req.resume()
    res.end(JSON.stringify({ text: 'bom dia pessoal' }))
  })
  const transcribed = async (dir: string) => (await transcribe(path.join(dir, FILES.audio), cloudTranscription(server), MODELS_DIR, () => {})).text
  const cutShort = recordingOf(voice(), oneAfterAnother(seconds(8), beep(1)))
  fs.writeFileSync(path.join(cutShort, FILES.speakerActivity), activityHeader().subarray(0, 3))

  assert.match(await transcribed(recordingOf(voice(), seconds(9))), /^\[00:0\d\] bom dia pessoal$/)
  assert.match(await transcribed(recordingOf(voice(), oneAfterAnother(seconds(8), beep(1)), false)), /^\[00:0\d\] bom dia pessoal$/)
  assert.match(await transcribed(cutShort), /^\[00:0\d\] bom dia pessoal$/)
  server.close()
})

const hasLocalModel = fs.existsSync(path.join(MODELS_DIR, 'encoder.int8.onnx'))

test('the local model transcribes a recording where the user speaks first and the others answer, naming each', { skip: !hasLocalModel && 'set MODELS_DIR' }, async () => {
  const mic = voice()
  const system = oneAfterAnother(seconds(8), voice(), seconds(1))
  const config: MeetingTranscriptionConfig = { provider: 'local', apiKey: '', localModel: 'parakeet-v3', speakers: SPEAKERS }

  const { text: transcript } = await transcribe(path.join(recordingOf(mic, system), FILES.audio), config, MODELS_DIR, () => {})

  const lines = transcript.split('\n')
  const firstOfTheOthers = lines.findIndex((line) => line.includes('] Participantes: '))
  assert.ok(firstOfTheOthers > 0, transcript)
  assert.ok(
    lines.slice(0, firstOfTheOthers).every((line) => /^\[00:0[0-6]\] Eu: /.test(line)),
    transcript,
  )
  assert.ok(
    lines.slice(firstOfTheOthers).every((line) => /^\[00:(0[89]|1\d)\] Participantes: /.test(line)),
    transcript,
  )
  assert.match(transcript.toLowerCase(), /eu: bom dia[\s\S]*participantes: bom dia/)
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

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { cleanTranscript } from '../src/main/processing/llm.ts'
import { FILES, processMeeting } from '../src/main/processing/pipeline.ts'
import { MIN_KEPT_TEXT_RATIO, isAcceptableReview } from '../src/main/processing/review-check.ts'
import type { Complete, ReviewedBlocks } from '../src/main/processing/llm.ts'
import type { Settings } from '../src/shared/types.ts'

const RAW = ['[00:01] é então bom dia pessoal vamos vamos começar', '[00:09] o orçamento do trimestre foi foi aprovado ontem', '[1:02:30] tá então a ana manda a proposta até sexta'].join('\n')
const REVIEWED = ['[00:01] Bom dia, pessoal. Vamos começar.', '[00:09] O orçamento do trimestre foi aprovado ontem.', '[1:02:30] Então a Ana manda a proposta até sexta.'].join('\n')

const SPEAKERS = { me: 'Eu', others: 'Participantes' }
const SPOKEN_RAW = [
  '[00:01] Eu: é então bom dia pessoal vamos vamos começar',
  '[00:09] Participantes: bom dia o orçamento foi foi aprovado ontem',
  '[00:15] hum',
  '[00:20] Eu: ótimo então eu mando a proposta até sexta',
].join('\n')
const SPOKEN_REVIEWED = [
  '[00:01] Eu: Bom dia, pessoal. Vamos começar.',
  '[00:09] Participantes: Bom dia. O orçamento foi aprovado ontem.',
  '[00:15] Hum.',
  '[00:20] Eu: Ótimo, então eu mando a proposta até sexta.',
].join('\n')

const line = (second: number, text: string) => `[00:${String(second).padStart(2, '0')}] ${text}`
// 37 lines of 105 characters: one more line would pass the 4000 characters of a review block.
const longBlock = (letter: string) => Array.from({ length: 37 }, (_, i) => line(i, `${letter} `.repeat(49).trim())).join('\n')
const tidy = (block: string) => block.replaceAll(' a', ' A').replaceAll(' b', ' B').replaceAll(' c', ' C')

/** Answers each request with the next reply in line, and records what it was asked. */
function fakeComplete(replies: (string | ((block: string) => string))[]) {
  const asked: { system: string; block: string; label: string }[] = []
  const complete: Complete = async (system, block, label, onStatus) => {
    asked.push({ system, block, label })
    onStatus?.(label)
    const reply = replies[Math.min(asked.length, replies.length) - 1]
    return typeof reply === 'string' ? reply : reply(block)
  }
  return { asked, complete }
}

test('a review that keeps every time mark and trims only filler is accepted', () => {
  assert.equal(isAcceptableReview(RAW, REVIEWED), true)
  assert.equal(isAcceptableReview(RAW, `\n${REVIEWED.replaceAll('\n', '\n\n')}\n`), true)
  assert.equal(isAcceptableReview(RAW, RAW), true)
})

test('a review that loses its last lines, or rewrites, reorders or adds a time mark is refused', () => {
  const [first, second, third] = REVIEWED.split('\n')

  assert.equal(isAcceptableReview(RAW, [first, second].join('\n')), false)
  assert.equal(isAcceptableReview(RAW, [second, third].join('\n')), false)
  assert.equal(isAcceptableReview(RAW, [first, second, third.replace('[1:02:30]', '[62:30]')].join('\n')), false)
  assert.equal(isAcceptableReview(RAW, [second, first, third].join('\n')), false)
  assert.equal(isAcceptableReview(RAW, [first, second, third, '[1:02:40] Obrigado a todos.'].join('\n')), false)
  assert.equal(isAcceptableReview(RAW, REVIEWED.replaceAll(/\[([\d:]+)\]/g, '$1 -')), false)
})

test('a review that keeps who said each line is accepted', () => {
  assert.equal(isAcceptableReview(SPOKEN_RAW, SPOKEN_REVIEWED, SPEAKERS), true)
  assert.equal(isAcceptableReview(SPOKEN_RAW, SPOKEN_RAW, SPEAKERS), true)
})

test('a review that drops, swaps, rewrites or makes up a speaker is refused', () => {
  const [first, second, third, fourth] = SPOKEN_REVIEWED.split('\n')
  const reviewedWith = (...lines: string[]) => isAcceptableReview(SPOKEN_RAW, lines.join('\n'), SPEAKERS)

  assert.equal(reviewedWith(first, second.replace('Participantes: ', ''), third, fourth), false)
  assert.equal(reviewedWith(first.replace('Eu: ', ''), second, third, fourth), false)
  assert.equal(reviewedWith(first, second.replace('Participantes:', 'Eu:'), third, fourth), false)
  assert.equal(reviewedWith(first.replace('Eu:', 'Participantes:'), second, third, fourth), false)
  assert.equal(reviewedWith(first.replace('Eu:', 'Lucas:'), second, third, fourth), false)
  assert.equal(reviewedWith(first.replace('Eu:', '**Eu:**'), second, third, fourth), false)
  assert.equal(reviewedWith(first, second, third.replace('] ', '] Participantes: '), fourth), false)
  assert.equal(reviewedWith(first, second, third, fourth.replace('Eu:', 'Participantes:')), false)
})

test('two people speaking in the same second keep their own lines', () => {
  const raw = ['[00:05] Eu: então fechamos assim', '[00:05] Participantes: fechado pode mandar', '[00:09] Eu: mando hoje ainda'].join('\n')
  const [mine, theirs, last] = ['[00:05] Eu: Então fechamos assim.', '[00:05] Participantes: Fechado, pode mandar.', '[00:09] Eu: Mando hoje ainda.']

  assert.equal(isAcceptableReview(raw, [mine, theirs, last].join('\n'), SPEAKERS), true)
  assert.equal(isAcceptableReview(raw, [theirs, mine, last].join('\n'), SPEAKERS), false)
  assert.equal(isAcceptableReview(raw, [mine, mine, last].join('\n'), SPEAKERS), false)
})

test('a meeting that names nobody is reviewed as before, even when a line starts like a name', () => {
  const raw = ['[00:01] eu: acho que sim', '[00:09] resumindo: o orçamento foi aprovado ontem'].join('\n')
  const reviewed = ['[00:01] Acho que sim.', '[00:09] Resumindo, o orçamento foi aprovado ontem.'].join('\n')

  assert.equal(isAcceptableReview(raw, reviewed), true)
  assert.equal(isAcceptableReview(SPOKEN_RAW, SPOKEN_REVIEWED.replaceAll(/(Eu|Participantes): /g, '')), true)
  assert.equal(isAcceptableReview(SPOKEN_RAW, SPOKEN_REVIEWED.replaceAll(/(Eu|Participantes): /g, ''), SPEAKERS), false)
})

test('the names are the ones saved with the meeting, whatever they are', () => {
  const named = { me: 'Lucas', others: 'Participantes' }
  const raw = SPOKEN_RAW.replaceAll('Eu:', 'Lucas:')
  const reviewed = SPOKEN_REVIEWED.replaceAll('Eu:', 'Lucas:')

  assert.equal(isAcceptableReview(raw, reviewed, named), true)
  assert.equal(isAcceptableReview(raw, SPOKEN_REVIEWED, named), false)
})

test('a review may drop a filler line or join a line to the one before it, but not one line in three', () => {
  const raw = Array.from({ length: 10 }, (_, i) => line(i, i === 4 ? 'é... uhum' : 'o orçamento do trimestre foi aprovado ontem')).join('\n')
  const reviewed = raw.replaceAll('o orçamento', 'O orçamento').split('\n')
  const without = (...dropped: number[]) => reviewed.filter((_, i) => !dropped.includes(i)).join('\n')
  const [first, second, third] = REVIEWED.split('\n')

  assert.equal(isAcceptableReview(raw, without(4)), true)
  assert.equal(isAcceptableReview(raw, without(4, 6)), true)
  assert.equal(isAcceptableReview(raw, without(2, 4, 6)), false)
  assert.equal(isAcceptableReview(RAW, [`${first} ${second}`, third].join('\n')), false)
})

test('a comment before the reviewed transcript is refused', () => {
  assert.equal(isAcceptableReview(RAW, `Claro! Segue o texto corrigido:\n${REVIEWED}`), false)
})

test('a comment in place of the transcript is refused', () => {
  assert.equal(isAcceptableReview(RAW, 'Claro! Segue o texto corrigido da reunião, com a pontuação ajustada e sem os vícios de linguagem.'), false)
  assert.equal(isAcceptableReview(RAW, ''), false)
})

test('a review that keeps the marks but loses more than half of the text is refused', () => {
  const summarized = ['[00:01] Abertura.', '[00:09] Orçamento aprovado.', '[1:02:30] Ana envia proposta.'].join('\n')
  const rawChars = 'x'.repeat(100)

  assert.equal(isAcceptableReview(RAW, summarized), false)
  assert.equal(isAcceptableReview(`[00:01] ${rawChars}`, `[00:01] ${'x'.repeat(100 * MIN_KEPT_TEXT_RATIO)}`), true)
  assert.equal(isAcceptableReview(`[00:01] ${rawChars}`, `[00:01] ${'x'.repeat(100 * MIN_KEPT_TEXT_RATIO - 1)}`), false)
})

test('a transcript without time marks is judged by its length alone', () => {
  assert.equal(isAcceptableReview('bom dia pessoal', 'Bom dia, pessoal.'), true)
  assert.equal(isAcceptableReview('bom dia pessoal vamos começar pelo orçamento', 'ok'), false)
  assert.equal(isAcceptableReview('bom dia pessoal', '[00:00] Bom dia, pessoal.'), false)
})

test('a block reviewed well the first time is asked for once', async () => {
  const { asked, complete } = fakeComplete([REVIEWED])
  const statuses: string[] = []

  const transcript = await cleanTranscript(RAW, complete, (status) => statuses.push(status))

  assert.equal(transcript, REVIEWED)
  assert.equal(asked.length, 1)
  assert.deepEqual(statuses, ['Revisando o texto 1/1'])
})

test('a block whose review loses a speaker is asked for again and, refused twice, stays as the raw text', async () => {
  const withoutSpeakers = SPOKEN_REVIEWED.replaceAll(/(Eu|Participantes): /g, '')
  const secondTry = fakeComplete([withoutSpeakers, SPOKEN_REVIEWED])
  const neverRight = fakeComplete([withoutSpeakers])
  const unnamed = fakeComplete([withoutSpeakers])

  assert.equal(await cleanTranscript(SPOKEN_RAW, secondTry.complete, () => {}, undefined, SPEAKERS), SPOKEN_REVIEWED)
  assert.equal(secondTry.asked.length, 2)
  assert.equal(await cleanTranscript(SPOKEN_RAW, neverRight.complete, () => {}, undefined, SPEAKERS), SPOKEN_RAW)
  assert.equal(await cleanTranscript(SPOKEN_RAW, unnamed.complete), withoutSpeakers)
  assert.match(secondTry.asked[0].system, /mantenha essa identificação exatamente como está/)
})

test('a block that comes back cut short is asked for again, and the second answer is used when it is whole', async () => {
  const { asked, complete } = fakeComplete([REVIEWED.split('\n')[0], REVIEWED])
  const statuses: string[] = []

  const transcript = await cleanTranscript(RAW, complete, (status) => statuses.push(status))

  assert.equal(transcript, REVIEWED)
  assert.deepEqual(
    asked.map(({ block }) => block),
    [RAW, RAW],
  )
  assert.notEqual(asked[1].system, asked[0].system)
  assert.deepEqual(statuses, ['Revisando o texto 1/1', 'Revisando de novo o texto 1/1'])
})

test('a block refused twice stays as the raw text, the rest is still reviewed and the status says so', async () => {
  const raw = [longBlock('a'), longBlock('b'), longBlock('c')].join('\n')
  const cutShort = (block: string) => tidy(block).split('\n').slice(0, 10).join('\n')
  const { asked, complete } = fakeComplete([tidy, cutShort, cutShort, tidy])
  const statuses: string[] = []
  const stored: { blocks: string[]; unrevised: number[] }[] = []
  const progress: ReviewedBlocks = { blocks: [], store: (blocks, unrevised) => stored.push({ blocks: [...blocks], unrevised: [...unrevised] }) }

  const transcript = await cleanTranscript(raw, complete, (status) => statuses.push(status), progress)

  assert.equal(transcript, [tidy(longBlock('a')), longBlock('b'), tidy(longBlock('c'))].join('\n'))
  assert.equal(asked.length, 4)
  assert.deepEqual(statuses, ['Revisando o texto 1/3', 'Revisando o texto 2/3', 'Revisando de novo o texto 2/3', 'Revisando o texto 3/3 · 1 trecho ficou sem revisão', '1 trecho ficou sem revisão'])
  assert.deepEqual(
    stored.map(({ unrevised }) => unrevised),
    [[], [1], [1]],
  )
  assert.equal(stored[1].blocks[1], longBlock('b'))
})

test('a resumed review does not ask again for the blocks it already has, kept raw or not', async () => {
  const raw = [longBlock('a'), longBlock('b'), longBlock('c')].join('\n')
  const { asked, complete } = fakeComplete([tidy])
  const statuses: string[] = []
  const progress: ReviewedBlocks = { blocks: [tidy(longBlock('a')), longBlock('b')], unrevised: [1], store: () => {} }

  const transcript = await cleanTranscript(raw, complete, (status) => statuses.push(status), progress)

  assert.equal(transcript, [tidy(longBlock('a')), longBlock('b'), tidy(longBlock('c'))].join('\n'))
  assert.deepEqual(
    asked.map(({ block }) => block),
    [longBlock('c')],
  )
  assert.deepEqual(statuses, ['Revisando o texto 3/3 · 1 trecho ficou sem revisão', '1 trecho ficou sem revisão'])
})

test('cancelling during the second try of a block stops the review and keeps the blocks already stored', async () => {
  const raw = [longBlock('a'), longBlock('b')].join('\n')
  const controller = new AbortController()
  const stored: string[][] = []
  let requests = 0
  const complete: Complete = async (_system, block) => {
    requests++
    if (requests === 3) controller.abort()
    controller.signal.throwIfAborted()
    return requests === 1 ? tidy(block) : 'Desculpe, não consigo ajudar com isso.'
  }

  const run = cleanTranscript(raw, complete, () => {}, { blocks: [], store: (blocks) => stored.push([...blocks]) })

  await assert.rejects(run, { name: 'AbortError' })
  assert.deepEqual(stored, [[tidy(longBlock('a'))]])
})

test('a service failure during a block is not mistaken for a bad review', async () => {
  const complete: Complete = async () => {
    throw new Error('principal: api.example.com respondeu HTTP 503: high demand')
  }

  await assert.rejects(cleanTranscript(RAW, complete), /HTTP 503: high demand/)
})

test('a meeting whose review is refused keeps the raw transcript on disk and still gets its summary', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-review-'))
  fs.writeFileSync(path.join(dir, FILES.rawTranscript), RAW)
  const requests: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const { messages } = JSON.parse(body) as { messages: { content: string }[] }
      const isSummary = messages[0].content.includes('atas de reunião')
      requests.push(isSummary ? `summarize: ${messages[1].content}` : 'clean')
      res.end(JSON.stringify({ choices: [{ message: { content: isSummary ? '## Resumo\nOrçamento aprovado.' : 'O orçamento foi aprovado.' } }] }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const settings = { llm: { provider: 'custom', baseURL: `http://127.0.0.1:${port}`, model: 'm' }, llmFallbacks: [] } as unknown as Settings
  const details: string[] = []

  await processMeeting(dir, settings, os.tmpdir(), (_step, detail) => detail && details.push(detail), 'clean')

  assert.equal(fs.readFileSync(path.join(dir, FILES.transcript), 'utf8'), RAW)
  assert.deepEqual(requests, ['clean', 'clean', `summarize: ${RAW}`])
  assert.ok(details.includes('1 trecho ficou sem revisão'))
  assert.equal(fs.existsSync(path.join(dir, FILES.cleanProgress)), false)
  server.close()
})

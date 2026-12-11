import assert from 'node:assert/strict'
import { test } from 'node:test'
import { excerptAround, foldText, latestOnly, matchRanges } from '../src/shared/search.ts'

const marked = (text: string, query: string) => matchRanges(text, query).map(({ start, end }) => text.slice(start, end))

test('folding ignores case and accents, so "orcamento" finds "Orçamento"', () => {
  assert.equal(foldText('Orçamento APROVADO, João'), 'orcamento aprovado, joao')
  assert.equal(foldText('orçamento'), 'orcamento')
  assert.equal(foldText('ΟΔΟΣ'), foldText('οδοσ'))
})

test('matches point at the original text, accents and all', () => {
  assert.deepEqual(marked('O Orçamento foi aprovado; orçamento fechado.', 'orcamento'), ['Orçamento', 'orçamento'])
  assert.deepEqual(marked('Reunião de revisão', 'REVISAO'), ['revisão'])
  assert.deepEqual(marked('orçamento aprovado', 'orçamento'), ['orçamento'])
  assert.deepEqual(marked('Vamos falar do contrato', '  contrato '), ['contrato'])
})

test('nothing matches an empty search or a text without the words', () => {
  assert.deepEqual(matchRanges('Bom dia', ''), [])
  assert.deepEqual(matchRanges('Bom dia', '   '), [])
  assert.deepEqual(matchRanges('Bom dia', 'contrato'), [])
})

test('a long line is cut around the first match so the match stays visible', () => {
  const line = `${'antes '.repeat(40)}o orçamento foi aprovado${' depois'.repeat(40)}`
  const excerpt = excerptAround(line, 'orcamento', 20)

  assert.equal(excerpt, '…antes antes antes o orçamento foi aprovado depois…')
  assert.deepEqual(marked(excerpt, 'orcamento'), ['orçamento'])
})

test('a short line, or one without the match, is kept whole from its start', () => {
  assert.equal(excerptAround('O orçamento foi aprovado.', 'orcamento', 20), 'O orçamento foi aprovado.')
  assert.equal(excerptAround('Bom dia a todos, vamos começar a reunião agora mesmo', 'contrato', 18), 'Bom dia a todos,…')
  assert.equal(excerptAround(`${'x'.repeat(50)}orçamento${'y'.repeat(50)}`, 'orcamento', 5), '…xxxxxorçamentoyyyyy…')
})

test('only the answer to the latest question is delivered, even when an older one arrives later', async () => {
  const pending = new Map<string, (answer: string) => void>()
  const delivered: string[] = []
  const search = latestOnly(
    (query: string) => new Promise<string>((resolve) => pending.set(query, resolve)),
    (query, answer) => delivered.push(`${query}=${answer}`),
  )

  const older = search.ask('orc')
  const newer = search.ask('orcamento')
  pending.get('orcamento')?.('2 reuniões')
  await newer
  pending.get('orc')?.('9 reuniões')
  await older

  assert.deepEqual(delivered, ['orcamento=2 reuniões'])
})

test('a cancelled question delivers nothing, and a failure of an older one is dropped too', async () => {
  const pending = new Map<string, { resolve: (answer: string) => void; reject: (error: Error) => void }>()
  const delivered: string[] = []
  const search = latestOnly(
    (query: string) => new Promise<string>((resolve, reject) => pending.set(query, { resolve, reject })),
    (query, answer) => delivered.push(`${query}=${answer}`),
  )

  const cancelled = search.ask('contrato')
  search.cancel()
  pending.get('contrato')?.resolve('1 reunião')
  await cancelled

  const failedOlder = search.ask('a')
  const newer = search.ask('ab')
  pending.get('a')?.reject(new Error('disk error'))
  await failedOlder
  pending.get('ab')?.resolve('ok')
  await newer

  assert.deepEqual(delivered, ['ab=ok'])
  await assert.rejects(async () => {
    const latest = search.ask('abc')
    pending.get('abc')?.reject(new Error('disk error'))
    await latest
  }, /disk error/)
})

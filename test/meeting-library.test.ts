import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createMeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import { setLocale } from '../src/shared/i18n.ts'

setLocale('pt-BR')

const BUDGET = '2026-11-10 14-30-00'
const HIRING = '2026-11-12 16-00-00'
const RECORDING = '2026-11-13 09-00-00'

function writeMeeting(dir: string, id: string, files: Record<string, string>) {
  fs.mkdirSync(path.join(dir, id))
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, id, name), text)
}

function notesFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-library-'))
  writeMeeting(dir, BUDGET, {
    'resumo.md': '# Orçamento do trimestre\n\n## Decisões\n- Orçamento aprovado sem cortes\n',
    'transcricao.md': '[00:01] Bom dia\n\n[00:05] Vamos falar do orçamento\n[00:09] A Ação começa em março',
  })
  writeMeeting(dir, HIRING, {
    'titulo.txt': 'Contratações',
    'transcricao-bruta.md': '[00:02] Precisamos de mais uma pessoa\n[00:07] O orcamento cobre a vaga',
  })
  writeMeeting(dir, RECORDING, { 'transcricao.md': '[00:01] O orçamento ainda está sendo gravado' })
  return dir
}

const library = () => createMeetingLibrary(notesFixture, { hiddenIds: () => [RECORDING] })

test('a search without accents finds the accented words, and the other way round', () => {
  const found = library().search('orcamento')

  assert.deepEqual(
    found.map(({ id }) => id),
    [HIRING, BUDGET],
  )
  assert.deepEqual(found[1]?.matches, ['Orçamento do trimestre', '# Orçamento do trimestre', '- Orçamento aprovado sem cortes', '[00:05] Vamos falar do orçamento'])
  assert.deepEqual(library().search('ORÇAMENTO')[0]?.matches, ['[00:07] O orcamento cobre a vaga'])
  assert.deepEqual(library().search('acao')[0]?.matches, ['[00:09] A Ação começa em março'])
})

test('each matching line says where it came from and which line of the file it is', () => {
  const [hiring, budget] = library().searchLines('orçamento')

  assert.deepEqual(budget, {
    id: BUDGET,
    title: 'Orçamento do trimestre',
    hits: [
      { source: 'title', line: 0, text: 'Orçamento do trimestre' },
      { source: 'summary', line: 0, text: '# Orçamento do trimestre' },
      { source: 'summary', line: 3, text: '- Orçamento aprovado sem cortes' },
      { source: 'transcript', line: 2, text: '[00:05] Vamos falar do orçamento' },
    ],
  })
  assert.deepEqual(hiring?.hits, [{ source: 'transcript', line: 1, text: '[00:07] O orcamento cobre a vaga' }])
})

test('a renamed meeting is found by the name the user gave it', () => {
  assert.deepEqual(library().searchLines('contratacoes'), [{ id: HIRING, title: 'Contratações', hits: [{ source: 'title', line: 0, text: 'Contratações' }] }])
})

test('the meeting being recorded stays out of the search', () => {
  assert.equal(
    library()
      .searchLines('gravado')
      .some(({ id }) => id === RECORDING),
    false,
  )
  assert.equal(createMeetingLibrary(notesFixture).searchLines('gravado')[0]?.id, RECORDING)
})

test('a meeting shows at most its first five matching lines, and nothing is searched for an empty text', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-library-'))
  writeMeeting(dir, BUDGET, { 'transcricao.md': Array.from({ length: 8 }, (_, i) => `[00:0${i}] prazo ${i}`).join('\n') })
  const many = createMeetingLibrary(() => dir)

  assert.deepEqual(
    many.searchLines('prazo')[0]?.hits.map(({ line }) => line),
    [0, 1, 2, 3, 4],
  )
  assert.deepEqual(many.searchLines('nada disso'), [])
  assert.throws(() => many.searchLines('   '), /Informe o que buscar/)
})

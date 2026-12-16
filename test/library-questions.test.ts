import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { addLibraryQuestion, clearLibraryQuestions, readLibraryQuestions } from '../src/main/meetings/library-questions.ts'
import { LIBRARY_SUGGESTED_QUESTIONS, MAX_LIBRARY_QUESTIONS, citedAs, isLibraryQuestion, replaceSourceMarks, rewriteSourceMarks, splitSourceMarks } from '../src/shared/library-questions.ts'
import { MESSAGES } from '../src/shared/messages.ts'
import type { LibraryQuestion, QuestionSource } from '../src/shared/types.ts'

const questionsFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-lib-questions-')), 'questions.json')

const SOURCES: QuestionSource[] = [
  { ref: 1, id: '2026-11-10 14-30-00', title: 'Planejamento Q4' },
  { ref: 2, id: '2026-11-12 09-00-00', title: 'Revisão de contrato' },
]

const exchange = (n: number): LibraryQuestion => ({
  question: `Pergunta ${n}?`,
  answer: `Resposta ${n} [R1 00:12].`,
  sources: SOURCES,
  askedAt: `2026-11-14T10:${String(n % 60).padStart(2, '0')}:00.000Z`,
})

test('questions across meetings are kept oldest first, read back and capped to the latest limit', () => {
  const file = questionsFile()

  assert.deepEqual(readLibraryQuestions(file), [])
  addLibraryQuestion(file, exchange(1))
  addLibraryQuestion(file, exchange(2))
  assert.deepEqual(readLibraryQuestions(file), [exchange(1), exchange(2)])

  for (let i = 3; i <= MAX_LIBRARY_QUESTIONS + 5; i++) addLibraryQuestion(file, exchange(i))
  const kept = readLibraryQuestions(file)
  assert.equal(kept.length, MAX_LIBRARY_QUESTIONS)
  assert.equal(kept[0]?.question, 'Pergunta 6?')
  assert.equal(kept.at(-1)?.question, `Pergunta ${MAX_LIBRARY_QUESTIONS + 5}?`)
})

test('clearing the library questions removes the file, and clearing twice is fine', () => {
  const file = questionsFile()
  addLibraryQuestion(file, exchange(1))

  clearLibraryQuestions(file)
  clearLibraryQuestions(file)

  assert.equal(fs.existsSync(file), false)
  assert.deepEqual(readLibraryQuestions(file), [])
})

test('a damaged or mixed library questions file keeps only valid entries and recovers on write', () => {
  const file = questionsFile()

  fs.writeFileSync(file, '{ not json')
  assert.deepEqual(readLibraryQuestions(file), [])
  fs.writeFileSync(file, '{"question":"x"}')
  assert.deepEqual(readLibraryQuestions(file), [])

  const valid = exchange(1)
  fs.writeFileSync(
    file,
    JSON.stringify([valid, { question: 'sem fontes', answer: 'sim', askedAt: '2026-11-14T10:00:00.000Z' }, { ...valid, sources: [{ ref: '1', id: '2026-11-10 14-30-00', title: 'Ruim' }] }, null]),
  )
  assert.deepEqual(readLibraryQuestions(file), [valid])
  assert.equal(isLibraryQuestion(valid), true)
  assert.equal(isLibraryQuestion({ ...valid, sources: 'none' }), false)

  addLibraryQuestion(file, exchange(2))
  assert.deepEqual(readLibraryQuestions(file), [valid, exchange(2)])
})

test('source marks are split out of an answer, including comma and semicolon groupings', () => {
  assert.deepEqual(splitSourceMarks('Aprovado [R1 12:34] e revisado [R1, 12:34, 13:10; R2].'), [
    { text: 'Aprovado ' },
    { text: '[R1 12:34]', mark: { ref: 1, time: '12:34' } },
    { text: ' e revisado ' },
    { text: '[R1 12:34]', mark: { ref: 1, time: '12:34' } },
    { text: ' ' },
    { text: '[R1 13:10]', mark: { ref: 1, time: '13:10' } },
    { text: ' ' },
    { text: '[R2]', mark: { ref: 2 } },
    { text: '.' },
  ])

  assert.deepEqual(splitSourceMarks('Sem citações [nota] ou [12:34].'), [{ text: 'Sem citações [nota] ou [12:34].' }])
})

test('rewriting source marks normalizes known ones, deduplicates and drops unknown ones with their leading space', () => {
  const rewritten = rewriteSourceMarks('Decidido [R1, 12:34, 12:34; R9] e fechado [R2 1:02:05].', ({ ref, time }) => {
    if (ref === 1) return { ref, time }
    if (ref === 2) return { ref }
    return undefined
  })
  assert.equal(rewritten, 'Decidido [R1 12:34] e fechado [R2].')

  assert.equal(
    rewriteSourceMarks('Nada citado [R9].', () => undefined),
    'Nada citado.',
  )
  assert.equal(
    replaceSourceMarks('Veja [R1 00:12] e [R2].', (marks) => marks.map((mark) => citedAs(mark, SOURCES)).join('; ')),
    'Veja Planejamento Q4, 00:12 e Revisão de contrato.',
  )
})

test('citedAs uses the meeting title when known and falls back to R# otherwise', () => {
  assert.equal(citedAs({ ref: 1, time: '05:10' }, SOURCES), 'Planejamento Q4, 05:10')
  assert.equal(citedAs({ ref: 2 }, SOURCES), 'Revisão de contrato')
  assert.equal(citedAs({ ref: 4, time: '00:10' }, SOURCES), 'R4, 00:10')
})

test('every suggested library question has its text in every language', () => {
  assert.ok(LIBRARY_SUGGESTED_QUESTIONS.length >= 3)
  for (const messages of Object.values(MESSAGES) as Record<string, string>[]) {
    for (const name of LIBRARY_SUGGESTED_QUESTIONS) assert.ok(messages[`askAll.suggestion.${name}`], name)
  }
})

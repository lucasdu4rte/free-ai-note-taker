import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { FILES } from '../src/main/meetings/meeting-files.ts'
import { addQuestion, clearQuestions, readQuestions } from '../src/main/meetings/meeting-questions.ts'
import { MAX_QUESTION_CHARS, SUGGESTED_QUESTIONS, answerLines, cleanQuestion, questionsText } from '../src/shared/meeting-questions.ts'
import { MESSAGES } from '../src/shared/messages.ts'

const meetingDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-questions-'))
const DECISION = { question: 'O que foi decidido?', answer: 'O orçamento foi aprovado [00:12].', askedAt: '2026-01-15T10:00:00.000Z' }
const OWNER = { question: 'Quem aprovou?', answer: 'A diretoria.', askedAt: '2026-01-15T10:01:00.000Z' }

test('the questions of a meeting are kept in its folder, oldest first, and read back', () => {
  const dir = meetingDir()

  assert.deepEqual(readQuestions(dir), [])
  addQuestion(dir, DECISION)
  addQuestion(dir, OWNER)

  assert.deepEqual(readQuestions(dir), [DECISION, OWNER])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, FILES.questions), 'utf8')), [DECISION, OWNER])
  assert.equal(FILES.questions, 'perguntas.json')
})

test('clearing the questions takes their file away, and clearing twice is fine', () => {
  const dir = meetingDir()
  addQuestion(dir, DECISION)

  clearQuestions(dir)
  clearQuestions(dir)

  assert.equal(fs.existsSync(path.join(dir, FILES.questions)), false)
  assert.deepEqual(readQuestions(dir), [])
})

test('a questions file that is damaged or holds something else opens as no questions, and the next answer starts it over', () => {
  const dir = meetingDir()
  const file = path.join(dir, FILES.questions)

  fs.writeFileSync(file, '{ not json')
  assert.deepEqual(readQuestions(dir), [])
  fs.writeFileSync(file, '{"question":"x"}')
  assert.deepEqual(readQuestions(dir), [])
  fs.writeFileSync(file, JSON.stringify([DECISION, { question: 'sem resposta' }, null, 'texto', { ...OWNER, answer: 3 }]))
  assert.deepEqual(readQuestions(dir), [DECISION])

  addQuestion(dir, OWNER)
  assert.deepEqual(readQuestions(dir), [DECISION, OWNER])
})

test('a question is kept as one trimmed line of bounded length, and what is not text is no question', () => {
  assert.equal(cleanQuestion('  O que foi\n decidido?\t '), 'O que foi decidido?')
  assert.equal(cleanQuestion('x'.repeat(MAX_QUESTION_CHARS + 20)).length, MAX_QUESTION_CHARS)
  assert.equal(cleanQuestion('   '), '')
  assert.equal(cleanQuestion(undefined), '')
  assert.equal(cleanQuestion({ question: 'x' }), '')
})

test('an answer is shown as paragraphs and list items, without the Markdown marks around them', () => {
  const answer = '## Decisões\nO **orçamento** foi aprovado [00:12].\n\n- Ana envia a proposta [00:30]\n* [ ] Bruno revisa\n1. Primeiro passo\n2) Segundo passo\n   \n-\nFim.'

  assert.deepEqual(answerLines(answer), [
    { kind: 'text', text: 'Decisões' },
    { kind: 'text', text: 'O orçamento foi aprovado [00:12].' },
    { kind: 'bullet', text: 'Ana envia a proposta [00:30]' },
    { kind: 'bullet', text: 'Bruno revisa' },
    { kind: 'bullet', text: 'Primeiro passo' },
    { kind: 'bullet', text: 'Segundo passo' },
    { kind: 'text', text: '-' },
    { kind: 'text', text: 'Fim.' },
  ])
  assert.deepEqual(answerLines(' \n'), [])
})

test('an answer that carries HTML stays text', () => {
  assert.deepEqual(answerLines('<img src=x onerror=alert(1)> e <b>negrito</b>'), [{ kind: 'text', text: '<img src=x onerror=alert(1)> e <b>negrito</b>' }])
})

test('the questions are copied as plain text, each question above its answer', () => {
  assert.equal(questionsText([DECISION, OWNER]), 'O que foi decidido?\nO orçamento foi aprovado [00:12].\n\nQuem aprovou?\nA diretoria.')
  assert.equal(questionsText([]), '')
})

test('every suggested question has its text in every language', () => {
  assert.ok(SUGGESTED_QUESTIONS.length >= 3)
  for (const messages of Object.values(MESSAGES) as Record<string, string>[]) {
    for (const name of SUGGESTED_QUESTIONS) assert.ok(messages[`ask.suggestion.${name}`], name)
  }
})

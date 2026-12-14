import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { FILES } from '../src/main/meetings/meeting-files.ts'
import { addMoment, noteMoment, readMoments, removeMoment } from '../src/main/meetings/meeting-moments.ts'
import { momentsInstruction } from '../src/main/processing/llm.ts'
import { MAX_MOMENTS, MAX_MOMENT_NOTE_LENGTH, MOMENT_LEAD_SECONDS, cleanMomentNote, momentPlaysFrom, parseMoments } from '../src/shared/moments.ts'

const meeting = () => fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-moments-'))
const momentsFile = (dir: string) => path.join(dir, FILES.moments)

test('a moment marked while recording is kept with the meeting, in the order it happened', () => {
  const dir = meeting()
  assert.deepEqual(readMoments(dir), [])

  assert.equal(addMoment(dir, 754), 0)
  assert.equal(addMoment(dir, 90), 0)
  assert.equal(addMoment(dir, 1200), 2)

  assert.deepEqual(readMoments(dir), [
    { seconds: 90, note: '' },
    { seconds: 754, note: '' },
    { seconds: 1200, note: '' },
  ])
})

test('the note goes to the moment it was written for, as one tidy line', () => {
  const dir = meeting()
  addMoment(dir, 90)
  const second = addMoment(dir, 754)

  noteMoment(dir, second!, '  decisão do\n orçamento  ')
  noteMoment(dir, 7, 'para um momento que não existe')

  assert.deepEqual(readMoments(dir), [
    { seconds: 90, note: '' },
    { seconds: 754, note: 'decisão do orçamento' },
  ])
})

test('removing the last moment of a meeting leaves no file behind', () => {
  const dir = meeting()
  addMoment(dir, 90)
  addMoment(dir, 754)

  removeMoment(dir, 0)
  assert.deepEqual(readMoments(dir), [{ seconds: 754, note: '' }])

  removeMoment(dir, 0)
  assert.equal(fs.existsSync(momentsFile(dir)), false)
})

test('a meeting takes no more moments than it can hold', () => {
  const dir = meeting()
  fs.writeFileSync(momentsFile(dir), JSON.stringify(Array.from({ length: MAX_MOMENTS }, (_, seconds) => ({ seconds, note: '' }))))

  assert.equal(addMoment(dir, 9999), undefined)
  assert.equal(readMoments(dir).length, MAX_MOMENTS)
})

test('a damaged file of moments reads as no moments, and keeps the entries that are whole', () => {
  assert.deepEqual(parseMoments(undefined), [])
  assert.deepEqual(parseMoments('{'), [])
  assert.deepEqual(parseMoments('{"seconds":1}'), [])
  assert.deepEqual(parseMoments(JSON.stringify([{ seconds: 30, note: 7 }, null, { seconds: -1, note: 'antes do começo' }, { seconds: 'x' }, { seconds: 12, note: ' ok ' }])), [
    { seconds: 12, note: 'ok' },
    { seconds: 30, note: '' },
  ])
})

test('a note is cut to what fits, without breaking a letter in two', () => {
  assert.equal(cleanMomentNote(undefined), '')
  assert.equal(cleanMomentNote(`${'é'.repeat(MAX_MOMENT_NOTE_LENGTH)}fim`), 'é'.repeat(MAX_MOMENT_NOTE_LENGTH))
  assert.equal([...cleanMomentNote('👍'.repeat(MAX_MOMENT_NOTE_LENGTH + 5))].length, MAX_MOMENT_NOTE_LENGTH)
})

test('a moment plays from a little before it, and never from before the recording starts', () => {
  assert.equal(momentPlaysFrom({ seconds: 754, note: '' }), 754 - MOMENT_LEAD_SECONDS)
  assert.equal(momentPlaysFrom({ seconds: 4, note: '' }), 0)
})

test('the summary is told when the moments were marked and what was noted, and nothing when there are none', () => {
  assert.equal(momentsInstruction([]), '')

  const told = momentsInstruction([
    { seconds: 90, note: '' },
    { seconds: 3754, note: 'a "decisão" do orçamento' },
  ])

  assert.match(told, /^\n/)
  assert.match(told, /\[01:30\]; \[1:02:34\] "a 'decisão' do orçamento"\./)
})

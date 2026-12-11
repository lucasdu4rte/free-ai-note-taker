import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineAtTime, parseTranscript, splitTimeMarks, timeMarkSeconds, transcriptRowOfLine } from '../src/shared/notes.ts'

test('a time mark says how many seconds into the recording it is', () => {
  assert.equal(timeMarkSeconds('00:04'), 4)
  assert.equal(timeMarkSeconds('12:34'), 754)
  assert.equal(timeMarkSeconds('1:02:05'), 3725)
  assert.equal(timeMarkSeconds('75:10'), 4510)
})

test('text that only looks like a time mark is not one', () => {
  for (const text of ['', ':', '12', '12:3', '12:75', '1:2:3:4', 'ab:cd', '::']) assert.equal(timeMarkSeconds(text), undefined, text)
})

test('every transcript line with a time mark can be turned into a moment of the audio', () => {
  const lines = parseTranscript('[00:04] Bom dia.\nsem marca\n[1:02:05] Tchau.')
  assert.deepEqual(
    lines.map((line) => timeMarkSeconds(line.time)),
    [4, undefined, 3725],
  )
})

test('time marks inside a sentence are split from the text around them', () => {
  assert.deepEqual(splitTimeMarks('Prazo adiado [12:34], confirmado em [1:02:05].'), [
    { text: 'Prazo adiado ' },
    { text: '12:34', seconds: 754 },
    { text: ', confirmado em ' },
    { text: '1:02:05', seconds: 3725 },
    { text: '.' },
  ])
  assert.deepEqual(splitTimeMarks('[00:10] abre a reunião'), [{ text: '00:10', seconds: 10 }, { text: ' abre a reunião' }])
  assert.deepEqual(splitTimeMarks('Sem marca [x] nem [12] aqui'), [{ text: 'Sem marca [x] nem [12] aqui' }])
  assert.deepEqual(splitTimeMarks(''), [])
})

test('the line being spoken is the last one that had started', () => {
  const starts = [0, 5, undefined, 12, 30]
  assert.equal(lineAtTime(starts, 0), 0)
  assert.equal(lineAtTime(starts, 4.9), 0)
  assert.equal(lineAtTime(starts, 5), 1)
  assert.equal(lineAtTime(starts, 29.9), 3)
  assert.equal(lineAtTime(starts, 600), 4)
  assert.equal(lineAtTime([3, 8], 1), -1)
  assert.equal(lineAtTime([undefined, undefined], 10), -1)
  assert.equal(lineAtTime([], 10), -1)
})

test('a line number of the transcript file becomes the row shown, which skips blank lines', () => {
  const transcript = '[00:01] Bom dia\n\n[00:05] Vamos falar do orçamento\n   \n[00:09] Tchau'
  assert.equal(transcriptRowOfLine(transcript, 0), 0)
  assert.equal(transcriptRowOfLine(transcript, 2), 1)
  assert.equal(transcriptRowOfLine(transcript, 4), 2)
  assert.equal(parseTranscript(transcript)[transcriptRowOfLine(transcript, 4)]?.text, 'Tchau')
})

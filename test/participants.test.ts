import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MIN_PARTICIPANT_SECONDS, MIN_SHARE_OF_LINE, MIN_VOICE_SECONDS, splitAtVoiceChanges, tellParticipantsApart } from '../src/main/processing/participants.ts'
import type { VoiceTurn } from '../src/main/processing/participants.ts'
import type { TimeSpan } from '../src/main/processing/speaker-labels.ts'
import { timedWords } from '../src/main/processing/transcribe.ts'
import type { TranscribedLine } from '../src/main/processing/transcribe.ts'

const line = (start: number, end: number): TimeSpan[] => [{ start, end }]
const turn = (voice: number, start: number, end: number): VoiceTurn => ({ voice, start, end })

test('each voice on the other side becomes a participant, numbered in the order they first speak', () => {
  const lines = [line(0, 5), line(5, 10), line(10, 15), line(15, 20)]
  const turns = [turn(7, 0, 5), turn(2, 5, 10), turn(7, 10, 15), turn(2, 15, 20)]

  const { saidBy, voices } = tellParticipantsApart(lines, ['others', 'others', 'others', 'others'], turns)

  assert.deepEqual(saidBy, ['p1', 'p2', 'p1', 'p2'])
  assert.deepEqual(
    [...voices],
    [
      ['p1', 7],
      ['p2', 2],
    ],
  )
})

test("the microphone's side still decides which lines are the user's, whatever voice is heard in them", () => {
  const lines = [line(0, 5), line(5, 10), line(10, 15)]
  const turns = [turn(0, 0, 5), turn(1, 5, 10), turn(1, 10, 15)]

  assert.deepEqual(tellParticipantsApart(lines, ['me', 'others', 'me'], turns).saidBy, ['me', 'p1', 'me'])
})

test("the user's own voice is never a participant: a line of it the sides could not place is the user's, and one on the other side stays with the others", () => {
  const lines = [line(0, 6), line(6, 12), line(12, 14), line(14, 16), line(16, 22)]
  const turns = [turn(0, 0, 6), turn(1, 6, 12), turn(0, 12, 16), turn(1, 16, 22)]

  const { saidBy, voices } = tellParticipantsApart(lines, ['me', 'others', undefined, 'others', 'others'], turns)

  assert.deepEqual(saidBy, ['me', 'p1', 'me', 'others', 'p1'])
  assert.deepEqual([...voices.keys()], ['p1'])
})

test('a file with no sides to go by has every voice as a participant, and nobody as the user', () => {
  const lines = [line(0, 5), line(5, 10), line(10, 15)]
  const turns = [turn(0, 0, 5), turn(1, 5, 10), turn(0, 10, 15)]

  assert.deepEqual(tellParticipantsApart(lines, [undefined, undefined, undefined], turns).saidBy, ['p1', 'p2', 'p1'])
})

test('a line goes to the voice heard for most of it, and to nobody when no voice has half of it', () => {
  const mostlyOne = [turn(0, 0, 7), turn(1, 7, 10)]
  const threeEvenly = [turn(0, 0, 3.4), turn(1, 3.4, 6.7), turn(2, 6.7, 10)]
  const others = (turns: VoiceTurn[]) =>
    tellParticipantsApart([line(0, 10), line(10, 20), line(20, 30), line(30, 40)], ['others', 'others', 'others', 'others'], [...turns, turn(0, 10, 20), turn(1, 20, 30), turn(2, 30, 40)])

  assert.equal(others(mostlyOne).saidBy[0], 'p1')
  assert.equal(others(threeEvenly).saidBy[0], 'others')
  assert.ok(7 / 10 >= MIN_SHARE_OF_LINE && 3.4 / 10 < MIN_SHARE_OF_LINE)
})

test('a line heard in several stretches adds up the voice of all of them', () => {
  const lines = [
    [
      { start: 0, end: 2 },
      { start: 8, end: 10 },
    ],
    line(2, 8),
  ]
  const turns = [turn(0, 0, 2), turn(1, 2, 8), turn(0, 8, 10)]

  assert.deepEqual(tellParticipantsApart(lines, [undefined, undefined], turns).saidBy, ['p1', 'p2'])
})

test('a voice heard for a moment in the whole meeting is not a participant', () => {
  const brief = MIN_PARTICIPANT_SECONDS - 1
  const lines = [line(0, 10), line(10, 10 + brief), line(20, 30)]
  const turns = [turn(0, 0, 10), turn(1, 10, 10 + brief), turn(0, 20, 30)]

  assert.deepEqual(tellParticipantsApart(lines, ['others', 'others', 'others'], turns).saidBy, ['p1', 'others', 'p1'])
  assert.deepEqual(tellParticipantsApart(lines, [undefined, undefined, undefined], turns).saidBy, ['p1', undefined, 'p1'])
})

test('a line with almost none of any voice keeps what the sides said of it', () => {
  const sliver = MIN_VOICE_SECONDS / 2
  const lines = [line(0, 10), line(10, 12), line(12, 14)]
  const turns = [turn(0, 0, 10), turn(0, 10, 10 + sliver)]

  assert.deepEqual(tellParticipantsApart(lines, ['others', 'others', undefined], turns).saidBy, ['p1', 'others', undefined])
})

test('with no voices found, the lines are exactly what the sides said', () => {
  assert.deepEqual(tellParticipantsApart([line(0, 5), line(5, 10), line(10, 15)], ['me', 'others', undefined], []), { saidBy: ['me', 'others', undefined], voices: new Map() })
})

/** A line that starts at `start` with one word a second, as the transcription gives it. */
function spoken(start: number, text: string): TranscribedLine {
  const words = text.split(' ').map((word, index) => ({ start: start + index, text: word }))
  return { start, text, spans: [{ start, end: start + words.length }], words }
}

const written = (lines: TranscribedLine[]) => lines.map(({ start, text }) => `${start} ${text}`)

test('a line two people speak in is cut where the voice changes', () => {
  const lines = [spoken(10, 'how long was it fifty one feet long')]

  const cut = splitAtVoiceChanges(lines, [turn(0, 10, 14), turn(1, 14, 18)])

  assert.deepEqual(written(cut), ['10 how long was it', '14 fifty one feet long'])
  assert.deepEqual(
    cut.map((piece) => piece.spans),
    [[{ start: 10, end: 14 }], [{ start: 14, end: 18 }]],
  )
})

test('a line one voice speaks in stays whole, and so does one whose words are not timed', () => {
  const oneVoice = spoken(0, 'the same person all the way through')
  const untimed: TranscribedLine = { start: 20, text: 'minutes of talk from a service that times nothing', spans: [{ start: 20, end: 80 }] }

  assert.deepEqual(splitAtVoiceChanges([oneVoice, untimed], [turn(0, 0, 7), turn(0, 20, 50), turn(1, 50, 80)]), [oneVoice, untimed])
})

test('a single word on the other side of a change of voice does not cut the line', () => {
  const lines = [spoken(0, 'this is all said by one person here')]

  assert.equal(splitAtVoiceChanges(lines, [turn(0, 0, 3), turn(1, 3, 4), turn(0, 4, 8)]).length, 1)
  assert.equal(splitAtVoiceChanges(lines, [turn(1, 0, 1), turn(0, 1, 8)]).length, 1)
  assert.equal(splitAtVoiceChanges(lines, [turn(0, 0, 7), turn(1, 7, 8)]).length, 1)
})

test('the cut moves to the end of a sentence that is a word or two away', () => {
  const lines = [spoken(0, 'is that right? yes it is and more')]

  const cut = splitAtVoiceChanges(lines, [turn(0, 0, 4), turn(1, 4, 8)])

  assert.deepEqual(written(cut), ['0 is that right?', '3 yes it is and more'])
})

test('a word said in a short pause goes with the nearest voice, and one far from any voice with the word before it', () => {
  const lines = [spoken(0, 'one two three four five six seven eight')]

  const cut = splitAtVoiceChanges(lines, [turn(0, 0, 2.5), turn(1, 3.2, 5.5)])

  assert.deepEqual(written(cut), ['0 one two three', '3 four five six seven eight'])
})

test('a line cut in three keeps every word, in order', () => {
  const lines = [spoken(0, 'a b c d e f g h i')]

  const cut = splitAtVoiceChanges(lines, [turn(0, 0, 3), turn(1, 3, 6), turn(0, 6, 9)])

  assert.deepEqual(written(cut), ['0 a b c', '3 d e f', '6 g h i'])
  assert.equal(cut.map((piece) => piece.text).join(' '), lines[0].text)
})

test('the pieces the engine times become words, each starting where its first piece does', () => {
  const tokens = [' Ye', 'ah', '.', ' And', ' you', ' wor', 'ked']
  const timestamps = [0.08, 0.16, 0.16, 0.32, 0.48, 0.56, 0.72]

  assert.deepEqual(timedWords('Yeah. And you worked', tokens, timestamps, 100), [
    { start: 100.08, text: 'Yeah.' },
    { start: 100.32, text: 'And' },
    { start: 100.48, text: 'you' },
    { start: 100.56, text: 'worked' },
  ])
})

test('pieces that are not timed, or do not add up to the text, give no words', () => {
  assert.equal(timedWords('some text'), undefined)
  assert.equal(timedWords('some text', [' some', ' text'], [0.1]), undefined)
  assert.equal(timedWords('some text', [' other', ' words'], [0.1, 0.2]), undefined)
})

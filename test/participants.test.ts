import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MIN_PARTICIPANT_SECONDS, MIN_SHARE_OF_LINE, MIN_VOICE_SECONDS, tellParticipantsApart } from '../src/main/processing/participants.ts'
import type { VoiceTurn } from '../src/main/processing/participants.ts'
import type { TimeSpan } from '../src/main/processing/speaker-labels.ts'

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

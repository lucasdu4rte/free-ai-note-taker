import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createVoiceMemory } from '../src/main/meetings/voice-memory.ts'
import { MOST_PRINTS_OF_A_VOICE, SAME_PERSON_SCORE, forgotten, parseKnownVoices, parseMeetingVoiceprints, recognize, remembered, similarity } from '../src/main/processing/known-voices.ts'
import type { KnownVoice, Voiceprint } from '../src/main/processing/known-voices.ts'

/** A measure of length 1 that scores `score` against `ALONG_X`. */
const scoring = (score: number): Voiceprint => [score, Math.sqrt(1 - score * score), 0]
const ALONG_X: Voiceprint = [1, 0, 0]
const ALONG_Z: Voiceprint = [0, 0, 1]
const ANA: KnownVoice = { name: 'Ana', prints: [ALONG_X] }
const BRUNO: KnownVoice = { name: 'Bruno', prints: [ALONG_Z] }

test('two measures of the same voice score near 1, and measures that cannot be compared score nothing', () => {
  assert.equal(similarity(ALONG_X, ALONG_X), 1)
  assert.equal(similarity(ALONG_X, ALONG_Z), 0)
  assert.equal(similarity(ALONG_X, [1, 0]), 0)
})

test('a participant who sounds like a known voice gets its name, and one who does not keeps the number', () => {
  const justEnough = scoring(SAME_PERSON_SCORE + 0.01)
  const notEnough = scoring(SAME_PERSON_SCORE - 0.01)

  assert.deepEqual(recognize({ p1: justEnough, p2: ALONG_Z }, [ANA, BRUNO]), { p1: 'Ana', p2: 'Bruno' })
  assert.deepEqual(recognize({ p1: notEnough }, [ANA, BRUNO]), {})
  assert.deepEqual(recognize({ p1: ALONG_X }, []), {})
})

test('a name goes to one participant only, the one that sounds most like it', () => {
  assert.deepEqual(recognize({ p1: scoring(0.7), p2: scoring(0.9) }, [ANA]), { p2: 'Ana' })
})

test('any of the measures kept of a person is enough to recognize them', () => {
  const onTwoMicrophones: KnownVoice = { name: 'Ana', prints: [ALONG_Z, ALONG_X] }

  assert.deepEqual(recognize({ p1: scoring(0.8) }, [onTwoMicrophones]), { p1: 'Ana' })
})

test('a known voice called like someone already in the meeting names nobody', () => {
  assert.deepEqual(recognize({ p1: ALONG_X }, [ANA], ['ana', 'Participantes', 'Participante 1']), {})
})

test('naming someone again adds a measure of their voice, whatever the capitals of the name', () => {
  const known = remembered(remembered([], 'Ana', ALONG_X), 'ANA', ALONG_Z)

  assert.deepEqual(known, [{ name: 'Ana', prints: [ALONG_X, ALONG_Z] }])
  assert.deepEqual(remembered(known, 'Ana', ALONG_X), known)
})

test('only the newest measures of a voice are kept', () => {
  const measures = Array.from({ length: MOST_PRINTS_OF_A_VOICE + 2 }, (_, index) => scoring(index / 10))

  const [ana] = measures.reduce((known, print) => remembered(known, 'Ana', print), [] as KnownVoice[])

  assert.deepEqual(ana.prints, measures.slice(-MOST_PRINTS_OF_A_VOICE))
})

test('a forgotten voice is no longer known, and the others still are', () => {
  assert.deepEqual(forgotten([ANA, BRUNO], 'ana'), [BRUNO])
})

test('a damaged file of voices reads as no voices, and keeps the entries that are whole', () => {
  assert.deepEqual(parseKnownVoices(undefined), [])
  assert.deepEqual(parseKnownVoices('{'), [])
  assert.deepEqual(parseKnownVoices(JSON.stringify([ANA, { name: 'Sem voz', prints: [] }, { name: '', prints: [ALONG_X] }, null, { name: 'Texto', prints: [['a']] }])), [ANA])
  assert.deepEqual(parseMeetingVoiceprints('nada'), {})
  assert.deepEqual(parseMeetingVoiceprints(JSON.stringify({ p1: ALONG_X, me: ALONG_X, p2: [], toString: ALONG_Z })), { p1: ALONG_X })
})

const MEETING = '2026-01-15 10-00-00'
const memoryIn = (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-voices-'))) => ({ dir, memory: createVoiceMemory(() => path.join(dir, 'voices')) })

test('the voices named are still known the next time the app opens', () => {
  const { dir, memory } = memoryIn()
  assert.deepEqual(memory.known(), [])

  memory.remember('Ana', ALONG_X)
  memory.remember('Bruno', ALONG_Z)
  memory.forget('Bruno')

  assert.deepEqual(memoryIn(dir).memory.known(), [ANA])
})

test('the measures of a meeting are replaced by the ones of its next transcription, and dropped when it has none', () => {
  const { memory } = memoryIn()
  assert.deepEqual(memory.ofMeeting(MEETING), {})
  assert.equal(memory.meetingsKept(), 0)

  memory.keepOfMeeting(MEETING, { p1: ALONG_X, p2: ALONG_Z })
  memory.keepOfMeeting(MEETING, { p1: ALONG_Z })
  assert.deepEqual(memory.ofMeeting(MEETING), { p1: ALONG_Z })
  assert.equal(memory.meetingsKept(), 1)

  memory.keepOfMeeting(MEETING, {})
  assert.deepEqual(memory.ofMeeting(MEETING), {})
  assert.equal(memory.meetingsKept(), 0)
  memory.keepOfMeeting(MEETING, undefined)
})

test('forgetting every voice leaves no file of them on the computer', () => {
  const { dir, memory } = memoryIn()
  memory.remember('Ana', ALONG_X)
  memory.keepOfMeeting(MEETING, { p1: ALONG_X })

  memory.forgetAll()

  assert.deepEqual(fs.readdirSync(dir), [])
  assert.deepEqual(memory.known(), [])
  assert.deepEqual(memory.ofMeeting(MEETING), {})
})

test('a meeting id that is not one never becomes a file path', () => {
  const { memory } = memoryIn()

  assert.throws(() => memory.keepOfMeeting('../../settings', { p1: ALONG_X }))
  assert.throws(() => memory.ofMeeting('../known'))
})

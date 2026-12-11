import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { freeMeetingId, meetingIdAt, titleFromFileName } from '../src/main/import/import-naming.ts'
import { MAX_IMPORT_SECONDS, assertShortEnough, expectedImportSeconds, importedAudioBytes, removeAbandonedImports, startImportSession } from '../src/main/import/import-session.ts'
import { AudioImportError } from '../src/main/import/pieces.ts'
import { createMeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import { HEADER_BYTES, SAMPLE_RATE, wavHeader } from '../src/main/processing/wav.ts'

const tempNotes = () => fs.mkdtempSync(path.join(os.tmpdir(), 'audio-import-'))
const MAY_5_AT_14_30_07 = new Date(2026, 4, 5, 14, 30, 7)
const second = (value: number) => new Float32Array(SAMPLE_RATE).fill(value)

const refusedAs = (reason: string) => (error: unknown) => error instanceof AudioImportError && error.reason === reason

test('a meeting made from a file is named after the moment the file was last changed', () => {
  assert.equal(meetingIdAt(MAY_5_AT_14_30_07), '2026-05-05 14-30-07')
  assert.equal(
    freeMeetingId(MAY_5_AT_14_30_07, () => false),
    '2026-05-05 14-30-07',
  )
})

test('a moment already taken by another meeting moves forward second by second, across the minute and the day', () => {
  const taken = new Set(['2026-05-05 14-30-07', '2026-05-05 14-30-08'])
  assert.equal(
    freeMeetingId(MAY_5_AT_14_30_07, (id) => taken.has(id)),
    '2026-05-05 14-30-09',
  )
  const lastSecondOfTheYear = new Date(2026, 11, 31, 23, 59, 59)
  assert.equal(
    freeMeetingId(lastSecondOfTheYear, (id) => id === '2026-12-31 23-59-59'),
    '2027-01-01 00-00-00',
  )
})

test('a file whose date cannot be told is filed under the moment it is imported', () => {
  const before = meetingIdAt(new Date())
  const id = freeMeetingId(new Date(Number.NaN), () => false)
  assert.match(id, /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}$/)
  assert.ok(id >= before)
  assert.match(
    freeMeetingId(new Date(40000, 0, 1), () => false),
    /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}$/,
  )
})

test('the title is the file name without its extension, on one line and with the accents joined to their letters', () => {
  assert.equal(titleFromFileName('Reunião de planejamento.mp3'), 'Reunião de planejamento')
  assert.equal(titleFromFileName('Reunião.m4a'), 'Reunião')
  assert.equal(titleFromFileName('gravação.final.v2.MP4'), 'gravação.final.v2')
  assert.equal(titleFromFileName('  call \t with\n client  .wav'), 'call with client')
  assert.equal(titleFromFileName('sem extensao'), 'sem extensao')
  assert.equal(titleFromFileName('📞 call (1) [final] & notes #2.webm'), '📞 call (1) [final] & notes #2')
  assert.equal(titleFromFileName('.mp3'), '.mp3')
  assert.equal(titleFromFileName(' .wav'), '')
  assert.equal(titleFromFileName('a\u0000b\u0007c.ogg'), 'a b c')
})

test('a very long file name is cut to a title of 120 characters without breaking a character in two', () => {
  const title = titleFromFileName(`${'📞'.repeat(200)}.mp3`)
  assert.equal(Array.from(title).length, 120)
  assert.equal(title, '📞'.repeat(120))
})

test('the converted audio becomes a meeting with a playable WAV and the title, that the library lists', () => {
  const notesDir = tempNotes()
  const session = startImportSession(notesDir)
  session.write(second(0.5))
  session.write(second(-2))
  assert.equal(session.seconds(), 2)
  assert.deepEqual(createMeetingLibrary(() => notesDir).list(), [])

  const id = session.finish({ title: 'Reunião importada', modifiedAt: MAY_5_AT_14_30_07 })

  assert.equal(id, '2026-05-05 14-30-07')
  assert.deepEqual(fs.readdirSync(notesDir), [id])
  const audio = fs.readFileSync(path.join(notesDir, id, 'audio.wav'))
  assert.deepEqual(audio.subarray(0, HEADER_BYTES), wavHeader(2 * SAMPLE_RATE * 2))
  assert.equal(audio.length, HEADER_BYTES + 2 * SAMPLE_RATE * 2)
  assert.equal(audio.readInt16LE(HEADER_BYTES), Math.trunc(0.5 * 0x7fff))
  assert.equal(audio.readInt16LE(audio.length - 2), -0x7fff)
  assert.equal(fs.readFileSync(path.join(notesDir, id, 'titulo.txt'), 'utf8'), 'Reunião importada')
  const [listed] = createMeetingLibrary(() => notesDir).list()
  assert.equal(listed.id, id)
  assert.equal(listed.title, 'Reunião importada')
  session.discard()
  assert.deepEqual(fs.readdirSync(notesDir), [id])
})

test('a meeting that already has the moment of the file is left alone and the new one takes the next second', () => {
  const notesDir = tempNotes()
  fs.mkdirSync(path.join(notesDir, '2026-05-05 14-30-07'))
  fs.writeFileSync(path.join(notesDir, '2026-05-05 14-30-07', 'resumo.md'), 'already here')
  const session = startImportSession(notesDir)
  session.write(second(0.1))

  const id = session.finish({ title: '', modifiedAt: MAY_5_AT_14_30_07 })

  assert.equal(id, '2026-05-05 14-30-08')
  assert.deepEqual(fs.readdirSync(path.join(notesDir, id)), ['audio.wav'])
  assert.deepEqual(fs.readdirSync(path.join(notesDir, '2026-05-05 14-30-07')), ['resumo.md'])
})

test('an import that is cancelled or fails leaves no folder behind, and neither does one with no audio', () => {
  const notesDir = tempNotes()
  const cancelled = startImportSession(notesDir)
  cancelled.write(second(0.1))
  assert.equal(fs.readdirSync(notesDir).length, 1)
  assert.deepEqual(createMeetingLibrary(() => notesDir).list(), [])
  cancelled.discard()
  cancelled.discard()
  assert.deepEqual(fs.readdirSync(notesDir), [])
  assert.throws(() => cancelled.write(second(0.1)))
  assert.throws(() => cancelled.finish({ title: '', modifiedAt: MAY_5_AT_14_30_07 }))

  const silent = startImportSession(notesDir)
  assert.throws(() => silent.finish({ title: 'x', modifiedAt: MAY_5_AT_14_30_07 }), refusedAs('no-audio'))
  silent.discard()
  assert.deepEqual(fs.readdirSync(notesDir), [])
})

test('audio past the longest an import may be is refused, whether the file said its length or not', () => {
  assert.equal(MAX_IMPORT_SECONDS, 6 * 3600)
  assert.doesNotThrow(() => assertShortEnough(undefined))
  assert.doesNotThrow(() => assertShortEnough(MAX_IMPORT_SECONDS))
  assert.throws(() => assertShortEnough(MAX_IMPORT_SECONDS + 1), refusedAs('too-long'))

  const notesDir = tempNotes()
  const session = startImportSession(notesDir, 2)
  session.write(second(0.1))
  session.write(second(0.1))
  assert.throws(() => session.write(new Float32Array(1)), refusedAs('too-long'))
  assert.equal(session.seconds(), 2)
  session.discard()
  assert.deepEqual(fs.readdirSync(notesDir), [])
})

test('the room an import asks of the disk follows the length the file declares, or its size when it declares none', () => {
  assert.equal(importedAudioBytes(3600), HEADER_BYTES + 3600 * SAMPLE_RATE * 2)
  assert.equal(expectedImportSeconds(90, 5e9), 90)
  assert.equal(expectedImportSeconds(undefined, 4_000_000), 1000)
  assert.equal(expectedImportSeconds(undefined, 5e9), MAX_IMPORT_SECONDS)
  assert.equal(expectedImportSeconds(MAX_IMPORT_SECONDS * 3, 1), MAX_IMPORT_SECONDS)
})

test('what an import left behind when the app closed midway is removed, and the meetings stay', () => {
  const notesDir = tempNotes()
  startImportSession(notesDir).write(second(0.1))
  fs.mkdirSync(path.join(notesDir, '2026-05-05 14-30-07'))
  fs.mkdirSync(path.join(notesDir, '.2026-05-06 10-00-00.part'))
  fs.writeFileSync(path.join(notesDir, 'notes.txt'), 'mine')

  removeAbandonedImports(notesDir)
  removeAbandonedImports(path.join(notesDir, 'does not exist'))

  assert.deepEqual(fs.readdirSync(notesDir).sort(), ['.2026-05-06 10-00-00.part', '2026-05-05 14-30-07', 'notes.txt'])
})

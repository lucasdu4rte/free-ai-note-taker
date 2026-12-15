import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { removeAbandonedConversions, startCompression, startExpansion } from '../src/main/meetings/audio-conversion.ts'
import { audioSeconds, canCompress, hasSpareWav, lacksWav, meetingAudio } from '../src/main/meetings/meeting-audio.ts'
import { createMeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import { SAMPLE_RATE, encodeWav } from '../src/main/processing/wav.ts'
import type { AudioCompression } from '../src/main/meetings/audio-conversion.ts'

const ID = '2026-12-01 10-00-00'
const SECONDS = 150
const PACKETS = SECONDS * 50 + 2

function transcribedMeeting(wav = encodeWav(new Float32Array(SECONDS * SAMPLE_RATE).fill(0.25))) {
  const notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-conversion-'))
  const dir = path.join(notesDir, ID)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'audio.wav'), wav)
  fs.writeFileSync(path.join(dir, 'transcricao-bruta.md'), '[00:00] Oi')
  return { notesDir, dir }
}

const addPackets = (compression: AudioCompression, count: number) => compression.writePackets(Array.from({ length: count }, () => new Uint8Array(60)))

function compressed() {
  const meeting = transcribedMeeting()
  const compression = startCompression(meeting.dir)
  addPackets(compression, PACKETS)
  compression.replaceWav()
  return meeting
}

test('hands out the whole recording and puts the compressed file in its place', () => {
  const { notesDir, dir } = transcribedMeeting()
  const compression = startCompression(dir)
  let bytes = 0
  for (let sound = compression.readSound(); sound; sound = compression.readSound()) bytes += sound.length
  addPackets(compression, PACKETS)
  compression.replaceWav()

  assert.equal(bytes, SECONDS * SAMPLE_RATE * 2)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['audio.opus', 'transcricao-bruta.md'])
  assert.deepEqual(fs.readdirSync(notesDir), [ID])
  assert.equal(audioSeconds(dir), SECONDS)
  assert.equal(canCompress(dir), false)
  const [meeting] = createMeetingLibrary(() => notesDir).list()
  assert.equal(meeting.minutes, 3)
})

test('keeps the recording when the compressed file lacks its end', () => {
  const { notesDir, dir } = transcribedMeeting()
  const compression = startCompression(dir)
  addPackets(compression, PACKETS - 100)

  assert.throws(compression.nextPart)
  assert.throws(compression.replaceWav)
  compression.discard()
  compression.discard()

  assert.deepEqual(fs.readdirSync(dir).sort(), ['audio.wav', 'transcricao-bruta.md'])
  assert.deepEqual(fs.readdirSync(notesDir), [ID])
})

test('keeps a recording that changed while it was compressed', () => {
  const { dir } = transcribedMeeting()
  const compression = startCompression(dir)
  addPackets(compression, PACKETS)
  fs.appendFileSync(path.join(dir, 'audio.wav'), Buffer.alloc(32))

  assert.throws(compression.replaceWav)
  assert.equal(fs.existsSync(path.join(dir, 'audio.wav')), true)
})

test('leaves alone a WAV that is not in the format of the app', () => {
  const stereo = encodeWav(new Float32Array(SAMPLE_RATE))
  stereo.writeUInt16LE(2, 22)
  const { notesDir, dir } = transcribedMeeting(stereo)

  assert.throws(() => startCompression(dir))
  assert.deepEqual(fs.readdirSync(notesDir), [ID])
})

test('a meeting is only compressed after it was transcribed', () => {
  const { dir } = transcribedMeeting()
  assert.equal(canCompress(dir), true)
  fs.rmSync(path.join(dir, 'transcricao-bruta.md'))
  assert.equal(canCompress(dir), false)
})

test('brings the WAV back beside the compressed file, which stays the one to play', () => {
  const { notesDir, dir } = compressed()
  assert.equal(lacksWav(dir), true)

  const expansion = startExpansion(dir)
  assert.ok(expansion.nextPart())
  expansion.write(new Float32Array(SAMPLE_RATE).fill(0.5))
  expansion.finish()
  expansion.discard()

  assert.deepEqual(fs.readFileSync(path.join(dir, 'audio.wav')), encodeWav(new Float32Array(SAMPLE_RATE).fill(0.5)))
  assert.equal(hasSpareWav(dir), true)
  assert.equal(lacksWav(dir), false)
  assert.equal(path.basename(meetingAudio(dir) ?? ''), 'audio.opus')
  assert.deepEqual(fs.readdirSync(notesDir), [ID])
})

test('removes what a conversion cut short left behind, and nothing else', () => {
  const { notesDir, dir } = transcribedMeeting()
  startCompression(dir)
  assert.equal(fs.readdirSync(notesDir).length, 2)

  removeAbandonedConversions(notesDir)

  assert.deepEqual(fs.readdirSync(notesDir), [ID])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACTIVITY_FRAME_MS, activityHeader, decodeActivityTrack, isActivityChunk, levelByte, levelDecibels } from '../src/shared/activity-track.ts'

const fileWith = (...levels: number[]) => Uint8Array.of(...activityHeader(), ...levels)

test('a level fits in one byte, half a decibel apart, and silence is its own value', () => {
  assert.equal(levelByte(1), 255)
  assert.equal(levelDecibels(levelByte(1)), 0)
  assert.equal(levelDecibels(levelByte(0.1)), -20)
  assert.equal(levelDecibels(levelByte(0.001)), -60)
  assert.ok(Math.abs(levelDecibels(levelByte(0.05)) - 20 * Math.log10(0.05)) <= 0.25)

  assert.equal(levelByte(0), 0)
  assert.equal(levelByte(Number.NaN), 0)
  assert.equal(levelByte(1e-9), 0)
  assert.equal(levelDecibels(0), Number.NEGATIVE_INFINITY)
  assert.equal(levelByte(4), 255)
})

test('the file is read back as the microphone and the system audio, frame by frame', () => {
  const track = decodeActivityTrack(fileWith(levelByte(0.1), 0, 0, levelByte(0.01)))

  assert.equal(track?.frameSeconds, ACTIVITY_FRAME_MS / 1000)
  assert.deepEqual([...(track?.mic ?? [])], [-20, Number.NEGATIVE_INFINITY])
  assert.deepEqual([...(track?.system ?? [])], [Number.NEGATIVE_INFINITY, -40])
})

test('a frame cut in half by a crash is left out, and a recording that just started has no frames', () => {
  assert.equal(decodeActivityTrack(fileWith(200, 100, 180))?.mic.length, 1)
  assert.equal(decodeActivityTrack(fileWith())?.mic.length, 0)
})

test('a file that is not an activity track is not read as one', () => {
  assert.equal(decodeActivityTrack(new Uint8Array()), undefined)
  assert.equal(decodeActivityTrack(new TextEncoder().encode('[00:01] bom dia pessoal')), undefined)
  assert.equal(decodeActivityTrack(fileWith(1, 2).fill(9, 4, 5)), undefined)
})

test('the main process only takes whole frames, a few seconds at a time, from the window', () => {
  assert.equal(isActivityChunk(Uint8Array.of(200, 0, 180, 3)), true)
  assert.equal(isActivityChunk(Buffer.from([200, 0])), true)
  assert.equal(isActivityChunk(Uint8Array.of(200, 0, 180)), false)
  assert.equal(isActivityChunk(new Uint8Array()), false)
  assert.equal(isActivityChunk(new Uint8Array(100_000)), false)
  assert.equal(isActivityChunk([200, 0]), false)
  assert.equal(isActivityChunk('ab'), false)
})

test('an hour of meeting takes well under a megabyte', () => {
  const framesPerHour = (3600 * 1000) / ACTIVITY_FRAME_MS
  assert.ok(activityHeader().length + framesPerHour * 2 < 200_000)
})

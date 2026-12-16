import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loudnessMeter, soundsLike } from '../src/shared/loudness.ts'
import { MEETING_SAMPLE_RATE } from '../src/shared/pcm.ts'

test('measures each second, whatever the size of the stretches and the scale of the samples', () => {
  const decoded = loudnessMeter()
  decoded.hear(new Float32Array(MEETING_SAMPLE_RATE / 2).fill(0.5))
  decoded.hear(new Float32Array(MEETING_SAMPLE_RATE).fill(0.5))
  const recorded = loudnessMeter(32768)
  recorded.hear(new Int16Array(MEETING_SAMPLE_RATE * 1.5).fill(16384))

  assert.deepEqual(decoded.perSecond(), [0.5, 0.5])
  assert.deepEqual(recorded.perSecond(), [0.5, 0.5])
})

test('a copy that went silent, was cut short or holds other sound does not pass for the recording', () => {
  const talk = Array.from({ length: 100 }, (_, second) => (second % 2 ? 0.2 : 0.02))

  assert.equal(
    soundsLike(
      talk,
      talk.map((loudness) => loudness * 0.9),
    ),
    true,
  )
  assert.equal(
    soundsLike(
      talk,
      talk.map(() => 0),
    ),
    false,
  )
  assert.equal(soundsLike(talk, talk.slice(0, 90)), false)
  assert.equal(soundsLike(talk, [...talk.slice(1), 0.02]), false)
  assert.equal(soundsLike([], []), false)
})

test('a silent recording matches its silent copy', () => {
  assert.equal(soundsLike([0, 0.0001, 0], [0, 0, 0.0002]), true)
})

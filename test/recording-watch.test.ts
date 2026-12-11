import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAwakeHolds } from '../src/main/app/awake-holds.ts'
import {
  BYTES_PER_RECORDED_HOUR,
  CRITICAL_FREE_BYTES,
  LONG_RECORDING_MS,
  LOW_FREE_BYTES,
  MIN_FREE_BYTES_TO_START,
  SILENCE_STRETCH_MS,
  SOUND_LEVEL,
  SOUND_MIN_READINGS,
  createRecordingWatch,
  lacksRoomToImport,
  lacksRoomToRecord,
} from '../src/main/app/recording-watch.ts'
import type { RecordingWatch } from '../src/main/app/recording-watch.ts'

const PLENTY = 50e9
const MINUTE = 60_000

function watchWithClock() {
  const clock = { now: 1_000_000 }
  const watch = createRecordingWatch(() => clock.now)
  return { watch, pass: (ms: number) => (clock.now += ms) }
}

function speak(watch: RecordingWatch) {
  for (let reading = 0; reading < SOUND_MIN_READINGS; reading++) watch.hearLevel(SOUND_LEVEL * 5)
}

test('the disk thresholds leave room for hours of audio in the right order', () => {
  assert.ok(CRITICAL_FREE_BYTES < LOW_FREE_BYTES)
  assert.ok(LOW_FREE_BYTES < MIN_FREE_BYTES_TO_START)
  assert.ok((MIN_FREE_BYTES_TO_START - CRITICAL_FREE_BYTES) / BYTES_PER_RECORDED_HOUR >= 3)
  assert.ok((LOW_FREE_BYTES - CRITICAL_FREE_BYTES) / BYTES_PER_RECORDED_HOUR >= 1)
})

test('a recording is refused only when the disk is known to be too full', () => {
  assert.equal(lacksRoomToRecord(MIN_FREE_BYTES_TO_START - 1), true)
  assert.equal(lacksRoomToRecord(0), true)
  assert.equal(lacksRoomToRecord(MIN_FREE_BYTES_TO_START), false)
  assert.equal(lacksRoomToRecord(PLENTY), false)
  assert.equal(lacksRoomToRecord(undefined), false)
})

test('an import is refused when the disk would not keep, after it, the room a recording needs to start', () => {
  const sixHours = 6 * BYTES_PER_RECORDED_HOUR
  assert.equal(lacksRoomToImport(sixHours + MIN_FREE_BYTES_TO_START - 1, sixHours), true)
  assert.equal(lacksRoomToImport(sixHours + MIN_FREE_BYTES_TO_START, sixHours), false)
  assert.equal(lacksRoomToImport(MIN_FREE_BYTES_TO_START, 0), false)
  assert.equal(lacksRoomToImport(PLENTY, sixHours), false)
  assert.equal(lacksRoomToImport(undefined, sixHours), false)
})

test('a recording with room and sound needs nothing', () => {
  const { watch, pass } = watchWithClock()

  for (let minute = 0; minute < 60; minute++) {
    pass(MINUTE)
    speak(watch)
    assert.deepEqual(watch.check(PLENTY), [])
  }
})

test('low disk space is warned about once, however long it stays low', () => {
  const { watch } = watchWithClock()

  assert.deepEqual(watch.check(LOW_FREE_BYTES), [])
  assert.deepEqual(watch.check(LOW_FREE_BYTES - 1), ['warn-low-disk'])
  assert.deepEqual(watch.check(LOW_FREE_BYTES - 2), [])
  assert.deepEqual(watch.check(PLENTY), [])
  assert.deepEqual(watch.check(CRITICAL_FREE_BYTES), [])
})

test('critically low disk space asks for the recording to stop, once', () => {
  const { watch } = watchWithClock()
  watch.check(LOW_FREE_BYTES - 1)

  assert.deepEqual(watch.check(CRITICAL_FREE_BYTES - 1), ['stop-disk-full'])
  assert.deepEqual(watch.check(CRITICAL_FREE_BYTES - 1), [])
  assert.deepEqual(watch.check(0), [])
})

test('a disk that fills up between two checks goes straight to the stop, without the warning', () => {
  const { watch } = watchWithClock()

  assert.deepEqual(watch.check(PLENTY), [])
  assert.deepEqual(watch.check(CRITICAL_FREE_BYTES - 1), ['stop-disk-full'])
})

test('a disk the system cannot measure never warns nor stops', () => {
  const { watch } = watchWithClock()

  assert.deepEqual(watch.check(undefined), [])
})

test('a recording that went silent for the whole stretch asks once whether the meeting is over', () => {
  const { watch, pass } = watchWithClock()
  speak(watch)

  pass(SILENCE_STRETCH_MS - 1)
  assert.deepEqual(watch.check(PLENTY), [])
  pass(1)
  assert.deepEqual(watch.check(PLENTY), ['ask-if-over'])
  pass(SILENCE_STRETCH_MS * 3)
  assert.deepEqual(watch.check(PLENTY), [])
})

test('a recording that never had any sound asks too, counting from its start', () => {
  const { watch, pass } = watchWithClock()

  pass(SILENCE_STRETCH_MS)
  assert.deepEqual(watch.check(PLENTY), ['ask-if-over'])
})

test('the question comes back only after sound returned and the silence lasted the whole stretch again', () => {
  const { watch, pass } = watchWithClock()
  pass(SILENCE_STRETCH_MS)
  assert.deepEqual(watch.check(PLENTY), ['ask-if-over'])

  pass(MINUTE)
  speak(watch)
  pass(SILENCE_STRETCH_MS - 1)
  assert.deepEqual(watch.check(PLENTY), [])
  pass(1)
  assert.deepEqual(watch.check(PLENTY), ['ask-if-over'])
})

test('room noise and a single loud reading do not count as sound', () => {
  const { watch, pass } = watchWithClock()
  speak(watch)

  for (let minute = 0; minute < 10; minute++) {
    pass(MINUTE)
    watch.hearLevel(SOUND_LEVEL / 2)
    for (let reading = 1; reading < SOUND_MIN_READINGS; reading++) watch.hearLevel(1)
    watch.hearLevel(0)
  }

  assert.deepEqual(watch.check(PLENTY), ['ask-if-over'])
})

test('a very long recording is pointed out once, when it reaches the limit', () => {
  const { watch, pass } = watchWithClock()

  pass(LONG_RECORDING_MS - 1)
  speak(watch)
  assert.deepEqual(watch.check(PLENTY), [])
  pass(1)
  assert.deepEqual(watch.check(PLENTY), ['warn-long'])
  pass(LONG_RECORDING_MS)
  speak(watch)
  assert.deepEqual(watch.check(PLENTY), [])
})

test('once the stop was asked for, no reminder is added on top of it', () => {
  const { watch, pass } = watchWithClock()

  pass(LONG_RECORDING_MS)
  assert.deepEqual(watch.check(CRITICAL_FREE_BYTES - 1), ['stop-disk-full'])
  assert.deepEqual(watch.check(CRITICAL_FREE_BYTES - 1), [])
})

function fakeBlocker() {
  const events: string[] = []
  let nextId = 0
  const hold = createAwakeHolds({
    start: () => {
      events.push(`start ${nextId}`)
      return nextId++
    },
    stop: (id: number) => events.push(`stop ${id}`),
  })
  return { events, hold }
}

test('the computer is kept awake from the first hold to the last release', () => {
  const { events, hold } = fakeBlocker()

  const recording = hold()
  const processing = hold()
  assert.deepEqual(events, ['start 0'])

  recording()
  assert.deepEqual(events, ['start 0'])
  processing()
  assert.deepEqual(events, ['start 0', 'stop 0'])
})

test('releasing the same hold twice does not let the computer sleep under another one', () => {
  const { events, hold } = fakeBlocker()

  const recording = hold()
  const processing = hold()
  recording()
  recording()

  assert.deepEqual(events, ['start 0'])
  processing()
  assert.deepEqual(events, ['start 0', 'stop 0'])
})

test('a new hold after everything was released keeps the computer awake again', () => {
  const { events, hold } = fakeBlocker()

  hold()()
  const again = hold()
  assert.deepEqual(events, ['start 0', 'stop 0', 'start 1'])

  again()
  assert.deepEqual(events, ['start 0', 'stop 0', 'start 1', 'stop 1'])
})

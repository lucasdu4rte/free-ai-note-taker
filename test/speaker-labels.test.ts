import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ECHO_TAIL_SECONDS, MIN_SHARE_OF_SPEECH, MIN_SPEECH_SECONDS, NOISE_FLOOR_WINDOW_SECONDS, QUIETEST_SPEECH_DB, labelSpeakers } from '../src/main/processing/speaker-labels.ts'
import type { TimeSpan } from '../src/main/processing/speaker-labels.ts'
import type { ActivityTrack } from '../src/shared/activity-track.ts'

const FRAME_SECONDS = 0.05
const SILENCE = Number.NEGATIVE_INFINITY
const VOICE_DB = -20
const ECHO_DB = -32
const ROOM_NOISE_DB = -38
// Two sentences said one after the other, as measured frame by frame on a real recording of a voice.
const SENTENCES = [
  -23, -23, -13, -12, -12, -23, -23, -13, -12, -15, -19, -48, -86, -85, -86, -31, -12, -18, -32, -30, -14, -13, -14, -15, -15, -16, -17, -23, -47, -86, -85, -88, -24, -20, -20, -12, -11, -11, -11,
  -11, -15, -29, -35, -36, -13, -12, -10, -12, -18, -42, -37, -15, -15, -16, -14, -18, -14, -12, -12, -11, -10, -10, -11, -12, -12, -13, -19, -26, -14, -13, -35, -20, -13, -13, -10, -12, -16, -21,
  -13, -13, -11, -11, -11, -11, -15, -57, -23, -16, -19, -30,
]

/** A sound from `from` to `to`, in seconds. With `every`, it comes in bursts: `on` seconds of sound at the start of every `every` seconds. */
interface Sound {
  from: number
  to: number
  db?: number
  on?: number
  every?: number
}

interface Source {
  floor?: number
  sounds?: Sound[]
}

const frameOf = (seconds: number) => Math.round(seconds / FRAME_SECONDS)

function levels(seconds: number, { floor = SILENCE, sounds = [] }: Source) {
  const frames = new Float32Array(frameOf(seconds)).fill(floor)
  for (const { from, to, db = VOICE_DB, on = 1, every = 1 } of sounds) {
    for (let frame = frameOf(from); frame < frameOf(to); frame++) {
      const intoBurst = ((frame - frameOf(from)) * FRAME_SECONDS) % every
      // A voice is never one flat level: a constant one would be taken for background noise.
      if (intoBurst < on - 1e-9) frames[frame] = db + (frame % 3) * 2
    }
  }
  return frames
}

const track = (seconds: number, mic: Source, system: Source): ActivityTrack => ({ frameSeconds: FRAME_SECONDS, mic: levels(seconds, mic), system: levels(seconds, system) })
const line = (start: number, end: number): TimeSpan[] => [{ start, end }]
const said = (from: number, to: number): Sound => ({ from, to })

test('with headphones, the microphone is the user and the system audio is everyone else', () => {
  const meeting = track(20, { sounds: [said(0, 5), said(12, 14)] }, { sounds: [said(6, 11), said(15, 19)] })

  assert.deepEqual(labelSpeakers([line(0, 5), line(6, 11), line(12, 14), line(15, 19)], meeting), ['me', 'others', 'me', 'others'])
})

test('without headphones the microphone hears the others through the speakers, and they are still the others', () => {
  const heardLate = 0.15
  const echo = (from: number, to: number): Sound => ({ from: from + heardLate, to: to + heardLate, db: ECHO_DB })
  const meeting = track(30, { floor: ROOM_NOISE_DB - 20, sounds: [said(0, 5), echo(6, 11), said(12, 16), echo(17, 25)] }, { sounds: [said(6, 11), said(17, 25)] })

  assert.deepEqual(labelSpeakers([line(0, 5), line(6, 11.2), line(12, 16), line(17, 25.2)], meeting), ['me', 'others', 'me', 'others'])
})

test('a loud echo is still the others, however it compares with the system audio', () => {
  const meeting = track(20, { sounds: [{ from: 6.1, to: 11.1, db: -8 }, said(13, 16)] }, { sounds: [{ from: 6, to: 11, db: -35 }] })

  assert.deepEqual(labelSpeakers([line(6, 11.2), line(13, 16)], meeting), ['others', 'me'])
})

test('what the microphone hears right after the others stop is the end of their echo, not the user', () => {
  const meeting = track(20, { sounds: [{ from: 5, to: 10 + ECHO_TAIL_SECONDS, db: ECHO_DB }, said(14, 15)] }, { sounds: [said(5, 10)] })

  assert.deepEqual(labelSpeakers([line(10, 10 + ECHO_TAIL_SECONDS), line(14, 15)], meeting), ['others', 'me'])
})

test('when both talk at once the line goes to the others, because the system audio decides first', () => {
  const meeting = track(20, { sounds: [said(0, 6)] }, { sounds: [said(0, 6)] })

  assert.deepEqual(labelSpeakers([line(0, 6)], meeting), ['others'])
})

test('a short interruption does not take the line from whoever said most of it', () => {
  const meeting = track(40, { sounds: [said(0, 10), said(24, 25)] }, { sounds: [said(4, 5), said(20, 30)] })

  assert.deepEqual(labelSpeakers([line(0, 10), line(20, 30)], meeting), ['me', 'others'])
})

test('a line that both sides share about evenly is left without a speaker', () => {
  const half = track(20, { sounds: [said(0, 4)] }, { sounds: [said(4, 8)] })
  const mostlyMe = track(20, { sounds: [said(0, 7)] }, { sounds: [said(7, 12)] })

  assert.ok(7 / 12 < MIN_SHARE_OF_SPEECH)
  assert.deepEqual(labelSpeakers([line(0, 8)], half), [undefined])
  assert.deepEqual(labelSpeakers([line(0, 12)], mostlyMe), [undefined])
  assert.deepEqual(labelSpeakers([line(0, 9)], mostlyMe), ['me'])
})

test('a line that is mostly silence belongs to whoever spoke in it', () => {
  const meeting = track(60, { sounds: [said(9, 10)] }, { sounds: [said(40, 41)] })

  assert.deepEqual(labelSpeakers([line(0, 20), line(30, 55)], meeting), ['me', 'others'])
})

test('a line with no speech in it, or with too little to tell, is left without a speaker', () => {
  const blip = MIN_SPEECH_SECONDS / 2
  const meeting = track(60, { sounds: [said(2, 2 + blip), said(50, 55)] }, { sounds: [said(30, 35)] })

  assert.deepEqual(labelSpeakers([line(0, 10), line(12, 20), line(20, 20)], meeting), [undefined, undefined, undefined])
})

test('noise on the microphone the whole time is not the user speaking', () => {
  const haltingly: Sound = { from: 10, to: 20, on: 0.5, every: 2 }
  const meeting = track(30, { floor: ROOM_NOISE_DB, sounds: [said(0, 5)] }, { sounds: [haltingly] })

  assert.deepEqual(labelSpeakers([line(0, 5), line(10, 20), line(22, 28)], meeting), ['me', 'others', undefined])
})

test('each source is compared with its own floor, so a quiet voice over a silent line counts and a hiss does not', () => {
  const quietVoice = QUIETEST_SPEECH_DB + 8
  const hiss = QUIETEST_SPEECH_DB - 12
  const meeting = track(30, { floor: ROOM_NOISE_DB, sounds: [{ from: 0, to: 5, db: ROOM_NOISE_DB + 14 }] }, { floor: hiss, sounds: [{ from: 10, to: 15, db: quietVoice }] })

  assert.deepEqual(labelSpeakers([line(0, 5), line(10, 15), line(20, 25)], meeting), ['me', 'others', undefined])
})

test('someone who talks for minutes without stopping is still the one speaking', () => {
  const minutes = 4 * NOISE_FLOOR_WINDOW_SECONDS
  const system = levels(minutes + 20, {})
  for (let frame = 0; frame < frameOf(minutes); frame++) system[frame] = SENTENCES[frame % SENTENCES.length]
  const mic = levels(minutes + 20, { floor: ROOM_NOISE_DB, sounds: [said(minutes + 5, minutes + 15)] })
  const meeting = { frameSeconds: FRAME_SECONDS, mic, system }

  assert.deepEqual(labelSpeakers([line(40, 60), line(90, 119), line(minutes + 5, minutes + 15)], meeting), ['others', 'others', 'me'])
})

test('with no system audio at all there is nothing to compare, and no line is given to the user', () => {
  const captureBlocked = track(30, { sounds: [said(0, 5), said(10, 15)] }, {})
  const onlyHiss = track(30, { sounds: [said(0, 5)] }, { floor: QUIETEST_SPEECH_DB - 15 })

  assert.deepEqual(labelSpeakers([line(0, 5), line(10, 15)], captureBlocked), [undefined, undefined])
  assert.deepEqual(labelSpeakers([line(0, 5)], onlyHiss), [undefined])
})

test('a microphone muted for part of the meeting does not change who the rest is given to', () => {
  const unmutedAt = 2 * NOISE_FLOOR_WINDOW_SECONDS
  const haltingly: Sound = { from: unmutedAt + 30, to: unmutedAt + 50, on: 0.5, every: 2 }
  const mic = levels(unmutedAt + 60, { floor: ROOM_NOISE_DB, sounds: [said(unmutedAt + 10, unmutedAt + 15)] }).fill(SILENCE, 0, frameOf(unmutedAt))
  const system = levels(unmutedAt + 60, { sounds: [said(10, 20), haltingly] })
  const meeting = { frameSeconds: FRAME_SECONDS, mic, system }

  assert.deepEqual(labelSpeakers([line(10, 20), line(unmutedAt + 10, unmutedAt + 15), line(unmutedAt + 30, unmutedAt + 50)], meeting), ['others', 'me', 'others'])
})

test('a microphone that never picked anything up leaves the others their lines', () => {
  const meeting = track(30, {}, { sounds: [said(5, 10)] })

  assert.deepEqual(labelSpeakers([line(5, 10), line(15, 20)], meeting), ['others', undefined])
})

test('a meeting without an activity track, or with one that ends early, leaves its lines without a speaker', () => {
  const cutShort = track(8, { sounds: [said(0, 5)] }, { sounds: [said(6, 8)] })
  const empty = track(0, {}, {})

  assert.deepEqual(labelSpeakers([line(0, 5), line(6, 11)], undefined), [undefined, undefined])
  assert.deepEqual(labelSpeakers([line(0, 5), line(20, 30), line(-3, 2)], cutShort), ['me', undefined, 'me'])
  assert.deepEqual(labelSpeakers([line(0, 5)], empty), [undefined])
  assert.deepEqual(labelSpeakers([], cutShort), [])
})

test('a line transcribed from several stretches of the recording counts the speech of all of them', () => {
  const meeting = track(60, { sounds: [said(0, 5), said(20, 25), said(40, 45)] }, { sounds: [said(10, 15), said(30, 35)] })
  const stretches = (...starts: number[]) => starts.map((start) => ({ start, end: start + 5 }))

  assert.deepEqual(labelSpeakers([stretches(0, 20, 40), stretches(10, 30), stretches(0, 10, 20, 30), []], meeting), ['me', 'others', undefined, undefined])
})

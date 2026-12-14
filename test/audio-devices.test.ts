import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type AudioDevice, headsetWarning } from '../src/shared/audio-devices.ts'

const device = (kind: string, deviceId: string, groupId: string, label = deviceId): AudioDevice => ({ kind, deviceId, groupId, label })
const macBook = [
  device('audioinput', 'default', 'mac', 'Default - MacBook Microphone'),
  device('audioinput', 'mac-mic', 'mac'),
  device('audiooutput', 'default', 'mac', 'Default - MacBook Speakers'),
  device('audiooutput', 'mac-speakers', 'mac'),
]
const airPods = [device('audioinput', 'airpods-mic', 'airpods'), device('audiooutput', 'airpods-out', 'airpods')]
const iPhoneMic = device('audioinput', 'iphone-mic', 'iphone')
const warn = (before: AudioDevice[], devices: AudioDevice[], options: Partial<Parameters<typeof headsetWarning>[0]> = {}) =>
  headsetWarning({ before, devices, chosenMicId: '', followsDefaultOutput: false, announced: new Set(), ...options })

test('an iPhone mic coming into reach is not a headset and raises no warning', () => {
  assert.equal(warn([...macBook, ...airPods], [...macBook, ...airPods, iPhoneMic], { chosenMicId: 'airpods-mic' }), null)
})

test('a headset whose mic is not the one recorded is flagged', () => {
  const warning = warn(macBook, [...macBook, ...airPods])!

  assert.equal(warning.headset.deviceId, 'airpods-mic')
  assert.equal(warning.micElsewhere?.label, 'Default - MacBook Microphone')
  assert.deepEqual(warning.announced, ['audioinput:airpods-mic'])
})

test('a headset whose mic is already recorded raises no complaint', () => {
  const warning = warn(macBook, [...macBook, ...airPods], { chosenMicId: 'airpods-mic' })

  assert.equal(warning?.micElsewhere, undefined)
})

test('a headset already announced stays quiet when it reconnects', () => {
  assert.equal(warn(macBook, [...macBook, ...airPods], { announced: new Set(['audioinput:airpods-mic']) }), null)
})

test('a new output is flagged only where the meeting sound follows the default output', () => {
  const devices = [...macBook, ...airPods]

  assert.equal(warn(macBook, devices, { followsDefaultOutput: true })?.outputElsewhere?.label, 'Default - MacBook Speakers')
  assert.equal(warn(macBook, devices)?.outputElsewhere, undefined)
})

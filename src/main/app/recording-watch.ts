// Decides what a recording in progress needs, from the free disk space, the audio level and the time.
// No Electron and no timers here: recording-protection.ts feeds it and acts on what it answers.
import { SAMPLE_RATE } from '../processing/wav.ts'

const MEGABYTE = 1e6
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** 16 kHz mono 16-bit audio: about 115 MB for each hour recorded. */
export const BYTES_PER_RECORDED_HOUR = SAMPLE_RATE * 2 * 3600

// Room for a 3-hour meeting before the recording would have to be stopped.
export const MIN_FREE_BYTES_TO_START = 500 * MEGABYTE
// About an hour and a half of recording left before the stop below.
export const LOW_FREE_BYTES = 300 * MEGABYTE
// What is left for the system and for the meeting's transcript and summary.
export const CRITICAL_FREE_BYTES = 100 * MEGABYTE

export const SILENCE_STRETCH_MS = 10 * MINUTE_MS
export const LONG_RECORDING_MS = 4 * HOUR_MS

// The window sends the level 20 times a second, as 4x the RMS of the mixed mic and system audio. Speech stays well
// above this; a quiet room with noise suppression and a muted call stay below it.
export const SOUND_LEVEL = 0.02
// A key press or a door is one or two loud readings. Speech fills many in a row.
export const SOUND_MIN_READINGS = 4

export type WatchAction = 'warn-low-disk' | 'stop-disk-full' | 'ask-if-over' | 'warn-long'

export interface RecordingWatch {
  hearLevel: (level: number) => void
  /** What to do now. `freeBytes` is undefined when the system cannot say how much room the disk has. */
  check: (freeBytes: number | undefined) => WatchAction[]
}

export const lacksRoomToRecord = (freeBytes: number | undefined): freeBytes is number => freeBytes !== undefined && freeBytes < MIN_FREE_BYTES_TO_START

/** An import must leave on the disk what a recording needs to start, on top of the audio it writes. */
export const lacksRoomToImport = (freeBytes: number | undefined, audioBytes: number): freeBytes is number => freeBytes !== undefined && freeBytes < audioBytes + MIN_FREE_BYTES_TO_START

export function createRecordingWatch(now: () => number): RecordingWatch {
  const startedAt = now()
  let lastSoundAt = startedAt
  let loudReadings = 0
  let askedIfOver = false
  let warnedLong = false
  let warnedLowDisk = false
  let askedToStop = false

  function hearLevel(level: number) {
    loudReadings = level >= SOUND_LEVEL ? loudReadings + 1 : 0
    if (loudReadings < SOUND_MIN_READINGS) return
    lastSoundAt = now()
    askedIfOver = false
  }

  function diskAction(freeBytes: number | undefined): WatchAction | undefined {
    if (freeBytes === undefined || freeBytes >= LOW_FREE_BYTES || askedToStop) return undefined
    if (freeBytes < CRITICAL_FREE_BYTES) {
      askedToStop = true
      return 'stop-disk-full'
    }
    if (warnedLowDisk) return undefined
    warnedLowDisk = true
    return 'warn-low-disk'
  }

  function silenceAction(): WatchAction | undefined {
    if (askedIfOver || now() - lastSoundAt < SILENCE_STRETCH_MS) return undefined
    askedIfOver = true
    return 'ask-if-over'
  }

  function durationAction(): WatchAction | undefined {
    if (warnedLong || now() - startedAt < LONG_RECORDING_MS) return undefined
    warnedLong = true
    return 'warn-long'
  }

  function check(freeBytes: number | undefined) {
    const disk = diskAction(freeBytes)
    // A recording being stopped needs no reminder that it is still running.
    if (askedToStop) return disk ? [disk] : []
    return [disk, silenceAction(), durationAction()].filter((action) => action !== undefined)
  }

  return { hearLevel, check }
}

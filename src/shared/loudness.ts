// How loud a recording is, second by second: enough to tell that its compressed copy holds the same sound.
import { MEETING_SAMPLE_RATE } from './pcm.ts'

export interface LoudnessMeter {
  hear: (samples: ArrayLike<number>) => void
  /** From 0 to 1, one number for each second heard. */
  perSecond: () => number[]
}

/** `fullScale` is the value of the loudest possible sample: 1 for decoded audio, 32768 for 16-bit audio. */
export function loudnessMeter(fullScale = 1): LoudnessMeter {
  const seconds: number[] = []
  let energy = 0
  let heard = 0

  function closeSecond() {
    seconds.push(Math.sqrt(energy / heard) / fullScale)
    energy = 0
    heard = 0
  }

  function hear(samples: ArrayLike<number>) {
    for (let i = 0; i < samples.length; i++) {
      energy += samples[i] * samples[i]
      if (++heard === MEETING_SAMPLE_RATE) closeSecond()
    }
  }

  return { hear, perSecond: () => (heard ? [...seconds, Math.sqrt(energy / heard) / fullScale] : [...seconds]) }
}

const SILENCE = 0.003
const LOUDEST_DIFFERENCE = 2
const SECONDS_ALIKE = 0.95

function isAlike(original: number, copy: number) {
  const quieter = Math.max(SILENCE, Math.min(original, copy))
  return Math.max(original, copy) <= quieter * LOUDEST_DIFFERENCE
}

/** Whether a copy has the length and, in nearly every second, about the loudness of the original. */
export function soundsLike(original: number[], copy: number[]) {
  if (!original.length || Math.abs(original.length - copy.length) > 1) return false
  const compared = original.slice(0, copy.length)
  return compared.filter((loudness, second) => isAlike(loudness, copy[second])).length >= compared.length * SECONDS_ALIKE
}

// Arithmetic on decoded audio, shared by the window that decodes an imported file and the tests.

/** The rate of every meeting's audio. */
export const MEETING_SAMPLE_RATE = 16000

/**
 * The longest audio an imported file may bring. Converting takes the same memory for any length, but transcribing
 * loads the whole meeting at once: about 230 MB for each hour.
 */
export const MAX_IMPORT_HOURS = 6

/** Joins the parts a piece of a file arrived in. */
export function joinParts(parts: Uint8Array[]) {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}

/** One channel out of several, each weighing the same. */
export function mixToMono(channels: Float32Array[]) {
  if (channels.length === 1) return channels[0]
  const mono = new Float32Array(channels[0]?.length ?? 0)
  for (const channel of channels) {
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / channels.length
  }
  return mono
}

/** The end of a decoded piece that is new audio: what comes before repeats the piece before it. */
export function newAudio(samples: Float32Array, keepSeconds: number | undefined, sampleRate = MEETING_SAMPLE_RATE) {
  if (keepSeconds === undefined) return samples
  const kept = Math.min(samples.length, Math.max(0, Math.round(keepSeconds * sampleRate)))
  return samples.subarray(samples.length - kept)
}

/** Copies of `samples` in stretches of at most `chunkSamples`, each small enough for one message. */
export function* inChunks(samples: Float32Array, chunkSamples: number) {
  for (let at = 0; at < samples.length; at += chunkSamples) yield samples.slice(at, at + chunkSamples)
}

// Pure code shared by the recorder worklet (which measures), the main process (which writes the file) and the
// transcription (which reads it), so it must not import Node or DOM modules.

/** How loud the microphone and the system audio were, each on its own, frame by frame, before the recording mixed them. */
export interface ActivityTrack {
  frameSeconds: number
  /** Decibels relative to full scale, one per frame. Digital silence is -Infinity. */
  mic: Float32Array
  system: Float32Array
}

export const ACTIVITY_FRAME_MS = 50
export const ACTIVITY_FRAME_SAMPLES = 800 // 50 ms at the recording's 16 kHz

const SIGNATURE = [0x46, 0x41, 0x56, 0x41] // "FAVA"
const VERSION = 1
const VERSION_AT = 4
const FRAME_MS_AT = 5
const HEADER_BYTES = 8
const LOUDEST_LEVEL = 255
const LEVELS_PER_DECIBEL = 2
const LEVELS_PER_FRAME = 2
const MAX_CHUNK_FRAMES = 200

/** The file starts with this; after it come two bytes per frame, the microphone's level and then the system audio's. */
export const activityHeader = () => Uint8Array.of(...SIGNATURE, VERSION, ACTIVITY_FRAME_MS, 0, 0)

/** A frame's loudness (RMS, 1 is full scale) in one byte: half a decibel per step down from 255, and 0 for silence. */
export function levelByte(rms: number) {
  if (!(rms > 0)) return 0
  return Math.max(0, Math.min(LOUDEST_LEVEL, Math.round(LOUDEST_LEVEL + 20 * LEVELS_PER_DECIBEL * Math.log10(rms))))
}

export const levelDecibels = (byte: number) => (byte === 0 ? Number.NEGATIVE_INFINITY : (byte - LOUDEST_LEVEL) / LEVELS_PER_DECIBEL)

/** What the main process accepts from the window as one piece of the track: whole frames, a few seconds of them at most. */
export const isActivityChunk = (levels: unknown): levels is Uint8Array =>
  levels instanceof Uint8Array && levels.length > 0 && levels.length % LEVELS_PER_FRAME === 0 && levels.length <= MAX_CHUNK_FRAMES * LEVELS_PER_FRAME

const hasHeader = (bytes: Uint8Array) => bytes.length >= HEADER_BYTES && SIGNATURE.every((byte, index) => bytes[index] === byte) && bytes[VERSION_AT] === VERSION && bytes[FRAME_MS_AT] > 0

/** Undefined for anything that is not an activity track this version understands. A frame cut in half by a crash is left out. */
export function decodeActivityTrack(bytes: Uint8Array): ActivityTrack | undefined {
  if (!hasHeader(bytes)) return undefined
  const frames = Math.floor((bytes.length - HEADER_BYTES) / LEVELS_PER_FRAME)
  const mic = new Float32Array(frames)
  const system = new Float32Array(frames)
  for (let frame = 0; frame < frames; frame++) {
    const at = HEADER_BYTES + frame * LEVELS_PER_FRAME
    mic[frame] = levelDecibels(bytes[at])
    system[frame] = levelDecibels(bytes[at + 1])
  }
  return { frameSeconds: bytes[FRAME_MS_AT] / 1000, mic, system }
}

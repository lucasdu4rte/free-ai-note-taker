// Tells who was speaking in each line of a transcript from the activity track recorded with the meeting.
import type { ActivityTrack } from '../../shared/activity-track.ts'
import type { Speaker } from '../../shared/speakers.ts'

/** A stretch of the recording, in seconds. */
export interface TimeSpan {
  start: number
  end: number
}

// A source's noise floor is measured over stretches this long, so a fan that starts or a microphone muted for a
// while only changes the floor around it and not for the whole meeting.
export const NOISE_FLOOR_WINDOW_SECONDS = 30
// Even someone who talks without stopping leaves more than a tenth of the frames to pauses and breaths.
export const NOISE_FLOOR_PERCENTILE = 0.1
// A source is active in a frame this far above its own floor.
export const ACTIVE_ABOVE_FLOOR_DB = 10
// Nothing quieter than this is a voice, however silent the source is otherwise (the system audio between two
// sentences is exact silence, and any hiss would stand out against it).
export const QUIETEST_SPEECH_DB = -60
// Without headphones the others reach the microphone late (speaker, room, Bluetooth), so what the microphone hears
// right after the system audio stops is still them.
export const ECHO_TAIL_SECONDS = 0.3
// Less speech than this in a line says nothing about who said it.
export const MIN_SPEECH_SECONDS = 0.2
// A line gets a speaker only when most of its speech is theirs; a line shared more evenly stays without one.
export const MIN_SHARE_OF_SPEECH = 2 / 3

function noiseFloor(levels: Float32Array) {
  const sorted = Float32Array.from(levels).sort()
  return sorted[Math.floor((sorted.length - 1) * NOISE_FLOOR_PERCENTILE)]
}

function activeFrames(levels: Float32Array, frameSeconds: number) {
  const active = new Uint8Array(levels.length)
  const windows = Math.max(1, Math.round((levels.length * frameSeconds) / NOISE_FLOOR_WINDOW_SECONDS))
  const windowFrames = Math.ceil(levels.length / windows)
  for (let start = 0; start < levels.length; start += windowFrames) {
    const window = levels.subarray(start, start + windowFrames)
    const threshold = Math.max(noiseFloor(window) + ACTIVE_ABOVE_FLOOR_DB, QUIETEST_SPEECH_DB)
    window.forEach((level, index) => (active[start + index] = Number(level >= threshold)))
  }
  return active
}

function withEchoTail(active: Uint8Array, frameSeconds: number) {
  const tailFrames = Math.round(ECHO_TAIL_SECONDS / frameSeconds)
  const extended = new Uint8Array(active.length)
  let tailLeft = 0
  active.forEach((isActive, frame) => {
    tailLeft = isActive ? tailFrames : tailLeft - 1
    extended[frame] = Number(isActive || tailLeft >= 0)
  })
  return extended
}

/**
 * Who said each line, given the stretches of the recording the line was transcribed from. Undefined for a line that
 * cannot be told: no speech in it, speech shared between both sides, or a recording with nothing to compare.
 *
 * The system audio decides first: when it is active the others are talking, even if the microphone is active too,
 * because without headphones the microphone hears them through the speakers. The microphone alone is the user.
 */
export function labelSpeakers(lines: TimeSpan[][], track: ActivityTrack | undefined): (Speaker | undefined)[] {
  const nobody = lines.map(() => undefined)
  if (!track) return nobody
  const { frameSeconds } = track
  const systemActive = activeFrames(track.system, frameSeconds)
  // A system audio that was never heard (capture blocked or not supported) would make every line the user's.
  if (!systemActive.includes(1)) return nobody
  const othersSpeaking = withEchoTail(systemActive, frameSeconds)
  const micActive = activeFrames(track.mic, frameSeconds)

  function speakerOf(spans: TimeSpan[]): Speaker | undefined {
    const frames: Record<Speaker, number> = { me: 0, others: 0 }
    for (const { start, end } of spans) {
      const last = Math.min(Math.ceil(end / frameSeconds), othersSpeaking.length)
      for (let frame = Math.max(0, Math.floor(start / frameSeconds)); frame < last; frame++) {
        if (othersSpeaking[frame]) frames.others++
        else if (micActive[frame]) frames.me++
      }
    }
    const speech = frames.me + frames.others
    if (speech * frameSeconds < MIN_SPEECH_SECONDS) return undefined
    if (frames.others >= speech * MIN_SHARE_OF_SPEECH) return 'others'
    return frames.me >= speech * MIN_SHARE_OF_SPEECH ? 'me' : undefined
  }

  return lines.map(speakerOf)
}

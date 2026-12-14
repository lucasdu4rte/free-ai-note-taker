// Tells the people of a meeting apart, from the voices found in its recording.
import { participantKey } from '../../shared/speakers.ts'
import type { ParticipantKey, Speaker } from '../../shared/speakers.ts'
import type { TimeSpan } from './speaker-labels.ts'

/** A stretch of the recording where one voice speaks. The numbers only tell the voices of one recording apart. */
export interface VoiceTurn extends TimeSpan {
  voice: number
}

export interface ToldApart {
  /** Who said each line; undefined where nothing can tell. */
  saidBy: (Speaker | undefined)[]
  /** The voice of each participant, to find its turns again. */
  voices: Map<ParticipantKey, number>
}

// Less of a voice than this in a line says nothing about who said it.
export const MIN_VOICE_SECONDS = 0.2
// A line goes to a voice only when at least half of what is heard in it is that voice.
export const MIN_SHARE_OF_LINE = 0.5
// A voice heard for less than this in the whole meeting is a cough, a laugh or a mistake of the separation, and
// naming it would add a participant who was never there.
export const MIN_PARTICIPANT_SECONDS = 3
// A voice is the user's own when this much of what it says was said on the microphone's side.
export const MIN_SHARE_TO_BE_THE_USER = 2 / 3

interface HeardVoice {
  voice: number
  seconds: number
}

const overlap = (a: TimeSpan, b: TimeSpan) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))

function voiceHeardIn(spans: TimeSpan[], turns: VoiceTurn[]): HeardVoice | undefined {
  const seconds = new Map<number, number>()
  for (const span of spans) {
    for (const turn of turns) {
      const shared = overlap(span, turn)
      if (shared > 0) seconds.set(turn.voice, (seconds.get(turn.voice) ?? 0) + shared)
    }
  }
  const heard = [...seconds].map(([voice, total]) => ({ voice, seconds: total }))
  const most = heard.reduce<HeardVoice | undefined>((best, each) => (best && best.seconds >= each.seconds ? best : each), undefined)
  const everyone = heard.reduce((total, each) => total + each.seconds, 0)
  if (!most || most.seconds < MIN_VOICE_SECONDS || most.seconds < everyone * MIN_SHARE_OF_LINE) return undefined
  return most
}

// With headphones the user's voice is only ever on the microphone's side, so the side of the lines a voice speaks in
// says whether that voice is the user.
function voicesOfTheUser(heard: (HeardVoice | undefined)[], sides: (Speaker | undefined)[]) {
  const seconds = new Map<number, { me: number; others: number }>()
  heard.forEach((line, index) => {
    const side = sides[index]
    if (!line || (side !== 'me' && side !== 'others')) return
    const voice = seconds.get(line.voice) ?? { me: 0, others: 0 }
    voice[side] += line.seconds
    seconds.set(line.voice, voice)
  })
  return new Set([...seconds].filter(([, { me, others }]) => me >= (me + others) * MIN_SHARE_TO_BE_THE_USER).map(([voice]) => voice))
}

function participantsIn(heard: (HeardVoice | undefined)[], sides: (Speaker | undefined)[], usersOwn: Set<number>) {
  const seconds = new Map<number, number>()
  heard.forEach((line, index) => {
    if (!line || sides[index] === 'me' || usersOwn.has(line.voice)) return
    seconds.set(line.voice, (seconds.get(line.voice) ?? 0) + line.seconds)
  })
  // A Map keeps the order its keys were first set in, which is the order the voices first spoke.
  const voices = [...seconds].filter(([, total]) => total >= MIN_PARTICIPANT_SECONDS).map(([voice]) => voice)
  return new Map(voices.map((voice, index) => [voice, participantKey(index + 1)]))
}

/**
 * Who said each line, with the people on the other side told apart by voice. `lines` are the stretches of the
 * recording each line was heard in, `sides` what the activity track says of each line ('me', 'others' or undefined),
 * and `turns` the voices found in the recording.
 *
 * The microphone's side decides who the user is, as before: a voice only adds who, among the others, said a line.
 * Without sides (an imported file, a recording with no system audio) every voice is a participant.
 */
export function tellParticipantsApart(lines: TimeSpan[][], sides: (Speaker | undefined)[], turns: VoiceTurn[]): ToldApart {
  const heard = lines.map((spans) => voiceHeardIn(spans, turns))
  const usersOwn = voicesOfTheUser(heard, sides)
  const participants = participantsIn(heard, sides, usersOwn)

  function speakerOf(line: HeardVoice | undefined, side: Speaker | undefined): Speaker | undefined {
    if (side === 'me' || !line) return side
    if (usersOwn.has(line.voice)) return side ?? 'me'
    return participants.get(line.voice) ?? side
  }

  return {
    saidBy: heard.map((line, index) => speakerOf(line, sides[index])),
    voices: new Map([...participants].map(([voice, key]) => [key, voice])),
  }
}

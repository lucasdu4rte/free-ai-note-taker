// Tells the people of a meeting apart, from the voices found in its recording.
import { participantKey } from '../../shared/speakers.ts'
import type { ParticipantKey, Speaker } from '../../shared/speakers.ts'
import type { TimeSpan } from './speaker-labels.ts'
import type { TimedWord, TranscribedLine } from './transcribe.ts'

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

// A word said in a pause between two turns goes to the turn that is this close, at most.
export const NEAREST_TURN_SECONDS = 0.5
// The turns start and stop a fraction of a second off, so one word alone on the other side of a change of voice is
// more often that imprecision than someone's one-word answer.
export const MIN_WORDS_IN_A_TURN = 2
// A line is cut where a sentence ends when that is this many words, at most, from where the voice changes.
export const SENTENCE_END_REACH_WORDS = 2

const ENDS_A_SENTENCE = /[.?!…]$/

function voiceAt(time: number, turns: VoiceTurn[]) {
  let nearest: { voice: number; away: number } | undefined
  for (const turn of turns) {
    if (time >= turn.start && time < turn.end) return turn.voice
    const away = time < turn.start ? turn.start - time : time - turn.end
    if (away <= NEAREST_TURN_SECONDS && (!nearest || away < nearest.away)) nearest = { voice: turn.voice, away }
  }
  return nearest?.voice
}

// A word nobody is heard at takes the voice of the word before it, and the first words of a line the voice of the
// first one that has it.
function voiceOfEachWord(words: TimedWord[], turns: VoiceTurn[]) {
  const voices = words.map((word) => voiceAt(word.start, turns))
  const first = voices.find((voice) => voice !== undefined)
  let last = first
  return voices.map((voice) => (last = voice ?? last))
}

/** Where the voice changes in a line: the index of the first word of each voice's turn, after the line's first. */
function voiceChanges(voices: (number | undefined)[]) {
  const starts = voices.flatMap((voice, index) => (index > 0 && voice !== voices[index - 1] ? [index] : []))
  const tooShort = (from: number, to: number) => to - from < MIN_WORDS_IN_A_TURN
  // A turn too short to trust is said by whoever spoke before it; at the start of the line, by whoever speaks after.
  const kept = starts.filter((start, index) => !tooShort(start, starts[index + 1] ?? voices.length))
  if (kept.length && tooShort(0, kept[0])) kept.shift()
  return kept.filter((start, index) => voices[start] !== voices[index ? kept[index - 1] : 0])
}

function atSentenceEnd(change: number, words: TimedWord[]) {
  const endsBefore = (index: number) => index > 0 && index < words.length && ENDS_A_SENTENCE.test(words[index - 1].text)
  for (let away = 0; away <= SENTENCE_END_REACH_WORDS; away++) {
    if (endsBefore(change - away)) return change - away
    if (endsBefore(change + away)) return change + away
  }
  return change
}

function cutAt(line: TranscribedLine, words: TimedWord[], cuts: number[]): TranscribedLine[] {
  const lineEnd = line.spans?.at(-1)?.end ?? words.at(-1)!.start
  const bounds = [0, ...cuts, words.length]
  return bounds.slice(0, -1).map((from, index) => {
    const to = bounds[index + 1]
    const start = from === 0 ? line.start : words[from].start
    const end = to < words.length ? words[to].start : lineEnd
    const piece = words.slice(from, to)
    return { start, text: piece.map((word) => word.text).join(' '), spans: [{ start, end }], words: piece }
  })
}

/**
 * The lines with each one that has more than one voice cut where the voice changes, so that every line is one
 * person speaking. A pause-free exchange is one line for the transcription, which only cuts at silences. Lines
 * whose words are not timed stay whole.
 */
export function splitAtVoiceChanges(lines: TranscribedLine[], turns: VoiceTurn[]): TranscribedLine[] {
  return lines.flatMap((line) => {
    const { words } = line
    if (!words || words.length < MIN_WORDS_IN_A_TURN * 2) return [line]
    const changes = voiceChanges(voiceOfEachWord(words, turns))
    const cuts = [...new Set(changes.map((change) => atSentenceEnd(change, words)))].sort((a, b) => a - b)
    return cuts.length ? cutAt(line, words, cuts) : [line]
  })
}

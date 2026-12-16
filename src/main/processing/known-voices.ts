// Recognizes, in a new meeting, the voices the user gave a name to in earlier ones.
import { isParticipant } from '../../shared/speakers.ts'
import type { ParticipantKey } from '../../shared/speakers.ts'

/** The measure of a voice: numbers that are close to the ones of the same person in another recording. */
export type Voiceprint = number[]

/** Someone the user named, with the measures of their voice taken from the meetings they were named in. */
export interface KnownVoice {
  name: string
  prints: Voiceprint[]
}

/** The measure of each participant's voice in one meeting. */
export type MeetingVoiceprints = Partial<Record<ParticipantKey, Voiceprint>>

// How alike two measures are when they are the same person. Measured on recordings cut in two: the same person
// scored 0.70 or more, two different people 0.45 at most. A wrong name is worse than "Participant 1", so the line
// sits nearer the same-person side.
export const SAME_PERSON_SCORE = 0.6
// A person sounds different on another microphone or with a cold, so several measures are kept, the newest ones.
export const MOST_PRINTS_OF_A_VOICE = 5
// Naming the same participant of the same meeting twice adds nothing new.
const SAME_MEASURE_SCORE = 0.999

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** From -1 to 1, for measures of length 1: the nearer to 1, the more alike the two voices. */
export function similarity(a: Voiceprint, b: Voiceprint) {
  if (a.length !== b.length) return 0
  return a.reduce((total, value, index) => total + value * b[index], 0)
}

const scoreAgainst = (print: Voiceprint, voice: KnownVoice) => Math.max(...voice.prints.map((known) => similarity(print, known)))

/**
 * The name of each participant whose voice is one of the `known` ones. Each name goes to one participant only, the
 * one that sounds most like it, and never a name in `taken` (the user's own, the group's, the ones of the other
 * participants): two speakers of a meeting cannot be called the same.
 */
export function recognize(prints: MeetingVoiceprints, known: KnownVoice[], taken: string[] = []): Record<ParticipantKey, string> {
  const free = known.filter((voice) => voice.prints.length && !taken.some((name) => sameName(name, voice.name)))
  const matches = (Object.entries(prints) as [ParticipantKey, Voiceprint][])
    .flatMap(([participant, print]) => free.map((voice) => ({ participant, name: voice.name, score: scoreAgainst(print, voice) })))
    .filter((match) => match.score >= SAME_PERSON_SCORE)
    .sort((a, b) => b.score - a.score)
  const names: Record<ParticipantKey, string> = {}
  for (const { participant, name } of matches) {
    if (names[participant] || Object.values(names).includes(name)) continue
    names[participant] = name
  }
  return names
}

/** The known voices with `print` added to the ones of `name`, who becomes known if they were not. */
export function remembered(known: KnownVoice[], name: string, print: Voiceprint): KnownVoice[] {
  const voice = known.find((each) => sameName(each.name, name))
  if (!voice) return [...known, { name, prints: [print] }]
  if (voice.prints.some((kept) => similarity(kept, print) >= SAME_MEASURE_SCORE)) return known
  const prints = [...voice.prints, print].slice(-MOST_PRINTS_OF_A_VOICE)
  return known.map((each) => (each === voice ? { name: voice.name, prints } : each))
}

export const forgotten = (known: KnownVoice[], name: string) => known.filter((voice) => !sameName(voice.name, name))

const isVoiceprint = (value: unknown): value is Voiceprint => Array.isArray(value) && value.length > 0 && value.every((each) => typeof each === 'number' && Number.isFinite(each))

function parsed(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '')
  } catch {
    return undefined
  }
}

/** What a file of known voices holds; nothing when it is missing or damaged. */
export function parseKnownVoices(text: string | undefined): KnownVoice[] {
  const saved = parsed(text)
  if (!Array.isArray(saved)) return []
  return saved.flatMap((voice: Partial<KnownVoice> | null) => {
    if (typeof voice?.name !== 'string' || !voice.name.trim() || !Array.isArray(voice.prints)) return []
    const prints = voice.prints.filter(isVoiceprint)
    return prints.length ? [{ name: voice.name, prints }] : []
  })
}

export function parseMeetingVoiceprints(text: string | undefined): MeetingVoiceprints {
  const saved = parsed(text)
  if (!saved || typeof saved !== 'object') return {}
  return Object.fromEntries(Object.entries(saved).filter(([key, print]) => isParticipant(key) && isVoiceprint(print)))
}

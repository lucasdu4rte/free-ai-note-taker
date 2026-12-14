// Pure code shared by the main process and the windows, so it must not import Node or DOM modules.

/** One of the people heard through the computer, told apart from the others by voice: `p1` is the first to speak. */
export type ParticipantKey = `p${number}`

/**
 * Who a transcript can tell apart: the person who recorded the meeting, each participant whose voice was told apart,
 * and `others` for whoever was heard through the computer without being told apart.
 */
export type Speaker = 'me' | 'others' | ParticipantKey

/** What each speaker is called in one meeting's transcript, as in `[00:12] Me: …`. No two speakers share a name. */
export interface SpeakerNames {
  me: string
  others: string
  [participant: ParticipantKey]: string
}

export const MAX_SPEAKER_NAME_LENGTH = 40

interface LanguageNames {
  me: string
  others: string
  /** What comes before a participant's number, as in "Participante 2". */
  participant: string
}

// One entry per language offered for the meeting audio and the summary (CONTENT_LANGUAGES).
const NAMES_BY_LANGUAGE: Record<string, LanguageNames> = {
  pt: { me: 'Eu', others: 'Participantes', participant: 'Participante' },
  en: { me: 'Me', others: 'Others', participant: 'Speaker' },
  es: { me: 'Yo', others: 'Participantes', participant: 'Participante' },
  fr: { me: 'Moi', others: 'Participants', participant: 'Participant' },
  de: { me: 'Ich', others: 'Teilnehmende', participant: 'Person' },
  it: { me: 'Io', others: 'Partecipanti', participant: 'Partecipante' },
  nl: { me: 'Ik', others: 'Deelnemers', participant: 'Deelnemer' },
  pl: { me: 'Ja', others: 'Uczestnicy', participant: 'Uczestnik' },
  ru: { me: 'Я', others: 'Участники', participant: 'Участник' },
  uk: { me: 'Я', others: 'Учасники', participant: 'Учасник' },
  tr: { me: 'Ben', others: 'Katılımcılar', participant: 'Katılımcı' },
  ar: { me: 'أنا', others: 'المشاركون', participant: 'المشارك' },
  hi: { me: 'मैं', others: 'प्रतिभागी', participant: 'प्रतिभागी' },
  zh: { me: '我', others: '参会者', participant: '参会者' },
  ja: { me: '自分', others: '参加者', participant: '参加者' },
  ko: { me: '나', others: '참석자', participant: '참석자' },
}
const FALLBACK_LANGUAGE = 'en'

const PARTICIPANT_KEY = /^p([1-9]\d*)$/

export const participantKey = (number: number): ParticipantKey => `p${number}`
export const isParticipant = (speaker: unknown): speaker is ParticipantKey => typeof speaker === 'string' && PARTICIPANT_KEY.test(speaker)
const participantNumber = (key: ParticipantKey) => Number(key.slice(1))

/** Every speaker a meeting names: the user, the others as a group, then the participants in the order they first spoke. */
export function speakersIn(names: SpeakerNames): Speaker[] {
  const participants = Object.keys(names).filter(isParticipant)
  return ['me', 'others', ...participants.sort((a, b) => participantNumber(a) - participantNumber(b))]
}

const languageNames = (language: string) => NAMES_BY_LANGUAGE[language] ?? NAMES_BY_LANGUAGE[FALLBACK_LANGUAGE]

/** What a participant nobody named yet is called in a transcript in `language`, as in "Participante 2". */
export const participantName = (language: string, number: number) => `${languageNames(language).participant} ${number}`

const UNNAMED_PARTICIPANT = new RegExp(`^(?:${[...new Set(Object.values(NAMES_BY_LANGUAGE).map((names) => names.participant))].join('|')}) [1-9]\\d*$`, 'iu')

/** Whether `name` is what a participant nobody named is called, in any of the languages. */
export const isUnnamedParticipant = (name: string) => UNNAMED_PARTICIPANT.test(name.trim())

// A name goes into the transcript file, between the time mark and the colon, and into the prompts sent to the AI:
// nothing that could end the label early, start a new line or read as an instruction's punctuation is kept.
const NOT_PART_OF_A_NAME = /[^\p{L}\p{M}\p{N} .'’-]/gu
const HAS_A_LETTER = /\p{L}/u

const sameName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase()

/** The name as it may be saved and written to a transcript; '' when nothing usable was typed. */
export function cleanSpeakerName(name: unknown) {
  if (typeof name !== 'string') return ''
  const tidy = name.normalize('NFC').replace(NOT_PART_OF_A_NAME, ' ').replace(/\s+/g, ' ').trim()
  const cut = [...tidy].slice(0, MAX_SPEAKER_NAME_LENGTH).join('').trim()
  return HAS_A_LETTER.test(cut) ? cut : ''
}

/** The names for a transcript in `language`. The user's lines carry `userName` when there is one that cannot be taken for the others. */
export function speakerNames(language: string, userName: unknown = ''): SpeakerNames {
  const { me, others } = languageNames(language)
  const own = cleanSpeakerName(userName)
  return own && !sameName(own, others) ? { me: own, others } : { me, others }
}

/** True when the user's lines carry a name they typed, not the word for "me" of some language. */
export const hasOwnName = ({ me }: SpeakerNames) => !Object.values(NAMES_BY_LANGUAGE).some((names) => names.me === me)

const isSpeakerName = (name: unknown): name is string => typeof name === 'string' && name !== '' && cleanSpeakerName(name) === name

/** The speaker already called `name` in a meeting, whatever the capitals. */
export const speakerCalled = (names: SpeakerNames, name: string) => speakersIn(names).find((speaker) => sameName(names[speaker], name))

// A participant whose saved name is not clean, or is someone else's, is left out: its lines read as plain text.
function withSavedParticipants(names: SpeakerNames, saved: object) {
  for (const [key, name] of Object.entries(saved)) {
    if (isParticipant(key) && isSpeakerName(name) && !speakerCalled(names, name)) names[key] = name
  }
  return names
}

/**
 * Reads the names saved next to a transcript. Anything without two different, clean names for the user and the others
 * counts as no names.
 */
export function parseSpeakerNames(json: string | undefined): SpeakerNames | undefined {
  if (!json) return undefined
  try {
    const saved: unknown = JSON.parse(json)
    if (typeof saved !== 'object' || saved === null || !('me' in saved) || !('others' in saved)) return undefined
    const { me, others } = saved
    return isSpeakerName(me) && isSpeakerName(others) && !sameName(me, others) ? withSavedParticipants({ me, others }, saved) : undefined
  } catch {
    return undefined
  }
}

const NAME_END = ': '

export const withSpeaker = (text: string, name: string | undefined) => (name ? `${name}${NAME_END}${text}` : text)

/** What comes after a line's time mark, split into who said it and what was said. Only the meeting's own names count as a speaker. */
export function splitSpeaker(text: string, names: SpeakerNames | undefined): { speaker?: Speaker; text: string } {
  if (!names) return { text }
  const speaker = speakersIn(names).find((each) => text.startsWith(`${names[each]}${NAME_END}`))
  if (!speaker) return { text }
  return { speaker, text: text.slice(names[speaker].length + NAME_END.length) }
}

const TIME_MARK_AND_SPACE = /^\[[\d:]+\]\s*/

/** A transcript line without the name of who said it, so a search for a word does not find every line of a person called that. */
export function withoutSpeaker(line: string, names: SpeakerNames | undefined) {
  const mark = line.match(TIME_MARK_AND_SPACE)?.[0]
  if (!mark) return line
  return `${mark}${splitSpeaker(line.slice(mark.length), names).text}`
}

/**
 * The meeting's names after `speaker` is called `name` (a clean name). A participant given the name of someone else
 * in the meeting becomes that person, and leaves the names. Undefined when the name is someone else's and `speaker`
 * is the user or the others as a group, who cannot become another speaker.
 */
export function renamedSpeakers(names: SpeakerNames, speaker: Speaker, name: string): SpeakerNames | undefined {
  const alreadyCalled = speakerCalled(names, name)
  if (!alreadyCalled || alreadyCalled === speaker) return { ...names, [speaker]: name }
  if (!isParticipant(speaker)) return undefined
  const { [speaker]: _joined, ...others } = names
  return others
}

/** The transcript with every line of `speaker` starting with `name` instead. `names` are the ones it was written with. */
export function renameInTranscript(transcript: string, names: SpeakerNames, speaker: Speaker, name: string) {
  return transcript
    .split('\n')
    .map((line) => {
      const mark = line.match(TIME_MARK_AND_SPACE)?.[0]
      if (!mark) return line
      const said = splitSpeaker(line.slice(mark.length), names)
      return said.speaker === speaker ? `${mark}${withSpeaker(said.text, name)}` : line
    })
    .join('\n')
}

const escapeForRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A text written from the transcript (the summary) with `from` replaced by `to` wherever it stands as a whole name:
 * "Participante 1" is not found inside "Participante 10", nor "Ana" inside "Ana Paula" when that is the new name.
 */
export function renameInText(text: string, from: string, to: string) {
  const wholeName = new RegExp(`(?<![\\p{L}\\p{N}])${escapeForRegExp(from)}(?![\\p{L}\\p{N}])`, 'gu')
  return text.replace(wholeName, (found, at: number) => (text.startsWith(to, at) ? found : to))
}

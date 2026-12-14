// Pure code shared by the main process and the windows, so it must not import Node or DOM modules.

/** Who a transcript can tell apart: the person who recorded the meeting, and everyone heard through the computer. */
export type Speaker = 'me' | 'others'

/** What each speaker is called in one meeting's transcript, as in `[00:12] Me: …`. */
export type SpeakerNames = Record<Speaker, string>

export const SPEAKERS: Speaker[] = ['me', 'others']
export const MAX_SPEAKER_NAME_LENGTH = 40

// One entry per language offered for the meeting audio and the summary (CONTENT_LANGUAGES).
const NAMES_BY_LANGUAGE: Record<string, SpeakerNames> = {
  pt: { me: 'Eu', others: 'Participantes' },
  en: { me: 'Me', others: 'Others' },
  es: { me: 'Yo', others: 'Participantes' },
  fr: { me: 'Moi', others: 'Participants' },
  de: { me: 'Ich', others: 'Teilnehmende' },
  it: { me: 'Io', others: 'Partecipanti' },
  nl: { me: 'Ik', others: 'Deelnemers' },
  pl: { me: 'Ja', others: 'Uczestnicy' },
  ru: { me: 'Я', others: 'Участники' },
  uk: { me: 'Я', others: 'Учасники' },
  tr: { me: 'Ben', others: 'Katılımcılar' },
  ar: { me: 'أنا', others: 'المشاركون' },
  hi: { me: 'मैं', others: 'प्रतिभागी' },
  zh: { me: '我', others: '参会者' },
  ja: { me: '自分', others: '参加者' },
  ko: { me: '나', others: '참석자' },
}
const FALLBACK_LANGUAGE = 'en'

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
  const names = NAMES_BY_LANGUAGE[language] ?? NAMES_BY_LANGUAGE[FALLBACK_LANGUAGE]
  const own = cleanSpeakerName(userName)
  return own && !sameName(own, names.others) ? { ...names, me: own } : names
}

/** True when the user's lines carry a name they typed, not the word for "me" of some language. */
export const hasOwnName = ({ me }: SpeakerNames) => !Object.values(NAMES_BY_LANGUAGE).some((names) => names.me === me)

const isSpeakerName = (name: unknown): name is string => typeof name === 'string' && name !== '' && cleanSpeakerName(name) === name

/** Reads the names saved next to a transcript. Anything that is not two different, clean names counts as no names. */
export function parseSpeakerNames(json: string | undefined): SpeakerNames | undefined {
  if (!json) return undefined
  try {
    const saved: unknown = JSON.parse(json)
    if (typeof saved !== 'object' || saved === null || !('me' in saved) || !('others' in saved)) return undefined
    const { me, others } = saved
    return isSpeakerName(me) && isSpeakerName(others) && !sameName(me, others) ? { me, others } : undefined
  } catch {
    return undefined
  }
}

const NAME_END = ': '

export const withSpeaker = (text: string, name: string | undefined) => (name ? `${name}${NAME_END}${text}` : text)

/** What comes after a line's time mark, split into who said it and what was said. Only the meeting's own names count as a speaker. */
export function splitSpeaker(text: string, names: SpeakerNames | undefined): { speaker?: Speaker; text: string } {
  if (!names) return { text }
  const speaker = SPEAKERS.find((each) => text.startsWith(`${names[each]}${NAME_END}`))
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

// Pure code shared by the main process and the windows, so it must not import Node or DOM modules.

/** A moment of a meeting the user marked while recording it, with what they wrote about it, if anything. */
export interface Moment {
  /** Where in the recording, in seconds. */
  seconds: number
  note: string
}

export const MAX_MOMENT_NOTE_LENGTH = 200
// A mark every eighteen seconds of a one-hour meeting: past this, marking says nothing about what matters.
export const MAX_MOMENTS = 200
// The mark is made after hearing what matters, so playing it starts a little before.
export const MOMENT_LEAD_SECONDS = 15

/** A note as it is kept: one line, without the spaces around it, cut to what fits. */
export function cleanMomentNote(note: unknown) {
  if (typeof note !== 'string') return ''
  const oneLine = note.normalize('NFC').replace(/\s+/g, ' ').trim()
  return [...oneLine].slice(0, MAX_MOMENT_NOTE_LENGTH).join('').trim()
}

const isMoment = (value: Partial<Moment> | null): value is Moment => typeof value?.seconds === 'number' && Number.isFinite(value.seconds) && value.seconds >= 0

/** What a meeting's file of moments holds, in the order they happened; nothing when it is missing or damaged. */
export function parseMoments(text: string | undefined): Moment[] {
  try {
    const saved: unknown = JSON.parse(text ?? '')
    if (!Array.isArray(saved)) return []
    return saved
      .filter(isMoment)
      .map(({ seconds, note }) => ({ seconds, note: cleanMomentNote(note) }))
      .sort((a, b) => a.seconds - b.seconds)
      .slice(0, MAX_MOMENTS)
  } catch {
    return []
  }
}

/** Where playing a moment starts: a little before it, for what was said to be heard from its start. */
export const momentPlaysFrom = (moment: Moment) => Math.max(0, moment.seconds - MOMENT_LEAD_SECONDS)

import { MEETING_ID } from '../meetings/meeting-files.ts'

const MAX_TITLE_LENGTH = 120

/** The meeting folder name for a moment, in the computer's own time: the same shape a recording gets. */
export const meetingIdAt = (moment: Date) => moment.toLocaleString('sv').replaceAll(':', '-')

// A file whose date the system cannot tell (or tells as year 30000) is filed under the moment it was imported.
const usableMoment = (moment: Date) => (MEETING_ID.test(meetingIdAt(moment)) ? moment : new Date())

/** The id for a file last changed at `moment`: that second, or the first free one after it. */
export function freeMeetingId(moment: Date, isTaken: (id: string) => boolean) {
  const start = usableMoment(moment).getTime()
  for (let second = 0; ; second++) {
    const id = meetingIdAt(new Date(start + second * 1000))
    if (!isTaken(id)) return id
  }
}

/** The meeting title for a file: its name without the extension, on one line. Empty when nothing readable is left. */
export function titleFromFileName(fileName: string) {
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  // macOS hands out names with the accents apart from their letters, which would not match a search typed on a keyboard.
  const oneLine = stem
    .normalize('NFC')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
  return Array.from(oneLine).slice(0, MAX_TITLE_LENGTH).join('').trim()
}

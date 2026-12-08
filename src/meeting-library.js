import fs from 'node:fs'
import path from 'node:path'
import { FILES, MEETING_ID, readIfExists } from './meeting-files.js'
import { parseSummary, summaryPreview } from './notes.js'
import { HEADER_BYTES, SAMPLE_RATE } from './wav.js'
import { t } from './i18n.js'

const MAX_MATCHES_PER_MEETING = 5

export const audioSeconds = (file) => (fs.existsSync(file) ? (fs.statSync(file).size - HEADER_BYTES) / (SAMPLE_RATE * 2) : 0)

export function readMeetingText(meetingDir) {
  const file = (name) => readIfExists(path.join(meetingDir, name))
  return { summary: file(FILES.summary), transcript: file(FILES.transcript) ?? file(FILES.rawTranscript) }
}

// hiddenIds names meetings that must not show yet, like the one being recorded.
export function createMeetingLibrary(notesDir, { hiddenIds = () => [] } = {}) {
  const dirOf = (id) => {
    if (!MEETING_ID.test(id)) throw new Error(t('error.invalidMeeting', { id }))
    return path.join(notesDir(), id)
  }
  const isHidden = (id) => hiddenIds().includes(id)

  function info(id) {
    const file = (name) => path.join(dirOf(id), name)
    const summary = readIfExists(file(FILES.summary))
    return {
      id,
      title: readIfExists(file(FILES.title)) || parseSummary(summary).title,
      preview: summaryPreview(summary),
      minutes: Math.max(1, Math.round(audioSeconds(file(FILES.audio)) / 60)),
      hasSummary: summary !== undefined,
      locked: fs.existsSync(file(FILES.lock)),
    }
  }

  function list() {
    if (!fs.existsSync(notesDir())) return []
    return fs.readdirSync(notesDir()).filter((name) => MEETING_ID.test(name) && !isHidden(name)).sort().reverse().map(info)
  }

  function read(id) {
    if (isHidden(id) || !fs.existsSync(dirOf(id))) throw new Error(t('error.meetingNotFound', { id }))
    return readMeetingText(dirOf(id))
  }

  function search(query) {
    const needle = String(query ?? '').trim().toLowerCase()
    if (!needle) throw new Error(t('error.emptySearch'))
    return list().flatMap((meeting) => {
      const { summary = '', transcript = '' } = read(meeting.id)
      const lines = [meeting.title, ...summary.split('\n'), ...transcript.split('\n')].filter((line) => line?.toLowerCase().includes(needle))
      return lines.length ? [{ id: meeting.id, title: meeting.title, matches: lines.slice(0, MAX_MATCHES_PER_MEETING).map((line) => line.trim()) }] : []
    })
  }

  return { list, read, search }
}

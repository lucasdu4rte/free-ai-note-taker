import fs from 'node:fs'
import path from 'node:path'
import { FILES, MEETING_ID, readIfExists } from './meeting-files.ts'
import { parseSummary, summaryPreview } from '../../shared/notes.ts'
import { HEADER_BYTES, SAMPLE_RATE } from '../processing/wav.ts'
import { t } from '../../shared/i18n.ts'
import { foldText } from '../../shared/search.ts'
import { parseSpeakerNames, withoutSpeaker } from '../../shared/speakers.ts'
import type { MeetingContent, MeetingInfo, MeetingSearchHit, MeetingSearchHits, MeetingSearchResult, MeetingSearchSource, MeetingTasks } from '../../shared/types.ts'

export interface MeetingLibrary {
  list: () => MeetingInfo[]
  read: (id: string) => MeetingContent
  search: (query: string) => MeetingSearchResult[]
  /** The same search, saying where each matching line was found. */
  searchLines: (query: string) => MeetingSearchHits[]
  /** The tasks written in each summary, done or not. Meetings without tasks are left out. */
  tasks: () => MeetingTasks[]
}

const MAX_MATCHES_PER_MEETING = 5

export const audioSeconds = (file: string) => (fs.existsSync(file) ? (fs.statSync(file).size - HEADER_BYTES) / (SAMPLE_RATE * 2) : 0)

export function readMeetingText(meetingDir: string): MeetingContent {
  const file = (name: string) => readIfExists(path.join(meetingDir, name))
  const speakers = parseSpeakerNames(file(FILES.speakers))
  return { summary: file(FILES.summary), transcript: file(FILES.transcript) ?? file(FILES.rawTranscript), ...(speakers && { speakers }) }
}

// hiddenIds names meetings that must not show yet, like the one being recorded.
export function createMeetingLibrary(notesDir: () => string, { hiddenIds = () => [] }: { hiddenIds?: () => (string | undefined)[] } = {}): MeetingLibrary {
  const dirOf = (id: string) => {
    if (!MEETING_ID.test(id)) throw new Error(t('error.invalidMeeting', { id }))
    return path.join(notesDir(), id)
  }
  const isHidden = (id: string) => hiddenIds().includes(id)

  function info(id: string): MeetingInfo {
    const file = (name: string) => path.join(dirOf(id), name)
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

  function list(): MeetingInfo[] {
    if (!fs.existsSync(notesDir())) return []
    return fs
      .readdirSync(notesDir())
      .filter((name) => MEETING_ID.test(name) && !isHidden(name))
      .sort()
      .reverse()
      .map(info)
  }

  function read(id: string) {
    if (isHidden(id) || !fs.existsSync(dirOf(id))) throw new Error(t('error.meetingNotFound', { id }))
    return readMeetingText(dirOf(id))
  }

  function searchLines(query: string): MeetingSearchHits[] {
    const needle = foldText(String(query ?? '').trim())
    if (!needle) throw new Error(t('error.emptySearch'))
    const hitsIn = (source: MeetingSearchSource, text: string, searched = (line: string) => line): MeetingSearchHit[] =>
      text.split('\n').flatMap((line, index) => (foldText(searched(line)).includes(needle) ? [{ source, line: index, text: line.trim() }] : []))
    return list().flatMap((meeting) => {
      const { summary = '', transcript = '', speakers } = read(meeting.id)
      if (!foldText(`${meeting.title}\n${summary}\n${transcript}`).includes(needle)) return []
      const said = hitsIn('transcript', transcript, (line) => withoutSpeaker(line, speakers))
      const hits = [...hitsIn('title', meeting.title), ...hitsIn('summary', summary), ...said]
      return hits.length ? [{ id: meeting.id, title: meeting.title, hits: hits.slice(0, MAX_MATCHES_PER_MEETING), ...(speakers && { speakers }) }] : []
    })
  }

  const search = (query: string): MeetingSearchResult[] => searchLines(query).map(({ id, title, hits }) => ({ id, title, matches: hits.map((hit) => hit.text) }))

  function tasks(): MeetingTasks[] {
    return list().flatMap(({ id, title }) => {
      const items = parseSummary(readIfExists(path.join(dirOf(id), FILES.summary))).sections.flatMap((section) => section.items)
      const found = items.flatMap((item) => (item.kind === 'task' ? [{ index: item.index, done: item.done, text: item.text }] : []))
      return found.length ? [{ id, title, hasAudio: fs.existsSync(path.join(dirOf(id), FILES.audio)), tasks: found }] : []
    })
  }

  return { list, read, search, searchLines, tasks }
}

// The moments of a meeting the user marked while recording it.
import fs from 'node:fs'
import path from 'node:path'
import { MAX_MOMENTS, cleanMomentNote, parseMoments } from '../../shared/moments.ts'
import { FILES, readIfExists } from './meeting-files.ts'
import type { Moment } from '../../shared/moments.ts'

const momentsFile = (meetingDir: string) => path.join(meetingDir, FILES.moments)

/** In the order they happened. A file that cannot be read counts as no moments, so the meeting still opens. */
export const readMoments = (meetingDir: string) => parseMoments(readIfExists(momentsFile(meetingDir)))

function writeMoments(meetingDir: string, moments: Moment[]) {
  if (moments.length) fs.writeFileSync(momentsFile(meetingDir), `${JSON.stringify(moments, null, 2)}\n`)
  else fs.rmSync(momentsFile(meetingDir), { force: true })
}

/** Marks `seconds` of the recording. Returns the moment's place among the meeting's, or undefined when it has too many. */
export function addMoment(meetingDir: string, seconds: number) {
  const moments = readMoments(meetingDir)
  if (moments.length >= MAX_MOMENTS) return undefined
  const moment = { seconds, note: '' }
  const kept = [...moments, moment].sort((a, b) => a.seconds - b.seconds)
  writeMoments(meetingDir, kept)
  return kept.indexOf(moment)
}

export function noteMoment(meetingDir: string, index: number, note: unknown) {
  const moments = readMoments(meetingDir)
  if (!moments[index]) return
  moments[index].note = cleanMomentNote(note)
  writeMoments(meetingDir, moments)
}

export function removeMoment(meetingDir: string, index: number) {
  writeMoments(
    meetingDir,
    readMoments(meetingDir).filter((_moment, each) => each !== index),
  )
}

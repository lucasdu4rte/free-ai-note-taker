import fs from 'node:fs'
import path from 'node:path'
import { MEETING_ID } from '../processing/pipeline.ts'
import { clearProcessingMark } from './processing-mark.ts'
import type { ImportResult } from '../../shared/types.ts'

const isDirectory = (dir: string) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false

export async function copyMeetingAtomically(fromDir: string, notesDir: string, id: string) {
  const partDir = path.join(notesDir, `.${id}.part`)
  await fs.promises.rm(partDir, { recursive: true, force: true })
  await fs.promises.cp(fromDir, partDir, { recursive: true })
  // A copy of a meeting that another computer was processing is not a run cut short here.
  clearProcessingMark(partDir)
  await fs.promises.rename(partDir, path.join(notesDir, id))
}

export function findMeetingFolders(sourceDir: string) {
  if (MEETING_ID.test(path.basename(sourceDir))) return [sourceDir]
  return fs
    .readdirSync(sourceDir)
    .filter((name) => MEETING_ID.test(name) && isDirectory(path.join(sourceDir, name)))
    .sort()
    .map((name) => path.join(sourceDir, name))
}

export async function importMeetings({ sourceDir, notesDir }: { sourceDir: string; notesDir: string }) {
  const result: ImportResult = { imported: [], existing: [] }
  if (path.resolve(sourceDir) === path.resolve(notesDir)) return result
  await fs.promises.mkdir(notesDir, { recursive: true })
  for (const folder of findMeetingFolders(sourceDir)) {
    const id = path.basename(folder)
    if (fs.existsSync(path.join(notesDir, id))) {
      result.existing.push(id)
      continue
    }
    await copyMeetingAtomically(folder, notesDir, id)
    result.imported.push(id)
  }
  return result
}

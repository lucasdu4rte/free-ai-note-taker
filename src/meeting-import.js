import fs from 'node:fs'
import path from 'node:path'
import { MEETING_ID } from './pipeline.js'

const isDirectory = (dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false

export async function copyMeetingAtomically(fromDir, notesDir, id) {
  const partDir = path.join(notesDir, `.${id}.part`)
  await fs.promises.rm(partDir, { recursive: true, force: true })
  await fs.promises.cp(fromDir, partDir, { recursive: true })
  await fs.promises.rename(partDir, path.join(notesDir, id))
}

export function findMeetingFolders(sourceDir) {
  if (MEETING_ID.test(path.basename(sourceDir))) return [sourceDir]
  return fs.readdirSync(sourceDir)
    .filter((name) => MEETING_ID.test(name) && isDirectory(path.join(sourceDir, name)))
    .sort()
    .map((name) => path.join(sourceDir, name))
}

export async function importMeetings({ sourceDir, notesDir }) {
  const result = { imported: [], existing: [] }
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

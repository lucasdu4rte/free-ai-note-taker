import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findMeetingFolders, importMeetings } from '../src/main/meetings/meeting-import.ts'
import { hasProcessingMark, markProcessing } from '../src/main/meetings/processing-mark.ts'

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-import-'))

function writeMeeting(parent: string, id: string, summary = 'summary') {
  const dir = path.join(parent, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'resumo.md'), summary)
  return dir
}

test('a folder of meetings imports the new ones and skips the existing', async () => {
  const sourceDir = tempDir()
  const notesDir = tempDir()
  writeMeeting(sourceDir, '2026-01-01 10-00-00', 'from source')
  writeMeeting(sourceDir, '2026-01-02 10-00-00', 'from source')
  writeMeeting(notesDir, '2026-01-02 10-00-00', 'already here')

  const result = await importMeetings({ sourceDir, notesDir })

  assert.deepEqual(result, { imported: ['2026-01-01 10-00-00'], existing: ['2026-01-02 10-00-00'] })
  assert.equal(fs.readFileSync(path.join(notesDir, '2026-01-01 10-00-00', 'resumo.md'), 'utf8'), 'from source')
  assert.equal(fs.readFileSync(path.join(notesDir, '2026-01-02 10-00-00', 'resumo.md'), 'utf8'), 'already here')
})

test('a single meeting folder can be picked directly', async () => {
  const parent = tempDir()
  const notesDir = tempDir()
  const sourceDir = writeMeeting(parent, '2026-01-03 09-00-00')

  const result = await importMeetings({ sourceDir, notesDir })

  assert.deepEqual(result, { imported: ['2026-01-03 09-00-00'], existing: [] })
  assert.ok(fs.existsSync(path.join(notesDir, '2026-01-03 09-00-00', 'resumo.md')))
})

test('a meeting that was being processed elsewhere arrives without the mark of that run', async () => {
  const sourceDir = tempDir()
  const notesDir = tempDir()
  const meeting = writeMeeting(sourceDir, '2026-01-04 09-00-00')
  markProcessing(meeting)

  await importMeetings({ sourceDir, notesDir })

  assert.equal(hasProcessingMark(path.join(notesDir, '2026-01-04 09-00-00')), false)
  assert.equal(hasProcessingMark(meeting), true)
  assert.ok(fs.existsSync(path.join(notesDir, '2026-01-04 09-00-00', 'resumo.md')))
})

test('other files and folders are ignored', () => {
  const sourceDir = tempDir()
  fs.mkdirSync(path.join(sourceDir, 'notas'))
  fs.writeFileSync(path.join(sourceDir, 'foo.txt'), 'x')
  fs.mkdirSync(path.join(sourceDir, '.2026-01-01 10-00-00.part'))

  assert.deepEqual(findMeetingFolders(sourceDir), [])
})

test("importing the app's own folder does nothing", async () => {
  const notesDir = tempDir()
  writeMeeting(notesDir, '2026-01-01 10-00-00')

  assert.deepEqual(await importMeetings({ sourceDir: notesDir, notesDir }), { imported: [], existing: [] })
})

test('a leftover .part folder is replaced', async () => {
  const sourceDir = tempDir()
  const notesDir = tempDir()
  writeMeeting(sourceDir, '2026-01-01 10-00-00')
  const leftover = path.join(notesDir, '.2026-01-01 10-00-00.part')
  fs.mkdirSync(leftover)
  fs.writeFileSync(path.join(leftover, 'lixo.txt'), 'junk')

  await importMeetings({ sourceDir, notesDir })

  assert.ok(!fs.existsSync(leftover))
  assert.ok(!fs.existsSync(path.join(notesDir, '2026-01-01 10-00-00', 'lixo.txt')))
  assert.ok(fs.existsSync(path.join(notesDir, '2026-01-01 10-00-00', 'resumo.md')))
})

test('copying meetings lets the app keep running in the meantime', async () => {
  const sourceDir = tempDir()
  const notesDir = tempDir()
  for (let day = 1; day <= 9; day++) {
    const dir = writeMeeting(sourceDir, `2026-01-0${day} 10-00-00`)
    fs.writeFileSync(path.join(dir, 'audio.wav'), Buffer.alloc(2 * 1024 * 1024))
  }
  let appRanDuringImport = false
  setImmediate(() => (appRanDuringImport = true))

  const pending = importMeetings({ sourceDir, notesDir })
  const appRanBeforeImportReturned = appRanDuringImport
  const result = await pending

  assert.equal(appRanBeforeImportReturned, false)
  assert.equal(appRanDuringImport, true)
  assert.equal(result.imported.length, 9)
})

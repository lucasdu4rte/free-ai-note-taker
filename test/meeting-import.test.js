import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findMeetingFolders, importMeetings } from '../src/meeting-import.js'

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-import-'))

function writeMeeting(parent, id, summary = 'summary') {
  const dir = path.join(parent, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'resumo.md'), summary)
  return dir
}

test('a folder of meetings imports the new ones and skips the existing', () => {
  const sourceDir = tempDir()
  const notesDir = tempDir()
  writeMeeting(sourceDir, '2026-01-01 10-00-00', 'from source')
  writeMeeting(sourceDir, '2026-01-02 10-00-00', 'from source')
  writeMeeting(notesDir, '2026-01-02 10-00-00', 'already here')

  const result = importMeetings({ sourceDir, notesDir })

  assert.deepEqual(result, { imported: ['2026-01-01 10-00-00'], existing: ['2026-01-02 10-00-00'] })
  assert.equal(fs.readFileSync(path.join(notesDir, '2026-01-01 10-00-00', 'resumo.md'), 'utf8'), 'from source')
  assert.equal(fs.readFileSync(path.join(notesDir, '2026-01-02 10-00-00', 'resumo.md'), 'utf8'), 'already here')
})

test('a single meeting folder can be picked directly', () => {
  const parent = tempDir()
  const notesDir = tempDir()
  const sourceDir = writeMeeting(parent, '2026-01-03 09-00-00')

  const result = importMeetings({ sourceDir, notesDir })

  assert.deepEqual(result, { imported: ['2026-01-03 09-00-00'], existing: [] })
  assert.ok(fs.existsSync(path.join(notesDir, '2026-01-03 09-00-00', 'resumo.md')))
})

test('other files and folders are ignored', () => {
  const sourceDir = tempDir()
  fs.mkdirSync(path.join(sourceDir, 'notas'))
  fs.writeFileSync(path.join(sourceDir, 'foo.txt'), 'x')
  fs.mkdirSync(path.join(sourceDir, '.2026-01-01 10-00-00.part'))

  assert.deepEqual(findMeetingFolders(sourceDir), [])
})

test("importing the app's own folder does nothing", () => {
  const notesDir = tempDir()
  writeMeeting(notesDir, '2026-01-01 10-00-00')

  assert.deepEqual(importMeetings({ sourceDir: notesDir, notesDir }), { imported: [], existing: [] })
})

test('a leftover .part folder is replaced', () => {
  const sourceDir = tempDir()
  const notesDir = tempDir()
  writeMeeting(sourceDir, '2026-01-01 10-00-00')
  const leftover = path.join(notesDir, '.2026-01-01 10-00-00.part')
  fs.mkdirSync(leftover)
  fs.writeFileSync(path.join(leftover, 'lixo.txt'), 'junk')

  importMeetings({ sourceDir, notesDir })

  assert.ok(!fs.existsSync(leftover))
  assert.ok(!fs.existsSync(path.join(notesDir, '2026-01-01 10-00-00', 'lixo.txt')))
  assert.ok(fs.existsSync(path.join(notesDir, '2026-01-01 10-00-00', 'resumo.md')))
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FILES } from '../src/main/meetings/meeting-files.ts'
import { clearProcessingMark, hasProcessingMark, markProcessing, takeInterruptedMeetings } from '../src/main/meetings/processing-mark.ts'

const FIRST = '2026-02-01 09-00-00'
const SECOND = '2026-02-02 09-00-00'

function notesWith(...ids: string[]) {
  const notesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'processing-mark-'))
  for (const id of ids) fs.mkdirSync(path.join(notesDir, id))
  return notesDir
}

const dirOf = (notesDir: string, id: string) => path.join(notesDir, id)

const isSummarized = (meetingDir: string) => fs.existsSync(path.join(meetingDir, FILES.summary))

function interrupted(notesDir: string, inUse: string[] = []) {
  return takeInterruptedMeetings(notesDir, { inUse: new Set(inUse), hasWorkLeft: (meetingDir) => !isSummarized(meetingDir) })
}

test('a run marks its meeting and takes the mark away when it ends', () => {
  const notesDir = notesWith(FIRST)

  markProcessing(dirOf(notesDir, FIRST))
  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), true)

  clearProcessingMark(dirOf(notesDir, FIRST))
  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), false)
})

test('taking away a mark that is not there is not an error', () => {
  const notesDir = notesWith(FIRST)

  clearProcessingMark(dirOf(notesDir, FIRST))

  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), false)
})

test('a mark left behind points out the meeting to resume, oldest first', () => {
  const notesDir = notesWith(SECOND, FIRST)
  markProcessing(dirOf(notesDir, SECOND))
  markProcessing(dirOf(notesDir, FIRST))

  assert.deepEqual(interrupted(notesDir), [FIRST, SECOND])
  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), true)
})

test('meetings without a mark are left alone', () => {
  const notesDir = notesWith(FIRST, SECOND)
  markProcessing(dirOf(notesDir, SECOND))

  assert.deepEqual(interrupted(notesDir), [SECOND])
})

test('a meeting cut short a second time is not resumed again and loses its mark', () => {
  const notesDir = notesWith(FIRST)
  markProcessing(dirOf(notesDir, FIRST))
  assert.deepEqual(interrupted(notesDir), [FIRST])

  markProcessing(dirOf(notesDir, FIRST))

  assert.deepEqual(interrupted(notesDir), [])
  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), false)
})

test('a resumed meeting that ended, well or badly, starts from scratch the next time it is cut short', () => {
  const notesDir = notesWith(FIRST)
  markProcessing(dirOf(notesDir, FIRST))
  markProcessing(dirOf(notesDir, FIRST))
  clearProcessingMark(dirOf(notesDir, FIRST))

  markProcessing(dirOf(notesDir, FIRST))

  assert.deepEqual(interrupted(notesDir), [FIRST])
})

test('a mark on a meeting with nothing left to do is only taken away', () => {
  const notesDir = notesWith(FIRST)
  markProcessing(dirOf(notesDir, FIRST))
  fs.writeFileSync(path.join(dirOf(notesDir, FIRST), FILES.summary), '# Pronto')

  assert.deepEqual(interrupted(notesDir), [])
  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), false)
})

test('a meeting being processed right now keeps its mark and is not handed out', () => {
  const notesDir = notesWith(FIRST, SECOND)
  markProcessing(dirOf(notesDir, FIRST))
  markProcessing(dirOf(notesDir, SECOND))

  assert.deepEqual(interrupted(notesDir, [FIRST]), [SECOND])
  assert.equal(hasProcessingMark(dirOf(notesDir, FIRST)), true)
})

test('a mark that cannot be read still gets its meeting resumed once', () => {
  const notesDir = notesWith(FIRST)
  fs.writeFileSync(path.join(dirOf(notesDir, FIRST), FILES.processing), '')

  assert.deepEqual(interrupted(notesDir), [FIRST])

  markProcessing(dirOf(notesDir, FIRST))
  assert.deepEqual(interrupted(notesDir), [])
})

test('folders that are not meetings are ignored, even with a mark inside', () => {
  const notesDir = notesWith('rascunhos', `.${FIRST}.part`)
  fs.writeFileSync(path.join(notesDir, 'rascunhos', FILES.processing), '{"resumed":false}')
  fs.writeFileSync(path.join(notesDir, `.${FIRST}.part`, FILES.processing), '{"resumed":false}')

  assert.deepEqual(interrupted(notesDir), [])
  assert.equal(fs.existsSync(path.join(notesDir, 'rascunhos', FILES.processing)), true)
})

test('a notes folder that does not exist yet has nothing to resume', () => {
  assert.deepEqual(interrupted(path.join(os.tmpdir(), 'processing-mark-missing', 'notes')), [])
})

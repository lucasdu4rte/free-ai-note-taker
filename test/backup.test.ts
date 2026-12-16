import test from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fakeDrive } from './fake-drive.ts'
import type { FakeDrive, FakeFolder } from './fake-drive.ts'
import {
  backupRound,
  changedFiles,
  createScheduler,
  createSerialQueue,
  emptyManifest,
  ensureRoot,
  loadManifest,
  rememberDeleted,
  restorableMeetings,
  restoreMeetings,
  saveManifest,
} from '../src/main/backup/backup.ts'
import type { BackupRoundOptions, Manifest, RestoreOptions, TransferProgress } from '../src/main/backup/backup.ts'

type MeetingFiles = Record<string, string | Buffer>

const MEETING = '2026-11-30 14-02-11'
const APP_PROPERTIES = { app: 'free-ai-note-taker', role: 'root' }

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'))
}

function writeMeeting(notesDir: string, id: string, files: MeetingFiles) {
  const dir = path.join(notesDir, id)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content)
  return dir
}

function audioOfMinutes(minutes: number) {
  return Buffer.alloc(44 + minutes * 60 * 16000 * 2)
}

function rootOf(drive: FakeDrive) {
  return [...drive.items.values()].find((item) => item.appProperties?.role === 'root') as FakeFolder
}

function folderOf(drive: FakeDrive, id: string) {
  return [...drive.items.values()].find((item) => item.appProperties?.meetingId === id && !item.trashed) as FakeFolder
}

function round(drive: FakeDrive, notesDir: string, manifest: Manifest, options: Partial<BackupRoundOptions> = {}) {
  return backupRound({ drive, notesDir, manifest, includeAudio: true, skipIds: () => new Set(), ...options })
}

function setup(files: MeetingFiles = {}) {
  const notesDir = tempDir()
  const meetingDir = writeMeeting(notesDir, MEETING, {
    'audio.wav': audioOfMinutes(2),
    'transcricao.md': 'hello',
    'resumo.md': '# Weekly sync\n\n## Tasks\n- [ ] send notes\n',
    ...files,
  })
  return { notesDir, meetingDir, drive: fakeDrive(), manifest: emptyManifest() }
}

test('a new meeting uploads every file and is marked complete', async () => {
  const { notesDir, drive, manifest } = setup()

  const result = await round(drive, notesDir, manifest)

  const folder = folderOf(drive, MEETING)
  assert.deepEqual(drive.namesIn(folder.id), ['audio.wav', 'resumo.md', 'transcricao.md'])
  assert.equal(folder.name, MEETING)
  assert.equal(folder.parentId, rootOf(drive).id)
  assert.deepEqual(folder.appProperties, { meetingId: MEETING, complete: 'true', title: 'Weekly sync', minutes: '2' })
  assert.deepEqual(result, { meetings: 1, files: 3 })
  assert.equal(manifest.rootFolderId, rootOf(drive).id)
})

test('marking a task re-uploads only the summary', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest)
  drive.uploads.length = 0

  fs.writeFileSync(path.join(meetingDir, 'resumo.md'), '# Weekly sync\n\n## Tasks\n- [x] send notes, done\n')
  const result = await round(drive, notesDir, manifest)

  assert.deepEqual(drive.uploads, ['resumo.md'])
  assert.deepEqual(result, { meetings: 1, files: 1 })
  assert.equal(folderOf(drive, MEETING).appProperties.complete, 'true')
})

test('a round with nothing to change touches nothing', async () => {
  const { notesDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest)
  drive.uploads.length = 0

  const result = await round(drive, notesDir, manifest)

  assert.deepEqual(drive.uploads, [])
  assert.deepEqual(result, { meetings: 0, files: 0 })
})

test('a file removed locally is removed on Drive', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup({ 'protegida.txt': '' })
  await round(drive, notesDir, manifest)
  const folder = folderOf(drive, MEETING)
  assert.ok(drive.namesIn(folder.id).includes('protegida.txt'))

  fs.rmSync(path.join(meetingDir, 'protegida.txt'))
  await round(drive, notesDir, manifest)

  assert.deepEqual(drive.removals, ['protegida.txt'])
  assert.ok(!drive.namesIn(folder.id).includes('protegida.txt'))
  assert.equal(manifest.meetings[MEETING].files['protegida.txt'], undefined)
  assert.equal(folder.appProperties.complete, 'true')
})

test('a file touched without changing is recorded so the next rounds do not hash it again', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  const file = path.join(tempDir(), 'drive-backup.json')
  await round(drive, notesDir, manifest)
  const audio = path.join(meetingDir, 'audio.wav')
  const touchedAt = new Date(Date.now() + 60_000)
  fs.utimesSync(audio, touchedAt, touchedAt)
  drive.uploads.length = 0

  await round(drive, notesDir, manifest, { onManifestChange: () => saveManifest(file, manifest) })

  assert.deepEqual(drive.uploads, [])
  assert.equal(loadManifest(file).meetings[MEETING].files['audio.wav'].mtimeMs, fs.statSync(audio).mtimeMs)
})

test('entries rebuilt from Drive get the local size and time once their checksum matches', async () => {
  const { notesDir, meetingDir, drive } = setup()
  await round(drive, notesDir, emptyManifest())
  const manifest = emptyManifest()

  await round(drive, notesDir, manifest)

  for (const name of ['audio.wav', 'resumo.md', 'transcricao.md']) {
    const { size, mtimeMs } = fs.statSync(path.join(meetingDir, name))
    assert.equal(manifest.meetings[MEETING].files[name].size, size, name)
    assert.equal(manifest.meetings[MEETING].files[name].mtimeMs, mtimeMs, name)
  }
})

test('a meeting compressed after it was sent has its WAV replaced on Drive, and a WAV beside the compressed file is never sent', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest)
  fs.writeFileSync(path.join(meetingDir, 'audio.opus'), 'compressed')

  await round(drive, notesDir, manifest)
  assert.deepEqual(drive.namesIn(folderOf(drive, MEETING).id), ['audio.opus', 'resumo.md', 'transcricao.md'])

  fs.rmSync(path.join(meetingDir, 'audio.wav'))
  assert.deepEqual(await round(drive, notesDir, manifest), { meetings: 0, files: 0 })
})

test('with audio off, the compressed audio is not sent either', async () => {
  const { notesDir, drive, manifest } = setup({ 'audio.opus': 'compressed' })
  await round(drive, notesDir, manifest, { includeAudio: false })
  assert.deepEqual(drive.namesIn(folderOf(drive, MEETING).id), ['resumo.md', 'transcricao.md'])
})

test('with audio off, audio.wav is neither sent nor removed', async () => {
  const { notesDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest, { includeAudio: false })
  const folder = folderOf(drive, MEETING)
  assert.deepEqual(drive.namesIn(folder.id), ['resumo.md', 'transcricao.md'])

  await round(drive, notesDir, manifest, { includeAudio: true })
  assert.ok(drive.namesIn(folder.id).includes('audio.wav'))

  await round(drive, notesDir, manifest, { includeAudio: false })
  assert.ok(drive.namesIn(folder.id).includes('audio.wav'))
  assert.deepEqual(drive.removals, [])
})

test('the mark of a processing run never goes to Drive', async () => {
  const { notesDir, drive, manifest } = setup({ 'processando.json': '{"resumed":false}' })

  await round(drive, notesDir, manifest)

  assert.deepEqual(drive.namesIn(folderOf(drive, MEETING).id), ['audio.wav', 'resumo.md', 'transcricao.md'])
  assert.equal(folderOf(drive, MEETING).appProperties?.complete, 'true')
})

test('changedFiles skips files whose md5 is unchanged and never lists audio when off', async () => {
  const { meetingDir } = setup()
  const stat = (name: string) => fs.statSync(path.join(meetingDir, name))
  const md5 = (name: string) =>
    crypto
      .createHash('md5')
      .update(fs.readFileSync(path.join(meetingDir, name)))
      .digest('hex')
  const entry = {
    files: {
      'transcricao.md': { fileId: 'a', size: stat('transcricao.md').size, mtimeMs: 1, md5: md5('transcricao.md') },
      'resumo.md': { fileId: 'b', size: stat('resumo.md').size, mtimeMs: stat('resumo.md').mtimeMs, md5: 'stale' },
      'gone.txt': { fileId: 'c', size: 1, mtimeMs: 1, md5: 'x' },
      'audio.wav': { fileId: 'd', size: 1, mtimeMs: 1, md5: 'x' },
    },
  }

  assert.deepEqual(await changedFiles(meetingDir, entry, { includeAudio: false }), { upload: [], remove: ['gone.txt'], md5s: {} })
  assert.deepEqual(await changedFiles(meetingDir, entry, { includeAudio: true }), { upload: ['audio.wav'], remove: ['gone.txt'], md5s: { 'audio.wav': md5('audio.wav') } })
})

test('the root folder is found by appProperties, not by name', async () => {
  const drive = fakeDrive()
  const renamed = await drive.createFolder({ name: 'Backup antigo', parentId: 'drive', appProperties: APP_PROPERTIES })
  const manifest = emptyManifest()

  const rootId = await ensureRoot(drive, manifest)

  assert.equal(rootId, renamed.id)
  assert.equal(manifest.rootFolderId, renamed.id)
  assert.equal([...drive.items.values()].length, 1)
})

test('the root folder is created when none exists and reused afterwards', async () => {
  const drive = fakeDrive()
  const manifest = emptyManifest()

  const first = await ensureRoot(drive, manifest)
  const second = await ensureRoot(drive, manifest)

  assert.equal(first, second)
  assert.equal(drive.items.get(first)!.name, 'Free AI Note Taker')
  assert.deepEqual(drive.items.get(first)!.appProperties, APP_PROPERTIES)
})

test('meetings being recorded or processed are skipped', async () => {
  const { notesDir, drive, manifest } = setup()
  writeMeeting(notesDir, '2026-11-29 09-00-00', { 'transcricao.md': 'older' })

  const result = await round(drive, notesDir, manifest, { skipIds: () => new Set([MEETING]) })

  assert.equal(folderOf(drive, MEETING), undefined)
  assert.ok(folderOf(drive, '2026-11-29 09-00-00'))
  assert.deepEqual(result, { meetings: 1, files: 1 })
})

const LATER_MEETING = '2026-12-01 09-00-00'

test('a meeting deleted after the round listed it is skipped instead of failing the round', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  writeMeeting(notesDir, LATER_MEETING, { 'transcricao.md': 'later' })
  const findFiles = drive.findFiles
  drive.findFiles = async (q) => {
    fs.rmSync(meetingDir, { recursive: true, force: true })
    return findFiles(q)
  }

  const result = await round(drive, notesDir, manifest)

  assert.equal(folderOf(drive, MEETING), undefined)
  assert.equal(folderOf(drive, LATER_MEETING).appProperties.complete, 'true')
  assert.deepEqual(result, { meetings: 1, files: 1 })
})

test('a meeting deleted while its files go up is skipped instead of failing the round', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  writeMeeting(notesDir, LATER_MEETING, { 'transcricao.md': 'later' })
  drive.beforeUpload = async () => fs.rmSync(meetingDir, { recursive: true, force: true })

  const result = await round(drive, notesDir, manifest)

  assert.notEqual(folderOf(drive, MEETING).appProperties.complete, 'true')
  assert.equal(folderOf(drive, LATER_MEETING).appProperties.complete, 'true')
  assert.deepEqual(result, { meetings: 1, files: 1 })
})

test('a meeting that starts processing during the round waits for the next one', async () => {
  const { notesDir, drive, manifest } = setup()
  writeMeeting(notesDir, LATER_MEETING, { 'transcricao.md': 'later' })
  const inUse = new Set<string>()
  drive.beforeUpload = async () => inUse.add(LATER_MEETING)

  const result = await round(drive, notesDir, manifest, { skipIds: () => inUse })

  assert.equal(folderOf(drive, LATER_MEETING), undefined)
  assert.deepEqual(result, { meetings: 1, files: 3 })
})

test('a meeting that starts processing while its files go up is not marked complete', async () => {
  const { notesDir, drive, manifest } = setup()
  const inUse = new Set<string>()
  drive.beforeUpload = async () => inUse.add(MEETING)

  await round(drive, notesDir, manifest, { skipIds: () => inUse })

  assert.notEqual(folderOf(drive, MEETING).appProperties.complete, 'true')
  assert.equal(manifest.meetings[MEETING].complete, false)

  inUse.clear()
  drive.beforeUpload = async () => {}
  await round(drive, notesDir, manifest, { skipIds: () => inUse })

  assert.equal(folderOf(drive, MEETING).appProperties.complete, 'true')
})

test('a failed round leaves the meeting incomplete and the next one finishes it', async () => {
  const { notesDir, drive, manifest } = setup()
  drive.failOnce.add('audio.wav')

  await assert.rejects(round(drive, notesDir, manifest), { message: 'network down' })

  const folder = folderOf(drive, MEETING)
  assert.notEqual(folder.appProperties.complete, 'true')

  drive.uploads.length = 0
  await round(drive, notesDir, manifest)

  assert.deepEqual(drive.uploads, ['audio.wav'])
  assert.equal(folder.appProperties.complete, 'true')
  assert.equal(drive.uploads.length, 1)
})

test('a round that stops midway has already saved the files it uploaded', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  const file = path.join(tempDir(), 'drive-backup.json')
  const saveToDisk = () => saveManifest(file, manifest)
  await round(drive, notesDir, manifest)
  saveToDisk()
  fs.writeFileSync(path.join(meetingDir, 'titulo.txt'), 'Renamed')
  fs.writeFileSync(path.join(meetingDir, 'audio.wav'), audioOfMinutes(3))
  drive.failOnce.add('audio.wav')

  await assert.rejects(round(drive, notesDir, manifest, { onManifestChange: saveToDisk }), { message: 'network down' })
  drive.uploads.length = 0
  await round(drive, notesDir, loadManifest(file))

  assert.deepEqual(drive.uploads, ['audio.wav'])
  assert.deepEqual(drive.namesIn(folderOf(drive, MEETING).id), ['audio.wav', 'resumo.md', 'titulo.txt', 'transcricao.md'])
})

test('a meeting that uploaded everything but was not marked is finished next round', async () => {
  const { notesDir, drive, manifest } = setup()
  const realUpdate = drive.updateAppProperties
  let failures = 1
  drive.updateAppProperties = async (fileId, props) => {
    if (props.complete === 'true' && failures-- > 0) throw new Error('flaky')
    return realUpdate(fileId, props)
  }

  await assert.rejects(round(drive, notesDir, manifest), { message: 'flaky' })
  drive.uploads.length = 0
  await round(drive, notesDir, manifest)

  assert.deepEqual(drive.uploads, [])
  assert.equal(folderOf(drive, MEETING).appProperties.complete, 'true')
})

test('an existing Drive folder is reused and its files are updated, not duplicated', async () => {
  const { notesDir, drive } = setup()
  await round(drive, notesDir, emptyManifest())
  const folder = folderOf(drive, MEETING)
  const before = drive.namesIn(folder.id).length

  drive.uploads.length = 0
  await round(drive, notesDir, emptyManifest())

  assert.deepEqual(drive.uploads, [])
  assert.equal(drive.namesIn(folder.id).length, before)
  assert.equal([...drive.items.values()].filter((item) => item.folder && item.appProperties!.meetingId).length, 1)
})

test('a root folder deleted on Drive gets every meeting backed up again into the new root', async () => {
  const { notesDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest)
  const oldRootId = manifest.rootFolderId
  drive.items.clear()

  await round(drive, notesDir, manifest)

  const newRoot = rootOf(drive)
  assert.notEqual(newRoot.id, oldRootId)
  assert.equal(manifest.rootFolderId, newRoot.id)
  assert.equal(folderOf(drive, MEETING).parentId, newRoot.id)
  assert.deepEqual(drive.namesIn(folderOf(drive, MEETING).id), ['audio.wav', 'resumo.md', 'transcricao.md'])
})

test('a file deleted on Drive is created again instead of failing the round', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest)
  drive.items.delete(manifest.meetings[MEETING].files['resumo.md'].fileId)

  fs.writeFileSync(path.join(meetingDir, 'resumo.md'), '# Weekly sync\n\nchanged\n')
  await round(drive, notesDir, manifest)

  const folder = folderOf(drive, MEETING)
  assert.deepEqual(drive.namesIn(folder.id), ['audio.wav', 'resumo.md', 'transcricao.md'])
  assert.equal(folder.appProperties.complete, 'true')
})

test('a meeting folder deleted on Drive is recreated with all its files', async () => {
  const { notesDir, meetingDir, drive, manifest } = setup()
  await round(drive, notesDir, manifest)
  const rootId = manifest.rootFolderId
  const oldFolder = folderOf(drive, MEETING)
  for (const item of [...drive.items.values()]) if (item.id === oldFolder.id || item.parentId === oldFolder.id) drive.items.delete(item.id)

  fs.writeFileSync(path.join(meetingDir, 'resumo.md'), '# Weekly sync\n\nchanged\n')
  await round(drive, notesDir, manifest)

  const folder = folderOf(drive, MEETING)
  assert.notEqual(folder.id, oldFolder.id)
  assert.equal(folder.parentId, rootId)
  assert.deepEqual(drive.namesIn(folder.id), ['audio.wav', 'resumo.md', 'transcricao.md'])
  assert.equal(folder.appProperties.complete, 'true')
})

for (const [how, remove] of [
  ['deleted', (drive, id) => drive.items.delete(id)],
  [
    'trashed',
    (drive, id) => {
      drive.items.get(id)!.trashed = true
    },
  ],
] as [string, (drive: FakeDrive, id: string) => unknown][]) {
  test(`an unchanged meeting whose Drive folder was ${how} is recreated`, async () => {
    const { notesDir, drive, manifest } = setup()
    await round(drive, notesDir, manifest)
    const oldFolder = folderOf(drive, MEETING)
    remove(drive, oldFolder.id)

    const result = await round(drive, notesDir, manifest)

    const folder = folderOf(drive, MEETING)
    assert.notEqual(folder.id, oldFolder.id)
    assert.deepEqual(drive.namesIn(folder.id), ['audio.wav', 'resumo.md', 'transcricao.md'])
    assert.equal(folder.appProperties.complete, 'true')
    assert.deepEqual(result, { meetings: 1, files: 3 })
  })
}

test('the title is cut to fit the 124 byte appProperties limit without splitting a character', async () => {
  const longTitle = 'é'.repeat(100)
  const { notesDir, drive, manifest } = setup({ 'titulo.txt': longTitle })

  await round(drive, notesDir, manifest)

  const { title } = folderOf(drive, MEETING).appProperties
  assert.ok(Buffer.byteLength('title') + Buffer.byteLength(title) <= 124)
  assert.ok(title.length > 50)
  assert.match(title, /^é+$/)
})

test('titulo.txt wins over the summary heading and a meeting without audio has zero minutes', async () => {
  const notesDir = tempDir()
  writeMeeting(notesDir, MEETING, { 'titulo.txt': 'My title\n', 'resumo.md': '# Other\n' })
  const drive = fakeDrive()

  await round(drive, notesDir, emptyManifest())

  assert.deepEqual(folderOf(drive, MEETING).appProperties, { meetingId: MEETING, complete: 'true', title: 'My title', minutes: '0' })
})

test('progress reports the meeting, file and fraction', async () => {
  const { notesDir, drive, manifest } = setup()
  const events: TransferProgress[] = []

  await round(drive, notesDir, manifest, { onProgress: (event) => events.push(event) })

  assert.ok(events.every((event) => event.meeting === MEETING && event.index === 1 && event.total === 1))
  assert.deepEqual(
    events
      .map((event) => event.file)
      .filter((file, i, all) => all.indexOf(file) === i)
      .sort(),
    ['audio.wav', 'resumo.md', 'transcricao.md'],
  )
  assert.ok(events.some((event) => event.fraction === 1))
})

test('an aborted signal stops the round with its reason', async () => {
  const { notesDir, drive, manifest } = setup()
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))

  await assert.rejects(round(drive, notesDir, manifest, { signal: controller.signal }), { message: 'cancelled' })
  assert.deepEqual(drive.uploads, [])
})

test('the round and the restore hand their signal to every transfer', async () => {
  const context = setup()
  const controller = new AbortController()
  await round(context.drive, context.notesDir, context.manifest, { signal: controller.signal })
  fs.rmSync(context.meetingDir, { recursive: true })

  await restore(context, { signal: controller.signal })

  assert.equal(context.drive.signals.length, 6)
  assert.ok(context.drive.signals.every((signal) => signal === controller.signal))
})

test('the manifest round-trips through an atomic save', () => {
  const file = path.join(tempDir(), 'drive-backup.json')
  assert.deepEqual(loadManifest(file), emptyManifest())

  const manifest = { ...emptyManifest(), rootFolderId: 'root1', deletedHere: ['x'] }
  saveManifest(file, manifest)

  assert.deepEqual(loadManifest(file), manifest)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['drive-backup.json'])
})

async function backedUpThenDeletedLocally(files?: MeetingFiles) {
  const context = setup(files)
  await round(context.drive, context.notesDir, context.manifest)
  fs.rmSync(context.meetingDir, { recursive: true })
  return context
}

const restore = (context: ReturnType<typeof setup>, options: Partial<RestoreOptions> = {}) => restoreMeetings({ ...context, ids: [MEETING], ...options })

test('only complete meetings missing here are restorable', async () => {
  const context = await backedUpThenDeletedLocally()
  const { drive, notesDir, manifest } = context
  writeMeeting(notesDir, '2026-11-29 09-00-00', { 'transcricao.md': 'x' })
  await round(drive, notesDir, manifest)
  await drive.createFolder({ name: '2026-11-28 09-00-00', parentId: manifest.rootFolderId!, appProperties: { meetingId: '2026-11-28 09-00-00', complete: 'false' } })

  const list = await restorableMeetings({ drive, manifest, notesDir })

  assert.deepEqual(list, [{ id: MEETING, folderId: folderOf(drive, MEETING).id, title: 'Weekly sync', minutes: 2, bytes: 44 + 2 * 60 * 16000 * 2 + 5 + 41, deletedHere: false }])
})

test('restorable meetings are listed from newest to oldest', async () => {
  const { drive, notesDir, manifest } = await backedUpThenDeletedLocally()
  writeMeeting(notesDir, '2026-12-01 10-00-00', { 'transcricao.md': 'x' })
  await round(drive, notesDir, manifest)
  fs.rmSync(path.join(notesDir, '2026-12-01 10-00-00'), { recursive: true })

  const list = await restorableMeetings({ drive, manifest, notesDir })

  assert.deepEqual(
    list.map((meeting) => meeting.id),
    ['2026-12-01 10-00-00', MEETING],
  )
  assert.equal(list[0].title, '')
})

test('meetings deleted here are flagged', async () => {
  const { drive, notesDir, manifest } = await backedUpThenDeletedLocally()
  rememberDeleted(manifest, MEETING)
  rememberDeleted(manifest, MEETING)

  const [meeting] = await restorableMeetings({ drive, manifest, notesDir })

  assert.deepEqual(manifest.deletedHere, [MEETING])
  assert.equal(meeting.deletedHere, true)
})

test('a new install restores everything', async () => {
  const { drive, notesDir } = await backedUpThenDeletedLocally()

  const list = await restorableMeetings({ drive, manifest: emptyManifest(), notesDir })

  assert.deepEqual(
    list.map((meeting) => [meeting.id, meeting.deletedHere]),
    [[MEETING, false]],
  )
})

test('restoring downloads every file, records the manifest and un-flags the deletion', async () => {
  const context = await backedUpThenDeletedLocally()
  rememberDeleted(context.manifest, MEETING)
  const progress: TransferProgress[] = []

  const result = await restore(context, { onProgress: (event) => progress.push(event) })

  assert.deepEqual(result, { restored: [MEETING] })
  const dir = path.join(context.notesDir, MEETING)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['audio.wav', 'resumo.md', 'transcricao.md'])
  assert.equal(fs.readFileSync(path.join(dir, 'transcricao.md'), 'utf8'), 'hello')
  assert.deepEqual(context.manifest.deletedHere, [])
  const entry = context.manifest.meetings[MEETING]
  assert.equal(entry.complete, true)
  assert.equal(entry.folderId, folderOf(context.drive, MEETING).id)
  assert.equal(entry.files['transcricao.md'].mtimeMs, fs.statSync(path.join(dir, 'transcricao.md')).mtimeMs)
  assert.ok(progress.some((event) => event.meeting === MEETING && event.index === 1 && event.total === 1 && event.file === 'audio.wav' && event.fraction === 1))
})

test('restored meetings are not uploaded again', async () => {
  const context = await backedUpThenDeletedLocally()
  await restore(context)
  context.drive.uploads.length = 0
  const patches: unknown[] = []
  const updateAppProperties = context.drive.updateAppProperties
  context.drive.updateAppProperties = (...args) => {
    patches.push(args)
    return updateAppProperties(...args)
  }

  const result = await round(context.drive, context.notesDir, context.manifest)

  assert.deepEqual(context.drive.uploads, [])
  assert.deepEqual(patches, [])
  assert.deepEqual(result, { meetings: 0, files: 0 })
})

test('a restore reports the manifest change of each restored meeting', async () => {
  const context = await backedUpThenDeletedLocally()
  const restoredWhenSaved: string[][] = []

  await restore(context, { onManifestChange: () => restoredWhenSaved.push(Object.keys(context.manifest.meetings)) })

  assert.deepEqual(restoredWhenSaved, [[MEETING]])
})

test('an interrupted restore leaves no meeting folder and is retried cleanly', async () => {
  const context = await backedUpThenDeletedLocally()
  context.drive.failDownloadOnce.add('transcricao.md')

  await assert.rejects(restore(context), { status: 503 })

  assert.ok(!fs.existsSync(path.join(context.notesDir, MEETING)))
  assert.ok(fs.existsSync(path.join(context.notesDir, `.${MEETING}.part`)))

  const result = await restore(context)

  assert.deepEqual(result, { restored: [MEETING] })
  assert.deepEqual(fs.readdirSync(context.notesDir), [MEETING])
})

test('a restore ignores Drive file names that would land outside the meeting folder', async () => {
  const context = await backedUpThenDeletedLocally()
  const folder = folderOf(context.drive, MEETING)
  const unsafeNames = ['../../escaped.txt', 'nested/inside.txt', '..', '.', '']
  for (const [index, name] of unsafeNames.entries()) {
    const id = `unsafe${index}`
    context.drive.items.set(id, { id, name, parentId: folder.id, md5Checksum: 'x', size: '4' })
    context.drive.contents.set(id, Buffer.from('evil'))
  }

  const result = await restore(context)

  assert.deepEqual(result, { restored: [MEETING] })
  assert.deepEqual(fs.readdirSync(path.join(context.notesDir, MEETING)).sort(), ['audio.wav', 'resumo.md', 'transcricao.md'])
  assert.deepEqual(fs.readdirSync(context.notesDir), [MEETING])
  assert.ok(!fs.existsSync(path.join(path.dirname(context.notesDir), 'escaped.txt')))
  assert.deepEqual(Object.keys(context.manifest.meetings[MEETING].files).sort(), ['audio.wav', 'resumo.md', 'transcricao.md'])
})

test('an existing meeting is never overwritten', async () => {
  const context = await backedUpThenDeletedLocally()
  writeMeeting(context.notesDir, MEETING, { 'transcricao.md': 'local edit' })

  assert.deepEqual(await restorableMeetings(context), [])
  const result = await restore(context)

  assert.deepEqual(result, { restored: [] })
  assert.equal(fs.readFileSync(path.join(context.notesDir, MEETING, 'transcricao.md'), 'utf8'), 'local edit')
})

test('an aborted restore stops with its reason and keeps the meeting out', async () => {
  const context = await backedUpThenDeletedLocally()
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))

  await assert.rejects(restore(context, { signal: controller.signal }), { message: 'cancelled' })

  assert.ok(!fs.existsSync(path.join(context.notesDir, MEETING)))
})

test('a meeting folder renamed in Drive is still restored under its meetingId', async () => {
  const context = await backedUpThenDeletedLocally()
  folderOf(context.drive, MEETING).name = 'Weekly sync'

  const [meeting] = await restorableMeetings(context)
  const result = await restore(context)

  assert.equal(meeting.id, MEETING)
  assert.deepEqual(result, { restored: [MEETING] })
  assert.ok(fs.existsSync(path.join(context.notesDir, MEETING, 'transcricao.md')))
  assert.ok(context.manifest.meetings[MEETING])
})

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function deferred() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((resolveWith, rejectWith) => {
    resolve = resolveWith
    reject = rejectWith
  })
  return { promise, resolve, reject }
}

const turnOfTheLoop = () => new Promise((resolve) => setImmediate(resolve))

// The scheduler tests move the clock themselves: with real pauses, a busy machine decides whether a request lands before or after a round.
function ownClock(context: TestContext) {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  return async (ms: number) => {
    for (let passed = 0; passed < ms; passed++) {
      context.mock.timers.tick(1)
      await turnOfTheLoop()
    }
  }
}

function countingScheduler(roundBody: (signal: AbortSignal, round: number) => unknown = () => {}) {
  const signals: AbortSignal[] = []
  const scheduler = createScheduler({
    delayMs: 10,
    run: (signal) => {
      signals.push(signal)
      return roundBody(signal, signals.length)
    },
  })
  return { scheduler, signals }
}

test('requests close together run one round', async (context) => {
  const elapse = ownClock(context)
  const { scheduler, signals } = countingScheduler()

  scheduler.request()
  await elapse(5)
  scheduler.request()
  scheduler.request()
  await elapse(40)

  assert.equal(signals.length, 1)
})

test('requests during a round run one more round after it', async (context) => {
  const elapse = ownClock(context)
  const firstRound = deferred()
  const { scheduler, signals } = countingScheduler((_signal, round) => (round === 1 ? firstRound.promise : undefined))

  scheduler.request()
  await elapse(20)
  scheduler.request()
  scheduler.request()
  await elapse(30)
  assert.equal(signals.length, 1)

  firstRound.resolve()
  await elapse(40)

  assert.equal(signals.length, 2)
})

test('the scheduler stops after a reconnect error', async (context) => {
  const elapse = ownClock(context)
  const { scheduler, signals } = countingScheduler(() => {
    throw Object.assign(new Error('token revoked'), { code: 'reconnect' })
  })

  scheduler.request()
  await elapse(30)
  scheduler.request()
  await elapse(30)
  assert.equal(signals.length, 1)

  scheduler.start()
  scheduler.request()
  await elapse(30)

  assert.equal(signals.length, 2)
})

test('other round errors do not stop the scheduler', async (context) => {
  const elapse = ownClock(context)
  const { scheduler, signals } = countingScheduler(() => {
    throw new Error('network down')
  })

  scheduler.request()
  await elapse(30)
  scheduler.request()
  await elapse(30)

  assert.equal(signals.length, 2)
})

test('cancel aborts the round in progress and drops the queued one', async (context) => {
  const elapse = ownClock(context)
  const { scheduler, signals } = countingScheduler(
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  )

  scheduler.request()
  await elapse(20)
  scheduler.request()
  scheduler.cancel()
  await elapse(40)

  assert.equal(signals.length, 1)
  assert.ok(signals[0].aborted)
})

test('stop aborts the round and ignores requests until start', async (context) => {
  const elapse = ownClock(context)
  const { scheduler, signals } = countingScheduler(
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  )

  scheduler.request()
  await elapse(20)
  scheduler.stop()
  scheduler.request()
  await elapse(30)

  assert.ok(signals[0].aborted)
  assert.equal(signals.length, 1)
})

test('a stopped scheduler drops the request still waiting for its delay', async (context) => {
  const elapse = ownClock(context)
  const { scheduler, signals } = countingScheduler()

  scheduler.request()
  scheduler.stop()
  await elapse(30)

  assert.equal(signals.length, 0)
})

test('the serial queue runs one task at a time, even after a failure', async () => {
  const enqueue = createSerialQueue()
  const events: string[] = []
  const firstTask = deferred()

  const first = enqueue(async () => {
    events.push('first start')
    await firstTask.promise
    events.push('first end')
  })
  const second = enqueue(async () => {
    events.push('second start')
    throw new Error('second failed')
  })
  const third = enqueue(async () => {
    events.push('third start')
    return 'third result'
  })
  await pause(10)
  assert.deepEqual(events, ['first start'])

  firstTask.resolve()

  await first
  await assert.rejects(second, { message: 'second failed' })
  assert.equal(await third, 'third result')
  assert.deepEqual(events, ['first start', 'first end', 'second start', 'third start'])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBackupService } from '../src/backup-service.js'

const MEETING = '2026-11-30 14-02-11'

function serviceWithCorruptManifest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-service-test-'))
  const userDataDir = path.join(dir, 'user-data')
  const notesDir = path.join(dir, 'notes')
  fs.mkdirSync(userDataDir)
  fs.writeFileSync(path.join(userDataDir, 'drive-backup.json'), '{ not json')
  const create = () => createBackupService({
    credentials: { clientId: 'id', clientSecret: 'secret' },
    notesDir: () => notesDir,
    userDataDir,
    skipIds: () => new Set(),
    encrypt: async (text) => text,
    decrypt: async (text) => text,
    openBrowser: () => {},
    emit: () => {},
  })
  return { dir, userDataDir, notesDir, create }
}

test('a corrupt manifest leaves the backup unavailable instead of throwing', async () => {
  const { create } = serviceWithCorruptManifest()

  const service = create()
  const status = await service.status()

  assert.equal(status.available, false)
  assert.match(status.error, /JSON/)
  await assert.rejects(service.run(), { message: status.error })
  await assert.rejects(service.connect(), { message: status.error })
})

test('an unavailable backup never breaks the meeting hooks or the import', async () => {
  const { dir, userDataDir, notesDir, create } = serviceWithCorruptManifest()
  const source = path.join(dir, 'source', MEETING)
  fs.mkdirSync(source, { recursive: true })
  fs.writeFileSync(path.join(source, 'transcricao.md'), 'hello')

  const service = create()
  service.request()
  service.rememberDeleted(MEETING)
  service.cancel()
  service.saveManifest()
  const result = await service.importFolder(path.dirname(source))

  assert.deepEqual(result, { imported: [MEETING], existing: [] })
  assert.ok(fs.existsSync(path.join(notesDir, MEETING, 'transcricao.md')))
  assert.equal(fs.readFileSync(path.join(userDataDir, 'drive-backup.json'), 'utf8'), '{ not json')
})

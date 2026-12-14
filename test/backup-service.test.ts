import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBackupService } from '../src/main/backup/backup-service.ts'
import type { BackupServiceOptions } from '../src/main/backup/backup-service.ts'
import { t } from '../src/shared/i18n.ts'
import { fakeDrive } from './fake-drive.ts'
import type { FakeDrive } from './fake-drive.ts'

const MEETING = '2026-11-30 14-02-11'

function serviceWithCorruptManifest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-service-test-'))
  const userDataDir = path.join(dir, 'user-data')
  const notesDir = path.join(dir, 'notes')
  fs.mkdirSync(userDataDir)
  fs.writeFileSync(path.join(userDataDir, 'drive-backup.json'), '{ not json')
  const create = () =>
    createBackupService({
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
  assert.match(status.error!, /JSON/)
  await assert.rejects(service.run(), { message: status.error })
  await assert.rejects(service.connect(), { message: status.error })
})

test('a failure is handed to the reporter the app gave, with the error as it was thrown', async () => {
  const { userDataDir, notesDir } = serviceWithCorruptManifest()
  const reported: [what: string, error: unknown][] = []

  const service = createBackupService({
    credentials: { clientId: 'id', clientSecret: 'secret' },
    notesDir: () => notesDir,
    userDataDir,
    skipIds: () => new Set(),
    encrypt: async (text) => text,
    decrypt: async (text) => text,
    openBrowser: () => {},
    emit: () => {},
    reportError: (what, error) => reported.push([what, error]),
  })
  await assert.rejects(service.importFolder(path.join(userDataDir, 'no-such-folder')))

  assert.deepEqual(
    reported.map(([what]) => what),
    ['Backup service unavailable', 'Import failed'],
  )
  assert.ok(reported.every(([, error]) => error instanceof Error))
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

const OTHER_MEETING = '2026-12-01 09-00-00'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolveWith) => {
    resolve = resolveWith
  })
  return { promise, resolve }
}

const untilAborted = (signal: AbortSignal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

function writeMeeting(notesDir: string, id: string) {
  const dir = path.join(notesDir, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'transcricao.md'), `notes of ${id}`)
}

function harness({ connected = true, ...overrides }: { connected?: boolean } & Partial<BackupServiceOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-service-test-'))
  const userDataDir = path.join(dir, 'user-data')
  const notesDir = path.join(dir, 'notes')
  const accountFile = path.join(userDataDir, 'google-drive.json')
  fs.mkdirSync(userDataDir)
  fs.mkdirSync(notesDir)
  if (connected) fs.writeFileSync(accountFile, JSON.stringify({ refreshToken: 'enc:r1', email: 'me@example.com', includeAudio: true }))
  const drive = fakeDrive()
  const revoked: string[] = []
  const service = createBackupService({
    credentials: { clientId: 'id', clientSecret: 'secret' },
    notesDir: () => notesDir,
    userDataDir,
    skipIds: () => new Set(),
    encrypt: async (text) => `enc:${text}`,
    decrypt: async (text) => text.replace(/^enc:/, ''),
    openBrowser: () => {
      throw new Error('a test must never open the browser')
    },
    emit: () => {},
    signIn: async () => ({ refreshToken: 'r2' }),
    createDrive: () => drive,
    revokeToken: async (token) => revoked.push(token),
    ...overrides,
  })
  return { dir, userDataDir, notesDir, accountFile, drive, revoked, service }
}

function blockTransfers(drive: FakeDrive, hook: 'beforeUpload' | 'beforeDownload') {
  const started = deferred()
  drive[hook] = ({ signal }) => {
    started.resolve()
    return untilAborted(signal!)
  }
  return started.promise
}

test('connecting saves the account with its token encrypted', async (context) => {
  const { service, accountFile } = harness({ connected: false })
  context.after(() => service.cancel())

  const status = await service.connect()

  assert.equal(status.connected, true)
  assert.equal(status.email, 'me@example.com')
  assert.equal(JSON.parse(fs.readFileSync(accountFile, 'utf8')).refreshToken, 'enc:r2')
})

test('disconnecting during a round stops the file in transfer, revokes the token and forgets the account', async () => {
  const { service, notesDir, drive, revoked, accountFile } = harness()
  writeMeeting(notesDir, MEETING)
  const uploading = blockTransfers(drive, 'beforeUpload')

  const round = service.run()
  await uploading
  const status = await service.disconnect()

  assert.deepEqual(await round, { cancelled: true })
  assert.ok(drive.signals[0]!.aborted)
  assert.deepEqual(revoked, ['r1'])
  assert.equal(fs.existsSync(accountFile), false)
  assert.equal(status.connected, false)
  assert.equal((await service.status()).running, false)
})

test('cancelling a restore keeps the meetings that already came back', async () => {
  const { service, notesDir, drive } = harness()
  writeMeeting(notesDir, MEETING)
  writeMeeting(notesDir, OTHER_MEETING)
  await service.run()
  fs.rmSync(path.join(notesDir, MEETING), { recursive: true })
  fs.rmSync(path.join(notesDir, OTHER_MEETING), { recursive: true })
  const secondDownload = deferred()
  let downloads = 0
  drive.beforeDownload = async ({ signal }) => {
    if (++downloads < 2) return
    secondDownload.resolve()
    await untilAborted(signal!)
  }

  const restoring = service.restore([MEETING, OTHER_MEETING])
  await secondDownload.promise
  service.cancel()

  assert.deepEqual(await restoring, { restored: [MEETING], cancelled: true })
  assert.ok(fs.existsSync(path.join(notesDir, MEETING, 'transcricao.md')))
  assert.equal(fs.existsSync(path.join(notesDir, OTHER_MEETING)), false)
  assert.equal((await service.status()).running, false)
})

test('an import while a backup runs is refused', async () => {
  const { service, dir, notesDir, drive } = harness()
  writeMeeting(notesDir, MEETING)
  writeMeeting(path.join(dir, 'source'), OTHER_MEETING)
  const uploading = blockTransfers(drive, 'beforeUpload')

  const round = service.run()
  await uploading

  await assert.rejects(service.importFolder(path.join(dir, 'source')), { message: t('backup.busy') })
  assert.equal(fs.existsSync(path.join(notesDir, OTHER_MEETING)), false)
  service.cancel()
  assert.deepEqual(await round, { cancelled: true })
})

test('a disconnect while the account is being saved does not bring the account back', async () => {
  const encrypting = deferred()
  const release = deferred()
  let holdEncryption = false
  const { service, accountFile } = harness({
    encrypt: async (text) => {
      if (holdEncryption) {
        encrypting.resolve()
        await release.promise
      }
      return `enc:${text}`
    },
  })
  await service.status()
  holdEncryption = true

  const saving = service.setIncludeAudio(false)
  await encrypting.promise
  await service.disconnect()
  release.resolve()
  await saving

  assert.equal(fs.existsSync(accountFile), false)
})

const offline = () => new TypeError('fetch failed')
const chromiumOffline = () => new Error('net::ERR_INTERNET_DISCONNECTED')
const driveFull = () => Object.assign(new Error('Google Drive answered 403: quota'), { status: 403, reason: 'storageQuotaExceeded' })

for (const [cause, failure, messageKey] of [
  ['offline', offline, 'backup.offline'],
  ['offline in Chromium', chromiumOffline, 'backup.offline'],
  ['Drive is full', driveFull, 'backup.driveFull'],
] as [string, () => Error, string][]) {
  test(`a backup that fails because ${cause} says so in the app language`, async () => {
    const { service, notesDir, drive } = harness()
    writeMeeting(notesDir, MEETING)
    drive.beforeUpload = async () => {
      throw failure()
    }

    await assert.rejects(service.run(), { message: t(messageKey) })
    assert.equal((await service.status()).error, t(messageKey))
  })
}

for (const [cause, code, messageKey] of [
  ['the sign-in timed out', 'sign-in-timeout', 'backup.signInTimedOut'],
  ['consent was denied', 'consent-denied', 'backup.consentDenied'],
]) {
  test(`a connection that fails because ${cause} says so in the app language`, async () => {
    const { service } = harness({
      connected: false,
      signIn: async () => {
        throw Object.assign(new Error('raw detail'), { code })
      },
    })

    await assert.rejects(service.connect(), { message: t(messageKey) })
  })
}

test('other failures keep their detail', async () => {
  const { service, notesDir, drive } = harness()
  writeMeeting(notesDir, MEETING)
  drive.beforeUpload = async () => {
    throw new Error('something odd')
  }

  await assert.rejects(service.run(), { message: t('backup.failed', { error: 'something odd' }) })
})

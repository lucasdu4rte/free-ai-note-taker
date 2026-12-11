import fs from 'node:fs'
import path from 'node:path'
import { backupRound, createScheduler, createSerialQueue, loadManifest, rememberDeleted, restorableMeetings, restoreMeetings, saveManifest } from './backup.ts'
import type { BackupError, BackupSummary, OnTransferProgress } from './backup.ts'
import { createDrive as createGoogleDrive } from './drive.ts'
import type { Drive, DriveOptions } from './drive.ts'
import { revokeToken as revokeGoogleToken, signIn as signInWithGoogle, tokenProvider } from './google-auth.ts'
import type { GoogleTokens, OAuthCredentials, SignInOptions } from './google-auth.ts'
import { t } from '../../shared/i18n.ts'
import type { BackupPhase, BackupProgress, BackupStatus, ImportResult, ProcessResult, RestorableMeeting, RestoreResult } from '../../shared/types.ts'
import { importMeetings } from '../meetings/meeting-import.ts'
import { MEETING_ID } from '../processing/pipeline.ts'

export interface BackupEvents {
  'backup:changed': BackupStatus
  'backup:progress': BackupProgress
}

export type ReportError = (what: string, error: unknown) => void

const printError: ReportError = (what, error) => console.error(`${what}:`, error)

export type BackupEmitter = <Channel extends keyof BackupEvents>(channel: Channel, payload: BackupEvents[Channel]) => void

export interface BackupServiceOptions {
  credentials: OAuthCredentials | null
  notesDir: () => string
  userDataDir: string
  skipIds: () => Set<string>
  encrypt: (text: string) => Promise<string>
  decrypt: (stored: string) => Promise<string>
  openBrowser: (url: string) => unknown
  emit: BackupEmitter
  /** Told about every failure, with the error as it was thrown. Without one, failures go to the terminal. */
  reportError?: ReportError
  signIn?: (options: SignInOptions) => Promise<Pick<GoogleTokens, 'refreshToken'>>
  createDrive?: (options: DriveOptions) => Drive
  revokeToken?: (token: string) => Promise<unknown>
}

export interface BackupService {
  status(): Promise<BackupStatus>
  connect(): Promise<BackupStatus>
  disconnect(): Promise<BackupStatus>
  setIncludeAudio(includeAudio: boolean): Promise<BackupStatus>
  /** A finished round resolves with its summary, a cancelled one with `{ cancelled: true }`. */
  run(): Promise<BackupSummary | ProcessResult>
  cancel(): void
  restorable(): Promise<RestorableMeeting[]>
  /** `cancelled` is only there when the restore was cancelled. */
  restore(ids: string[]): Promise<RestoreResult>
  importFolder(sourceDir: string): Promise<ImportResult>
  request(): void
  rememberDeleted(id: string): void
  saveManifest(): void
}

interface Account {
  refreshToken: string | null
  email: string
  includeAudio: boolean
  lastBackupAt?: string | null
}

/** The account as saved on disk, where the refresh token is encrypted. */
interface StoredAccount {
  refreshToken?: string
  email: string
  includeAudio?: boolean
  lastBackupAt?: string | null
}

const PROGRESS_INTERVAL_MS = 100

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function assertMeetingIds(ids: string[]) {
  if (!Array.isArray(ids)) throw new Error(t('error.invalidMeeting', { id: String(ids) }))
  const invalid = ids.find((id) => typeof id !== 'string' || !MEETING_ID.test(id))
  if (invalid !== undefined) throw new Error(t('error.invalidMeeting', { id: invalid }))
}

const isReconnect = (error: unknown) => (error as BackupError | undefined)?.code === 'reconnect'

const COMMON_FAILURES: { messageKey: string; matches: (error: BackupError) => boolean }[] = [
  { messageKey: 'backup.offline', matches: (error) => /fetch failed|net::ERR_/.test(error?.message) },
  { messageKey: 'backup.driveFull', matches: (error) => error?.reason === 'storageQuotaExceeded' },
  { messageKey: 'backup.signInTimedOut', matches: (error) => error?.code === 'sign-in-timeout' },
  { messageKey: 'backup.consentDenied', matches: (error) => error?.code === 'consent-denied' },
]

function throttledProgress(phase: BackupPhase, emit: BackupEmitter): OnTransferProgress {
  let lastSentAt = 0
  return (progress) => {
    const now = Date.now()
    const boundary = progress.fraction === 0 || progress.fraction === 1
    if (!boundary && now - lastSentAt < PROGRESS_INTERVAL_MS) return
    lastSentAt = now
    emit('backup:progress', { ...progress, phase })
  }
}

async function importInto(notesDir: string, sourceDir: string, reportError: ReportError): Promise<ImportResult> {
  try {
    return await importMeetings({ sourceDir, notesDir })
  } catch (error) {
    reportError('Import failed', error)
    throw new Error(t('import.failed', { error: (error as Error).message }))
  }
}

// The meeting handlers call this service after their own work is done, so a broken backup (a corrupt manifest, say)
// must still give them a service whose hooks do nothing instead of throwing.
function unavailableService({ credentials, notesDir, reason, reportError = printError }: Pick<BackupServiceOptions, 'credentials' | 'notesDir' | 'reportError'> & { reason: string }): BackupService {
  const refuse = async () => {
    throw new Error(reason)
  }
  return {
    status: async () => ({
      available: false,
      configured: Boolean(credentials),
      connected: false,
      email: null,
      includeAudio: true,
      needsReconnect: false,
      lastBackupAt: null,
      meetingsOnDrive: 0,
      running: false,
      error: reason,
      restorableCount: 0,
      restorableBytes: 0,
    }),
    connect: refuse,
    disconnect: refuse,
    setIncludeAudio: refuse,
    run: refuse,
    restorable: refuse,
    restore: refuse,
    importFolder: async (sourceDir) => importInto(notesDir(), sourceDir, reportError),
    cancel() {},
    request() {},
    rememberDeleted() {},
    saveManifest() {},
  }
}

export function createBackupService(options: BackupServiceOptions): BackupService {
  try {
    return createAvailableService(options)
  } catch (error) {
    const reportError = options.reportError ?? printError
    reportError('Backup service unavailable', error)
    return unavailableService({ ...options, reason: t('backup.unavailable', { error: (error as Error).message }) })
  }
}

// Everything that touches the manifest or the meetings folder runs through one queue: a restore and an import of the
// same meeting share its `.<id>.part` folder, and a backup round must not read a meeting while it is being written.
function createAvailableService({
  credentials,
  notesDir,
  userDataDir,
  skipIds,
  encrypt,
  decrypt,
  openBrowser,
  emit,
  reportError = printError,
  signIn = signInWithGoogle,
  createDrive = createGoogleDrive,
  revokeToken = revokeGoogleToken,
}: BackupServiceOptions): BackupService {
  const accountFile = path.join(userDataDir, 'google-drive.json')
  const manifestFile = path.join(userDataDir, 'drive-backup.json')
  const enqueue = createSerialQueue()
  const scheduler = createScheduler({ run: runScheduledRound })
  const manifest = loadManifest(manifestFile)
  const persistManifest = () => saveManifest(manifestFile, manifest)

  let account: Account | null = null
  let drive: Drive | null = null
  let needsReconnect = false
  let lastError: string | null = null
  let activeOperation: AbortController | null = null
  let signingIn: AbortController | null = null
  let restorable = { count: 0, bytes: 0 }

  const ready = loadAccount().then((loaded) => {
    account = loaded
    requestBackup()
  })

  async function loadAccount(): Promise<Account | null> {
    const saved = readJson(accountFile) as StoredAccount | null
    if (!saved?.refreshToken) return null
    try {
      return { includeAudio: true, ...saved, refreshToken: await decrypt(saved.refreshToken) }
    } catch (error) {
      reportError('Could not decrypt the Google Drive token', error)
      needsReconnect = true
      return { includeAudio: true, ...saved, refreshToken: null }
    }
  }

  async function saveAccount() {
    const saving = account
    const stored = { ...saving, refreshToken: await encrypt(saving!.refreshToken!) }
    if (account !== saving) return
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.writeFileSync(accountFile, JSON.stringify(stored, null, 2))
  }

  function currentStatus(): BackupStatus {
    const connected = Boolean(account)
    return {
      available: true,
      configured: Boolean(credentials),
      connected,
      email: account?.email ?? null,
      includeAudio: account?.includeAudio ?? true,
      needsReconnect,
      lastBackupAt: account?.lastBackupAt ?? null,
      meetingsOnDrive: connected ? Object.values(manifest.meetings).filter((meeting) => meeting.complete).length : 0,
      running: Boolean(activeOperation),
      error: lastError,
      restorableCount: restorable.count,
      restorableBytes: restorable.bytes,
    }
  }

  const emitChanged = () => emit('backup:changed', currentStatus())

  function requireConfigured() {
    if (!credentials) throw new Error(t('backup.notConfigured'))
  }

  function requireConnected() {
    requireConfigured()
    if (!account) throw new Error(t('backup.notConnected'))
    if (needsReconnect) throw new Error(t('backup.reconnect'))
  }

  function requireIdle() {
    if (activeOperation) throw new Error(t('backup.busy'))
  }

  function driveClient() {
    drive ??= createDrive({ getAccessToken: tokenProvider({ credentials: credentials!, refreshToken: account!.refreshToken! }) })
    return drive
  }

  function translated(error: unknown, messageKey: string) {
    if (isReconnect(error)) {
      needsReconnect = true
      return Object.assign(new Error(t('backup.reconnect')), { code: 'reconnect' })
    }
    reportError(messageKey, error)
    const common = COMMON_FAILURES.find((failure) => failure.matches(error as BackupError))
    if (common) return new Error(t(common.messageKey))
    return new Error(t(messageKey, { error: (error as BackupError).message }))
  }

  function exclusive<Result>(phase: BackupPhase, outerSignal: AbortSignal | null | undefined, work: (signal: AbortSignal, onProgress: OnTransferProgress) => Promise<Result>) {
    return enqueue(async () => {
      const controller = new AbortController()
      const signal = outerSignal ? AbortSignal.any([outerSignal, controller.signal]) : controller.signal
      activeOperation = controller
      emitChanged()
      try {
        return await work(signal, throttledProgress(phase, emit))
      } finally {
        activeOperation = null
        persistManifest()
        emitChanged()
      }
    })
  }

  function backUp(signal?: AbortSignal) {
    return exclusive('backup', signal, async (operationSignal, onProgress) => {
      requireConnected()
      try {
        const summary = await backupRound({
          drive: driveClient(),
          notesDir: notesDir(),
          manifest,
          includeAudio: account!.includeAudio,
          skipIds,
          onProgress,
          onManifestChange: persistManifest,
          signal: operationSignal,
        })
        account!.lastBackupAt = new Date().toISOString()
        lastError = null
        await saveAccount()
        refreshRestorable()
        return summary
      } catch (error) {
        if (operationSignal.aborted) return { cancelled: true }
        const failure = translated(error, 'backup.failed')
        lastError = failure.message
        throw failure
      }
    })
  }

  const canBackUp = () => Boolean(credentials && account && !needsReconnect)

  async function runScheduledRound(signal: AbortSignal) {
    if (!canBackUp()) return
    await backUp(signal)
  }

  function requestBackup() {
    if (!canBackUp()) return
    scheduler.request()
  }

  async function listRestorable() {
    const meetings = await restorableMeetings({ drive: driveClient(), manifest, notesDir: notesDir() })
    const missing = meetings.filter((meeting) => !meeting.deletedHere)
    restorable = { count: missing.length, bytes: missing.reduce((sum, meeting) => sum + meeting.bytes, 0) }
    return meetings
  }

  function refreshRestorable() {
    if (!canBackUp()) return
    const refreshedFor = account
    enqueue(async () => {
      if (account !== refreshedFor) return
      await listRestorable()
      persistManifest()
      emitChanged()
    }).catch((error: unknown) => {
      translated(error, 'backup.listFailed')
      emitChanged()
    })
  }

  async function status() {
    await ready
    return currentStatus()
  }

  async function connect() {
    await ready
    requireConfigured()
    signingIn?.abort()
    const controller = new AbortController()
    signingIn = controller
    let tokens: Pick<GoogleTokens, 'refreshToken'>
    try {
      tokens = await signIn({ credentials: credentials!, openBrowser, signal: controller.signal })
    } catch (error) {
      throw translated(error, 'backup.connectFailed')
    } finally {
      if (signingIn === controller) signingIn = null
    }
    if (!tokens.refreshToken) throw new Error(t('backup.noRefreshToken'))

    const connectedDrive = createDrive({ getAccessToken: tokenProvider({ credentials: credentials!, refreshToken: tokens.refreshToken }) })
    const email = await connectedDrive.accountEmail().catch((error: unknown) => {
      throw translated(error, 'backup.connectFailed')
    })
    const sameAccount = account?.email === email
    account = {
      refreshToken: tokens.refreshToken,
      email,
      includeAudio: account?.includeAudio ?? true,
      lastBackupAt: sameAccount ? account!.lastBackupAt : null,
    }
    drive = connectedDrive
    needsReconnect = false
    lastError = null
    await saveAccount()
    scheduler.start()
    requestBackup()
    refreshRestorable()
    emitChanged()
    return currentStatus()
  }

  async function disconnect() {
    await ready
    requireConfigured()
    signingIn?.abort()
    scheduler.stop()
    activeOperation?.abort()
    const refreshToken = account?.refreshToken
    account = null
    drive = null
    needsReconnect = false
    lastError = null
    restorable = { count: 0, bytes: 0 }
    fs.rmSync(accountFile, { force: true })
    if (refreshToken) await revokeToken(refreshToken)
    emitChanged()
    return currentStatus()
  }

  async function setIncludeAudio(includeAudio: boolean) {
    await ready
    requireConnected()
    if (typeof includeAudio !== 'boolean') throw new Error(t('backup.invalidAudio'))
    account!.includeAudio = includeAudio
    await saveAccount()
    if (includeAudio) requestBackup()
    emitChanged()
    return currentStatus()
  }

  async function run() {
    await ready
    requireConnected()
    requireIdle()
    return backUp()
  }

  function cancel() {
    scheduler.cancel()
    activeOperation?.abort()
  }

  async function listRestorableMeetings() {
    await ready
    requireConnected()
    requireIdle()
    try {
      const meetings = await enqueue(listRestorable)
      emitChanged()
      return meetings
    } catch (error) {
      throw translated(error, 'backup.listFailed')
    }
  }

  async function restore(ids: string[]) {
    await ready
    requireConnected()
    requireIdle()
    assertMeetingIds(ids)
    const existsHere = (id: string) => fs.existsSync(path.join(notesDir(), id))
    const missingBefore = ids.filter((id) => !existsHere(id))
    return exclusive('restore', null, async (signal, onProgress) => {
      requireConnected()
      try {
        return await restoreMeetings({ drive: driveClient(), manifest, notesDir: notesDir(), ids, onProgress, onManifestChange: persistManifest, signal })
      } catch (error) {
        if (signal.aborted) return { restored: missingBefore.filter(existsHere), cancelled: true }
        throw translated(error, 'backup.restoreFailed')
      } finally {
        refreshRestorable()
      }
    })
  }

  async function importFolder(sourceDir: string) {
    await ready
    requireIdle()
    const result = await enqueue(() => importInto(notesDir(), sourceDir, reportError))
    requestBackup()
    return result
  }

  function rememberDeletedMeeting(id: string) {
    rememberDeleted(manifest, id)
    persistManifest()
  }

  return {
    status,
    connect,
    disconnect,
    setIncludeAudio,
    run,
    cancel,
    restorable: listRestorableMeetings,
    restore,
    importFolder,
    request: requestBackup,
    rememberDeleted: rememberDeletedMeeting,
    saveManifest: persistManifest,
  }
}

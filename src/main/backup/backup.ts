import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseSummary } from '../../shared/notes.ts'
import type { BackupProgress, RestorableMeeting, RestoreResult } from '../../shared/types.ts'
import { FILES, MEETING_ID } from '../processing/pipeline.ts'
import { audioSeconds, isAudioFile, isCompressed } from '../meetings/meeting-audio.ts'
import type { AppProperties, Drive, DriveFile } from './drive.ts'

export interface ManifestFile {
  fileId: string
  size: number
  md5?: string
  mtimeMs?: number
}

export interface ManifestEntry {
  folderId: string | null
  complete: boolean
  files: Record<string, ManifestFile>
}

/** What the app knows to be on Drive, saved to disk so a round only sends what changed. */
export interface Manifest {
  rootFolderId: string | null
  meetings: Record<string, ManifestEntry>
  deletedHere: string[]
}

/** Anything a backup step may throw: Drive answers carry `status` and `reason`, sign-in and file errors carry `code`. */
export interface BackupError extends Error {
  status?: number
  reason?: string
  code?: string
}

export type TransferProgress = Omit<BackupProgress, 'phase'>

export type OnTransferProgress = (progress: TransferProgress) => void

export interface BackupContext {
  drive: Drive
  manifest: Manifest
  notesDir: string
}

export interface BackupRoundOptions extends BackupContext {
  includeAudio: boolean
  skipIds?: () => Set<string>
  onProgress?: OnTransferProgress
  onManifestChange?: () => void
  signal?: AbortSignal
}

export interface BackupSummary {
  meetings: number
  files: number
}

export interface RestoreOptions extends BackupContext {
  ids: string[]
  onProgress?: OnTransferProgress
  onManifestChange?: () => void
  signal?: AbortSignal
}

type ReportFile = (file: string, fraction: number) => void

interface MeetingBackup extends BackupContext {
  id: string
  includeAudio: boolean
  isInUse: () => boolean
  report: ReportFile
  onManifestChange: (() => void) | undefined
  signal: AbortSignal | undefined
}

interface FileUpload {
  drive: Drive
  dir: string
  entry: ManifestEntry
  name: string
  md5: string | undefined
  report: ReportFile
  onManifestChange: (() => void) | undefined
  signal: AbortSignal | undefined
}

type MeetingFolder = DriveFile & { meetingId: string; appProperties: AppProperties }

const APP_ID = 'free-ai-note-taker'
const ROOT_FOLDER_NAME = 'Free AI Note Taker'
const APP_PROPERTY_LIMIT_BYTES = 124

const ROOT_QUERY = `appProperties has { key='role' and value='root' } and appProperties has { key='app' and value='${APP_ID}' } and trashed = false`
const meetingFolderQuery = (rootId: string, id: string) => `appProperties has { key='meetingId' and value='${id}' } and '${rootId}' in parents and trashed = false`
const liveFoldersQuery = (rootId: string) => `'${rootId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
const childrenQuery = (folderId: string) => `'${folderId}' in parents and trashed = false`

export const emptyManifest = (): Manifest => ({ rootFolderId: null, meetings: {}, deletedHere: [] })

export function loadManifest(file: string): Manifest {
  try {
    return { ...emptyManifest(), ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Manifest>) }
  } catch (error) {
    if ((error as BackupError).code === 'ENOENT') return emptyManifest()
    throw error
  }
}

export function saveManifest(file: string, manifest: Manifest) {
  const temporary = `${file}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(temporary, JSON.stringify(manifest))
  fs.renameSync(temporary, file)
}

export async function ensureRoot(drive: Drive, manifest: Manifest) {
  const roots = await drive.findFiles(ROOT_QUERY)
  const known = roots.find((root) => root.id === manifest.rootFolderId)
  const root = known ?? roots[0] ?? (await drive.createFolder({ name: ROOT_FOLDER_NAME, parentId: 'root', appProperties: { app: APP_ID, role: 'root' } }))
  if (manifest.rootFolderId && manifest.rootFolderId !== root.id) manifest.meetings = {}
  manifest.rootFolderId = root.id
  return root.id
}

function md5Of(filePath: string) {
  const hash = crypto.createHash('md5')
  return pipeline(fs.createReadStream(filePath), hash).then(() => hash.digest('hex'))
}

const textFilesFirst = (a: string, b: string) => Number(isAudioFile(a)) - Number(isAudioFile(b))

export async function changedFiles(meetingDir: string, entry: Pick<ManifestEntry, 'files'> | undefined, { includeAudio }: { includeAudio: boolean }) {
  const known = entry?.files ?? {}
  // The processing mark only means something on the computer that was processing the meeting, and a WAV beside its
  // compressed file is about to be deleted.
  const isSpare = (name: string) => name === FILES.processing || (name === FILES.audio && isCompressed(meetingDir))
  const onDisk = fs
    .readdirSync(meetingDir, { withFileTypes: true })
    .filter((item) => item.isFile() && !isSpare(item.name))
    .map((item) => item.name)
  const wanted = onDisk.filter((name) => includeAudio || !isAudioFile(name)).sort(textFilesFirst)
  const upload: string[] = []
  const md5s: Record<string, string | undefined> = {}
  for (const name of wanted) {
    const { changed, md5 } = await compareWithRecord(path.join(meetingDir, name), known[name])
    if (!changed) continue
    upload.push(name)
    md5s[name] = md5
  }
  const remove = Object.keys(known).filter((name) => !onDisk.includes(name) && (includeAudio || !isAudioFile(name)))
  return { upload, remove, md5s }
}

// A file whose content still matches gets its new size and time recorded, so later rounds skip it without hashing.
async function compareWithRecord(filePath: string, recorded: ManifestFile | undefined): Promise<{ changed: boolean; md5?: string }> {
  if (!recorded?.md5) return { changed: true }
  const { size, mtimeMs } = fs.statSync(filePath)
  if (size === recorded.size && mtimeMs === recorded.mtimeMs) return { changed: false }
  const md5 = await md5Of(filePath)
  if (md5 !== recorded.md5) return { changed: true, md5 }
  Object.assign(recorded, { size, mtimeMs })
  return { changed: false }
}

function truncateToBytes(text: string, maxBytes: number) {
  let result = ''
  let bytes = 0
  for (const character of text) {
    bytes += Buffer.byteLength(character)
    if (bytes > maxBytes) break
    result += character
  }
  return result
}

function readIfExists(file: string) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined
}

function meetingProperties(id: string, dir: string): AppProperties {
  const title = readIfExists(path.join(dir, FILES.title))?.trim() || parseSummary(readIfExists(path.join(dir, FILES.summary))).title
  const seconds = audioSeconds(dir)
  return {
    meetingId: id,
    complete: 'true',
    title: truncateToBytes(title, APP_PROPERTY_LIMIT_BYTES - Buffer.byteLength('title')),
    minutes: String(seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 0),
  }
}

async function ensureMeetingFolder(drive: Drive, manifest: Manifest, id: string, entry: ManifestEntry) {
  if (entry.folderId) return false
  const rootId = manifest.rootFolderId!
  const [existing] = await drive.findFiles(meetingFolderQuery(rootId, id))
  if (!existing) {
    const created = await drive.createFolder({ name: id, parentId: rootId, appProperties: { meetingId: id, complete: 'false' } })
    entry.folderId = created.id
    return true
  }
  entry.folderId = existing.id
  const children = await drive.findFiles(childrenQuery(existing.id))
  for (const child of children) entry.files[child.name] = { fileId: child.id, md5: child.md5Checksum, size: Number(child.size) }
  return false
}

function listMeetingIds(notesDir: string) {
  if (!fs.existsSync(notesDir)) return []
  return fs
    .readdirSync(notesDir, { withFileTypes: true })
    .filter((item) => item.isDirectory() && MEETING_ID.test(item.name))
    .map((item) => item.name)
    .sort()
}

function throwIfAborted(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw signal.reason
}

async function removeRemoteFile(drive: Drive, entry: ManifestEntry, name: string) {
  try {
    await drive.remove(entry.files[name].fileId)
  } catch (error) {
    if ((error as BackupError).status !== 404) throw error
  }
  delete entry.files[name]
}

async function uploadFile({ drive, dir, entry, name, md5, report, onManifestChange, signal }: FileUpload) {
  throwIfAborted(signal)
  const filePath = path.join(dir, name)
  const { size, mtimeMs } = fs.statSync(filePath)
  report(name, 0)
  const send = (fileId: string | undefined) => drive.upload({ filePath, name, parentId: entry.folderId!, fileId, onProgress: (fraction) => report(name, fraction), signal })
  const uploaded = await send(entry.files[name]?.fileId).catch((error: BackupError) => {
    if (error.status !== 404 || !entry.files[name]) throw error
    return send(undefined)
  })
  // Drive's checksum is of the bytes it received, which differ from the hashed ones if the file changed in between.
  entry.files[name] = { fileId: uploaded.id, size, mtimeMs, md5: uploaded.md5Checksum ?? md5 ?? (await md5Of(filePath)) }
  onManifestChange?.()
}

async function backupMeeting({ drive, notesDir, manifest, id, includeAudio, isInUse, report, onManifestChange, signal }: MeetingBackup) {
  const dir = path.join(notesDir, id)
  const entry = (manifest.meetings[id] ??= { folderId: null, complete: false, files: {} })
  const createdNow = await ensureMeetingFolder(drive, manifest, id, entry)
  const { upload, remove, md5s } = await changedFiles(dir, entry, { includeAudio })
  onManifestChange?.()
  if (!createdNow && !upload.length && !remove.length && entry.complete) return null

  if (!createdNow) await drive.updateAppProperties(entry.folderId!, { complete: 'false' })
  entry.complete = false
  for (const name of upload) await uploadFile({ drive, dir, entry, name, md5: md5s[name], report, onManifestChange, signal })
  for (const name of remove) {
    throwIfAborted(signal)
    await removeRemoteFile(drive, entry, name)
    onManifestChange?.()
  }
  if (isInUse()) return null
  await drive.updateAppProperties(entry.folderId!, meetingProperties(id, dir))
  entry.complete = true
  onManifestChange?.()
  return upload.length + remove.length
}

async function backupMeetingRecreatingLostFolder(options: MeetingBackup) {
  try {
    return await backupMeeting(options)
  } catch (error) {
    if ((error as BackupError).status !== 404) throw error
    delete options.manifest.meetings[options.id]
    return backupMeeting(options)
  }
}

// The meeting can be deleted, or lose a file, while the round reads it. Whatever is left goes in the next round.
async function backupMeetingUnlessGone(options: MeetingBackup) {
  try {
    return await backupMeetingRecreatingLostFolder(options)
  } catch (error) {
    if ((error as BackupError).code !== 'ENOENT') throw error
    return null
  }
}

async function forgetMeetingsMissingFromDrive(drive: Drive, manifest: Manifest) {
  const liveFolderIds = new Set<string | null>((await drive.findFiles(liveFoldersQuery(manifest.rootFolderId!))).map((folder) => folder.id))
  for (const [id, entry] of Object.entries(manifest.meetings)) {
    if (!liveFolderIds.has(entry.folderId)) delete manifest.meetings[id]
  }
}

export async function backupRound({ drive, notesDir, manifest, includeAudio, skipIds = () => new Set(), onProgress, onManifestChange, signal }: BackupRoundOptions): Promise<BackupSummary> {
  const ids = listMeetingIds(notesDir).filter((id) => !skipIds().has(id))
  await ensureRoot(drive, manifest)
  await forgetMeetingsMissingFromDrive(drive, manifest)
  const summary = { meetings: 0, files: 0 }
  for (const [position, id] of ids.entries()) {
    throwIfAborted(signal)
    const isInUse = () => skipIds().has(id)
    if (isInUse() || !fs.existsSync(path.join(notesDir, id))) continue
    const report = (file: string, fraction: number) => onProgress?.({ meeting: id, index: position + 1, total: ids.length, file, fraction })
    const filesChanged = await backupMeetingUnlessGone({ drive, notesDir, manifest, id, includeAudio, isInUse, report, onManifestChange, signal })
    if (filesChanged === null) continue
    summary.meetings++
    summary.files += filesChanged
  }
  return summary
}

export function rememberDeleted(manifest: Manifest, id: string) {
  if (!manifest.deletedHere.includes(id)) manifest.deletedHere.push(id)
}

const partDirOf = (notesDir: string, id: string) => path.join(notesDir, `.${id}.part`)

// Names come from Drive, where anyone with access to the folder can rename a file to something like ../../x.
const isPlainFileName = (name: unknown) => typeof name === 'string' && !['', '.', '..'].includes(name) && path.basename(name) === name

async function completeFoldersMissingHere({ drive, manifest, notesDir }: BackupContext) {
  const rootId = await ensureRoot(drive, manifest)
  const folders = await drive.findFiles(liveFoldersQuery(rootId))
  return folders
    .map((folder) => ({ ...folder, meetingId: folder.appProperties?.meetingId ?? '' }))
    .filter((folder): folder is MeetingFolder => folder.appProperties?.complete === 'true' && MEETING_ID.test(folder.meetingId) && !fs.existsSync(path.join(notesDir, folder.meetingId)))
}

export async function restorableMeetings({ drive, manifest, notesDir }: BackupContext) {
  const folders = await completeFoldersMissingHere({ drive, manifest, notesDir })
  const meetings: RestorableMeeting[] = []
  for (const folder of folders) {
    const files = await drive.findFiles(childrenQuery(folder.id))
    meetings.push({
      id: folder.meetingId,
      folderId: folder.id,
      title: folder.appProperties.title ?? '',
      minutes: Number(folder.appProperties.minutes) || 0,
      bytes: files.reduce((sum, file) => sum + Number(file.size), 0),
      deletedHere: manifest.deletedHere.includes(folder.meetingId),
    })
  }
  return meetings.sort((a, b) => b.id.localeCompare(a.id))
}

async function downloadMeeting({ drive, notesDir, folder, report, signal }: { drive: Drive; notesDir: string; folder: MeetingFolder; report: ReportFile; signal: AbortSignal | undefined }) {
  const partDir = partDirOf(notesDir, folder.meetingId)
  fs.rmSync(partDir, { recursive: true, force: true })
  fs.mkdirSync(partDir, { recursive: true })
  const files = (await drive.findFiles(childrenQuery(folder.id))).filter((file) => isPlainFileName(file.name)).sort((a, b) => textFilesFirst(a.name, b.name))
  const entry: ManifestEntry = { folderId: folder.id, complete: true, files: {} }
  for (const file of files) {
    throwIfAborted(signal)
    const target = path.join(partDir, file.name)
    report(file.name, 0)
    await drive.download(file.id, target, (fraction) => report(file.name, fraction), signal)
    entry.files[file.name] = { fileId: file.id, md5: file.md5Checksum, size: Number(file.size), mtimeMs: fs.statSync(target).mtimeMs }
  }
  fs.renameSync(partDir, path.join(notesDir, folder.meetingId))
  return entry
}

export async function restoreMeetings({ drive, manifest, notesDir, ids, onProgress, onManifestChange, signal }: RestoreOptions): Promise<RestoreResult> {
  const folders = (await completeFoldersMissingHere({ drive, manifest, notesDir })).filter((folder) => ids.includes(folder.meetingId))
  const restored: string[] = []
  for (const [position, folder] of folders.entries()) {
    throwIfAborted(signal)
    const report = (file: string, fraction: number) => onProgress?.({ meeting: folder.meetingId, index: position + 1, total: folders.length, file, fraction })
    manifest.meetings[folder.meetingId] = await downloadMeeting({ drive, notesDir, folder, report, signal })
    manifest.deletedHere = manifest.deletedHere.filter((id) => id !== folder.meetingId)
    onManifestChange?.()
    restored.push(folder.meetingId)
  }
  return { restored }
}

export function createScheduler({ delayMs = 5000, run }: { delayMs?: number; run: (signal: AbortSignal) => unknown }) {
  let timer: NodeJS.Timeout | null = null
  let round: AbortController | null = null
  let anotherRoundWanted = false
  let stopped = false

  function request() {
    if (stopped) return
    if (round) {
      anotherRoundWanted = true
      return
    }
    clearTimeout(timer ?? undefined)
    timer = setTimeout(runRound, delayMs)
  }

  async function runRound() {
    timer = null
    round = new AbortController()
    try {
      await run(round.signal)
    } catch (error) {
      if ((error as BackupError | undefined)?.code === 'reconnect') stopped = true
    }
    round = null
    if (!anotherRoundWanted) return
    anotherRoundWanted = false
    request()
  }

  function cancel() {
    clearTimeout(timer ?? undefined)
    timer = null
    anotherRoundWanted = false
    round?.abort()
  }

  function stop() {
    stopped = true
    cancel()
  }

  function start() {
    stopped = false
  }

  return { request, cancel, start, stop }
}

export function createSerialQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return function enqueue<Result>(task: () => Result | PromiseLike<Result>) {
    const result = tail.then(task)
    tail = result.catch(() => {})
    return result
  }
}

import { t } from '../../../shared/i18n.ts'
import { downloadSize } from '../../../shared/notes.ts'
import type { BackupPhase, BackupProgress, BackupStatus, ImportResult, RestoreResult } from '../../../shared/types.ts'
import { $, api, withLoading } from '../dom.ts'
import type { Line } from '../dom.ts'
import { countText, errorText, formatMoment } from '../format.ts'
import { refreshList } from '../meetings/list.ts'
import { showSaveState } from '../save-state.ts'
import { chosenRestorable, renderRestoreDialog, showRestoreDialog, toggleDeletedHere } from './restore-dialog.ts'

type Note = (() => Line) & { untilIdle?: boolean }

let backupStatus: BackupStatus | undefined
let backupProgress: BackupProgress | undefined
let cancellingBackup = false
let restoring = false
let connecting = false
let connectAttempt = 0
let suggestRestore = false
const requesting = { backup: false, restore: false }
// A note replaces a row's usual line, as a function so that a change of the app language redraws it.
// The backup and restore notes last until the next operation starts or ends.
const backupNotes: Record<string, Note> = {}

const isBackupUsable = (status: BackupStatus) => status.available && status.configured && status.connected && !status.needsReconnect
const activePhase = () => backupProgress?.phase ?? (restoring ? 'restore' : 'backup')
const isActivePhase = (phase: BackupPhase) => Boolean(backupStatus?.running) && activePhase() === phase

// A rejection that arrives while a backup or restore runs is usually "wait for it to finish", stale once it does.
function errorNote(error: unknown): Note {
  const message = errorText(error)
  return Object.assign((): Line => [`✗ ${message}`, 'error'], { untilIdle: Boolean(backupStatus?.running) })
}

function showLine(selector: string, [text, tone]: Line) {
  $(selector).textContent = text
  $(selector).className = tone
}

function driveLine(status: BackupStatus): Line {
  if (!status.available) return [status.error, 'error']
  if (!status.configured) return [t('backup.notConfigured'), '']
  if (backupNotes.drive) return backupNotes.drive()
  if (connecting) return [t('backup.connecting'), 'busy']
  if (status.needsReconnect) return [t('backup.reconnect'), 'error']
  if (status.connected) return [t('backup.connectedAs', { email: status.email }), 'ok']
  return [t('backup.disconnected'), '']
}

function progressLine(phase: BackupPhase): Line {
  if (!backupProgress) return [t(phase === 'restore' ? 'backup.preparing' : 'backup.checking'), 'busy']
  const { index, total, file, fraction } = backupProgress
  const key = phase === 'restore' ? 'backup.downloading' : 'backup.uploading'
  return [t(key, { index, total, file, percent: Math.round(fraction * 100) }), 'busy']
}

function backupLine(status: BackupStatus): Line {
  if (!isBackupUsable(status)) return ['', '']
  if (isActivePhase('backup')) return progressLine('backup')
  if (backupNotes.backup) return backupNotes.backup()
  if (status.error) return [`✗ ${status.error}`, 'error']
  if (!status.lastBackupAt) return [t('backup.never'), '']
  return [`✓ ${countText('backup.onDrive', status.meetingsOnDrive, { when: formatMoment(status.lastBackupAt) })}`, 'ok']
}

function restoreLine(status: BackupStatus): Line {
  if (!isBackupUsable(status)) return ['', '']
  if (isActivePhase('restore')) return progressLine('restore')
  if (backupNotes.restore) return backupNotes.restore()
  if (!status.restorableCount) return [t('backup.nothingToRestore'), '']
  return [countText('backup.restorable', status.restorableCount, { size: downloadSize(status.restorableBytes) }), '']
}

const operationLine = (phase: BackupPhase, status: BackupStatus) => (phase === 'restore' ? restoreLine(status) : backupLine(status))

// Progress redraws the rows every 100 ms, so screen readers only hear an operation start and how it ended.
function announce(text: string | null) {
  $('#backup-announcer').textContent = text
}

function announceOutcome(phase: BackupPhase) {
  announce(operationLine(phase, backupStatus!)[0])
}

// The app schedules a round after every change, so those are announced only when they fail. An operation the user
// asked for is announced when it starts here, and when it ends once the request answers with its note.
function announceTransition(phase: BackupPhase, status: BackupStatus) {
  if (status.running && requesting[phase]) return announce(t(phase === 'restore' ? 'backup.preparing' : 'backup.checking'))
  if (!status.running && !requesting[phase] && status.error) announceOutcome(phase)
}

function renderOperationButtons(phase: BackupPhase, start: HTMLButtonElement, cancel: HTMLButtonElement) {
  const active = isActivePhase(phase)
  start.hidden = active
  start.disabled = !isBackupUsable(backupStatus!) || backupStatus!.running || requesting[phase]
  start.classList.toggle('loading', requesting[phase])
  cancel.hidden = !active
  cancel.disabled = cancellingBackup
  cancel.textContent = t(cancellingBackup ? 'action.cancelling' : 'action.cancel')
}

const unavailableBackupStatus = (error: unknown): BackupStatus => ({
  available: false,
  configured: true,
  connected: false,
  email: null,
  includeAudio: true,
  needsReconnect: false,
  lastBackupAt: null,
  meetingsOnDrive: 0,
  running: false,
  error: errorText(error),
  restorableCount: 0,
  restorableBytes: 0,
})

// A backup:changed event can arrive before the first status read answers, and it is the newer of the two.
function renderFirstBackupStatus(status: BackupStatus) {
  if (!backupStatus) renderBackup(status)
}

function forgetOperationView() {
  backupProgress = undefined
  cancellingBackup = false
  delete backupNotes.backup
  delete backupNotes.restore
  for (const [row, note] of Object.entries(backupNotes)) if (note.untilIdle) delete backupNotes[row]
}

function renderBackup(status: BackupStatus) {
  const runningChanged = status.running !== Boolean(backupStatus?.running)
  const phase = activePhase()
  if (runningChanged) forgetOperationView()
  backupStatus = status
  const usable = isBackupUsable(status)
  showLine('#backup-account', driveLine(status))
  $('#backup-connect').hidden = !status.configured
  $<HTMLButtonElement>('#backup-connect').disabled = !status.available
  $('#backup-connect').textContent = t(status.connected && !status.needsReconnect ? 'backup.disconnect' : 'backup.connect')
  $<HTMLInputElement>('#backup-audio').checked = status.includeAudio
  $<HTMLInputElement>('#backup-audio').disabled = !usable
  showLine('#backup-audio-hint', backupNotes.audio?.() ?? [t('backup.audioHint'), ''])
  showLine('#backup-result', backupLine(status))
  showLine('#restore-result', restoreLine(status))
  showLine('#import-result', backupNotes.import?.() ?? ['', ''])
  renderOperationButtons('backup', $<HTMLButtonElement>('#backup-run'), $<HTMLButtonElement>('#backup-cancel'))
  renderOperationButtons('restore', $<HTMLButtonElement>('#restore-open'), $<HTMLButtonElement>('#restore-cancel'))
  $('#restore-row').classList.toggle('suggested', suggestRestore && usable && !status.running && status.restorableCount > 0)
  if (runningChanged) announceTransition(phase, status)
}

export function redrawBackup() {
  if (backupStatus) renderBackup(backupStatus)
  if ($<HTMLDialogElement>('#restore-dialog').open) renderRestoreDialog()
}

async function connectDrive() {
  const attempt = ++connectAttempt
  connecting = true
  delete backupNotes.drive
  renderBackup(backupStatus!)
  const outcome: { status?: BackupStatus; error?: unknown } = await api.backup.connect().then(
    (status) => ({ status }),
    (error: unknown) => ({ error }),
  )
  // Clicking Conectar again restarts the sign-in, which makes the previous attempt fail; only the latest one counts.
  if (attempt !== connectAttempt) return
  connecting = false
  if (outcome.error) backupNotes.drive = errorNote(outcome.error)
  else suggestRestore = true
  renderBackup(outcome.status ?? backupStatus!)
}

async function disconnectDrive() {
  connectAttempt++
  connecting = false
  suggestRestore = false
  delete backupNotes.drive
  try {
    renderBackup(await withLoading($<HTMLButtonElement>('#backup-connect'), api.backup.disconnect))
  } catch (error) {
    backupNotes.drive = errorNote(error)
    renderBackup(backupStatus!)
  }
}

const toggleDriveConnection = () => (backupStatus!.connected && !backupStatus!.needsReconnect ? disconnectDrive() : connectDrive())

async function changeBackupAudio() {
  delete backupNotes.audio
  try {
    renderBackup(await api.backup.setAudio($<HTMLInputElement>('#backup-audio').checked))
    showSaveState(t('save.done'))
  } catch (error) {
    backupNotes.audio = errorNote(error)
    renderBackup(backupStatus!)
  }
}

async function runBackupNow() {
  requesting.backup = true
  renderBackup(backupStatus!)
  try {
    const { cancelled } = await api.backup.run()
    if (cancelled) backupNotes.backup = () => [t('backup.cancelled'), '']
  } catch (error) {
    backupNotes.backup = errorNote(error)
  }
  requesting.backup = false
  renderBackup(backupStatus!)
  announceOutcome('backup')
}

function cancelBackupOperation() {
  cancellingBackup = true
  api.backup.cancel()
  renderBackup(backupStatus!)
}

async function openRestoreDialog() {
  requesting.restore = true
  suggestRestore = false
  delete backupNotes.restore
  renderBackup(backupStatus!)
  try {
    showRestoreDialog(await api.backup.restorable())
  } catch (error) {
    backupNotes.restore = errorNote(error)
    announceOutcome('restore')
  }
  requesting.restore = false
  renderBackup(backupStatus!)
}

function restoreCancelledText(count: number) {
  if (!count) return t('backup.restoreCancelled.none')
  return countText('backup.restoreCancelled', count)
}

function restoreNote({ restored, cancelled }: RestoreResult): Note {
  if (cancelled) return () => [restoreCancelledText(restored.length), '']
  return () => [`✓ ${countText('backup.restored', restored.length)}`, 'ok']
}

async function restoreChosen() {
  const ids = chosenRestorable().map((meeting) => meeting.id)
  $<HTMLDialogElement>('#restore-dialog').close()
  restoring = true
  requesting.restore = true
  renderBackup(backupStatus!)
  try {
    backupNotes.restore = restoreNote(await api.backup.restore(ids))
  } catch (error) {
    backupNotes.restore = errorNote(error)
  }
  restoring = false
  requesting.restore = false
  renderBackup(backupStatus!)
  announceOutcome('restore')
  await refreshList()
}

function importText({ imported, existing }: ImportResult) {
  const parts = [imported.length ? countText('import.imported', imported.length) : t('import.imported.none')]
  if (existing.length) parts.push(countText('import.existing', existing.length))
  return parts.join(', ')
}

function importNote(result: ImportResult): Note {
  return () => [`✓ ${importText(result)}`, 'ok']
}

const importFromFolder = () =>
  withLoading($<HTMLButtonElement>('#import-folder'), async () => {
    delete backupNotes.import
    let result: ImportResult | null | undefined
    try {
      result = await api.importMeetings()
    } catch (error) {
      backupNotes.import = errorNote(error)
    }
    if (result) backupNotes.import = importNote(result)
    if (backupStatus) renderBackup(backupStatus)
    if (result) await refreshList()
  })

export function initBackup() {
  $('#backup-connect').onclick = toggleDriveConnection
  $('#backup-audio').onchange = changeBackupAudio
  $('#backup-run').onclick = runBackupNow
  $('#backup-cancel').onclick = cancelBackupOperation
  $('#restore-open').onclick = openRestoreDialog
  $('#restore-cancel').onclick = cancelBackupOperation
  $('#restore-show-deleted').onchange = toggleDeletedHere
  $('#restore-dismiss').onclick = () => $<HTMLDialogElement>('#restore-dialog').close()
  $('#restore-confirm').onclick = restoreChosen
  $('#import-folder').onclick = importFromFolder
  api.backup.onChanged(renderBackup)
  api.backup.onProgress((progress) => {
    backupProgress = progress
    if (backupStatus) renderBackup(backupStatus)
  })
}

export function loadBackupStatus() {
  // Reading the backup status can wait on a keychain prompt, so it must not hold up the meeting list.
  api.backup.status().then(renderFirstBackupStatus, (error: unknown) => renderFirstBackupStatus(unavailableBackupStatus(error)))
}

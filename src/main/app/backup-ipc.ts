import { dialog, ipcMain, shell } from 'electron'
import { createBackupService } from '../backup/backup-service.ts'
import { oauthCredentials } from '../backup/google-auth.ts'
import { log } from './log.ts'
import { googleOAuthFile, notesDir, userDataDir } from './paths.ts'
import { decryptSecret, encryptSecret } from './secrets.ts'
import { mainWindow, sendToMainWindow } from './windows.ts'
import type { BackupService } from '../backup/backup-service.ts'

let backup: BackupService | null = null

export function startBackup({ meetingsInUse }: { meetingsInUse: () => Set<string> }) {
  backup = createBackupService({
    credentials: oauthCredentials({ file: googleOAuthFile }),
    notesDir,
    userDataDir: userDataDir(),
    skipIds: meetingsInUse,
    encrypt: encryptSecret,
    decrypt: decryptSecret,
    openBrowser: (url: string) => shell.openExternal(url),
    emit: sendToMainWindow,
    reportError: (what, error) => log.error(what, error),
  })
}

function startedBackup() {
  if (!backup) throw new Error('The backup service has not started yet')
  return backup
}

// The meeting handlers have already done their work when they tell the backup, so a backup failure must not fail them.
function tellBackup(notify: (service: BackupService) => void) {
  if (!backup) return
  try {
    notify(backup)
  } catch (error) {
    log.error('Backup service failed', error)
  }
}

export const requestBackup = () => tellBackup((service) => service.request())
export const rememberDeletedMeeting = (id: string) => tellBackup((service) => service.rememberDeleted(id))
export const saveBackupManifest = () => tellBackup((service) => service.saveManifest())

/** null while the backup service has not started. */
export const backupConnected = async () => (backup ? (await backup.status()).connected : null)

export function registerBackupIpc() {
  ipcMain.handle('backup:status', () => startedBackup().status())
  ipcMain.handle('backup:connect', () => startedBackup().connect())
  ipcMain.handle('backup:disconnect', () => startedBackup().disconnect())
  ipcMain.handle('backup:set-audio', (_event, includeAudio: boolean) => startedBackup().setIncludeAudio(includeAudio))
  ipcMain.handle('backup:run', () => startedBackup().run())
  ipcMain.on('backup:cancel', () => startedBackup().cancel())
  ipcMain.handle('backup:restorable', () => startedBackup().restorable())
  ipcMain.handle('backup:restore', (_event, ids: string[]) => startedBackup().restore(ids))
  ipcMain.handle('meetings:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow(), { properties: ['openDirectory'] })
    if (canceled || !filePaths.length) return null
    return startedBackup().importFolder(filePaths[0])
  })
}

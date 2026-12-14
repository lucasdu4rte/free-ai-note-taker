import { app, ipcMain, shell } from 'electron'
import electronUpdater from 'electron-updater'
import { t } from '../../shared/i18n.ts'
import { releaseUpdate } from '../../shared/notes.ts'
import { log } from './log.ts'
import { overlayWindow } from './overlay.ts'
import { isRecording } from './recording.ts'
import { mainWindow } from './windows.ts'
import type { CancellationToken, UpdateInfo } from 'electron-updater'
import type { GithubRelease } from '../../shared/notes.ts'
import type { LogLevel } from '../diagnostics/logger.ts'

// Updates come from this repo's GitHub Releases (latest.yml). A downloaded update installs when the app quits,
// so it never cuts a recording short; the sidebar also offers to restart right away.
// Downloads wait for the user: on a metered connection they may not want the installer's megabytes right now.
// Squirrel.Mac installs an update only when it is signed with the same Apple Developer ID as the running app, and this
// app is signed ad hoc. So on macOS the app checks the releases itself and sends the user to download the new .dmg.
const installsUpdatesItself = process.platform !== 'darwin'
const LATEST_RELEASE_PAGE = 'https://github.com/lucasdu4rte/free-ai-note-taker/releases/latest'
const LATEST_RELEASE_API = 'https://api.github.com/repos/lucasdu4rte/free-ai-note-taker/releases/latest'

let updateDownload: CancellationToken | null = null
const updateSummary = (info: UpdateInfo) => ({ version: info.version, bytes: info.files?.[0]?.size ?? 0 })
const errorDetail = (error: unknown) => (error instanceof Error ? (error.stack ?? error.message) : String(error))
const logUpdate = (level: LogLevel) => (message: string) => log[level](`update: ${message}`)

async function checkReleasePage() {
  const response = await fetch(LATEST_RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`${LATEST_RELEASE_API} answered HTTP ${response.status}`)
  const update = releaseUpdate((await response.json()) as GithubRelease, app.getVersion(), process.arch)
  logUpdate('info')(`the latest release is ${update.latest}, this app is ${app.getVersion()}`)
  return update
}

async function checkWithUpdater() {
  const result = await electronUpdater.autoUpdater.checkForUpdates()
  const latest = result?.updateInfo.version ?? app.getVersion()
  return { latest, available: latest !== app.getVersion(), bytes: result ? updateSummary(result.updateInfo).bytes : 0, manual: false }
}

function watchReleasePage() {
  checkReleasePage()
    .then(({ latest, available, bytes, manual }) => available && mainWindow().webContents.send('update:available', { version: latest, bytes, manual }))
    .catch((error: unknown) => logUpdate('error')(errorDetail(error)))
}

export function watchUpdates() {
  if (!installsUpdatesItself) return watchReleasePage()
  const { autoUpdater } = electronUpdater
  autoUpdater.logger = { info: logUpdate('info'), warn: logUpdate('warn'), error: logUpdate('error'), debug: () => {} }
  autoUpdater.autoDownload = false
  autoUpdater.on('update-available', (info) => mainWindow().webContents.send('update:available', updateSummary(info)))
  autoUpdater.on('download-progress', ({ transferred, total, bytesPerSecond }) => mainWindow().webContents.send('update:progress', { transferred, total, bytesPerSecond }))
  autoUpdater.on('update-downloaded', ({ version }) => mainWindow().webContents.send('update:ready', version))
  autoUpdater.on('error', (error) => console.error('Update failed:', error.message))
  autoUpdater.checkForUpdates().catch(() => {})
}

export function registerUpdateIpc() {
  ipcMain.handle('app:version', () => app.getVersion())

  ipcMain.handle('update:check', async () => {
    if (!app.isPackaged) throw new Error(t('error.updateOnlyInstalled'))
    try {
      return await (installsUpdatesItself ? checkWithUpdater() : checkReleasePage())
    } catch (error) {
      // electron-updater's message carries the request URL, every response header and a stack trace.
      logUpdate('error')(errorDetail(error))
      throw new Error(t('update.checkFailed'))
    }
  })

  ipcMain.on('update:open-page', () => shell.openExternal(LATEST_RELEASE_PAGE))

  ipcMain.handle('update:download', async () => {
    if (updateDownload) return { cancelled: false }
    const token = new electronUpdater.CancellationToken()
    updateDownload = token
    try {
      await electronUpdater.autoUpdater.downloadUpdate(token)
      return { cancelled: false }
    } catch (error) {
      if (token.cancelled) return { cancelled: true }
      logUpdate('error')(errorDetail(error))
      throw new Error(t('update.downloadError'))
    } finally {
      updateDownload = null
    }
  })

  ipcMain.on('update:cancel', () => updateDownload?.cancel())

  ipcMain.on('update:install', () => {
    if (isRecording()) return
    // A silent install left the window on screen, looking frozen, until the installer killed it.
    // Hiding it right away and showing the installer's progress bar makes the restart visible.
    mainWindow().hide()
    overlayWindow().hide()
    electronUpdater.autoUpdater.quitAndInstall(false, true)
  })
}

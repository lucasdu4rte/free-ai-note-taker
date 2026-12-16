import { app, globalShortcut, net } from 'electron'
import { registerAudioConversionIpc } from './app/audio-conversion-ipc.ts'
import { registerAudioImportIpc } from './app/audio-import.ts'
import { registerBackupIpc, rememberDeletedMeeting, requestBackup, saveBackupManifest, startBackup } from './app/backup-ipc.ts'
import { registerAskIpc } from './app/ask-ipc.ts'
import { refreshCliFiles, registerCliIpc } from './app/cli-ipc.ts'
import { registerVoicesIpc } from './app/voices.ts'
import { registerDiagnosticsIpc } from './app/diagnostics-ipc.ts'
import { logAppStart, startLogging } from './app/log.ts'
import { meetingsInUse, registerMeetingIpc } from './app/meetings.ts'
import { createOverlay, registerOverlayIpc } from './app/overlay.ts'
import { settingsFile, useSandboxHomeIfAsked } from './app/paths.ts'
import { applySavedTheme, applySavedUiLanguage, keepsRunningOnClose, registerPreferencesIpc, registerSavedShortcut } from './app/preferences.ts'
import { allowSystemAudioCapture, registerRecordingIpc } from './app/recording.ts'
import { decryptSecret, encryptSecret } from './app/secrets.ts'
import { registerSettingsIpc } from './app/settings-ipc.ts'
import { createSettingsStore } from './app/settings-store.ts'
import { applyKeepRunning, refreshTrayMenu } from './app/tray.ts'
import { registerUpdateIpc, watchUpdates } from './app/updates.ts'
import { allowMainWindowToClose, createMainWindow, showMainWindowIfCreated } from './app/windows.ts'

// Chromium's network stack honours the Windows proxy/PAC settings that corporate networks rely on.
globalThis.fetch = net.fetch as typeof fetch

useSandboxHomeIfAsked()
startLogging()

const settings = createSettingsStore({ file: settingsFile, encrypt: encryptSecret, decrypt: decryptSecret })

registerRecordingIpc({ loadSettings: settings.loadSettings, onRecordingChanged: refreshTrayMenu })
registerMeetingIpc({ loadSettings: settings.loadSettings, requestBackup, rememberDeletedMeeting })
registerAskIpc({ loadSettings: settings.loadSettings, requestBackup })
registerBackupIpc()
registerAudioImportIpc({ requestBackup })
registerAudioConversionIpc({ meetingsInUse, requestBackup })
registerSettingsIpc(settings)
registerOverlayIpc()
registerUpdateIpc()
registerDiagnosticsIpc({ loadSettings: settings.loadSettings })
registerPreferencesIpc()
registerCliIpc()
registerVoicesIpc()

// A second copy would fight the first over the global shortcut and the meeting being recorded.
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', showMainWindowIfCreated)
// Clicking the Dock icon brings back a window that was closed to the tray.
app.on('activate', showMainWindowIfCreated)

app.whenReady().then(() => {
  applySavedTheme()
  applySavedUiLanguage()
  logAppStart()
  allowSystemAudioCapture()
  createMainWindow({ keepsRunningOnClose })
  createOverlay()
  applyKeepRunning(keepsRunningOnClose())
  if (app.isPackaged) watchUpdates()
  registerSavedShortcut()
  refreshCliFiles()
  startBackup({ meetingsInUse })
})

app.on('before-quit', () => {
  allowMainWindowToClose()
  saveBackupManifest()
})

// A second copy quits before it is ready, and globalShortcut throws if touched then.
app.on('will-quit', () => app.isReady() && globalShortcut.unregisterAll())

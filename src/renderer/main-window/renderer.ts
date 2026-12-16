import { reportUncaughtErrors } from '../error-reports.ts'
import { t } from '../../shared/i18n.ts'
import { showAppNotice } from './app-notices.ts'
import { initLibraryAsk, loadLibraryAsk } from './ask/ask-library.ts'
import { initBackup, loadBackupStatus } from './backup/backup.ts'
import { initCli, loadCli } from './cli.ts'
import { initComboboxes } from './combobox.ts'
import { initDiagnostics } from './diagnostics.ts'
import { errorText } from './format.ts'
import { initAudioImport } from './import/audio-import.ts'
import { initMeetings, loadMeetings, processRecordedMeeting } from './meetings/meetings.ts'
import { initNavigation } from './navigation.ts'
import { initPreferences, loadPreferences } from './preferences.ts'
import { initAudioDevices, refreshAudioDevices } from './recording/devices.ts'
import { initRecording } from './recording/record-button.ts'
import { loadSettingsProblems } from './settings/problems.ts'
import { initSettings, loadSettings } from './settings/settings.ts'
import { initShortcut, loadShortcut } from './shortcut.ts'
import { initTasks, loadTasks } from './tasks/tasks.ts'
import { initUiLanguage, loadUiLanguage } from './ui-language.ts'
import { initUpdates, loadAppVersion } from './updates.ts'

type StartupStep = [area: string, run: () => unknown]

// Every area listens to its buttons and to the main process before any of them waits for data, so nothing that
// happens while the window loads is missed.
const WIRING: StartupStep[] = [
  ['the select boxes', initComboboxes],
  ['the settings form', initSettings],
  ['recording', () => initRecording({ onRecorded: processRecordedMeeting })],
  ['updates', initUpdates],
  ['the diagnostics', initDiagnostics],
  ['navigation', initNavigation],
  ['the meetings', initMeetings],
  ['the tasks', initTasks],
  ['the questions about every meeting', initLibraryAsk],
  ['the preferences', initPreferences],
  ['the audio devices', initAudioDevices],
  ['the agent connection', initCli],
  ['backup', initBackup],
  ['the import of audio files', initAudioImport],
  ['the app language choice', initUiLanguage],
  ['the shortcut', initShortcut],
]

const LOADING: StartupStep[] = [
  ['the settings', loadSettings],
  ['the settings warnings', loadSettingsProblems],
  ['the shortcut', loadShortcut],
  ['the app version', loadAppVersion],
  ['the preferences', loadPreferences],
  ['the audio devices', refreshAudioDevices],
  ['the agent connection', loadCli],
  ['the backup status', loadBackupStatus],
  ['the meetings', loadMeetings],
  ['the tasks', loadTasks],
  ['the questions about every meeting', loadLibraryAsk],
]

// One area failing, such as a preference that cannot be read, must not keep the meeting list or Record from working.
async function attempt(what: string, run: () => unknown) {
  try {
    await run()
  } catch (error) {
    console.error(`Could not ${what}:`, error)
    showAppNotice(t('startup.partFailed', { detail: error instanceof Error ? errorText(error) : String(error) }))
  }
}

reportUncaughtErrors()
await attempt('load the app language', loadUiLanguage)
for (const [area, wire] of WIRING) await attempt(`set up ${area}`, wire)
for (const [area, load] of LOADING) await attempt(`load ${area}`, load)

import { app } from 'electron'
import os from 'node:os'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { MEETING_ID } from '../meetings/meeting-files.ts'

// Tests and contributors point the app at a throwaway folder, so it never touches the real meetings, settings or terminal command.
const sandboxHome = process.env.FREE_AI_NOTE_TAKER_HOME

export function useSandboxHomeIfAsked() {
  if (!sandboxHome) return
  app.setPath('userData', path.join(sandboxHome, 'userData'))
  app.setPath('documents', path.join(sandboxHome, 'documents'))
}

export const cliHost = () =>
  sandboxHome
    ? { homeDir: sandboxHome, localAppData: path.join(sandboxHome, 'localAppData') }
    : { homeDir: os.homedir(), localAppData: process.env.LOCALAPPDATA, claudeConfigDir: process.env.CLAUDE_CONFIG_DIR }

const inUserData = (name: string) => path.join(app.getPath('userData'), name)

export const userDataDir = () => app.getPath('userData')
export const notesDir = () => path.join(app.getPath('documents'), 'Free AI Note Taker')
export const modelsDir = () => inUserData('models')
export const settingsFile = () => inUserData('settings.json')
export const voicesDir = () => inUserData('voices')
export const libraryQuestionsFile = () => inUserData('questions.json')
export const shortcutFile = () => inUserData('shortcut.txt')
export const themeFile = () => inUserData('theme.txt')
export const uiLanguageFile = () => inUserData('language.txt')
export const overlayOpacityFile = () => inUserData('overlay-opacity.txt')
export const keepRunningFile = () => inUserData('keep-running.txt')
export const compressAudioFile = () => inUserData('compress-audio.txt')
export const audioToCompressFile = () => inUserData('audio-to-compress.json')
export const logsDir = () => inUserData('logs')
export const logFile = () => path.join(logsDir(), 'app.log')

export function meetingDir(id: string) {
  if (!MEETING_ID.test(id)) throw new Error(t('error.invalidMeeting', { id }))
  return path.join(notesDir(), id)
}

// Bundled files are found from where this file is compiled to (out/main/app/paths.js), so they change if it moves.
const compiledRoot = path.join(import.meta.dirname, '..', '..')
const compiledMain = path.join(compiledRoot, 'main')

export const preload = path.join(compiledRoot, 'preload', 'preload.cjs')
export const mainWindowPage = path.join(compiledRoot, 'renderer', 'main-window', 'index.html')
export const overlayPage = path.join(compiledRoot, 'renderer', 'overlay', 'overlay.html')
export const googleOAuthFile = path.join(compiledRoot, 'google-oauth.json')
export const transcribeWorkerScript = path.join(compiledMain, 'processing', 'transcribe-worker.js')
export const cliScript = path.join(compiledMain, 'cli', 'cli.js')
export const trayIcon = () => path.join(compiledMain, 'icons', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png')

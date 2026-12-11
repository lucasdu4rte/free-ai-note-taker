import { app, globalShortcut, ipcMain, nativeTheme, shell, systemPreferences } from 'electron'
import fs from 'node:fs'
import { UI_LANGUAGE_PREFERENCES, getLocale, resolveUiLocale, setLocale, t } from '../../shared/i18n.ts'
import { shortcutLabel } from '../../shared/notes.ts'
import { readIfExists } from '../meetings/meeting-files.ts'
import { overlayWindow } from './overlay.ts'
import { keepRunningFile, overlayOpacityFile, shortcutFile, themeFile, uiLanguageFile } from './paths.ts'
import { applyKeepRunning, refreshTrayMenu } from './tray.ts'
import { mainWindow } from './windows.ts'
import type { Theme } from '../../shared/types.ts'

// Ctrl+Shift+R would steal the browsers' hard-reload shortcut system-wide.
const DEFAULT_SHORTCUT = 'CommandOrControl+Alt+R'
const THEMES = ['system', 'light', 'dark']
const OVERLAY_OPACITY = { min: 30, max: 100, default: 70 }
const SYSTEM_AUDIO_SETTINGS: Record<string, string> = {
  win32: 'ms-settings:sound',
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
}

let shortcut: string | null = null

function registerShortcut(accelerator: string) {
  if (!globalShortcut.register(accelerator, () => mainWindow().webContents.send('recording:toggle'))) return false
  shortcut = accelerator
  return true
}

const currentShortcut = () => (shortcut ? shortcutLabel(shortcut, process.platform) : null)
const savedUiLanguage = () => readIfExists(uiLanguageFile())?.trim() || 'system'
const applyUiLanguage = (preference: string) => setLocale(resolveUiLocale(preference, app.getPreferredSystemLanguages()))

export const keepsRunningOnClose = () => readIfExists(keepRunningFile())?.trim() !== 'false'
export const registerSavedShortcut = () => registerShortcut(readIfExists(shortcutFile())?.trim() || DEFAULT_SHORTCUT)
export const applySavedUiLanguage = () => applyUiLanguage(savedUiLanguage())

export function applySavedTheme() {
  nativeTheme.themeSource = (readIfExists(themeFile())?.trim() || 'system') as Theme
}

export function registerPreferencesIpc() {
  ipcMain.handle('app:shortcut', currentShortcut)
  // Paused while the user presses a new combination, so pressing the current one does not start a recording.
  ipcMain.handle('app:shortcut-pause', () => globalShortcut.unregisterAll())
  ipcMain.handle('app:shortcut-set', (_event, accelerator: string | null) => {
    const previous = shortcut
    if (accelerator && registerShortcut(accelerator)) {
      fs.writeFileSync(shortcutFile(), accelerator)
      return { label: currentShortcut() }
    }
    if (previous) registerShortcut(previous)
    return { label: currentShortcut(), taken: Boolean(accelerator) }
  })

  ipcMain.handle('app:language', () => ({ preference: savedUiLanguage(), locale: getLocale() }))
  ipcMain.handle('app:language-set', (_event, preference: string) => {
    if (!UI_LANGUAGE_PREFERENCES.includes(preference)) throw new Error(t('error.invalidLanguage', { language: preference }))
    fs.writeFileSync(uiLanguageFile(), preference)
    applyUiLanguage(preference)
    overlayWindow().webContents.send('app:language-changed', getLocale())
    refreshTrayMenu()
    return getLocale()
  })

  ipcMain.handle('app:keep-running', keepsRunningOnClose)
  ipcMain.handle('app:keep-running-set', (_event, enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error(t('error.invalidKeepRunning'))
    fs.writeFileSync(keepRunningFile(), String(enabled))
    applyKeepRunning(enabled)
  })

  ipcMain.handle('app:theme', () => nativeTheme.themeSource)
  ipcMain.handle('app:theme-set', (_event, theme: string) => {
    if (!THEMES.includes(theme)) throw new Error(t('error.invalidTheme', { theme }))
    nativeTheme.themeSource = theme as Theme
    fs.writeFileSync(themeFile(), theme)
  })

  ipcMain.handle('overlay:opacity', () => Number(readIfExists(overlayOpacityFile())) || OVERLAY_OPACITY.default)
  ipcMain.handle('overlay:opacity-set', (_event, percent: number) => {
    if (!Number.isInteger(percent) || percent < OVERLAY_OPACITY.min || percent > OVERLAY_OPACITY.max) throw new Error(t('error.invalidOpacity', { value: percent }))
    fs.writeFileSync(overlayOpacityFile(), String(percent))
    overlayWindow().webContents.send('overlay:opacity', percent)
  })

  // macOS hands an app that never asked for the mic silence instead of an error, so it is asked for before each capture
  // (no dialog once it is granted).
  ipcMain.handle('app:microphone-access', () => process.platform !== 'darwin' || systemPreferences.askForMediaAccess('microphone'))
  ipcMain.on('app:open-microphone-settings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'))
  ipcMain.on('app:open-sound-settings', () => shell.openExternal(SYSTEM_AUDIO_SETTINGS[process.platform]))
}

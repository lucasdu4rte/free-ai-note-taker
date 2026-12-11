import { app, BrowserWindow, nativeTheme } from 'electron'
import { mainWindowPage, preload } from './paths.ts'

let win: BrowserWindow | null = null
let quitting = false

export function mainWindow() {
  if (!win) throw new Error('The main window has not been created yet')
  return win
}

export function createMainWindow({ keepsRunningOnClose }: { keepsRunningOnClose: () => boolean }) {
  const window = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 860,
    minHeight: 560,
    title: 'Free AI Note Taker',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141518' : '#FFFFFF',
    webPreferences: { preload },
  })
  win = window
  window.removeMenu()
  window.loadFile(mainWindowPage)
  // The window only ever shows its own page: a file dropped on it or a link must not take the app away.
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault()
  })
  // The window records the audio, so it is hidden instead of closed: a recording keeps going and the shortcut still works.
  window.on('close', (event) => {
    if (quitting || !keepsRunningOnClose()) return
    event.preventDefault()
    window.hide()
  })
  // The overlay is a window too, so closing the main window has to end the app explicitly.
  window.on('closed', () => app.quit())
}

export function allowMainWindowToClose() {
  quitting = true
}

export function showMainWindow() {
  const window = mainWindow()
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

/** Whether the app is on its way out. A window hidden to the tray is not: the app keeps working behind it. */
export const isAppClosing = () => quitting || Boolean(win?.isDestroyed())

/** Whether the user is looking at the app: a window hidden to the tray, minimized or behind another app is not in front. */
export const isMainWindowInFront = () => Boolean(win && !win.isDestroyed() && win.isVisible() && win.isFocused())

export function showMainWindowIfCreated() {
  if (win) showMainWindow()
}

export function focusMainWindow(channel: string, ...args: unknown[]) {
  showMainWindow()
  mainWindow().webContents.send(channel, ...args)
}

export function sendToMainWindow(channel: string, payload: unknown) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

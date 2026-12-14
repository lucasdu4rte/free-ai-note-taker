import { app, Menu, Tray } from 'electron'
import { t } from '../../shared/i18n.ts'
import { trayIcon } from './paths.ts'
import { isRecording } from './recording.ts'
import { mainWindow, showMainWindow } from './windows.ts'

let tray: Tray | null = null

export function refreshTrayMenu() {
  if (!tray) return
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t('tray.open'), click: showMainWindow },
      { label: t(isRecording() ? 'tray.stop' : 'tray.record'), click: () => mainWindow().webContents.send('recording:toggle') },
      { type: 'separator' },
      { label: t('tray.quit'), click: () => app.quit() },
    ]),
  )
}

export function applyKeepRunning(enabled: boolean) {
  if (!enabled) {
    tray?.destroy()
    tray = null
    return
  }
  if (tray) return
  tray = new Tray(trayIcon())
  tray.setToolTip('Free AI Note Taker')
  // macOS opens the context menu on click; Windows and Linux only on right-click, so a left click brings the window back.
  tray.on('click', () => process.platform !== 'darwin' && showMainWindow())
  refreshTrayMenu()
}

import { BrowserWindow, ipcMain, screen } from 'electron'
import { overlayPage, preload } from './paths.ts'
import { focusMainWindow, mainWindow } from './windows.ts'
import type { OverlayState } from '../../shared/types.ts'

const OVERLAY_SIZE = { width: 640, height: 112, bottomMargin: 24 }
const COLLAPSED_OVERLAY_SIZE = { width: 48, height: 48 }
const DRAG_THRESHOLD_PX = 4
const DRAG_POLL_MS = 16

interface OverlayDrag {
  cursor: Electron.Point
  x: number
  y: number
  moved: boolean
  timer?: NodeJS.Timeout
  lastX?: number
  lastY?: number
}

let overlay: BrowserWindow | null = null
let overlayState: OverlayState = { phase: 'hidden' }
let overlayCollapsed = false
let overlayDrag: OverlayDrag | null = null

export function overlayWindow() {
  if (!overlay) throw new Error('The overlay window has not been created yet')
  return overlay
}

export const isOverlayCollapsed = () => overlayCollapsed

export function createOverlay() {
  const { workArea } = screen.getPrimaryDisplay()
  const window = new BrowserWindow({
    width: OVERLAY_SIZE.width,
    height: OVERLAY_SIZE.height,
    x: Math.round(workArea.x + (workArea.width - OVERLAY_SIZE.width) / 2),
    y: workArea.y + workArea.height - OVERLAY_SIZE.height - OVERLAY_SIZE.bottomMargin,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: { preload },
  })
  window.setAlwaysOnTop(true, 'screen-saver')
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // If the mouse-up of a drag never reaches the ball (another window on top got it), the next click elsewhere ends the drag.
  window.on('blur', () => stopOverlayDrag())
  window.loadFile(overlayPage)
  overlay = window
}

// Keeps the bar's bottom-center where it is, so a bar the user dragged away stays there, and keeps it on screen.
function resizeOverlay(collapsed: boolean) {
  const { width, height } = collapsed ? COLLAPSED_OVERLAY_SIZE : OVERLAY_SIZE
  const current = overlayWindow().getBounds()
  const { workArea } = screen.getDisplayMatching(current)
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
  overlayWindow().setBounds({
    width,
    height,
    x: clamp(Math.round(current.x + (current.width - width) / 2), workArea.x, workArea.x + workArea.width - width),
    y: clamp(current.y + current.height - height, workArea.y, workArea.y + workArea.height - height),
  })
}

export function showOverlay(state: OverlayState) {
  overlayState = state
  overlayWindow().webContents.send('overlay:state', state)
  // showInactive keeps the focus on Teams instead of jumping to the overlay.
  if (!overlayWindow().isVisible()) overlayWindow().showInactive()
}

export function hideOverlay() {
  stopOverlayDrag()
  overlayState = { phase: 'hidden' }
  // A hidden window keeps running, so the recording view's timer has to be told to stop.
  overlayWindow().webContents.send('overlay:state', overlayState)
  overlayWindow().hide()
}

function stopOverlayDrag() {
  if (!overlayDrag) return { moved: false }
  clearInterval(overlayDrag.timer)
  const { moved } = overlayDrag
  overlayDrag = null
  return { moved }
}

function followCursorWithOverlay() {
  if (!overlayDrag) return
  const now = screen.getCursorScreenPoint()
  const dx = now.x - overlayDrag.cursor.x
  const dy = now.y - overlayDrag.cursor.y
  if (!overlayDrag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
  overlayDrag.moved = true
  const { workArea } = screen.getDisplayNearestPoint(now)
  const { width, height } = overlayCollapsed ? COLLAPSED_OVERLAY_SIZE : OVERLAY_SIZE
  // Windows display scaling gives fractional cursor points, and setBounds throws on anything but integers.
  const clamp = (value: number, min: number, max: number) => Math.round(Math.min(Math.max(value, min), max))
  const x = clamp(overlayDrag.x + dx, workArea.x, workArea.x + workArea.width - width)
  const y = clamp(overlayDrag.y + dy, workArea.y, workArea.y + workArea.height - height)
  if (x === overlayDrag.lastX && y === overlayDrag.lastY) return
  overlayDrag.lastX = x
  overlayDrag.lastY = y
  // With display scaling, Windows grows the window a pixel on every setPosition, which slid the ball away from a still
  // cursor. setBounds with the fixed size, only when the cursor moved, keeps it in place.
  overlayWindow().setBounds({ x, y, width, height })
}

function startOverlayDrag() {
  stopOverlayDrag()
  const cursor = screen.getCursorScreenPoint()
  const [x, y] = overlayWindow().getPosition()
  overlayDrag = { cursor, x, y, moved: false }
  overlayDrag.timer = setInterval(followCursorWithOverlay, DRAG_POLL_MS)
}

export function registerOverlayIpc() {
  ipcMain.handle('overlay:get-state', () => overlayState)
  ipcMain.on('overlay:stop', () => mainWindow().webContents.send('recording:toggle'))
  ipcMain.on('overlay:toggle-mic', () => {
    if (overlayState.phase !== 'recording') return
    const micMuted = !overlayState.micMuted
    mainWindow().webContents.send('recording:mic-muted', micMuted)
    showOverlay({ ...overlayState, micMuted })
  })
  ipcMain.on('overlay:drag-start', startOverlayDrag)
  ipcMain.handle('overlay:drag-end', stopOverlayDrag)
  ipcMain.on('overlay:collapse', (_event, collapsed: boolean) => {
    if (overlayState.phase !== 'recording' || typeof collapsed !== 'boolean') return
    overlayCollapsed = collapsed
    resizeOverlay(collapsed)
    showOverlay({ ...overlayState, collapsed })
  })
  ipcMain.on('overlay:open-settings', () => focusMainWindow('settings:show'))
}

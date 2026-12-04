import { app, BrowserWindow, Menu, Tray, desktopCapturer, dialog, globalShortcut, ipcMain, nativeTheme, net, safeStorage, screen, session, shell, systemPreferences, utilityProcess } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import electronUpdater from 'electron-updater'
import { DEFAULT_SETTINGS, LLM_PRESETS, providerLabel, withSettingsDefaults } from './presets.js'
import { FILES, MEETING_ID, completedSteps, isMeetingSummaryLanguage, processMeeting, readIfExists, testTranscription } from './pipeline.js'
import { UI_LANGUAGE_PREFERENCES, getLocale, resolveUiLocale, setLocale, t } from './i18n.js'
import { testLlm } from './llm.js'
import { parseSummary, releaseUpdate, shortcutLabel, summaryPreview, toggleTask } from './notes.js'
import { HEADER_BYTES, SAMPLE_RATE, floatToInt16, repairWavHeader, wavHeader } from './wav.js'
import { DEFAULT_MCP_PORT, httpCommand, isValidPort, mcpUrl, startMcpServer, wslCommand } from './mcp.js'
import { createBackupService } from './backup-service.js'
import { oauthCredentials } from './google-auth.js'

// Chromium's network stack honours the Windows proxy/PAC settings that corporate networks rely on.
globalThis.fetch = net.fetch

// Ctrl+Shift+R would steal the browsers' hard-reload shortcut system-wide.
const DEFAULT_SHORTCUT = 'CommandOrControl+Alt+R'
const OVERLAY_SIZE = { width: 640, height: 112, bottomMargin: 24 }
const COLLAPSED_OVERLAY_SIZE = { width: 48, height: 48 }
const DRAG_THRESHOLD_PX = 4
const DRAG_POLL_MS = 16
const MAX_TITLE_LENGTH = 120
const MIN_RECORDING_SECONDS = 3
const MODELS_TIMEOUT_MS = 3000
const THEMES = ['system', 'light', 'dark']
const OVERLAY_OPACITY = { min: 30, max: 100, default: 70 }

const notesDir = () => path.join(app.getPath('documents'), 'Free AI Note Taker')
const modelsDir = () => path.join(app.getPath('userData'), 'models')
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json')
const shortcutFile = () => path.join(app.getPath('userData'), 'shortcut.txt')
const themeFile = () => path.join(app.getPath('userData'), 'theme.txt')
const uiLanguageFile = () => path.join(app.getPath('userData'), 'language.txt')
const overlayOpacityFile = () => path.join(app.getPath('userData'), 'overlay-opacity.txt')
const keepRunningFile = () => path.join(app.getPath('userData'), 'keep-running.txt')
const mcpFile = () => path.join(app.getPath('userData'), 'mcp.json')
const updateLogFile = () => path.join(app.getPath('userData'), 'update.log')
const preload = path.join(import.meta.dirname, 'preload.cjs')

function meetingDir(id) {
  if (!MEETING_ID.test(id)) throw new Error(t('error.invalidMeeting', { id }))
  return path.join(notesDir(), id)
}

const audioSeconds = (file) => (fs.existsSync(file) ? (fs.statSync(file).size - HEADER_BYTES) / (SAMPLE_RATE * 2) : 0)

function meetingInfo(id) {
  const summary = readIfExists(path.join(meetingDir(id), FILES.summary))
  const customTitle = readIfExists(path.join(meetingDir(id), FILES.title))
  const seconds = audioSeconds(path.join(meetingDir(id), FILES.audio))
  return {
    id,
    title: customTitle || parseSummary(summary).title,
    preview: summaryPreview(summary),
    minutes: Math.max(1, Math.round(seconds / 60)),
    hasSummary: summary !== undefined,
    locked: fs.existsSync(path.join(meetingDir(id), FILES.lock)),
  }
}

const configsWithKeys = (settings) => [settings.transcription, settings.llm, ...settings.llmFallbacks, ...Object.values(settings.llmProfiles)]

async function loadSettings() {
  const saved = JSON.parse(readIfExists(settingsFile()) ?? 'null')
  if (!saved) return DEFAULT_SETTINGS
  const settings = withSettingsDefaults(saved)
  for (const config of configsWithKeys(settings)) {
    config.apiKey = config.apiKey ? (await safeStorage.decryptStringAsync(Buffer.from(config.apiKey, 'base64'))).result : ''
  }
  return settings
}

async function saveSettings(settings) {
  const stored = withSettingsDefaults(structuredClone(settings))
  for (const config of configsWithKeys(stored)) {
    config.apiKey = config.apiKey ? (await safeStorage.encryptStringAsync(config.apiKey)).toString('base64') : ''
  }
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
  fs.writeFileSync(settingsFile(), JSON.stringify(stored, null, 2))
}

let win
let overlay
let overlayState = { phase: 'hidden' }
let overlayCollapsed = false
let recording = null
let backup = null

// The meeting handlers have already done their work when they tell the backup, so a backup failure must not fail them.
function tellBackup(notify) {
  if (!backup) return
  try {
    notify(backup)
  } catch (error) {
    console.error('Backup service failed:', error)
  }
}

function createOverlay() {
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
  window.loadFile(path.join(import.meta.dirname, 'overlay.html'))
  return window
}

// Keeps the bar's bottom-center where it is, so a bar the user dragged away stays there, and keeps it on screen.
function resizeOverlay(collapsed) {
  const { width, height } = collapsed ? COLLAPSED_OVERLAY_SIZE : OVERLAY_SIZE
  const current = overlay.getBounds()
  const { workArea } = screen.getDisplayMatching(current)
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max)
  overlay.setBounds({
    width,
    height,
    x: clamp(Math.round(current.x + (current.width - width) / 2), workArea.x, workArea.x + workArea.width - width),
    y: clamp(current.y + current.height - height, workArea.y, workArea.y + workArea.height - height),
  })
}

function showOverlay(state) {
  overlayState = state
  overlay.webContents.send('overlay:state', state)
  // showInactive keeps the focus on Teams instead of jumping to the overlay.
  if (!overlay.isVisible()) overlay.showInactive()
}

function hideOverlay() {
  stopOverlayDrag()
  overlayState = { phase: 'hidden' }
  // A hidden window keeps running, so the recording view's timer has to be told to stop.
  overlay.webContents.send('overlay:state', overlayState)
  overlay.hide()
}

function showMainWindow() {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function focusMainWindow(channel, ...args) {
  showMainWindow()
  win.webContents.send(channel, ...args)
}

let tray = null
let quitting = false

const keepsRunningOnClose = () => readIfExists(keepRunningFile())?.trim() !== 'false'
const trayIcon = () => path.join(import.meta.dirname, 'icons', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png')

function refreshTrayMenu() {
  if (!tray) return
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t('tray.open'), click: showMainWindow },
      { label: t(recording ? 'tray.stop' : 'tray.record'), click: () => win.webContents.send('recording:toggle') },
      { type: 'separator' },
      { label: t('tray.quit'), click: () => app.quit() },
    ]),
  )
}

function applyKeepRunning(enabled) {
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

const SYSTEM_AUDIO_SETTINGS = {
  win32: 'ms-settings:sound',
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
}

ipcMain.handle('recording:start', async () => {
  const id = new Date().toLocaleString('sv').replaceAll(':', '-')
  fs.mkdirSync(meetingDir(id), { recursive: true })
  const fd = fs.openSync(path.join(meetingDir(id), FILES.audio), 'w')
  fs.writeSync(fd, wavHeader(0))
  recording = { id, fd }
  refreshTrayMenu()
  const { llm } = await loadSettings()
  const systemAudio = process.platform === 'win32' || process.platform === 'darwin'
  showOverlay({
    phase: 'recording',
    startedAt: Date.now(),
    systemAudio,
    micMuted: false,
    collapsed: overlayCollapsed,
    llm: LLM_PRESETS[llm.provider] ? providerLabel(LLM_PRESETS, llm.provider).split(' (')[0] : llm.model,
  })
  return id
})

ipcMain.on('recording:chunk', (_event, samples) => {
  if (recording) fs.writeSync(recording.fd, floatToInt16(samples))
})

ipcMain.on('recording:level', (_event, level) => overlay.webContents.send('overlay:level', level))

ipcMain.handle('recording:stop', () => {
  const { id, fd } = recording
  recording = null
  refreshTrayMenu()
  fs.closeSync(fd)
  const audio = path.join(meetingDir(id), FILES.audio)
  repairWavHeader(audio)
  hideOverlay()
  // A press-and-release of the shortcut leaves an empty meeting nobody wants in the list.
  if (audioSeconds(audio) >= MIN_RECORDING_SECONDS) return id
  fs.rmSync(meetingDir(id), { recursive: true, force: true })
  return null
})

// The Parakeet model and the meeting's audio take well over 1 GB of native memory that ONNX Runtime keeps after use.
// Transcribing in a child process that is killed afterwards gives all of it back to the system.
function transcribeInWorker(audioPath, config, modelsDir, onStatus, signal) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(import.meta.dirname, 'transcribe-worker.js'))
    signal?.addEventListener(
      'abort',
      () => {
        reject(signal.reason)
        child.kill()
      },
      { once: true },
    )
    child.on('message', ({ status, transcript, error }) => {
      if (status) return onStatus(status)
      child.kill()
      if (error) reject(new Error(error))
      else resolve(transcript)
    })
    child.on('exit', (code) => reject(new Error(t('error.transcriptionCrashed', { code }))))
    child.postMessage({ audioPath, config, modelsDir, locale: getLocale() })
  })
}

const processing = new Map()

ipcMain.handle('meeting:process', async (event, id, from) => {
  // Processing the WAV still being written would cache a partial raw transcript for the real run after Parar.
  if (id === recording?.id) throw new Error(t('error.stopBeforeProcessing'))
  const report = (step, detail) => event.sender.send('meeting:progress', id, step, detail)
  const controller = new AbortController()
  processing.set(id, controller)
  try {
    await processMeeting(meetingDir(id), await loadSettings(), modelsDir(), report, from, transcribeInWorker, controller.signal)
    tellBackup((service) => service.request())
    return { cancelled: false }
  } catch (error) {
    if (controller.signal.aborted) return { cancelled: true }
    throw error
  } finally {
    if (processing.get(id) === controller) processing.delete(id)
  }
})

ipcMain.on('meeting:cancel', (_event, id) => processing.get(id)?.abort())

function listMeetings() {
  fs.mkdirSync(notesDir(), { recursive: true })
  return fs.readdirSync(notesDir()).filter((name) => MEETING_ID.test(name) && name !== recording?.id).sort().reverse().map(meetingInfo)
}

function readMeetingText(id) {
  const file = (name) => readIfExists(path.join(meetingDir(id), name))
  return { summary: file(FILES.summary), transcript: file(FILES.transcript) ?? file(FILES.rawTranscript) }
}

ipcMain.handle('meetings:list', listMeetings)

const thenBackUp = (handler) => async (...args) => {
  const result = await handler(...args)
  tellBackup((service) => service.request())
  return result
}

ipcMain.on('meeting:menu', (event, id, canDelete, locked) => {
  const choose = (action) => () => event.sender.send('meeting:menu-action', id, action)
  Menu.buildFromTemplate([
    { label: t('menu.rename'), click: choose('rename') },
    { label: t(locked ? 'menu.unprotect' : 'menu.protect'), click: choose('toggle-lock') },
    { label: t('menu.delete'), enabled: canDelete && !locked, click: choose('delete') },
  ]).popup({ window: BrowserWindow.fromWebContents(event.sender) })
})

ipcMain.handle('meeting:read', (_event, id) => {
  const audio = path.join(meetingDir(id), FILES.audio)
  return {
    ...readMeetingText(id),
    audioUrl: fs.existsSync(audio) ? pathToFileURL(audio).href : undefined,
    done: completedSteps(meetingDir(id)),
    summaryLanguage: readIfExists(path.join(meetingDir(id), FILES.summaryLanguage))?.trim() ?? '',
  }
})

ipcMain.handle('meeting:summary-language', thenBackUp((_event, id, choice) => {
  if (!isMeetingSummaryLanguage(choice)) throw new Error(t('error.invalidLanguage', { language: choice }))
  const file = path.join(meetingDir(id), FILES.summaryLanguage)
  if (!choice) return fs.rmSync(file, { force: true })
  fs.writeFileSync(file, choice)
}))

ipcMain.handle('meeting:toggle-task', thenBackUp((_event, id, index, done) => {
  const file = path.join(meetingDir(id), FILES.summary)
  fs.writeFileSync(file, toggleTask(fs.readFileSync(file, 'utf8'), index, done))
}))

// The rename lives in its own file so reprocessing, which rewrites the summary, keeps the name the user chose.
ipcMain.handle('meeting:rename', thenBackUp((_event, id, title) => {
  const file = path.join(meetingDir(id), FILES.title)
  const name = String(title).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH)
  if (!name) return fs.rmSync(file, { force: true })
  fs.writeFileSync(file, name)
}))

ipcMain.handle('meeting:delete', async (_event, id) => {
  if (id === recording?.id) throw new Error(t('error.stopBeforeDeleting'))
  if (fs.existsSync(path.join(meetingDir(id), FILES.lock))) throw new Error(t('error.meetingLocked'))
  await shell.trashItem(meetingDir(id))
  tellBackup((service) => service.rememberDeleted(id))
})

ipcMain.handle('meeting:lock', thenBackUp((_event, id, locked) => {
  if (typeof locked !== 'boolean') throw new Error(t('error.invalidLock'))
  const file = path.join(meetingDir(id), FILES.lock)
  if (locked) fs.writeFileSync(file, 'Protegida contra exclusão no app.\n')
  else fs.rmSync(file, { force: true })
}))

ipcMain.handle('meeting:open', (_event, id) => shell.openPath(meetingDir(id)))

const meetingsInUse = () => new Set([recording?.id, ...processing.keys()].filter(Boolean))

function sendToMainWindow(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function startBackupService() {
  return createBackupService({
    credentials: oauthCredentials({ file: path.join(import.meta.dirname, 'google-oauth.json') }),
    notesDir,
    userDataDir: app.getPath('userData'),
    skipIds: meetingsInUse,
    encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
    decrypt: async (stored) => (await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))).result,
    openBrowser: (url) => shell.openExternal(url),
    emit: sendToMainWindow,
  })
}

ipcMain.handle('backup:status', () => backup.status())
ipcMain.handle('backup:connect', () => backup.connect())
ipcMain.handle('backup:disconnect', () => backup.disconnect())
ipcMain.handle('backup:set-audio', (_event, includeAudio) => backup.setIncludeAudio(includeAudio))
ipcMain.handle('backup:run', () => backup.run())
ipcMain.on('backup:cancel', () => backup.cancel())
ipcMain.handle('backup:restorable', () => backup.restorable())
ipcMain.handle('backup:restore', (_event, ids) => backup.restore(ids))
ipcMain.handle('meetings:import', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
  if (canceled || !filePaths.length) return null
  return backup.importFolder(filePaths[0])
})
ipcMain.handle('settings:get', loadSettings)
ipcMain.handle('app:version', () => app.getVersion())
ipcMain.handle('settings:save', (_event, settings) => saveSettings(settings))
ipcMain.handle('llm:models', async (_event, baseURL) => {
  const response = await fetch(`${baseURL.replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const { data } = await response.json()
  return data.map((model) => model.id).sort()
})
ipcMain.handle('settings:test', (event, section, config, samples) => {
  if (section === 'llm') return testLlm(config)
  return testTranscription(config, modelsDir(), (status) => event.sender.send('settings:test-status', section, status), transcribeInWorker, samples)
})

ipcMain.handle('overlay:get-state', () => overlayState)
ipcMain.on('overlay:stop', () => win.webContents.send('recording:toggle'))
ipcMain.on('overlay:toggle-mic', () => {
  if (overlayState.phase !== 'recording') return
  const micMuted = !overlayState.micMuted
  win.webContents.send('recording:mic-muted', micMuted)
  showOverlay({ ...overlayState, micMuted })
})
let overlayDrag = null

function stopOverlayDrag() {
  if (!overlayDrag) return { moved: false }
  clearInterval(overlayDrag.timer)
  const { moved } = overlayDrag
  overlayDrag = null
  return { moved }
}

ipcMain.on('overlay:drag-start', () => {
  stopOverlayDrag()
  const cursor = screen.getCursorScreenPoint()
  const [x, y] = overlay.getPosition()
  overlayDrag = { cursor, x, y, moved: false }
  overlayDrag.timer = setInterval(() => {
    const now = screen.getCursorScreenPoint()
    const dx = now.x - overlayDrag.cursor.x
    const dy = now.y - overlayDrag.cursor.y
    if (!overlayDrag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
    overlayDrag.moved = true
    const { workArea } = screen.getDisplayNearestPoint(now)
    const { width, height } = overlayCollapsed ? COLLAPSED_OVERLAY_SIZE : OVERLAY_SIZE
    // Windows display scaling gives fractional cursor points, and setBounds throws on anything but integers.
    const clamp = (value, min, max) => Math.round(Math.min(Math.max(value, min), max))
    const x = clamp(overlayDrag.x + dx, workArea.x, workArea.x + workArea.width - width)
    const y = clamp(overlayDrag.y + dy, workArea.y, workArea.y + workArea.height - height)
    if (x === overlayDrag.lastX && y === overlayDrag.lastY) return
    overlayDrag.lastX = x
    overlayDrag.lastY = y
    // With display scaling, Windows grows the window a pixel on every setPosition, which slid the ball away from a still
    // cursor. setBounds with the fixed size, only when the cursor moved, keeps it in place.
    overlay.setBounds({ x, y, width, height })
  }, DRAG_POLL_MS)
})
ipcMain.handle('overlay:drag-end', stopOverlayDrag)
ipcMain.on('overlay:collapse', (_event, collapsed) => {
  if (overlayState.phase !== 'recording' || typeof collapsed !== 'boolean') return
  overlayCollapsed = collapsed
  resizeOverlay(collapsed)
  showOverlay({ ...overlayState, collapsed })
})
ipcMain.on('overlay:open-settings', () => focusMainWindow('settings:show'))

// Updates come from this repo's GitHub Releases (latest.yml). A downloaded update installs when the app quits,
// so it never cuts a recording short; the sidebar also offers to restart right away.
// Downloads wait for the user: on a metered connection they may not want the installer's megabytes right now.
// Squirrel.Mac installs an update only when it is signed with the same Apple Developer ID as the running app, and this
// app is signed ad hoc. So on macOS the app checks the releases itself and sends the user to download the new .dmg.
const installsUpdatesItself = process.platform !== 'darwin'
const LATEST_RELEASE_PAGE = 'https://github.com/lucasdu4rte/free-ai-note-taker/releases/latest'
const LATEST_RELEASE_API = 'https://api.github.com/repos/lucasdu4rte/free-ai-note-taker/releases/latest'

let updateDownload = null
const updateSummary = (info) => ({ version: info.version, bytes: info.files?.[0]?.size ?? 0 })
const logUpdate = (level) => (message) => fs.appendFileSync(updateLogFile(), `${new Date().toISOString()} ${level} ${message}\n`)

async function checkReleasePage() {
  const response = await fetch(LATEST_RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`${LATEST_RELEASE_API} answered HTTP ${response.status}`)
  return releaseUpdate(await response.json(), app.getVersion(), process.arch)
}

async function checkWithUpdater() {
  const result = await electronUpdater.autoUpdater.checkForUpdates()
  const latest = result?.updateInfo.version ?? app.getVersion()
  return { latest, available: latest !== app.getVersion(), bytes: result ? updateSummary(result.updateInfo).bytes : 0, manual: false }
}

function watchReleasePage() {
  checkReleasePage()
    .then(({ latest, available, bytes, manual }) => available && win.webContents.send('update:available', { version: latest, bytes, manual }))
    .catch((error) => logUpdate('error')(error.stack ?? error.message))
}

function watchUpdates() {
  if (!installsUpdatesItself) return watchReleasePage()
  const { autoUpdater } = electronUpdater
  autoUpdater.logger = { info: logUpdate('info'), warn: logUpdate('warn'), error: logUpdate('error'), debug: () => {} }
  autoUpdater.autoDownload = false
  autoUpdater.on('update-available', (info) => win.webContents.send('update:available', updateSummary(info)))
  autoUpdater.on('download-progress', ({ transferred, total, bytesPerSecond }) => win.webContents.send('update:progress', { transferred, total, bytesPerSecond }))
  autoUpdater.on('update-downloaded', ({ version }) => win.webContents.send('update:ready', version))
  autoUpdater.on('error', (error) => console.error('Update failed:', error.message))
  autoUpdater.checkForUpdates().catch(() => {})
}

ipcMain.handle('update:check', async () => {
  if (!app.isPackaged) throw new Error(t('error.updateOnlyInstalled'))
  try {
    return await (installsUpdatesItself ? checkWithUpdater() : checkReleasePage())
  } catch (error) {
    // electron-updater's message carries the request URL, every response header and a stack trace.
    logUpdate('error')(error.stack ?? error.message)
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
    logUpdate('error')(error.stack ?? error.message)
    throw new Error(t('update.downloadError'))
  } finally {
    updateDownload = null
  }
})

ipcMain.on('update:cancel', () => updateDownload?.cancel())
// macOS hands an app that never asked for the mic silence instead of an error, so it is asked for before each capture
// (no dialog once it is granted).
ipcMain.handle('app:microphone-access', () => process.platform !== 'darwin' || systemPreferences.askForMediaAccess('microphone'))
ipcMain.on('app:open-microphone-settings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'))
ipcMain.on('app:open-sound-settings', () => shell.openExternal(SYSTEM_AUDIO_SETTINGS[process.platform]))

ipcMain.on('update:install', () => {
  if (recording) return
  // A silent install left the window on screen, looking frozen, until the installer killed it.
  // Hiding it right away and showing the installer's progress bar makes the restart visible.
  win.hide()
  overlay.hide()
  electronUpdater.autoUpdater.quitAndInstall(false, true)
})

// A second copy would fight the first over the global shortcut and the meeting being recorded.
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => win && showMainWindow())
// Clicking the Dock icon brings back a window that was closed to the tray.
app.on('activate', () => win && showMainWindow())

app.whenReady().then(() => {
  nativeTheme.themeSource = readIfExists(themeFile())?.trim() || 'system'
  applyUiLanguage(savedUiLanguage())
  // Teams/Meet/Zoom audio comes out of the speakers: Windows records it as a WASAPI loopback and macOS 14.2+ through a
  // CoreAudio tap, no driver needed. The video is thrown away, so on macOS it is the app's own window: any screen
  // would need the Screen Recording permission on top of System Audio Recording.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (process.platform === 'darwin') return callback({ video: request.frame, audio: 'loopback' })
    // A zero thumbnail skips grabbing a full-screen image, which stalled the app on Windows when Gravar was clicked.
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    callback({ video: source, audio: 'loopback' })
  })

  win = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 860,
    minHeight: 560,
    title: 'Free AI Note Taker',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141518' : '#FFFFFF',
    webPreferences: { preload },
  })
  win.removeMenu()
  win.loadFile(path.join(import.meta.dirname, 'index.html'))
  // The window records the audio, so it is hidden instead of closed: a recording keeps going and the shortcut still works.
  win.on('close', (event) => {
    if (quitting || !keepsRunningOnClose()) return
    event.preventDefault()
    win.hide()
  })
  // The overlay is a window too, so closing the main window has to end the app explicitly.
  win.on('closed', () => app.quit())

  overlay = createOverlay()
  applyKeepRunning(keepsRunningOnClose())

  if (app.isPackaged) watchUpdates()

  registerShortcut(readIfExists(shortcutFile())?.trim() || DEFAULT_SHORTCUT)
  mcpStarting = applyMcpConfig(loadMcpConfig())
  backup = startBackupService()
})

let shortcut = null

function registerShortcut(accelerator) {
  if (!globalShortcut.register(accelerator, () => win.webContents.send('recording:toggle'))) return false
  shortcut = accelerator
  return true
}

const currentShortcut = () => (shortcut ? shortcutLabel(shortcut, process.platform) : null)

ipcMain.handle('app:shortcut', currentShortcut)
// Paused while the user presses a new combination, so pressing the current one does not start a recording.
ipcMain.handle('app:shortcut-pause', () => globalShortcut.unregisterAll())
ipcMain.handle('app:shortcut-set', (_event, accelerator) => {
  const previous = shortcut
  if (accelerator && registerShortcut(accelerator)) {
    fs.writeFileSync(shortcutFile(), accelerator)
    return { label: currentShortcut() }
  }
  if (previous) registerShortcut(previous)
  return { label: currentShortcut(), taken: Boolean(accelerator) }
})

const savedUiLanguage = () => readIfExists(uiLanguageFile())?.trim() || 'system'
const applyUiLanguage = (preference) => setLocale(resolveUiLocale(preference, app.getPreferredSystemLanguages()))

ipcMain.handle('app:language', () => ({ preference: savedUiLanguage(), locale: getLocale() }))
ipcMain.handle('app:language-set', (_event, preference) => {
  if (!UI_LANGUAGE_PREFERENCES.includes(preference)) throw new Error(t('error.invalidLanguage', { language: preference }))
  fs.writeFileSync(uiLanguageFile(), preference)
  applyUiLanguage(preference)
  overlay.webContents.send('app:language-changed', getLocale())
  refreshTrayMenu()
  return getLocale()
})

ipcMain.handle('app:keep-running', keepsRunningOnClose)
ipcMain.handle('app:keep-running-set', (_event, enabled) => {
  if (typeof enabled !== 'boolean') throw new Error(t('error.invalidKeepRunning'))
  fs.writeFileSync(keepRunningFile(), String(enabled))
  applyKeepRunning(enabled)
})

ipcMain.handle('app:theme', () => nativeTheme.themeSource)
ipcMain.handle('overlay:opacity', () => Number(readIfExists(overlayOpacityFile())) || OVERLAY_OPACITY.default)
ipcMain.handle('overlay:opacity-set', (_event, percent) => {
  if (!Number.isInteger(percent) || percent < OVERLAY_OPACITY.min || percent > OVERLAY_OPACITY.max) throw new Error(t('error.invalidOpacity', { value: percent }))
  fs.writeFileSync(overlayOpacityFile(), String(percent))
  overlay.webContents.send('overlay:opacity', percent)
})
ipcMain.handle('app:theme-set', (_event, theme) => {
  if (!THEMES.includes(theme)) throw new Error(t('error.invalidTheme', { theme }))
  nativeTheme.themeSource = theme
  fs.writeFileSync(themeFile(), theme)
})

const mcpMeetings = {
  list: listMeetings,
  read: (id) => {
    if (id === recording?.id || !fs.existsSync(meetingDir(id))) throw new Error(`Reunião não encontrada: ${id}`)
    return readMeetingText(id)
  },
}
let mcpServer = null
let mcpError = null
let mcpStarting = Promise.resolve()

function loadMcpConfig() {
  const saved = JSON.parse(readIfExists(mcpFile()) ?? '{}')
  return { enabled: saved.enabled === true, port: isValidPort(saved.port) ? saved.port : DEFAULT_MCP_PORT }
}

async function applyMcpConfig({ enabled, port }) {
  await new Promise((resolve) => (mcpServer ? mcpServer.close(resolve) : resolve()))
  mcpServer = null
  mcpError = null
  if (!enabled) return
  try {
    mcpServer = await startMcpServer(port, mcpMeetings, app.getVersion())
  } catch (error) {
    mcpError = error.code === 'EADDRINUSE' ? 'port-taken' : error.message
  }
}

// The portable .exe unpacks itself to a new temp folder on each run, so a path saved in Claude Code would break.
const canBridgeFromWsl = () => process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_FILE

function mcpStatus() {
  const { enabled, port } = loadMcpConfig()
  return {
    enabled,
    port,
    running: Boolean(mcpServer),
    error: mcpError,
    url: mcpUrl(port),
    httpCommand: httpCommand(port),
    wslCommand: canBridgeFromWsl() ? wslCommand(port, process.execPath, path.join(import.meta.dirname, 'mcp-bridge.cjs')) : null,
  }
}

ipcMain.handle('mcp:status', async () => {
  await mcpStarting
  return mcpStatus()
})
ipcMain.handle('mcp:set', async (_event, enabled, port) => {
  if (typeof enabled !== 'boolean' || !isValidPort(port)) throw new Error(t('error.invalidPort'))
  fs.writeFileSync(mcpFile(), JSON.stringify({ enabled, port }))
  await applyMcpConfig({ enabled, port })
  return mcpStatus()
})

app.on('before-quit', () => {
  quitting = true
  tellBackup((service) => service.saveManifest())
})

// A second copy quits before it is ready, and globalShortcut throws if touched then.
app.on('will-quit', () => app.isReady() && globalShortcut.unregisterAll())

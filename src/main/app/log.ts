import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import os from 'node:os'
import { getLocale, t } from '../../shared/i18n.ts'
import { createLogger, diskLogFiles } from '../diagnostics/logger.ts'
import { createProcessingLog } from '../diagnostics/processing-log.ts'
import { appStartLine } from '../diagnostics/report.ts'
import { errorWithStack } from '../diagnostics/sanitize.ts'
import { createErrorBudget, windowErrorLine } from '../diagnostics/window-errors.ts'
import { MEETING_ID } from '../meetings/meeting-files.ts'
import { logFile } from './paths.ts'
import type { WebContents } from 'electron'
import type { Step } from '../../shared/types.ts'
import type { LogLevel } from '../diagnostics/logger.ts'
import type { AppEnvironment } from '../diagnostics/report.ts'

const OS_NAMES: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }
const MAX_WINDOW_ERRORS_PER_SESSION = 50

// Developers running `npm start` still read failures in the terminal, with the stack the log file leaves out.
function showInTerminal(level: LogLevel, message: string, error?: unknown) {
  if (level === 'info') return
  const print = level === 'error' ? console.error : console.warn
  if (error === undefined) print(message)
  else print(`${message}:`, error)
}

export const homeDir = os.homedir()

export const log = createLogger({ file: logFile, now: () => new Date(), files: diskLogFiles, homeDir, mirror: showInTerminal })

export const appEnvironment = (): AppEnvironment => ({
  version: app.getVersion(),
  packaged: app.isPackaged,
  os: `${OS_NAMES[process.platform] ?? process.platform} ${process.getSystemVersion()}`,
  arch: process.arch,
  electron: process.versions.electron,
  chromium: process.versions.chrome,
  uiLanguage: getLocale(),
  systemLanguage: app.getLocale(),
})

export const logAppStart = () => log.info(appStartLine(appEnvironment()))

export async function logFailure<Result>(what: string, work: Promise<Result>) {
  try {
    return await work
  } catch (error) {
    log.error(`${what} failed`, error)
    throw error
  }
}

// An id that is not a meeting's is whatever the window sent, so it stays out of the log.
export const logProcessing = (id: string, from: Step) => createProcessingLog({ log, now: Date.now, id: MEETING_ID.test(id) ? id : '(invalid id)', from })

const windowName = (contents: WebContents) => (contents.getURL().includes('overlay.html') ? 'overlay' : 'main window')
const openMainWindow = () => BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && windowName(window.webContents) === 'main window')

let crashNoticeOpen = false

// Electron's own dialog, a stack trace in English that freezes the app until it is closed, stops showing once the app
// listens for uncaught exceptions. The stack goes to the log and the user is told in plain words. The notice hangs on
// the main window because that is the only kind that does not freeze the main process, which may be writing a
// recording: on macOS a message box without a window stops every answer to the windows while it is open.
function tellUserSomethingBroke() {
  if (crashNoticeOpen) return
  const window = openMainWindow()
  if (!window) return dialog.showErrorBox(t('crash.title'), t('crash.detail'))
  crashNoticeOpen = true
  dialog
    .showMessageBox(window, { type: 'error', message: t('crash.title'), detail: t('crash.detail') })
    .catch(() => {})
    .finally(() => (crashNoticeOpen = false))
}

function logWindowErrors() {
  const budget = createErrorBudget(MAX_WINDOW_ERRORS_PER_SESSION)
  ipcMain.on('log:window-error', (event, report: unknown) => {
    const window = windowName(event.sender)
    const line = windowErrorLine(window, report)
    if (!line) return
    const allowance = budget(window)
    if (allowance === 'silent') return
    log.error(line)
    if (allowance === 'last') log.warn(`${window}: too many errors, the next ones are not logged until the app restarts`)
  })
}

function logGoneProcesses() {
  app.on('render-process-gone', (_event, contents, { reason, exitCode }) => log.error(`${windowName(contents)} process gone: reason=${reason} exit-code=${exitCode}`))
  app.on('child-process-gone', (_event, { type, reason, exitCode, name, serviceName }) => {
    // The transcription runs in a utility process that the app kills when it is done; when that process dies by
    // itself, the failed step says so in the log.
    const expected = reason === 'clean-exit' || type === 'Utility'
    const line = `child process gone: type=${type} name=${name ?? serviceName ?? ''} reason=${reason} exit-code=${exitCode}`
    if (expected) log.info(line)
    else log.error(line)
  })
}

export function startLogging() {
  process.on('uncaughtException', (error) => {
    log.error(`uncaught exception: ${errorWithStack(error)}`)
    // Throwing from this listener would end the app.
    try {
      tellUserSomethingBroke()
    } catch (dialogError) {
      log.error('could not tell the user about the uncaught exception', dialogError)
    }
  })
  process.on('unhandledRejection', (reason) => log.error(`unhandled rejection: ${errorWithStack(reason)}`))
  logWindowErrors()
  logGoneProcesses()
  // A start that does not come after a quit means the app was killed or crashed.
  app.on('quit', (_event, exitCode) => log.info(`app quit exit-code=${exitCode}`))
}

import { clipboard, ipcMain, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { previousLogFile, tailLines } from '../diagnostics/logger.ts'
import { diagnosticsReport } from '../diagnostics/report.ts'
import { MEETING_ID, readIfExists } from '../meetings/meeting-files.ts'
import { localModelStatus } from '../processing/models.ts'
import { backupConnected } from './backup-ipc.ts'
import { appEnvironment, homeDir, log } from './log.ts'
import { logFile, logsDir, modelsDir, notesDir } from './paths.ts'
import type { Settings } from '../../shared/types.ts'

const LOG_TAIL_LINES = 200

interface DiagnosticsDependencies {
  loadSettings: () => Promise<Settings>
}

// Each part of the report is found out by itself: a settings file that cannot be read is exactly when the rest is needed.
async function orNull<Value>(what: string, find: () => Value | Promise<Value>) {
  try {
    return await find()
  } catch (error) {
    log.error(`diagnostics: could not read ${what}`, error)
    return null
  }
}

// Before the first recording the meetings folder may not exist yet; the folder it will be created in is on the same disk.
function nearestExistingFolder(folder: string): string {
  const parent = path.dirname(folder)
  if (fs.existsSync(folder) || parent === folder) return folder
  return nearestExistingFolder(parent)
}

async function freeDiskBytes() {
  const { bavail, bsize } = await fs.promises.statfs(nearestExistingFolder(notesDir()))
  return bavail * bsize
}

const countMeetings = () => (fs.existsSync(notesDir()) ? fs.readdirSync(notesDir()).filter((name) => MEETING_ID.test(name)).length : 0)

const logTail = () => tailLines([readIfExists(previousLogFile(logFile())), readIfExists(logFile())], LOG_TAIL_LINES)

export function registerDiagnosticsIpc({ loadSettings }: DiagnosticsDependencies) {
  async function report() {
    const settings = await orNull('the settings', loadSettings)
    const localModels = await orNull('the local models', () => localModelStatus(modelsDir()))
    const meetingCount = await orNull('the meetings folder', countMeetings)
    const freeBytes = await orNull('the free disk space', freeDiskBytes)
    const connected = await orNull('the backup status', backupConnected)
    return diagnosticsReport({
      generatedAt: new Date(),
      environment: appEnvironment(),
      settings,
      localModels,
      meetingCount,
      freeDiskBytes: freeBytes,
      backupConnected: connected,
      logTail: logTail(),
      homeDir,
    })
  }

  ipcMain.handle('diagnostics:copy', async () => clipboard.writeText(await report()))

  ipcMain.handle('diagnostics:open-logs', async () => {
    fs.mkdirSync(logsDir(), { recursive: true })
    const failure = await shell.openPath(logsDir())
    if (failure) throw new Error(failure)
  })
}

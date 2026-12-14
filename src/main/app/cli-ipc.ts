import { app, ipcMain } from 'electron'
import fs from 'node:fs'
import { t } from '../../shared/i18n.ts'
import { CLI_PARTS, cliTargets, installCommand, installSkill, mcpConfig, removeCommand, removeSkill, wslSetupCommand } from '../cli/cli-install.ts'
import { cliHost, cliScript, notesDir } from './paths.ts'
import type { CliPart } from '../../shared/types.ts'
import type { CliFiles } from '../cli/cli-install.ts'

const cliLaunch = () => ({ exePath: process.execPath, cliPath: cliScript, notesDir: notesDir() })
const cliFiles = () => cliTargets({ platform: process.platform, ...cliHost() })
// The portable .exe unpacks itself to a new temp folder on each run, so a launcher pointing at it would break.
const cliSupported = () => !process.env.PORTABLE_EXECUTABLE_FILE
const canSetUpWsl = () => process.platform === 'win32' && cliSupported()

const CLI_INSTALLERS: Record<CliPart, (files: CliFiles) => void> = {
  command: (files) => installCommand(files.command, process.platform, cliLaunch()),
  skill: (files) => installSkill(files.skill, files.command),
}

// The launcher holds the app's path, which an update or a move can change, so the installed app rewrites it on every start.
export function refreshCliFiles() {
  if (!app.isPackaged || !cliSupported()) return
  const files = cliFiles()
  for (const part of CLI_PARTS.filter((name) => fs.existsSync(files[name]))) CLI_INSTALLERS[part](files)
}

function cliStatus() {
  const files = cliFiles()
  return {
    supported: cliSupported(),
    command: { installed: fs.existsSync(files.command), path: files.command },
    skill: { installed: fs.existsSync(files.skill), path: files.skill },
    wslCommand: canSetUpWsl() ? wslSetupCommand(cliLaunch()) : null,
    mcpConfig: cliSupported() ? mcpConfig(cliLaunch()) : null,
  }
}

function setCliPart(part: CliPart, installed: boolean) {
  const files = cliFiles()
  if (installed) return CLI_INSTALLERS[part](files)
  if (part === 'skill') return removeSkill(files.skill)
  // The skill only tells agents how to call the command, so it goes away with it.
  removeSkill(files.skill)
  removeCommand(files.command)
}

export function registerCliIpc() {
  ipcMain.handle('cli:status', cliStatus)
  ipcMain.handle('cli:set', (_event, part: CliPart, installed: boolean) => {
    if (!CLI_PARTS.includes(part) || typeof installed !== 'boolean') throw new Error(t('error.invalidCliPart', { part }))
    if (!cliSupported()) throw new Error(t('cli.unsupported'))
    setCliPart(part, installed)
    return cliStatus()
  })
}

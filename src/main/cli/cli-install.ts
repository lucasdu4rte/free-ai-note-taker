import fs from 'node:fs'
import path from 'node:path'
import type { CliPart } from '../../shared/types.ts'

/** What a launcher needs to run the CLI: the app's executable, the CLI script and the meetings folder. */
export interface CliLaunch {
  exePath: string
  cliPath: string
  notesDir: string
}

export interface CliHost {
  platform: string
  homeDir: string
  localAppData?: string
  claudeConfigDir?: string
}

/** Where each part of the CLI is installed. */
export type CliFiles = Record<CliPart, string>

export const COMMAND_NAME = 'free-ai-notes'
export const CLI_PARTS: CliPart[] = ['command', 'skill']
const CREATED_BY = 'Created by Free AI Note Taker'
const REWRITTEN_NOTE = `${CREATED_BY}, which rewrites it each time the app opens.`
const HEREDOC_END = 'FREE_AI_NOTES_EOF'

export const shellQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`
const cmdEscape = (text: string) => text.replaceAll('%', '%%')

export const wslPath = (windowsPath: string) => windowsPath.replace(/^([A-Za-z]):/, (_match, drive: string) => `/mnt/${drive.toLowerCase()}`).replaceAll('\\', '/')

// The app's own executable runs cli.js as plain Node, so the CLI needs no separate install and works with the app closed.
export function posixLauncher({ exePath, cliPath, notesDir }: CliLaunch) {
  return `#!/bin/sh
# ${REWRITTEN_NOTE}
export ELECTRON_RUN_AS_NODE=1 FREE_AI_NOTES_DIR=${shellQuote(notesDir)}
exec ${shellQuote(exePath)} ${shellQuote(cliPath)} "$@"
`
}

export function windowsLauncher({ exePath, cliPath, notesDir }: CliLaunch) {
  return [
    '@echo off',
    `rem ${REWRITTEN_NOTE}`,
    'setlocal',
    'set "ELECTRON_RUN_AS_NODE=1"',
    `set "FREE_AI_NOTES_DIR=${cmdEscape(notesDir)}"`,
    `"${cmdEscape(exePath)}" "${cmdEscape(cliPath)}" %*`,
    '',
  ].join('\r\n')
}

// WSL runs the Windows .exe through interop; WSLENV is what carries the variables over to it.
export function wslLauncher({ exePath, cliPath, notesDir }: CliLaunch) {
  return `#!/bin/sh
# ${CREATED_BY}.
export ELECTRON_RUN_AS_NODE=1 FREE_AI_NOTES_DIR=${shellQuote(notesDir)}
export WSLENV="ELECTRON_RUN_AS_NODE:FREE_AI_NOTES_DIR\${WSLENV:+:$WSLENV}"
exec ${shellQuote(wslPath(exePath))} ${shellQuote(cliPath)} "$@"
`
}

export function skillMarkdown(command: string) {
  return `---
name: ${COMMAND_NAME}
description: Read the meetings recorded by Free AI Note Taker (summaries with action items, and timestamped transcripts). Use when the user asks about a meeting or call, what was decided or said, who owns a task, or wants to search past meetings.
---

# Free AI Note Taker meetings

The \`${COMMAND_NAME}\` command reads the meetings saved on this computer. It only reads, and the app does not need to be open.

- \`${command} list --json\`: meetings from newest to oldest, with id, title, length in minutes and the first line of the summary.
- \`${command} search "<text>" --json\`: case-insensitive search in titles, summaries and transcripts, with up to 5 matching lines per meeting.
- \`${command} read "<id>"\`: the summary in Markdown (tasks as \`- [ ]\` or \`- [x]\`) and the transcript with \`[mm:ss]\` times. A line that starts with a name after its time, as in \`[00:12] Me: …\`, says who spoke: the person who recorded the meeting, one of the other participants (by name, or numbered as in \`Speaker 2\` until someone names them), or the others as a group.
- \`${command} tasks --json\`: the tasks still open in every meeting, grouped by meeting from newest to oldest. A task's text may start with its owner (\`Ana: ...\`).

Ids look like \`2026-11-10 14-30-00\` and contain a space, so always quote them. Start with \`search\` when the user names a topic or a person, with \`list\` for "the last meeting", and with \`tasks\` for what is pending or what someone owes.
`
}

// Printed by `free-ai-notes wsl-setup` and piped to sh inside WSL, which the Windows app cannot write into.
export function wslSetupScript(launch: CliLaunch) {
  const commandFile = `$HOME/.local/bin/${COMMAND_NAME}`
  const skillDir = `\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/${COMMAND_NAME}`
  return `set -e
mkdir -p "$HOME/.local/bin" "${skillDir}"
cat > "${commandFile}" <<'${HEREDOC_END}'
${wslLauncher(launch)}${HEREDOC_END}
chmod +x "${commandFile}"
cat > "${skillDir}/SKILL.md" <<'${HEREDOC_END}'
${skillMarkdown(`~/.local/bin/${COMMAND_NAME}`)}${HEREDOC_END}
echo "${COMMAND_NAME}: ${commandFile}"
`
}

export function wslSetupCommand({ exePath, cliPath, notesDir }: CliLaunch) {
  const env = `ELECTRON_RUN_AS_NODE=1 WSLENV=ELECTRON_RUN_AS_NODE:FREE_AI_NOTES_DIR FREE_AI_NOTES_DIR=${shellQuote(notesDir)}`
  return `${env} ${shellQuote(wslPath(exePath))} ${shellQuote(cliPath)} wsl-setup | sh`
}

/**
 * What an AI app that speaks the Model Context Protocol needs in its settings to read the meetings. It runs the app's
 * executable directly, not the launcher: a client cannot start a Windows .cmd without a shell.
 */
export function mcpConfig({ exePath, cliPath, notesDir }: CliLaunch) {
  const server = { command: exePath, args: [cliPath, 'mcp'], env: { ELECTRON_RUN_AS_NODE: '1', FREE_AI_NOTES_DIR: notesDir } }
  return JSON.stringify({ mcpServers: { [COMMAND_NAME]: server } }, null, 2)
}

export function cliTargets({ platform, homeDir, localAppData, claudeConfigDir }: CliHost): CliFiles {
  const paths = platform === 'win32' ? path.win32 : path.posix
  // WindowsApps is on every user's PATH by default, so the command works in any new terminal.
  const command = platform === 'win32' ? paths.join(localAppData!, 'Microsoft', 'WindowsApps', `${COMMAND_NAME}.cmd`) : paths.join(homeDir, '.local', 'bin', COMMAND_NAME)
  const configDir = claudeConfigDir || paths.join(homeDir, '.claude')
  return { command, skill: paths.join(configDir, 'skills', COMMAND_NAME, 'SKILL.md') }
}

export function installCommand(file: string, platform: string, launch: CliLaunch) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, platform === 'win32' ? windowsLauncher(launch) : posixLauncher(launch), { mode: 0o755 })
  fs.chmodSync(file, 0o755)
}

export function installSkill(file: string, commandFile: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, skillMarkdown(shellQuote(commandFile)))
}

export const removeCommand = (file: string) => fs.rmSync(file, { force: true })
export const removeSkill = (file: string) => fs.rmSync(path.dirname(file), { recursive: true, force: true })

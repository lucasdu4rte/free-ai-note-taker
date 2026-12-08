import fs from 'node:fs'
import path from 'node:path'

export const COMMAND_NAME = 'free-ai-notes'
export const CLI_PARTS = ['command', 'skill']
const CREATED_BY = 'Created by Free AI Note Taker'
const REWRITTEN_NOTE = `${CREATED_BY}, which rewrites it each time the app opens.`
const HEREDOC_END = 'FREE_AI_NOTES_EOF'

export const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`
const cmdEscape = (text) => text.replaceAll('%', '%%')

export const wslPath = (windowsPath) => windowsPath.replace(/^([A-Za-z]):/, (_match, drive) => `/mnt/${drive.toLowerCase()}`).replaceAll('\\', '/')

// The app's own executable runs cli.js as plain Node, so the CLI needs no separate install and works with the app closed.
export function posixLauncher({ exePath, cliPath, notesDir }) {
  return `#!/bin/sh
# ${REWRITTEN_NOTE}
export ELECTRON_RUN_AS_NODE=1 FREE_AI_NOTES_DIR=${shellQuote(notesDir)}
exec ${shellQuote(exePath)} ${shellQuote(cliPath)} "$@"
`
}

export function windowsLauncher({ exePath, cliPath, notesDir }) {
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
export function wslLauncher({ exePath, cliPath, notesDir }) {
  return `#!/bin/sh
# ${CREATED_BY}.
export ELECTRON_RUN_AS_NODE=1 FREE_AI_NOTES_DIR=${shellQuote(notesDir)}
export WSLENV="ELECTRON_RUN_AS_NODE:FREE_AI_NOTES_DIR\${WSLENV:+:$WSLENV}"
exec ${shellQuote(wslPath(exePath))} ${shellQuote(cliPath)} "$@"
`
}

export function skillMarkdown(command) {
  return `---
name: ${COMMAND_NAME}
description: Read the meetings recorded by Free AI Note Taker (summaries with action items, and timestamped transcripts). Use when the user asks about a meeting or call, what was decided or said, who owns a task, or wants to search past meetings.
---

# Free AI Note Taker meetings

The \`${COMMAND_NAME}\` command reads the meetings saved on this computer. It only reads, and the app does not need to be open.

- \`${command} list --json\`: meetings from newest to oldest, with id, title, length in minutes and the first line of the summary.
- \`${command} search "<text>" --json\`: case-insensitive search in titles, summaries and transcripts, with up to 5 matching lines per meeting.
- \`${command} read "<id>"\`: the summary in Markdown (tasks as \`- [ ]\` or \`- [x]\`) and the transcript with \`[mm:ss]\` times.

Ids look like \`2026-11-10 14-30-00\` and contain a space, so always quote them. Start with \`search\` when the user names a topic or a person, and with \`list\` for "the last meeting".
`
}

// Printed by `free-ai-notes wsl-setup` and piped to sh inside WSL, which the Windows app cannot write into.
export function wslSetupScript(launch) {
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

export function wslSetupCommand({ exePath, cliPath, notesDir }) {
  const env = `ELECTRON_RUN_AS_NODE=1 WSLENV=ELECTRON_RUN_AS_NODE:FREE_AI_NOTES_DIR FREE_AI_NOTES_DIR=${shellQuote(notesDir)}`
  return `${env} ${shellQuote(wslPath(exePath))} ${shellQuote(cliPath)} wsl-setup | sh`
}

export function cliTargets({ platform, homeDir, localAppData, claudeConfigDir }) {
  const paths = platform === 'win32' ? path.win32 : path.posix
  // WindowsApps is on every user's PATH by default, so the command works in any new terminal.
  const command = platform === 'win32' ? paths.join(localAppData, 'Microsoft', 'WindowsApps', `${COMMAND_NAME}.cmd`) : paths.join(homeDir, '.local', 'bin', COMMAND_NAME)
  const configDir = claudeConfigDir || paths.join(homeDir, '.claude')
  return { command, skill: paths.join(configDir, 'skills', COMMAND_NAME, 'SKILL.md') }
}

export function installCommand(file, platform, launch) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, platform === 'win32' ? windowsLauncher(launch) : posixLauncher(launch), { mode: 0o755 })
  fs.chmodSync(file, 0o755)
}

export function installSkill(file, commandFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, skillMarkdown(shellQuote(commandFile)))
}

export const removeCommand = (file) => fs.rmSync(file, { force: true })
export const removeSkill = (file) => fs.rmSync(path.dirname(file), { recursive: true, force: true })

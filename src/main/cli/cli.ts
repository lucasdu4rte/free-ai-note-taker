// Run by the free-ai-notes launcher as `ELECTRON_RUN_AS_NODE=1 <app executable> cli.js <command>`, and by AI apps
// as `… cli.js mcp`, which serves the Model Context Protocol on the standard streams until they close.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveUiLocale, setLocale } from '../../shared/i18n.ts'
import { createMeetingLibrary } from '../meetings/meeting-library.ts'
import { runCli } from './cli-commands.ts'
import { createMcpServer, serveMcp } from './mcp-server.ts'
import { wslSetupScript } from './cli-install.ts'

setLocale(resolveUiLocale('system', [Intl.DateTimeFormat().resolvedOptions().locale]))

const notesDir = process.env.FREE_AI_NOTES_DIR || path.join(os.homedir(), 'Documents', 'Free AI Note Taker')

const library = createMeetingLibrary(() => notesDir)
const args = process.argv.slice(2)

// Three folders up, from src/main/cli as well as from the compiled out/main/cli.
function appVersion() {
  try {
    return (JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'package.json'), 'utf8')) as { version: string }).version
  } catch {
    return '0.0.0'
  }
}

if (args[0] === 'mcp') {
  await serveMcp(process.stdin, process.stdout, createMcpServer({ library, version: appVersion() }))
} else {
  process.exitCode = runCli(args, {
    library,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    wslSetup: () => wslSetupScript({ exePath: process.execPath, cliPath: fileURLToPath(import.meta.url), notesDir }),
  })
}

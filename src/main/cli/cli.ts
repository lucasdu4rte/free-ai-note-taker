// Run by the free-ai-notes launcher as `ELECTRON_RUN_AS_NODE=1 <app executable> cli.js <command>`.
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveUiLocale, setLocale } from '../../shared/i18n.ts'
import { createMeetingLibrary } from '../meetings/meeting-library.ts'
import { runCli } from './cli-commands.ts'
import { wslSetupScript } from './cli-install.ts'

setLocale(resolveUiLocale('system', [Intl.DateTimeFormat().resolvedOptions().locale]))

const notesDir = process.env.FREE_AI_NOTES_DIR || path.join(os.homedir(), 'Documents', 'Free AI Note Taker')

process.exitCode = runCli(process.argv.slice(2), {
  library: createMeetingLibrary(() => notesDir),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  wslSetup: () => wslSetupScript({ exePath: process.execPath, cliPath: fileURLToPath(import.meta.url), notesDir }),
})

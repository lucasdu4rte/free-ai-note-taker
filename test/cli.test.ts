import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { runCli } from '../src/main/cli/cli-commands.ts'
import { cliTargets, installCommand, installSkill, posixLauncher, removeCommand, removeSkill, windowsLauncher, wslLauncher, wslSetupCommand, wslSetupScript } from '../src/main/cli/cli-install.ts'
import { createMeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import type { MeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import { setLocale } from '../src/shared/i18n.ts'

setLocale('pt-BR')

const CLI_PATH = path.join(import.meta.dirname, '..', 'src', 'main', 'cli', 'cli.ts')
const PLANNING = '2026-11-10 14-30-00'
const RECORDING = '2026-11-11 09-00-00'

function notesFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-notes-'))
  fs.mkdirSync(path.join(dir, PLANNING))
  fs.writeFileSync(path.join(dir, PLANNING, 'resumo.md'), '# Planejamento\n\n## Decisões\n- Escopo fechado\n\n## Próximos passos\n- [ ] Revisar o Contrato — Maria')
  fs.writeFileSync(path.join(dir, PLANNING, 'transcricao.md'), '[00:01] Bom dia\n[00:05] Vamos falar do contrato')
  fs.mkdirSync(path.join(dir, RECORDING))
  fs.mkdirSync(path.join(dir, 'not a meeting'))
  return dir
}

function run(args: string[], library: MeetingLibrary) {
  const output = { out: '', err: '' }
  const code = runCli(args, { library, out: (text) => (output.out += text), err: (text) => (output.err += text), wslSetup: () => 'script\n' })
  return { code, ...output }
}

test('the library lists, reads and searches meetings, skipping hidden ones', () => {
  const dir = notesFixture()
  const library = createMeetingLibrary(() => dir, { hiddenIds: () => [RECORDING] })
  assert.deepEqual(library.list(), [{ id: PLANNING, title: 'Planejamento', preview: 'Escopo fechado', minutes: 1, hasSummary: true, locked: false }])
  assert.match(library.read(PLANNING).transcript ?? '', /Bom dia/)
  assert.throws(() => library.read(RECORDING), /Reunião não encontrada/)
  assert.throws(() => library.read('../etc'), /Reunião inválida/)
  assert.deepEqual(library.search('CONTRATO'), [{ id: PLANNING, title: 'Planejamento', matches: ['- [ ] Revisar o Contrato — Maria', '[00:05] Vamos falar do contrato'] }])
  assert.throws(() => library.search('  '), /Informe o que buscar/)
  assert.deepEqual(createMeetingLibrary(() => path.join(dir, 'missing')).list(), [])
})

test('the CLI prints meetings as text or JSON', () => {
  const library = createMeetingLibrary(notesFixture)
  assert.match(run(['list'], library).out, /^2026-11-11 09-00-00 · 1 min · \(sem título\)\n2026-11-10 14-30-00 · 1 min · Planejamento\n {2}Escopo fechado\n$/)
  assert.equal(JSON.parse(run(['list', '--json'], library).out)[1].title, 'Planejamento')
  assert.match(run(['search', 'contrato'], library).out, /^2026-11-10 14-30-00 · Planejamento\n {2}- \[ \] Revisar o Contrato — Maria\n/)
  assert.equal(run(['search', 'nada', 'disso'], library).out, 'Nada encontrado.\n')
})

test('read takes the id quoted or split by the shell and shows summary and transcript', () => {
  const library = createMeetingLibrary(notesFixture)
  const quoted = run(['read', PLANNING], library)
  assert.equal(quoted.code, 0)
  assert.match(quoted.out, /^# Resumo\n\n# Planejamento[\s\S]*# Transcrição\n\n\[00:01\] Bom dia/)
  assert.equal(run(['read', ...PLANNING.split(' ')], library).out, quoted.out)
  assert.deepEqual(Object.keys(JSON.parse(run(['read', PLANNING, '--json'], library).out)), ['id', 'summary', 'transcript'])
  assert.match(run(['read', RECORDING], library).out, /\(ainda sem resumo\)[\s\S]*\(ainda sem transcrição\)/)
})

test('read shows who said each line, and tells the names apart in JSON', () => {
  const dir = notesFixture()
  fs.writeFileSync(path.join(dir, PLANNING, 'transcricao.md'), '[00:01] Lucas: Bom dia\n[00:05] Participantes: Vamos falar do contrato')
  fs.writeFileSync(path.join(dir, PLANNING, 'falantes.json'), '{"me":"Lucas","others":"Participantes"}')
  const library = createMeetingLibrary(() => dir)

  assert.match(run(['read', PLANNING], library).out, /# Transcrição\n\n\[00:01\] Lucas: Bom dia\n\[00:05\] Participantes: Vamos falar do contrato\n$/)
  assert.deepEqual(JSON.parse(run(['read', PLANNING, '--json'], library).out).speakers, { me: 'Lucas', others: 'Participantes' })
  assert.match(run(['search', 'contrato'], library).out, /\[00:05\] Participantes: Vamos falar do contrato/)
  assert.equal(run(['search', 'lucas'], library).out, 'Nada encontrado.\n')
})

test('the CLI explains its usage and exits with an error code on bad input', () => {
  const library = createMeetingLibrary(notesFixture)
  assert.match(run([], library).out, /Comandos:/)
  assert.equal(run(['--help'], library).code, 0)
  assert.deepEqual([run(['read'], library).code, run(['read'], library).err], [2, 'Informe o id da reunião, como "2026-11-10 14-30-00".\n'])
  assert.equal(run(['delete', PLANNING], library).code, 2)
  assert.equal(run(['read', '2026-01-01 00-00-00'], library).code, 1)
  assert.equal(run(['wsl-setup'], library).out, 'script\n')
})

test('launchers run the app executable as Node with the notes folder', () => {
  const launch = { exePath: '/Applications/Free AI Note Taker.app/Contents/MacOS/Free AI Note Taker', cliPath: '/app.asar/src/cli.js', notesDir: "/Users/ana/Documents/Ana's notes" }
  assert.match(
    posixLauncher(launch),
    /export ELECTRON_RUN_AS_NODE=1 FREE_AI_NOTES_DIR='\/Users\/ana\/Documents\/Ana'\\''s notes'\nexec '\/Applications\/Free AI Note Taker.app\/Contents\/MacOS\/Free AI Note Taker' '\/app.asar\/src\/cli.js' "\$@"\n$/,
  )
  const windows = {
    exePath: 'C:\\Users\\Ana\\AppData\\Local\\Programs\\free-ai-note-taker\\Free AI Note Taker.exe',
    cliPath: 'C:\\app.asar\\src\\cli.js',
    notesDir: 'C:\\Users\\Ana\\Documents\\100% notas',
  }
  assert.match(
    windowsLauncher(windows),
    /set "FREE_AI_NOTES_DIR=C:\\Users\\Ana\\Documents\\100%% notas"\r\n"C:\\Users\\Ana\\AppData\\Local\\Programs\\free-ai-note-taker\\Free AI Note Taker.exe" "C:\\app.asar\\src\\cli.js" %\*\r\n$/,
  )
  assert.match(
    wslLauncher(windows),
    /WSLENV="ELECTRON_RUN_AS_NODE:FREE_AI_NOTES_DIR\$\{WSLENV:\+:\$WSLENV\}"\nexec '\/mnt\/c\/Users\/Ana\/AppData\/Local\/Programs\/free-ai-note-taker\/Free AI Note Taker.exe' 'C:\\app.asar\\src\\cli.js' "\$@"/,
  )
  assert.equal(
    wslSetupCommand(windows),
    "ELECTRON_RUN_AS_NODE=1 WSLENV=ELECTRON_RUN_AS_NODE:FREE_AI_NOTES_DIR FREE_AI_NOTES_DIR='C:\\Users\\Ana\\Documents\\100% notas' '/mnt/c/Users/Ana/AppData/Local/Programs/free-ai-note-taker/Free AI Note Taker.exe' 'C:\\app.asar\\src\\cli.js' wsl-setup | sh",
  )
  assert.match(
    wslSetupScript(windows),
    /cat > "\$\{CLAUDE_CONFIG_DIR:-\$HOME\/.claude\}\/skills\/free-ai-notes\/SKILL.md" <<'FREE_AI_NOTES_EOF'\n---\nname: free-ai-notes\n[\s\S]*~\/.local\/bin\/free-ai-notes list --json/,
  )
})

test('the command goes on the PATH and the skill in the Claude config folder', () => {
  assert.deepEqual(cliTargets({ platform: 'darwin', homeDir: '/Users/ana' }), {
    command: '/Users/ana/.local/bin/free-ai-notes',
    skill: '/Users/ana/.claude/skills/free-ai-notes/SKILL.md',
  })
  assert.equal(cliTargets({ platform: 'linux', homeDir: '/home/ana', claudeConfigDir: '/home/ana/.config/claude' }).skill, '/home/ana/.config/claude/skills/free-ai-notes/SKILL.md')
  assert.deepEqual(cliTargets({ platform: 'win32', homeDir: 'C:\\Users\\Ana', localAppData: 'C:\\Users\\Ana\\AppData\\Local' }), {
    command: 'C:\\Users\\Ana\\AppData\\Local\\Microsoft\\WindowsApps\\free-ai-notes.cmd',
    skill: 'C:\\Users\\Ana\\.claude\\skills\\free-ai-notes\\SKILL.md',
  })
})

test('an installed launcher runs the CLI end to end', { skip: process.platform === 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-home-'))
  const files = cliTargets({ platform: process.platform, homeDir: home })
  installCommand(files.command, process.platform, { exePath: process.execPath, cliPath: CLI_PATH, notesDir: notesFixture() })
  installSkill(files.skill, files.command)
  assert.match(fs.readFileSync(files.skill, 'utf8'), new RegExp(`'${files.command}' read "<id>"`))
  const { stdout } = await promisify(execFile)(files.command, ['search', 'bom dia', '--json'])
  assert.equal(JSON.parse(stdout)[0].id, PLANNING)
  removeSkill(files.skill)
  removeCommand(files.command)
  assert.equal(fs.existsSync(path.dirname(files.skill)), false)
  assert.equal(fs.existsSync(files.command), false)
})

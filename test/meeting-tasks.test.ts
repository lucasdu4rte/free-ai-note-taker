import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { runCli } from '../src/main/cli/cli-commands.ts'
import { skillMarkdown } from '../src/main/cli/cli-install.ts'
import { createMeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import type { MeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import { setLocale } from '../src/shared/i18n.ts'
import { toggleTask } from '../src/shared/notes.ts'

setLocale('pt-BR')

const PLANNING = '2026-11-10 14-30-00'
const HIRING = '2026-11-12 16-00-00'
const NO_TASKS = '2026-11-12 18-00-00'
const NO_SUMMARY = '2026-11-12 19-00-00'
const RECORDING = '2026-11-13 09-00-00'

const PLANNING_SUMMARY = [
  '# Planejamento',
  '',
  '## Decisões',
  '- Marcar com [x] o que ficar pronto',
  '[ ] isto é só uma frase',
  '',
  '## Tarefas',
  '',
  '- [ ] Ana: enviar a **proposta** revisada [12:34]',
  '* [ ] Bruno: revisar o contrato',
  '  - [X] Carla: reservar a sala',
  '-[ ] sem espaço não é tarefa',
].join('\n')

function writeMeeting(dir: string, id: string, files: Record<string, string>) {
  fs.mkdirSync(path.join(dir, id))
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, id, name), text)
}

function notesFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-tasks-'))
  writeMeeting(dir, PLANNING, { 'resumo.md': PLANNING_SUMMARY, 'audio.wav': '' })
  writeMeeting(dir, HIRING, { 'titulo.txt': 'Contratações', 'resumo.md': '# Vagas\n\n## Tarefas\n- [x] Davi: publicar a vaga\n' })
  writeMeeting(dir, NO_TASKS, { 'resumo.md': '# Sem pendências\n\n- Nada a fazer\n' })
  writeMeeting(dir, NO_SUMMARY, { 'transcricao-bruta.md': '[00:01] - [ ] dito em voz alta' })
  writeMeeting(dir, RECORDING, { 'resumo.md': '- [ ] Tarefa de uma reunião que ainda está sendo gravada\n' })
  return dir
}

const libraryIn = (dir: string) => createMeetingLibrary(() => dir, { hiddenIds: () => [RECORDING] })

function run(args: string[], library: MeetingLibrary) {
  const output = { out: '', err: '' }
  const code = runCli(args, { library, out: (text) => (output.out += text), err: (text) => (output.err += text), wslSetup: () => '' })
  return { code, ...output }
}

test('the tasks of every meeting come grouped by meeting, newest first, without the one being recorded', () => {
  assert.deepEqual(libraryIn(notesFixture()).tasks(), [
    { id: HIRING, title: 'Contratações', hasAudio: false, tasks: [{ index: 3, done: true, text: 'Davi: publicar a vaga' }] },
    {
      id: PLANNING,
      title: 'Planejamento',
      hasAudio: true,
      tasks: [
        { index: 8, done: false, text: 'Ana: enviar a proposta revisada [12:34]' },
        { index: 9, done: false, text: 'Bruno: revisar o contrato' },
        { index: 10, done: true, text: 'Carla: reservar a sala' },
      ],
    },
  ])
  assert.deepEqual(createMeetingLibrary(() => path.join(os.tmpdir(), 'free-ai-tasks-missing')).tasks(), [])
})

test('the index of a task is the one that ticks it in the summary file, whatever looks like a checkbox around it', () => {
  const dir = notesFixture()
  const summaryFile = path.join(dir, PLANNING, 'resumo.md')
  const second = libraryIn(dir).tasks()[1]?.tasks[1]
  assert.equal(second?.text, 'Bruno: revisar o contrato')

  fs.writeFileSync(summaryFile, toggleTask(fs.readFileSync(summaryFile, 'utf8'), second.index, true))

  assert.equal(fs.readFileSync(summaryFile, 'utf8'), PLANNING_SUMMARY.replace('* [ ] Bruno', '* [x] Bruno'))
  assert.deepEqual(
    libraryIn(dir)
      .tasks()[1]
      ?.tasks.map(({ done }) => done),
    [false, true, true],
  )
})

test('the CLI prints the open tasks of each meeting, as text or JSON', () => {
  const library = libraryIn(notesFixture())
  assert.deepEqual(run(['tasks'], library), { code: 0, out: `${PLANNING} · Planejamento\n  - [ ] Ana: enviar a proposta revisada [12:34]\n  - [ ] Bruno: revisar o contrato\n`, err: '' })
  assert.deepEqual(JSON.parse(run(['tasks', '--json'], library).out), [
    {
      id: PLANNING,
      title: 'Planejamento',
      tasks: [
        { index: 8, done: false, text: 'Ana: enviar a proposta revisada [12:34]' },
        { index: 9, done: false, text: 'Bruno: revisar o contrato' },
      ],
    },
  ])
})

test('the CLI says so when no task is open', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-tasks-'))
  writeMeeting(dir, HIRING, { 'resumo.md': '- [x] Davi: publicar a vaga\n' })
  assert.equal(run(['tasks'], libraryIn(dir)).out, 'Nenhuma tarefa pendente.\n')
  assert.equal(run(['tasks', '--json'], libraryIn(dir)).out, '[]\n')
})

test('the help and the agent skill mention the tasks command', () => {
  assert.match(run(['help'], libraryIn(notesFixture())).out, /^ {2}tasks +\S/m)
  assert.match(skillMarkdown('free-ai-notes'), /`free-ai-notes tasks --json`/)
})

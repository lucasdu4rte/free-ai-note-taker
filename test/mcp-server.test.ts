import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { mcpConfig } from '../src/main/cli/cli-install.ts'
import { PROTOCOL_VERSIONS, createMcpServer } from '../src/main/cli/mcp-server.ts'
import { createMeetingLibrary } from '../src/main/meetings/meeting-library.ts'
import { setLocale } from '../src/shared/i18n.ts'

setLocale('en')

const CLI_PATH = path.join(import.meta.dirname, '..', 'src', 'main', 'cli', 'cli.ts')
const PLANNING = '2026-11-10 14-30-00'
const REVIEW = '2026-11-12 09-00-00'

function notesFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-notes-mcp-'))
  fs.mkdirSync(path.join(dir, PLANNING))
  fs.writeFileSync(path.join(dir, PLANNING, 'resumo.md'), '# Planejamento\n\n## Próximos passos\n- [ ] Maria: revisar o contrato\n- [x] Ana: enviar a pauta')
  fs.writeFileSync(path.join(dir, PLANNING, 'transcricao.md'), '[00:01] Bom dia\n[00:05] Vamos falar do contrato')
  fs.mkdirSync(path.join(dir, REVIEW))
  fs.writeFileSync(path.join(dir, REVIEW, 'resumo.md'), '# Revisão\n\n## Resumo\n- Tudo certo')
  return dir
}

interface Answer {
  id: unknown
  result?: { protocolVersion?: string; tools?: { name: string; annotations: object; inputSchema: { required?: string[] } }[]; content?: { type: string; text: string }[]; isError?: boolean }
  error?: { code: number; message: string }
}

function server(dir = notesFixture()) {
  const { answer } = createMcpServer({ library: createMeetingLibrary(() => dir), version: '1.2.3' })
  const ask = (method: string, params?: object, id: unknown = 1) => JSON.parse(answer(JSON.stringify({ jsonrpc: '2.0', id, method, params })) ?? 'null') as Answer
  const call = (name: string, args?: object) => ask('tools/call', { name, arguments: args }).result!
  return { answer, ask, call }
}

test('the handshake agrees on the version the client asked for, or offers the newest one this server speaks', () => {
  const { ask } = server()

  const older = ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'client', version: '1' } })
  assert.deepEqual(older.result, {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'free-ai-notes', title: 'Free AI Note Taker', version: '1.2.3' },
    instructions: older.result && 'instructions' in older.result ? older.result.instructions : '',
  })
  assert.equal(ask('initialize', { protocolVersion: '2099-01-01' }).result?.protocolVersion, PROTOCOL_VERSIONS[0])
  assert.equal(ask('initialize').result?.protocolVersion, PROTOCOL_VERSIONS[0])
})

test('every tool is offered as one that only reads', () => {
  const tools = server().ask('tools/list').result?.tools ?? []

  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['list_meetings', 'search_meetings', 'read_meeting', 'list_open_tasks'],
  )
  assert.ok(tools.every((tool) => JSON.stringify(tool.annotations) === '{"readOnlyHint":true}'))
  assert.deepEqual(
    tools.map((tool) => tool.inputSchema.required ?? []),
    [[], ['query'], ['id'], []],
  )
  assert.equal(JSON.stringify(tools).includes('"run"'), false)
})

test('the tools list, search and read the meetings and gather the tasks still open', () => {
  const { call } = server()
  const json = (name: string, args?: object) => JSON.parse(call(name, args).content![0].text) as { id: string; tasks?: { text: string }[]; matches?: string[] }[]

  assert.deepEqual(
    json('list_meetings').map((meeting) => meeting.id),
    [REVIEW, PLANNING],
  )
  assert.deepEqual(
    json('list_meetings', { limit: 1 }).map((meeting) => meeting.id),
    [REVIEW],
  )
  assert.deepEqual(json('search_meetings', { query: 'CONTRATO' })[0].matches, ['- [ ] Maria: revisar o contrato', '[00:05] Vamos falar do contrato'])
  assert.deepEqual(
    json('list_open_tasks').map(({ id, tasks }) => [id, tasks?.map((task) => task.text)]),
    [[PLANNING, ['Maria: revisar o contrato']]],
  )
  const read = call('read_meeting', { id: PLANNING })
  assert.equal(read.isError, false)
  assert.match(read.content![0].text, /^# Summary\n\n# Planejamento[\s\S]*# Transcript\n\n\[00:01\] Bom dia/)
})

test('what a tool cannot do is told to the model as the answer, so it can try again', () => {
  const { call } = server()
  const refusal = (name: string, args?: object) => {
    const result = call(name, args)
    assert.equal(result.isError, true)
    return result.content![0].text
  }

  assert.match(refusal('read_meeting', { id: '2020-01-01 00-00-00' }), /No meeting with the id/)
  assert.match(refusal('read_meeting', { id: '../../etc/passwd' }), /No meeting with the id/)
  assert.match(refusal('read_meeting'), /Missing "id"/)
  assert.match(refusal('search_meetings', { query: '   ' }), /Missing "query"/)
  assert.match(refusal('list_meetings', { limit: '3' }), /"limit" must be a whole number/)
})

test('what is not a call this server knows gets the error the protocol has for it', () => {
  const { answer, ask } = server()

  assert.deepEqual(ask('tools/call', { name: 'delete_meeting' }).error, { code: -32602, message: 'Unknown tool: delete_meeting' })
  assert.equal(ask('resources/list').error?.code, -32601)
  assert.equal(ask('toString').error?.code, -32601)
  assert.deepEqual(JSON.parse(answer('not json')!), { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  assert.equal((JSON.parse(answer('[]')!) as Answer).error?.code, -32600)
  assert.deepEqual(ask('ping', undefined, 'abc'), { jsonrpc: '2.0', id: 'abc', result: {} })
})

test('a notification and an answer from the client get nothing back', () => {
  const { answer } = server()

  assert.equal(answer('{"jsonrpc":"2.0","method":"notifications/initialized"}'), undefined)
  assert.equal(answer('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}'), undefined)
  assert.equal(answer('{"jsonrpc":"2.0","id":7,"result":{}}'), undefined)
})

test('the mcp command answers one line for each request on the standard streams, and ends when they close', async () => {
  const child = spawn(process.execPath, [CLI_PATH, 'mcp'], { env: { ...process.env, FREE_AI_NOTES_DIR: notesFixture() } })
  let written = ''
  child.stdout.on('data', (chunk: Buffer) => (written += chunk.toString()))
  const exited = new Promise((resolve) => child.on('exit', resolve))

  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}\n')
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n\n')
  child.stdin.end('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_meetings","arguments":{"limit":1}}}\n')

  assert.equal(await exited, 0)
  const answers = written
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Answer)
  assert.deepEqual(
    answers.map((each) => each.id),
    [1, 2],
  )
  assert.match(answers[0].result?.protocolVersion ?? '', /^\d{4}-\d{2}-\d{2}$/)
  assert.match(answers[1].result?.content?.[0].text ?? '', new RegExp(REVIEW))
})

test("the settings for an AI app run the app's own executable, with where the meetings are", () => {
  const config = JSON.parse(
    mcpConfig({ exePath: 'C:\\Apps\\Free AI Note Taker.exe', cliPath: 'C:\\Apps\\resources\\app.asar\\out\\main\\cli\\cli.js', notesDir: 'C:\\Users\\Ana\\Documents\\Free AI Note Taker' }),
  )

  assert.deepEqual(config, {
    mcpServers: {
      'free-ai-notes': {
        command: 'C:\\Apps\\Free AI Note Taker.exe',
        args: ['C:\\Apps\\resources\\app.asar\\out\\main\\cli\\cli.js', 'mcp'],
        env: { ELECTRON_RUN_AS_NODE: '1', FREE_AI_NOTES_DIR: 'C:\\Users\\Ana\\Documents\\Free AI Note Taker' },
      },
    },
  })
})

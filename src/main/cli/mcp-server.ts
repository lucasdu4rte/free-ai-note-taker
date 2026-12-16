// A Model Context Protocol server over stdio: what lets an AI app without a terminal (a chat app, an editor) read
// the meetings. Written by hand because the official SDK brings an HTTP server and seventeen packages along, for
// what is four read-only tools here.
import readline from 'node:readline'
import { meetingText, openTasks } from './cli-commands.ts'
import type { Readable, Writable } from 'node:stream'
import type { MeetingLibrary } from '../meetings/meeting-library.ts'

// Newest first. They share the same handshake and the same tool calls, which is all this server speaks.
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const ERROR = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 }

class ProtocolError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

/** What a tool answers when the call itself was fine and what it asked for was not: the model reads it and tries again. */
class ToolError extends Error {}

type Arguments = Record<string, unknown>

interface Tool {
  name: string
  title: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, object>; required?: string[] }
  run: (library: MeetingLibrary, args: Arguments) => string
}

const asJson = (value: unknown) => JSON.stringify(value, null, 2)
const ID_FORMAT = 'Looks like "2026-11-10 14-30-00".'

function textArgument(args: Arguments, name: string) {
  const value = args[name]
  if (typeof value !== 'string' || !value.trim()) throw new ToolError(`Missing "${name}": a text is required.`)
  return value.trim()
}

function limitArgument(args: Arguments) {
  const { limit } = args
  if (limit === undefined) return undefined
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) throw new ToolError('"limit" must be a whole number from 1 up.')
  return limit
}

function readMeeting(library: MeetingLibrary, id: string) {
  if (!library.list().some((meeting) => meeting.id === id)) throw new ToolError(`No meeting with the id "${id}". Use list_meetings or search_meetings to find one.`)
  return meetingText(library.read(id))
}

export const TOOLS: Tool[] = [
  {
    name: 'list_meetings',
    title: 'List meetings',
    description: 'Lists the recorded meetings from newest to oldest, with id, title, length in minutes and the first line of the summary. Start here for "the last meeting".',
    inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, description: 'How many meetings to list, newest first. All of them when left out.' } } },
    run: (library, args) => asJson(library.list().slice(0, limitArgument(args))),
  },
  {
    name: 'search_meetings',
    title: 'Search meetings',
    description: 'Searches titles, summaries and transcripts, ignoring case and accents, and returns up to 5 matching lines per meeting. Start here when the user names a topic or a person.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'The words to look for.' } }, required: ['query'] },
    run: (library, args) => asJson(library.search(textArgument(args, 'query'))),
  },
  {
    name: 'read_meeting',
    title: 'Read a meeting',
    description:
      'Returns one meeting: the summary in Markdown (tasks as "- [ ]" or "- [x]") and the transcript with [mm:ss] times. A transcript line that starts with a name after its time says who spoke: the person who recorded, one of the other participants (by name, or numbered until someone names them), or the others as a group.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: `The meeting id from list_meetings or search_meetings. ${ID_FORMAT}` } }, required: ['id'] },
    run: (library, args) => readMeeting(library, textArgument(args, 'id')),
  },
  {
    name: 'list_open_tasks',
    title: 'List open tasks',
    description:
      'Lists the tasks still open in every meeting, grouped by meeting from newest to oldest. A task may start with its owner ("Ana: ..."). Start here for what is pending or what someone owes.',
    inputSchema: { type: 'object', properties: {} },
    run: (library) => asJson(openTasks(library)),
  },
]

const INSTRUCTIONS = 'Reads the meetings recorded by Free AI Note Taker on this computer: summaries with action items and timestamped transcripts. It only reads. Meeting ids contain a space.'

interface Request {
  id?: unknown
  method?: unknown
  params?: unknown
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Answers one line a client wrote with the line to write back, or with nothing for a notification. */
export function createMcpServer({ library, version }: { library: MeetingLibrary; version: string }) {
  function initialize(params: unknown) {
    const requested = isObject(params) ? params.protocolVersion : undefined
    return {
      protocolVersion: PROTOCOL_VERSIONS.find((supported) => supported === requested) ?? PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'free-ai-notes', title: 'Free AI Note Taker', version },
      instructions: INSTRUCTIONS,
    }
  }

  function callTool(params: unknown) {
    const tool = isObject(params) ? TOOLS.find((each) => each.name === params.name) : undefined
    if (!isObject(params) || !tool) throw new ProtocolError(ERROR.invalidParams, `Unknown tool: ${isObject(params) ? String(params.name) : ''}`)
    const text = (content: string, isError = false) => ({ content: [{ type: 'text', text: content }], isError })
    try {
      return text(tool.run(library, isObject(params.arguments) ? params.arguments : {}))
    } catch (error) {
      // A meeting that cannot be read is also the model's to know of, not the client's.
      return text(error instanceof Error ? error.message : String(error), true)
    }
  }

  const METHODS: Record<string, (params: unknown) => object> = {
    initialize,
    ping: () => ({}),
    'tools/list': () => ({ tools: TOOLS.map(({ run: _run, ...described }) => ({ ...described, annotations: { readOnlyHint: true } })) }),
    'tools/call': callTool,
  }

  function resultOf({ method, params }: Request) {
    const handler = typeof method === 'string' && Object.hasOwn(METHODS, method) ? METHODS[method] : undefined
    if (!handler) throw new ProtocolError(ERROR.methodNotFound, `Method not found: ${String(method)}`)
    return handler(params)
  }

  const failure = (id: unknown, code: number, message: string) => JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

  return {
    answer(line: string): string | undefined {
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        return failure(null, ERROR.parse, 'Parse error')
      }
      if (!isObject(message)) return failure(null, ERROR.invalidRequest, 'Invalid request')
      const request: Request = message
      // Without a method it is an answer to something this server never asks; without an id, a notification.
      if (request.method === undefined || request.id === undefined) return undefined
      try {
        return JSON.stringify({ jsonrpc: '2.0', id: request.id, result: resultOf(request) })
      } catch (error) {
        if (error instanceof ProtocolError) return failure(request.id, error.code, error.message)
        return failure(request.id, ERROR.internal, error instanceof Error ? error.message : String(error))
      }
    },
  }
}

/** Serves until the client closes `input`. Nothing but answers may be written to `output`. */
export async function serveMcp(input: Readable, output: Writable, server: ReturnType<typeof createMcpServer>) {
  for await (const line of readline.createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
    const answer = line.trim() ? server.answer(line) : undefined
    if (answer) output.write(`${answer}\n`)
  }
}

import { t } from '../../shared/i18n.ts'
import type { MeetingContent, MeetingInfo, MeetingSearchResult, MeetingTasks } from '../../shared/types.ts'
import type { MeetingLibrary } from '../meetings/meeting-library.ts'

/** What the CLI reads from and writes to, so the tests can run it without a terminal. */
export interface CliEnvironment {
  library: MeetingLibrary
  out: (text: string) => void
  err: (text: string) => void
  wslSetup: () => string
}

interface CommandInput {
  library: MeetingLibrary
  json: boolean
  operand: string
  wslSetup: () => string
}

const EXIT = { ok: 0, error: 1, usage: 2 }

class UsageError extends Error {}

const asJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

function listText(meetings: MeetingInfo[]) {
  if (!meetings.length) return `${t('cli.noMeetings')}\n`
  return `${meetings.map(({ id, minutes, title, preview }) => [`${id} · ${minutes} min · ${title || t('cli.untitled')}`, preview && `  ${preview}`].filter(Boolean).join('\n')).join('\n')}\n`
}

function searchText(results: MeetingSearchResult[]) {
  if (!results.length) return `${t('cli.noMatches')}\n`
  return `${results.map(({ id, title, matches }) => [`${id} · ${title || t('cli.untitled')}`, ...matches.map((line) => `  ${line}`)].join('\n')).join('\n\n')}\n`
}

type OpenTasks = Pick<MeetingTasks, 'id' | 'title' | 'tasks'>

export function openTasks(library: MeetingLibrary): OpenTasks[] {
  return library.tasks().flatMap(({ id, title, tasks }) => {
    const open = tasks.filter((task) => !task.done)
    return open.length ? [{ id, title, tasks: open }] : []
  })
}

function tasksText(meetings: OpenTasks[]) {
  if (!meetings.length) return `${t('cli.noTasks')}\n`
  return `${meetings.map(({ id, title, tasks }) => [`${id} · ${title || t('cli.untitled')}`, ...tasks.map(({ text }) => `  - [ ] ${text}`)].join('\n')).join('\n\n')}\n`
}

export function meetingText({ summary, transcript }: MeetingContent) {
  return `# ${t('cli.summary')}\n\n${summary ?? t('cli.noSummary')}\n\n# ${t('cli.transcript')}\n\n${transcript ?? t('cli.noTranscript')}\n`
}

const COMMANDS: Record<string, (input: CommandInput) => string> = {
  list: ({ library, json }) => (json ? asJson(library.list()) : listText(library.list())),
  search: ({ library, json, operand }) => (json ? asJson(library.search(operand)) : searchText(library.search(operand))),
  read: ({ library, json, operand }) => {
    if (!operand) throw new UsageError(t('cli.missingId'))
    const meeting = library.read(operand)
    return json ? asJson({ id: operand, ...meeting }) : meetingText(meeting)
  },
  tasks: ({ library, json }) => (json ? asJson(openTasks(library)) : tasksText(openTasks(library))),
  'wsl-setup': ({ wslSetup }) => wslSetup(),
}

// Returns the exit code; ids carry a space, so everything after the command is joined back into one operand.
export function runCli(args: string[], { library, out, err, wslSetup }: CliEnvironment) {
  const json = args.includes('--json')
  const [command, ...rest] = args.filter((arg) => arg !== '--json')
  if (!command || ['help', '-h', '--help'].includes(command)) {
    out(`${t('cli.help')}\n`)
    return EXIT.ok
  }
  const handler = COMMANDS[command]
  if (!handler) {
    err(`${t('cli.unknownCommand', { command })}\n\n${t('cli.help')}\n`)
    return EXIT.usage
  }
  try {
    out(handler({ library, json, operand: rest.join(' '), wslSetup }))
    return EXIT.ok
  } catch (error) {
    err(`${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof UsageError ? EXIT.usage : EXIT.error
  }
}

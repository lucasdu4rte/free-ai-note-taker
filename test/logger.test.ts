import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createLogger, diskLogFiles, formatLogLine, needsRotation, previousLogFile, tailLines } from '../src/main/diagnostics/logger.ts'
import type { LogFiles, LogLevel } from '../src/main/diagnostics/logger.ts'

const LOG = '/user-data/logs/app.log'
const PREVIOUS = '/user-data/logs/app.1.log'
const NOON = new Date('2026-12-10T12:00:00.000Z')
const API_KEY = 'gsk_8hT2mB7nC4zL8wP1yR6uE3aS5dF0gH2jK4lP7oI9uY1tR3eW5q'

interface FilesInMemory extends LogFiles {
  content: Map<string, string>
  sizeChecks: number
}

function filesInMemory(): FilesInMemory {
  const content = new Map<string, string>()
  const files: FilesInMemory = {
    content,
    sizeChecks: 0,
    size(file) {
      files.sizeChecks++
      return Buffer.byteLength(content.get(file) ?? '')
    },
    append: (file, text) => void content.set(file, (content.get(file) ?? '') + text),
    rename(from, to) {
      content.set(to, content.get(from) ?? '')
      content.delete(from)
    },
    remove: (file) => void content.delete(file),
  }
  return files
}

function loggerInMemory({ maxFileBytes, homeDir }: { maxFileBytes?: number; homeDir?: string } = {}) {
  const files = filesInMemory()
  const clock = { now: NOON }
  const mirrored: [level: LogLevel, message: string, error?: unknown][] = []
  const log = createLogger({ file: () => LOG, now: () => clock.now, files, maxFileBytes, homeDir, mirror: (...line) => mirrored.push(line) })
  const lines = (file = LOG) => (files.content.get(file) ?? '').split('\n').filter(Boolean)
  return { log, files, clock, mirrored, lines }
}

test('a line carries the moment, the level and the message', () => {
  assert.equal(formatLogLine(NOON, 'info', 'recording 2026-12-10 09-00-00 started'), '2026-12-10T12:00:00.000Z INFO  recording 2026-12-10 09-00-00 started\n')
  assert.equal(formatLogLine(NOON, 'warn', 'slow'), '2026-12-10T12:00:00.000Z WARN  slow\n')
  assert.equal(formatLogLine(NOON, 'error', 'broke'), '2026-12-10T12:00:00.000Z ERROR broke\n')
})

test('a message with several lines, like a stack trace, stays on one line', () => {
  const line = formatLogLine(NOON, 'error', 'uncaught exception: Error: boom\n    at run (main.js:10:5)\r\n    at start (main.js:2:1)\n')

  assert.equal(line, '2026-12-10T12:00:00.000Z ERROR uncaught exception: Error: boom | at run (main.js:10:5) | at start (main.js:2:1)\n')
})

test('each level is written with the time of the injected clock', () => {
  const { log, clock, lines } = loggerInMemory()

  log.info('app started')
  clock.now = new Date('2026-12-10T12:00:05.250Z')
  log.warn('disk almost full')
  log.error('backup failed')

  assert.deepEqual(lines(), ['2026-12-10T12:00:00.000Z INFO  app started', '2026-12-10T12:00:05.250Z WARN  disk almost full', '2026-12-10T12:00:05.250Z ERROR backup failed'])
})

test('an error is logged by its message and its cause, never by its stack', () => {
  const { log, lines } = loggerInMemory()

  log.error('meeting 2026-12-10 09-00-00 clean: failed after 2.0s', new TypeError('fetch failed', { cause: new Error('net::ERR_INTERNET_DISCONNECTED') }))

  assert.deepEqual(lines(), ['2026-12-10T12:00:00.000Z ERROR meeting 2026-12-10 09-00-00 clean: failed after 2.0s: fetch failed (cause: net::ERR_INTERNET_DISCONNECTED)'])
})

test('whatever is logged is sanitized, in the message and in the error', () => {
  const { log, lines } = loggerInMemory({ homeDir: '/Users/anasouza' })

  log.info(`settings loaded from /Users/anasouza/Library/settings.json with key ${API_KEY}`)
  log.error('settings test of the AI service (groq) failed', new Error(`api.groq.com respondeu HTTP 401: Invalid API Key ${API_KEY} for ana@empresa.com`))

  const text = lines().join('\n')
  assert.equal(text.includes(API_KEY), false)
  assert.equal(text.includes('anasouza'), false)
  assert.equal(text.includes('ana@empresa.com'), false)
  assert.match(text, /settings loaded from ~\/Library\/settings\.json with key \[removed\]/)
  assert.match(text, /api\.groq\.com respondeu HTTP 401: Invalid API Key \[removed\] for \[e-mail\]/)
})

test('a very long error from a service is trimmed', () => {
  const { log, lines } = loggerInMemory()

  log.error('meeting 2026-12-10 09-00-00 summarize: failed after 1.0s', new Error(`proxy respondeu HTTP 400: ${'palavra da reunião '.repeat(500)}`))

  assert.ok(lines()[0].length < 800)
  assert.match(lines()[0], /… \(\+\d+ characters\)$/)
})

test('the terminal mirror gets the error as it was thrown', () => {
  const { log, mirrored } = loggerInMemory()
  const failure = new Error('boom')

  log.info('app started')
  log.error('Backup service failed', failure)

  assert.deepEqual(mirrored, [
    ['info', 'app started', undefined],
    ['error', 'Backup service failed', failure],
  ])
})

test('the same line again and again is written once, then counted when something else is logged', () => {
  const { log, files, clock, lines } = loggerInMemory()
  const diskFull = new Error('ENOSPC: no space left on device, write')
  let appends = 0
  const append = files.append
  files.append = (file, text) => {
    appends++
    append(file, text)
  }

  for (let chunk = 0; chunk < 300; chunk++) {
    clock.now = new Date(NOON.getTime() + chunk * 100)
    log.error('uncaught exception', diskFull)
  }
  assert.equal(appends, 1)
  clock.now = new Date('2026-12-10T12:01:00.000Z')
  log.info('recording 2026-12-10 09-00-00 stopped duration=30.0s')

  assert.deepEqual(lines(), [
    '2026-12-10T12:00:00.000Z ERROR uncaught exception: ENOSPC: no space left on device, write',
    '2026-12-10T12:00:29.900Z ERROR the line above came 299 more times',
    '2026-12-10T12:01:00.000Z INFO  recording 2026-12-10 09-00-00 stopped duration=30.0s',
  ])
})

test('the same line after a pause, or at another level, is a new line', () => {
  const { log, clock, lines } = loggerInMemory()

  log.info('update: Checking for update')
  clock.now = new Date(NOON.getTime() + 60 * 60_000)
  log.info('update: Checking for update')
  log.warn('update: Checking for update')
  log.warn('update: Checking for update')
  log.info('done')

  assert.deepEqual(
    lines().map((line) => line.slice(25)),
    ['INFO  update: Checking for update', 'INFO  update: Checking for update', 'WARN  update: Checking for update', 'WARN  the line above came 1 more time', 'INFO  done'],
  )
})

test('rotation is needed only when the line would not fit in a file that already has lines', () => {
  assert.equal(needsRotation(0, 500, 100), false)
  assert.equal(needsRotation(60, 40, 100), false)
  assert.equal(needsRotation(60, 41, 100), true)
})

test('the file before the current one is named with a 1 before the extension', () => {
  assert.equal(previousLogFile('/user-data/logs/app.log'), '/user-data/logs/app.1.log')
  assert.equal(previousLogFile('C:\\Users\\ana.souza\\logs\\app.log'), 'C:\\Users\\ana.souza\\logs\\app.1.log')
  assert.equal(previousLogFile('/user.data/logs/app'), '/user.data/logs/app.1')
})

test('a full file becomes the previous one and the oldest lines are dropped', () => {
  const lineBytes = Buffer.byteLength(formatLogLine(NOON, 'info', 'line 00'))
  const { log, files, lines } = loggerInMemory({ maxFileBytes: lineBytes * 3 })

  for (let i = 1; i <= 8; i++) log.info(`line ${String(i).padStart(2, '0')}`)

  const messages = (file: string) => lines(file).map((line) => line.slice(-7))
  assert.deepEqual(messages(PREVIOUS), ['line 04', 'line 05', 'line 06'])
  assert.deepEqual(messages(LOG), ['line 07', 'line 08'])
  assert.deepEqual([...files.content.keys()].sort(), [PREVIOUS, LOG].sort())
})

test('the two files together never pass twice the limit', () => {
  const maxFileBytes = 2000
  const { log, files } = loggerInMemory({ maxFileBytes })

  for (let i = 0; i < 500; i++) log.info(`meeting 2026-12-10 09-00-00 clean: finished in ${i}.0s asked=gemini-2.5-flash`)

  const total = [...files.content.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0)
  assert.ok(total <= maxFileBytes * 2, `${total} bytes on disk`)
  assert.ok(Buffer.byteLength(files.content.get(LOG) ?? '') <= maxFileBytes)
})

test('a log that already has lines from an earlier run is continued and counted', () => {
  const earlier = formatLogLine(NOON, 'info', 'from the last run')
  const { log, files, lines } = loggerInMemory({ maxFileBytes: Buffer.byteLength(earlier) + 10 })
  files.content.set(LOG, earlier)

  log.info('from this run')

  assert.deepEqual(lines(PREVIOUS), [earlier.trim()])
  assert.deepEqual(lines(LOG), ['2026-12-10T12:00:00.000Z INFO  from this run'])
})

test('the size of the file is asked once, not for every line', () => {
  const { log, files } = loggerInMemory()

  for (let i = 0; i < 50; i++) log.info(`line ${i}`)

  assert.equal(files.sizeChecks, 1)
})

test('a disk that refuses the write never throws into the caller, and logging resumes after it', () => {
  const { log, files, lines } = loggerInMemory()
  const append = files.append
  files.append = () => {
    throw new Error('ENOSPC: no space left on device')
  }

  assert.doesNotThrow(() => log.error('lost line', new Error('boom')))
  files.append = append
  log.info('kept line')

  assert.deepEqual(lines(), ['2026-12-10T12:00:00.000Z INFO  kept line'])
})

test('a mirror that throws does not stop the line from reaching the file', () => {
  const files = filesInMemory()
  const log = createLogger({
    file: () => LOG,
    now: () => NOON,
    files,
    mirror: () => {
      throw new Error('EPIPE')
    },
  })

  assert.doesNotThrow(() => log.info('still written'))

  assert.equal(files.content.get(LOG), '2026-12-10T12:00:00.000Z INFO  still written\n')
})

test('an error that cannot even be described does not throw into the caller', () => {
  const { log } = loggerInMemory()
  const hostile = {
    toString() {
      throw new Error('no description')
    },
  }

  assert.doesNotThrow(() => log.error('odd failure', hostile))
})

test('on a real disk the folder is created and a full file is rotated', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'logger-test-')), 'logs', 'app.log')
  const lineBytes = Buffer.byteLength(formatLogLine(NOON, 'info', 'line 1'))
  const log = createLogger({ file: () => file, now: () => NOON, files: diskLogFiles, maxFileBytes: lineBytes * 2 })

  for (let i = 1; i <= 5; i++) log.info(`line ${i}`)

  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['app.1.log', 'app.log'])
  assert.match(fs.readFileSync(previousLogFile(file), 'utf8'), /line 3\n.*line 4\n$/)
  assert.match(fs.readFileSync(file, 'utf8'), /^\S+ INFO {2}line 5\n$/)
})

test('the tail joins the previous file and the current one, oldest first, and keeps only the last lines', () => {
  const previous = 'old 1\nold 2\nold 3\n'
  const current = 'new 1\n\nnew 2\n'

  assert.deepEqual(tailLines([previous, current], 3), ['old 3', 'new 1', 'new 2'])
  assert.deepEqual(tailLines([previous, current], 200), ['old 1', 'old 2', 'old 3', 'new 1', 'new 2'])
  assert.deepEqual(tailLines([undefined, current], 1), ['new 2'])
  assert.deepEqual(tailLines([undefined, undefined], 200), [])
})

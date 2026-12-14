import fs from 'node:fs'
import path from 'node:path'
import { MAX_ERROR_CHARS, errorMessage, sanitizeLogText } from './sanitize.ts'

export type LogLevel = 'info' | 'warn' | 'error'

export interface Logger {
  info(message: string): void
  warn(message: string): void
  /** `error`, when given, is what was thrown: only its message is kept, trimmed, since a service may echo the request in it. */
  error(message: string, error?: unknown): void
}

export interface LogFiles {
  /** 0 when the file does not exist yet. */
  size(file: string): number
  append(file: string, text: string): void
  rename(from: string, to: string): void
  remove(file: string): void
}

export interface LoggerOptions {
  file: () => string
  now: () => Date
  files: LogFiles
  maxFileBytes?: number
  homeDir?: string
  /** Shows the line somewhere else too (the terminal). Receives what was thrown as it came, stack included. */
  mirror?: (level: LogLevel, message: string, error?: unknown) => void
}

// The current file plus the one before it: the logs never take more than twice this.
export const MAX_LOG_FILE_BYTES = 1024 * 1024
export const REPEAT_WINDOW_MS = 10_000

export const previousLogFile = (file: string) => file.replace(/(\.[^./\\]+)?$/, '.1$1')

export const formatLogLine = (moment: Date, level: LogLevel, message: string) => `${moment.toISOString()} ${level.toUpperCase().padEnd(5)} ${message.trim().replace(/\s*\r?\n\s*/g, ' | ')}\n`

export const needsRotation = (currentBytes: number, lineBytes: number, maxFileBytes: number) => currentBytes > 0 && currentBytes + lineBytes > maxFileBytes

export const diskLogFiles: LogFiles = {
  size: (file) => (fs.existsSync(file) ? fs.statSync(file).size : 0),
  append(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, text)
  },
  rename: (from, to) => fs.renameSync(from, to),
  remove: (file) => fs.rmSync(file, { force: true }),
}

interface WrittenLine {
  level: LogLevel
  text: string
  at: number
  repeats: number
}

// A line is on disk before the call returns, so the last thing the app did before dying is there to be read. Nothing
// may log for every audio chunk, and what fails for every chunk anyway (a full disk during a recording throws several
// times per second) is written once, with a count afterwards: the same line again within REPEAT_WINDOW_MS costs no disk
// write and does not push the rest of the history out of the files.
export function createLogger({ file, now, files, maxFileBytes = MAX_LOG_FILE_BYTES, homeDir, mirror = () => {} }: LoggerOptions): Logger {
  let writtenTo: string | undefined
  let bytes = 0
  let last: WrittenLine | null = null

  function append(line: string) {
    const target = file()
    if (target !== writtenTo) bytes = files.size(target)
    writtenTo = target
    const lineBytes = Buffer.byteLength(line)
    if (needsRotation(bytes, lineBytes, maxFileBytes)) {
      files.remove(previousLogFile(target))
      files.rename(target, previousLogFile(target))
      bytes = 0
    }
    files.append(target, line)
    bytes += lineBytes
  }

  // A log line is never worth breaking what the app was doing: a full disk or a read-only folder only loses the line.
  function quietly(work: () => void, afterFailure: () => void = () => {}) {
    try {
      work()
    } catch {
      afterFailure()
    }
  }

  function isRepeat(level: LogLevel, text: string, at: number) {
    return last !== null && last.level === level && last.text === text && at - last.at < REPEAT_WINDOW_MS
  }

  function writeRepeatCount() {
    if (!last?.repeats) return
    append(formatLogLine(new Date(last.at), last.level, `the line above came ${last.repeats} more ${last.repeats === 1 ? 'time' : 'times'}`))
  }

  function writeLine(level: LogLevel, message: string, error?: unknown) {
    const moment = now()
    const text = error === undefined ? message : `${message}: ${errorMessage(error)}`
    if (last && isRepeat(level, text, moment.getTime())) {
      last.at = moment.getTime()
      last.repeats++
      return
    }
    writeRepeatCount()
    last = { level, text, at: moment.getTime(), repeats: 0 }
    const detail = error === undefined ? '' : `: ${sanitizeLogText(errorMessage(error), { maxChars: MAX_ERROR_CHARS, homeDir })}`
    append(formatLogLine(moment, level, sanitizeLogText(`${message}${detail}`, { homeDir })))
  }

  function write(level: LogLevel, message: string, error?: unknown) {
    quietly(() => mirror(level, message, error))
    quietly(
      () => writeLine(level, message, error),
      () => (writtenTo = undefined),
    )
  }

  return {
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message, error) => write('error', message, error),
  }
}

/** The last `max` lines of the given files, which come oldest first; a file that does not exist comes as undefined. */
export function tailLines(texts: (string | undefined)[], max: number) {
  return texts
    .flatMap((text) => (text ?? '').split('\n'))
    .filter((line) => line.trim())
    .slice(-max)
}

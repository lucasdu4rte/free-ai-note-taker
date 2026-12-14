import type { WindowError } from '../../shared/types.ts'

export type ErrorBudget = (window: string) => 'log' | 'last' | 'silent'

const KINDS = ['error', 'unhandledrejection']
// A window is not trusted to send something reasonable: the text is cut before anything else looks at it.
const MAX_REPORT_CHARS = 8000

const isWindowError = (report: unknown): report is WindowError =>
  typeof report === 'object' &&
  report !== null &&
  'kind' in report &&
  KINDS.includes(report.kind as string) &&
  'message' in report &&
  typeof report.message === 'string' &&
  (!('stack' in report) || report.stack === undefined || typeof report.stack === 'string')

/** The log line for an error a window reported, or null when what came is not such a report. */
export function windowErrorLine(window: string, report: unknown) {
  if (!isWindowError(report)) return null
  const detail = (report.stack || report.message).slice(0, MAX_REPORT_CHARS)
  return `${window} ${report.kind}: ${detail}`
}

// An error thrown on every animation frame would push everything else out of the log within seconds.
export function createErrorBudget(max: number): ErrorBudget {
  const used = new Map<string, number>()
  return (window) => {
    const count = (used.get(window) ?? 0) + 1
    used.set(window, count)
    if (count < max) return 'log'
    return count === max ? 'last' : 'silent'
  }
}

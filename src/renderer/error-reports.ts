import type { WindowError } from '../shared/types.ts'

function describe(thrown: unknown, fallback: string): Pick<WindowError, 'message' | 'stack'> {
  if (thrown instanceof Error) return { message: thrown.message, stack: thrown.stack }
  return { message: thrown === undefined || thrown === null ? fallback : String(thrown) }
}

// An installed app has no console anyone reads, so what nobody caught in a window goes to the app's log file.
export function reportUncaughtErrors() {
  window.addEventListener('error', (event) => window.api.reportError({ kind: 'error', ...describe(event.error, `${event.message} (${event.filename}:${event.lineno})`) }))
  window.addEventListener('unhandledrejection', (event) => window.api.reportError({ kind: 'unhandledrejection', ...describe(event.reason, 'rejected without a reason') }))
}

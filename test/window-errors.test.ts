import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createErrorBudget, windowErrorLine } from '../src/main/diagnostics/window-errors.ts'

test('an error a window reports becomes one line with the window, the kind and the stack', () => {
  const line = windowErrorLine('main window', { kind: 'error', message: 'x is not defined', stack: 'ReferenceError: x is not defined\n    at renderer.js:10:3' })

  assert.equal(line, 'main window error: ReferenceError: x is not defined\n    at renderer.js:10:3')
})

test('a rejection without a stack is described by its message', () => {
  assert.equal(windowErrorLine('overlay', { kind: 'unhandledrejection', message: 'rejected without a reason' }), 'overlay unhandledrejection: rejected without a reason')
  assert.equal(windowErrorLine('overlay', { kind: 'unhandledrejection', message: 'offline', stack: undefined }), 'overlay unhandledrejection: offline')
})

test('anything that is not an error report is refused', () => {
  const refused = [null, undefined, 'boom', 42, {}, { kind: 'error' }, { kind: 'warning', message: 'x' }, { kind: 'error', message: 42 }, { kind: 'error', message: 'x', stack: { deep: true } }]

  for (const report of refused) assert.equal(windowErrorLine('main window', report), null, JSON.stringify(report))
})

test('a huge report is cut before it is logged', () => {
  const line = windowErrorLine('main window', { kind: 'error', message: 'x'.repeat(1_000_000) })

  assert.ok(line !== null && line.length < 9000)
})

test('each window may log a limited number of errors, and is told which one is the last', () => {
  const budget = createErrorBudget(3)

  assert.deepEqual([budget('main window'), budget('main window'), budget('main window'), budget('main window'), budget('main window')], ['log', 'log', 'last', 'silent', 'silent'])
  assert.equal(budget('overlay'), 'log')
})

/** What keeps the computer awake: Electron's powerSaveBlocker in the app, a fake in the tests. */
export interface AwakeBlocker<Id> {
  start: () => Id
  stop: (id: Id) => void
}

// A recording and several meetings being processed can overlap, so the computer may sleep only when the last of them ends.
export function createAwakeHolds<Id>({ start, stop }: AwakeBlocker<Id>) {
  let holds = 0
  let blocker: { id: Id } | undefined

  function releaseOne() {
    holds--
    if (holds > 0 || !blocker) return
    stop(blocker.id)
    blocker = undefined
  }

  /** Keeps the computer awake until the returned function is called. Calling it again does nothing. */
  return function hold() {
    if (holds === 0) blocker = { id: start() }
    holds++
    let released = false
    return function release() {
      if (released) return
      released = true
      releaseOne()
    }
  }
}

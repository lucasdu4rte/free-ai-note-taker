import { powerSaveBlocker } from 'electron'
import { createAwakeHolds } from './awake-holds.ts'

/** Keeps the computer from suspending until the returned function is called. The screen may still turn off. */
export const stayAwake = createAwakeHolds({
  start: () => powerSaveBlocker.start('prevent-app-suspension'),
  stop: (id: number) => powerSaveBlocker.stop(id),
})

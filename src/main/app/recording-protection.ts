import fs from 'node:fs'
import { t } from '../../shared/i18n.ts'
import { log } from './log.ts'
import { notify } from './notify.ts'
import { notesDir } from './paths.ts'
import { LONG_RECORDING_MS, MIN_FREE_BYTES_TO_START, SILENCE_STRETCH_MS, createRecordingWatch, lacksRoomToImport, lacksRoomToRecord } from './recording-watch.ts'
import { stayAwake } from './stay-awake.ts'
import { showMainWindow } from './windows.ts'
import type { RecordingStopReason } from '../../shared/types.ts'
import type { WatchAction } from './recording-watch.ts'

const CHECK_INTERVAL_MS = 30_000

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`

export interface RecordingProtection {
  hearLevel: (level: number) => void
  end: () => void
}

// A disk the system cannot measure (some network folders) must not keep anyone from recording.
async function freeBytesForNotes() {
  try {
    fs.mkdirSync(notesDir(), { recursive: true })
    const { bavail, bsize } = await fs.promises.statfs(notesDir())
    return bavail * bsize
  } catch {
    return undefined
  }
}

export async function assertRoomToRecord() {
  const freeBytes = await freeBytesForNotes()
  if (!lacksRoomToRecord(freeBytes)) return
  throw new Error(t('error.diskTooFull', { free: megabytes(freeBytes), needed: megabytes(MIN_FREE_BYTES_TO_START) }))
}

export async function assertRoomToImport(audioBytes: number) {
  const freeBytes = await freeBytesForNotes()
  if (!lacksRoomToImport(freeBytes, audioBytes)) return
  throw new Error(t('error.diskTooFullToImport', { free: megabytes(freeBytes), needed: megabytes(audioBytes + MIN_FREE_BYTES_TO_START) }))
}

/** Keeps the computer awake and watches the disk, the silence and the clock until `end` is called. */
export function protectRecording(requestStop: (reason: RecordingStopReason) => void): RecordingProtection {
  const letSleep = stayAwake()
  const watch = createRecordingWatch(Date.now)
  let ended = false

  const act: Record<WatchAction, (free: string) => void> = {
    'warn-low-disk': (free) => notify(t('disk.lowTitle'), t('disk.low', { free }), showMainWindow),
    'stop-disk-full': (free) => {
      requestStop('disk-full')
      notify(t('disk.stoppedTitle'), t('disk.stopped', { free }), showMainWindow)
    },
    'ask-if-over': () => notify(t('recording.silentTitle'), t('recording.silent', { minutes: SILENCE_STRETCH_MS / 60_000 }), showMainWindow),
    'warn-long': () => notify(t('recording.longTitle'), t('recording.long', { hours: LONG_RECORDING_MS / 3_600_000 }), showMainWindow),
  }

  async function check() {
    const freeBytes = await freeBytesForNotes()
    if (ended) return
    const free = freeBytes === undefined ? '' : megabytes(freeBytes)
    for (const action of watch.check(freeBytes)) act[action](free)
  }

  const timer = setInterval(() => check().catch((error: unknown) => log.error('Could not check on the recording', error)), CHECK_INTERVAL_MS)

  return {
    hearLevel: watch.hearLevel,
    end: () => {
      ended = true
      clearInterval(timer)
      letSleep()
    },
  }
}

import fs from 'node:fs'
import path from 'node:path'
import { MAX_IMPORT_HOURS } from '../../shared/pcm.ts'
import { FILES } from '../meetings/meeting-files.ts'
import { HEADER_BYTES, SAMPLE_RATE, floatToInt16, repairWavHeader, wavHeader } from '../processing/wav.ts'
import { freeMeetingId } from './import-naming.ts'
import { AudioImportError } from './pieces.ts'

export const MAX_IMPORT_SECONDS = MAX_IMPORT_HOURS * 3600

/** What the converted audio of `seconds` takes on disk. */
export const importedAudioBytes = (seconds: number) => HEADER_BYTES + Math.ceil(seconds * SAMPLE_RATE) * 2

// A file that does not say how long it is gets sized as speech squeezed hard, so the room asked for is rarely too little.
const LEAN_SOURCE_BYTES_PER_SECOND = 4000

/** How long the audio of a file is expected to be, to check the disk before converting it. */
export const expectedImportSeconds = (declaredSeconds: number | undefined, sourceBytes: number) => Math.min(MAX_IMPORT_SECONDS, declaredSeconds ?? sourceBytes / LEAN_SOURCE_BYTES_PER_SECOND)

export function assertShortEnough(seconds: number | undefined) {
  if (seconds !== undefined && seconds > MAX_IMPORT_SECONDS) throw new AudioImportError('too-long')
}

// The folder name is not a meeting id, so the list, the search, the backup and the CLI never see a meeting half made.
const IN_PROGRESS_PREFIX = '.audio-import-'

export interface ImportSession {
  /** Appends converted audio: 16 kHz mono samples from -1 to 1. */
  write: (samples: Float32Array) => void
  seconds: () => number
  /** Turns what was written into a meeting and answers its id. */
  finish: (meeting: { title: string; modifiedAt: Date }) => string
  /** Leaves nothing behind. Safe to call twice and after `finish`. */
  discard: () => void
}

/**
 * Starts writing the audio of a new meeting in a folder nothing else looks at, until `finish` gives it its place.
 * Audio past `maxSeconds` is refused: a file that did not say how long it was is only found too long here.
 */
export function startImportSession(notesDir: string, maxSeconds = MAX_IMPORT_SECONDS): ImportSession {
  fs.mkdirSync(notesDir, { recursive: true })
  const dir = fs.mkdtempSync(path.join(notesDir, IN_PROGRESS_PREFIX))
  const audio = path.join(dir, FILES.audio)
  let fd: number | undefined = fs.openSync(audio, 'w')
  let samplesWritten = 0
  let ended = false

  function close() {
    if (fd !== undefined) fs.closeSync(fd)
    fd = undefined
  }

  function discard() {
    close()
    if (ended) return
    ended = true
    fs.rmSync(dir, { recursive: true, force: true })
  }

  function write(samples: Float32Array) {
    if (fd === undefined) throw new Error('This import has already ended')
    if (samplesWritten + samples.length > maxSeconds * SAMPLE_RATE) throw new AudioImportError('too-long')
    const pcm = floatToInt16(samples)
    fs.writeSync(fd, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
    samplesWritten += samples.length
  }

  function finish({ title, modifiedAt }: { title: string; modifiedAt: Date }) {
    if (ended) throw new Error('This import has already ended')
    if (!samplesWritten) throw new AudioImportError('no-audio')
    close()
    repairWavHeader(audio)
    if (title) fs.writeFileSync(path.join(dir, FILES.title), title)
    const id = freeMeetingId(modifiedAt, (candidate) => fs.existsSync(path.join(notesDir, candidate)))
    fs.renameSync(dir, path.join(notesDir, id))
    ended = true
    return id
  }

  try {
    fs.writeSync(fd, wavHeader(0))
  } catch (error) {
    discard()
    throw error
  }
  return { write, seconds: () => samplesWritten / SAMPLE_RATE, finish, discard }
}

/** Removes what an import left behind when the app closed or crashed in the middle of it. */
export function removeAbandonedImports(notesDir: string) {
  if (!fs.existsSync(notesDir)) return
  for (const name of fs.readdirSync(notesDir)) {
    if (name.startsWith(IN_PROGRESS_PREFIX)) fs.rmSync(path.join(notesDir, name), { recursive: true, force: true })
  }
}

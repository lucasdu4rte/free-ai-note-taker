import { app, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { openAudioPieces } from '../import/audio-pieces.ts'
import { fileSource } from '../import/byte-source.ts'
import { titleFromFileName } from '../import/import-naming.ts'
import { MAX_IMPORT_SECONDS, assertShortEnough, expectedImportSeconds, importedAudioBytes, removeAbandonedImports, startImportSession } from '../import/import-session.ts'
import { partsOf } from '../import/piece-parts.ts'
import { AudioImportError } from '../import/pieces.ts'
import { SAMPLE_RATE } from '../processing/wav.ts'
import { log } from './log.ts'
import { notesDir } from './paths.ts'
import { assertRoomToImport } from './recording-protection.ts'
import { isRecording } from './recording.ts'
import { mainWindow } from './windows.ts'
import type { AudioFileChoice, AudioPiecePart } from '../../shared/types.ts'
import type { ImportSession } from '../import/import-session.ts'
import type { ImportFailure } from '../import/pieces.ts'

// What Chromium decodes. The dialog also offers every file, for a recording saved with an unusual extension.
const AUDIO_AND_VIDEO_EXTENSIONS = ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'oga', 'opus', 'flac', 'mp4', 'm4v', 'mov', 'webm', 'weba', 'mkv', 'mka']
// The window sends ten seconds at a time; anything much larger did not come from it.
const MAX_SAMPLES_PER_MESSAGE = 60 * SAMPLE_RATE

const FAILURE_MESSAGES: Record<ImportFailure, string> = {
  unsupported: 'audioImport.unsupported',
  'no-audio': 'audioImport.noAudio',
  'too-long': 'audioImport.tooLong',
  'too-long-for-format': 'audioImport.tooLongForFormat',
}

interface ActiveImport {
  name: string
  source: number
  modifiedAt: Date
  session: ImportSession
  nextPart: () => AudioPiecePart | undefined
  /** What the log says about the file: never its name, which is the meeting's title. */
  summary: string
  startedAt: number
}

// The window asks for a file by its ticket, so where the files are never leaves the main process.
const chosen = new Map<string, string>()
let active: ActiveImport | null = null

function ticketsFor(files: string[]): AudioFileChoice[] {
  return files.map((file) => {
    const token = randomUUID()
    chosen.set(token, file)
    return { token, name: path.basename(file) }
  })
}

const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)}MB`

const isFileHere = (file: unknown): file is string => typeof file === 'string' && Boolean(file) && Boolean(fs.statSync(file, { throwIfNoEntry: false })?.isFile())

function discardActive(outcome: string) {
  if (!active) return
  const { source, session, summary } = active
  active = null
  fs.closeSync(source)
  session.discard()
  log.info(`audio import ${outcome} ${summary}`)
}

function openSource(file: string) {
  try {
    const source = fs.openSync(file, 'r')
    const { size, mtime } = fs.fstatSync(source)
    return { source, size, modifiedAt: mtime }
  } catch (error) {
    // The system's message carries the file's name, so only its code is logged.
    log.warn(`audio import could not open the file: ${(error as NodeJS.ErrnoException).code}`)
    throw new Error(t('audioImport.unreadable', { file: path.basename(file) }))
  }
}

function inPlainWords(error: unknown, name: string) {
  if (error instanceof AudioImportError) return new Error(t(FAILURE_MESSAGES[error.reason], { file: name, hours: MAX_IMPORT_SECONDS / 3600, minutes: error.minutes }))
  return new Error(t('audioImport.failed', { file: name }))
}

function whileImporting<Result>(step: (current: ActiveImport) => Result) {
  if (!active) throw new Error('No file is being imported')
  const current = active
  try {
    return step(current)
  } catch (error) {
    if (!(error instanceof AudioImportError)) log.error('audio import could not go on', error)
    discardActive(`failed reason=${error instanceof AudioImportError ? error.reason : 'error'}`)
    throw inPlainWords(error, current.name)
  }
}

function readerOf(source: number, size: number, name: string) {
  try {
    const reader = openAudioPieces(fileSource(source, size))
    assertShortEnough(reader.seconds)
    return reader
  } catch (error) {
    log.info(`audio import refused reason=${error instanceof AudioImportError ? error.reason : 'error'} source=${megabytes(size)}`)
    throw inPlainWords(error, name)
  }
}

function newSession(name: string) {
  try {
    return startImportSession(notesDir())
  } catch (error) {
    log.error('audio import could not start writing', error)
    throw inPlainWords(error, name)
  }
}

async function beginImport(file: string) {
  const name = path.basename(file)
  const { source, size, modifiedAt } = openSource(file)
  try {
    const reader = readerOf(source, size, name)
    await assertRoomToImport(importedAudioBytes(expectedImportSeconds(reader.seconds, size)))
    // A window that was reloaded in the middle of a file never comes back for it.
    discardActive('abandoned')
    const summary = `kind=${reader.kind} source=${megabytes(size)}`
    active = { name, source, modifiedAt, session: newSession(name), nextPart: partsOf(reader), summary, startedAt: Date.now() }
    log.info(`audio import started ${summary}`)
  } catch (error) {
    fs.closeSync(source)
    throw error
  }
}

function finishImport(current: ActiveImport) {
  const seconds = current.session.seconds()
  const id = current.session.finish({ title: titleFromFileName(current.name), modifiedAt: current.modifiedAt })
  active = null
  fs.closeSync(current.source)
  log.info(`audio import ${id} done ${current.summary} duration=${seconds.toFixed(1)}s took=${((Date.now() - current.startedAt) / 1000).toFixed(1)}s`)
  return id
}

function writeAudio(current: ActiveImport, samples: unknown) {
  if (!(samples instanceof Float32Array) || samples.length > MAX_SAMPLES_PER_MESSAGE) throw new Error('The window sent something that is not a stretch of audio')
  current.session.write(samples)
}

function removeLeftovers() {
  try {
    removeAbandonedImports(notesDir())
  } catch (error) {
    log.error('Could not remove what an unfinished import left behind', error)
  }
}

export function registerAudioImportIpc({ requestBackup }: { requestBackup: () => void }) {
  ipcMain.handle('audio-import:choose', async () => {
    const filters = [
      { name: t('audioImport.fileTypes'), extensions: AUDIO_AND_VIDEO_EXTENSIONS },
      { name: t('audioImport.allFiles'), extensions: ['*'] },
    ]
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow(), { properties: ['openFile', 'multiSelections'], filters })
    return canceled ? [] : ticketsFor(filePaths.filter(isFileHere))
  })

  ipcMain.handle('audio-import:dropped', (_event, files: unknown) => ticketsFor(Array.isArray(files) ? files.filter(isFileHere) : []))

  ipcMain.handle('audio-import:begin', async (_event, token: string) => {
    const file = chosen.get(token)
    if (!file) throw new Error('This file was not chosen to be imported')
    chosen.delete(token)
    // Nothing new starts beside a recording, which cannot be redone: an import can wait, and it ends by transcribing the
    // file, the heaviest work the app does. One already converting goes on: its room on the disk was set aside before.
    if (isRecording()) throw new Error(t('audioImport.whileRecording'))
    await beginImport(file)
  })

  ipcMain.handle('audio-import:part', () => whileImporting((current) => current.nextPart() ?? null))
  ipcMain.handle('audio-import:audio', (_event, samples: unknown) => whileImporting((current) => writeAudio(current, samples)))

  ipcMain.handle('audio-import:finish', () => {
    const id = whileImporting(finishImport)
    requestBackup()
    return id
  })

  ipcMain.handle('audio-import:cancel', () => discardActive('cancelled'))

  app.on('before-quit', () => discardActive('abandoned'))
  app.whenReady().then(removeLeftovers)
}

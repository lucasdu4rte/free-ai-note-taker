import { app, ipcMain } from 'electron'
import fs from 'node:fs'
import { t } from '../../shared/i18n.ts'
import { audioSeconds, canCompress, hasSpareWav, lacksWav, removeWav, wasTranscribed, wavBytes } from '../meetings/meeting-audio.ts'
import { createAudioToCompress, freedByCompressing, isWorthAsking } from '../meetings/audio-to-compress.ts'
import { removeAbandonedConversions, startCompression, startExpansion } from '../meetings/audio-conversion.ts'
import { MEETING_ID, readIfExists } from '../meetings/meeting-files.ts'
import { log } from './log.ts'
import { audioToCompressFile, compressAudioFile, meetingDir, notesDir } from './paths.ts'
import { isRecording } from './recording.ts'
import { isAppClosing } from './windows.ts'
import type { WebContents } from 'electron'
import type { CompressionOutcome, CompressionStatus } from '../../shared/types.ts'
import type { AudioCompression, AudioExpansion } from '../meetings/audio-conversion.ts'

interface ActiveCompression {
  id: string
  conversion: AudioCompression
  startedAt: number
}

interface ActiveExpansion {
  conversion: AudioExpansion
  done: () => void
  failed: (error: Error) => void
}

let compression: ActiveCompression | undefined
const expansions = new Map<string, ActiveExpansion>()
const audioToCompress = createAudioToCompress(audioToCompressFile)
const failedToCompress = new Set<string>()

export const compressingId = () => compression?.id
const compressesAudio = () => readIfExists(compressAudioFile())?.trim() !== 'false'

/** Stops compressing a meeting, or whichever one is being compressed, and leaves its WAV in place. */
export function stopCompressing(id = compression?.id) {
  if (!compression || compression.id !== id) return
  compression.conversion.discard()
  compression = undefined
}

/** Called before a transcription, so that closing the app in the middle of it changes nothing. */
export function compressOnceTranscribed(id: string) {
  if (compressesAudio() && !wasTranscribed(meetingDir(id))) audioToCompress.add([id])
}

function giveUpCompressing(id: string) {
  audioToCompress.remove(id)
  failedToCompress.add(id)
}

function stopCompressingAll() {
  audioToCompress.clear()
  stopCompressing()
}

function currentCompression() {
  if (!compression) throw new Error('No meeting is being compressed')
  return compression
}

function currentExpansion(id: string) {
  const current = expansions.get(id)
  if (!current) throw new Error('This meeting is not being decompressed')
  return current
}

/** Brings back the WAV of a compressed meeting, decoded by the window, for it to be transcribed again. */
export async function restoreWav(id: string, window: WebContents, signal: AbortSignal) {
  if (!lacksWav(meetingDir(id))) return
  signal.throwIfAborted()
  const conversion = startExpansion(meetingDir(id))
  try {
    await new Promise<void>((done, failed) => {
      expansions.set(id, { conversion, done, failed })
      signal.addEventListener('abort', () => failed(signal.reason), { once: true })
      window.send('audio-expansion:wanted', id)
    })
  } finally {
    expansions.delete(id)
    conversion.discard()
  }
}

function meetingsHere() {
  if (!fs.existsSync(notesDir())) return []
  return fs
    .readdirSync(notesDir())
    .filter((name) => MEETING_ID.test(name))
    .sort()
    .reverse()
}

function removeSpareWavs() {
  for (const id of meetingsHere().filter((id) => hasSpareWav(meetingDir(id)))) removeWav(meetingDir(id))
}

function compressible() {
  const allowed = new Set(audioToCompress.ids())
  const ids = meetingsHere().filter((id) => canCompress(meetingDir(id)))
  return { inLine: ids.filter((id) => allowed.has(id)), waiting: ids.filter((id) => !allowed.has(id)) }
}

function compressionStatus(): CompressionStatus {
  const { inLine, waiting } = compressible()
  const bytes = waiting.reduce((total, id) => total + wavBytes(meetingDir(id)), 0)
  const enabled = compressesAudio()
  return {
    enabled,
    inLine: inLine.length,
    waiting: { meetings: waiting.length, freeable: freedByCompressing(bytes) },
    failed: waiting.filter((id) => failedToCompress.has(id)).length,
    offer: enabled && !audioToCompress.wasOfferAnswered() && isWorthAsking(bytes),
  }
}

function startNextCompression() {
  for (const id of compressible().inLine) {
    try {
      compression = { id, conversion: startCompression(meetingDir(id)), startedAt: Date.now() }
      return id
    } catch (error) {
      log.error(`meeting ${id} stays as WAV`, error)
      giveUpCompressing(id)
    }
  }
  return null
}

interface ConversionDependencies {
  meetingsInUse: () => Set<string>
  requestBackup: () => void
}

export function registerAudioConversionIpc({ meetingsInUse, requestBackup }: ConversionDependencies) {
  ipcMain.handle('audio-compression:enabled-set', (_event, enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error(t('error.invalidCompressAudio'))
    if (!enabled) stopCompressingAll()
    fs.writeFileSync(compressAudioFile(), String(enabled))
  })
  ipcMain.handle('audio-compression:status', compressionStatus)
  ipcMain.handle('audio-compression:compress-waiting', () => {
    failedToCompress.clear()
    audioToCompress.answerOffer()
    audioToCompress.add(compressible().waiting)
    return compressionStatus()
  })
  ipcMain.handle('audio-compression:keep-waiting', () => audioToCompress.answerOffer())
  ipcMain.handle('audio-compression:stop', stopCompressingAll)

  // One meeting at a time, and never beside a recording or a transcription, which need the processor more.
  ipcMain.handle('audio-compression:next', () => {
    // A window that was reloaded in the middle of a meeting never comes back for it.
    stopCompressing()
    if (isAppClosing() || isRecording() || meetingsInUse().size) return null
    removeSpareWavs()
    return startNextCompression()
  })

  ipcMain.handle('audio-compression:sound', () => currentCompression().conversion.readSound() ?? null)
  ipcMain.handle('audio-compression:packets', (_event, packets: Uint8Array[]) => currentCompression().conversion.writePackets(packets))
  ipcMain.handle('audio-compression:part', () => currentCompression().conversion.nextPart() ?? null)

  ipcMain.handle('audio-compression:finish', (_event, outcome: CompressionOutcome) => {
    const { id, conversion, startedAt } = currentCompression()
    if (outcome === 'checked') {
      conversion.replaceWav()
      audioToCompress.remove(id)
      log.info(`meeting ${id} compressed duration=${audioSeconds(meetingDir(id)).toFixed(1)}s took=${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
      requestBackup()
    }
    stopCompressing(id)
  })

  ipcMain.handle('audio-compression:failed', (_event, id: string) => {
    if (compression?.id !== id) return false
    stopCompressing(id)
    giveUpCompressing(id)
    return true
  })

  ipcMain.handle('audio-expansion:part', (_event, id: string) => currentExpansion(id).conversion.nextPart() ?? null)
  ipcMain.handle('audio-expansion:audio', (_event, id: string, samples: Float32Array) => currentExpansion(id).conversion.write(samples))
  ipcMain.handle('audio-expansion:finish', (_event, id: string) => {
    const { conversion, done } = currentExpansion(id)
    conversion.finish()
    done()
  })
  ipcMain.on('audio-expansion:failed', (_event, id: string, reason: string) => expansions.get(id)?.failed(new Error(reason)))

  app.on('before-quit', () => stopCompressing())
  app.whenReady().then(() => {
    try {
      removeAbandonedConversions(notesDir())
    } catch (error) {
      log.error('Could not remove what an unfinished audio conversion left behind', error)
    }
  })
}

// Compresses the audio of a meeting and brings it back. The window does the encoding and the decoding, which Chromium
// has and Node does not, so each conversion hands sound out and takes the result in.
import fs from 'node:fs'
import path from 'node:path'
import { openAudioPieces } from '../import/audio-pieces.ts'
import { fileSource } from '../import/byte-source.ts'
import { partsOf } from '../import/piece-parts.ts'
import { oggOpusWriter } from '../processing/ogg-opus.ts'
import { HEADER_BYTES, SAMPLE_RATE, floatToInt16, isMeetingWav, repairWavHeader, wavHeader } from '../processing/wav.ts'
import { audioSeconds } from './meeting-audio.ts'
import { FILES } from './meeting-files.ts'
import type { AudioPiecePart } from '../../shared/types.ts'

const SAMPLE_BYTES = 2
const READ_BYTES = 10 * SAMPLE_RATE * SAMPLE_BYTES
const MAX_DRIFT_SECONDS = 0.1

// Not a meeting id, so the list, the search, the backup and the CLI never see a file half made.
const IN_PROGRESS_PREFIX = '.audio-conversion-'

interface OpenFile {
  fd: number
  close: () => void
}

function open(file: string, flags: string): OpenFile {
  const fd = fs.openSync(file, flags)
  let isOpen = true
  return {
    fd,
    close: () => {
      if (isOpen) fs.closeSync(fd)
      isOpen = false
    },
  }
}

const workFolderIn = (meetingDir: string) => fs.mkdtempSync(path.join(path.dirname(meetingDir), IN_PROGRESS_PREFIX))

function piecesIn(file: OpenFile) {
  return partsOf(openAudioPieces(fileSource(file.fd, fs.fstatSync(file.fd).size)))
}

export interface AudioCompression {
  /** The next stretch of the recording, 16-bit samples, or undefined when it ended. */
  readSound: () => Uint8Array | undefined
  writePackets: (packets: Uint8Array[]) => void
  /** What was written, to be decoded and compared with the recording. Nothing can be written after the first call. */
  nextPart: () => AudioPiecePart | undefined
  /** Puts the compressed file in the meeting and deletes the WAV. Throws, keeping the WAV, when the two differ in length. */
  replaceWav: () => void
  /** Leaves the meeting as it was. Safe to call twice and after `replaceWav`. */
  discard: () => void
}

export function startCompression(meetingDir: string): AudioCompression {
  const wavFile = path.join(meetingDir, FILES.audio)
  const wav = open(wavFile, 'r')
  const wavBytes = fs.fstatSync(wav.fd).size
  if (!isMeetingWav(wav.fd)) {
    wav.close()
    throw new Error('This WAV was not written by the app')
  }
  const workDir = workFolderIn(meetingDir)
  const opusFile = path.join(workDir, FILES.compressedAudio)
  const opus = open(opusFile, 'wx+')
  const samples = Math.floor((wavBytes - HEADER_BYTES) / SAMPLE_BYTES)
  const writer = oggOpusWriter((bytes) => fs.writeSync(opus.fd, bytes), { samples, inputRate: SAMPLE_RATE })
  let readAt = HEADER_BYTES
  let parts: ReturnType<typeof piecesIn> | undefined

  function readSound() {
    const length = Math.min(READ_BYTES, HEADER_BYTES + samples * SAMPLE_BYTES - readAt)
    if (length <= 0) return undefined
    const sound = new Uint8Array(length)
    if (fs.readSync(wav.fd, sound, 0, length, readAt) !== length) throw new Error('The recording ended before its size')
    readAt += length
    return sound
  }

  function nextPart() {
    if (!writer.isComplete()) throw new Error('The compressed audio is missing its end')
    parts ??= piecesIn(opus)
    return parts()
  }

  function discard() {
    wav.close()
    opus.close()
    fs.rmSync(workDir, { recursive: true, force: true })
  }

  function assertSameLength() {
    const drift = Math.abs(audioSeconds(workDir) - samples / SAMPLE_RATE)
    if (!writer.isComplete() || drift > MAX_DRIFT_SECONDS) throw new Error(`The compressed audio is ${drift.toFixed(2)}s off`)
    if (fs.statSync(wavFile).size !== wavBytes) throw new Error('The recording changed while it was compressed')
  }

  function replaceWav() {
    assertSameLength()
    // On disk for good before the only other copy goes away.
    fs.fsyncSync(opus.fd)
    opus.close()
    wav.close()
    fs.renameSync(opusFile, path.join(meetingDir, FILES.compressedAudio))
    discard()
    fs.rmSync(wavFile, { force: true })
  }

  return { readSound, writePackets: (packets) => packets.forEach(writer.add), nextPart, replaceWav, discard }
}

export interface AudioExpansion {
  nextPart: () => AudioPiecePart | undefined
  /** Decoded audio: 16 kHz mono samples from -1 to 1. */
  write: (samples: Float32Array) => void
  /** Puts the WAV in the meeting, beside the compressed file it came from. */
  finish: () => void
  /** Leaves the meeting as it was. Safe to call twice and after `finish`. */
  discard: () => void
}

export function startExpansion(meetingDir: string): AudioExpansion {
  const opus = open(path.join(meetingDir, FILES.compressedAudio), 'r')
  const workDir = workFolderIn(meetingDir)
  const wavFile = path.join(workDir, FILES.audio)
  const wav = open(wavFile, 'wx')

  function discard() {
    opus.close()
    wav.close()
    fs.rmSync(workDir, { recursive: true, force: true })
  }

  function finish() {
    wav.close()
    repairWavHeader(wavFile)
    fs.renameSync(wavFile, path.join(meetingDir, FILES.audio))
    discard()
  }

  try {
    fs.writeSync(wav.fd, wavHeader(0))
    return { nextPart: piecesIn(opus), write: (samples) => fs.writeSync(wav.fd, floatToInt16(samples)), finish, discard }
  } catch (error) {
    discard()
    throw error
  }
}

/** Removes what a conversion left behind when the app closed or crashed in the middle of it. */
export function removeAbandonedConversions(notesDir: string) {
  if (!fs.existsSync(notesDir)) return
  for (const name of fs.readdirSync(notesDir)) {
    if (name.startsWith(IN_PROGRESS_PREFIX)) fs.rmSync(path.join(notesDir, name), { recursive: true, force: true })
  }
}

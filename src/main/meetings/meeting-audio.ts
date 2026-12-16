// A meeting is recorded as WAV, which the transcription needs, and kept as Opus, a tenth of the size. The Opus file only
// gets its name after it was checked, so when both are there the WAV is the one to spare.
import fs from 'node:fs'
import path from 'node:path'
import { fileSource } from '../import/byte-source.ts'
import { oggSeconds } from '../import/ogg-pieces.ts'
import { wavSeconds } from '../processing/wav.ts'
import { FILES } from './meeting-files.ts'

const has = (meetingDir: string, name: string) => fs.existsSync(path.join(meetingDir, name))

export const isAudioFile = (name: string) => name === FILES.audio || name === FILES.compressedAudio
export const isCompressed = (meetingDir: string) => has(meetingDir, FILES.compressedAudio)

/** The file to play, or undefined when the meeting has no audio. */
export function meetingAudio(meetingDir: string) {
  const name = [FILES.compressedAudio, FILES.audio].find((name) => has(meetingDir, name))
  return name && path.join(meetingDir, name)
}

function opusSeconds(file: string) {
  const fd = fs.openSync(file, 'r')
  try {
    return oggSeconds(fileSource(fd, fs.fstatSync(fd).size)) ?? 0
  } finally {
    fs.closeSync(fd)
  }
}

export function audioSeconds(meetingDir: string) {
  const audio = meetingAudio(meetingDir)
  if (!audio) return 0
  return path.basename(audio) === FILES.audio ? wavSeconds(audio) : opusSeconds(audio)
}

/** Transcribing again needs the WAV that compressing removed. */
export const lacksWav = (meetingDir: string) => isCompressed(meetingDir) && !has(meetingDir, FILES.audio)

/** A WAV left beside its Opus file: brought back for a transcription, or not deleted when the meeting was compressed. */
export const hasSpareWav = (meetingDir: string) => isCompressed(meetingDir) && has(meetingDir, FILES.audio)

export const removeWav = (meetingDir: string) => fs.rmSync(path.join(meetingDir, FILES.audio), { force: true })

export const wasTranscribed = (meetingDir: string) => has(meetingDir, FILES.rawTranscript)

/** Only a transcribed meeting is compressed, so the first transcription always hears the original recording. */
export const canCompress = (meetingDir: string) => has(meetingDir, FILES.audio) && wasTranscribed(meetingDir) && !isCompressed(meetingDir)

export const wavBytes = (meetingDir: string) => fs.statSync(path.join(meetingDir, FILES.audio)).size

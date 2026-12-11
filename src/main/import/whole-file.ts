import { MAX_READ_BYTES } from './byte-source.ts'
import { AudioImportError } from './pieces.ts'
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

export interface Sound {
  seconds: number
  rate: number
  channels: number
}

const FLOAT_BYTES = 4
/**
 * Chromium decodes a whole file into memory at the file's own quality, twice over while it works. This much sound
 * (about 11 minutes of stereo at 48 kHz) keeps that near 600 MB.
 */
export const WHOLE_FILE_MAX_DECODED_BYTES = 256 * 1024 * 1024
export const WHOLE_FILE_MAX_BYTES = MAX_READ_BYTES

const decodedBytesPerSecond = ({ rate, channels }: Sound) => rate * channels * FLOAT_BYTES

/** A file that cannot be cut into pieces, handed over in one go when it is short enough to be decoded at once. */
export function wholeFile(source: ByteSource, kind: string, sound: Sound): PieceReader {
  if (!sound.seconds || !sound.rate || !sound.channels) throw new AudioImportError('unsupported')
  const minutesThatFit = Math.floor(WHOLE_FILE_MAX_DECODED_BYTES / decodedBytesPerSecond(sound) / 60)
  if (sound.seconds * decodedBytesPerSecond(sound) > WHOLE_FILE_MAX_DECODED_BYTES || source.size > WHOLE_FILE_MAX_BYTES) throw new AudioImportError('too-long-for-format', minutesThatFit)
  let handedOut = false

  function next() {
    if (handedOut) return undefined
    handedOut = true
    return { bytes: source.read(0, source.size) }
  }

  return { kind, seconds: sound.seconds, next, progress: () => (handedOut ? 1 : 0) }
}

const FLAC_STREAM_INFO_AT = 8
const FLAC_STREAM_INFO_BYTES = 34

export function flacPieces(source: ByteSource): PieceReader {
  const info = source.read(FLAC_STREAM_INFO_AT, FLAC_STREAM_INFO_BYTES)
  if (info.length < FLAC_STREAM_INFO_BYTES) throw new AudioImportError('unsupported')
  const rate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4)
  const channels = ((info[12] >> 1) & 7) + 1
  const samples = (info[13] & 0x0f) * 2 ** 32 + info.readUInt32BE(14)
  return wholeFile(source, 'flac', { seconds: rate ? samples / rate : 0, rate, channels })
}

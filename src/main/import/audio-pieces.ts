import { adtsFrameAt, findFrame, framedPieces, mp3FrameAt } from './framed-pieces.ts'
import { matroskaPieces } from './matroska-pieces.ts'
import { mp4Pieces } from './mp4-pieces.ts'
import { oggPieces } from './ogg-pieces.ts'
import { AudioImportError, PIECE_SECONDS, unsupported } from './pieces.ts'
import { wavPieces } from './wav-pieces.ts'
import { flacPieces } from './whole-file.ts'
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

const ID3_HEAD_BYTES = 10
const ID3_HAS_FOOTER = 0x10
// Some files open with a little junk before the first frame.
const FRAME_SEARCH_BYTES = 64 * 1024
const MP4_FIRST_BOXES = ['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide']

/** Where the sound starts in a file that may open with an ID3 tag (title, artist, cover picture). */
function afterId3(source: ByteSource) {
  const head = source.read(0, ID3_HEAD_BYTES)
  if (head.length < ID3_HEAD_BYTES || head.toString('latin1', 0, 3) !== 'ID3') return 0
  const size = head.subarray(6).reduce((value, byte) => (value << 7) | (byte & 0x7f), 0)
  return ID3_HEAD_BYTES + size + (head[5] & ID3_HAS_FOOTER ? ID3_HEAD_BYTES : 0)
}

function framed(source: ByteSource, pieceSeconds: number) {
  const from = afterId3(source)
  const until = from + FRAME_SEARCH_BYTES
  const mp3 = findFrame(source, mp3FrameAt, from, until)
  const aac = findFrame(source, adtsFrameAt, from, until)
  // An AAC header also passes for the start of an MP3 one, so whichever comes first in the file wins and AAC wins a tie.
  if (aac !== undefined && (mp3 === undefined || aac <= mp3)) return framedPieces(source, 'aac', adtsFrameAt, aac, pieceSeconds)
  if (mp3 !== undefined) return framedPieces(source, 'mp3', mp3FrameAt, mp3, pieceSeconds)
  throw unsupported()
}

function readerFor(source: ByteSource, pieceSeconds: number) {
  const head = source.read(0, 12)
  const magic = head.toString('latin1', 0, 4)
  if (magic === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') return wavPieces(source, pieceSeconds)
  if (magic === 'OggS') return oggPieces(source, pieceSeconds)
  if (magic === 'fLaC') return flacPieces(source)
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return matroskaPieces(source, pieceSeconds)
  if (MP4_FIRST_BOXES.includes(head.toString('latin1', 4, 8))) return mp4Pieces(source, pieceSeconds)
  return framed(source, pieceSeconds)
}

/**
 * Reads an audio or video file as pieces Chromium can decode one at a time. Throws an AudioImportError when the file
 * is not one of the kinds Chromium decodes (WAV, MP3, AAC, MP4/M4A/MOV, Ogg, WebM/MKV, FLAC), has no sound or is damaged.
 */
export function openAudioPieces(source: ByteSource, pieceSeconds = PIECE_SECONDS): PieceReader {
  try {
    const reader = readerFor(source, pieceSeconds)
    return { ...reader, next: () => readingDamage(reader.next) }
  } catch (error) {
    throw asImportError(error)
  }
}

// A file cut short or damaged makes the readers look past its end, which Node reports as a RangeError.
const asImportError = (error: unknown) => (error instanceof AudioImportError ? error : unsupported())

function readingDamage<Result>(read: () => Result) {
  try {
    return read()
  } catch (error) {
    throw asImportError(error)
  }
}

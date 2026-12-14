import type { AudioPiecePart } from '../../shared/types.ts'
import type { AudioPiece, PieceReader } from './pieces.ts'

/** The most that crosses to the window in one message. A minute of studio-quality WAV is ten times this. */
export const PART_BYTES = 4 * 1024 * 1024

/** Hands out the pieces of a file in parts small enough for one message each. Answers undefined when the file ended. */
export function partsOf(reader: PieceReader, partBytes = PART_BYTES) {
  let piece: AudioPiece | undefined
  let sent = 0

  return function nextPart(): AudioPiecePart | undefined {
    piece ??= reader.next()
    if (!piece) return undefined
    // A copy, because a message carries the whole memory block a view looks into, not only the stretch it shows.
    const bytes = new Uint8Array(piece.bytes.subarray(sent, sent + partBytes))
    sent += bytes.length
    if (sent < piece.bytes.length) return { bytes, last: false, progress: reader.progress() }
    const { keepSeconds } = piece
    piece = undefined
    sent = 0
    return { bytes, last: true, keepSeconds, progress: reader.progress() }
  }
}

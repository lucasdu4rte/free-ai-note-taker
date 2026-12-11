import { unsupported } from './pieces.ts'
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

const CHUNK_HEAD_BYTES = 8
const FORMAT_FIELDS_BYTES = 16
const BYTE_RATE_AT = CHUNK_HEAD_BYTES + 8
const BLOCK_ALIGN_AT = CHUNK_HEAD_BYTES + 12

interface WavLayout {
  /** The whole `fmt ` chunk, repeated at the top of every piece. */
  format: Buffer
  dataStart: number
  dataEnd: number
}

function layoutOf(source: ByteSource): WavLayout {
  let format: Buffer | undefined
  for (let offset = 12; offset + CHUNK_HEAD_BYTES <= source.size; ) {
    const head = source.read(offset, CHUNK_HEAD_BYTES)
    const id = head.toString('latin1', 0, 4)
    const size = head.readUInt32LE(4)
    const start = offset + CHUNK_HEAD_BYTES
    if (id === 'fmt ') format = Buffer.from(source.read(offset, CHUNK_HEAD_BYTES + size))
    // A recorder that was cut short leaves the size as 0 or as "unknown": the sound then goes to the end of the file.
    if (id === 'data' && format) return { format, dataStart: start, dataEnd: size && start + size <= source.size ? start + size : source.size }
    offset = start + size + (size % 2)
  }
  throw unsupported()
}

function header(format: Buffer, dataBytes: number) {
  const top = Buffer.alloc(12)
  top.write('RIFF', 0, 'latin1')
  top.writeUInt32LE(4 + format.length + CHUNK_HEAD_BYTES + dataBytes, 4)
  top.write('WAVE', 8, 'latin1')
  const dataHead = Buffer.alloc(CHUNK_HEAD_BYTES)
  dataHead.write('data', 0, 'latin1')
  dataHead.writeUInt32LE(dataBytes, 4)
  return [top, format, dataHead]
}

// A minute of studio sound (96 kHz, 24 bits, stereo). Surround or higher rates get shorter pieces, not larger ones.
const MAX_PIECE_BYTES = 32 * 1024 * 1024

/** A WAV file cut into shorter WAV files, each with the same format as the original. */
export function wavPieces(source: ByteSource, pieceSeconds: number): PieceReader {
  const { format, dataStart, dataEnd } = layoutOf(source)
  if (format.length < CHUNK_HEAD_BYTES + FORMAT_FIELDS_BYTES) throw unsupported()
  const byteRate = format.readUInt32LE(BYTE_RATE_AT)
  const blockBytes = format.readUInt16LE(BLOCK_ALIGN_AT)
  if (!byteRate || !blockBytes) throw unsupported()
  const pieceBytes = Math.max(1, Math.floor(Math.min(pieceSeconds * byteRate, MAX_PIECE_BYTES) / blockBytes)) * blockBytes
  let offset = dataStart

  function next() {
    const bytes = source.read(offset, Math.min(pieceBytes, dataEnd - offset))
    if (!bytes.length) return undefined
    offset += bytes.length
    return { bytes: Buffer.concat([...header(format, bytes.length), bytes]) }
  }

  return { kind: 'wav', seconds: (dataEnd - dataStart) / byteRate, next, progress: () => (offset - dataStart) / Math.max(1, dataEnd - dataStart) }
}

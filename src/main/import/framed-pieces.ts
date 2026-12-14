// MP3 and raw AAC files are a row of frames, each saying its own size, so they can be cut between any two frames.
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

export interface Frame {
  bytes: number
  seconds: number
}

export type FrameAt = (source: ByteSource, offset: number) => Frame | undefined

const HEADER_BYTES = 4
// A frame leans on the ones before it: MP3 keeps part of its data in earlier frames, AAC overlaps each frame with the previous one.
const WARM_UP_FRAMES = 12

const MPEG1 = 3
const LAYER_1 = 1
const LAYER_3 = 3
// Bit rates in kbps by layer, for MPEG-1 and for MPEG-2 and 2.5, whose layers II and III share one table.
const MPEG1_KBPS: Record<number, number[]> = {
  1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
}
const MPEG2_KBPS: Record<number, number[]> = {
  1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
const MP3_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

export const mp3FrameAt: FrameAt = (source, offset) => {
  const head = source.read(offset, HEADER_BYTES)
  if (head.length < HEADER_BYTES || head[0] !== 0xff || (head[1] & 0xe0) !== 0xe0) return undefined
  const version = (head[1] >> 3) & 3
  const layer = 4 - ((head[1] >> 1) & 3)
  const rate = MP3_RATES[version]?.[(head[2] >> 2) & 3]
  const kbps = (version === MPEG1 ? MPEG1_KBPS[layer] : MPEG2_KBPS[Math.min(layer, 2)])?.[head[2] >> 4]
  if (!rate || !kbps) return undefined
  const padding = (head[2] >> 1) & 1
  if (layer === LAYER_1) return { bytes: (Math.floor((12000 * kbps) / rate) + padding) * 4, seconds: 384 / rate }
  const halfFrames = layer === LAYER_3 && version !== MPEG1
  return { bytes: Math.floor(((halfFrames ? 72000 : 144000) * kbps) / rate) + padding, seconds: (halfFrames ? 576 : 1152) / rate }
}

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]
const ADTS_HEADER_BYTES = 7
const AAC_FRAME_SAMPLES = 1024

export const adtsFrameAt: FrameAt = (source, offset) => {
  const head = source.read(offset, ADTS_HEADER_BYTES)
  if (head.length < ADTS_HEADER_BYTES || head[0] !== 0xff || (head[1] & 0xf6) !== 0xf0) return undefined
  const rate = AAC_RATES[(head[2] >> 2) & 15]
  const bytes = ((head[3] & 3) << 11) | (head[4] << 3) | (head[5] >> 5)
  if (!rate || bytes < ADTS_HEADER_BYTES) return undefined
  return { bytes, seconds: (((head[6] & 3) + 1) * AAC_FRAME_SAMPLES) / rate }
}

/** The first place from `from` on where a frame is followed by another frame, or by the end of the file. */
export function findFrame(source: ByteSource, frameAt: FrameAt, from: number, until = source.size) {
  for (let offset = from; offset < until; offset++) {
    const frame = frameAt(source, offset)
    if (!frame) continue
    const end = offset + frame.bytes
    if (end === source.size || (end < source.size && frameAt(source, end))) return offset
  }
  return undefined
}

export function framedPieces(source: ByteSource, kind: string, frameAt: FrameAt, firstFrame: number, pieceSeconds: number): PieceReader {
  const warmUp: number[] = []
  let offset = firstFrame

  // What is between two frames (a tag, a damaged stretch) is skipped.
  function frameFrom(from: number) {
    const at = frameAt(source, from) ? from : findFrame(source, frameAt, from)
    const frame = at === undefined ? undefined : frameAt(source, at)
    return frame && at !== undefined && at + frame.bytes <= source.size ? { at, ...frame } : undefined
  }

  function next() {
    const readFrom = warmUp[0] ?? offset
    const warmed = warmUp.length > 0
    let seconds = 0
    while (seconds < pieceSeconds) {
      const frame = frameFrom(offset)
      if (!frame) break
      warmUp.push(frame.at)
      if (warmUp.length > WARM_UP_FRAMES) warmUp.shift()
      offset = frame.at + frame.bytes
      seconds += frame.seconds
    }
    if (!seconds) {
      offset = source.size
      return undefined
    }
    return { bytes: source.read(readFrom, offset - readFrom), keepSeconds: warmed ? seconds : undefined }
  }

  // These files do not say how long they are, and the answer decides whether the import may start at all.
  function soundSeconds() {
    let seconds = 0
    for (let frame = frameFrom(firstFrame); frame; frame = frameFrom(frame.at + frame.bytes)) seconds += frame.seconds
    return seconds
  }

  return { kind, seconds: soundSeconds(), next, progress: () => offset / Math.max(1, source.size) }
}

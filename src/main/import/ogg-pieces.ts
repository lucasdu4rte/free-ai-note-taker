// An Ogg file (Opus or Vorbis: voice messages, .ogg, .opus) is a row of pages. A piece is the pages that describe
// the sound, from the top of the file, followed by a run of pages from anywhere in it.
import { AudioImportError, remember, unsupported, warmStart } from './pieces.ts'
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

interface Page {
  bytes: number
  /** How many samples had been played when this page ends, or undefined when no packet ends in it. */
  position: number | undefined
  serial: number
  continuesPacket: boolean
  startsStream: boolean
  packetsEnded: number
  payloadAt: number
}

const PAGE_HEAD_BYTES = 27
const CONTINUES_PACKET = 1
const STARTS_STREAM = 2
const FULL_SEGMENT = 255
const MAX_HEADER_BYTES = 16 * 1024 * 1024
const OPUS_RATE = 48000
const WARM_UP_SECONDS = 0.5

function pageAt(source: ByteSource, offset: number): Page | undefined {
  const head = source.read(offset, PAGE_HEAD_BYTES)
  if (head.length < PAGE_HEAD_BYTES || head.toString('latin1', 0, 4) !== 'OggS') return undefined
  const segments = source.read(offset + PAGE_HEAD_BYTES, head[26])
  const position = head.readBigInt64LE(6)
  return {
    bytes: PAGE_HEAD_BYTES + segments.length + segments.reduce((total, size) => total + size, 0),
    position: position < 0n ? undefined : Number(position),
    serial: head.readUInt32LE(14),
    continuesPacket: (head[5] & CONTINUES_PACKET) !== 0,
    startsStream: (head[5] & STARTS_STREAM) !== 0,
    packetsEnded: segments.filter((size) => size < FULL_SEGMENT).length,
    payloadAt: offset + PAGE_HEAD_BYTES + segments.length,
  }
}

/** The pace of the positions written in the pages and how many packets describe the sound before it starts. */
function codecOf(source: ByteSource, first: Page) {
  const start = source.read(first.payloadAt, 16)
  if (start.toString('latin1', 0, 8) === 'OpusHead') return { rate: OPUS_RATE, headerPackets: 2 }
  if (start.toString('latin1', 0, 7) === '\x01vorbis' && start.length === 16) return { rate: start.readUInt32LE(12), headerPackets: 3 }
  return undefined
}

// A page is never larger than 65 307 bytes, so the last one starts within this much of the end.
const TAIL_BYTES = 128 * 1024

/** The position written in the last page of the stream: how many samples the whole file plays. */
function lastPosition(source: ByteSource, serial: number) {
  const from = Math.max(0, source.size - TAIL_BYTES)
  const tail = source.read(from, TAIL_BYTES)
  for (let at = tail.lastIndexOf('OggS'); at >= 0; at = at ? tail.lastIndexOf('OggS', at - 1) : -1) {
    const page = pageAt(source, from + at)
    if (page?.serial === serial && page.position !== undefined) return page.position
  }
  return undefined
}

const PRE_SKIP_AT = 10

/** How long an Ogg Opus file plays, without reading more than its two ends. */
export function oggSeconds(source: ByteSource) {
  const first = pageAt(source, 0)
  if (!first || codecOf(source, first)?.rate !== OPUS_RATE) return undefined
  const preSkip = source.read(first.payloadAt + PRE_SKIP_AT, 2).readUInt16LE(0)
  const position = lastPosition(source, first.serial)
  return position === undefined ? undefined : Math.max(0, position - preSkip) / OPUS_RATE
}

export function oggPieces(source: ByteSource, pieceSeconds: number): PieceReader {
  const first = pageAt(source, 0)
  const codec = first && codecOf(source, first)
  if (!first || !codec?.rate) throw unsupported()
  const { rate } = codec

  let offset = 0
  for (let packets = 0; packets < codec.headerPackets; ) {
    const page = pageAt(source, offset)
    // A second stream beside the first one is a video, which Chromium no longer plays from an Ogg file.
    if (!page || page.serial !== first.serial || offset > MAX_HEADER_BYTES) throw unsupported()
    packets += page.packetsEnded
    offset += page.bytes
  }
  const header = source.read(0, offset)
  const samples = lastPosition(source, first.serial)
  const recent: { offset: number; time: number }[] = []
  let played = 0

  function next() {
    const start = { offset, time: played }
    const from = warmStart(recent, start.time, WARM_UP_SECONDS) ?? start
    for (let page = pageAt(source, offset); page; page = pageAt(source, offset)) {
      if (page.startsStream) throw new AudioImportError('unsupported')
      const enough = played - start.time >= pieceSeconds
      if (enough && !page.continuesPacket) break
      if (!page.continuesPacket) remember(recent, { offset, time: played })
      offset += page.bytes
      if (page.position !== undefined) played = Math.max(played, page.position / rate)
    }
    if (offset === start.offset) {
      offset = source.size
      return undefined
    }
    const pages = source.read(from.offset, offset - from.offset)
    return { bytes: Buffer.concat([header, pages]), keepSeconds: from.offset < start.offset ? played - start.time : undefined }
  }

  return { kind: 'ogg', seconds: samples === undefined ? undefined : samples / rate, next, progress: () => offset / Math.max(1, source.size) }
}

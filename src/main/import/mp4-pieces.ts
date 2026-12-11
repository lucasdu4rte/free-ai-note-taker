// MP4, M4A and MOV keep the sound in frames scattered through the file, with tables at one end saying where each is.
// A piece is a run of those AAC frames, each given the small ADTS header that makes it readable outside the file.
import { MAX_READ_BYTES, bufferSource } from './byte-source.ts'
import { AudioImportError, unsupported } from './pieces.ts'
import { wholeFile } from './whole-file.ts'
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

interface Box {
  type: string
  start: number
  end: number
}

interface Sample {
  offset: number
  bytes: number
  seconds: number
}

interface AacConfig {
  profile: number
  rateIndex: number
  channels: number
}

const MAX_TABLES_BYTES = MAX_READ_BYTES
const ADTS_HEADER_BYTES = 7
const MAX_ADTS_FRAME_BYTES = 0x1fff
// Each AAC frame overlaps the one before it, so the decoder needs a few frames before what it gives is right.
const WARM_UP_FRAMES = 4
const AAC_OBJECT_TYPES = [0x40, 0x66, 0x67, 0x68]
const SBR = 5
const PARAMETRIC_STEREO = 29
const EXPLICIT_RATE = 15
const FLAGS_MASK = 0xffffff
const FRAGMENT_HAS_BASE_OFFSET = 0x1
const FRAGMENT_HAS_DESCRIPTION = 0x2
const FRAGMENT_HAS_USUAL_TICKS = 0x8
const RUN_HAS_DATA_OFFSET = 0x1
const RUN_HAS_FIRST_FLAGS = 0x4
const RUN_HAS_TICKS = 0x100
const RUN_FIELDS_OF_EACH_SAMPLE = [RUN_HAS_TICKS, 0x200, 0x400, 0x800]

function* boxes(source: ByteSource, from: number, to: number): Generator<Box> {
  for (let offset = from; offset + 8 <= to; ) {
    const head = source.read(offset, 16)
    const shortSize = head.readUInt32BE(0)
    const large = shortSize === 1 && head.length === 16
    const size = large ? Number(head.readBigUInt64BE(8)) : shortSize || to - offset
    const start = offset + (large ? 16 : 8)
    if (size < start - offset || offset + size > to) return
    yield { type: head.toString('latin1', 4, 8), start, end: offset + size }
    offset += size
  }
}

function child(source: ByteSource, parent: Box, ...path: string[]): Box | undefined {
  let found: Box | undefined = parent
  for (const type of path) {
    const inside: Box = found
    found = [...boxes(source, inside.start, inside.end)].find((box) => box.type === type)
    if (!found) return undefined
  }
  return found
}

const children = (source: ByteSource, parent: Box, type: string) => [...boxes(source, parent.start, parent.end)].filter((box) => box.type === type)

const bytesOf = (source: ByteSource, box: Box) => source.read(box.start, box.end - box.start)

// Each descriptor inside `esds` is a tag, a size written 7 bits at a time, and its content.
function descriptor(bytes: Buffer, at: number) {
  let cursor = at + 1
  let size = 0
  for (let more = true; more && cursor < bytes.length; cursor++) {
    size = (size << 7) | (bytes[cursor] & 0x7f)
    more = (bytes[cursor] & 0x80) !== 0
  }
  return { tag: bytes[at], start: cursor, end: cursor + size }
}

function bitReader(bytes: Buffer) {
  let position = 0
  return (count: number) => {
    let value = 0
    for (let i = 0; i < count; i++, position++) value = (value << 1) | (((bytes[position >> 3] ?? 0) >> (7 - (position & 7))) & 1)
    return value
  }
}

function aacConfig(esds: Buffer): AacConfig | undefined {
  const stream = descriptor(esds, 4)
  const flags = esds[stream.start + 2] ?? 0
  const decoder = descriptor(esds, stream.start + 3 + (flags & 0x80 ? 2 : 0) + (flags & 0x40 ? 1 + (esds[stream.start + 3] ?? 0) : 0) + (flags & 0x20 ? 2 : 0))
  if (stream.tag !== 3 || decoder.tag !== 4 || !AAC_OBJECT_TYPES.includes(esds[decoder.start])) return undefined
  const specific = descriptor(esds, decoder.start + 13)
  if (specific.tag !== 5) return undefined
  const bits = bitReader(esds.subarray(specific.start, specific.end))
  let objectType = bits(5)
  const rateIndex = bits(4)
  if (rateIndex === EXPLICIT_RATE) return undefined
  const channels = bits(4)
  // A file that says it carries the high-efficiency extension names the plain AAC under it right after.
  if (objectType === SBR || objectType === PARAMETRIC_STEREO) {
    if (bits(4) === EXPLICIT_RATE) return undefined
    objectType = bits(5)
  }
  if (objectType < 1 || objectType > 4 || channels < 1 || channels > 7) return undefined
  return { profile: objectType - 1, rateIndex, channels }
}

function adtsHeader({ profile, rateIndex, channels }: AacConfig, frameBytes: number) {
  const size = frameBytes + ADTS_HEADER_BYTES
  return [0xff, 0xf1, (profile << 6) | (rateIndex << 2) | (channels >> 2), ((channels & 3) << 6) | (size >> 11), (size >> 3) & 0xff, ((size & 7) << 5) | 0x1f, 0xfc]
}

const SOUND_ENTRY_BYTES = 36
const QUICKTIME_EXTRA_BYTES = [0, 16, 36]

// QuickTime's older sound descriptions are longer, may keep `esds` one level down inside `wave`, and in their
// second version say the real rate and channels in the longer part.
function soundDescription(tables: ByteSource, stsd: Box) {
  const entryAt = stsd.start + 8
  const entry = tables.read(entryAt, SOUND_ENTRY_BYTES)
  if (entry.length < SOUND_ENTRY_BYTES) return undefined
  const quickTimeVersion = entry.readUInt16BE(16)
  const inside: Box = { type: entry.toString('latin1', 4, 8), start: entryAt + SOUND_ENTRY_BYTES + (QUICKTIME_EXTRA_BYTES[quickTimeVersion] ?? 0), end: entryAt + entry.readUInt32BE(0) }
  const esds = child(tables, inside, 'esds') ?? child(tables, inside, 'wave', 'esds')
  const sound = { format: inside.type, esds: esds && bytesOf(tables, esds) }
  if (quickTimeVersion !== 2) return { ...sound, channels: entry.readUInt16BE(24), rate: entry.readUInt32BE(32) >>> 16 }
  const longer = tables.read(entryAt + SOUND_ENTRY_BYTES, 16)
  return { ...sound, channels: longer.readUInt32BE(12), rate: longer.readDoubleBE(4) }
}

/** Where each entry of a table starts: a table is a version, a count and then entries of one size. */
function entries(table: Buffer, entryBytes: number, firstAt = 8) {
  const count = Math.min(table.readUInt32BE(firstAt - 4), Math.floor((table.length - firstAt) / entryBytes))
  return Array.from({ length: count }, (_, index) => firstAt + index * entryBytes)
}

function chunkOffsets(tables: ByteSource, stbl: Box) {
  const stco = child(tables, stbl, 'stco')
  const co64 = child(tables, stbl, 'co64')
  const table = bytesOf(tables, stco ?? co64 ?? { type: '', start: 0, end: 0 })
  if (stco) return entries(table, 4).map((at) => table.readUInt32BE(at))
  if (co64) return entries(table, 8).map((at) => Number(table.readBigUInt64BE(at)))
  return []
}

/** Walks a table of runs ("the next `count` items have this `value`") one item at a time. */
function runWalker(runs: { count: number; value: number }[]) {
  let run = 0
  let used = 0
  return () => {
    while (used >= (runs[run]?.count ?? Infinity) && run < runs.length - 1) {
      run++
      used = 0
    }
    used++
    return runs[run]?.value ?? 0
  }
}

function trackSeconds(tables: ByteSource, stbl: Box, timescale: number) {
  const stts = child(tables, stbl, 'stts')
  if (!stts) return 0
  const times = bytesOf(tables, stts)
  return entries(times, 8).reduce((ticks, at) => ticks + times.readUInt32BE(at) * times.readUInt32BE(at + 4), 0) / timescale
}

function* samplesOf(tables: ByteSource, stbl: Box, timescale: number): Generator<Sample> {
  const [stsz, stsc, stts] = ['stsz', 'stsc', 'stts'].map((type) => child(tables, stbl, type))
  if (!stsz || !stsc || !stts) return
  const sizes = bytesOf(tables, stsz)
  const sameSize = sizes.readUInt32BE(4)
  const sampleCount = sizes.readUInt32BE(8)
  const toChunk = bytesOf(tables, stsc)
  const chunkRuns = entries(toChunk, 12).map((at) => ({ firstChunk: toChunk.readUInt32BE(at), samples: toChunk.readUInt32BE(at + 4) }))
  const times = bytesOf(tables, stts)
  const ticksOfNext = runWalker(entries(times, 8).map((at) => ({ count: times.readUInt32BE(at), value: times.readUInt32BE(at + 4) })))
  let index = 0
  let chunkRun = 0
  for (const [chunk, chunkOffset] of chunkOffsets(tables, stbl).entries()) {
    // Chunks are numbered from 1 in the file.
    while (chunkRun < chunkRuns.length - 1 && chunkRuns[chunkRun + 1].firstChunk <= chunk + 1) chunkRun++
    let offset = chunkOffset
    for (let i = 0; i < (chunkRuns[chunkRun]?.samples ?? 0) && index < sampleCount; i++, index++) {
      const bytes = sameSize || sizes.readUInt32BE(12 + index * 4)
      yield { offset, bytes, seconds: ticksOfNext() / timescale }
      offset += bytes
    }
  }
}

function soundTrack(tables: ByteSource, moov: Box) {
  for (const trak of children(tables, moov, 'trak')) {
    const handler = child(tables, trak, 'mdia', 'hdlr')
    const mdhd = child(tables, trak, 'mdia', 'mdhd')
    const stbl = child(tables, trak, 'mdia', 'minf', 'stbl')
    const stsd = stbl && child(tables, stbl, 'stsd')
    const tkhd = child(tables, trak, 'tkhd')
    if (!handler || !mdhd || !stbl || !stsd || !tkhd || tables.read(handler.start + 8, 4).toString('latin1') !== 'soun') continue
    const longTimes = tables.read(mdhd.start, 1)[0] === 1
    const timescale = tables.read(mdhd.start + (longTimes ? 20 : 12), 4).readUInt32BE(0)
    const description = soundDescription(tables, stsd)
    const id = tables.read(tkhd.start + (tables.read(tkhd.start, 1)[0] === 1 ? 20 : 12), 4).readUInt32BE(0)
    if (timescale && description) return { id, stbl, timescale, description }
  }
  return undefined
}

function ticksInRun(run: Buffer, usualTicks: number) {
  const flags = run.readUInt32BE(0) & FLAGS_MASK
  const samples = run.readUInt32BE(4)
  if (!(flags & RUN_HAS_TICKS)) return samples * usualTicks
  const first = 8 + (flags & RUN_HAS_DATA_OFFSET ? 4 : 0) + (flags & RUN_HAS_FIRST_FLAGS ? 4 : 0)
  const step = 4 * RUN_FIELDS_OF_EACH_SAMPLE.filter((field) => flags & field).length
  let ticks = 0
  for (let at = first, sample = 0; sample < samples && at + 4 <= run.length; sample++, at += step) ticks += run.readUInt32BE(at)
  return ticks
}

function ticksInFragment(source: ByteSource, fragment: Box, trackId: number, usualTicks: number) {
  let ticks = 0
  for (const traf of children(source, fragment, 'traf')) {
    const tfhd = child(source, traf, 'tfhd')
    const head = tfhd && bytesOf(source, tfhd)
    if (!head || head.length < 8 || head.readUInt32BE(4) !== trackId) continue
    const flags = head.readUInt32BE(0) & FLAGS_MASK
    const ticksAt = 8 + (flags & FRAGMENT_HAS_BASE_OFFSET ? 8 : 0) + (flags & FRAGMENT_HAS_DESCRIPTION ? 4 : 0)
    const ticksOfEach = flags & FRAGMENT_HAS_USUAL_TICKS ? head.readUInt32BE(ticksAt) : usualTicks
    for (const trun of children(source, traf, 'trun')) ticks += ticksInRun(bytesOf(source, trun), ticksOfEach)
  }
  return ticks
}

// What a browser records has no sample tables and no length in its header: the length is the sum of its fragments.
function secondsInFragments(source: ByteSource, tables: ByteSource, moov: Box, track: { id: number; timescale: number }) {
  const mvex = child(tables, moov, 'mvex')
  if (!mvex) return 0
  const usual = children(tables, mvex, 'trex')
    .map((trex) => bytesOf(tables, trex))
    .find((trex) => trex.length >= 16 && trex.readUInt32BE(4) === track.id)
  const usualTicks = usual?.readUInt32BE(12) ?? 0
  let ticks = 0
  for (const box of boxes(source, 0, source.size)) {
    if (box.type === 'moof') ticks += ticksInFragment(source, box, track.id, usualTicks)
  }
  return ticks / track.timescale
}

// A file kept in fragments has no sample tables: its header says how long it is, when it says at all.
function secondsInHeader(tables: ByteSource, moov: Box) {
  const mvhd = child(tables, moov, 'mvhd')
  if (!mvhd) return 0
  const head = bytesOf(tables, mvhd)
  const longTimes = head[0] === 1
  const timescale = head.readUInt32BE(longTimes ? 20 : 12)
  const mehd = child(tables, moov, 'mvex', 'mehd')
  const fragments = mehd && bytesOf(tables, mehd)
  const whole = longTimes ? Number(head.readBigUInt64BE(24)) : head.readUInt32BE(16)
  const fragmented = fragments && (fragments[0] === 1 ? Number(fragments.readBigUInt64BE(4)) : fragments.readUInt32BE(4))
  return timescale ? (fragmented || whole) / timescale : 0
}

function adtsPiece(source: ByteSource, config: AacConfig, samples: Sample[]) {
  const piece = Buffer.alloc(samples.reduce((total, sample) => total + ADTS_HEADER_BYTES + sample.bytes, 0))
  let at = 0
  for (const sample of samples) {
    piece.set(adtsHeader(config, sample.bytes), at)
    piece.set(source.read(sample.offset, sample.bytes), at + ADTS_HEADER_BYTES)
    at += ADTS_HEADER_BYTES + sample.bytes
  }
  return piece
}

function tablesOf(source: ByteSource) {
  for (const box of boxes(source, 0, source.size)) {
    if (box.type !== 'moov') continue
    if (box.end - box.start > MAX_TABLES_BYTES) throw unsupported()
    return bufferSource(bytesOf(source, box))
  }
  throw unsupported()
}

function aacPieces(source: ByteSource, config: AacConfig, samples: Generator<Sample>, total: number, pieceSeconds: number): PieceReader {
  let upcoming = samples.next()
  let handedOut = 0
  let warmUp: Sample[] = []

  function next() {
    const fresh: Sample[] = []
    let seconds = 0
    while (!upcoming.done && seconds < pieceSeconds) {
      if (upcoming.value.bytes + ADTS_HEADER_BYTES > MAX_ADTS_FRAME_BYTES) throw unsupported()
      fresh.push(upcoming.value)
      seconds += upcoming.value.seconds
      upcoming = samples.next()
    }
    if (!fresh.length) return undefined
    const bytes = adtsPiece(source, config, [...warmUp, ...fresh])
    const keepSeconds = warmUp.length ? seconds : undefined
    warmUp = fresh.slice(-WARM_UP_FRAMES)
    handedOut += seconds
    return { bytes, keepSeconds }
  }

  return { kind: 'mp4', seconds: total, next, progress: () => handedOut / total }
}

export function mp4Pieces(source: ByteSource, pieceSeconds: number): PieceReader {
  const tables = tablesOf(source)
  const moov: Box = { type: 'moov', start: 0, end: tables.size }
  const track = soundTrack(tables, moov)
  if (!track) throw new AudioImportError(children(tables, moov, 'trak').length ? 'no-audio' : 'unsupported')
  const { stbl, timescale, description } = track
  const config = description.format === 'mp4a' && description.esds ? aacConfig(description.esds) : undefined
  const total = trackSeconds(tables, stbl, timescale)
  // Another codec, or sound kept in fragments: Chromium still reads the whole file, as long as it is short.
  if (!config || !total) {
    const seconds = total || secondsInHeader(tables, moov) || secondsInFragments(source, tables, moov, track)
    return wholeFile(source, 'mp4-whole', { seconds, rate: description.rate, channels: description.channels })
  }
  return aacPieces(source, config, samplesOf(tables, stbl, timescale), total, pieceSeconds)
}

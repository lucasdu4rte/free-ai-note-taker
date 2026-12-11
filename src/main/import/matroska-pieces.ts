// WebM and MKV files open with a description of their tracks and go on in clusters, each a few seconds of sound
// (and image). A piece is that opening followed by a run of clusters from anywhere in the file.
import { AudioImportError, remember, unsupported, warmStart } from './pieces.ts'
import type { ByteSource } from './byte-source.ts'
import type { PieceReader } from './pieces.ts'

interface Element {
  id: number
  at: number
  start: number
  /** Where the element ends, or undefined when the file does not say (a recording written as it happened). */
  end: number | undefined
}

type SizedElement = Element & { end: number }

interface Cluster {
  at: number
  end: number
  /** When the first sound in it starts, in seconds. */
  time: number
}

const EBML = 0x1a45dfa3
const SEGMENT = 0x18538067
const INFO = 0x1549a966
const TRACKS = 0x1654ae6b
const CLUSTER = 0x1f43b675
const TOP_LEVEL = [EBML, SEGMENT, INFO, TRACKS, CLUSTER, 0x114d9b74, 0x1c53bb6b, 0x1254c367, 0x1941a469, 0x1043a770]
const TICK_NANOSECONDS = 0x2ad7b1
const DURATION = 0x4489
const TRACK = 0xae
const TRACK_NUMBER = 0xd7
const TRACK_TYPE = 0x83
const CLUSTER_TIME = 0xe7
const SIMPLE_BLOCK = 0xa3
const BLOCK_GROUP = 0xa0
const BLOCK = 0xa1
const AUDIO = 2
const DEFAULT_TICK_NANOSECONDS = 1_000_000
const MAX_OPENING_BYTES = 32 * 1024 * 1024
const WARM_UP_SECONDS = 0.5

/** A number written in 1 to 8 bytes, where the zeros before the first 1 say how many bytes follow. */
function sizedNumber(source: ByteSource, offset: number, keepMarker: boolean) {
  const first = source.read(offset, 1)[0]
  if (!first) return undefined
  const length = Math.clz32(first) - 23
  const bytes = source.read(offset, length)
  if (bytes.length < length) return undefined
  const valueBits = 0xff >> length
  let value = keepMarker ? first : first & valueBits
  let allOnes = (first & valueBits) === valueBits
  for (const byte of bytes.subarray(1)) {
    value = value * 256 + byte
    allOnes &&= byte === 0xff
  }
  return { value, length, unknown: allOnes && !keepMarker }
}

function elementAt(source: ByteSource, at: number): Element | undefined {
  const id = sizedNumber(source, at, true)
  const size = id && sizedNumber(source, at + id.length, false)
  if (!id || !size) return undefined
  const start = at + id.length + size.length
  return { id: id.value, at, start, end: size.unknown ? undefined : Math.min(source.size, start + size.value) }
}

function* inside(source: ByteSource, { start, end }: SizedElement): Generator<SizedElement> {
  for (let at = start; at < end; ) {
    const element = elementAt(source, at)
    if (!element || element.end === undefined || element.end <= at) return
    yield { ...element, end: element.end }
    at = element.end
  }
}

const bytesIn = (source: ByteSource, { start, end }: SizedElement) => source.read(start, end - start)
const numberIn = (source: ByteSource, element: SizedElement) => bytesIn(source, element).reduce((value, byte) => value * 256 + byte, 0)

function decimalIn(source: ByteSource, element: SizedElement) {
  const bytes = bytesIn(source, element)
  if (bytes.length === 4) return bytes.readFloatBE(0)
  return bytes.length === 8 ? bytes.readDoubleBE(0) : 0
}

function firstAudioTrack(source: ByteSource, tracks: SizedElement) {
  for (const track of inside(source, tracks)) {
    if (track.id !== TRACK) continue
    const fields = [...inside(source, track)]
    const type = fields.find((field) => field.id === TRACK_TYPE)
    const number = fields.find((field) => field.id === TRACK_NUMBER)
    if (type && number && numberIn(source, type) === AUDIO) return numberIn(source, number)
  }
  return undefined
}

function opening(source: ByteSource) {
  const ebml = elementAt(source, 0)
  const segment = ebml?.end === undefined ? undefined : elementAt(source, ebml.end)
  if (ebml?.id !== EBML || segment?.id !== SEGMENT) throw unsupported()
  let tickSeconds = DEFAULT_TICK_NANOSECONDS / 1e9
  let durationTicks = 0
  let tracks: SizedElement | undefined
  let at = segment.start
  for (let element = elementAt(source, at); element?.id !== CLUSTER; element = elementAt(source, at)) {
    if (element?.end === undefined || element.end > MAX_OPENING_BYTES) throw unsupported()
    const sized = { ...element, end: element.end }
    if (element.id === TRACKS) tracks = sized
    for (const field of element.id === INFO ? inside(source, sized) : []) {
      if (field.id === TICK_NANOSECONDS) tickSeconds = numberIn(source, field) / 1e9
      if (field.id === DURATION) durationTicks = decimalIn(source, field)
    }
    at = element.end
  }
  if (!tracks) throw unsupported()
  const audioTrack = firstAudioTrack(source, tracks)
  if (audioTrack === undefined) throw new AudioImportError('no-audio')
  return { firstCluster: at, audioTrack, tickSeconds, seconds: durationTicks ? durationTicks * tickSeconds : undefined }
}

export function matroskaPieces(source: ByteSource, pieceSeconds: number): PieceReader {
  const { firstCluster, audioTrack, tickSeconds, seconds } = opening(source)
  const head = source.read(0, firstCluster)

  // A block says its track and then how long after the start of its cluster it plays.
  function soundTicks(element: SizedElement): number | undefined {
    if (element.id === BLOCK_GROUP) return [...inside(source, element)].map(soundTicks).find((ticks) => ticks !== undefined)
    if (element.id !== SIMPLE_BLOCK && element.id !== BLOCK) return undefined
    const track = sizedNumber(source, element.start, false)
    return track?.value === audioTrack ? source.read(element.start + track.length, 2).readInt16BE(0) : undefined
  }

  function clusterFrom(from: number) {
    let at = from
    for (let element = elementAt(source, at); element; element = elementAt(source, at)) {
      if (element.id === CLUSTER) return element
      if (element.end === undefined) return undefined
      at = element.end
    }
    return undefined
  }

  // A cluster ends where the file says or, in a file written as it was recorded, where the next part of the file begins.
  function clusterAt(from: number): Cluster | undefined {
    const cluster = clusterFrom(from)
    if (!cluster) return undefined
    let clusterTicks = 0
    let firstSound: number | undefined
    let at = cluster.start
    while (cluster.end === undefined || at < cluster.end) {
      const child = elementAt(source, at)
      if (!child || child.end === undefined || (cluster.end === undefined && TOP_LEVEL.includes(child.id))) break
      const sized = { ...child, end: child.end }
      if (child.id === CLUSTER_TIME) clusterTicks = numberIn(source, sized)
      firstSound ??= soundTicks(sized)
      if (firstSound !== undefined && cluster.end !== undefined) break
      at = child.end
    }
    return { at: cluster.at, end: cluster.end ?? at, time: (clusterTicks + (firstSound ?? 0)) * tickSeconds }
  }

  const recent: { offset: number; time: number }[] = []
  let upcoming = clusterAt(firstCluster)
  if (!upcoming) throw unsupported()

  function next() {
    const first = upcoming
    if (!first) return undefined
    const warm = warmStart(recent, first.time, WARM_UP_SECONDS)
    let end = first.end
    while (upcoming && upcoming.time - first.time < pieceSeconds) {
      end = upcoming.end
      remember(recent, { offset: upcoming.at, time: upcoming.time })
      upcoming = clusterAt(upcoming.end)
    }
    // How much of the end is new is only known when the file says when the sound ends; otherwise the last piece goes unwarmed.
    const newSeconds = (upcoming?.time ?? seconds ?? 0) - first.time
    const from = warm && newSeconds > 0 ? warm.offset : first.at
    return { bytes: Buffer.concat([head, source.read(from, end - from)]), keepSeconds: from < first.at ? newSeconds : undefined }
  }

  return { kind: 'matroska', seconds, next, progress: () => ((upcoming?.at ?? source.size) - firstCluster) / Math.max(1, source.size - firstCluster) }
}

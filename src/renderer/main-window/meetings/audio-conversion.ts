// The encoding and decoding of the meetings' audio, which only the window can do. See src/main/meetings/audio-conversion.ts.
import { t } from '../../../shared/i18n.ts'
import { loudnessMeter, soundsLike } from '../../../shared/loudness.ts'
import { MEETING_SAMPLE_RATE, inChunks, joinParts } from '../../../shared/pcm.ts'
import type { AudioPiecePart } from '../../../shared/types.ts'
import { api } from '../dom.ts'
import { decodePiece } from '../import/decode.ts'
import { state } from '../state.ts'

const BITRATE = 24_000
const PACKET_MICROSECONDS = 20_000
const INT16_FULL_SCALE = 32_768
const CHUNK_SAMPLES = 10 * MEETING_SAMPLE_RATE
const MAX_STRETCHES_WAITING = 2
// The encoder holds back the last few milliseconds it heard until more sound comes.
const CLOSING_SILENCE = new Int16Array(MEETING_SAMPLE_RATE / 25)

/** A recording started: the processor is its, and the meeting is compressed another time. */
class Postponed extends Error {}

function makeWayForRecording() {
  if (state.recording) throw new Postponed()
}

function opusEncoder() {
  let packets: Uint8Array[] = []
  let failure: DOMException | undefined
  let heard = 0
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const packet = new Uint8Array(chunk.byteLength)
      chunk.copyTo(packet)
      packets.push(packet)
    },
    error: (error) => (failure = error),
  })
  encoder.configure({
    codec: 'opus',
    sampleRate: MEETING_SAMPLE_RATE,
    numberOfChannels: 1,
    bitrate: BITRATE,
    opus: { application: 'voip', signal: 'voice', frameDuration: PACKET_MICROSECONDS },
  })

  function takePackets() {
    if (failure) throw failure
    const ready = packets
    packets = []
    return ready
  }

  async function encode(samples: Int16Array<ArrayBuffer>) {
    const timestamp = (heard / MEETING_SAMPLE_RATE) * 1e6
    const sound = new AudioData({ format: 's16', sampleRate: MEETING_SAMPLE_RATE, numberOfFrames: samples.length, numberOfChannels: 1, timestamp, data: samples })
    encoder.encode(sound)
    sound.close()
    heard += samples.length
    while (encoder.encodeQueueSize > MAX_STRETCHES_WAITING) await new Promise((resolve) => encoder.addEventListener('dequeue', resolve, { once: true }))
    return takePackets()
  }

  async function finish() {
    const packets = await encode(CLOSING_SILENCE)
    await encoder.flush()
    return [...packets, ...takePackets()]
  }

  return { encode, finish, close: () => encoder.state !== 'closed' && encoder.close() }
}

async function encodeRecording() {
  const meter = loudnessMeter(INT16_FULL_SCALE)
  const encoder = opusEncoder()
  try {
    for (let sound = await api.audioConversion.readSound(); sound; sound = await api.audioConversion.readSound()) {
      makeWayForRecording()
      const samples = new Int16Array(sound.slice().buffer)
      meter.hear(samples)
      await api.audioConversion.writePackets(await encoder.encode(samples))
    }
    await api.audioConversion.writePackets(await encoder.finish())
  } finally {
    encoder.close()
  }
  return meter.perSecond()
}

async function* decodedPieces(nextPart: () => Promise<AudioPiecePart | null>) {
  let parts: Uint8Array[] = []
  for (let part = await nextPart(); part; part = await nextPart()) {
    parts.push(part.bytes)
    if (!part.last) continue
    yield await decodePiece(joinParts(parts), part.keepSeconds)
    parts = []
  }
}

async function loudnessOfCompressed() {
  const meter = loudnessMeter()
  for await (const samples of decodedPieces(api.audioConversion.nextCompressedPart)) {
    makeWayForRecording()
    meter.hear(samples)
  }
  return meter.perSecond()
}

async function compressCurrent() {
  try {
    const original = await encodeRecording()
    if (!soundsLike(original, await loudnessOfCompressed())) throw new Error('The compressed audio does not sound like the recording')
    await api.audioConversion.finishCompression('checked')
    return true
  } catch (error) {
    if (error instanceof Postponed) await api.audioConversion.finishCompression('postponed')
    else throw error
    return false
  }
}

interface ConversionHooks {
  onCompressed: (id: string) => Promise<void>
  /** A meeting was compressed, failed or went back to the line. */
  onChange: () => Promise<void>
}

let hooks: ConversionHooks = { onCompressed: async () => {}, onChange: async () => {} }
let compressing = false
let askedAgain = false

async function compressInLine() {
  for (let id = await api.audioConversion.nextToCompress(); id; id = await api.audioConversion.nextToCompress()) {
    try {
      if (!(await compressCurrent())) return
      hooks.onCompressed(id).catch((error: unknown) => console.error('Could not go on with the compressed audio:', error))
    } catch (error) {
      const hadBeenStopped = !(await api.audioConversion.compressionFailed(id))
      if (!hadBeenStopped) console.error('Could not compress the audio of a meeting, which stays as it was:', error)
    }
    await hooks.onChange()
  }
}

/** Compresses the meetings in line, one by one in the background. Does not wait for them. */
export function compressMeetings() {
  askedAgain = compressing
  if (compressing) return
  compressing = true
  compressInLine()
    .then(hooks.onChange)
    .catch((error: unknown) => console.error('Could not go on compressing the meetings:', error))
    .finally(() => {
      compressing = false
      if (askedAgain) compressMeetings()
    })
}

async function expand(id: string) {
  try {
    for await (const samples of decodedPieces(() => api.audioConversion.nextPartToExpand(id))) {
      for (const chunk of inChunks(samples, CHUNK_SAMPLES)) await api.audioConversion.writeExpanded(id, chunk)
    }
    await api.audioConversion.finishExpansion(id)
  } catch (error) {
    console.error('Could not decompress the audio of a meeting:', error)
    api.audioConversion.expansionFailed(id, t('error.audioUnreadable'))
  }
}

export function initAudioConversion(conversionHooks: ConversionHooks) {
  hooks = conversionHooks
  api.audioConversion.onExpansionWanted(expand)
}

// Puts Opus packets in an Ogg file (RFC 3533 and RFC 7845), which Chromium plays and decodes.

const OPUS_RATE = 48000
const PACKET_SAMPLES = 960
/** How far behind its input the encoder starts, 6.5 ms, for the player to skip. Always counted at 48 kHz. */
const PRE_SKIP = 312
const PACKETS_PER_PAGE = 50
const FULL_SEGMENT = 255
const PAGE_HEAD_BYTES = 27
const CRC_AT = 22
const STARTS_STREAM = 2
const ENDS_STREAM = 4
const SERIAL = 1
const VENDOR = 'Free AI Note Taker'

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index << 24
  for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1
  return value >>> 0
})

const checksum = (bytes: Buffer) => bytes.reduce((crc, byte) => ((crc << 8) ^ CRC_TABLE[(crc >>> 24) ^ byte]) >>> 0, 0)

const lacing = (packet: Uint8Array) => [...Array<number>(Math.floor(packet.length / FULL_SEGMENT)).fill(FULL_SEGMENT), packet.length % FULL_SEGMENT]

function pageOf(packets: Uint8Array[], { flags, position, sequence }: { flags: number; position: number; sequence: number }) {
  const segments = packets.flatMap(lacing)
  const head = Buffer.alloc(PAGE_HEAD_BYTES)
  head.write('OggS', 0, 'latin1')
  head[5] = flags
  head.writeBigInt64LE(BigInt(position), 6)
  head.writeUInt32LE(SERIAL, 14)
  head.writeUInt32LE(sequence, 18)
  head[26] = segments.length
  const page = Buffer.concat([head, Buffer.from(segments), ...packets])
  page.writeUInt32LE(checksum(page), CRC_AT)
  return page
}

function identification(inputRate: number) {
  const head = Buffer.alloc(19)
  head.write('OpusHead', 0, 'latin1')
  head[8] = 1 // version
  head[9] = 1 // mono
  head.writeUInt16LE(PRE_SKIP, 10)
  head.writeUInt32LE(inputRate, 12)
  return head
}

function comments() {
  const tags = Buffer.alloc(8 + 4 + VENDOR.length + 4)
  tags.write('OpusTags', 0, 'latin1')
  tags.writeUInt32LE(VENDOR.length, 8)
  tags.write(VENDOR, 12, 'latin1')
  return tags
}

export interface OggOpusWriter {
  /** One 20 ms packet. Those past the end of the recording, which only push out its last sounds, are left out. */
  add: (packet: Uint8Array) => void
  isComplete: () => boolean
}

/** Writes mono audio of exactly `samples` samples at `inputRate`, so a time in the original is the same time here. */
export function oggOpusWriter(write: (bytes: Buffer) => void, { samples, inputRate }: { samples: number; inputRate: number }): OggOpusWriter {
  const end = PRE_SKIP + Math.round((samples * OPUS_RATE) / inputRate)
  const packetsNeeded = Math.ceil(end / PACKET_SAMPLES)
  let packetsAdded = 0
  let sequence = 0
  let waiting: Uint8Array[] = []

  const writePage = (packets: Uint8Array[], flags: number, position: number) => write(pageOf(packets, { flags, position, sequence: sequence++ }))

  writePage([identification(inputRate)], STARTS_STREAM, 0)
  writePage([comments()], 0, 0)

  const isComplete = () => packetsAdded === packetsNeeded

  function add(packet: Uint8Array) {
    if (isComplete()) return
    waiting.push(packet)
    packetsAdded++
    if (waiting.length < PACKETS_PER_PAGE && !isComplete()) return
    writePage(waiting, isComplete() ? ENDS_STREAM : 0, Math.min(end, packetsAdded * PACKET_SAMPLES))
    waiting = []
  }

  return { add, isComplete }
}

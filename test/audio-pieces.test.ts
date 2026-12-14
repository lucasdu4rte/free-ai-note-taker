import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openAudioPieces } from '../src/main/import/audio-pieces.ts'
import { MAX_READ_BYTES, bufferSource, fileSource } from '../src/main/import/byte-source.ts'
import { AudioImportError } from '../src/main/import/pieces.ts'
import { WHOLE_FILE_MAX_BYTES } from '../src/main/import/whole-file.ts'
import { encodeWav } from '../src/main/processing/wav.ts'
import type { AudioPiece } from '../src/main/import/pieces.ts'

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'audio', name))
const refusedAs = (reason: string) => (error: unknown) => error instanceof AudioImportError && error.reason === reason

function piecesOf(bytes: Buffer, pieceSeconds: number) {
  const reader = openAudioPieces(bufferSource(bytes), pieceSeconds)
  const pieces: AudioPiece[] = []
  for (let piece = reader.next(); piece; piece = reader.next()) pieces.push(piece)
  return { reader, pieces }
}

// What each piece adds to the meeting: its last `keepSeconds`, or all of it when it repeats nothing.
const newSeconds = (pieces: AudioPiece[], wholePieceSeconds: number) => pieces.reduce((total, piece) => total + (piece.keepSeconds ?? wholePieceSeconds), 0)
const near = (actual: number, expected: number, tolerance: number) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`)

function wavOf(format: { rate: number; channels: number; bits: number }, dataBytes: number, extraChunks: Buffer[] = [], declaredDataBytes = dataBytes) {
  const blockAlign = (format.channels * format.bits) / 8
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ', 0, 'latin1')
  fmt.writeUInt32LE(16, 4)
  fmt.writeUInt16LE(1, 8)
  fmt.writeUInt16LE(format.channels, 10)
  fmt.writeUInt32LE(format.rate, 12)
  fmt.writeUInt32LE(format.rate * blockAlign, 16)
  fmt.writeUInt16LE(blockAlign, 20)
  fmt.writeUInt16LE(format.bits, 22)
  const dataHead = Buffer.alloc(8)
  dataHead.write('data', 0, 'latin1')
  dataHead.writeUInt32LE(declaredDataBytes, 4)
  const data = Buffer.from(Array.from({ length: dataBytes }, (_, i) => i % 251))
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), fmt, ...extraChunks, dataHead, data])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 'latin1')
  riff.writeUInt32LE(body.length, 4)
  return { file: Buffer.concat([riff, body]), data }
}

// The sound inside a piece of WAV, found the way a decoder finds it: by walking the chunks.
function wavData(piece: Buffer) {
  assert.equal(piece.toString('latin1', 0, 4), 'RIFF')
  assert.equal(piece.readUInt32LE(4), piece.length - 8)
  let at = 12
  while (piece.toString('latin1', at, at + 4) !== 'data') at += 8 + piece.readUInt32LE(at + 4)
  assert.equal(piece.readUInt32LE(at + 4), piece.length - at - 8)
  return piece.subarray(at + 8)
}

test('a WAV file is cut between samples into pieces that are each a whole WAV file of the same kind', () => {
  const stereo24 = { rate: 1000, channels: 2, bits: 24 }
  const list = Buffer.concat([Buffer.from('LIST', 'latin1'), Buffer.from([5, 0, 0, 0]), Buffer.from('INFO!', 'latin1'), Buffer.from([0])])
  const { file, data } = wavOf(stereo24, 6000 * 2.5, [list])

  const { reader, pieces } = piecesOf(file, 1)

  assert.equal(reader.kind, 'wav')
  assert.equal(reader.seconds, 2.5)
  assert.deepEqual(
    pieces.map((piece) => wavData(piece.bytes).length),
    [6000, 6000, 3000],
  )
  assert.deepEqual(Buffer.concat(pieces.map((piece) => wavData(piece.bytes))), data)
  assert.ok(pieces.every((piece) => piece.keepSeconds === undefined && piece.bytes.includes(file.subarray(12, 36))))
  assert.equal(reader.progress(), 1)
})

test('a WAV file whose header was never completed is read to the end of the file', () => {
  const { file, data } = wavOf({ rate: 1000, channels: 1, bits: 16 }, 5000, [], 0)
  const { reader, pieces } = piecesOf(file, 60)
  assert.equal(reader.seconds, 2.5)
  assert.deepEqual(wavData(pieces[0].bytes), data)

  const recorded = piecesOf(encodeWav(new Float32Array(16000 * 3)), 2)
  assert.equal(recorded.reader.seconds, 3)
  assert.deepEqual(
    recorded.pieces.map((piece) => wavData(piece.bytes).length),
    [64000, 32000],
  )
})

test('a WAV file of surround sound at a very high rate is cut into shorter pieces, not larger ones', () => {
  const { file } = wavOf({ rate: 192000, channels: 8, bits: 32 }, 0)
  const sound = Buffer.alloc(40 * 1024 * 1024)
  file.writeUInt32LE(sound.length, file.length - 4)
  const { reader, pieces } = piecesOf(Buffer.concat([file, sound]), 60)
  assert.deepEqual(
    pieces.map((piece) => wavData(piece.bytes).length),
    [32 * 1024 * 1024, 8 * 1024 * 1024],
  )
  near(reader.seconds ?? 0, 6.83, 0.01)
})

test('an MP3 file is cut between frames, each piece starting a little early so the decoder arrives warmed up', () => {
  const file = fixture('beeps.mp3')
  const { reader, pieces } = piecesOf(file, 10)

  assert.equal(reader.kind, 'mp3')
  near(reader.seconds ?? 0, 75, 0.2)
  assert.equal(pieces.length, 8)
  assert.equal(pieces[0].keepSeconds, undefined)
  for (const piece of pieces) assert.equal(piece.bytes.readUInt16BE(0) & 0xffe0, 0xffe0)
  for (const piece of pieces.slice(1, -1)) near(piece.keepSeconds ?? 0, 10, 0.04)
  near(newSeconds(pieces, 10), reader.seconds ?? 0, 0.08)
  // Every byte of sound is handed out, and the overlaps are what makes the total larger than the file.
  assert.ok(file.includes(pieces[3].bytes))
  assert.ok(pieces.reduce((total, piece) => total + piece.bytes.length, 0) > file.length)
  assert.equal(reader.progress(), 1)
})

test('an MP3 file that opens with a tag (title, artist, cover) is read from where the sound starts', () => {
  const tag = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.from([4, 0, 0, 0, 0, 0x10, 0x00]), Buffer.alloc(2048, 0xff)])
  const { reader, pieces } = piecesOf(Buffer.concat([tag, fixture('beeps.mp3')]), 30)
  assert.equal(reader.kind, 'mp3')
  near(reader.seconds ?? 0, 75, 0.2)
  assert.equal(pieces.length, 3)
  assert.equal(pieces[0].bytes.readUInt16BE(0) & 0xffe0, 0xffe0)
  assert.deepEqual(pieces[0].bytes, piecesOf(fixture('beeps.mp3'), 30).pieces[0].bytes)
})

test('an AAC file is cut between its frames', () => {
  const { reader, pieces } = piecesOf(fixture('short.aac'), 2)
  assert.equal(reader.kind, 'aac')
  near(reader.seconds ?? 0, 6, 0.2)
  assert.ok(pieces.length >= 3)
  for (const piece of pieces) assert.equal(piece.bytes.readUInt16BE(0) & 0xfff6, 0xfff0)
  near(newSeconds(pieces, 2), reader.seconds ?? 0, 0.15)
})

test('the sound of an MP4 video comes out as AAC frames, each with its own header, without the picture', () => {
  const file = fixture('beeps.mp4')
  const { reader, pieces } = piecesOf(file, 10)

  assert.equal(reader.kind, 'mp4')
  near(reader.seconds ?? 0, 75, 0.2)
  assert.equal(pieces.length, 8)
  for (const piece of pieces) assert.equal(piece.bytes.readUInt16BE(0) & 0xfff6, 0xfff0)
  assert.equal(pieces[0].keepSeconds, undefined)
  near(newSeconds(pieces, 10), reader.seconds ?? 0, 0.1)
  assert.ok(pieces.every((piece) => !piece.bytes.includes('avcC') && !piece.bytes.includes('moov')))
  near(reader.progress(), 1, 1e-9)
})

test('an M4A file is read like the sound of an MP4', () => {
  const { reader, pieces } = piecesOf(fixture('short.m4a'), 2)
  assert.equal(reader.kind, 'mp4')
  near(reader.seconds ?? 0, 6, 0.2)
  assert.ok(pieces.length >= 3)
  near(newSeconds(pieces, 2), reader.seconds ?? 0, 0.15)
})

test('an Ogg file is cut between pages, and every piece opens with the pages that describe the sound', () => {
  const file = fixture('beeps.ogg')
  const { reader, pieces } = piecesOf(file, 10)

  assert.equal(reader.kind, 'ogg')
  near(reader.seconds ?? 0, 75, 0.1)
  assert.ok(pieces.length >= 7 && pieces.length <= 9)
  for (const piece of pieces) {
    assert.equal(piece.bytes.toString('latin1', 0, 4), 'OggS')
    assert.equal(piece.bytes.toString('latin1', 28, 36), 'OpusHead')
    assert.ok(piece.bytes.includes('OpusTags'))
  }
  assert.equal(pieces[0].keepSeconds, undefined)
  // The first piece is ten seconds, and what the others add is the rest of the file.
  near(newSeconds(pieces.slice(1), 0) + 10, reader.seconds ?? 0, 0.05)
  assert.equal(reader.progress(), 1)
})

test('a WebM file is cut between clusters, and every piece opens with the description of the tracks', () => {
  const file = fixture('beeps.webm')
  const { reader, pieces } = piecesOf(file, 10)

  assert.equal(reader.kind, 'matroska')
  near(reader.seconds ?? 0, 75, 0.1)
  assert.ok(pieces.length >= 6 && pieces.length <= 9)
  for (const piece of pieces) {
    assert.equal(piece.bytes.readUInt32BE(0), 0x1a45dfa3)
    assert.ok(piece.bytes.includes('OpusHead'))
  }
  // Clusters here are five seconds each, so the first piece may run up to five seconds past its ten.
  const added = newSeconds(pieces.slice(1), 0)
  assert.ok(added >= 75 - 15.1 && added <= 75 - 9.9, String(added))
  assert.ok(pieces.slice(1).every((piece) => piece.keepSeconds !== undefined && piece.keepSeconds >= 5))
  assert.equal(reader.progress(), 1)
})

test('a FLAC file that fits in memory is decoded in one go, and a longer one is refused with how long would fit', () => {
  const file = fixture('short.flac')
  const { reader, pieces } = piecesOf(file, 1)
  assert.equal(reader.kind, 'flac')
  near(reader.seconds ?? 0, 4, 0.01)
  assert.equal(pieces.length, 1)
  assert.deepEqual(pieces[0].bytes, file)

  // The same header, saying 44.1 kHz stereo for ten hours.
  const tenHours = Buffer.from(file)
  const samples = BigInt(44100 * 36000)
  tenHours.writeBigUInt64BE((BigInt(44100) << 44n) | (1n << 41n) | (15n << 36n) | samples, 18)
  assert.throws(
    () => openAudioPieces(bufferSource(tenHours)),
    (error: unknown) => error instanceof AudioImportError && error.reason === 'too-long-for-format' && error.minutes === 12,
  )
  assert.ok(WHOLE_FILE_MAX_BYTES <= 128 * 1024 * 1024)
})

test('an MP4 recorded by a browser, kept in fragments with no length in its header, is measured by its fragments and decoded in one go', () => {
  const file = fixture('recorded.mp4')
  assert.ok(file.includes('moof') && !file.includes('mehd'))
  const { reader, pieces } = piecesOf(file, 1)
  assert.equal(reader.kind, 'mp4-whole')
  near(reader.seconds ?? 0, 3, 0.3)
  assert.equal(pieces.length, 1)
  assert.deepEqual(pieces[0].bytes, file)
})

test('a video without sound is told apart from a file that cannot be read', () => {
  assert.throws(() => openAudioPieces(bufferSource(fixture('no-sound.mp4'))), refusedAs('no-audio'))
})

test('a file that is not audio or video, or that was cut short, is refused instead of breaking the import', () => {
  const unreadable = [
    Buffer.alloc(0),
    Buffer.from('just some text, not a recording at all\n'.repeat(400)),
    Buffer.from('%PDF-1.7 a document'),
    fixture('beeps.mp4').subarray(0, 400),
    fixture('beeps.webm').subarray(0, 20),
    fixture('short.flac').subarray(0, 12),
    Buffer.from('RIFF\u0010\u0000\u0000\u0000WAVEjunk', 'latin1'),
    Buffer.from('OggS but not really a page', 'latin1'),
  ]
  for (const bytes of unreadable) assert.throws(() => piecesOf(bytes, 10), refusedAs('unsupported'), bytes.toString('latin1', 0, 12))
})

test('a file cut short in the middle of the sound gives what it has', () => {
  const half = fixture('beeps.mp3').subarray(0, 40_000)
  const { reader, pieces } = piecesOf(half, 10)
  near(reader.seconds ?? 0, 40, 1)
  near(newSeconds(pieces, 10), reader.seconds ?? 0, 0.1)

  const ogg = fixture('beeps.ogg')
  assert.ok(piecesOf(ogg.subarray(0, ogg.length - 5000), 10).pieces.length >= 6)
})

test('a file never gives more than 128 MB at once, so a recording stored as one block cannot fill the memory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-pieces-'))
  const fd = fs.openSync(path.join(dir, 'large.bin'), 'w+')
  try {
    fs.ftruncateSync(fd, MAX_READ_BYTES + 10)
    const source = fileSource(fd, MAX_READ_BYTES + 10)
    assert.equal(MAX_READ_BYTES, 128 * 1024 * 1024)
    assert.equal(source.read(MAX_READ_BYTES, 100).length, 10)
    assert.throws(() => source.read(0, MAX_READ_BYTES + 1), RangeError)
  } finally {
    fs.closeSync(fd)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a file on disk is read in windows, giving the same pieces as the same file in memory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-pieces-'))
  const file = path.join(dir, 'beeps.mp4')
  fs.copyFileSync(path.join(import.meta.dirname, 'fixtures', 'audio', 'beeps.mp4'), file)
  const fd = fs.openSync(file, 'r')
  try {
    const reader = openAudioPieces(fileSource(fd, fs.statSync(file).size), 10)
    const fromDisk: Buffer[] = []
    for (let piece = reader.next(); piece; piece = reader.next()) fromDisk.push(piece.bytes)
    assert.deepEqual(
      fromDisk,
      piecesOf(fixture('beeps.mp4'), 10).pieces.map((piece) => piece.bytes),
    )
  } finally {
    fs.closeSync(fd)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

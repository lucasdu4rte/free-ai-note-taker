import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PART_BYTES, partsOf } from '../src/main/import/piece-parts.ts'
import { inChunks, joinParts, mixToMono, newAudio } from '../src/shared/pcm.ts'
import type { AudioPiece, PieceReader } from '../src/main/import/pieces.ts'

function readerOf(pieces: AudioPiece[]): PieceReader {
  let handedOut = 0
  return { kind: 'test', next: () => pieces[handedOut++], progress: () => Math.min(1, handedOut / pieces.length) }
}

function everyPart(nextPart: ReturnType<typeof partsOf>) {
  const parts = []
  for (let part = nextPart(); part; part = nextPart()) parts.push(part)
  return parts
}

test('a piece crosses to the window in parts no larger than the limit, and joins back into the same bytes', () => {
  const large = Buffer.from(Array.from({ length: 25 }, (_, i) => i))
  const small = Buffer.from([200, 201])
  const parts = everyPart(partsOf(readerOf([{ bytes: large }, { bytes: small, keepSeconds: 1.5 }]), 10))

  assert.deepEqual(
    parts.map((part) => [part.bytes.length, part.last, part.keepSeconds]),
    [
      [10, false, undefined],
      [10, false, undefined],
      [5, true, undefined],
      [2, true, 1.5],
    ],
  )
  assert.deepEqual(Buffer.from(joinParts(parts.slice(0, 3).map((part) => part.bytes))), large)
  assert.equal(parts.at(-1)?.progress, 1)
  // Each part owns its bytes: a view would drag the whole piece into every message.
  assert.ok(parts.every((part) => part.bytes.buffer.byteLength === part.bytes.length))
})

test('no message to the window carries more than 4 MB, and a file that ended keeps answering that it ended', () => {
  assert.equal(PART_BYTES, 4 * 1024 * 1024)
  const nextPart = partsOf(readerOf([{ bytes: Buffer.alloc(PART_BYTES + 1) }]))
  assert.deepEqual(
    everyPart(nextPart).map((part) => part.bytes.length),
    [PART_BYTES, 1],
  )
  assert.equal(nextPart(), undefined)
  assert.equal(nextPart(), undefined)
  assert.deepEqual(everyPart(partsOf(readerOf([]))), [])
})

test('several channels become one, each weighing the same', () => {
  const left = Float32Array.of(1, 0.5, -1)
  const right = Float32Array.of(0, 0.5, -1)
  assert.deepEqual([...mixToMono([left, right])], [0.5, 0.5, -1])
  assert.equal(mixToMono([left]), left)
  assert.deepEqual([...mixToMono([])], [])
})

test('only the end of a decoded piece is new audio when its start repeats the piece before', () => {
  const decoded = Float32Array.of(1, 2, 3, 4, 5, 6)
  assert.deepEqual([...newAudio(decoded, undefined, 2)], [1, 2, 3, 4, 5, 6])
  assert.deepEqual([...newAudio(decoded, 1, 2)], [5, 6])
  assert.deepEqual([...newAudio(decoded, 1.26, 2)], [4, 5, 6])
  assert.deepEqual([...newAudio(decoded, 60, 2)], [1, 2, 3, 4, 5, 6])
  assert.deepEqual([...newAudio(decoded, 0, 2)], [])
})

test('decoded audio goes back in stretches of a fixed size that own their samples', () => {
  const samples = Float32Array.of(1, 2, 3, 4, 5)
  const chunks = [...inChunks(samples.subarray(1), 2)]
  assert.deepEqual(
    chunks.map((chunk) => [...chunk]),
    [
      [2, 3],
      [4, 5],
    ],
  )
  assert.ok(chunks.every((chunk) => chunk.buffer.byteLength === chunk.byteLength))
  assert.deepEqual([...inChunks(new Float32Array(0), 2)], [])
})

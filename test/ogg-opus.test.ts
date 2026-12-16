import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bufferSource } from '../src/main/import/byte-source.ts'
import { oggPieces, oggSeconds } from '../src/main/import/ogg-pieces.ts'
import { oggOpusWriter } from '../src/main/processing/ogg-opus.ts'

const RATE = 16000
const PACKETS_A_SECOND = 50

function written(seconds: number, packets: number, packetBytes = 60) {
  const pages: Buffer[] = []
  const writer = oggOpusWriter((bytes) => pages.push(bytes), { samples: seconds * RATE, inputRate: RATE })
  for (let i = 0; i < packets; i++) writer.add(new Uint8Array(packetBytes).fill(i))
  return { file: Buffer.concat(pages), isComplete: writer.isComplete() }
}

test('the file plays exactly as long as the recording, whatever the encoder adds after its end', () => {
  for (const seconds of [0.5, 3, 61.25]) {
    const { file, isComplete } = written(seconds, seconds * PACKETS_A_SECOND + 5)
    assert.equal(isComplete, true)
    assert.equal(oggSeconds(bufferSource(file)), seconds)
  }
})

test('a file that lacks the last packets is not complete', () => {
  assert.equal(written(10, 10 * PACKETS_A_SECOND).isComplete, false)
})

test('the pages can be walked to the end, also with packets longer than a segment', () => {
  const reader = oggPieces(bufferSource(written(59, 60 * PACKETS_A_SECOND, 700).file), 10)
  let pieces = 0
  while (reader.next()) pieces++
  assert.equal(pieces, 6)
  assert.equal(reader.progress(), 1)
})

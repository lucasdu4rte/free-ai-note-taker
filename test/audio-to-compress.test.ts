import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createAudioToCompress, isWorthAsking } from '../src/main/meetings/audio-to-compress.ts'

const OLD = '2026-11-01 10-00-00'
const NEW = '2026-12-01 10-00-00'

function emptyList() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audio-to-compress-')), 'list.json')
  return { file, list: createAudioToCompress(() => file) }
}

test('no meeting may be compressed until it is added', () => {
  const { list } = emptyList()
  assert.deepEqual(list.ids(), [])
  list.add([NEW])
  list.add([NEW, OLD])
  assert.deepEqual(list.ids(), [NEW, OLD])
  list.remove(NEW)
  assert.deepEqual(list.ids(), [OLD])
})

test('stopping empties the list and keeps the answer to the offer', () => {
  const { list } = emptyList()
  assert.equal(list.wasOfferAnswered(), false)
  list.answerOffer()
  list.add([OLD])
  list.clear()
  assert.deepEqual([list.ids(), list.wasOfferAnswered()], [[], true])
})

test('a damaged list allows no meeting, and can be written again', () => {
  const { file, list } = emptyList()
  for (const damaged of ['{"ids":["2026', 'null', '{"ids":"all"}', '{"ids":["../elsewhere", 3]}']) {
    fs.writeFileSync(file, damaged)
    assert.deepEqual(list.ids(), [], damaged)
  }
  list.add([NEW])
  assert.deepEqual(list.ids(), [NEW])
})

test('the user is only asked when there is room worth freeing', () => {
  assert.deepEqual([isWorthAsking(0), isWorthAsking(20e6), isWorthAsking(832e6)], [false, false, true])
})

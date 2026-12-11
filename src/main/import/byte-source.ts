import fs from 'node:fs'

/** A file read by position, so a long recording never has to be in memory at once. */
export interface ByteSource {
  size: number
  /** The bytes from `offset` on, fewer than `length` only where the file ends. */
  read: (offset: number, length: number) => Buffer
}

const WINDOW_BYTES = 256 * 1024
/**
 * The most a file gives at once. No piece of a sound file made the usual way comes near this; one that does (a whole
 * recording stored as a single block) is refused instead of filling the memory.
 */
export const MAX_READ_BYTES = 128 * 1024 * 1024

function readFully(fd: number, length: number, position: number) {
  const bytes = Buffer.alloc(length)
  let filled = 0
  while (filled < length) {
    const count = fs.readSync(fd, bytes, filled, length - filled, position + filled)
    if (!count) break
    filled += count
  }
  return bytes.subarray(0, filled)
}

// Walking a file frame by frame asks for a few bytes at a time, so the file is read in windows that answer many of those.
export function fileSource(fd: number, size: number): ByteSource {
  let window = Buffer.alloc(0)
  let windowAt = 0

  function read(offset: number, length: number) {
    const wanted = Math.max(0, Math.min(length, size - offset))
    if (wanted > MAX_READ_BYTES) throw new RangeError('Too much of the file was asked for at once')
    const inWindow = offset - windowAt
    if (inWindow >= 0 && inWindow + wanted <= window.length) return window.subarray(inWindow, inWindow + wanted)
    if (wanted >= WINDOW_BYTES) return readFully(fd, wanted, offset)
    window = readFully(fd, Math.min(WINDOW_BYTES, size - offset), offset)
    windowAt = offset
    return window.subarray(0, wanted)
  }

  return { size, read }
}

export const bufferSource = (bytes: Buffer): ByteSource => ({
  size: bytes.length,
  read: (offset, length) => bytes.subarray(Math.max(0, offset), Math.max(0, offset + length)),
})

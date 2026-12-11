/** A stretch of an audio or video file that Chromium can decode without the rest of the file. */
export interface AudioPiece {
  bytes: Buffer
  /**
   * How many seconds at the end of the decoded piece are new audio. What comes before them repeats the end of the
   * previous piece, only so the decoder reaches the new part already warmed up. Undefined: all of it is new.
   */
  keepSeconds?: number
}

export interface PieceReader {
  /** The container, for the log. */
  kind: string
  /** How long the audio is, when the file says so. */
  seconds?: number
  next: () => AudioPiece | undefined
  /** How much of the file was handed out so far, from 0 to 1. */
  progress: () => number
}

export type ImportFailure = 'unsupported' | 'no-audio' | 'too-long' | 'too-long-for-format'

/** Why a file cannot be imported, for the message shown to the user. `minutes` comes with 'too-long-for-format'. */
export class AudioImportError extends Error {
  reason: ImportFailure
  minutes: number | undefined

  constructor(reason: ImportFailure, minutes?: number) {
    super(reason)
    this.reason = reason
    this.minutes = minutes
  }
}

export const unsupported = () => new AudioImportError('unsupported')

/** About how much audio goes in each piece: decoding one takes memory for this much sound at the file's own quality. */
export const PIECE_SECONDS = 60

interface Mark {
  offset: number
  time: number
}

/** Where a piece that starts at `time` begins to be read, so the decoder has `warmUp` of sound before it. */
export function warmStart(recent: Mark[], time: number, warmUp: number) {
  return recent.findLast((mark) => time - mark.time >= warmUp) ?? recent[0]
}

const MARKS_KEPT = 64

export function remember(recent: Mark[], mark: Mark) {
  recent.push(mark)
  if (recent.length > MARKS_KEPT) recent.shift()
}

// Compressing deletes the original recording, so it only happens to the meetings listed here: the ones transcribed while
// the setting was on, and the older ones once the user asks for it. A list that is lost leaves the recordings alone.
import fs from 'node:fs'
import { MEETING_ID, readIfExists } from './meeting-files.ts'

interface Saved {
  ids: string[]
  offerAnswered: boolean
}

const BYTES_KEPT = 0.1
const BYTES_WORTH_ASKING = 50e6

export const freedByCompressing = (wavBytes: number) => wavBytes * (1 - BYTES_KEPT)
export const isWorthAsking = (wavBytes: number) => freedByCompressing(wavBytes) >= BYTES_WORTH_ASKING

function parseSaved(text: string | undefined): Saved {
  try {
    const { ids, offerAnswered } = JSON.parse(text ?? '{}')
    return { ids: Array.isArray(ids) ? ids.filter((id) => MEETING_ID.test(id)) : [], offerAnswered: offerAnswered === true }
  } catch {
    return { ids: [], offerAnswered: false }
  }
}

export function createAudioToCompress(file: () => string) {
  const read = () => parseSaved(readIfExists(file()))
  const save = (changes: Partial<Saved>) => fs.writeFileSync(file(), JSON.stringify({ ...read(), ...changes }))

  return {
    ids: () => read().ids,
    add: (ids: string[]) => save({ ids: [...new Set([...read().ids, ...ids])] }),
    remove: (id: string) => save({ ids: read().ids.filter((other) => other !== id) }),
    clear: () => save({ ids: [] }),
    wasOfferAnswered: () => read().offerAnswered,
    answerOffer: () => save({ offerAnswered: true }),
  }
}

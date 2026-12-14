import { MEETING_SAMPLE_RATE, mixToMono, newAudio } from '../../../shared/pcm.ts'

/**
 * Decodes one piece of a file to the meeting's sound: 16 kHz, one channel. Rejects when Chromium cannot read it.
 * The offline context only lends its decoder, which resamples as it goes: nothing is ever played or rendered.
 */
export async function decodePiece(bytes: Uint8Array<ArrayBuffer>, keepSeconds: number | undefined) {
  const audio = await new OfflineAudioContext(1, 1, MEETING_SAMPLE_RATE).decodeAudioData(bytes.buffer)
  const channels = Array.from({ length: audio.numberOfChannels }, (_, channel) => audio.getChannelData(channel))
  return newAudio(mixToMono(channels), keepSeconds)
}

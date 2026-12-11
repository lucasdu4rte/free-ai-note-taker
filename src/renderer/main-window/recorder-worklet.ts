import { ACTIVITY_FRAME_SAMPLES, levelByte } from '../../shared/activity-track.ts'

declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

declare function registerProcessor(name: string, processor: new (options: AudioWorkletNodeOptions) => AudioWorkletProcessor): void

const CHUNK_SAMPLES = 4000 // 250 ms at 16 kHz
const LEVEL_SAMPLES = ACTIVITY_FRAME_SAMPLES // 50 ms, so the overlay's level bars move at about 20 fps

const rms = (sumSquares: number) => Math.sqrt(sumSquares / LEVEL_SAMPLES)

// Input 0 is the microphone and input 1, when the node has one, the system audio. The recording is their sum, the same
// mix Web Audio makes when both go into one input; keeping them apart until here is what lets each one be measured.
class Recorder extends AudioWorkletProcessor {
  chunk = new Float32Array(CHUNK_SAMPLES)
  offset = 0
  sumSquares = 0
  micSumSquares = 0
  systemSumSquares = 0
  levelSamples = 0
  activity: number[] = []
  tellsSourcesApart: boolean

  constructor({ numberOfInputs = 1 }: AudioWorkletNodeOptions) {
    super()
    this.tellsSourcesApart = numberOfInputs > 1
  }

  process(inputs: Float32Array[][]) {
    const [mic, system] = inputs.map((channels) => channels[0])
    const samples = (mic ?? system)?.length ?? 0
    for (let i = 0; i < samples; i++) {
      const micSample = mic?.[i] ?? 0
      const systemSample = system?.[i] ?? 0
      this.trackLevel(micSample, systemSample)
      this.chunk[this.offset++] = micSample + systemSample
      if (this.offset === CHUNK_SAMPLES) this.sendChunk()
    }
    return true
  }

  // A chunk is a whole number of level frames, so the activity sent with it covers exactly its samples.
  sendChunk() {
    this.port.postMessage(this.chunk)
    if (this.tellsSourcesApart) this.port.postMessage(Uint8Array.from(this.activity))
    this.chunk = new Float32Array(CHUNK_SAMPLES)
    this.offset = 0
    this.activity = []
  }

  trackLevel(micSample: number, systemSample: number) {
    const mixed = micSample + systemSample
    this.sumSquares += mixed * mixed
    this.micSumSquares += micSample * micSample
    this.systemSumSquares += systemSample * systemSample
    if (++this.levelSamples < LEVEL_SAMPLES) return
    this.port.postMessage(Math.min(1, rms(this.sumSquares) * 4))
    this.activity.push(levelByte(rms(this.micSumSquares)), levelByte(rms(this.systemSumSquares)))
    this.sumSquares = 0
    this.micSumSquares = 0
    this.systemSumSquares = 0
    this.levelSamples = 0
  }
}

registerProcessor('recorder', Recorder)

// sherpa-onnx-node ships no types. Only what this app uses is declared, after the JSDoc in node_modules/sherpa-onnx-node/types.js.
// It is a CommonJS module, so its API is reached through the default import; only the types are named exports.
declare module 'sherpa-onnx-node' {
  interface WaveObject {
    samples: Float32Array
    sampleRate: number
  }

  interface Waveform {
    samples: Float32Array
    sampleRate: number
  }

  interface FeatureConfig {
    sampleRate?: number
    featureDim?: number
  }

  interface SileroVadModelConfig {
    model?: string
    threshold?: number
    minSilenceDuration?: number
    minSpeechDuration?: number
    windowSize?: number
    maxSpeechDuration?: number
  }

  interface VadConfig {
    sileroVad?: SileroVadModelConfig
    sampleRate?: number
    numThreads?: number
    provider?: string
    debug?: boolean | number
  }

  /** `start` is the index of the segment's first sample, not a time. */
  interface SpeechSegment {
    start: number
    samples: Float32Array
  }

  interface OfflineTransducerModelConfig {
    encoder?: string
    decoder?: string
    joiner?: string
  }

  interface OfflineWhisperModelConfig {
    encoder?: string
    decoder?: string
    language?: string
    task?: string
    tailPaddings?: number
  }

  interface OfflineModelConfig {
    transducer?: OfflineTransducerModelConfig
    whisper?: OfflineWhisperModelConfig
    tokens?: string
    numThreads?: number
    debug?: boolean | number
    provider?: string
    modelType?: string
  }

  interface OfflineRecognizerConfig {
    featConfig?: FeatureConfig
    modelConfig?: OfflineModelConfig
  }

  interface OfflineRecognizerResult {
    lang: string
    emotion: string
    event: string
    text: string
    timestamps: number[]
    durations: number[]
    tokens: string[]
    ys_log_probs: number[]
    words: number[]
  }

  class Vad {
    constructor(config: VadConfig, bufferSizeInSeconds: number)
    config: VadConfig
    acceptWaveform(samples: Float32Array): void
    isEmpty(): boolean
    isDetected(): boolean
    pop(): void
    clear(): void
    front(enableExternalBuffer?: boolean): SpeechSegment
    reset(): void
    flush(): void
  }

  class OfflineStream {
    acceptWaveform(waveform: Waveform): void
    setOption(key: string, value: string): void
  }

  class OfflineRecognizer {
    constructor(config: OfflineRecognizerConfig)
    static createAsync(config: OfflineRecognizerConfig): Promise<OfflineRecognizer>
    config: OfflineRecognizerConfig
    createStream(hotwords?: string): OfflineStream
    setConfig(config: OfflineRecognizerConfig): void
    decode(stream: OfflineStream): void
    decodeAsync(stream: OfflineStream): Promise<OfflineRecognizerResult>
    getResult(stream: OfflineStream): OfflineRecognizerResult
  }

  const sherpa: {
    readWave(filename: string, enableExternalBuffer?: boolean): WaveObject
    Vad: typeof Vad
    OfflineRecognizer: typeof OfflineRecognizer
  }

  export default sherpa
  export type {
    FeatureConfig,
    OfflineModelConfig,
    OfflineRecognizer,
    OfflineRecognizerConfig,
    OfflineRecognizerResult,
    OfflineStream,
    OfflineTransducerModelConfig,
    OfflineWhisperModelConfig,
    SileroVadModelConfig,
    SpeechSegment,
    Vad,
    VadConfig,
    WaveObject,
    Waveform,
  }
}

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

  interface OfflineSpeakerDiarizationConfig {
    segmentation?: { pyannote?: { model?: string }; numThreads?: number; provider?: string; debug?: boolean | number }
    embedding?: SpeakerEmbeddingExtractorConfig
    clustering?: { numClusters?: number; threshold?: number }
    minDurationOn?: number
    minDurationOff?: number
  }
  /** `start` and `end` are in seconds. */
  interface SpeakerDiarizationSegment {
    start: number
    end: number
    speaker: number
  }
  class OfflineSpeakerDiarization {
    constructor(config: OfflineSpeakerDiarizationConfig)
    handle: unknown
    sampleRate: number
    process(samples: Float32Array): SpeakerDiarizationSegment[]
  }
  interface SpeakerEmbeddingExtractorConfig {
    model?: string
    numThreads?: number
    provider?: string
    debug?: boolean | number
  }
  class OnlineStream {
    acceptWaveform(waveform: Waveform): void
    inputFinished(): void
  }
  class SpeakerEmbeddingExtractor {
    constructor(config: SpeakerEmbeddingExtractorConfig)
    dim: number
    createStream(): OnlineStream
    isReady(stream: OnlineStream): boolean
    compute(stream: OnlineStream, enableExternalBuffer?: boolean): Float32Array
  }
  const sherpa: {
    readWave(filename: string, enableExternalBuffer?: boolean): WaveObject
    Vad: typeof Vad
    OfflineRecognizer: typeof OfflineRecognizer
    OfflineSpeakerDiarization: typeof OfflineSpeakerDiarization
    SpeakerEmbeddingExtractor: typeof SpeakerEmbeddingExtractor
  }

  export default sherpa
  export type {
    FeatureConfig,
    OfflineModelConfig,
    OfflineRecognizer,
    OfflineRecognizerConfig,
    OfflineRecognizerResult,
    OfflineSpeakerDiarization,
    OfflineSpeakerDiarizationConfig,
    OfflineStream,
    OfflineTransducerModelConfig,
    OfflineWhisperModelConfig,
    SileroVadModelConfig,
    SpeakerDiarizationSegment,
    SpeakerEmbeddingExtractor,
    SpeechSegment,
    Vad,
    VadConfig,
    WaveObject,
    Waveform,
  }
}

// The package's own wrapper only offers the blocking process(); the native function below reports how far it is.
declare module 'sherpa-onnx-node/addon.js' {
  import type { SpeakerDiarizationSegment } from 'sherpa-onnx-node'

  const addon: {
    offlineSpeakerDiarizationProcessAsync?: (handle: unknown, samples: Float32Array, onProgress: (processed: number, total: number) => void) => Promise<SpeakerDiarizationSegment[]>
  }
  export default addon
}

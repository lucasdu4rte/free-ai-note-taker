// Pure catalog shared by the main process, the settings window and the transcription worker, so it must not import Node or Electron modules.
const HUGGING_FACE = 'https://huggingface.co/csukuangfj/'

const hosted = <Files extends Record<string, string>>(repository: string, files: Files) =>
  Object.fromEntries(Object.entries(files).map(([name, file]) => [name, `${HUGGING_FACE}${repository}/resolve/main/${file}`])) as Record<keyof Files & string, string>

export const DEFAULT_LOCAL_MODEL = 'parakeet-v3'

// speed and accuracy are editorial 1-3 ratings that only compare these models with each other.
export type LocalEngine = 'transducer' | 'whisper'

export interface LocalModel {
  name: string
  engine: LocalEngine
  bytes: number
  languages: number
  speed: number
  accuracy: number
  files: Record<string, string>
}

export const LOCAL_MODELS: Record<string, LocalModel> = {
  'parakeet-v3': {
    name: 'NVIDIA Parakeet v3',
    engine: 'transducer',
    bytes: 670_600_000,
    languages: 25,
    speed: 3,
    accuracy: 2,
    files: hosted('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', { encoder: 'encoder.int8.onnx', decoder: 'decoder.int8.onnx', joiner: 'joiner.int8.onnx', tokens: 'tokens.txt' }),
  },
  'whisper-turbo': {
    name: 'Whisper Large v3 Turbo',
    engine: 'whisper',
    bytes: 1_036_600_000,
    languages: 99,
    speed: 1,
    accuracy: 3,
    files: hosted('sherpa-onnx-whisper-turbo', { encoder: 'turbo-encoder.int8.onnx', decoder: 'turbo-decoder.int8.onnx', tokens: 'turbo-tokens.txt' }),
  },
  'whisper-small': {
    name: 'Whisper Small',
    engine: 'whisper',
    bytes: 375_500_000,
    languages: 99,
    speed: 2,
    accuracy: 1,
    files: hosted('sherpa-onnx-whisper-small', { encoder: 'small-encoder.int8.onnx', decoder: 'small-decoder.int8.onnx', tokens: 'small-tokens.txt' }),
  },
}

// A saved model that no longer exists in the catalog must not stop the transcription.
export const localModelId = (id: string | undefined): string => (id !== undefined && LOCAL_MODELS[id] ? id : DEFAULT_LOCAL_MODEL)
export const localModel = (id: string | undefined): LocalModel => LOCAL_MODELS[localModelId(id)]!

// Parakeet detects the language of each stretch of speech by itself; Whisper accepts a hint.
export const acceptsLanguageHint = (id: string | undefined) => localModel(id).engine === 'whisper'

import { hasMessage, isContentLanguage, t } from './i18n.ts'
import { DEFAULT_LOCAL_MODEL } from './local-models.ts'
import { cleanSpeakerName } from './speakers.ts'
import { DEFAULT_SUMMARY_STYLE, MAX_SUMMARY_INSTRUCTIONS_CHARS, MAX_VOCABULARY_TEXT_CHARS, isSummaryStyle } from './summary-writing.ts'
import type { LlmConfig, Settings, TranscriptionConfig, TranscriptionMode } from './types.ts'

interface Preset {
  label: string
  baseURL?: string
  model?: string
  mode?: TranscriptionMode
  localModel?: string
  timeoutSeconds?: string
}

type Presets = Record<string, Preset>

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
const GROQ_URL = 'https://api.groq.com/openai/v1'
const OPENAI_URL = 'https://api.openai.com/v1'

// mode 'transcriptions' = OpenAI-style /audio/transcriptions; 'chat-audio' = audio sent to /chat/completions.
export const TRANSCRIPTION_PRESETS: Presets = {
  local: { label: 'Local', localModel: DEFAULT_LOCAL_MODEL },
  groq: { label: 'Groq: Whisper', baseURL: GROQ_URL, model: 'whisper-large-v3-turbo', mode: 'transcriptions' },
  gemini: { label: 'Google Gemini', baseURL: GEMINI_URL, model: 'gemini-3.8-flash', mode: 'chat-audio' },
  openai: { label: 'OpenAI', baseURL: OPENAI_URL, model: 'gpt-4o-mini-transcribe', mode: 'transcriptions' },
  custom: { label: 'OpenAI Compatível', baseURL: '', model: '', mode: 'transcriptions' },
}

export const LLM_PRESETS: Presets = {
  gemini: { label: 'Google Gemini', baseURL: GEMINI_URL, model: 'gemini-3.8-flash' },
  anthropic: { label: 'Anthropic', baseURL: 'https://api.anthropic.com', model: 'claude-haiku-5-5' },
  // A model running on the CPU can take minutes per block.
  ollama: { label: 'Ollama', baseURL: 'http://localhost:11434/v1', model: 'gemma3:4b', timeoutSeconds: '0' },
  groq: { label: 'Groq', baseURL: GROQ_URL, model: 'openai/gpt-oss-120b' },
  openai: { label: 'OpenAI', baseURL: OPENAI_URL, model: 'gpt-5.4-mini' },
  custom: { label: 'OpenAI Compatível', baseURL: '', model: '' },
  'anthropic-compatible': { label: 'Anthropic Compatível', baseURL: '', model: '' },
}

/** The cloud services that answer nothing without an API key. */
export const KEY_REQUIRED_PROVIDERS = new Set(['gemini', 'anthropic', 'openai', 'groq'])

export const providerLabel = (presets: Presets, provider: string) => (hasMessage(`provider.${provider}`) ? t(`provider.${provider}`) : (presets[provider]?.label ?? provider))

export function fromPreset(presets: Presets, provider: string): TranscriptionConfig {
  const { label, ...config } = presets[provider] ?? { label: provider }
  return { provider, apiKey: '', ...config }
}

// timeoutSeconds '0' means no limit. A saved provider missing from the presets must not stop the settings from loading.
const withTimeout = (config: Partial<LlmConfig> & { provider: string }) => ({ timeoutSeconds: LLM_PRESETS[config.provider]?.timeoutSeconds ?? '30', ...config }) as LlmConfig

export const llmFromPreset = (provider: string) => withTimeout(fromPreset(LLM_PRESETS, provider))

export const DEFAULT_SETTINGS: Settings = {
  transcription: fromPreset(TRANSCRIPTION_PRESETS, 'local'),
  transcriptionProfiles: {},
  llm: llmFromPreset('gemini'),
  llmFallbacks: [],
  llmProfiles: {},
  summaryLanguage: '',
  userName: '',
  tellParticipantsApart: true,
  recognizeVoices: false,
  summaryStyle: DEFAULT_SUMMARY_STYLE,
  summaryInstructions: '',
  vocabulary: '',
}

const savedText = (text: unknown, maxChars: number) => (typeof text === 'string' ? text.slice(0, maxChars) : '')

/** Settings as an older version may have left them on disk. */
export type SavedSettings = Pick<Settings, 'transcription' | 'llm'> & Partial<Settings>

// Settings saved before reserves existed have neither reserves nor a time limit.
// llmProfiles and transcriptionProfiles keep the last config of every provider, so switching away and back loses nothing.
export function withSettingsDefaults(saved: SavedSettings): Settings {
  const llm = withTimeout(saved.llm)
  const llmFallbacks = (saved.llmFallbacks ?? []).map(withTimeout)
  const llmProfiles = Object.fromEntries(Object.entries(saved.llmProfiles ?? {}).map(([provider, config]) => [provider, withTimeout(config)]))
  // Copies, not the same objects: saving encrypts each config's key once, and a shared object would be encrypted twice.
  for (const config of [llm, ...llmFallbacks]) llmProfiles[config.provider] = { ...config }
  const transcriptionProfiles = { ...saved.transcriptionProfiles }
  if (saved.transcription.provider) transcriptionProfiles[saved.transcription.provider] = { ...saved.transcription }
  const summaryLanguage = isContentLanguage(saved.summaryLanguage) ? saved.summaryLanguage : ''
  const userName = cleanSpeakerName(saved.userName)
  const summaryStyle = isSummaryStyle(saved.summaryStyle) ? saved.summaryStyle : DEFAULT_SUMMARY_STYLE
  const summaryInstructions = savedText(saved.summaryInstructions, MAX_SUMMARY_INSTRUCTIONS_CHARS)
  const vocabulary = savedText(saved.vocabulary, MAX_VOCABULARY_TEXT_CHARS)
  // Settings from before the choice existed have it on, as a new install does.
  const tellParticipantsApart = saved.tellParticipantsApart !== false
  const recognizeVoices = saved.recognizeVoices === true
  return { ...saved, transcriptionProfiles, llm, llmFallbacks, llmProfiles, summaryLanguage, userName, tellParticipantsApart, recognizeVoices, summaryStyle, summaryInstructions, vocabulary }
}

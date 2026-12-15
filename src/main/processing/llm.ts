import { completeWithClaude, listClaudeModels } from './anthropic.ts'
import { isAcceptableReview } from './review-check.ts'
import { isContentLanguage, languageName, t } from '../../shared/i18n.ts'
import { formatTime } from '../../shared/notes.ts'
import { hasOwnName, isParticipant, speakersIn } from '../../shared/speakers.ts'
import type { Moment } from '../../shared/moments.ts'
import type { SpeakerNames } from '../../shared/speakers.ts'
import type { LlmConfig, ModelListRequest, SettingsSection, TranscriptionConfig } from '../../shared/types.ts'

export type OnStatus = (status: string) => void

/** Limits of one request, spread on top of a saved config. `signal` is the user's cancel. */
export interface RequestLimits {
  retries?: number
  timeoutMs?: number
  signal?: AbortSignal
}

export type LlmRequestConfig = LlmConfig & RequestLimits
/** `expectedWords` is a hint of names and terms the audio may bring, for the services that take one. */
export type TranscriptionRequestConfig = TranscriptionConfig & RequestLimits & { expectedWords?: string }

/** Asks the services in line, as returned by `completeWithFallback`. `label` is the status shown while waiting. */
export type Complete = (system: string, text: string, label: string, onStatus?: OnStatus) => Promise<string>

/** Blocks reviewed by an earlier run, and where the ones reviewed by this run are kept. `unrevised` lists the blocks left as the raw text. */
export interface ReviewedBlocks {
  blocks: string[]
  unrevised?: number[]
  store: (blocks: string[], unrevised: number[]) => void
}

/** The instructions of the summary step: `summary` writes it, `notesGuidance` goes after the instructions for each part of a long meeting. */
export interface SummaryPrompts {
  summary: string
  notesGuidance: string
  /** Goes after the instructions of the requests that read the transcript itself, which the one that joins the notes of a long meeting does not. */
  transcriptGuidance?: string
}

/** An error for an HTTP answer that was not ok. A failure with no answer at all (timeout, dropped connection) is not one. */
export type HttpError = Error & { status: number }

export const isHttpError = (error: unknown): error is HttpError => error instanceof Error && 'status' in error && typeof error.status === 'number'

export type ChatContentPart = { type: 'text'; text: string } | { type: 'input_audio'; input_audio: { data: string; format: 'wav' } }

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatContentPart[]
}

interface ChatCompletion {
  choices: { message: { content: string } }[]
}

/** The body of a failed request. Gemini wraps it in an array. */
interface ErrorBody {
  error?: { message?: string }
  [index: number]: ErrorBody | undefined
}

interface OpenAiModelEntry {
  id: string
  created?: number
  active?: boolean
}

interface GeminiModelEntry {
  name?: string
  supportedGenerationMethods?: string[]
}

const CLEANUP_PROMPT = `Você recebe um trecho de transcrição automática de uma reunião, com marcações de tempo [mm:ss].
Corrija pontuação, maiúsculas, palavras reconhecidas errado (pelo contexto) e remova vícios de linguagem e repetições.
Não resuma, não acrescente nada e não mude o sentido. Mantenha todas as linhas, cada uma com a sua marcação de tempo, e o idioma original.
Quando a linha diz quem falou logo depois da marcação de tempo (como "Eu:" ou "Participantes:"), mantenha essa identificação exatamente como está, e não a acrescente às linhas que não a têm.
Responda apenas com o texto corrigido.`

// Sent when the first answer lost time marks or too much text.
const CLEANUP_RETRY_PROMPT = `${CLEANUP_PROMPT}
Atenção: devolva o trecho inteiro, linha por linha, cada linha começando com a mesma marcação de tempo do original. Não junte, não apague e não encurte linhas.`

const summaryLanguageInstruction = (language: string) => (isContentLanguage(language) ? `em ${languageName(language, 'pt-BR')}` : 'no idioma da reunião')

// The Portuguese headings below are only a template, so the model is told to write them in the summary's language too.
export const summaryPrompt = (
  language: string,
) => `Você escreve atas de reunião. A partir da transcrição, escreva em Markdown, ${summaryLanguageInstruction(language)}, inclusive os títulos das seções:

# Título curto da reunião (até 6 palavras)

## Resumo
3 a 6 frases com o objetivo e as conclusões.

## Decisões
- uma decisão por item

## Próximos passos
- [ ] tarefa — responsável, prazo (quando mencionados)

## Tópicos discutidos
- tópico: pontos principais

Use só o que está na transcrição. Omita seções sem conteúdo.`

const NOTES_PROMPT = `Você recebe uma parte da transcrição de uma reunião longa, com marcações de tempo [mm:ss].
Anote em Markdown, no idioma da reunião, só o que aparece nesta parte: assuntos, decisões, tarefas (com responsável e prazo quando mencionados) e números citados.
Seja breve, sem título nem introdução.`

// Goes after the prompt of whoever reads the transcript itself, and only for a transcript that says who spoke.
export function speakersInstruction(speakers: SpeakerNames | undefined) {
  if (!speakers) return ''
  const recordedBy = hasOwnName(speakers) ? `de ${speakers.me}, que gravou a reunião,` : 'de quem gravou a reunião'
  return `\nNa transcrição, as linhas que começam com "${speakers.me}:" são falas ${recordedBy} e ${whoTheOthersAre(speakers)}: use isso para atribuir cada tarefa e cada decisão a quem de fato a assumiu.`
}

/**
 * What the summary is told of the moments the user marked while recording. The notes are the user's own words about
 * the meeting, so they go in as they were typed.
 */
export function momentsInstruction(moments: Moment[]) {
  if (!moments.length) return ''
  const marked = moments.map(({ seconds, note }) => (note ? `[${formatTime(seconds)}] "${note.replaceAll('"', "'")}"` : `[${formatTime(seconds)}]`)).join('; ')
  return `\nQuem gravou marcou estes momentos da reunião como importantes, alguns com uma anotação própria entre aspas: ${marked}. Cada marca foi feita alguns segundos depois do que interessava. Garanta que o resumo cubra o que foi dito perto de cada uma, e trate as anotações como lembretes de quem gravou, não como falas da reunião.`
}

/** How a prompt says which lines are whose, for everyone but the user. */
export function whoTheOthersAre(speakers: SpeakerNames) {
  const participants = speakersIn(speakers)
    .filter(isParticipant)
    .map((participant) => `"${speakers[participant]}:"`)
  const asAGroup = `as que começam com "${speakers.others}:" são das outras pessoas`
  if (!participants.length) return asAGroup
  return `as que começam com ${participants.join(', ')} são cada uma de uma pessoa diferente entre as outras, e ${asAGroup} que não deu para distinguir`
}

const CLEANUP_BLOCK_CHARS = 4000
// About 15 minutes of talk: keeps every request under Groq's free per-minute token cap, small local context windows and the 30 s default limit.
const SUMMARY_BLOCK_CHARS = 12_000
const MAX_RETRIES = 3
const MAX_ROUNDS = 3
const ROUND_WAIT_MS = 10_000
// The settings test should answer fast with the real error instead of sitting through rate-limit retries.
const TEST_LIMITS = { retries: 0, timeoutMs: 30_000 }
const MODELS_TIMEOUT_MS = 10_000
const OLLAMA_MODELS_TIMEOUT_MS = 3000
// Gemini's model list also carries TTS, image, embedding, robotics and Live-only models that reject text /chat/completions.
const NON_CHAT_GEMINI_MODEL = /-(?:tts|image|embedding|robotics|computer-use|audio)(?:-|$)/i
const TRANSCRIPTION_MODEL = /whisper|transcribe/i
const OPENAI_CHAT_PREFIX = /^(?:gpt-|o\d|chatgpt-)/i
const OPENAI_NON_CHAT = /-(?:transcribe|tts|realtime|audio|image|embedding|moderation|instruct)(?:-|$)/i
const GROQ_NON_CHAT = /whisper|transcribe|tts|guard|embed|orpheus/i

const NOTHING_REVIEWED: ReviewedBlocks = { blocks: [], store: () => {} }

const keptRawStatus = (count: number) => t(count === 1 ? 'status.keptRaw.one' : 'status.keptRaw.many', { n: count })

// Every reviewed block goes to `reviewed.store`, so a run that stops halfway is resumed instead of paid for again.
// A block the AI cut short, summarized or answered with something else stays as the raw text, so nothing said is lost.
export async function cleanTranscript(transcript: string, complete: Complete, onStatus?: OnStatus, reviewed = NOTHING_REVIEWED, speakers?: SpeakerNames) {
  const blocks = splitIntoBlocks(transcript, CLEANUP_BLOCK_CHARS)
  const cleaned = reviewed.blocks.slice(0, blocks.length)
  const unrevised = (reviewed.unrevised ?? []).filter((index) => index < cleaned.length)
  for (let i = cleaned.length; i < blocks.length; i++) {
    const position = { i: i + 1, n: blocks.length }
    const keptSoFar = unrevised.length ? ` · ${keptRawStatus(unrevised.length)}` : ''
    const review = await reviewBlock(blocks[i], complete, [`${t('status.cleaning', position)}${keptSoFar}`, `${t('status.cleaningAgain', position)}${keptSoFar}`], onStatus, speakers)
    if (review === undefined) unrevised.push(i)
    cleaned.push(review ?? blocks[i])
    reviewed.store(cleaned, unrevised)
  }
  if (unrevised.length) onStatus?.(keptRawStatus(unrevised.length))
  return cleaned.join('\n')
}

async function reviewBlock(block: string, complete: Complete, [label, retryLabel]: [string, string], onStatus?: OnStatus, speakers?: SpeakerNames) {
  const review = await complete(CLEANUP_PROMPT, block, label, onStatus)
  if (isAcceptableReview(block, review, speakers)) return review
  const secondReview = await complete(CLEANUP_RETRY_PROMPT, block, retryLabel, onStatus)
  return isAcceptableReview(block, secondReview, speakers) ? secondReview : undefined
}

// language '' writes the summary in the language spoken in the meeting.
export async function summarize(transcript: string, complete: Complete, onStatus?: OnStatus, language = '', prompts: SummaryPrompts = { summary: summaryPrompt(language), notesGuidance: '' }) {
  const prompt = prompts.summary
  const transcriptGuidance = prompts.transcriptGuidance ?? ''
  const blocks = splitIntoBlocks(transcript, SUMMARY_BLOCK_CHARS)
  if (blocks.length <= 1) return complete(`${prompt}${transcriptGuidance}`, transcript, t('status.summarizing'), onStatus)
  const notes = []
  for (const [i, block] of blocks.entries()) {
    notes.push(await complete(`${NOTES_PROMPT}${prompts.notesGuidance}${transcriptGuidance}`, block, t('status.summarizingPart', { i: i + 1, n: blocks.length }), onStatus))
  }
  return complete(prompt, notes.join('\n\n'), t('status.joiningSummary'), onStatus)
}

// A wrong key, an empty balance or an unknown model will not fix itself, unlike a timeout, a rate limit or a server error.
const isPermanentFailure = (error: unknown) => isHttpError(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429

const startingAt = <Item>(items: Item[], first: Item) => {
  const index = Math.max(0, items.indexOf(first))
  return [...items.slice(index), ...items.slice(0, index)]
}

// The meeting stays on the service that answered, so a service that is down is not tried again for every block.
// A service that only hiccuped stays in line: when the others fail too it gets another round instead of sinking the whole step.
export function completeWithFallback(configs: LlmRequestConfig[], { roundWaitMs = ROUND_WAIT_MS } = {}): Complete {
  const rounds = configs.length > 1 ? MAX_ROUNDS : 1
  let available = configs
  let preferred = configs[0]
  return async (system, text, label, onStatus = () => {}) => {
    const failures = new Map<string, string>()
    for (let round = 1; ; round++) {
      for (const config of startingAt(available, preferred)) {
        onStatus(`${label} · ${config.model}${config === configs[0] ? '' : ' (fallback)'}`)
        try {
          const answer = await complete(withRequestLimits(config, configs.length === 1), system, text)
          preferred = config
          return answer
        } catch (error) {
          if (config.signal?.aborted) throw error
          failures.set(config.model, error instanceof Error ? error.message : String(error))
          if (isPermanentFailure(error)) available = available.filter((other) => other !== config)
        }
      }
      if (!available.length || round === rounds) throw new Error([...failures].map(([model, message]) => `${model}: ${message}`).join(' · '))
      await sleep(roundWaitMs * round, configs[0].signal)
    }
  }
}

// With a reserve in line, a failing service hands over at once instead of ~60 s of backoff.
export const withRequestLimits = (config: LlmRequestConfig, isOnlyService: boolean): LlmRequestConfig => ({
  ...config,
  retries: isOnlyService ? MAX_RETRIES : 0,
  timeoutMs: Number(config.timeoutSeconds) * 1000 || undefined,
})

export const withTestLimits = <Config extends LlmConfig | TranscriptionConfig>(config: Config) => ({ ...config, ...TEST_LIMITS })

export function testLlm(config: LlmConfig) {
  return complete(withTestLimits(config), 'Responda apenas com a palavra OK.', 'Teste de conexão.')
}

const ANTHROPIC_API_PROVIDERS = ['anthropic', 'anthropic-compatible']
const stripModelsPrefix = (name = '') => name.replace(/^models\//, '')
const isGeminiChatId = (id: string) => id.startsWith('gemini-') && !NON_CHAT_GEMINI_MODEL.test(id)
const isGeminiChatModel = (model: GeminiModelEntry) => model.supportedGenerationMethods?.includes('generateContent') && isGeminiChatId(stripModelsPrefix(model.name))
const geminiVersion = (id: string) => Number(id.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] ?? -1)
const isGeminiLatestAlias = (id: string) => /^gemini-(?:flash|pro)-latest$/i.test(id)
const geminiSupportsLowEffort = (id = '') => !id.includes('-lite') && (geminiVersion(id) >= 2.5 || isGeminiLatestAlias(id))
const uniqueIds = (models: OpenAiModelEntry[]) => [...new Set(models.map((model) => model.id).filter(Boolean))]

function compareGeminiModels(a: string, b: string) {
  const versionDiff = geminiVersion(b) - geminiVersion(a)
  if (versionDiff) return versionDiff
  return a.localeCompare(b, undefined, { numeric: true })
}

function compareByNewest(a: OpenAiModelEntry, b: OpenAiModelEntry) {
  const createdDiff = (b.created ?? 0) - (a.created ?? 0)
  if (createdDiff) return createdDiff
  return a.id.localeCompare(b.id, undefined, { numeric: true })
}

export function listModels({ provider, baseURL, apiKey, section = 'llm' }: ModelListRequest, { timeoutMs }: { timeoutMs?: number } = {}): Promise<string[]> {
  const limit = timeoutMs ?? (provider === 'ollama' ? OLLAMA_MODELS_TIMEOUT_MS : MODELS_TIMEOUT_MS)
  if (ANTHROPIC_API_PROVIDERS.includes(provider)) return listClaudeModels({ apiKey, baseURL, timeoutMs: limit })
  if (provider === 'gemini') return listGeminiModels(baseURL, apiKey, limit)
  if (provider === 'openai') return listOpenAiProviderModels(baseURL, apiKey, section, limit)
  if (provider === 'groq') return listGroqModels(baseURL, apiKey, section, limit)
  return listCompatibleModels(baseURL, apiKey, limit)
}

async function fetchOpenAiModelEntries(baseURL: string, apiKey: string, timeoutMs: number) {
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  const data = (await getJson(`${baseURL.replace(/\/+$/, '')}/models`, headers, timeoutMs)) as { data?: OpenAiModelEntry[] } | null
  if (!Array.isArray(data?.data)) throw new Error('HTTP 404')
  return data.data
}

async function listCompatibleModels(baseURL: string, apiKey: string, timeoutMs: number) {
  const entries = await fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs)
  return uniqueIds(entries).sort()
}

async function listOpenAiProviderModels(baseURL: string, apiKey: string, section: SettingsSection, timeoutMs: number) {
  const entries = await fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs)
  const keep =
    section === 'transcription' ? (model: OpenAiModelEntry) => TRANSCRIPTION_MODEL.test(model.id) : (model: OpenAiModelEntry) => OPENAI_CHAT_PREFIX.test(model.id) && !OPENAI_NON_CHAT.test(model.id)
  return uniqueIds(entries.filter(keep).sort(compareByNewest))
}

async function listGroqModels(baseURL: string, apiKey: string, section: SettingsSection, timeoutMs: number) {
  const entries = (await fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs)).filter((model) => model.active !== false)
  const keep = section === 'transcription' ? (model: OpenAiModelEntry) => TRANSCRIPTION_MODEL.test(model.id) : (model: OpenAiModelEntry) => !GROQ_NON_CHAT.test(model.id)
  return uniqueIds(entries.filter(keep).sort(compareByNewest))
}

// The native /v1beta/models endpoint paginates and marks chat models with supportedGenerationMethods, which the
// OpenAI-shaped /models lacks, so it is tried on every Gemini baseURL; proxies that reject it fall back to /models.
async function listGeminiModels(baseURL: string, apiKey: string, timeoutMs: number) {
  const clean = baseURL.replace(/\/+$/, '')
  const nativeRoot = clean.endsWith('/openai') ? clean.slice(0, -'/openai'.length) : clean
  const nativeIds = await fetchNativeGeminiModels(nativeRoot, apiKey, timeoutMs)
  if (nativeIds?.length) return [...new Set(nativeIds)].sort(compareGeminiModels)
  const entries = await fetchOpenAiModelEntries(clean, apiKey, timeoutMs)
  return [...new Set(entries.map((model) => stripModelsPrefix(model.id)).filter(isGeminiChatId))].sort(compareGeminiModels)
}

async function fetchNativeGeminiModels(rootUrl: string, apiKey: string, timeoutMs: number) {
  const ids: string[] = []
  let pageToken = ''
  do {
    const query = new URLSearchParams(pageToken ? { pageSize: '1000', pageToken } : { pageSize: '1000' })
    const response = await fetch(`${rootUrl}/models?${query}`, {
      headers: apiKey ? { 'x-goog-api-key': apiKey } : {},
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status === 404 && !pageToken) return null
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = (await response.json()) as { models?: GeminiModelEntry[]; nextPageToken?: string }
    ids.push(...(data.models ?? []).filter(isGeminiChatModel).map((model) => stripModelsPrefix(model.name)))
    pageToken = data.nextPageToken ?? ''
  } while (pageToken)
  return ids
}

async function getJson(url: string, headers: Record<string, string>, timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

function complete(config: LlmRequestConfig, system: string, text: string) {
  if (ANTHROPIC_API_PROVIDERS.includes(config.provider)) return completeWithClaude(config, system, text)
  return chat(config, [
    { role: 'system', content: system },
    { role: 'user', content: text },
  ])
}

export function splitIntoBlocks(text: string, maxChars: number) {
  const blocks = []
  let current = ''
  for (const line of text.split('\n')) {
    if (current && current.length + line.length > maxChars) {
      blocks.push(current)
      current = ''
    }
    current += (current ? '\n' : '') + line
  }
  if (current) blocks.push(current)
  return blocks
}

export async function chat(config: LlmRequestConfig | TranscriptionRequestConfig, messages: ChatMessage[]) {
  // Gemini 2.5+ thinking models default to medium/high reasoning, which can exceed 30 s when rewriting a full transcript block.
  const reasoning = config.provider === 'gemini' && geminiSupportsLowEffort(config.model) ? { reasoning_effort: 'low' } : {}
  const data = (await postJson(`${config.baseURL}/chat/completions`, config.apiKey, JSON.stringify({ model: config.model, ...reasoning, messages }), config)) as ChatCompletion
  // Reasoning models served by Ollama/Groq may inline their thinking.
  return data.choices[0].message.content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
}

// Free tiers (Gemini, Groq) answer 429 often, so rate limits and server errors are retried with backoff.
// signal is the user's cancel; it stops the request and any wait between retries right away.
export async function postJson(url: string, apiKey: string, body: string | FormData, { retries = MAX_RETRIES, timeoutMs, signal }: RequestLimits = {}): Promise<unknown> {
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  if (typeof body === 'string') headers['Content-Type'] = 'application/json'
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
  const abort = AbortSignal.any([timeout, signal].filter(Boolean) as AbortSignal[])
  const res = await fetch(url, { method: 'POST', headers, body, signal: abort }).catch((error) => {
    signal?.throwIfAborted()
    if (!timeout?.aborted) throw error
    throw new Error(t('error.noResponse', { host: new URL(url).host, seconds: timeoutMs! / 1000 }))
  })
  const data = await res.json().catch(() => null)
  if (res.ok) return data

  const retryable = res.status === 429 || res.status >= 500
  if (retryable && retries > 0) {
    const attempt = MAX_RETRIES - retries + 1
    const retryAfterSeconds = Number(res.headers.get('retry-after')) || 10 * attempt
    await sleep(retryAfterSeconds * 1000, signal)
    return postJson(url, apiKey, body, { retries: retries - 1, timeoutMs, signal })
  }
  const failure = data as ErrorBody | null
  const detail = failure?.error?.message ?? failure?.[0]?.error?.message ?? JSON.stringify(data)
  throw Object.assign(new Error(t('error.http', { host: new URL(url).host, status: res.status, detail })), { status: res.status }) satisfies HttpError
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

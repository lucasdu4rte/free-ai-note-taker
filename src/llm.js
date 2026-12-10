import { completeWithClaude, listClaudeModels } from './anthropic.js'
import { isContentLanguage, languageName, t } from './i18n.js'

const CLEANUP_PROMPT = `Você recebe um trecho de transcrição automática de uma reunião, com marcações de tempo [mm:ss].
Corrija pontuação, maiúsculas, palavras reconhecidas errado (pelo contexto) e remova vícios de linguagem e repetições.
Não resuma, não acrescente nada e não mude o sentido. Mantenha as marcações de tempo e o idioma original.
Responda apenas com o texto corrigido.`

const summaryLanguageInstruction = (language) => (isContentLanguage(language) ? `em ${languageName(language, 'pt-BR')}` : 'no idioma da reunião')

// The Portuguese headings below are only a template, so the model is told to write them in the summary's language too.
export const summaryPrompt = (language) => `Você escreve atas de reunião. A partir da transcrição, escreva em Markdown, ${summaryLanguageInstruction(language)}, inclusive os títulos das seções:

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

const NOTHING_REVIEWED = { blocks: [], store: () => {} }

// Every reviewed block goes to `reviewed.store`, so a run that stops halfway is resumed instead of paid for again.
export async function cleanTranscript(transcript, complete, onStatus, reviewed = NOTHING_REVIEWED) {
  const blocks = splitIntoBlocks(transcript, CLEANUP_BLOCK_CHARS)
  const cleaned = reviewed.blocks.slice(0, blocks.length)
  for (let i = cleaned.length; i < blocks.length; i++) {
    cleaned.push(await complete(CLEANUP_PROMPT, blocks[i], t('status.cleaning', { i: i + 1, n: blocks.length }), onStatus))
    reviewed.store(cleaned)
  }
  return cleaned.join('\n')
}

// language '' writes the summary in the language spoken in the meeting.
export async function summarize(transcript, complete, onStatus, language = '') {
  const prompt = summaryPrompt(language)
  const blocks = splitIntoBlocks(transcript, SUMMARY_BLOCK_CHARS)
  if (blocks.length <= 1) return complete(prompt, transcript, t('status.summarizing'), onStatus)
  const notes = []
  for (const [i, block] of blocks.entries()) {
    notes.push(await complete(NOTES_PROMPT, block, t('status.summarizingPart', { i: i + 1, n: blocks.length }), onStatus))
  }
  return complete(prompt, notes.join('\n\n'), t('status.joiningSummary'), onStatus)
}

// A wrong key, an empty balance or an unknown model will not fix itself, unlike a timeout, a rate limit or a server error.
const isPermanentFailure = (error) => error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429

const startingAt = (items, first) => {
  const index = Math.max(0, items.indexOf(first))
  return [...items.slice(index), ...items.slice(0, index)]
}

// The meeting stays on the service that answered, so a service that is down is not tried again for every block.
// A service that only hiccuped stays in line: when the others fail too it gets another round instead of sinking the whole step.
export function completeWithFallback(configs, { roundWaitMs = ROUND_WAIT_MS } = {}) {
  const rounds = configs.length > 1 ? MAX_ROUNDS : 1
  let available = configs
  let preferred = configs[0]
  return async (system, text, label, onStatus = () => {}) => {
    const failures = new Map()
    for (let round = 1; ; round++) {
      for (const config of startingAt(available, preferred)) {
        onStatus(`${label} · ${config.model}${config === configs[0] ? '' : ' (fallback)'}`)
        try {
          const answer = await complete(withRequestLimits(config, configs.length === 1), system, text)
          preferred = config
          return answer
        } catch (error) {
          if (config.signal?.aborted) throw error
          failures.set(config.model, error.message)
          if (isPermanentFailure(error)) available = available.filter((other) => other !== config)
        }
      }
      if (!available.length || round === rounds) throw new Error([...failures].map(([model, message]) => `${model}: ${message}`).join(' · '))
      await sleep(roundWaitMs * round, configs[0].signal)
    }
  }
}

// With a reserve in line, a failing service hands over at once instead of ~60 s of backoff.
export const withRequestLimits = (config, isOnlyService) => ({
  ...config,
  retries: isOnlyService ? MAX_RETRIES : 0,
  timeoutMs: Number(config.timeoutSeconds) * 1000 || undefined,
})

export const withTestLimits = (config) => ({ ...config, ...TEST_LIMITS })

export function testLlm(config) {
  return complete(withTestLimits(config), 'Responda apenas com a palavra OK.', 'Teste de conexão.')
}

const ANTHROPIC_API_PROVIDERS = ['anthropic', 'anthropic-compatible']
const stripModelsPrefix = (name = '') => name.replace(/^models\//, '')
const isGeminiChatId = (id) => id.startsWith('gemini-') && !NON_CHAT_GEMINI_MODEL.test(id)
const isGeminiChatModel = (model) => model.supportedGenerationMethods?.includes('generateContent') && isGeminiChatId(stripModelsPrefix(model.name))
const geminiVersion = (id) => Number(id.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] ?? -1)
const isGeminiLatestAlias = (id) => /^gemini-(?:flash|pro)-latest$/i.test(id)
const geminiSupportsLowEffort = (id = '') => !id.includes('-lite') && (geminiVersion(id) >= 2.5 || isGeminiLatestAlias(id))
const uniqueIds = (models) => [...new Set(models.map((model) => model.id).filter(Boolean))]

function compareGeminiModels(a, b) {
  const versionDiff = geminiVersion(b) - geminiVersion(a)
  if (versionDiff) return versionDiff
  return a.localeCompare(b, undefined, { numeric: true })
}

function compareByNewest(a, b) {
  const createdDiff = (b.created ?? 0) - (a.created ?? 0)
  if (createdDiff) return createdDiff
  return a.id.localeCompare(b.id, undefined, { numeric: true })
}

export function listModels({ provider, baseURL, apiKey, section = 'llm' }, { timeoutMs } = {}) {
  const limit = timeoutMs ?? (provider === 'ollama' ? OLLAMA_MODELS_TIMEOUT_MS : MODELS_TIMEOUT_MS)
  if (ANTHROPIC_API_PROVIDERS.includes(provider)) return listClaudeModels({ apiKey, baseURL, timeoutMs: limit })
  if (provider === 'gemini') return listGeminiModels(baseURL, apiKey, limit)
  if (provider === 'openai') return listOpenAiProviderModels(baseURL, apiKey, section, limit)
  if (provider === 'groq') return listGroqModels(baseURL, apiKey, section, limit)
  return listCompatibleModels(baseURL, apiKey, limit)
}

async function fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs) {
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  const data = await getJson(`${baseURL.replace(/\/+$/, '')}/models`, headers, timeoutMs)
  if (!Array.isArray(data?.data)) throw new Error('HTTP 404')
  return data.data
}

async function listCompatibleModels(baseURL, apiKey, timeoutMs) {
  const entries = await fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs)
  return uniqueIds(entries).sort()
}

async function listOpenAiProviderModels(baseURL, apiKey, section, timeoutMs) {
  const entries = await fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs)
  const keep =
    section === 'transcription'
      ? (model) => TRANSCRIPTION_MODEL.test(model.id)
      : (model) => OPENAI_CHAT_PREFIX.test(model.id) && !OPENAI_NON_CHAT.test(model.id)
  return uniqueIds(entries.filter(keep).sort(compareByNewest))
}

async function listGroqModels(baseURL, apiKey, section, timeoutMs) {
  const entries = (await fetchOpenAiModelEntries(baseURL, apiKey, timeoutMs)).filter((model) => model.active !== false)
  const keep = section === 'transcription' ? (model) => TRANSCRIPTION_MODEL.test(model.id) : (model) => !GROQ_NON_CHAT.test(model.id)
  return uniqueIds(entries.filter(keep).sort(compareByNewest))
}

// The native /v1beta/models endpoint paginates and marks chat models with supportedGenerationMethods, which the
// OpenAI-shaped /models lacks, so it is tried on every Gemini baseURL; proxies that reject it fall back to /models.
async function listGeminiModels(baseURL, apiKey, timeoutMs) {
  const clean = baseURL.replace(/\/+$/, '')
  const nativeRoot = clean.endsWith('/openai') ? clean.slice(0, -'/openai'.length) : clean
  const nativeIds = await fetchNativeGeminiModels(nativeRoot, apiKey, timeoutMs)
  if (nativeIds?.length) return [...new Set(nativeIds)].sort(compareGeminiModels)
  const entries = await fetchOpenAiModelEntries(clean, apiKey, timeoutMs)
  return [...new Set(entries.map((model) => stripModelsPrefix(model.id)).filter(isGeminiChatId))].sort(compareGeminiModels)
}

async function fetchNativeGeminiModels(rootUrl, apiKey, timeoutMs) {
  const ids = []
  let pageToken = ''
  do {
    const query = new URLSearchParams(pageToken ? { pageSize: '1000', pageToken } : { pageSize: '1000' })
    const response = await fetch(`${rootUrl}/models?${query}`, {
      headers: apiKey ? { 'x-goog-api-key': apiKey } : {},
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status === 404 && !pageToken) return null
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    ids.push(...(data.models ?? []).filter(isGeminiChatModel).map((model) => stripModelsPrefix(model.name)))
    pageToken = data.nextPageToken ?? ''
  } while (pageToken)
  return ids
}

async function getJson(url, headers, timeoutMs) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

function complete(config, system, text) {
  if (ANTHROPIC_API_PROVIDERS.includes(config.provider)) return completeWithClaude(config, system, text)
  return chat(config, [{ role: 'system', content: system }, { role: 'user', content: text }])
}

export function splitIntoBlocks(text, maxChars) {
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

export async function chat(config, messages) {
  // Gemini 2.5+ thinking models default to medium/high reasoning, which can exceed 30 s when rewriting a full transcript block.
  const reasoning = config.provider === 'gemini' && geminiSupportsLowEffort(config.model) ? { reasoning_effort: 'low' } : {}
  const data = await postJson(`${config.baseURL}/chat/completions`, config.apiKey, JSON.stringify({ model: config.model, ...reasoning, messages }), config)
  // Reasoning models served by Ollama/Groq may inline their thinking.
  return data.choices[0].message.content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
}

// Free tiers (Gemini, Groq) answer 429 often, so rate limits and server errors are retried with backoff.
// signal is the user's cancel; it stops the request and any wait between retries right away.
export async function postJson(url, apiKey, body, { retries = MAX_RETRIES, timeoutMs, signal } = {}) {
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  if (typeof body === 'string') headers['Content-Type'] = 'application/json'
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined
  const abort = AbortSignal.any([timeout, signal].filter(Boolean))
  const res = await fetch(url, { method: 'POST', headers, body, signal: abort }).catch((error) => {
    signal?.throwIfAborted()
    if (!timeout?.aborted) throw error
    throw new Error(t('error.noResponse', { host: new URL(url).host, seconds: timeoutMs / 1000 }))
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
  const detail = data?.error?.message ?? data?.[0]?.error?.message ?? JSON.stringify(data)
  throw Object.assign(new Error(t('error.http', { host: new URL(url).host, status: res.status, detail })), { status: res.status })
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })
}

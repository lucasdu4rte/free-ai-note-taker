import Anthropic from '@anthropic-ai/sdk'
import type { LlmRequestConfig } from './llm.ts'

type ClaudeOptions = Pick<Anthropic.MessageCreateParamsNonStreaming, 'max_tokens' | 'output_config'>

const CLAUDE_OPTIONS: ClaudeOptions = { max_tokens: 16000, output_config: { effort: 'medium' } }
// Anthropic-compatible servers (DeepSeek, Kimi, MiniMax...) may reject Claude-only options or cap output lower.
const COMPATIBLE_OPTIONS: ClaudeOptions = { max_tokens: 8192 }

export async function completeWithClaude(config: LlmRequestConfig, system: string, text: string) {
  // Built per call so it picks up the global fetch that main.js points at Electron's proxy-aware net.fetch.
  const client = new Anthropic({ apiKey: config.apiKey, baseURL: config.baseURL || undefined, maxRetries: config.retries, timeout: config.timeoutMs })
  const response = await client.messages.create(
    {
      model: config.model,
      ...(config.provider === 'anthropic' ? CLAUDE_OPTIONS : COMPATIBLE_OPTIONS),
      system,
      messages: [{ role: 'user', content: text }],
    },
    { signal: config.signal },
  )
  if (response.stop_reason === 'refusal') {
    throw new Error(`O Claude recusou o pedido (${response.stop_details?.category ?? 'sem categoria'}).`)
  }
  // A truncated cleanup would silently drop part of the meeting.
  if (response.stop_reason === 'max_tokens') throw new Error('A resposta do Claude foi cortada no limite de tokens.')
  return response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim()
}

export async function listClaudeModels({ apiKey, baseURL, timeoutMs }: { apiKey: string; baseURL: string; timeoutMs: number }) {
  const client = new Anthropic({ apiKey, baseURL: baseURL || undefined, maxRetries: 0, timeout: timeoutMs })
  const models: Anthropic.ModelInfo[] = []
  try {
    for await (const model of client.models.list({ limit: 1000 })) models.push(model)
  } catch (error) {
    if (error instanceof Anthropic.APIError && error.status) throw new Error(`HTTP ${error.status}`)
    throw error
  }
  const active = models.filter((model) => model.lifecycle !== 'retired' && model.lifecycle !== 'deprecated')
  const usable = active.length ? active : models.filter((model) => model.lifecycle !== 'retired')
  return usable.map((model) => model.id)
}

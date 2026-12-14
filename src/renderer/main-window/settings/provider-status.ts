import { activateLlm } from './llm-chain.ts'
import { renderAttention, renderStatus, selection } from './providers.ts'
import type { ProviderRow, ProviderStatus } from './providers.ts'

export function setStatus(group: ProviderRow, status: ProviderStatus) {
  group.dataset.status = status
  renderStatus(group)
  const connected = status === 'ok' || status === 'unknown'
  if (connected && group.dataset.section === 'llm' && selection.pendingLlm === group.dataset.provider) return activateLlm(selection.pendingLlm)
  renderAttention()
}

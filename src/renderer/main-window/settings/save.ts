import { t } from '../../../shared/i18n.ts'
import { localModel } from '../../../shared/local-models.ts'
import { LLM_PRESETS, TRANSCRIPTION_PRESETS, providerLabel } from '../../../shared/presets.ts'
import type { Settings, SettingsSection } from '../../../shared/types.ts'
import { $, api } from '../dom.ts'
import { renderMeetingSummaryLanguage } from '../meetings/summary-language.ts'
import { renderMeetingSummaryStyle } from '../meetings/summary-style.ts'
import { showSaveState } from '../save-state.ts'
import { state } from '../state.ts'
import { groupOf, groupsOf, readConfig, selection } from './providers.ts'
import type { ProviderRow } from './providers.ts'
import { readSummaryWriting } from './summary-writing.ts'

export const SAVE_DELAY_MS = 400
let saveTimer: number | undefined

const profilesOf = (section: SettingsSection) => Object.fromEntries(groupsOf(section).map((group) => [group.dataset.provider, readConfig(group)]))
export const transcriptionConfig = (group: ProviderRow) => ({ ...readConfig(group), language: $<HTMLSelectElement>('#audio-language').value })

export function readSettings(): Settings {
  const [llm, ...llmFallbacks] = selection.llmChain.map((provider) => readConfig(groupOf('llm', provider)))
  return {
    transcription: transcriptionConfig(groupOf('transcription', selection.activeTranscription)),
    transcriptionProfiles: profilesOf('transcription'),
    llm,
    llmFallbacks,
    llmProfiles: profilesOf('llm'),
    summaryLanguage: $<HTMLSelectElement>('#summary-language').value,
    userName: $<HTMLInputElement>('#user-name').value,
    tellParticipantsApart: $<HTMLInputElement>('#tell-participants-apart').checked,
    recognizeVoices: $<HTMLInputElement>('#recognize-voices').checked,
    ...readSummaryWriting(),
  }
}

async function saveForm() {
  const settings = readSettings()
  try {
    await api.saveSettings(settings)
  } catch (error) {
    showSaveState(t('save.failed', { error: (error as Error).message }), true)
    return
  }
  state.settingsSummaryLanguage = settings.summaryLanguage
  renderMeetingSummaryLanguage()
  state.settingsSummaryStyle = settings.summaryStyle
  renderMeetingSummaryStyle()
  renderProviderLabels(settings)
  showSaveState(t('save.done'))
}

export function saveSoon() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveForm, SAVE_DELAY_MS)
}

export function renderProviderLabels(settings: Settings) {
  const { provider, localModel: model } = settings.transcription
  const transcription = providerLabel(TRANSCRIPTION_PRESETS, provider)
  $('#asr-label').textContent = provider === 'local' ? `${transcription}: ${localModel(model).name}` : transcription
  $('#llm-label').textContent = providerLabel(LLM_PRESETS, settings.llm.provider)
}

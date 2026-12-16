import { setLocale, t } from '../../shared/i18n.ts'
import { translateStatic } from '../i18n-dom.ts'
import { renderLibraryAsk } from './ask/ask-library.ts'
import { redrawBackup } from './backup/backup.ts'
import { redrawCli } from './cli.ts'
import { syncCombobox } from './combobox.ts'
import { redrawDiagnostics } from './diagnostics.ts'
import { $, api } from './dom.ts'
import { errorText } from './format.ts'
import { redrawAudioImport } from './import/audio-import.ts'
import { redrawCompression } from './meetings/compression.ts'
import { showMeeting } from './meetings/detail.ts'
import { renderList } from './meetings/list.ts'
import { refreshAudioDevices } from './recording/devices.ts'
import { renderRecordState } from './recording/record-button.ts'
import { showSaveState } from './save-state.ts'
import { renderLlmList } from './settings/llm-chain.ts'
import { loadModels } from './settings/models.ts'
import { allGroups, form, renderProviderRow } from './settings/providers.ts'
import { readSettings, renderProviderLabels } from './settings/save.ts'
import { renderLanguageOptions } from './settings/settings.ts'
import { redrawSummaryWriting } from './settings/summary-writing.ts'
import { testLabel } from './settings/test-connection.ts'
import { renderTranscriptionList } from './settings/transcription.ts'
import { redrawShortcut } from './shortcut.ts'
import { redrawTasks } from './tasks/tasks.ts'
import { state } from './state.ts'
import { redrawUpdateResult } from './updates.ts'

export async function loadUiLanguage() {
  const uiLanguage = await api.uiLanguage()
  state.uiLanguagePreference = uiLanguage.preference
  setLocale(uiLanguage.locale)
  document.documentElement.lang = uiLanguage.locale
  if (api.platform === 'darwin') {
    $('#output-row [data-i18n="output.label"]').dataset.i18n = 'output.labelMac'
    $('#open-sound-settings').dataset.i18n = 'output.openMac'
  }
  translateStatic(document)
  translateStatic($<HTMLTemplateElement>('#provider-template').content)
}

async function changeUiLanguage() {
  state.uiLanguagePreference = $<HTMLSelectElement>('#ui-language').value
  try {
    applyUiLanguage(await api.setUiLanguage(state.uiLanguagePreference))
    showSaveState(t('save.done'))
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
  }
}

// Redraws everything already on screen; messages that only show for a moment keep the language they appeared in.
function applyUiLanguage(locale: string) {
  setLocale(locale)
  document.documentElement.lang = locale
  translateStatic(document)
  translateStatic($<HTMLTemplateElement>('#provider-template').content)
  allGroups().forEach(renderProviderRow)
  renderLanguageOptions()
  redrawSummaryWriting()
  renderTranscriptionList()
  renderLlmList()
  allGroups().forEach(loadModels)
  for (const button of form.querySelectorAll('[data-action=test].loading')) testLabel(button).textContent = t('action.cancel')
  document.querySelectorAll('select').forEach(syncCombobox)
  redrawShortcut()
  redrawUpdateResult()
  redrawDiagnostics()
  redrawCli()
  redrawBackup()
  redrawCompression()
  redrawAudioImport()
  renderProviderLabels(readSettings())
  renderRecordState()
  renderList()
  redrawTasks()
  renderLibraryAsk()
  if (state.selectedId) showMeeting(state.selectedId)
  refreshAudioDevices()
}

export function initUiLanguage() {
  $('#ui-language').onchange = changeUiLanguage
}

import { t } from '../../../shared/i18n.ts'
import { fillSelect } from '../combobox.ts'
import { $, api } from '../dom.ts'
import { errorText } from '../format.ts'
import { sortedLanguageOptions, summaryLanguageName } from '../language-options.ts'
import { showSaveState } from '../save-state.ts'
import { isProcessing, state } from '../state.ts'
import { processMeeting } from './processing.ts'
import { shown } from './shown-meeting.ts'

export function renderMeetingSummaryLanguage() {
  const options = [
    new Option(t('summaryLanguage.default', { language: summaryLanguageName(state.settingsSummaryLanguage) }), ''),
    new Option(t('summaryLanguage.auto'), 'auto'),
    ...sortedLanguageOptions(),
  ]
  fillSelect($<HTMLSelectElement>('#meeting-summary-language'), options, shown.summaryLanguage)
}

// Changing the language of a meeting that already has its reviewed text rewrites only the summary.
async function changeMeetingSummaryLanguage() {
  const id = state.selectedId!
  const choice = $<HTMLSelectElement>('#meeting-summary-language').value
  try {
    await api.setMeetingSummaryLanguage(id, choice)
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
    renderMeetingSummaryLanguage()
    return
  }
  shown.summaryLanguage = choice
  if (shown.doneSteps.includes('clean') && !isProcessing(id)) processMeeting(id, 'summarize')
}

export function initMeetingSummaryLanguage() {
  $('#meeting-summary-language').onchange = changeMeetingSummaryLanguage
}

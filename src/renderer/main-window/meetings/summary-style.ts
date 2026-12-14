import { t } from '../../../shared/i18n.ts'
import { isMeetingSummaryStyle, summaryStyleFor } from '../../../shared/summary-writing.ts'
import { fillSelect } from '../combobox.ts'
import { $, api } from '../dom.ts'
import { errorText } from '../format.ts'
import { showSaveState } from '../save-state.ts'
import { isProcessing, state } from '../state.ts'
import { summaryStyleName, summaryStyleOptions } from '../summary-style-options.ts'
import { processMeeting } from './processing.ts'
import { shown } from './shown-meeting.ts'

export function renderMeetingSummaryStyle() {
  const followSettings = new Option(t('summaryStyle.default', { style: summaryStyleName(summaryStyleFor(undefined, state.settingsSummaryStyle)) }), '')
  // A style written by a newer version of the app is summarized as the one of the settings, so that is what shows.
  const choice = isMeetingSummaryStyle(shown.summaryStyle) ? shown.summaryStyle : ''
  fillSelect($<HTMLSelectElement>('#meeting-summary-style'), [followSettings, ...summaryStyleOptions()], choice)
}

// Changing the kind of a meeting that already has its reviewed text rewrites only the summary.
async function changeMeetingSummaryStyle() {
  const id = state.selectedId
  if (!id) return
  const choice = $<HTMLSelectElement>('#meeting-summary-style').value
  try {
    await api.setMeetingSummaryStyle(id, choice)
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
    renderMeetingSummaryStyle()
    return
  }
  shown.summaryStyle = choice
  if (shown.doneSteps.includes('clean') && !isProcessing(id)) processMeeting(id, 'summarize')
}

export function initMeetingSummaryStyle() {
  $('#meeting-summary-style').onchange = changeMeetingSummaryStyle
}

import { t } from '../../../shared/i18n.ts'
import { $, api, withLoading } from '../dom.ts'
import { formatWhen, titleOf } from '../format.ts'
import { runs, selectedMeeting, state } from '../state.ts'
import { renderSummary, renderTab, renderTranscript } from './content.ts'
import { refreshList, renderList } from './list.ts'
import { renderSteps } from './processing.ts'
import { shown } from './shown-meeting.ts'
import { renderMeetingSummaryLanguage } from './summary-language.ts'

export async function showMeeting(id: string) {
  const meeting = state.meetings.find((m) => m.id === id)
  if (!meeting) return
  state.selectedId = id
  const { summary, transcript, audioUrl, done, summaryLanguage } = await api.readMeeting(id)
  shown.summaryText = summary
  shown.transcriptText = transcript
  shown.doneSteps = done
  shown.summaryLanguage = summaryLanguage
  $('#meeting').hidden = false
  $('#title').textContent = titleOf(meeting)
  $('#meta').textContent = `${formatWhen(id)} · ${meeting.minutes} min`
  renderMeetingSummaryLanguage()
  renderSteps()
  renderPlayer(audioUrl)
  renderSummary(id, summary)
  renderTranscript(transcript)
  renderTab()
  renderList()
}

function renderPlayer(audioUrl: string | undefined) {
  const player = $<HTMLAudioElement>('#player')
  player.hidden = !audioUrl
  if (!audioUrl) return player.removeAttribute('src')
  // Reassigning the same URL would restart the audio when the meeting view refreshes after processing.
  if (player.getAttribute('src') !== audioUrl) player.src = audioUrl
}

export async function toggleLock(id: string) {
  const meeting = state.meetings.find((m) => m.id === id)
  if (!meeting) return
  await api.lockMeeting(id, !meeting.locked)
  await refreshList()
  if (id === state.selectedId) renderSteps()
}

export function initMeetingDetail() {
  $('#title').onkeydown = (event) => {
    if (event.key === 'Enter') event.preventDefault()
    if (event.key === 'Escape') $('#title').textContent = titleOf(selectedMeeting()!)
    if (event.key === 'Enter' || event.key === 'Escape') $('#title').blur()
  }
  $('#title').onblur = async () => {
    const name = $('#title').textContent.trim()
    if (name === titleOf(selectedMeeting()!)) return
    await api.renameMeeting(state.selectedId!, name)
    await refreshList()
    $('#title').textContent = titleOf(selectedMeeting()!)
  }
  $('#open-folder').onclick = () => api.openMeeting(state.selectedId!)
  $('#lock').onclick = () => toggleLock(state.selectedId!)
  $('#delete').onclick = () =>
    withLoading($<HTMLButtonElement>('#delete'), async () => {
      if (!confirm(t('meeting.confirmDelete', { title: titleOf(selectedMeeting()!) }))) return
      await api.deleteMeeting(state.selectedId!)
      runs.delete(state.selectedId!)
      state.selectedId = undefined
      $('#meeting').hidden = true
      await refreshList()
      if (state.meetings.length) await showMeeting(state.meetings[0].id)
    })
}

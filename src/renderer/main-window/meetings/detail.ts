import { t } from '../../../shared/i18n.ts'
import { $, api, withLoading } from '../dom.ts'
import { errorText, formatWhen, titleOf } from '../format.ts'
import { runs, selectedMeeting, state } from '../state.ts'
import { renderMeetingAsk } from './ask.ts'
import { renderSummary, renderTab, renderTranscript, showMeetingSpot } from './content.ts'
import type { MeetingSpot } from './content.ts'
import { refreshList, renderList } from './list.ts'
import { keepPlaying } from './playback.ts'
import { renderSteps } from './processing.ts'
import { shown } from './shown-meeting.ts'
import { flashMeetingStatus } from './status.ts'
import { renderMeetingSummaryLanguage } from './summary-language.ts'
import { renderMeetingSummaryStyle } from './summary-style.ts'

export async function showMeeting(id: string, spot?: MeetingSpot) {
  const meeting = state.meetings.find((m) => m.id === id)
  if (!meeting) return
  state.selectedId = id
  const { summary, transcript, speakers, audioUrl, done, summaryLanguage, summaryStyle, questions, moments } = await api.readMeeting(id)
  shown.summaryText = summary
  shown.transcriptText = transcript
  shown.speakers = speakers
  shown.doneSteps = done
  shown.summaryLanguage = summaryLanguage
  shown.summaryStyle = summaryStyle
  shown.questions = questions
  shown.moments = moments
  shown.hasAudio = Boolean(audioUrl)
  $('#meeting').hidden = false
  $('#title').textContent = titleOf(meeting)
  $('#meta').textContent = `${formatWhen(id)} · ${meeting.minutes} min`
  renderMeetingSummaryLanguage()
  renderMeetingSummaryStyle()
  renderSteps()
  renderPlayer(audioUrl)
  renderSummary(id, summary)
  renderTranscript(transcript)
  renderMeetingAsk()
  renderTab()
  if (spot) showMeetingSpot(spot)
  renderList()
}

function renderPlayer(audioUrl: string | undefined) {
  const player = $<HTMLAudioElement>('#player')
  player.hidden = !audioUrl
  if (!audioUrl) return forgetAudio(player)
  // Reassigning the same URL would restart the audio when the meeting view refreshes after processing.
  if (player.getAttribute('src') !== audioUrl) player.src = audioUrl
}

// Without the load(), the player keeps reading the file it had, and fails over and over once that file is deleted.
function forgetAudio(player: HTMLAudioElement) {
  if (!player.hasAttribute('src')) return
  player.removeAttribute('src')
  player.load()
}

/** Goes on playing from the same spot after the file of the open meeting gave its place to another. */
export async function reloadAudio(id: string) {
  if (id !== state.selectedId) return
  const { audioUrl } = await api.readMeeting(id)
  const player = $<HTMLAudioElement>('#player')
  if (id !== state.selectedId || player.getAttribute('src') === audioUrl) return
  const { currentTime, paused } = player
  renderPlayer(audioUrl)
  player.currentTime = currentTime
  if (!paused) keepPlaying()
}

export async function toggleLock(id: string) {
  const meeting = state.meetings.find((m) => m.id === id)
  if (!meeting) return
  await api.lockMeeting(id, !meeting.locked)
  await refreshList()
  if (id === state.selectedId) renderSteps()
}

const PDF_STATUS_MS = 8000

async function exportPdf() {
  if (!state.selectedId) return
  try {
    const savedAt = await api.exportMeetingPdf(state.selectedId)
    if (savedAt) flashMeetingStatus(t('pdf.saved', { path: savedAt }), PDF_STATUS_MS)
  } catch (error) {
    flashMeetingStatus(t('pdf.failed', { error: errorText(error) }), PDF_STATUS_MS)
  }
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
  $('#export-pdf').onclick = () => withLoading($<HTMLButtonElement>('#export-pdf'), exportPdf)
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

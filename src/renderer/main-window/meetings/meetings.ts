import { $, api } from '../dom.ts'
import { showView } from '../navigation.ts'
import { state } from '../state.ts'
import { initMeetingAsk } from './ask.ts'
import { compressMeetings, initAudioConversion } from './audio-conversion.ts'
import { initCompression, refreshCompression } from './compression.ts'
import { initMeetingContent } from './content.ts'
import { initMeetingDetail, reloadAudio, showMeeting, toggleLock } from './detail.ts'
import { initMeetingList, refreshList } from './list.ts'
import { initProcessing, processMeeting, resumeInterruptedMeetings } from './processing.ts'
import { initMoments } from './moments.ts'
import { initSpeakerName } from './speaker-name.ts'
import { initMeetingSummaryLanguage } from './summary-language.ts'
import { initMeetingSummaryStyle } from './summary-style.ts'

// The reader was at some line of the transcript when they changed something in it, and stays there.
async function showMeetingWhereItWas(id: string) {
  const readingAt = $('#panel-transcript').scrollTop
  await refreshList()
  await showMeeting(id)
  $('#panel-transcript').scrollTop = readingAt
}

export function initMeetings() {
  initMeetingList({ openMeeting: showMeeting })
  initProcessing({ reopenMeeting: showMeeting })
  initAudioConversion({ onCompressed: reloadAudio, onChange: refreshCompression })
  initCompression()
  initMeetingContent()
  initMeetingSummaryLanguage()
  initMeetingSummaryStyle()
  initMeetingAsk()
  initMeetingDetail()
  initSpeakerName(showMeetingWhereItWas)
  initMoments(showMeetingWhereItWas)
  api.onMeetingMenuAction(async (id, action) => {
    if (action === 'toggle-lock') return toggleLock(id)
    await showMeeting(id)
    if (action === 'delete') return $('#delete').click()
    $('#title').focus()
    getSelection()!.selectAllChildren($('#title'))
  })
  api.onShowMeeting(async (id) => {
    showView('meetings')
    await refreshList()
    await showMeeting(id)
  })
}

export async function loadMeetings() {
  await refreshList()
  if (state.meetings.length) await showMeeting(state.meetings[0].id)
  await resumeInterruptedMeetings()
  compressMeetings()
}

export async function processRecordedMeeting(id: string) {
  showView('meetings')
  await refreshList()
  await showMeeting(id)
  processMeeting(id, 'transcribe')
}

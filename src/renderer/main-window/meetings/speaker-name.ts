import { t } from '../../../shared/i18n.ts'
import { MAX_SPEAKER_NAME_LENGTH } from '../../../shared/speakers.ts'
import type { Speaker } from '../../../shared/speakers.ts'
import { $, api } from '../dom.ts'
import { errorText } from '../format.ts'
import { state } from '../state.ts'
import { shown } from './shown-meeting.ts'

let asked: Speaker | undefined

const dialog = () => $<HTMLDialogElement>('#speaker-dialog')
const input = () => $<HTMLInputElement>('#speaker-name')

/** Asks what to call one speaker of the meeting on screen. */
export function askSpeakerName(speaker: Speaker) {
  const name = shown.speakers?.[speaker]
  if (!name) return
  asked = speaker
  $('#speaker-title').textContent = t('speaker.whoIs', { name })
  $('#speaker-error').textContent = ''
  input().value = name
  dialog().showModal()
  input().select()
}

/** `afterRename` shows the meeting again, with the new name in every line. */
export function initSpeakerName(afterRename: (meetingId: string) => Promise<void>) {
  input().maxLength = MAX_SPEAKER_NAME_LENGTH
  $('#speaker-cancel').onclick = () => dialog().close()
  $<HTMLFormElement>('#speaker-form').onsubmit = async (event) => {
    event.preventDefault()
    const meetingId = state.selectedId
    if (!meetingId || !asked) return
    try {
      await api.renameSpeaker(meetingId, asked, input().value)
      dialog().close()
      await afterRename(meetingId)
    } catch (error) {
      $('#speaker-error').textContent = errorText(error)
    }
  }
}

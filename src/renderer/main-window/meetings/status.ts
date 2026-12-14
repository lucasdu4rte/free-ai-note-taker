import { $ } from '../dom.ts'

const GLANCE_MS = 1500
let clearTimer: number | undefined

export function flashMeetingStatus(text: string, milliseconds = GLANCE_MS) {
  $('#meeting-status').textContent = text
  clearTimeout(clearTimer)
  clearTimer = setTimeout(() => ($('#meeting-status').textContent = ''), milliseconds)
}

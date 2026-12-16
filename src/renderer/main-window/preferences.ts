import { syncCombobox } from './combobox.ts'
import { $, api } from './dom.ts'
import { compressMeetings } from './meetings/audio-conversion.ts'
import { confirmSaved } from './save-state.ts'

const renderOverlayOpacity = (percent: number) => ($('#overlay-opacity-value').textContent = `${percent}%`)

export function initPreferences() {
  $('#theme').onchange = () => confirmSaved(api.setTheme($<HTMLSelectElement>('#theme').value))
  $('#keep-running').onchange = () => confirmSaved(api.setKeepRunning($<HTMLInputElement>('#keep-running').checked))
  $('#compress-audio').onchange = async () => {
    await confirmSaved(api.audioConversion.setEnabled($<HTMLInputElement>('#compress-audio').checked))
    compressMeetings()
  }
  $('#overlay-opacity').oninput = (event) => {
    event.stopPropagation()
    const percent = Number($<HTMLInputElement>('#overlay-opacity').value)
    renderOverlayOpacity(percent)
    confirmSaved(api.setOverlayOpacity(percent))
  }
}

export async function loadPreferences() {
  $<HTMLSelectElement>('#theme').value = await api.theme()
  $<HTMLInputElement>('#keep-running').checked = await api.keepRunning()
  $<HTMLInputElement>('#compress-audio').checked = await api.audioConversion.isEnabled()
  $<HTMLInputElement>('#overlay-opacity').value = String(await api.overlayOpacity())
  renderOverlayOpacity(Number($<HTMLInputElement>('#overlay-opacity').value))
  syncCombobox($<HTMLSelectElement>('#theme'))
}

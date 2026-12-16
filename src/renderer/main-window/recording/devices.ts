import { defaultDevice, headsetWarning, isDeviceAlias } from '../../../shared/audio-devices.ts'
import { t } from '../../../shared/i18n.ts'
import { syncCombobox } from '../combobox.ts'
import { $, api } from '../dom.ts'
import { showSaveState } from '../save-state.ts'

export const captureSystemAudio = api.platform === 'win32' || api.platform === 'darwin'
// The Windows loopback records only the default output; the macOS tap records every app, whatever the device.
const systemAudioFollowsDefaultOutput = api.platform === 'win32'
const MIC_STORAGE_KEY = 'micDeviceId'

export function chosenMic() {
  try {
    return localStorage.getItem(MIC_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

let knownDevices: MediaDeviceInfo[] | undefined
// A headset that drops and reconnects (Bluetooth does) is announced only the first time.
const announcedDevices = new Set<string>()
export const deviceName = (device: Pick<MediaDeviceInfo, 'label'> | undefined) => device?.label.replace(/^(Padrão|Default|Comunicações|Communications) - /, '') || t('device.other')

export async function refreshAudioDevices() {
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind !== 'videoinput')
  renderMicOptions(devices)
  $('#output-hint').textContent = outputHint(devices)
  if (knownDevices) warnAboutNewAudioDevice(devices)
  knownDevices = devices
}

function outputHint(devices: MediaDeviceInfo[]) {
  if (!systemAudioFollowsDefaultOutput) return t('output.hintMac')
  return t('output.hint', { device: deviceName(defaultDevice(devices, 'audiooutput')) })
}

function automaticMicLabel(devices: MediaDeviceInfo[]) {
  const systemDefault = defaultDevice(devices, 'audioinput')
  if (!systemDefault?.label) return t('mic.default')
  return t('mic.defaultNamed', { device: deviceName(systemDefault) })
}

function renderMicOptions(devices: MediaDeviceInfo[]) {
  const mics = devices.filter((device) => device.kind === 'audioinput' && !isDeviceAlias(device))
  const select = $<HTMLSelectElement>('#mic-device')
  const chosen = chosenMic()
  const missing = Boolean(chosen) && !mics.some((device) => device.deviceId === chosen)
  select.replaceChildren(new Option(automaticMicLabel(devices), ''), ...mics.map((device, index) => new Option(device.label || t('mic.numbered', { n: index + 1 }), device.deviceId)))
  select.value = missing ? '' : chosen
  $('#mic-hint').textContent = t(missing ? 'mic.missing' : 'mic.hint')
  syncCombobox(select)
}

function warnAboutNewAudioDevice(devices: MediaDeviceInfo[]) {
  const warning = headsetWarning({ before: knownDevices!, devices, chosenMicId: chosenMic(), followsDefaultOutput: systemAudioFollowsDefaultOutput, announced: announcedDevices })
  if (!warning) return
  warning.announced.forEach((key) => announcedDevices.add(key))
  const problems: string[] = []
  if (warning.outputElsewhere) problems.push(t('device.outputElsewhere', { device: deviceName(warning.outputElsewhere) }))
  if (warning.micElsewhere) problems.push(t('device.micElsewhere', { device: deviceName(warning.micElsewhere) }))
  const body = problems.length ? problems.join(' ') : t('device.alreadyUsed')
  const notification = new Notification(t('device.connected', { device: deviceName(warning.headset) }), { body })
  notification.onclick = () => api.overlay.openSettings()
}

export function initAudioDevices() {
  $('#mic-device').onchange = () => {
    try {
      localStorage.setItem(MIC_STORAGE_KEY, $<HTMLSelectElement>('#mic-device').value)
      showSaveState(t('save.done'))
    } catch (error) {
      showSaveState(t('mic.saveFailed'), true)
      console.error('Could not remember the microphone:', error)
    }
  }
  $('#open-sound-settings').onclick = () => api.openSoundSettings()
  $('#output-row').hidden = !captureSystemAudio
}

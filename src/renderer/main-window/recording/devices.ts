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
const isDeviceAlias = (device: MediaDeviceInfo) => device.deviceId === 'default' || device.deviceId === 'communications'
export const deviceName = (device: Pick<MediaDeviceInfo, 'label'> | undefined) => device?.label.replace(/^(Padrão|Default|Comunicações|Communications) - /, '') || t('device.other')
const defaultDevice = (devices: MediaDeviceInfo[], kind: MediaDeviceKind) => devices.find((device) => device.kind === kind && device.deviceId === 'default')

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

// A headset only helps if it is what the app records from: the chosen (or default) mic and, on Windows, the default output.
function warnAboutNewAudioDevice(devices: MediaDeviceInfo[]) {
  const known = new Set(knownDevices!.map((device) => `${device.kind}:${device.deviceId}`))
  const added = devices.filter((device) => !isDeviceAlias(device) && !known.has(`${device.kind}:${device.deviceId}`))
  const output = added.find((device) => device.kind === 'audiooutput')
  const mic = added.find((device) => device.kind === 'audioinput')
  if (!output && !mic) return
  const recordedMic = devices.find((device) => device.kind === 'audioinput' && device.deviceId === chosenMic()) ?? defaultDevice(devices, 'audioinput')
  const recordedOutput = defaultDevice(devices, 'audiooutput')
  const problems: string[] = []
  if (systemAudioFollowsDefaultOutput && output && recordedOutput?.groupId !== output.groupId) problems.push(t('device.outputElsewhere', { device: deviceName(recordedOutput) }))
  if (mic && recordedMic?.groupId !== mic.groupId) problems.push(t('device.micElsewhere', { device: deviceName(recordedMic) }))
  const body = problems.length ? problems.join(' ') : t('device.alreadyUsed')
  const notification = new Notification(t('device.connected', { device: deviceName(output ?? mic) }), { body })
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

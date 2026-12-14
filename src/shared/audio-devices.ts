// Which newly connected audio device deserves a warning, kept apart from the window so the tests can drive it.

export interface AudioDevice {
  kind: string
  deviceId: string
  groupId: string
  label: string
}

export interface HeadsetWarning<Device extends AudioDevice> {
  headset: Device
  /** The devices this warning covers, so a reconnection does not announce them again. */
  announced: string[]
  outputElsewhere?: Device
  micElsewhere?: Device
}

export const isDeviceAlias = (device: AudioDevice) => device.deviceId === 'default' || device.deviceId === 'communications'
export const defaultDevice = <Device extends AudioDevice>(devices: Device[], kind: string) => devices.find((device) => device.kind === kind && device.deviceId === 'default')
const deviceKey = (device: AudioDevice) => `${device.kind}:${device.deviceId}`

// A mic with no speaker beside it (an iPhone in reach, a webcam) is not a headset: macOS offers the iPhone mic
// whenever the phone comes near, so warning about it would nag on every visit.
const hasSpeaker = (mic: AudioDevice, devices: AudioDevice[]) => devices.some((device) => device.kind === 'audiooutput' && !isDeviceAlias(device) && device.groupId === mic.groupId)

/** A headset only helps if it is what the app records from: the chosen (or default) mic and, where the meeting sound follows it, the default output. */
export function headsetWarning<Device extends AudioDevice>({
  before,
  devices,
  chosenMicId,
  followsDefaultOutput,
  announced,
}: {
  before: Device[]
  devices: Device[]
  chosenMicId: string
  followsDefaultOutput: boolean
  announced: ReadonlySet<string>
}): HeadsetWarning<Device> | null {
  const seen = new Set([...before.map(deviceKey), ...announced])
  const added = devices.filter((device) => !isDeviceAlias(device) && !seen.has(deviceKey(device)))
  const output = followsDefaultOutput ? added.find((device) => device.kind === 'audiooutput') : undefined
  const mic = added.find((device) => device.kind === 'audioinput' && hasSpeaker(device, devices))
  const headset = output ?? mic
  if (!headset) return null
  const recordedMic = devices.find((device) => device.kind === 'audioinput' && device.deviceId === chosenMicId) ?? defaultDevice(devices, 'audioinput')
  const recordedOutput = defaultDevice(devices, 'audiooutput')
  return {
    headset,
    announced: [output, mic].filter((device) => device !== undefined).map(deviceKey),
    outputElsewhere: output && recordedOutput?.groupId !== output.groupId ? recordedOutput : undefined,
    micElsewhere: mic && recordedMic?.groupId !== mic.groupId ? recordedMic : undefined,
  }
}

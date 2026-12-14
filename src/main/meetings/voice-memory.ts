// Keeps the voices the user named. They stay in the app's own folder on this computer: the meetings folder is
// backed up and may be synced, and a measure of someone's voice identifies them.
import fs from 'node:fs'
import path from 'node:path'
import { forgotten, parseKnownVoices, parseMeetingVoiceprints, remembered } from '../processing/known-voices.ts'
import { MEETING_ID, readIfExists } from './meeting-files.ts'
import type { KnownVoice, MeetingVoiceprints, Voiceprint } from '../processing/known-voices.ts'

export type VoiceMemory = ReturnType<typeof createVoiceMemory>

export function createVoiceMemory(dir: () => string) {
  const knownFile = () => path.join(dir(), 'known.json')
  const meetingsDir = () => path.join(dir(), 'meetings')

  function meetingFile(id: string) {
    if (!MEETING_ID.test(id)) throw new Error(`Not a meeting: ${id}`)
    return path.join(meetingsDir(), `${id}.json`)
  }

  function write(file: string, content: unknown) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(content))
  }

  const known = () => parseKnownVoices(readIfExists(knownFile()))
  const keepKnown = (voices: KnownVoice[]) => write(knownFile(), voices)

  return {
    known,
    remember: (name: string, print: Voiceprint) => keepKnown(remembered(known(), name, print)),
    forget: (name: string) => keepKnown(forgotten(known(), name)),
    forgetAll: () => fs.rmSync(dir(), { recursive: true, force: true }),
    /** How many meetings have the voices of their participants kept. */
    meetingsKept: () => (fs.existsSync(meetingsDir()) ? fs.readdirSync(meetingsDir()).filter((name) => MEETING_ID.test(path.parse(name).name)).length : 0),
    ofMeeting: (id: string) => parseMeetingVoiceprints(readIfExists(meetingFile(id))),
    /** Replaces what was kept of a meeting: after another transcription its participants are not the same ones. */
    keepOfMeeting(id: string, prints: MeetingVoiceprints | undefined) {
      if (prints && Object.keys(prints).length) write(meetingFile(id), prints)
      else fs.rmSync(meetingFile(id), { force: true })
    },
  }
}

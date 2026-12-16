// Changes what a speaker is called in a meeting that is already transcribed.
import fs from 'node:fs'
import path from 'node:path'
import { t } from '../../shared/i18n.ts'
import { cleanSpeakerName, isParticipant, isUnnamedParticipant, parseSpeakerNames, renameInText, renameInTranscript, renamedSpeakers, speakerCalled, speakersIn } from '../../shared/speakers.ts'
import { FILES, readIfExists } from './meeting-files.ts'
import type { Speaker, SpeakerNames } from '../../shared/speakers.ts'

const rewrite = (file: string, change: (text: string) => string) => fs.existsSync(file) && fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')))

/**
 * Calls `speaker` by `name` in the meeting at `dir`: in both transcripts, in the names saved with them and, for a
 * participant, in the summary too. A participant given the name of someone already in the meeting joins that person.
 *
 * The summary keeps the user's own word ("Eu") and the group's ("Participantes") as they are: they are also plain
 * words of the language, and replacing every one of them would rewrite sentences that name nobody.
 *
 * Returns the name of the person a participant turned out to be, for their voice to be recognized in other meetings.
 */
export function renameMeetingSpeaker(dir: string, speaker: Speaker, name: unknown) {
  const file = (name: string) => path.join(dir, name)
  const names = parseSpeakerNames(readIfExists(file(FILES.speakers)))
  if (!names || !speakersIn(names).includes(speaker)) throw new Error(t('error.noSuchSpeaker'))
  const clean = cleanSpeakerName(name)
  if (!clean) throw new Error(t('error.invalidSpeakerName'))
  const renamed = renamedSpeakers(names, speaker, clean)
  if (!renamed) throw new Error(t('error.speakerNameTaken', { name: clean }))
  const calledNow = nameAfter(renamed, speaker, clean)

  for (const transcript of [FILES.rawTranscript, FILES.transcript]) rewrite(file(transcript), (text) => renameInTranscript(text, names, speaker, calledNow))
  if (isParticipant(speaker)) rewrite(file(FILES.summary), (text) => renameInText(text, names[speaker], calledNow))
  fs.writeFileSync(file(FILES.speakers), JSON.stringify(renamed))
  return { personNamed: personNamed(renamed, speaker, calledNow) }
}

// Joining the user or the whole group says nothing of whose voice it is, and neither does "Participant 2".
function personNamed(renamed: SpeakerNames, speaker: Speaker, calledNow: string) {
  if (!isParticipant(speaker) || isUnnamedParticipant(calledNow)) return undefined
  const knownAs = renamed[speaker] ? speaker : speakerCalled(renamed, calledNow)
  return isParticipant(knownAs) ? calledNow : undefined
}

// Someone who joined another speaker takes that speaker's name as it is written, capitals included.
function nameAfter(renamed: SpeakerNames, speaker: Speaker, typed: string) {
  const joined = speakerCalled(renamed, typed)
  return renamed[speaker] ?? (joined ? renamed[joined] : typed)
}

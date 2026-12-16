import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { FILES } from '../src/main/meetings/meeting-files.ts'
import { readMeetingText } from '../src/main/meetings/meeting-library.ts'
import { renameMeetingSpeaker } from '../src/main/meetings/meeting-speakers.ts'
import { setLocale } from '../src/shared/i18n.ts'

setLocale('pt-BR')

const NAMES = { me: 'Lucas', others: 'Participantes', p1: 'Participante 1', p2: 'Participante 2' }
const RAW = '[00:01] Lucas: bom dia\n[00:04] Participante 1: bom dia eu mando a proposta\n[00:09] Participante 2: combinado\n[00:12] Participantes: ok'
const REVIEWED = '[00:01] Lucas: Bom dia.\n[00:04] Participante 1: Bom dia, eu mando a proposta.\n[00:09] Participante 2: Combinado.\n[00:12] Participantes: Ok.'
const SUMMARY = '# Proposta\n\n## Resumo\n\n- Participante 1 envia a proposta; Participante 2 e os participantes concordam.\n\n## Próximos passos\n\n- [ ] Participante 1: enviar a proposta\n'

function meeting(files: Partial<Record<keyof typeof FILES, string>> = { speakers: JSON.stringify(NAMES), rawTranscript: RAW, transcript: REVIEWED, summary: SUMMARY }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-rename-'))
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, FILES[name as keyof typeof FILES]), text)
  return dir
}

const read = (dir: string, name: keyof typeof FILES) => fs.readFileSync(path.join(dir, FILES[name]), 'utf8')

test('a participant gets a name in both transcripts, in the summary and in the names the meeting is read with', () => {
  const dir = meeting()

  renameMeetingSpeaker(dir, 'p1', '  Ana   Souza ')

  assert.equal(read(dir, 'rawTranscript'), RAW.replace('Participante 1:', 'Ana Souza:'))
  assert.equal(read(dir, 'transcript'), REVIEWED.replace('Participante 1:', 'Ana Souza:'))
  assert.equal(read(dir, 'summary'), SUMMARY.replaceAll('Participante 1', 'Ana Souza'))
  assert.deepEqual(readMeetingText(dir).speakers, { ...NAMES, p1: 'Ana Souza' })
})

test('two participants given the same name become one, whatever the capitals typed', () => {
  const dir = meeting()
  renameMeetingSpeaker(dir, 'p1', 'Ana')

  renameMeetingSpeaker(dir, 'p2', 'ana')

  assert.equal(read(dir, 'transcript'), REVIEWED.replace('Participante 1:', 'Ana:').replace('Participante 2:', 'Ana:'))
  assert.equal(read(dir, 'summary'), SUMMARY.replaceAll('Participante 1', 'Ana').replaceAll('Participante 2', 'Ana'))
  assert.deepEqual(readMeetingText(dir).speakers, { me: 'Lucas', others: 'Participantes', p1: 'Ana' })
})

test("a participant who turns out to be the user gets the user's name", () => {
  const dir = meeting()

  renameMeetingSpeaker(dir, 'p2', 'lucas')

  assert.equal(read(dir, 'transcript'), REVIEWED.replace('Participante 2:', 'Lucas:'))
  assert.deepEqual(readMeetingText(dir).speakers, { me: 'Lucas', others: 'Participantes', p1: 'Participante 1' })
})

test("the user and the group are renamed in the transcripts, and the summary keeps the words that are also the language's", () => {
  const dir = meeting()

  renameMeetingSpeaker(dir, 'others', 'Cliente')
  renameMeetingSpeaker(dir, 'me', 'Lucas Duarte')

  assert.equal(read(dir, 'transcript'), REVIEWED.replace('Participantes:', 'Cliente:').replace('Lucas:', 'Lucas Duarte:'))
  assert.equal(read(dir, 'summary'), SUMMARY)
  assert.deepEqual(readMeetingText(dir).speakers, { ...NAMES, me: 'Lucas Duarte', others: 'Cliente' })
})

test('a name that cannot be used changes nothing and says why', () => {
  const dir = meeting()
  const unchanged = () => [read(dir, 'rawTranscript'), read(dir, 'transcript'), read(dir, 'summary'), read(dir, 'speakers')]
  const before = unchanged()

  assert.throws(() => renameMeetingSpeaker(dir, 'p1', '  '), /Digite um nome com pelo menos uma letra/)
  assert.throws(() => renameMeetingSpeaker(dir, 'p1', '123'), /Digite um nome/)
  assert.throws(() => renameMeetingSpeaker(dir, 'p1', undefined), /Digite um nome/)
  assert.throws(() => renameMeetingSpeaker(dir, 'me', 'Participante 1'), /Já existe "Participante 1" nesta reunião/)
  assert.throws(() => renameMeetingSpeaker(dir, 'p7', 'Ana'), /não tem mais essa pessoa/)
  assert.throws(() => renameMeetingSpeaker(dir, 'toString' as 'me', 'Ana'), /não tem mais essa pessoa/)
  assert.deepEqual(unchanged(), before)
})

test('a meeting without speakers, or still without a reviewed transcript or a summary, is handled', () => {
  assert.throws(() => renameMeetingSpeaker(meeting({ rawTranscript: '[00:01] bom dia' }), 'me', 'Ana'), /não tem mais essa pessoa/)

  const onlyTranscribed = meeting({ speakers: JSON.stringify(NAMES), rawTranscript: RAW })
  renameMeetingSpeaker(onlyTranscribed, 'p1', 'Ana')
  assert.equal(read(onlyTranscribed, 'rawTranscript'), RAW.replace('Participante 1:', 'Ana:'))
  assert.deepEqual(fs.readdirSync(onlyTranscribed).sort(), [FILES.speakers, FILES.rawTranscript].sort())
})

test('renaming says who a participant turned out to be, and nothing when the name is nobody in particular', () => {
  const named = (speaker: Parameters<typeof renameMeetingSpeaker>[1], name: string, dir = meeting()) => renameMeetingSpeaker(dir, speaker, name).personNamed

  assert.equal(named('p1', ' Ana  Souza '), 'Ana Souza')
  assert.equal(named('p1', 'participante 7'), undefined)
  assert.equal(named('p1', 'Speaker 2'), undefined)
  assert.equal(named('p1', 'lucas'), undefined)
  assert.equal(named('p1', 'Participantes'), undefined)
  assert.equal(named('me', 'Lucas Duarte'), undefined)
  assert.equal(named('others', 'Equipe'), undefined)
})

test('a participant who joins one already named is that same person', () => {
  const dir = meeting()
  renameMeetingSpeaker(dir, 'p1', 'Ana')

  assert.equal(renameMeetingSpeaker(dir, 'p2', 'ANA').personNamed, 'Ana')
})

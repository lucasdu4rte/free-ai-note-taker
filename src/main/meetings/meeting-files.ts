// Kept apart from pipeline.js so the CLI can read meetings without loading the transcription engine.
import fs from 'node:fs'

export const MEETING_ID = /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}$/

export const FILES = {
  audio: 'audio.wav',
  compressedAudio: 'audio.opus',
  speakerActivity: 'quem-falou.bin',
  rawTranscript: 'transcricao-bruta.md',
  transcript: 'transcricao.md',
  speakers: 'falantes.json',
  cleanProgress: 'revisao-parcial.json',
  processing: 'processando.json',
  summary: 'resumo.md',
  title: 'titulo.txt',
  lock: 'protegida.txt',
  summaryLanguage: 'idioma-do-resumo.txt',
  summaryStyle: 'tipo-de-reuniao.txt',
  questions: 'perguntas.json',
  moments: 'momentos.json',
}

export function readIfExists(filePath: string) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined
}

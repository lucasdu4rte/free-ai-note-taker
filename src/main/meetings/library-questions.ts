import fs from 'node:fs'
import path from 'node:path'
import { MAX_LIBRARY_QUESTIONS, isLibraryQuestion } from '../../shared/library-questions.ts'
import type { LibraryQuestion } from '../../shared/types.ts'

/** The questions asked across the meetings, oldest first. A file that cannot be read counts as no questions, so the view still opens. */
export function readLibraryQuestions(file: string): LibraryQuestion[] {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(saved) ? saved.filter(isLibraryQuestion) : []
  } catch {
    return []
  }
}

export function addLibraryQuestion(file: string, exchange: LibraryQuestion) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify([...readLibraryQuestions(file), exchange].slice(-MAX_LIBRARY_QUESTIONS), null, 2)}\n`)
}

export const clearLibraryQuestions = (file: string) => fs.rmSync(file, { force: true })

import { getLocale, t } from '../../../shared/i18n.ts'
import { MAX_SUMMARY_INSTRUCTIONS_CHARS, MAX_VOCABULARY_LINE_CHARS, MAX_VOCABULARY_TERMS, MAX_VOCABULARY_TEXT_CHARS, parseVocabulary } from '../../../shared/summary-writing.ts'
import type { Settings } from '../../../shared/types.ts'
import { fillSelect } from '../combobox.ts'
import { $ } from '../dom.ts'
import { countText } from '../format.ts'
import { summaryStyleOptions } from '../summary-style-options.ts'

type SummaryWriting = Pick<Settings, 'summaryStyle' | 'summaryInstructions' | 'vocabulary'>

const MAX_LINES_NAMED = 5

const styleSelect = () => $<HTMLSelectElement>('#summary-style')
const vocabularyField = () => $<HTMLTextAreaElement>('#vocabulary')
const instructionsField = () => $<HTMLTextAreaElement>('#summary-instructions')

export const readSummaryWriting = (): SummaryWriting => ({ summaryStyle: styleSelect().value, summaryInstructions: instructionsField().value, vocabulary: vocabularyField().value })

function namedLines(lines: number[]) {
  const named = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(lines.slice(0, MAX_LINES_NAMED).map(String))
  return lines.length > MAX_LINES_NAMED ? `${named}…` : named
}

function vocabularyWarnings() {
  const { tooLong, beyondLimit } = parseVocabulary(vocabularyField().value)
  const warnings: string[] = []
  if (tooLong.length) warnings.push(countText('vocabulary.tooLong', tooLong.length, { lines: namedLines(tooLong), max: MAX_VOCABULARY_LINE_CHARS }))
  if (beyondLimit) warnings.push(countText('vocabulary.beyondLimit', beyondLimit, { max: MAX_VOCABULARY_TERMS }))
  return warnings
}

function showStatus(status: HTMLElement, text: string, isWarning: boolean) {
  status.textContent = text
  status.classList.toggle('warn', isWarning)
}

function renderVocabularyStatus() {
  const inUse = parseVocabulary(vocabularyField().value).entries.length
  const warnings = vocabularyWarnings()
  const count = inUse || warnings.length ? [t('vocabulary.count', { n: inUse, max: MAX_VOCABULARY_TERMS })] : []
  showStatus($('#vocabulary-status'), [...count, ...warnings].join(' · '), warnings.length > 0)
}

function renderInstructionsStatus() {
  const typed = instructionsField().value.length
  const isFull = typed >= MAX_SUMMARY_INSTRUCTIONS_CHARS
  const count = typed ? t('summaryInstructions.count', { n: typed, max: MAX_SUMMARY_INSTRUCTIONS_CHARS }) : ''
  showStatus($('#summary-instructions-status'), isFull ? t('summaryInstructions.full', { max: MAX_SUMMARY_INSTRUCTIONS_CHARS }) : count, isFull)
}

const renderStyleOptions = (selected: string) => fillSelect(styleSelect(), summaryStyleOptions(), selected)

/** Writes again what depends on the language of the app. */
export function redrawSummaryWriting() {
  renderStyleOptions(styleSelect().value)
  renderVocabularyStatus()
  renderInstructionsStatus()
}

export function initSummaryWriting(saveSoon: () => void) {
  vocabularyField().maxLength = MAX_VOCABULARY_TEXT_CHARS
  instructionsField().maxLength = MAX_SUMMARY_INSTRUCTIONS_CHARS
  styleSelect().onchange = saveSoon
  vocabularyField().oninput = () => {
    renderVocabularyStatus()
    saveSoon()
  }
  instructionsField().oninput = () => {
    renderInstructionsStatus()
    saveSoon()
  }
}

export function loadSummaryWriting({ summaryStyle, summaryInstructions, vocabulary }: SummaryWriting) {
  renderStyleOptions(summaryStyle)
  vocabularyField().value = vocabulary
  instructionsField().value = summaryInstructions
  renderVocabularyStatus()
  renderInstructionsStatus()
}

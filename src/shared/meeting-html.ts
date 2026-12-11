// Pure code shared by the window (copying with formatting) and the main process (the PDF), so it must not import Node or DOM modules.
import { parseSummary, parseTranscript } from './notes.ts'
import type { SummarySection } from './notes.ts'

export interface MeetingHtmlParts {
  /** Shown instead of the title written in the summary. */
  title?: string
  subtitle?: string
  summary?: string
  transcript?: string
  transcriptHeading?: string
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const TASK_BOX = { done: '☑', open: '☐' }

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character)
const inlineHtml = (text: string) => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
const untouched = (text: string) => text

function sectionHtml({ heading, items }: SummarySection) {
  const blocks = heading ? [`<h2>${inlineHtml(heading)}</h2>`] : []
  let bullets: string[] = []
  const closeList = () => {
    if (bullets.length) blocks.push(`<ul>${bullets.join('')}</ul>`)
    bullets = []
  }
  for (const item of items) {
    if (item.kind === 'bullet') {
      bullets.push(`<li>${inlineHtml(item.text)}</li>`)
      continue
    }
    closeList()
    if (item.kind === 'task') blocks.push(`<p class="task">${item.done ? TASK_BOX.done : TASK_BOX.open} ${inlineHtml(item.text)}</p>`)
    else blocks.push(`<p>${inlineHtml(item.text)}</p>`)
  }
  closeList()
  return blocks
}

function transcriptHtml(transcript: string | undefined) {
  return parseTranscript(transcript).map(({ time, text }) => `<p class="line">${time ? `<span class="time">[${escapeHtml(time)}]</span> ` : ''}${escapeHtml(text)}</p>`)
}

/**
 * The one place where a meeting's Markdown becomes HTML. Everything in it was written by an AI or heard by the speech
 * recognition, so every piece of text is escaped and the only tags are the ones built here.
 */
export function meetingHtml({ title, subtitle, summary, transcript, transcriptHeading }: MeetingHtmlParts) {
  const parsed = parseSummary(summary, untouched)
  const shownTitle = title ?? parsed.title
  const lines = transcriptHtml(transcript)
  return [
    ...(shownTitle ? [`<h1>${escapeHtml(shownTitle)}</h1>`] : []),
    ...(subtitle ? [`<p class="meta">${escapeHtml(subtitle)}</p>`] : []),
    ...parsed.sections.flatMap(sectionHtml),
    ...(transcriptHeading && lines.length ? [`<h2>${escapeHtml(transcriptHeading)}</h2>`] : []),
    ...lines,
  ].join('\n')
}

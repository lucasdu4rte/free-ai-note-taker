import path from 'node:path'
import { FILES, readIfExists } from './meeting-files.ts'
import { readMeetingText } from './meeting-library.ts'
import { getLocale, t } from '../../shared/i18n.ts'
import { escapeHtml, meetingHtml } from '../../shared/meeting-html.ts'
import { parseSummary } from '../../shared/notes.ts'

const MAX_FILE_TITLE_LENGTH = 100
const FORBIDDEN_IN_FILE_NAMES = /[<>:"/\\|?*]/g

const PRINT_STYLE = `
  @page { size: A4; margin: 18mm 18mm 20mm; }
  html { font: 11pt/1.5 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif; color: #16181d; }
  body { margin: 0; overflow-wrap: anywhere; }
  h1 { margin: 0 0 4pt; font-size: 20pt; line-height: 1.25; }
  .meta { margin: 0 0 18pt; padding-bottom: 10pt; border-bottom: 1px solid #d5d8dd; color: #5b606a; font-size: 10pt; }
  h2 { margin: 16pt 0 6pt; font-size: 12pt; break-after: avoid; }
  p { margin: 0 0 6pt; }
  ul { margin: 0 0 6pt; padding-left: 16pt; }
  li { margin-bottom: 3pt; }
  .task { padding-left: 16pt; text-indent: -16pt; }
  .line { display: flex; gap: 10pt; margin-bottom: 4pt; font-size: 10pt; break-inside: avoid; }
  .time { flex-shrink: 0; min-width: 44pt; color: #5b606a; font-family: 'Cascadia Mono', Consolas, Menlo, monospace; font-size: 9pt; }
`

function meetingMoment(id: string) {
  const [year = 0, month = 1, day = 1, hour = 0, minute = 0] = id.split(/[- ]/).map(Number)
  return new Date(year, month - 1, day, hour, minute)
}

// Windows refuses these characters and a name ending in a dot or a space; the title comes from an AI or from the user.
function fileSafe(title: string) {
  return title
    .replace(FORBIDDEN_IN_FILE_NAMES, ' ')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FILE_TITLE_LENGTH)
    .replace(/[. ]+$/, '')
}

export function pdfFileName(id: string, title: string) {
  const [day = '', time = ''] = id.split(' ')
  return `${day} ${fileSafe(title) || time.slice(0, 5)}.pdf`
}

/** The page that becomes the PDF, and the name suggested for it. The page is self-contained: no script and nothing loaded from outside. */
export function meetingDocument(meetingDir: string, id: string) {
  const { summary, transcript, speakers } = readMeetingText(meetingDir)
  if (!summary?.trim() && !transcript?.trim()) throw new Error(t('error.nothingToExport'))
  const moment = meetingMoment(id)
  const savedTitle = readIfExists(path.join(meetingDir, FILES.title))?.trim() || parseSummary(summary).title
  const title = savedTitle || t('meeting.untitled', { when: moment.toLocaleString(getLocale(), { dateStyle: 'short', timeStyle: 'short' }) })
  const subtitle = moment.toLocaleString(getLocale(), { dateStyle: 'full', timeStyle: 'short' })
  const html = `<!doctype html>
<html lang="${getLocale()}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
<title>${escapeHtml(title)}</title>
<style>${PRINT_STYLE}</style>
</head>
<body>
${meetingHtml({ title, subtitle, summary, transcript, transcriptHeading: t('tab.transcript'), speakers })}
</body>
</html>
`
  return { fileName: pdfFileName(id, savedTitle), html }
}

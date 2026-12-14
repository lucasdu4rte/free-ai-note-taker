import { BrowserWindow, dialog, shell } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { meetingDocument } from '../meetings/meeting-document.ts'
import { meetingDir } from './paths.ts'
import { mainWindow } from './windows.ts'

const PAGE_NUMBER_FOOTER = '<div style="width: 100%; font-size: 8px; text-align: center; color: #5b606a;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'

// The page goes through a file because a long transcript does not fit in a data: URL. The window that prints it runs no
// script, so even text that slipped past the escaping could do nothing.
async function printToPdf(html: string) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-pdf-'))
  const page = path.join(folder, 'meeting.html')
  fs.writeFileSync(page, html)
  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } })
  try {
    await printer.loadFile(page)
    return await printer.webContents.printToPDF({ pageSize: 'A4', preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: PAGE_NUMBER_FOOTER })
  } finally {
    printer.destroy()
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

export const renderMeetingPdf = (id: string) => printToPdf(meetingDocument(meetingDir(id), id).html)

export async function saveMeetingPdf(id: string, file: string) {
  fs.writeFileSync(file, await renderMeetingPdf(id))
}

/** Asks where to save, writes the PDF and shows it in its folder. Answers where it went, or null when the user gave up. */
export async function exportMeetingPdf(id: string) {
  const { fileName } = meetingDocument(meetingDir(id), id)
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow(), { defaultPath: fileName, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
  if (canceled || !filePath) return null
  await saveMeetingPdf(id, filePath)
  shell.showItemInFolder(filePath)
  return filePath
}

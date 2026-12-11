import { t } from '../../../shared/i18n.ts'
import { MAX_IMPORT_HOURS, MEETING_SAMPLE_RATE, inChunks, joinParts } from '../../../shared/pcm.ts'
import type { AudioFileChoice } from '../../../shared/types.ts'
import { showAppNotice } from '../app-notices.ts'
import { $, api, withLoading } from '../dom.ts'
import { errorText } from '../format.ts'
import { showMeeting } from '../meetings/detail.ts'
import { refreshList } from '../meetings/list.ts'
import { processMeeting } from '../meetings/processing.ts'
import { showView } from '../navigation.ts'
import { runs, state } from '../state.ts'
import { decodePiece } from './decode.ts'

// Ten seconds of audio in each message to the main process, like the recorder's small steady chunks.
const CHUNK_SAMPLES = 10 * MEETING_SAMPLE_RATE

class ImportCancelled extends Error {}

const waiting: AudioFileChoice[] = []
let converting: AudioFileChoice | undefined
let cancelling = false
let filesDone = 0
let filesAsked = 0
// One at a time, like the meetings picked up when the app opens: several transcribed at once would fight for the processor.
let processing = Promise.resolve()

const listPane = () => $('.list-pane')

function statusText(file: AudioFileChoice) {
  if (filesAsked < 2) return t('audioImport.converting', { file: file.name })
  return t('audioImport.convertingOf', { file: file.name, index: filesDone + 1, total: filesAsked })
}

function render() {
  $('#audio-import-hint').textContent = t('audioImport.hint', { hours: MAX_IMPORT_HOURS })
  $('#audio-import-progress').hidden = !converting
  if (!converting) return
  const status = statusText(converting)
  // The line is read aloud when it changes, so it is only touched when a new file starts.
  if ($('#audio-import-status').textContent !== status) $('#audio-import-status').textContent = status
  $<HTMLButtonElement>('#audio-import-cancel').disabled = cancelling
  $('#audio-import-cancel').textContent = t(cancelling ? 'action.cancelling' : 'action.cancel')
}

export const redrawAudioImport = render

function showProgress(fraction: number) {
  $<HTMLProgressElement>('#audio-import-bar').value = fraction
}

function stopIfCancelled() {
  if (cancelling) throw new ImportCancelled()
}

async function nextPiece() {
  const parts: Uint8Array[] = []
  for (;;) {
    const part = await api.audioImport.nextPart()
    stopIfCancelled()
    if (!part) return undefined
    parts.push(part.bytes)
    if (part.last) return { bytes: joinParts(parts), keepSeconds: part.keepSeconds, progress: part.progress }
  }
}

async function decoded(bytes: Uint8Array<ArrayBuffer>, keepSeconds: number | undefined, file: AudioFileChoice) {
  try {
    return await decodePiece(bytes, keepSeconds)
  } catch {
    throw new Error(t('audioImport.unsupported', { file: file.name }))
  }
}

async function convertPieces(file: AudioFileChoice) {
  for (let piece = await nextPiece(); piece; piece = await nextPiece()) {
    const samples = await decoded(piece.bytes, piece.keepSeconds, file)
    for (const chunk of inChunks(samples, CHUNK_SAMPLES)) {
      stopIfCancelled()
      await api.audioImport.write(chunk)
    }
    showProgress(piece.progress)
  }
  stopIfCancelled()
  return api.audioImport.finish()
}

/** Turns the file into a meeting and answers its id. A file that fails or is cancelled leaves nothing behind. */
async function convert(file: AudioFileChoice) {
  await api.audioImport.begin(file.token)
  try {
    return await convertPieces(file)
  } catch (error) {
    await api.audioImport.cancel()
    throw error
  }
}

async function processWhenItsTurn(id: string) {
  const stillThere = state.meetings.some((meeting) => meeting.id === id)
  if (!stillThere || runs.has(id)) return
  await processMeeting(id, 'transcribe')
}

async function meetingImported(id: string, isFirst: boolean) {
  await refreshList()
  if (isFirst) {
    showView('meetings')
    await showMeeting(id)
  }
  processing = processing.then(() => processWhenItsTurn(id)).catch((error: unknown) => console.error('Could not process an imported meeting:', error))
}

async function importOne(file: AudioFileChoice, isFirst: boolean) {
  converting = file
  showProgress(0)
  render()
  try {
    await meetingImported(await convert(file), isFirst)
    return true
  } catch (error) {
    if (!(error instanceof ImportCancelled)) showAppNotice(errorText(error))
    return false
  }
}

async function importWaitingFiles() {
  let imported = 0
  for (let file = waiting.shift(); file; file = waiting.shift()) {
    if (await importOne(file, imported === 0)) imported++
    filesDone++
  }
  converting = undefined
  cancelling = false
  filesDone = 0
  filesAsked = 0
  render()
}

function importFiles(files: AudioFileChoice[]) {
  if (!files.length) return
  waiting.push(...files)
  filesAsked += files.length
  if (converting) return render()
  importWaitingFiles().catch((error: unknown) => console.error('Could not import the files:', error))
}

function cancelImport() {
  cancelling = true
  waiting.length = 0
  render()
}

// A recording cannot be redone and an import can wait. The main process refuses it too, for a recording started meanwhile.
function refusedWhileRecording() {
  if (!state.recording) return false
  showAppNotice(t('audioImport.whileRecording'))
  return true
}

async function chooseFiles(button: HTMLButtonElement) {
  if (refusedWhileRecording()) return
  try {
    importFiles(await withLoading(button, api.audioImport.choose))
  } catch (error) {
    showAppNotice(errorText(error))
  }
}

async function importDropped(files: File[]) {
  if (refusedWhileRecording()) return
  try {
    const choices = await api.audioImport.dropped(files)
    if (!choices.length) return showAppNotice(t('audioImport.notFiles'))
    importFiles(choices)
  } catch (error) {
    showAppNotice(errorText(error))
  }
}

const carriesFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'))

function acceptDropOnList() {
  const pane = listPane()
  const offer = (event: DragEvent) => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    event.dataTransfer!.dropEffect = 'copy'
    pane.classList.add('drop-target')
  }
  pane.addEventListener('dragenter', offer)
  pane.addEventListener('dragover', offer)
  pane.addEventListener('dragleave', (event) => {
    if (!pane.contains(event.relatedTarget as Node | null)) pane.classList.remove('drop-target')
  })
  pane.addEventListener('drop', (event) => {
    pane.classList.remove('drop-target')
    if (!carriesFiles(event)) return
    event.preventDefault()
    importDropped([...event.dataTransfer!.files])
  })
}

// Chromium opens a file dropped on a page in place of the page. Here that would replace the app with the file.
function keepStrayDropsFromLeavingTheApp() {
  window.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    if (!listPane().contains(event.target as Node)) event.dataTransfer!.dropEffect = 'none'
  })
  window.addEventListener('drop', (event) => {
    if (carriesFiles(event)) event.preventDefault()
  })
}

export function initAudioImport() {
  $<HTMLButtonElement>('#audio-import-choose').onclick = () => chooseFiles($<HTMLButtonElement>('#audio-import-choose'))
  $<HTMLButtonElement>('#audio-import-open').onclick = () => chooseFiles($<HTMLButtonElement>('#audio-import-open'))
  $('#audio-import-cancel').onclick = cancelImport
  acceptDropOnList()
  keepStrayDropsFromLeavingTheApp()
  render()
}

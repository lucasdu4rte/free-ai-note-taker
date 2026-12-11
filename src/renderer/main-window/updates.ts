import { t } from '../../shared/i18n.ts'
import { downloadProgressText, downloadSize } from '../../shared/notes.ts'
import type { DownloadProgress, UpdateSummary } from '../../shared/types.ts'
import { $, api, withLoading } from './dom.ts'
import { errorText } from './format.ts'

let availableUpdate: UpdateSummary
// Kept so that changing the app language redraws the last update message in the new language.
let renderUpdateResult = () => showUpdateResult(t('update.hint'))

export const redrawUpdateResult = () => renderUpdateResult()

function showUpdateResult(text: string, tone = '') {
  $('#update-result').textContent = text
  $('#update-result').className = tone
}

function setUpdateResult(render: () => void) {
  renderUpdateResult = render
  render()
}

function downloadButtonText(update: UpdateSummary, size: string) {
  if (update.manual) return t('update.openPage')
  return size ? t('update.downloadSize', { size }) : t('update.download')
}

// note, when given, returns the text that replaces the "available" message.
function showUpdateAvailable(update: UpdateSummary, note?: () => string) {
  availableUpdate = update
  setUpdateResult(() => {
    const size = update.bytes ? downloadSize(update.bytes) : ''
    const availableKey = update.manual ? 'update.availableManual' : 'update.available'
    if (note) showUpdateResult(note())
    else showUpdateResult(t(availableKey, { version: update.version, size: size ? ` (${size})` : '' }), 'ok')
    $('#update-download').textContent = downloadButtonText(update, size)
  })
  $('#update-download').hidden = false
  $('#check-update').hidden = true
  $('#update-progress-row').hidden = true
  document.querySelector('.nav[data-view=settings]')!.classList.add('has-update')
}

function renderUpdateProgress(progress: DownloadProgress) {
  $<HTMLProgressElement>('#update-progress').max = progress.total || 1
  $<HTMLProgressElement>('#update-progress').value = progress.transferred
  $('#update-progress-text').textContent = downloadProgressText(progress)
}

export function initUpdates() {
  $('#update-install').onclick = () => api.installUpdate()
  api.onUpdateAvailable((update) => showUpdateAvailable(update))
  api.onUpdateProgress(renderUpdateProgress)
  $('#update-cancel').onclick = () => api.cancelUpdate()
  $('#update-download').onclick = async () => {
    if (availableUpdate.manual) return api.openReleasePage()
    $('#update-download').hidden = true
    $('#update-progress-row').hidden = false
    $('#update-progress-version').textContent = availableUpdate.version
    renderUpdateProgress({ transferred: 0, total: availableUpdate.bytes, bytesPerSecond: 0 })
    try {
      const { cancelled } = await api.downloadUpdate()
      if (cancelled) showUpdateAvailable(availableUpdate, () => t('update.cancelled'))
    } catch (error) {
      const message = errorText(error)
      showUpdateAvailable(availableUpdate, () => t('update.failed', { error: message }))
    }
  }
  api.onUpdateReady((version) => {
    setUpdateResult(() => showUpdateResult(t('update.ready', { version }), 'ok'))
    $('#check-update').hidden = true
    $('#update-download').hidden = true
    $('#update-progress-row').hidden = true
    $('#update-install').hidden = false
  })
  $('#check-update').onclick = () =>
    withLoading($<HTMLButtonElement>('#check-update'), async () => {
      setUpdateResult(() => showUpdateResult(t('update.searching'), 'busy'))
      try {
        const { latest, available, bytes, manual } = await api.checkForUpdate()
        if (available) return showUpdateAvailable({ version: latest, bytes, manual })
        setUpdateResult(() => showUpdateResult(t('update.latest', { version: latest }), 'ok'))
      } catch (error) {
        const message = errorText(error)
        setUpdateResult(() => showUpdateResult(`✗ ${message}`, 'error'))
      }
    })
  renderUpdateResult()
}

export async function loadAppVersion() {
  $('#app-version').textContent = await api.version()
}

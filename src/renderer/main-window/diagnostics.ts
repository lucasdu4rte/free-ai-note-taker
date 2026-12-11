import { t } from '../../shared/i18n.ts'
import { $, api, withLoading } from './dom.ts'
import type { Line } from './dom.ts'
import { errorText } from './format.ts'

const COPIED_LABEL_MS = 1500

// Kept as functions so that changing the app language redraws the last result in the new language.
let copyResult = (): Line => [t('diagnostics.copyHint'), '']
let logsResult = (): Line => [t('diagnostics.logsHint'), '']

function show(selector: string, [text, tone]: Line) {
  $(selector).textContent = text
  $(selector).className = tone
}

export function redrawDiagnostics() {
  show('#diagnostics-result', copyResult())
  show('#logs-result', logsResult())
}

function confirmCopied(button: HTMLButtonElement) {
  button.textContent = t('action.copied')
  setTimeout(() => (button.textContent = t('diagnostics.copy')), COPIED_LABEL_MS)
}

async function copyDiagnostics(button: HTMLButtonElement) {
  try {
    await api.copyDiagnostics()
    copyResult = () => [t('diagnostics.copied'), 'ok']
    confirmCopied(button)
  } catch (error) {
    const message = errorText(error)
    copyResult = () => [t('diagnostics.copyFailed', { error: message }), 'error']
  }
  redrawDiagnostics()
}

async function openLogsFolder() {
  try {
    await api.openLogsFolder()
    logsResult = () => [t('diagnostics.logsHint'), '']
  } catch (error) {
    const message = errorText(error)
    logsResult = () => [t('diagnostics.openLogsFailed', { error: message }), 'error']
  }
  redrawDiagnostics()
}

export function initDiagnostics() {
  const copyButton = $<HTMLButtonElement>('#copy-diagnostics')
  copyButton.onclick = () => withLoading(copyButton, () => copyDiagnostics(copyButton))
  $('#open-logs').onclick = openLogsFolder
  redrawDiagnostics()
}

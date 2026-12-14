import { t } from '../../shared/i18n.ts'
import type { CliPart, CliPartStatus, CliStatus } from '../../shared/types.ts'
import { $, api } from './dom.ts'
import type { Line } from './dom.ts'
import { errorText } from './format.ts'
import { showSaveState } from './save-state.ts'

function cliPartLine({ installed, path }: CliPartStatus, hintKey: string): Line {
  return installed ? [t('cli.installedAt', { path }), 'ok'] : [t(hintKey), '']
}

function renderCliResult(id: string, [text, tone]: Line) {
  $(id).textContent = text
  $(id).className = tone
}

let cliStatus: CliStatus

function renderCli(status: CliStatus) {
  cliStatus = status
  $<HTMLInputElement>('#cli-command').checked = status.command.installed
  $<HTMLInputElement>('#cli-command').disabled = !status.supported
  $<HTMLInputElement>('#cli-skill').checked = status.skill.installed
  $('#cli-wsl-command').textContent = status.wslCommand ?? ''
  $('#cli-wsl-row').hidden = !status.wslCommand
  $('#mcp-config').textContent = status.mcpConfig ?? ''
  $('#mcp-group').hidden = !status.mcpConfig
  document.querySelectorAll<HTMLElement>('.cli-option').forEach((option) => (option.hidden = !status.command.installed))
  renderCliResult('#cli-command-result', status.supported ? cliPartLine(status.command, 'cli.commandHint') : [t('cli.unsupported'), ''])
  renderCliResult('#cli-skill-result', cliPartLine(status.skill, 'cli.skillHint'))
}

export const redrawCli = () => renderCli(cliStatus)

async function saveCli(part: CliPart, input: HTMLInputElement) {
  try {
    renderCli(await api.setCli(part, input.checked))
    showSaveState(t('save.done'))
  } catch (error) {
    input.checked = !input.checked
    renderCliResult(`#cli-${part}-result`, [`✗ ${errorText(error)}`, 'error'])
  }
}

export function initCli() {
  $('#cli-command').onchange = (event) => saveCli('command', event.target as HTMLInputElement)
  $('#cli-skill').onchange = (event) => saveCli('skill', event.target as HTMLInputElement)
  document.querySelectorAll<HTMLElement>('[data-copy]').forEach((button) => {
    button.onclick = async () => {
      await navigator.clipboard.writeText($(`#${button.dataset.copy}`).textContent)
      button.textContent = t('action.copied')
      setTimeout(() => (button.textContent = t('action.copy')), 1500)
    }
  })
}

export async function loadCli() {
  renderCli(await api.cliStatus())
}

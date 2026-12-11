import { t } from '../../../shared/i18n.ts'
import { isDigitalSilence } from '../../../shared/notes.ts'
import { api } from '../dom.ts'
import { errorText } from '../format.ts'
import { recordMicSample, silentMicMessage } from '../recording/capture.ts'
import { readConfig } from './providers.ts'
import type { ProviderRow } from './providers.ts'
import { transcriptionConfig } from './save.ts'

let testingGroup: ProviderRow | undefined

export function showTestResult(group: ProviderRow, text?: string, state = '') {
  const result = group.querySelector('.test-result')!
  result.textContent = text ?? ''
  result.className = `test-result ${state}`
}

export const testLabel = (button: Element) => button.querySelector('span')!

// shortcut: Cancelar only stops waiting; the request finishes in the background (at most 30 s for the AI), which is harmless.
export async function testGroup(group: ProviderRow, button: HTMLButtonElement) {
  const run = (group.testRun = (group.testRun ?? 0) + 1)
  const finish = (text: string, state?: string) => {
    if (group.testRun !== run) return
    group.testRun++
    button.classList.remove('loading')
    testLabel(button).textContent = t('action.test')
    showTestResult(group, text, state)
  }
  if (button.classList.contains('loading')) return finish(t('test.cancelled'))
  button.classList.add('loading')
  testLabel(button).textContent = t('action.cancel')
  testingGroup = group
  showTestResult(group, t('test.running'))
  try {
    const recorded =
      group.dataset.section === 'transcription'
        ? await recordMicSample(
            (left) => showTestResult(group, t('test.speak', { seconds: left })),
            () => group.testRun !== run,
          )
        : undefined
    if (group.testRun !== run) return
    if (recorded && isDigitalSilence(recorded.samples)) return finish(`✗ ${silentMicMessage(recorded.micLabel)}`, 'error')
    const samples = recorded?.samples
    showTestResult(group, t('test.running'))
    const config = group.dataset.section === 'transcription' ? transcriptionConfig(group) : readConfig(group)
    const reply = await api.testSettings(group.dataset.section, config, samples)
    finish(t('test.ok', { reply }), 'ok')
  } catch (error) {
    finish(`✗ ${errorText(error)}`, 'error')
  }
}

export function initTestConnection() {
  api.onTestStatus((_section, status) => {
    if (testingGroup?.querySelector('[data-action=test]')?.classList.contains('loading')) showTestResult(testingGroup, status)
  })
}

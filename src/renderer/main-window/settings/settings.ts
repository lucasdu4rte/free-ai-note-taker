import { UI_LANGUAGES, t } from '../../../shared/i18n.ts'
import { cleanSpeakerName } from '../../../shared/speakers.ts'
import { fillSelect } from '../combobox.ts'
import { $, api } from '../dom.ts'
import { sortedLanguageOptions } from '../language-options.ts'
import { renderMeetingSummaryLanguage } from '../meetings/summary-language.ts'
import { state } from '../state.ts'
import { initLlmChain, renderLlmList, toggleLlm, toggleLlmBody } from './llm-chain.ts'
import { loadModels, modelsKeyOf, scheduleLoadModels } from './models.ts'
import { setStatus } from './provider-status.ts'
import { allGroups, buildProviderGroups, form, toggleAdvanced, toggleSecret } from './providers.ts'
import type { ProviderRow } from './providers.ts'
import { initKeptVoices, renderKeptVoices } from './kept-voices.ts'
import { renderProviderLabels, saveSoon } from './save.ts'
import { initSummaryWriting, loadSummaryWriting } from './summary-writing.ts'
import { initTestConnection, showTestResult, testGroup } from './test-connection.ts'
import { initLocalModels, loadLocalModels, renderTranscriptionList, selectTranscription } from './transcription.ts'

type FieldEvent = Event & { target: HTMLInputElement }

function showSettingsPage(page: string) {
  // Naming a participant or processing a meeting changes what is kept, away from this page.
  if (page === 'recording') renderKeptVoices()
  for (const section of form.querySelectorAll<HTMLElement>('section[data-page]')) section.hidden = section.dataset.page !== page
  for (const item of document.querySelectorAll<HTMLElement>('.subnav-item')) {
    const current = item.dataset.page === page
    item.classList.toggle('on', current)
    item.setAttribute('aria-current', current ? 'page' : 'false')
  }
  form.scrollTop = 0
}

export function renderLanguageOptions() {
  const audioLanguage = $<HTMLSelectElement>('#audio-language')
  fillSelect(audioLanguage, [new Option(t('audioLanguage.auto'), ''), ...sortedLanguageOptions()], audioLanguage.value)
  fillSelect($<HTMLSelectElement>('#summary-language'), [new Option(t('summaryLanguage.auto'), ''), ...sortedLanguageOptions()], state.settingsSummaryLanguage)
  fillSelect(
    $<HTMLSelectElement>('#ui-language'),
    [new Option(t('uiLanguage.system'), 'system'), ...Object.entries(UI_LANGUAGES).map(([locale, name]) => new Option(name, locale))],
    state.uiLanguagePreference,
  )
  renderMeetingSummaryLanguage()
}

// The provider rows are cloned from a template, so their buttons are handled by one listener on the form.
const GROUP_ACTIONS: Record<string, (group: ProviderRow, button: HTMLButtonElement) => void> = {
  test: testGroup,
  reveal: toggleSecret,
  advanced: toggleAdvanced,
  open: (group) => (group.dataset.section === 'llm' ? toggleLlmBody(group) : selectTranscription(group.dataset.provider)),
}

export function initSettings() {
  form.addEventListener('submit', (event) => event.preventDefault())
  form.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-action]')
    const action = button && GROUP_ACTIONS[button.dataset.action ?? '']
    if (action) action(button.closest<ProviderRow>('.provider')!, button)
  })
  form.addEventListener('input', ((event: FieldEvent) => {
    const group = event.target.closest<ProviderRow>('.provider')
    if (!group || event.target.classList.contains('switch')) return
    if (event.target.name === 'apiKey' || event.target.name === 'baseURL') scheduleLoadModels(group)
    if (event.target.name === 'model' && group.dataset.status === 'setup' && event.target.value.trim()) setStatus(group, 'unknown')
    showTestResult(group)
    saveSoon()
  }) as EventListener)
  form.addEventListener('change', ((event: FieldEvent) => {
    const group = event.target.closest<ProviderRow>('.provider')
    if (!group) return
    if (event.target.classList.contains('switch')) return toggleLlm(group, event.target)
    if (event.target.classList.contains('model-picker')) {
      group.querySelector<HTMLInputElement>('[name=model]')!.value = event.target.value
      saveSoon()
      return
    }
    if ((event.target.name === 'apiKey' || event.target.name === 'baseURL') && modelsKeyOf(group) !== group.modelsKey) loadModels(group)
  }) as EventListener)
  initTestConnection()
  initLocalModels()
  initLlmChain()
  document.querySelectorAll<HTMLElement>('.subnav-item').forEach((item) => (item.onclick = () => showSettingsPage(item.dataset.page!)))
  $('#audio-language').onchange = saveSoon
  $('#summary-language').onchange = saveSoon
  initSummaryWriting(saveSoon)
  $('#user-name').oninput = saveSoon
  // The main process saves the name cleaned; leaving the field shows what was actually kept.
  $('#user-name').onchange = () => showUserName($<HTMLInputElement>('#user-name').value)
  $('#tell-participants-apart').onchange = () => {
    showWhetherVoicesCanBeRecognized()
    saveSoon()
  }
  $('#recognize-voices').onchange = saveSoon
  initKeptVoices()
}

// A voice is recognized among the ones told apart, so without that there is nothing to recognize.
function showWhetherVoicesCanBeRecognized() {
  $<HTMLInputElement>('#recognize-voices').disabled = !$<HTMLInputElement>('#tell-participants-apart').checked
}

function showUserName(name: string | undefined) {
  $<HTMLInputElement>('#user-name').value = cleanSpeakerName(name)
}

export async function loadSettings() {
  const settings = await api.getSettings()
  await loadLocalModels()
  state.settingsSummaryLanguage = settings.summaryLanguage
  showUserName(settings.userName)
  $<HTMLInputElement>('#tell-participants-apart').checked = settings.tellParticipantsApart !== false
  $<HTMLInputElement>('#recognize-voices').checked = settings.recognizeVoices === true
  showWhetherVoicesCanBeRecognized()
  renderKeptVoices()
  state.settingsSummaryStyle = settings.summaryStyle
  loadSummaryWriting(settings)
  buildProviderGroups(settings)
  renderLanguageOptions()
  fillSelect($<HTMLSelectElement>('#audio-language'), [...$<HTMLSelectElement>('#audio-language').options], settings.transcription.language ?? '')
  renderTranscriptionList()
  renderLlmList()
  allGroups().forEach(loadModels)
  renderProviderLabels(settings)
}

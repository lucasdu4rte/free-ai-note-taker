import { getLocale, t } from '../../../shared/i18n.ts'
import { LLM_PRESETS, TRANSCRIPTION_PRESETS, providerLabel } from '../../../shared/presets.ts'
import type { SettingsProblem } from '../../../shared/types.ts'
import { showAppNotice } from '../app-notices.ts'
import { api } from '../dom.ts'
import { countText } from '../format.ts'

type UnreadableKey = Extract<SettingsProblem, { kind: 'unreadable-key' }>

const PRESETS = { transcription: TRANSCRIPTION_PRESETS, llm: LLM_PRESETS }

function unreadableKeysText(keys: UnreadableKey[]) {
  const providers = [...new Set(keys.map(({ section, provider }) => providerLabel(PRESETS[section], provider)))]
  return countText('settingsProblem.unreadableKey', providers.length, { providers: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(providers) })
}

// The main process hands each problem out once, so the warning does not come back while the app stays open.
export async function loadSettingsProblems() {
  const problems = await api.settingsProblems()
  for (const problem of problems) {
    if (problem.kind === 'damaged-file') showAppNotice(t('settingsProblem.damagedFile', { path: problem.keptAt }))
  }
  const unreadableKeys = problems.filter((problem) => problem.kind === 'unreadable-key')
  if (unreadableKeys.length) showAppNotice(unreadableKeysText(unreadableKeys))
}

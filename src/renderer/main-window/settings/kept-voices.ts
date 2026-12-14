import { t } from '../../../shared/i18n.ts'
import { $, api, el } from '../dom.ts'

async function forget(name: string) {
  if (!confirm(t('voices.confirmForget', { name }))) return
  await api.forgetVoice(name)
  await renderKeptVoices()
}

function voiceChip(name: string) {
  const label = t('voices.forget', { name })
  return el('li', {}, el('span', { textContent: name }), el('button', { type: 'button', textContent: '×', title: label, ariaLabel: label, onclick: () => forget(name) }))
}

/** Shows whose voice is kept, so that nothing is kept without the user seeing it. */
export async function renderKeptVoices() {
  const { names, meetings } = await api.keptVoices()
  $('#kept-voices-row').hidden = names.length === 0 && meetings === 0
  $('#kept-voices-hint').textContent = t('voices.keptHint', { count: meetings })
  $('#kept-voices').replaceChildren(...names.map(voiceChip))
}

export function initKeptVoices() {
  $('#forget-all-voices').onclick = async () => {
    if (!confirm(t('voices.confirmForgetAll'))) return
    await api.forgetAllVoices()
    await renderKeptVoices()
  }
}

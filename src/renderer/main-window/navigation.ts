import { $, api } from './dom.ts'

export function showView(view: string) {
  $('#view-meetings').hidden = view !== 'meetings'
  $('#view-tasks').hidden = view !== 'tasks'
  $('#view-ask').hidden = view !== 'ask'
  $('#view-settings').hidden = view !== 'settings'
  document.querySelectorAll<HTMLElement>('.nav').forEach((button) => button.classList.toggle('on', button.dataset.view === view))
}

export function initNavigation() {
  document.querySelectorAll<HTMLElement>('.nav').forEach((button) => (button.onclick = () => showView(button.dataset.view!)))
  api.onShowSettings(() => showView('settings'))
}

import { t } from '../../../shared/i18n.ts'
import { STEPS, stepStates } from '../../../shared/notes.ts'
import type { StepRun, StepState } from '../../../shared/notes.ts'
import type { Step } from '../../../shared/types.ts'
import { syncCombobox } from '../combobox.ts'
import { $, api, el } from '../dom.ts'
import { errorText, stepLabel } from '../format.ts'
import { renderRecordState, showNotice } from '../recording/record-button.ts'
import { isProcessing, runs, selectedMeeting, state } from '../state.ts'
import { compressMeetings } from './audio-conversion.ts'
import { refreshList, renderList } from './list.ts'
import { renderLock } from './lock.ts'
import { shown } from './shown-meeting.ts'

interface StepView {
  tone: string
  text: (run: StepRun | undefined) => string | undefined
  action?: () => string
}

interface ProcessingHooks {
  reopenMeeting: (id: string) => Promise<void>
}

const STEP_VIEWS: Record<StepState, StepView> = {
  pending: { tone: '', text: () => t('step.pending'), action: () => t('step.process') },
  running: { tone: 'busy', text: (run) => run!.detail || t('step.running') },
  done: { tone: 'ok', text: () => t('step.done') },
  error: { tone: 'error', text: (run) => run!.error, action: () => t('step.retry') },
}

let reopenMeeting: ProcessingHooks['reopenMeeting'] = async () => {}

export async function processMeeting(id: string, from: Step) {
  cancelButtons.delete(id)
  setRun(id, { step: from })
  try {
    const { cancelled } = await api.processMeeting(id, from)
    runs.delete(id)
    if (cancelled) showNotice('notice.cancelled')
  } catch (error) {
    runs.set(id, { step: runs.get(id)!.step, error: errorText(error) })
  }
  compressMeetings()
  renderRecordState()
  await refreshList()
  if (id === state.selectedId) await reopenMeeting(id)
}

// One at a time: several meetings transcribed at once would fight for the processor and for the AI service's limits.
async function resumeOneAtATime(ids: string[]) {
  for (const id of ids) {
    if (runs.has(id)) continue
    const { done } = await api.readMeeting(id)
    const firstStepLeft = STEPS.find((step) => !done.includes(step))
    if (firstStepLeft) await processMeeting(id, firstStepLeft)
  }
}

/** Picks up the meetings whose processing was cut short when the app last closed. Does not wait for them to finish. */
export async function resumeInterruptedMeetings() {
  const ids = await api.interruptedMeetings()
  resumeOneAtATime(ids).catch((error: unknown) => console.error('Could not resume the interrupted meetings:', error))
}

function setRun(id: string, run: StepRun) {
  runs.set(id, run)
  if (id === state.selectedId) renderSteps()
  renderRecordState()
  renderList()
}

export function renderSteps() {
  const run = runs.get(state.selectedId!)
  const states = stepStates(shown.doneSteps, run)
  const firstUndone = states.findIndex((stepState) => stepState !== 'done')
  const idle = !isProcessing(state.selectedId!)
  $('#steps').hidden = firstUndone === -1
  $('#steps').replaceChildren(...STEPS.map((step, i) => stepRow(state.selectedId!, step, states[i], run, idle && i === firstUndone)))
  $<HTMLButtonElement>('#process').disabled = !idle || !shown.doneSteps.includes('transcribe')
  $('#process').classList.toggle('loading', !idle)
  $<HTMLButtonElement>('#delete').disabled = !idle || Boolean(selectedMeeting()?.locked)
  $<HTMLSelectElement>('#meeting-summary-language').disabled = !idle
  syncCombobox($<HTMLSelectElement>('#meeting-summary-language'))
  $<HTMLSelectElement>('#meeting-summary-style').disabled = !idle
  syncCombobox($<HTMLSelectElement>('#meeting-summary-style'))
  renderLock()
}

// Progress redraws the step rows many times a second; reusing one button per run keeps a click from landing on a replaced node.
const cancelButtons = new Map<string, HTMLButtonElement>()

function cancelButton(id: string) {
  if (cancelButtons.has(id)) return cancelButtons.get(id)
  const cancel = el('button', { type: 'button', className: 'test-btn', textContent: t('action.cancel') })
  cancel.onclick = () => {
    cancel.disabled = true
    cancel.textContent = t('action.cancelling')
    api.cancelProcessing(id)
  }
  cancelButtons.set(id, cancel)
  return cancel
}

function stepAction(id: string, step: Step, stepState: StepState, withAction: boolean) {
  if (stepState === 'running') return cancelButton(id)
  if (!withAction) return undefined
  return el('button', { type: 'button', className: 'test-btn', textContent: STEP_VIEWS[stepState].action!(), onclick: () => processMeeting(id, step) })
}

function stepRow(id: string, step: Step, stepState: StepState, run: StepRun | undefined, withAction: boolean) {
  const view = STEP_VIEWS[stepState]
  const detail = el('small', { className: view.tone, textContent: view.text(run) })
  if (stepState === 'error') detail.role = 'alert'
  const action = stepAction(id, step, stepState, withAction)
  return el('li', { className: 'setting' }, el('span', {}, stepLabel(step), detail), action)
}

export function initProcessing(hooks: ProcessingHooks) {
  reopenMeeting = hooks.reopenMeeting
  $('#process').onclick = () => processMeeting(state.selectedId!, 'clean')
  // A report can arrive after the answer that ended its run, and would bring a finished or failed step back as running.
  api.onMeetingProgress((id, step, detail) => isProcessing(id) && setRun(id, { step, detail }))
}

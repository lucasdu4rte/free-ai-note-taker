import { LLM_PRESETS, TRANSCRIPTION_PRESETS, fromPreset, llmFromPreset, providerLabel } from './presets.js'
import { STEPS, acceleratorFromKey, downloadProgressText, downloadSize, isDigitalSilence, parseSummary, parseTranscript, stepStates } from './notes.js'
import { CONTENT_LANGUAGES, UI_LANGUAGES, getLocale, languageLabel, setLocale, t } from './i18n.js'
import { translateStatic } from './i18n-dom.js'

const { api } = window
const $ = (selector) => document.querySelector(selector)
const PRESETS = { transcription: TRANSCRIPTION_PRESETS, llm: LLM_PRESETS }
const SAVE_DELAY_MS = 400
const SAVED_BADGE_MS = 2500
const stepLabel = (step) => t(`step.${step}`)
const countText = (key, n, params = {}) => t(n === 1 ? `${key}.one` : `${key}.many`, { n, ...params })
const STEP_VIEWS = {
  pending: { tone: '', text: () => t('step.pending'), action: () => t('step.process') },
  running: { tone: 'busy', text: (run) => run.detail || t('step.running') },
  done: { tone: 'ok', text: () => t('step.done') },
  error: { tone: 'error', text: (run) => run.error, action: () => t('step.retry') },
}
const form = $('#settings-form')
const transcriptionGroup = $('[data-section=transcription]')
const llmGroups = () => [...$('#llm-groups').children]
// Per meeting: { step, detail } while it runs, { step, error } after it fails.
const runs = new Map()
let meetings = []
let doneSteps = []
let selectedId
let summaryText
let transcriptText
let tab = 'summary'
let recording
let starting
let pendingStart
let toggling = false
let saveTimer
let saveStateTimer
let notice
let llmProfiles = {}
let settingsSummaryLanguage = ''
let meetingSummaryLanguage = ''
let comboCount = 0
const combos = new WeakMap()

const captureSystemAudio = api.platform === 'win32' || api.platform === 'darwin'
// The Windows loopback records only the default output; the macOS tap records every app, whatever the device.
const systemAudioFollowsDefaultOutput = api.platform === 'win32'
const SHORT_RECORDING_NOTICE_MS = 4000
const DEVICE_SETTLE_MS = 800
const MIC_STORAGE_KEY = 'micDeviceId'
const MIC_TEST_SECONDS = 5
const MIC_SILENCE_CHECK_MS = 4000
const MIC_SILENCE_POLL_MS = 200

async function withLoading(button, task) {
  button.disabled = true
  button.classList.add('loading')
  try {
    return await task()
  } finally {
    button.classList.remove('loading')
    button.disabled = false
  }
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child !== undefined))
  return node
}

class StartCancelled extends Error {}

async function startRecording(attempt) {
  // Opening the audio device blocks this thread, so let the "Iniciando" state paint first.
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
  const throwIfCancelled = () => {
    if (attempt.cancelled) throw new StartCancelled()
  }
  const context = new AudioContext({ sampleRate: 16000 })
  const streams = []
  try {
    await context.audioWorklet.addModule('recorder-worklet.js')
    throwIfCancelled()
    streams.push(...(await captureAudio()))
    throwIfCancelled()
  } catch (error) {
    releaseAudio(context, streams)
    throw error
  }
  // channelCount 1 makes Web Audio mix the mic and the system audio down to one mono track.
  const recorder = new AudioWorkletNode(context, 'recorder', { channelCount: 1, channelCountMode: 'explicit' })
  const sources = connectSources(context, streams, recorder)
  recorder.connect(context.destination)
  const id = await api.startRecording()
  if (attempt.cancelled) {
    await releaseAudio(context, streams)
    // No audio reached the file yet, so the main process discards this meeting as too short.
    await api.stopRecording()
    throw new StartCancelled()
  }
  // The worklet sends audio chunks every 250 ms and, in between, a level number every 50 ms for the overlay.
  recorder.port.onmessage = ({ data }) => (typeof data === 'number' ? api.sendLevel(data) : api.sendAudio(data))
  const started = { id, context, streams, sources, recorder, micMuted: false }
  warnIfMicIsSilent(started)
  warnIfSystemAudioIsBlocked(streams)
  return started
}

// Without the System Audio Recording permission macOS still hands out a track, but an ended one that never plays.
function warnIfSystemAudioIsBlocked(streams) {
  if (api.platform !== 'darwin') return
  if (streams[1]?.getAudioTracks()[0]?.readyState === 'live') return
  const notification = new Notification(t('systemAudio.blockedTitle'), { body: t('systemAudio.blocked') })
  notification.onclick = () => api.openSoundSettings()
}

const micTrack = (streams) => streams[0].getAudioTracks()[0]

function silentMicMessage(label) {
  const message = t('mic.silent', { device: deviceName({ label }) })
  if (api.platform !== 'darwin' || !/MacBook/i.test(label)) return message
  return `${message} ${t('mic.silentLid')}`
}

// Listens to the mic alone for the first seconds: the recording mixes in the PC audio, which would hide a dead mic.
async function warnIfMicIsSilent(current) {
  const { context, streams } = current
  const analyser = context.createAnalyser()
  const source = context.createMediaStreamSource(new MediaStream([micTrack(streams)]))
  source.connect(analyser)
  const buffer = new Float32Array(analyser.fftSize)
  let heardSomething = false
  for (let waited = 0; waited < MIC_SILENCE_CHECK_MS; waited += MIC_SILENCE_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, MIC_SILENCE_POLL_MS))
    if (recording !== current || current.streams !== streams || current.micMuted) return source.disconnect()
    analyser.getFloatTimeDomainData(buffer)
    heardSomething ||= !isDigitalSilence(buffer)
  }
  source.disconnect()
  if (heardSomething) return
  const notification = new Notification(t('mic.silentTitle'), { body: silentMicMessage(micTrack(streams).label) })
  notification.onclick = () => api.overlay.openSettings()
}

const MIC_PROCESSING = { echoCancellation: true, noiseSuppression: true }

// Chromium on macOS ignores a deviceId that is only `ideal` and opens the system default, so the chosen mic is asked
// for as `exact`. When it is unplugged, the system default keeps the recording going instead of failing it.
async function openMic() {
  if (!(await api.askMicrophoneAccess())) {
    api.openMicrophoneSettings()
    throw new Error(t('mic.denied'))
  }
  const micId = chosenMic()
  if (!micId) return navigator.mediaDevices.getUserMedia({ audio: MIC_PROCESSING })
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_PROCESSING, deviceId: { exact: micId } } })
  } catch (error) {
    if (error.name !== 'OverconstrainedError' && error.name !== 'NotFoundError') throw error
    return navigator.mediaDevices.getUserMedia({ audio: MIC_PROCESSING })
  }
}

// The mic comes first: muting disables streams[0].
async function captureAudio() {
  const streams = [await openMic()]
  if (!captureSystemAudio) return streams
  try {
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
    screen.getVideoTracks().forEach((track) => track.stop())
    streams.push(screen)
    return streams
  } catch (error) {
    streams[0].getTracks().forEach((track) => track.stop())
    throw error
  }
}

function connectSources(context, streams, recorder) {
  return streams.map((stream) => {
    const source = context.createMediaStreamSource(stream)
    source.connect(recorder)
    return source
  })
}

const applyMicMute = ({ streams, micMuted }) => streams[0].getAudioTracks().forEach((track) => (track.enabled = !micMuted))

// A capture stays tied to the devices that were default when it opened, so plugging or unplugging a headset
// left the recording silent. Reopening on the new defaults keeps the same file and recorder going.
async function followDefaultAudioDevices() {
  const current = recording
  if (!current) return
  let streams
  try {
    streams = await captureAudio()
  } catch (error) {
    console.error('Could not switch the audio devices:', error)
    return
  }
  if (recording !== current) {
    streams.flatMap((stream) => stream.getTracks()).forEach((track) => track.stop())
    return
  }
  current.sources.forEach((source) => source.disconnect())
  current.streams.flatMap((stream) => stream.getTracks()).forEach((track) => track.stop())
  current.streams = streams
  current.sources = connectSources(current.context, streams, current.recorder)
  applyMicMute(current)
  warnIfMicIsSilent(current)
}

async function recordMicSample(onSecondsLeft, isCancelled) {
  const context = new AudioContext({ sampleRate: 16000 })
  const streams = []
  try {
    await context.audioWorklet.addModule('recorder-worklet.js')
    streams.push(await openMic())
    const recorder = new AudioWorkletNode(context, 'recorder', { channelCount: 1, channelCountMode: 'explicit' })
    connectSources(context, streams, recorder)
    recorder.connect(context.destination)
    const chunks = []
    recorder.port.onmessage = ({ data }) => typeof data !== 'number' && chunks.push(data)
    for (let left = MIC_TEST_SECONDS; left > 0 && !isCancelled(); left--) {
      onSecondsLeft(left)
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    const samples = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
    chunks.reduce((offset, chunk) => (samples.set(chunk, offset), offset + chunk.length), 0)
    return { samples, micLabel: micTrack(streams).label }
  } finally {
    await releaseAudio(context, streams)
  }
}

function releaseAudio(context, streams) {
  streams.flatMap((stream) => stream.getTracks()).forEach((track) => track.stop())
  return context.close()
}

async function toggleRecording() {
  if (starting) return cancelStarting()
  if (toggling) return
  if (!recording) return startWithFeedback()
  toggling = true
  $('#record').classList.add('loading')
  $('#record').disabled = true
  $('#record-label').textContent = t('record.saving')
  try {
    await stopRecording()
  } catch (error) {
    alert(t('alert.saveRecording', { error: error.message }))
  } finally {
    toggling = false
    $('#record').classList.remove('loading')
    $('#record').disabled = false
    renderRecordState()
  }
}

async function startWithFeedback() {
  const attempt = { cancelled: false }
  starting = attempt
  renderRecordState()
  try {
    // A cancelled start may still be talking to the main process; a new one must not overlap it.
    await pendingStart?.catch(() => {})
    if (attempt.cancelled) return
    pendingStart = startRecording(attempt)
    recording = await pendingStart
  } catch (error) {
    if (!(error instanceof StartCancelled)) alert(t('alert.record', { error: error.message }))
  } finally {
    if (starting === attempt) starting = undefined
    renderRecordState()
  }
}

function cancelStarting() {
  starting.cancelled = true
  starting = undefined
  renderRecordState()
}

async function stopRecording() {
  const { context, streams } = recording
  recording = undefined
  await releaseAudio(context, streams)
  const id = await api.stopRecording()
  if (!id) return showNotice('notice.tooShort')
  showView('meetings')
  await refreshList()
  await showMeeting(id)
  processMeeting(id, 'transcribe')
}

function showNotice(key) {
  notice = key
  setTimeout(() => {
    notice = undefined
    renderRecordState()
  }, SHORT_RECORDING_NOTICE_MS)
}

async function processMeeting(id, from) {
  cancelButtons.delete(id)
  setRun(id, { step: from })
  try {
    const { cancelled } = await api.processMeeting(id, from)
    runs.delete(id)
    if (cancelled) showNotice('notice.cancelled')
  } catch (error) {
    runs.set(id, { step: runs.get(id).step, error: errorText(error) })
  }
  renderRecordState()
  await refreshList()
  if (id === selectedId) await showMeeting(id)
}

const errorText = (error) => error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const isProcessing = (id) => runs.has(id) && !runs.get(id).error

function setRun(id, run) {
  runs.set(id, run)
  if (id === selectedId) renderSteps()
  renderRecordState()
  renderList()
}

function appState() {
  if (starting) return { label: t('state.starting'), dot: 'busy' }
  if (recording) return { label: t('state.recording'), dot: 'rec' }
  if ([...runs.keys()].some(isProcessing)) return { label: t('state.processing'), dot: 'busy' }
  if (notice) return { label: t(notice), dot: 'warn' }
  return { label: t('state.ready'), dot: 'ok' }
}

function renderRecordState() {
  const state = appState()
  $('#record').classList.toggle('on', Boolean(recording))
  $('#record').classList.toggle('loading', Boolean(starting) || toggling)
  $('#record').title = starting ? t('record.clickToCancel') : ''
  $('#record-label').textContent = recordLabel()
  $('#state').textContent = state.label
  $('#state-dot').className = `dot ${state.dot}`
  $('#update-install').disabled = state.dot !== 'ok'
  $('#update-install').title = state.dot === 'ok' ? '' : t('update.waitIdle')
}

function recordLabel() {
  if (starting) return t('record.cancel')
  if (recording) return t('record.stop')
  return t('record.start')
}

function formatWhen(id) {
  const [date, time] = id.split(' ')
  return formatDayAndHour(date, time.slice(0, 5).replace('-', ':'))
}

function formatMoment(isoDate) {
  const moment = new Date(isoDate)
  return formatDayAndHour(moment.toLocaleDateString('sv'), moment.toLocaleTimeString('sv').slice(0, 5))
}

function formatDayAndHour(date, hour) {
  const today = new Date()
  const yesterday = new Date(Date.now() - 86_400_000)
  if (date === today.toLocaleDateString('sv')) return t('when.today', { time: hour })
  if (date === yesterday.toLocaleDateString('sv')) return t('when.yesterday', { time: hour })
  const day = new Date(`${date}T00:00:00`)
  return `${day.toLocaleDateString(getLocale(), { weekday: 'short', day: '2-digit', month: '2-digit' })}, ${hour}`
}

const titleOf = (meeting) => meeting.title || t('meeting.untitled', { when: formatWhen(meeting.id) })

function dotClass(meeting) {
  if (isProcessing(meeting.id)) return 'dot busy'
  return meeting.hasSummary ? 'dot ok' : 'dot warn'
}

function previewOf(meeting) {
  const run = runs.get(meeting.id)
  if (isProcessing(meeting.id)) return run.detail || stepLabel(run.step)
  return meeting.preview || t('meeting.noSummaryYet')
}

const selectedMeeting = () => meetings.find((m) => m.id === selectedId)

async function refreshList() {
  meetings = await api.listMeetings()
  renderList()
}

function renderList() {
  const query = $('#search').value.trim().toLowerCase()
  const visible = meetings.filter((m) => `${titleOf(m)} ${m.preview}`.toLowerCase().includes(query))
  $('#count').textContent = meetings.length || ''
  $('#no-meeting').hidden = Boolean(selectedId)
  if (!visible.length) {
    $('#meetings').replaceChildren(el('p', { className: 'empty', textContent: t(query ? 'list.noMatch' : 'list.empty') }))
    return
  }
  $('#meetings').replaceChildren(
    ...visible.map((meeting) => {
      const row = el(
        'button',
        {
          className: meeting.id === selectedId ? 'row on' : 'row',
          onclick: () => showMeeting(meeting.id),
          oncontextmenu: () => api.meetingMenu(meeting.id, !isProcessing(meeting.id), meeting.locked),
        },
        el('span', { className: dotClass(meeting), ariaHidden: 'true' }),
        el(
          'span',
          { className: 'row-body' },
          el('span', { className: 'row-title', textContent: titleOf(meeting) }, meeting.locked ? lockIcon() : undefined),
          el('span', { className: 'row-meta', textContent: `${formatWhen(meeting.id)} · ${meeting.minutes} min` }),
          el('span', { className: 'row-preview', textContent: previewOf(meeting) }),
        ),
      )
      if (meeting.id === selectedId) row.setAttribute('aria-current', 'true')
      return row
    }),
  )
}

async function showMeeting(id) {
  const meeting = meetings.find((m) => m.id === id)
  if (!meeting) return
  selectedId = id
  const { summary, transcript, audioUrl, done, summaryLanguage } = await api.readMeeting(id)
  summaryText = summary
  transcriptText = transcript
  doneSteps = done
  meetingSummaryLanguage = summaryLanguage
  $('#meeting').hidden = false
  $('#title').textContent = titleOf(meeting)
  $('#meta').textContent = `${formatWhen(id)} · ${meeting.minutes} min`
  renderMeetingSummaryLanguage()
  renderSteps()
  renderPlayer(audioUrl)
  renderSummary(id, summary)
  renderTranscript(transcript)
  renderTab()
  renderList()
}

function renderPlayer(audioUrl) {
  const player = $('#player')
  player.hidden = !audioUrl
  if (!audioUrl) return player.removeAttribute('src')
  // Reassigning the same URL would restart the audio when the meeting view refreshes after processing.
  if (player.getAttribute('src') !== audioUrl) player.src = audioUrl
}

const LOCK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>'

function lockIcon() {
  const icon = el('span', { className: 'row-lock', role: 'img', ariaLabel: t('lock.badge'), title: t('lock.protect') })
  icon.innerHTML = LOCK_SVG
  return icon
}

function renderLock() {
  const locked = Boolean(selectedMeeting()?.locked)
  const label = t(locked ? 'lock.unprotect' : 'lock.protect')
  $('#lock').setAttribute('aria-pressed', String(locked))
  $('#lock').setAttribute('aria-label', label)
  $('#lock').title = label
  $('#delete').title = t(locked ? 'meeting.deleteLocked' : 'meeting.delete')
  $('#delete').ariaLabel = t('meeting.delete')
}

async function toggleLock(id) {
  const meeting = meetings.find((m) => m.id === id)
  if (!meeting) return
  await api.lockMeeting(id, !meeting.locked)
  await refreshList()
  if (id === selectedId) renderSteps()
}

function renderSteps() {
  const run = runs.get(selectedId)
  const states = stepStates(doneSteps, run)
  const firstUndone = states.findIndex((state) => state !== 'done')
  const idle = !isProcessing(selectedId)
  $('#steps').hidden = firstUndone === -1
  $('#steps').replaceChildren(...STEPS.map((step, i) => stepRow(selectedId, step, states[i], run, idle && i === firstUndone)))
  $('#process').disabled = !idle || !doneSteps.includes('transcribe')
  $('#process').classList.toggle('loading', !idle)
  $('#delete').disabled = !idle || Boolean(selectedMeeting()?.locked)
  $('#meeting-summary-language').disabled = !idle
  syncCombobox($('#meeting-summary-language'))
  renderLock()
}

// Progress redraws the step rows many times a second; reusing one button per run keeps a click from landing on a replaced node.
const cancelButtons = new Map()

function cancelButton(id) {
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

function stepAction(id, step, state, withAction) {
  if (state === 'running') return cancelButton(id)
  if (!withAction) return undefined
  return el('button', { type: 'button', className: 'test-btn', textContent: STEP_VIEWS[state].action(), onclick: () => processMeeting(id, step) })
}

function stepRow(id, step, state, run, withAction) {
  const view = STEP_VIEWS[state]
  const detail = el('small', { className: view.tone, textContent: view.text(run) })
  if (state === 'error') detail.role = 'alert'
  const action = stepAction(id, step, state, withAction)
  return el('li', { className: 'setting' }, el('span', {}, stepLabel(step), detail), action)
}

function renderSummary(id, markdown) {
  if (!markdown) {
    $('#panel-summary').replaceChildren(
      el(
        'div',
        { className: 'card no-summary' },
        el('p', { textContent: t('summary.empty') }),
      ),
    )
    return
  }
  const cards = parseSummary(markdown).sections.map((section) => {
    const card = el('section', { className: 'card' })
    if (section.heading) card.append(el('h2', { textContent: section.heading }))
    let list
    for (const item of section.items) {
      if (item.kind === 'task') {
        card.append(taskRow(id, item))
        continue
      }
      if (item.kind === 'bullet') {
        list ??= card.appendChild(el('ul'))
        list.append(el('li', { textContent: item.text }))
        continue
      }
      list = undefined
      card.append(el('p', { textContent: item.text }))
    }
    return card
  })
  $('#panel-summary').replaceChildren(...cards)
}

function taskRow(id, item) {
  const checkbox = el('input', { type: 'checkbox', checked: item.done })
  const row = el('label', { className: item.done ? 'task done' : 'task' }, checkbox, el('span', { textContent: item.text }))
  checkbox.onchange = async () => {
    row.classList.toggle('done', checkbox.checked)
    await api.toggleTask(id, item.index, checkbox.checked)
    summaryText = (await api.readMeeting(id)).summary
  }
  return row
}

function renderTranscript(transcript) {
  const lines = parseTranscript(transcript)
  if (!lines.length) {
    $('#panel-transcript').replaceChildren(el('p', { className: 'muted', textContent: t('transcript.empty') }))
    return
  }
  $('#panel-transcript').replaceChildren(
    el('div', { className: 'card' }, ...lines.map((line) => el('p', { className: 'line' }, el('time', { textContent: line.time }), el('span', { textContent: line.text })))),
  )
}

const copyLabel = () => t(tab === 'summary' ? 'copy.summary' : 'copy.transcript')

function renderTab() {
  for (const [name, button, panel] of [
    ['summary', '#tab-summary', '#panel-summary'],
    ['transcript', '#tab-transcript', '#panel-transcript'],
  ]) {
    $(button).classList.toggle('on', tab === name)
    $(button).setAttribute('aria-selected', tab === name)
    $(panel).hidden = tab !== name
  }
  $('#copy').ariaLabel = copyLabel()
  $('#copy').title = copyLabel()
  $('#copy').disabled = !(tab === 'summary' ? summaryText : transcriptText)
}

function showView(view) {
  $('#view-meetings').hidden = view !== 'meetings'
  $('#view-settings').hidden = view !== 'settings'
  document.querySelectorAll('.nav').forEach((button) => button.classList.toggle('on', button.dataset.view === view))
}

function writeTranscriptionConfig(config) {
  writeConfig(transcriptionGroup, config)
  renderAudioLanguageAvailability()
  loadModels(transcriptionGroup)
}

// Parakeet has no language option: it detects the language of each stretch of speech by itself.
function renderAudioLanguageAvailability() {
  const local = readConfig(transcriptionGroup).provider === 'local'
  const language = transcriptionGroup.querySelector('[name=language]')
  language.disabled = local
  syncCombobox(language)
  $('#audio-language-hint').textContent = t(local ? 'audioLanguage.localHint' : 'audioLanguage.hint')
}

function writeConfig(group, config) {
  for (const input of group.querySelectorAll('[name]')) input.value = config[input.name] ?? ''
  group.querySelectorAll('select').forEach(syncCombobox)
  group.querySelectorAll('.cloud').forEach((row) => (row.hidden = config.provider === 'local'))
}

function readConfig(group) {
  return Object.fromEntries([...group.querySelectorAll('[name]')].map((input) => [input.name, input.value.trim()]))
}

const providerOptions = (presets) => Object.keys(presets).map((value) => new Option(providerLabel(presets, value), value))

function renderProviderOptions() {
  for (const select of form.querySelectorAll('select[name=provider]')) {
    const presets = select.closest('[data-section]').dataset.section === 'llm' ? LLM_PRESETS : TRANSCRIPTION_PRESETS
    for (const option of select.options) option.text = providerLabel(presets, option.value)
  }
}

const sortedLanguageOptions = () => CONTENT_LANGUAGES.map((code) => new Option(languageLabel(code), code)).sort((a, b) => a.text.localeCompare(b.text, getLocale()))
const summaryLanguageName = (code) => (code ? languageLabel(code) : t('summaryLanguage.auto'))

function fillSelect(select, options, value) {
  select.replaceChildren(...options)
  select.value = value
  syncCombobox(select)
}

function renderLanguageOptions() {
  const audioLanguage = transcriptionGroup.querySelector('[name=language]')
  fillSelect(audioLanguage, [new Option(t('audioLanguage.auto'), ''), ...sortedLanguageOptions()], audioLanguage.value)
  fillSelect($('#summary-language'), [new Option(t('summaryLanguage.auto'), ''), ...sortedLanguageOptions()], settingsSummaryLanguage)
  fillSelect($('#ui-language'), [new Option(t('uiLanguage.system'), 'system'), ...Object.entries(UI_LANGUAGES).map(([locale, name]) => new Option(name, locale))], uiLanguagePreference)
  renderMeetingSummaryLanguage()
}

function renderMeetingSummaryLanguage() {
  const options = [new Option(t('summaryLanguage.default', { language: summaryLanguageName(settingsSummaryLanguage) }), ''), new Option(t('summaryLanguage.auto'), 'auto'), ...sortedLanguageOptions()]
  fillSelect($('#meeting-summary-language'), options, meetingSummaryLanguage)
}

// Changing the language of a meeting that already has its reviewed text rewrites only the summary.
async function changeMeetingSummaryLanguage() {
  const id = selectedId
  const choice = $('#meeting-summary-language').value
  try {
    await api.setMeetingSummaryLanguage(id, choice)
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
    renderMeetingSummaryLanguage()
    return
  }
  meetingSummaryLanguage = choice
  if (doneSteps.includes('clean') && !isProcessing(id)) processMeeting(id, 'summarize')
}

function renderLlmGroups(configs) {
  $('#llm-groups').replaceChildren(...configs.map(llmGroup))
}

function llmGroup(config, index) {
  const group = $('#llm-template').content.firstElementChild.cloneNode(true)
  nameLlmGroup(group, index)
  group.querySelector('[data-action=remove]').hidden = !index
  const select = group.querySelector('[name=provider]')
  select.append(...providerOptions(LLM_PRESETS))
  upgradeSelects(group)
  writeLlmConfig(group, config)
  return group
}

function writeLlmConfig(group, config) {
  writeConfig(group, config)
  group.dataset.provider = config.provider
  renderConfiguredProviders(group)
  loadModels(group)
}

function switchLlmProvider(group, provider) {
  llmProfiles[group.dataset.provider] = { ...readConfig(group), provider: group.dataset.provider }
  writeLlmConfig(group, llmProfiles[provider] ?? llmFromPreset(provider))
}

const CONFIG_FIELDS = ['apiKey', 'baseURL', 'model', 'timeoutSeconds']
// Picking a provider saves its untouched preset, which must not count as configured until a field changes.
function isConfigured(config) {
  if (!config) return false
  const preset = llmFromPreset(config.provider)
  return CONFIG_FIELDS.some((field) => (config[field] ?? '') !== (preset[field] ?? ''))
}

function renderConfiguredProviders(group) {
  const select = group.querySelector('[name=provider]')
  for (const option of select.options) option.dataset.configured = isConfigured(llmProfiles[option.value])
  syncCombobox(select)
}

const comboboxOf = (select) => combos.get(select)
const syncCombobox = (select) => comboboxOf(select)?.render()
const SEARCH_FROM_OPTIONS = 6
const fieldLabel = (select) => select.getAttribute('aria-label') ?? select.closest('.setting')?.querySelector('span')?.firstChild?.textContent.trim() ?? ''

function upgradeSelects(root) {
  for (const select of root.querySelectorAll('select')) {
    if (combos.has(select)) continue
    select.hidden = true
    select.before(combobox(select))
  }
}

const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5"></path><path d="m7 9 5-5 5 5"></path></svg>'

const configuredBadge = (option) => (option.dataset.configured === 'true' ? el('span', { className: 'combo-badge', textContent: t('combo.configured') }) : undefined)

// Stands in for a hidden <select>, which keeps the value: picking an option sets it and fires the same input and change events.
// Lists long enough to scan get a search field; short ones take the keys on the list itself.
function combobox(select) {
  const listId = `combo-${++comboCount}`
  const trigger = el('button', { type: 'button', className: 'combo-trigger' })
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  const search = el('input', { className: 'combo-search', autocomplete: 'off', spellcheck: false })
  search.setAttribute('role', 'combobox')
  search.setAttribute('aria-controls', listId)
  search.setAttribute('aria-expanded', 'true')
  search.setAttribute('aria-autocomplete', 'list')
  const list = el('ul', { id: listId, className: 'combo-list', role: 'listbox', tabIndex: -1 })
  const popup = el('div', { className: 'combo-popup', hidden: true }, search, list)
  const combo = el('div', { className: 'combo' }, trigger, popup)
  let active = 0

  const searchable = () => select.options.length >= SEARCH_FROM_OPTIONS
  const keyTarget = () => (searchable() ? search : list)
  const matches = () => [...select.options].filter((option) => option.text.toLowerCase().includes(search.value.trim().toLowerCase()))
  const optionId = (option) => `${listId}-${[...select.options].indexOf(option)}`

  // Labels are read on every render, so a change of the app language reaches them.
  function renderTrigger() {
    const label = fieldLabel(select)
    search.placeholder = t('combo.search')
    search.setAttribute('aria-label', t('combo.searchField', { field: label.toLowerCase() }))
    list.setAttribute('aria-label', label)
    trigger.disabled = select.disabled
    const option = select.selectedOptions[0]
    if (!option) return
    const badge = configuredBadge(option)
    trigger.replaceChildren(...[el('span', { className: 'combo-name', textContent: option.text }), badge].filter(Boolean))
    trigger.insertAdjacentHTML('beforeend', CHEVRON)
    trigger.lastElementChild.classList.add('combo-chevron')
    trigger.setAttribute('aria-label', `${label}: ${option.text}${badge ? `, ${t('combo.configured')}` : ''}`)
  }

  function renderList() {
    const options = matches()
    active = Math.max(0, Math.min(active, options.length - 1))
    list.replaceChildren(
      ...options.map((option, index) => {
        const item = el(
          'li',
          { id: optionId(option), className: index === active ? 'combo-option active' : 'combo-option', role: 'option' },
          el('span', { className: 'combo-check', textContent: '✓', ariaHidden: 'true' }),
          el('span', { className: 'combo-name', textContent: option.text }),
          configuredBadge(option),
        )
        item.setAttribute('aria-selected', String(option.value === select.value))
        item.onmousedown = (event) => event.preventDefault()
        item.onmousemove = () => {
          if (active === index) return
          active = index
          renderList()
        }
        item.onclick = () => choose(option.value)
        return item
      }),
    )
    if (!options.length) list.append(el('li', { className: 'combo-empty', textContent: t('combo.noMatch') }))
    keyTarget().setAttribute('aria-activedescendant', options[active] ? optionId(options[active]) : '')
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }

  function open() {
    popup.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    search.value = ''
    search.hidden = !searchable()
    active = [...select.options].findIndex((option) => option.value === select.value)
    renderList()
    keyTarget().focus()
  }

  function close({ focusTrigger = true } = {}) {
    if (popup.hidden) return
    popup.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    if (focusTrigger) trigger.focus()
  }

  function choose(value) {
    close()
    if (value === select.value) return
    select.value = value
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
    renderTrigger()
  }

  const moveActive = (step) => {
    active += step
    renderList()
  }
  const SEARCH_KEYS = {
    ArrowDown: () => moveActive(1),
    ArrowUp: () => moveActive(-1),
    Home: () => moveActive(-active),
    End: () => moveActive(Infinity),
    Enter: () => matches()[active] && choose(matches()[active].value),
    Escape: () => close(),
  }

  trigger.onclick = () => (popup.hidden ? open() : close())
  trigger.onkeydown = (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open()
  }
  search.oninput = (event) => {
    event.stopPropagation()
    active = 0
    renderList()
  }
  const onListKey = (event) => {
    if (event.key === 'Tab') return close({ focusTrigger: false })
    if (!SEARCH_KEYS[event.key]) return
    event.preventDefault()
    SEARCH_KEYS[event.key]()
  }
  search.onkeydown = onListKey
  list.onkeydown = onListKey
  combo.addEventListener('focusout', (event) => {
    if (!combo.contains(event.relatedTarget)) close({ focusTrigger: false })
  })

  combos.set(select, { element: combo, render: renderTrigger })
  renderTrigger()
  return combo
}

const KEY_REQUIRED_PROVIDERS = new Set(['gemini', 'anthropic', 'openai', 'groq'])
const COMPATIBLE_PROVIDERS = new Set(['custom', 'anthropic-compatible'])
const INVALID_KEY_ERROR = /^HTTP (400|401|403)\b/
const NO_MODELS_ENDPOINT_ERROR = /^HTTP (404|405|501)\b/
const modelsKeyOf = (group) => {
  const { provider, baseURL, apiKey } = readConfig(group)
  return `${provider}\n${baseURL}\n${apiKey}`
}

function showModelHint(hint, text, { loading = false } = {}) {
  hint.hidden = !text
  hint.textContent = text ?? ''
  hint.classList.toggle('loading', loading)
}

function showModelField(group, field) {
  const picker = group.querySelector('.model-picker')
  picker.disabled = false
  syncCombobox(picker)
  comboboxOf(picker).element.hidden = field !== 'picker'
  group.querySelector('[name=model]').hidden = field === 'picker'
}

function lockModelPicker(group) {
  const picker = group.querySelector('.model-picker')
  picker.disabled = true
  syncCombobox(picker)
}

function modelFailureHint(provider, baseURL, apiKey, error) {
  const reason = errorText(error)
  if (NO_MODELS_ENDPOINT_ERROR.test(reason)) return ''
  if (INVALID_KEY_ERROR.test(reason)) return t(apiKey ? 'models.invalidKey' : 'models.needsKey')
  if (COMPATIBLE_PROVIDERS.has(provider)) return ''
  return t(provider === 'ollama' ? 'ollama.noAnswer' : 'models.noAnswer', { url: baseURL })
}

function emptyModelsHint(provider) {
  if (COMPATIBLE_PROVIDERS.has(provider)) return ''
  return t(provider === 'ollama' ? 'ollama.none' : 'models.none')
}

function scheduleLoadModels(group) {
  clearTimeout(group.modelsTimer)
  group.modelsTimer = setTimeout(() => loadModels(group), SAVE_DELAY_MS)
}

async function loadModels(group) {
  clearTimeout(group.modelsTimer)
  const run = (group.modelsRun = (group.modelsRun ?? 0) + 1)
  group.modelsKey = modelsKeyOf(group)
  const hint = group.querySelector('.model-hint')
  const picker = group.querySelector('.model-picker')
  const input = group.querySelector('[name=model]')
  const { provider, baseURL, apiKey } = readConfig(group)
  showModelHint(hint, '')
  if (provider === 'local' || !baseURL) return showModelField(group, 'input')
  if (KEY_REQUIRED_PROVIDERS.has(provider) && !apiKey) {
    showModelField(group, 'input')
    showModelHint(hint, t('models.needsKey'))
    return
  }
  // The field on screen stays put while the list loads, so a slow API does not flash the text input before the picker.
  lockModelPicker(group)
  showModelHint(hint, t(provider === 'ollama' ? 'ollama.searching' : 'models.searching'), { loading: true })
  let names
  let failure
  try {
    names = await api.listModels({ provider, baseURL, apiKey, section: group.dataset.section })
  } catch (error) {
    failure = error
  }
  if (group.modelsRun !== run) return
  if (failure) {
    showModelField(group, 'input')
    showModelHint(hint, modelFailureHint(provider, baseURL, apiKey, failure))
    return
  }
  if (!names.length) {
    showModelField(group, 'input')
    showModelHint(hint, emptyModelsHint(provider))
    return
  }
  const current = readConfig(group)
  showModelHint(hint, countText(provider === 'ollama' ? 'ollama' : 'models', names.length))
  // A typed model discovery does not know yet keeps its place in the list instead of being silently replaced.
  if (current.model && !names.includes(current.model)) names = [current.model, ...names]
  picker.replaceChildren(...names.map((name) => new Option(name)))
  picker.value = current.model || names[0]
  input.value = picker.value
  showModelField(group, 'picker')
}

function nameLlmGroup(group, index) {
  const title = index ? t('llm.fallback', { n: index }) : t('llm.primary')
  group.ariaLabel = title
  group.querySelector('.llm-title').textContent = title
  const removeButton = group.querySelector('[data-action=remove]')
  removeButton.ariaLabel = t('llm.removeNamed', { name: title.toLowerCase() })
  removeButton.title = removeButton.ariaLabel
}

const shortLabel = (section, provider) => providerLabel(PRESETS[section], provider).split(' (')[0]

function renderProviderLabels(settings) {
  $('#asr-label').textContent = shortLabel('transcription', settings.transcription.provider)
  $('#llm-label').textContent = shortLabel('llm', settings.llm.provider)
}

const uiLanguage = await api.uiLanguage()
let uiLanguagePreference = uiLanguage.preference
setLocale(uiLanguage.locale)
document.documentElement.lang = uiLanguage.locale
if (api.platform === 'darwin') {
  $('#output-row [data-i18n="output.label"]').dataset.i18n = 'output.labelMac'
  $('#open-sound-settings').dataset.i18n = 'output.openMac'
}
translateStatic(document)
translateStatic($('#llm-template').content)

transcriptionGroup.querySelector('[name=provider]').append(...providerOptions(TRANSCRIPTION_PRESETS))
upgradeSelects(form)
upgradeSelects($('#meeting'))

async function changeUiLanguage() {
  uiLanguagePreference = $('#ui-language').value
  try {
    applyUiLanguage(await api.setUiLanguage(uiLanguagePreference))
    showSaveState(t('save.done'))
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
  }
}

// Redraws everything already on screen; messages that only show for a moment keep the language they appeared in.
function applyUiLanguage(locale) {
  setLocale(locale)
  document.documentElement.lang = locale
  translateStatic(document)
  translateStatic($('#llm-template').content)
  renderProviderOptions()
  renderLanguageOptions()
  renderAudioLanguageAvailability()
  loadModels(transcriptionGroup)
  llmGroups().forEach((group, index) => {
    nameLlmGroup(group, index)
    loadModels(group)
  })
  for (const button of form.querySelectorAll('[data-action=test].loading')) button.textContent = t('action.cancel')
  document.querySelectorAll('select').forEach(syncCombobox)
  renderShortcut(...shortcutView)
  renderUpdateResult()
  renderCli(cliStatus)
  if (backupStatus) renderBackup(backupStatus)
  if ($('#restore-dialog').open) renderRestoreDialog()
  renderProviderLabels({ transcription: readConfig(transcriptionGroup), llm: readConfig(llmGroups()[0]) })
  renderRecordState()
  renderList()
  if (selectedId) showMeeting(selectedId)
  refreshAudioDevices()
}

form.addEventListener('submit', (event) => event.preventDefault())
async function saveForm() {
  const [llm, ...llmFallbacks] = llmGroups().map(readConfig)
  for (const config of [llm, ...llmFallbacks]) llmProfiles[config.provider] = config
  const settings = { transcription: readConfig(transcriptionGroup), llm, llmFallbacks, llmProfiles, summaryLanguage: $('#summary-language').value }
  try {
    await api.saveSettings(settings)
  } catch (error) {
    showSaveState(t('save.failed', { error: error.message }), true)
    return
  }
  settingsSummaryLanguage = settings.summaryLanguage
  renderMeetingSummaryLanguage()
  renderProviderLabels(settings)
  llmGroups().forEach(renderConfiguredProviders)
  showSaveState(t('save.done'))
}

function showSaveState(text, failed = false) {
  const badge = $('#save-state')
  badge.textContent = text
  badge.classList.toggle('error', failed)
  badge.hidden = false
  clearTimeout(saveStateTimer)
  if (!failed) saveStateTimer = setTimeout(() => (badge.hidden = true), SAVED_BADGE_MS)
}

async function confirmSaved(write) {
  try {
    await write
    showSaveState(t('save.done'))
  } catch (error) {
    showSaveState(t('save.failed', { error: errorText(error) }), true)
  }
}

function saveSoon() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveForm, SAVE_DELAY_MS)
}

function showTestResult(group, text, state = '') {
  const result = group.querySelector('.test-result')
  result.textContent = text ?? t(result.dataset.i18n)
  result.className = `test-result ${state}`
}

// shortcut: Cancelar only stops waiting; the request finishes in the background (at most 30 s for the AI), which is harmless.
async function testGroup(group, button) {
  const run = (group.testRun = (group.testRun ?? 0) + 1)
  const finish = (text, state) => {
    if (group.testRun !== run) return
    group.testRun++
    button.classList.remove('loading')
    button.textContent = t('action.test')
    showTestResult(group, text, state)
  }
  if (button.classList.contains('loading')) return finish(t('test.cancelled'))
  button.classList.add('loading')
  button.textContent = t('action.cancel')
  showTestResult(group, t('test.running'))
  try {
    const recorded = group.dataset.section === 'transcription' ? await recordMicSample((left) => showTestResult(group, t('test.speak', { seconds: left })), () => group.testRun !== run) : undefined
    if (group.testRun !== run) return
    if (recorded && isDigitalSilence(recorded.samples)) return finish(`✗ ${silentMicMessage(recorded.micLabel)}`, 'error')
    const samples = recorded?.samples
    showTestResult(group, t('test.running'))
    const reply = await api.testSettings(group.dataset.section, readConfig(group), samples)
    finish(t('test.ok', { reply }), 'ok')
  } catch (error) {
    finish(`✗ ${errorText(error)}`, 'error')
  }
}

function toggleSecret(_group, button) {
  const input = button.previousElementSibling
  const reveal = input.type === 'password'
  input.type = reveal ? 'text' : 'password'
  button.setAttribute('aria-pressed', reveal)
  const key = reveal ? 'key.hide' : 'key.show'
  button.setAttribute('data-i18n-aria-label', key)
  button.setAttribute('data-i18n-title', key)
  button.ariaLabel = t(key)
  button.title = t(key)
}

// The LLM cards are cloned from a template, so their buttons are handled by one listener on the form.
const GROUP_ACTIONS = {
  test: testGroup,
  reveal: toggleSecret,
  remove: (group) => {
    group.remove()
    llmGroups().forEach(nameLlmGroup)
    saveSoon()
  },
}

form.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  GROUP_ACTIONS[button.dataset.action](button.closest('[data-section]'), button)
})
api.onTestStatus((section, status) => {
  const group = $(`[data-section=${section}]`)
  if (group.querySelector('[data-action=test]').classList.contains('loading')) showTestResult(group, status)
})

form.addEventListener('input', (event) => {
  const group = event.target.closest('[data-section]')
  if (!group) return
  if (event.target.name === 'provider' && group.dataset.section === 'llm') switchLlmProvider(group, event.target.value)
  else if (event.target.name === 'provider') writeTranscriptionConfig({ ...fromPreset(TRANSCRIPTION_PRESETS, event.target.value), language: readConfig(group).language })
  else if (event.target.name === 'apiKey' || event.target.name === 'baseURL') scheduleLoadModels(group)
  showTestResult(group)
  saveSoon()
})

form.addEventListener('change', (event) => {
  if (event.target.classList.contains('model-picker')) {
    event.target.closest('[data-section]').querySelector('[name=model]').value = event.target.value
    saveSoon()
    return
  }
  if (event.target.name === 'apiKey' || event.target.name === 'baseURL') {
    const group = event.target.closest('[data-section]')
    if (group && modelsKeyOf(group) !== group.modelsKey) loadModels(group)
  }
})

$('#add-llm').onclick = () => {
  $('#llm-groups').append(llmGroup(llmFromPreset('groq'), llmGroups().length))
  saveSoon()
}
$('#record').onclick = toggleRecording
$('#update-install').onclick = () => api.installUpdate()

let availableUpdate
// Kept so that changing the app language redraws the last update message in the new language.
let renderUpdateResult = () => showUpdateResult(t('update.hint'))

function showUpdateResult(text, tone = '') {
  $('#update-result').textContent = text
  $('#update-result').className = tone
}

function setUpdateResult(render) {
  renderUpdateResult = render
  render()
}

// note, when given, returns the text that replaces the "available" message.
function downloadButtonText(update, size) {
  if (update.manual) return t('update.openPage')
  return size ? t('update.downloadSize', { size }) : t('update.download')
}

function showUpdateAvailable(update, note) {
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
  document.querySelector('.nav[data-view=settings]').classList.add('has-update')
}

function renderUpdateProgress(progress) {
  $('#update-progress').max = progress.total || 1
  $('#update-progress').value = progress.transferred
  $('#update-progress-text').textContent = downloadProgressText(progress)
}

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
document.querySelectorAll('.nav').forEach((button) => (button.onclick = () => showView(button.dataset.view)))
$('#search').oninput = renderList
const selectTab = (name) => () => {
  tab = name
  renderTab()
}
$('#tab-summary').onclick = selectTab('summary')
$('#tab-transcript').onclick = selectTab('transcript')
$('#process').onclick = () => processMeeting(selectedId, 'clean')
$('#title').onkeydown = (event) => {
  if (event.key === 'Enter') event.preventDefault()
  if (event.key === 'Escape') $('#title').textContent = titleOf(selectedMeeting())
  if (event.key === 'Enter' || event.key === 'Escape') $('#title').blur()
}
$('#title').onblur = async () => {
  const name = $('#title').textContent.trim()
  if (name === titleOf(selectedMeeting())) return
  await api.renameMeeting(selectedId, name)
  await refreshList()
  $('#title').textContent = titleOf(selectedMeeting())
}
api.onMeetingMenuAction(async (id, action) => {
  if (action === 'toggle-lock') return toggleLock(id)
  await showMeeting(id)
  if (action === 'delete') return $('#delete').click()
  $('#title').focus()
  getSelection().selectAllChildren($('#title'))
})
$('#open-folder').onclick = () => api.openMeeting(selectedId)
$('#lock').onclick = () => toggleLock(selectedId)
$('#copy').onclick = async () => {
  await navigator.clipboard.writeText(tab === 'summary' ? summaryText : transcriptText)
  $('#meeting-status').textContent = t(tab === 'summary' ? 'copied.summary' : 'copied.transcript')
  setTimeout(() => ($('#meeting-status').textContent = ''), 1500)
}
$('#delete').onclick = () =>
  withLoading($('#delete'), async () => {
    if (!confirm(t('meeting.confirmDelete', { title: titleOf(selectedMeeting()) }))) return
    await api.deleteMeeting(selectedId)
    runs.delete(selectedId)
    selectedId = undefined
    $('#meeting').hidden = true
    await refreshList()
    if (meetings.length) await showMeeting(meetings[0].id)
  })
$('#check-update').onclick = () =>
  withLoading($('#check-update'), async () => {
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
$('#theme').onchange = () => confirmSaved(api.setTheme($('#theme').value))
$('#keep-running').onchange = () => confirmSaved(api.setKeepRunning($('#keep-running').checked))
$('#mic-device').onchange = () => {
  try {
    localStorage.setItem(MIC_STORAGE_KEY, $('#mic-device').value)
    showSaveState(t('save.done'))
  } catch (error) {
    showSaveState(t('mic.saveFailed'), true)
    console.error('Could not remember the microphone:', error)
  }
}
$('#open-sound-settings').onclick = () => api.openSoundSettings()
$('#output-row').hidden = !captureSystemAudio
const renderOverlayOpacity = (percent) => ($('#overlay-opacity-value').textContent = `${percent}%`)
$('#overlay-opacity').oninput = (event) => {
  event.stopPropagation()
  const percent = Number($('#overlay-opacity').value)
  renderOverlayOpacity(percent)
  confirmSaved(api.setOverlayOpacity(percent))
}

function cliPartLine({ installed, path }, hintKey) {
  return installed ? [t('cli.installedAt', { path }), 'ok'] : [t(hintKey), '']
}

function renderCliResult(id, [text, tone]) {
  $(id).textContent = text
  $(id).className = tone
}

let cliStatus

function renderCli(status) {
  cliStatus = status
  $('#cli-command').checked = status.command.installed
  $('#cli-command').disabled = !status.supported
  $('#cli-skill').checked = status.skill.installed
  $('#cli-wsl-command').textContent = status.wslCommand ?? ''
  $('#cli-wsl-row').hidden = !status.wslCommand
  document.querySelectorAll('.cli-option').forEach((option) => (option.hidden = !status.command.installed))
  renderCliResult('#cli-command-result', status.supported ? cliPartLine(status.command, 'cli.commandHint') : [t('cli.unsupported'), ''])
  renderCliResult('#cli-skill-result', cliPartLine(status.skill, 'cli.skillHint'))
}

async function saveCli(part, input) {
  try {
    renderCli(await api.setCli(part, input.checked))
    showSaveState(t('save.done'))
  } catch (error) {
    input.checked = !input.checked
    renderCliResult(`#cli-${part}-result`, [`✗ ${errorText(error)}`, 'error'])
  }
}

$('#cli-command').onchange = (event) => saveCli('command', event.target)
$('#cli-skill').onchange = (event) => saveCli('skill', event.target)
document.querySelectorAll('[data-copy]').forEach((button) => {
  button.onclick = async () => {
    await navigator.clipboard.writeText($(`#${button.dataset.copy}`).textContent)
    button.textContent = t('action.copied')
    setTimeout(() => (button.textContent = t('action.copy')), 1500)
  }
})

let backupStatus
let backupProgress
let cancellingBackup = false
let restoring = false
let connecting = false
let connectAttempt = 0
let suggestRestore = false
const requesting = { backup: false, restore: false }
// A note replaces a row's usual line, as a function so that a change of the app language redraws it.
// The backup and restore notes last until the next operation starts or ends.
const backupNotes = {}
const restoreChoice = { meetings: [], selected: new Set() }

const isBackupUsable = (status) => status.available && status.configured && status.connected && !status.needsReconnect
const activePhase = () => backupProgress?.phase ?? (restoring ? 'restore' : 'backup')
const isActivePhase = (phase) => Boolean(backupStatus?.running) && activePhase() === phase

// A rejection that arrives while a backup or restore runs is usually "wait for it to finish", stale once it does.
function errorNote(error) {
  const message = errorText(error)
  return Object.assign(() => [`✗ ${message}`, 'error'], { untilIdle: Boolean(backupStatus?.running) })
}

function showLine(selector, [text, tone]) {
  $(selector).textContent = text
  $(selector).className = tone
}

function driveLine(status) {
  if (!status.available) return [status.error, 'error']
  if (!status.configured) return [t('backup.notConfigured'), '']
  if (backupNotes.drive) return backupNotes.drive()
  if (connecting) return [t('backup.connecting'), 'busy']
  if (status.needsReconnect) return [t('backup.reconnect'), 'error']
  if (status.connected) return [t('backup.connectedAs', { email: status.email }), 'ok']
  return [t('backup.disconnected'), '']
}

function progressLine(phase) {
  if (!backupProgress) return [t(phase === 'restore' ? 'backup.preparing' : 'backup.checking'), 'busy']
  const { index, total, file, fraction } = backupProgress
  const key = phase === 'restore' ? 'backup.downloading' : 'backup.uploading'
  return [t(key, { index, total, file, percent: Math.round(fraction * 100) }), 'busy']
}

function backupLine(status) {
  if (!isBackupUsable(status)) return ['', '']
  if (isActivePhase('backup')) return progressLine('backup')
  if (backupNotes.backup) return backupNotes.backup()
  if (status.error) return [`✗ ${status.error}`, 'error']
  if (!status.lastBackupAt) return [t('backup.never'), '']
  return [`✓ ${countText('backup.onDrive', status.meetingsOnDrive, { when: formatMoment(status.lastBackupAt) })}`, 'ok']
}

function restoreLine(status) {
  if (!isBackupUsable(status)) return ['', '']
  if (isActivePhase('restore')) return progressLine('restore')
  if (backupNotes.restore) return backupNotes.restore()
  if (!status.restorableCount) return [t('backup.nothingToRestore'), '']
  return [countText('backup.restorable', status.restorableCount, { size: downloadSize(status.restorableBytes) }), '']
}

const operationLine = (phase, status) => (phase === 'restore' ? restoreLine(status) : backupLine(status))

// Progress redraws the rows every 100 ms, so screen readers only hear an operation start and how it ended.
function announce(text) {
  $('#backup-announcer').textContent = text
}

function announceOutcome(phase) {
  announce(operationLine(phase, backupStatus)[0])
}

// The app schedules a round after every change, so those are announced only when they fail. An operation the user
// asked for is announced when it starts here, and when it ends once the request answers with its note.
function announceTransition(phase, status) {
  if (status.running && requesting[phase]) return announce(t(phase === 'restore' ? 'backup.preparing' : 'backup.checking'))
  if (!status.running && !requesting[phase] && status.error) announceOutcome(phase)
}

function renderOperationButtons(phase, start, cancel) {
  const active = isActivePhase(phase)
  start.hidden = active
  start.disabled = !isBackupUsable(backupStatus) || backupStatus.running || requesting[phase]
  start.classList.toggle('loading', requesting[phase])
  cancel.hidden = !active
  cancel.disabled = cancellingBackup
  cancel.textContent = t(cancellingBackup ? 'action.cancelling' : 'action.cancel')
}

const unavailableBackupStatus = (error) => ({
  available: false,
  configured: true,
  connected: false,
  email: null,
  includeAudio: true,
  needsReconnect: false,
  lastBackupAt: null,
  meetingsOnDrive: 0,
  running: false,
  error: errorText(error),
  restorableCount: 0,
  restorableBytes: 0,
})

// A backup:changed event can arrive before the first status read answers, and it is the newer of the two.
function renderFirstBackupStatus(status) {
  if (!backupStatus) renderBackup(status)
}

function forgetOperationView() {
  backupProgress = undefined
  cancellingBackup = false
  delete backupNotes.backup
  delete backupNotes.restore
  for (const [row, note] of Object.entries(backupNotes)) if (note.untilIdle) delete backupNotes[row]
}

function renderBackup(status) {
  const runningChanged = status.running !== Boolean(backupStatus?.running)
  const phase = activePhase()
  if (runningChanged) forgetOperationView()
  backupStatus = status
  const usable = isBackupUsable(status)
  showLine('#backup-account', driveLine(status))
  $('#backup-connect').hidden = !status.configured
  $('#backup-connect').disabled = !status.available
  $('#backup-connect').textContent = t(status.connected && !status.needsReconnect ? 'backup.disconnect' : 'backup.connect')
  $('#backup-audio').checked = status.includeAudio
  $('#backup-audio').disabled = !usable
  showLine('#backup-audio-hint', backupNotes.audio?.() ?? [t('backup.audioHint'), ''])
  showLine('#backup-result', backupLine(status))
  showLine('#restore-result', restoreLine(status))
  showLine('#import-result', backupNotes.import?.() ?? ['', ''])
  renderOperationButtons('backup', $('#backup-run'), $('#backup-cancel'))
  renderOperationButtons('restore', $('#restore-open'), $('#restore-cancel'))
  $('#restore-row').classList.toggle('suggested', suggestRestore && usable && !status.running && status.restorableCount > 0)
  if (runningChanged) announceTransition(phase, status)
}

async function connectDrive() {
  const attempt = ++connectAttempt
  connecting = true
  delete backupNotes.drive
  renderBackup(backupStatus)
  const outcome = await api.backup.connect().then(
    (status) => ({ status }),
    (error) => ({ error }),
  )
  // Clicking Conectar again restarts the sign-in, which makes the previous attempt fail; only the latest one counts.
  if (attempt !== connectAttempt) return
  connecting = false
  if (outcome.error) backupNotes.drive = errorNote(outcome.error)
  else suggestRestore = true
  renderBackup(outcome.status ?? backupStatus)
}

async function disconnectDrive() {
  connectAttempt++
  connecting = false
  suggestRestore = false
  delete backupNotes.drive
  try {
    renderBackup(await withLoading($('#backup-connect'), api.backup.disconnect))
  } catch (error) {
    backupNotes.drive = errorNote(error)
    renderBackup(backupStatus)
  }
}

const toggleDriveConnection = () => (backupStatus.connected && !backupStatus.needsReconnect ? disconnectDrive() : connectDrive())

async function changeBackupAudio() {
  delete backupNotes.audio
  try {
    renderBackup(await api.backup.setAudio($('#backup-audio').checked))
    showSaveState(t('save.done'))
  } catch (error) {
    backupNotes.audio = errorNote(error)
    renderBackup(backupStatus)
  }
}

async function runBackupNow() {
  requesting.backup = true
  renderBackup(backupStatus)
  try {
    const { cancelled } = await api.backup.run()
    if (cancelled) backupNotes.backup = () => [t('backup.cancelled'), '']
  } catch (error) {
    backupNotes.backup = errorNote(error)
  }
  requesting.backup = false
  renderBackup(backupStatus)
  announceOutcome('backup')
}

function cancelBackupOperation() {
  cancellingBackup = true
  api.backup.cancel()
  renderBackup(backupStatus)
}

async function openRestoreDialog() {
  requesting.restore = true
  suggestRestore = false
  delete backupNotes.restore
  renderBackup(backupStatus)
  try {
    showRestoreDialog(await api.backup.restorable())
  } catch (error) {
    backupNotes.restore = errorNote(error)
    announceOutcome('restore')
  }
  requesting.restore = false
  renderBackup(backupStatus)
}

function showRestoreDialog(meetings) {
  restoreChoice.meetings = meetings
  restoreChoice.selected = new Set(meetings.filter((meeting) => !meeting.deletedHere).map((meeting) => meeting.id))
  $('#restore-show-deleted').checked = false
  renderRestoreDialog()
  $('#restore-dialog').showModal()
}

const visibleRestorable = () => restoreChoice.meetings.filter((meeting) => !meeting.deletedHere || $('#restore-show-deleted').checked)
const chosenRestorable = () => visibleRestorable().filter((meeting) => restoreChoice.selected.has(meeting.id))

function renderRestoreDialog() {
  const visible = visibleRestorable()
  $('#restore-show-deleted-row').hidden = !restoreChoice.meetings.some((meeting) => meeting.deletedHere)
  const emptyState = el('p', { className: 'empty', textContent: t('backup.nothingToRestore') })
  $('#restore-list').replaceChildren(...(visible.length ? visible.map(restoreItem) : [emptyState]))
  renderRestoreConfirm()
}

function renderRestoreConfirm() {
  const count = chosenRestorable().length
  $('#restore-confirm').textContent = t('backup.restoreCount', { n: count })
  $('#restore-confirm').disabled = !count
}

function restoreItem(meeting) {
  const checkbox = el('input', { type: 'checkbox', checked: restoreChoice.selected.has(meeting.id) })
  checkbox.onchange = () => {
    if (checkbox.checked) restoreChoice.selected.add(meeting.id)
    else restoreChoice.selected.delete(meeting.id)
    renderRestoreConfirm()
  }
  const details = `${formatWhen(meeting.id)} · ${meeting.minutes} min · ${downloadSize(meeting.bytes)}`
  return el(
    'label',
    { className: meeting.deletedHere ? 'restore-item deleted' : 'restore-item' },
    checkbox,
    el('span', { className: 'row-body' }, el('span', { className: 'row-title', textContent: titleOf(meeting) }), el('span', { className: 'row-meta', textContent: details })),
  )
}

// Hiding the meetings deleted here again also unticks them, so nothing hidden gets restored.
function toggleDeletedHere() {
  if (!$('#restore-show-deleted').checked) restoreChoice.meetings.filter((meeting) => meeting.deletedHere).forEach((meeting) => restoreChoice.selected.delete(meeting.id))
  renderRestoreDialog()
}

function restoreCancelledText(count) {
  if (!count) return t('backup.restoreCancelled.none')
  return countText('backup.restoreCancelled', count)
}

function restoreNote({ restored, cancelled }) {
  if (cancelled) return () => [restoreCancelledText(restored.length), '']
  return () => [`✓ ${countText('backup.restored', restored.length)}`, 'ok']
}

async function restoreChosen() {
  const ids = chosenRestorable().map((meeting) => meeting.id)
  $('#restore-dialog').close()
  restoring = true
  requesting.restore = true
  renderBackup(backupStatus)
  try {
    backupNotes.restore = restoreNote(await api.backup.restore(ids))
  } catch (error) {
    backupNotes.restore = errorNote(error)
  }
  restoring = false
  requesting.restore = false
  renderBackup(backupStatus)
  announceOutcome('restore')
  await refreshList()
}

function importText({ imported, existing }) {
  const parts = [imported.length ? countText('import.imported', imported.length) : t('import.imported.none')]
  if (existing.length) parts.push(countText('import.existing', existing.length))
  return parts.join(', ')
}

function importNote(result) {
  return () => [`✓ ${importText(result)}`, 'ok']
}

const importFromFolder = () =>
  withLoading($('#import-folder'), async () => {
    delete backupNotes.import
    let result
    try {
      result = await api.importMeetings()
    } catch (error) {
      backupNotes.import = errorNote(error)
    }
    if (result) backupNotes.import = importNote(result)
    if (backupStatus) renderBackup(backupStatus)
    if (result) await refreshList()
  })

$('#backup-connect').onclick = toggleDriveConnection
$('#backup-audio').onchange = changeBackupAudio
$('#backup-run').onclick = runBackupNow
$('#backup-cancel').onclick = cancelBackupOperation
$('#restore-open').onclick = openRestoreDialog
$('#restore-cancel').onclick = cancelBackupOperation
$('#restore-show-deleted').onchange = toggleDeletedHere
$('#restore-dismiss').onclick = () => $('#restore-dialog').close()
$('#restore-confirm').onclick = restoreChosen
$('#import-folder').onclick = importFromFolder
api.backup.onChanged(renderBackup)
api.backup.onProgress((progress) => {
  backupProgress = progress
  if (backupStatus) renderBackup(backupStatus)
})

api.onMeetingProgress((id, step, detail) => setRun(id, { step, detail }))
api.onToggleRecording(toggleRecording)
// Only the mic track is disabled, so the PC audio keeps being recorded while the mic is muted.
api.onMicMuted((muted) => {
  if (!recording) return
  recording.micMuted = muted
  applyMicMute(recording)
})
let deviceChangeTimer
// Plugging a headset fires several devicechange events in a row; react once they settle.
navigator.mediaDevices.ondevicechange = () => {
  clearTimeout(deviceChangeTimer)
  deviceChangeTimer = setTimeout(() => {
    refreshAudioDevices()
    followDefaultAudioDevices()
  }, DEVICE_SETTLE_MS)
}

function chosenMic() {
  try {
    return localStorage.getItem(MIC_STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

let knownDevices
const isDeviceAlias = (device) => device.deviceId === 'default' || device.deviceId === 'communications'
const deviceName = (device) => device?.label.replace(/^(Padrão|Default|Comunicações|Communications) - /, '') || t('device.other')
const defaultDevice = (devices, kind) => devices.find((device) => device.kind === kind && device.deviceId === 'default')

async function refreshAudioDevices() {
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind !== 'videoinput')
  renderMicOptions(devices)
  $('#output-hint').textContent = outputHint(devices)
  if (knownDevices) warnAboutNewAudioDevice(devices)
  knownDevices = devices
}

function outputHint(devices) {
  if (!systemAudioFollowsDefaultOutput) return t('output.hintMac')
  return t('output.hint', { device: deviceName(defaultDevice(devices, 'audiooutput')) })
}

function automaticMicLabel(devices) {
  const systemDefault = defaultDevice(devices, 'audioinput')
  if (!systemDefault?.label) return t('mic.default')
  return t('mic.defaultNamed', { device: deviceName(systemDefault) })
}

function renderMicOptions(devices) {
  const mics = devices.filter((device) => device.kind === 'audioinput' && !isDeviceAlias(device))
  const select = $('#mic-device')
  const chosen = chosenMic()
  const missing = Boolean(chosen) && !mics.some((device) => device.deviceId === chosen)
  select.replaceChildren(new Option(automaticMicLabel(devices), ''), ...mics.map((device, index) => new Option(device.label || t('mic.numbered', { n: index + 1 }), device.deviceId)))
  select.value = missing ? '' : chosen
  $('#mic-hint').textContent = t(missing ? 'mic.missing' : 'mic.hint')
  syncCombobox(select)
}

// A headset only helps if it is what the app records from: the chosen (or default) mic and, on Windows, the default output.
function warnAboutNewAudioDevice(devices) {
  const known = new Set(knownDevices.map((device) => `${device.kind}:${device.deviceId}`))
  const added = devices.filter((device) => !isDeviceAlias(device) && !known.has(`${device.kind}:${device.deviceId}`))
  const output = added.find((device) => device.kind === 'audiooutput')
  const mic = added.find((device) => device.kind === 'audioinput')
  if (!output && !mic) return
  const recordedMic = devices.find((device) => device.kind === 'audioinput' && device.deviceId === chosenMic()) ?? defaultDevice(devices, 'audioinput')
  const recordedOutput = defaultDevice(devices, 'audiooutput')
  const problems = []
  if (systemAudioFollowsDefaultOutput && output && recordedOutput?.groupId !== output.groupId) problems.push(t('device.outputElsewhere', { device: deviceName(recordedOutput) }))
  if (mic && recordedMic?.groupId !== mic.groupId) problems.push(t('device.micElsewhere', { device: deviceName(recordedMic) }))
  const body = problems.length ? problems.join(' ') : t('device.alreadyUsed')
  const notification = new Notification(t('device.connected', { device: deviceName(output ?? mic) }), { body })
  notification.onclick = () => api.overlay.openSettings()
}
api.onShowSettings(() => showView('settings'))

$('#ui-language').onchange = changeUiLanguage
$('#summary-language').onchange = saveSoon
$('#meeting-summary-language').onchange = changeMeetingSummaryLanguage

const settings = await api.getSettings()
llmProfiles = settings.llmProfiles
settingsSummaryLanguage = settings.summaryLanguage
renderLanguageOptions()
writeTranscriptionConfig(settings.transcription)
renderLlmGroups([settings.llm, ...settings.llmFallbacks])
renderProviderLabels(settings)
renderRecordState()

let shortcutView = []

function renderShortcut(label, hintKey = 'shortcut.hint') {
  shortcutView = [label, hintKey]
  $('#shortcut').hidden = !label
  $('#shortcut').textContent = label ?? ''
  $('#shortcut-setting').textContent = label ?? t('shortcut.unavailable')
  $('#shortcut-hint').textContent = t(hintKey)
}

function nextShortcut() {
  return new Promise((resolve) => {
    const onKey = (event) => {
      event.preventDefault()
      const cancelled = event.key === 'Escape'
      const accelerator = acceleratorFromKey(event)
      if (!cancelled && !accelerator) return
      window.removeEventListener('keydown', onKey, true)
      resolve(cancelled ? null : accelerator)
    }
    window.addEventListener('keydown', onKey, true)
  })
}

async function changeShortcut() {
  const button = $('#change-shortcut')
  await api.pauseShortcut()
  button.textContent = t('shortcut.press')
  const accelerator = await nextShortcut()
  button.textContent = t('shortcut.change')
  const { label, taken } = await api.setShortcut(accelerator)
  renderShortcut(label, taken ? 'shortcut.taken' : undefined)
  if (accelerator && label && !taken) showSaveState(t('save.done'))
}

$('#change-shortcut').onclick = changeShortcut
renderShortcut(await api.shortcut())
renderUpdateResult()
$('#app-version').textContent = await api.version()
$('#theme').value = await api.theme()
$('#keep-running').checked = await api.keepRunning()
$('#overlay-opacity').value = await api.overlayOpacity()
await refreshAudioDevices()
renderOverlayOpacity(Number($('#overlay-opacity').value))
syncCombobox($('#theme'))
renderCli(await api.cliStatus())
// Reading the backup status can wait on a keychain prompt, so it must not hold up the meeting list.
api.backup.status().then(renderFirstBackupStatus, (error) => renderFirstBackupStatus(unavailableBackupStatus(error)))

await refreshList()
if (meetings.length) await showMeeting(meetings[0].id)

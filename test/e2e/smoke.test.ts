import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { AddressInfo } from 'node:net'
import { _electron as electron } from 'playwright-core'
import type { ElectronApplication, Page } from 'playwright-core'
import { HEADER_BYTES, SAMPLE_RATE, encodeWav, wavHeader } from '../../src/main/processing/wav.ts'
import { ACTIVITY_FRAME_SAMPLES, decodeActivityTrack } from '../../src/shared/activity-track.ts'
import { MESSAGES } from '../../src/shared/messages.ts'
import type { CompressionStatus, Settings } from '../../src/shared/types.ts'

const ROOT = path.join(import.meta.dirname, '..', '..')
const MEETING_ID = '2026-01-15 10-00-00'
const MEETING_TITLE = 'Planejamento do trimestre'
const SUMMARY = `# ${MEETING_TITLE}\n\n## Resumo\n\n- Orçamento aprovado para o trimestre.\n\n## Tarefas\n\n- [ ] Ana: enviar a proposta revisada\n`
const TRANSCRIPT = '[00:00] Vamos começar pelo orçamento.\n[00:12] O orçamento foi aprovado.\n'
const SETTINGS_PAGES = ['transcription', 'llm', 'recording', 'backup', 'appearance', 'agents', 'about']
// A player in this state holds no file, so it cannot go back to read one that was deleted.
const HAVE_NOTHING = 0
const FAKE_API_KEY = 'sk-proj-e2eFakeKeyZx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4lP7o'

let home: string
let app: ElectronApplication
let page: Page
const pageErrors: string[] = []

function seedMeeting(folder: string) {
  const dir = path.join(folder, 'documents', 'Free AI Note Taker', MEETING_ID)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'resumo.md'), SUMMARY)
  fs.writeFileSync(path.join(dir, 'transcricao.md'), TRANSCRIPT)
  fs.writeFileSync(path.join(dir, 'transcricao-bruta.md'), TRANSCRIPT)
}

function homeWithOneMeeting() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-e2e-'))
  seedMeeting(folder)
  return folder
}

// Point E2E_EXECUTABLE at a packaged app's binary to check the installer's contents instead of the local build.
const packagedApp = process.env.E2E_EXECUTABLE
const launch = (folder: string) => electron.launch({ ...(packagedApp ? { executablePath: packagedApp, args: [] } : { args: [ROOT] }), env: { ...process.env, FREE_AI_NOTE_TAKER_HOME: folder } })

async function mainWindow(launched: ElectronApplication) {
  const isMain = (window: Page) => window.url().includes('main-window/index.html')
  return launched.windows().find(isMain) ?? launched.waitForEvent('window', isMain)
}

// The buttons show before they answer to clicks. The meetings are loaded after every button is ready.
const untilReady = (window: Page) => window.locator('#meetings .row').first().waitFor()

const logFile = (folder: string) => path.join(folder, 'userData', 'logs', 'app.log')
const readLog = (folder: string) => (fs.existsSync(logFile(folder)) ? fs.readFileSync(logFile(folder), 'utf8') : '')

async function untilLogged(folder: string, text: string) {
  for (let attempt = 0; attempt < 50 && !readLog(folder).includes(text); attempt++) await new Promise((resolve) => setTimeout(resolve, 100))
  return readLog(folder)
}

function collectErrors(window: Page, errors: string[]) {
  window.on('pageerror', (error) => errors.push(error.message))
  // A resource that failed to load is only named in where the message came from.
  window.on('console', (message) => message.type() === 'error' && errors.push([message.text(), message.location().url].filter(Boolean).join(' at ')))
}

before(async () => {
  home = homeWithOneMeeting()
  app = await launch(home)
  page = await mainWindow(app)
  collectErrors(page, pageErrors)
})

after(async () => {
  await app?.close()
  fs.rmSync(home, { recursive: true, force: true })
})

test('lists the meetings in the notes folder and opens the first one', async () => {
  await page.locator('#meetings').getByText(MEETING_TITLE).waitFor()
  await page.locator('#meeting').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#title').textContent(), MEETING_TITLE)
  await page.locator('#panel-summary').getByText('Orçamento aprovado para o trimestre.').waitFor()
})

test('shows the transcript of the open meeting', async () => {
  await page.locator('#tab-transcript').click()
  await page.locator('#panel-transcript').getByText('O orçamento foi aprovado.').waitFor()
})

test('plays the audio from a time mark, which is plain text while the meeting has no audio', async () => {
  const audio = path.join(home, 'documents', 'Free AI Note Taker', MEETING_ID, 'audio.wav')
  const reopenMeeting = () => page.locator('#meetings .row').first().click()
  assert.equal(await page.locator('#panel-transcript .time-mark').count(), 0)
  assert.equal(await page.locator('#panel-transcript .line time').count(), 2)

  fs.writeFileSync(audio, encodeWav(new Float32Array(SAMPLE_RATE * 30)))
  await reopenMeeting()
  await page.locator('#panel-transcript .time-mark[aria-label*="00:12"]').click()
  await page.locator('#panel-transcript .line.playing').getByText('O orçamento foi aprovado.').waitFor()
  assert.deepEqual(await page.evaluate("[document.querySelector('#player').currentTime >= 12, document.querySelector('#player').paused]"), [true, false])

  await page.evaluate("document.querySelector('#player').pause()")
  fs.rmSync(audio)
  await reopenMeeting()
  await page.locator('#player').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate("document.querySelector('#player').readyState"), HAVE_NOTHING)
})

test('searches what was said in every meeting, without needing the accents, and opens the line found', async () => {
  await page.locator('#tab-summary').click()
  await page.locator('button[data-view="settings"]').click()
  await page.keyboard.press('ControlOrMeta+f')
  assert.equal(await page.evaluate('document.activeElement.id'), 'search')

  await page.keyboard.type('comecar')
  await page.locator('#meetings .row mark').getByText('começar').click()
  await page.locator('#panel-transcript .line.found').getByText('Vamos começar pelo orçamento.').waitFor()
  assert.equal(await page.locator('#tab-transcript').getAttribute('aria-selected'), 'true')

  await page.locator('#search').fill('nada disso existe')
  await page.locator('#meetings .empty').getByText('nada disso existe').waitFor()

  await page.locator('#search').press('Escape')
  await page.locator('#meetings .row.on .row-preview').waitFor()
  assert.equal(await page.locator('#search').inputValue(), '')
})

test('copies the shown tab as formatted text for rich editors and as Markdown for plain ones', async () => {
  await page.evaluate(`navigator.clipboard.write = async ([item]) => {
    const flavours = await Promise.all(item.types.map(async (type) => [type, await (await item.getType(type)).text()]))
    window.copied = Object.fromEntries(flavours)
  }`)
  await page.locator('#tab-summary').click()
  await page.locator('#copy').click()
  await page.locator('#meeting-status:not(:empty)').waitFor()
  const copied = (await page.evaluate('window.copied')) as Record<string, string>

  assert.equal(copied['text/plain'], SUMMARY)
  assert.match(
    copied['text/html'] ?? '',
    /^<h1>Planejamento do trimestre<\/h1>\n<h2>Resumo<\/h2>\n<ul><li>Orçamento aprovado para o trimestre.<\/li><\/ul>\n<h2>Tarefas<\/h2>\n<p class="task">☐ Ana: enviar a proposta revisada<\/p>$/,
  )
})

test('saves the open meeting as a PDF named after its day and title, in the folder the user picks', async () => {
  await app.evaluate(({ dialog, shell }, folder) => {
    dialog.showSaveDialog = async (_window: unknown, options?: { defaultPath?: string }) => ({ canceled: false, filePath: `${folder}/${options?.defaultPath}` })
    shell.showItemInFolder = () => {}
  }, home)
  await page.locator('#export-pdf').click()
  await page.locator('#meeting-status').getByText('.pdf').waitFor()

  const pdf = fs.readFileSync(path.join(home, `2026-01-15 ${MEETING_TITLE}.pdf`))
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
})

test('sends whoever asks about a meeting without an AI service set up to the page where one is set up', async () => {
  await page.locator('#tab-ask').click()
  await page.locator('#ask-input').fill('O que foi decidido?')
  await page.locator('#ask-input').press('Enter')
  await page.locator('#ask-log .ask-problem[role="alert"] button').click()
  await page.locator('section[data-page="llm"]').waitFor({ state: 'visible' })

  await page.locator('button[data-view="meetings"]').click()
  assert.equal(await page.locator('#ask-input').inputValue(), 'O que foi decidido?')
  assert.equal(await page.locator('#ask-log .ask-suggestions button').count(), 4)
  assert.equal(fs.existsSync(path.join(home, 'documents', 'Free AI Note Taker', MEETING_ID, 'perguntas.json')), false)
})

test('gathers the tasks of every meeting in one view, where ticking one changes the meeting too', async () => {
  const summaryFile = path.join(home, 'documents', 'Free AI Note Taker', MEETING_ID, 'resumo.md')
  const savedSummary = () => fs.readFileSync(summaryFile, 'utf8')
  const taskInView = page.locator('#tasks .task').filter({ hasText: 'Ana: enviar a proposta revisada' })
  await page.locator('button[data-view="tasks"]').click()
  await taskInView.waitFor()
  assert.equal(await page.locator('#tasks-count').textContent(), '1')
  assert.equal(await page.locator('#tasks .task-meeting').textContent(), MEETING_TITLE)

  await page.locator('#tasks-filter').fill('nada disso existe')
  await page.locator('#tasks .empty').getByText('nada disso existe').waitFor()
  await page.locator('#tasks-filter').fill('REVISADA')
  await taskInView.waitFor()
  await page.locator('#tasks-filter').press('Escape')
  assert.equal(await page.locator('#tasks-filter').inputValue(), '')

  await taskInView.locator('input').check()
  await waitUntil(() => savedSummary().includes('- [x] Ana: enviar a proposta revisada'), 'the tick to reach the summary file')
  await page.locator('#tasks-count:empty').waitFor({ state: 'attached' })

  await page.locator('#tasks .task-meeting').click()
  await page.locator('#view-meetings').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#title').textContent(), MEETING_TITLE)
  await page.locator('#tab-summary').click()
  const taskInMeeting = page.locator('#panel-summary .task input')
  assert.equal(await taskInMeeting.isChecked(), true)

  await page.locator('button[data-view="tasks"]').click()
  await page.locator('#tasks .empty').waitFor()
  assert.equal(await page.locator('#tasks .task').count(), 0)
  await page.locator('#tasks-show-done').check()
  assert.equal(await page.locator('#tasks .task.done input').isChecked(), true)
  await page.locator('#tasks-show-done').uncheck()

  await page.locator('button[data-view="meetings"]').click()
  await taskInMeeting.uncheck()
  await page.locator('#tasks-count').getByText('1').waitFor()
  assert.equal(savedSummary(), SUMMARY)
  await page.locator('button[data-view="tasks"]').click()
  assert.equal(await taskInView.locator('input').isChecked(), false)
  await page.locator('button[data-view="meetings"]').click()
})

test('opens every settings page', async () => {
  await page.locator('button[data-view="settings"]').click()
  for (const name of SETTINGS_PAGES) {
    await page.locator(`button[data-page="${name}"]`).click()
    await page.locator(`section[data-page="${name}"]`).waitFor({ state: 'visible' })
  }
})

test('fills every settings page with what the main process answers', async () => {
  assert.ok((await page.locator('#transcription-list .provider').count()) > 0)
  assert.ok((await page.locator('#llm-list .provider.on').count()) > 0)
  assert.ok((await page.locator('#ui-language option').count()) > 1)
  assert.ok((await page.locator('#mic-device option').count()) > 0)
  assert.match((await page.locator('#app-version').textContent()) ?? '', /\d+\.\d+\.\d+/)
  assert.notEqual(await page.locator('#shortcut-setting').textContent(), '')
  assert.notEqual(await page.locator('#cli-skill-result').textContent(), '')
  assert.notEqual(await page.locator('#update-result').textContent(), '')
  assert.equal(await page.locator('#save-state').isHidden(), true)
})

test('shows settings for an AI app that start a server reading the meetings over the Model Context Protocol', async () => {
  const { command, args, env } = JSON.parse((await page.locator('#mcp-config').textContent()) ?? '{}').mcpServers['free-ai-notes']
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_meetings', arguments: {} } },
  ]

  const written = execFileSync(command, args, { env: { ...process.env, ...env }, input: requests.map((request) => `${JSON.stringify(request)}\n`).join(''), encoding: 'utf8' })

  const [started, listed] = written
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(started.result.serverInfo.name, 'free-ai-notes')
  assert.equal(listed.result.isError, false)
  assert.ok(JSON.parse(listed.result.content[0].text).some((meeting: { id: string }) => meeting.id === MEETING_ID))
})

test('offers to copy the diagnostics and to open the logs folder on the About page', async () => {
  await page.locator('button[data-page="about"]').click()
  await page.locator('#copy-diagnostics').waitFor({ state: 'visible' })
  await page.locator('#open-logs').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#copy-diagnostics').isEnabled(), true)
  assert.equal(await page.locator('#open-logs').isEnabled(), true)
  assert.notEqual(await page.locator('#diagnostics-result').textContent(), '')
  assert.notEqual(await page.locator('#logs-result').textContent(), '')
  assert.equal(await page.locator('section[data-page="about"] [data-i18n="diagnostics.privacy"]').isVisible(), true)
})

test('copies a diagnostics report that has the app version and not the saved API key', async () => {
  const settings = (await page.evaluate('window.api.getSettings()')) as Settings
  await page.evaluate(`window.api.saveSettings(${JSON.stringify({ ...settings, llm: { ...settings.llm, apiKey: FAKE_API_KEY } })})`)
  const version = await page.locator('#app-version').textContent()
  const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText())
  try {
    await page.locator('#copy-diagnostics').click()
    await page.locator('#diagnostics-result.ok').waitFor()
    const report = await app.evaluate(({ clipboard }) => clipboard.readText())
    assert.ok(report.includes(`App version: ${version}`), report)
    assert.match(report, /^ {2}1\. \S+ · model \S+ · key: yes$/m)
    assert.match(report, /INFO {2}app started version=/)
    assert.equal(report.includes(FAKE_API_KEY), false, report)
    assert.equal(report.includes(MEETING_TITLE), false, report)
    assert.equal(readLog(home).includes(FAKE_API_KEY), false)
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)
  }
})

test('writes an error nobody caught in a window to the log file', async () => {
  const errorHome = homeWithOneMeeting()
  const errorApp = await launch(errorHome)
  try {
    const window = await mainWindow(errorApp)
    await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
    await window.evaluate(`setTimeout(() => { throw new Error('e2e uncaught with key ${FAKE_API_KEY}') })`)
    await window.evaluate("void Promise.reject(new Error('e2e rejected'))")
    const log = await untilLogged(errorHome, 'e2e rejected')
    assert.match(log, /ERROR main window error: Error: e2e uncaught with key \[removed\]/)
    assert.match(log, /ERROR main window unhandledrejection: Error: e2e rejected/)
    assert.equal(log.includes(FAKE_API_KEY), false)
  } finally {
    await errorApp.close()
    fs.rmSync(errorHome, { recursive: true, force: true })
  }
})

test('keeps the recording overlay hidden until a recording starts', async () => {
  const overlayIsVisible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('overlay.html') && window.isVisible()))
  assert.equal(overlayIsVisible, false)
})

// The audio test deletes the file under a player that has it open, and Chromium logs each read it still tries
// before the app lets go of the file. That the app does let go is checked there.
const isReadOfTheDeletedAudio = (error: string) => error.startsWith('Failed to load resource: net::ERR_FILE_NOT_FOUND') && error.endsWith(`/${encodeURIComponent(MEETING_ID)}/audio.wav`)

test('runs without script errors', () => {
  assert.deepEqual(
    pageErrors.filter((error) => !isReadOfTheDeletedAudio(error)),
    [],
  )
})

async function launchedIn(folder: string, check: (window: Page, startupErrors: string[]) => Promise<void>) {
  const launched = await launch(folder)
  try {
    const window = await mainWindow(launched)
    const startupErrors: string[] = []
    collectErrors(window, startupErrors)
    // The first load may have reported its errors before anyone listened, or still log them before the reload commits.
    const clearBeforeReload = (frame: ReturnType<Page['mainFrame']>) => {
      if (frame !== window.mainFrame()) return
      startupErrors.length = 0
      window.off('framenavigated', clearBeforeReload)
    }
    window.on('framenavigated', clearBeforeReload)
    await window.reload()
    await untilReady(window)
    await check(window, startupErrors)
  } finally {
    await launched.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

async function showsTheMeetingAndReadiesRecord(window: Page) {
  await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
  await window.locator('#meeting').waitFor({ state: 'visible' })
  assert.equal(await window.locator('#title').textContent(), MEETING_TITLE)
  assert.equal(await window.evaluate("typeof document.querySelector('#record').onclick"), 'function')
  assert.notEqual(await window.locator('#record-label').textContent(), '')
}

test('starts with the default settings, says so and keeps the damaged file when the settings cannot be read', async () => {
  const brokenHome = homeWithOneMeeting()
  const userData = path.join(brokenHome, 'userData')
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(path.join(userData, 'settings.json'), '{ not json')
  const brokenApp = await launch(brokenHome)
  try {
    const window = await mainWindow(brokenApp)
    await showsTheMeetingAndReadiesRecord(window)
    const keptFiles = fs.readdirSync(userData).filter((name) => /^settings\.damaged-.+\.json$/.test(name))
    assert.equal(keptFiles.length, 1)
    assert.equal(fs.readFileSync(path.join(userData, keptFiles[0]), 'utf8'), '{ not json')
    assert.equal(await window.locator('#app-notices .notice').count(), 1)
    assert.ok((await window.locator('#app-notices .notice').textContent())?.includes(keptFiles[0]))
    assert.ok((await window.locator('#transcription-list .provider').count()) > 0)
    assert.ok((await window.locator('#llm-list .provider.on').count()) > 0)

    await window.locator('#app-notices .notice button').click()
    assert.equal(await window.locator('#app-notices').isHidden(), true)

    const errorsAfterReload: string[] = []
    collectErrors(window, errorsAfterReload)
    await window.reload()
    await showsTheMeetingAndReadiesRecord(window)
    assert.ok((await window.locator('#transcription-list .provider').count()) > 0)
    assert.equal(await window.locator('#app-notices .notice').count(), 0)
    assert.deepEqual(errorsAfterReload, [])
  } finally {
    await brokenApp.close()
    fs.rmSync(brokenHome, { recursive: true, force: true })
  }
})

test('still lists the meetings and readies Record when one area of the window cannot load', async () => {
  const brokenHome = homeWithOneMeeting()
  // A folder where the app expects a file: reading that preference fails, whatever the system.
  fs.mkdirSync(path.join(brokenHome, 'userData', 'overlay-opacity.txt'), { recursive: true })
  await launchedIn(brokenHome, async (window, startupErrors) => {
    await showsTheMeetingAndReadiesRecord(window)
    assert.match((await window.locator('#app-version').textContent()) ?? '', /\d+\.\d+\.\d+/)
    assert.notEqual(await window.locator('#shortcut-setting').textContent(), '')
    assert.ok((await window.locator('#transcription-list .provider').count()) > 0)
    const notices = await window.locator('#app-notices .notice').allTextContents()
    assert.equal(startupErrors.length, 1, startupErrors.join('\n'))
    assert.match(startupErrors[0], /^Could not load the preferences:/)
    assert.equal(notices.length, 1, notices.join('\n'))
  })
})

const SPOKEN_ID = '2026-01-18 10-00-00'
const SPOKEN_TRANSCRIPT = '[00:00] Lucas: Eu mando a proposta até sexta.\n[00:12] Participantes: Combinado, a gente revisa na segunda.\n[00:20] hm\n'

function homeWithASpokenMeeting() {
  const folder = homeWithOneMeeting()
  const dir = meetingDirIn(folder, SPOKEN_ID)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'transcricao.md'), SPOKEN_TRANSCRIPT)
  fs.writeFileSync(path.join(dir, 'transcricao-bruta.md'), SPOKEN_TRANSCRIPT)
  fs.writeFileSync(path.join(dir, 'falantes.json'), JSON.stringify({ me: 'Lucas', others: 'Participantes' }))
  fs.writeFileSync(path.join(dir, 'audio.wav'), encodeWav(new Float32Array(SAMPLE_RATE * 30)))
  return folder
}

test('shows who said each line of the transcript, and keeps it when copying, searching and playing', async () => {
  await launchedIn(homeWithASpokenMeeting(), async (window, startupErrors) => {
    const lines = window.locator('#panel-transcript .line')
    await window.locator('#tab-transcript').click()
    await lines.first().waitFor()

    assert.deepEqual(await lines.locator('.speaker').allTextContents(), ['Lucas', 'Participantes', ''])
    assert.deepEqual(await lines.locator('.speaker').evaluateAll((tags) => tags.map((tag) => tag.className)), ['speaker me', 'speaker others', 'speaker'])
    assert.deepEqual(await lines.locator('span:not(.speaker)').allTextContents(), ['Eu mando a proposta até sexta.', 'Combinado, a gente revisa na segunda.', 'hm'])

    await window.locator('#panel-transcript .time-mark[aria-label*="00:12"]').click()
    await window.locator('#panel-transcript .line.playing').getByText('Combinado, a gente revisa na segunda.').waitFor()
    await window.evaluate("document.querySelector('#player').pause()")

    await window.evaluate(`navigator.clipboard.write = async ([item]) => {
      const flavours = await Promise.all(item.types.map(async (type) => [type, await (await item.getType(type)).text()]))
      window.copied = Object.fromEntries(flavours)
    }`)
    await window.locator('#copy').click()
    await window.locator('#meeting-status:not(:empty)').waitFor()
    const copied = (await window.evaluate('window.copied')) as Record<string, string>
    assert.equal(copied['text/plain'], SPOKEN_TRANSCRIPT)
    assert.match(copied['text/html'] ?? '', /^<p class="line"><span class="time">\[00:00\]<\/span> <span><strong class="speaker">Lucas:<\/strong> Eu mando a proposta até sexta.<\/span><\/p>\n/)
    assert.match(copied['text/html'] ?? '', /<p class="line"><span class="time">\[00:20\]<\/span> hm<\/p>$/)

    await window.locator('#search').fill('proposta')
    await window.locator('#meetings .row-hit').getByText('Lucas: Eu mando a').waitFor()
    await window.locator('#meetings .row mark').getByText('proposta').first().click()
    await window.locator('#panel-transcript .line.found').getByText('Eu mando a proposta até sexta.').waitFor()
    await window.locator('#search').fill('participantes')
    await window.locator('#meetings .empty').getByText('participantes').waitFor()

    await window.locator('#search').press('Escape')
    await window.locator('#meetings').getByText(MEETING_TITLE).click()
    await window.locator('#tab-transcript').click()
    await window.locator('#panel-transcript').getByText('O orçamento foi aprovado.').waitFor()
    assert.equal(await window.locator('#panel-transcript .speaker').count(), 0)
    assert.deepEqual(startupErrors, [])
  })
})

const VOICES_ID = '2026-01-19 10-00-00'
const VOICES_TRANSCRIPT = '[00:00] Lucas: Quem envia a proposta?\n[00:05] Participante 1: Eu envio até sexta.\n[00:09] Participante 2: Eu reviso na segunda.\n[00:14] Participante 1: Combinado.\n'
const VOICES_SUMMARY = '# Proposta\n\n## Próximos passos\n\n- [ ] Participante 1: enviar a proposta\n- [ ] Participante 2: revisar a proposta\n'

function homeWithParticipants() {
  const folder = homeWithOneMeeting()
  const dir = meetingDirIn(folder, VOICES_ID)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'transcricao.md'), VOICES_TRANSCRIPT)
  fs.writeFileSync(path.join(dir, 'transcricao-bruta.md'), VOICES_TRANSCRIPT)
  fs.writeFileSync(path.join(dir, 'resumo.md'), VOICES_SUMMARY)
  fs.writeFileSync(path.join(dir, 'falantes.json'), JSON.stringify({ me: 'Lucas', others: 'Participantes', p1: 'Participante 1', p2: 'Participante 2' }))
  return folder
}

/** The app's texts in the language the window is showing, which follows the system's. */
async function textsShown(window: Page) {
  const messages: Record<string, Record<string, string>> = MESSAGES
  return messages[(await window.evaluate('document.documentElement.lang')) as string]
}

async function renameSpeaker(window: Page, text: Record<string, string>, current: string, name: string) {
  const dialog = window.locator('#speaker-dialog')
  const rename = window.locator('#panel-transcript .line .speaker').getByRole('button', { name: text['speaker.rename'].replace('{name}', current) })
  await rename.first().click()
  assert.equal(await dialog.locator('#speaker-title').textContent(), text['speaker.whoIs'].replace('{name}', current))
  assert.equal(await dialog.locator('#speaker-name').inputValue(), current)
  await dialog.locator('#speaker-name').fill(name)
  await dialog.locator('#speaker-name').press('Enter')
}

test('names each participant told apart by voice, and gives one a name from the transcript', async () => {
  const home = homeWithParticipants()
  const saved = (file: string) => fs.readFileSync(path.join(meetingDirIn(home, VOICES_ID), file), 'utf8')
  await launchedIn(home, async (window, startupErrors) => {
    const names = window.locator('#panel-transcript .line .speaker')
    const dialog = window.locator('#speaker-dialog')
    const text = await textsShown(window)
    const renameTo = (current: string, name: string) => renameSpeaker(window, text, current, name)
    await window.locator('#tab-transcript').click()
    await names.first().waitFor()
    assert.deepEqual(await names.allTextContents(), ['Lucas', 'Participante 1', 'Participante 2', 'Participante 1'])
    assert.deepEqual(await names.evaluateAll((tags) => tags.map((tag) => tag.className)), ['speaker me', 'speaker participant', 'speaker participant', 'speaker participant'])
    const hues = (await window.evaluate("[...document.querySelectorAll('#panel-transcript .line .speaker')].map((tag) => tag.style.getPropertyValue('--voice-hue'))")) as string[]
    assert.ok(hues[1] && hues[1] === hues[3] && hues[1] !== hues[2] && hues[0] === '', hues.join())

    await renameTo('Participante 1', '   ')
    await dialog.locator('#speaker-error').getByText(text['error.invalidSpeakerName']).waitFor()
    await dialog.locator('#speaker-cancel').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(saved('transcricao.md'), VOICES_TRANSCRIPT)

    await renameTo('Participante 1', 'Ana Souza')
    await names.getByText('Ana Souza').first().waitFor()
    assert.deepEqual(await names.allTextContents(), ['Lucas', 'Ana Souza', 'Participante 2', 'Ana Souza'])
    assert.equal(saved('transcricao.md'), VOICES_TRANSCRIPT.replaceAll('Participante 1:', 'Ana Souza:'))
    assert.equal(saved('transcricao-bruta.md'), VOICES_TRANSCRIPT.replaceAll('Participante 1:', 'Ana Souza:'))
    assert.equal(saved('resumo.md'), VOICES_SUMMARY.replace('Participante 1', 'Ana Souza'))
    await window.locator('#tab-summary').click()
    await window.locator('#panel-summary').getByText('Ana Souza: enviar a proposta').waitFor()

    await window.locator('#tab-transcript').click()
    await renameTo('Participante 2', 'ana souza')
    await dialog.waitFor({ state: 'hidden' })
    await window.locator('#panel-transcript').getByText('Eu reviso na segunda.').waitFor()
    assert.deepEqual(await names.allTextContents(), ['Lucas', 'Ana Souza', 'Ana Souza', 'Ana Souza'])
    assert.deepEqual(JSON.parse(saved('falantes.json')), { me: 'Lucas', others: 'Participantes', p1: 'Ana Souza' })
    assert.deepEqual(startupErrors, [])
  })
})

test('keeps the voice of a participant given a name only when asked to, shows whose voices are kept and forgets them', async () => {
  const home = homeWithParticipants()
  const voicesDir = path.join(home, 'userData', 'voices')
  const knownFile = path.join(voicesDir, 'known.json')
  fs.mkdirSync(path.join(voicesDir, 'meetings'), { recursive: true })
  fs.writeFileSync(path.join(voicesDir, 'meetings', `${VOICES_ID}.json`), JSON.stringify({ p1: [1, 0], p2: [0, 1] }))
  await launchedIn(home, async (window, startupErrors) => {
    const text = await textsShown(window)
    const names = window.locator('#panel-transcript .line .speaker')
    const keptRow = window.locator('#kept-voices-row')
    const keptNames = window.locator('#kept-voices li span')
    const openRecordingSettings = async () => {
      await window.locator('button[data-view="settings"]').click()
      await window.locator('button[data-page="recording"]').click()
    }
    const nameInTranscript = async (current: string, name: string) => {
      await window.locator('button[data-view="meetings"]').click()
      await window.locator('#tab-transcript').click()
      await renameSpeaker(window, text, current, name)
      await names.getByText(name).first().waitFor()
    }
    const recognizes = async () => ((await window.evaluate('window.api.getSettings()')) as Settings).recognizeVoices
    window.on('dialog', (asked) => asked.accept())

    await nameInTranscript('Participante 1', 'Ana Souza')
    assert.equal(fs.existsSync(knownFile), false)

    await openRecordingSettings()
    await keptRow.waitFor()
    assert.equal(await window.locator('#kept-voices-hint').textContent(), text['voices.keptHint'].replace('{count}', '1'))
    assert.equal(await keptNames.count(), 0)
    assert.equal(await window.locator('#recognize-voices').isChecked(), false)
    await window.locator('#recognize-voices').check()
    for (let waited = 0; waited < 5000 && !(await recognizes()); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(await recognizes(), true)

    await nameInTranscript('Participante 2', 'Bruno Lima')
    assert.deepEqual(JSON.parse(fs.readFileSync(knownFile, 'utf8')), [{ name: 'Bruno Lima', prints: [[0, 1]] }])

    await openRecordingSettings()
    await keptNames.getByText('Bruno Lima').waitFor()
    assert.deepEqual(await keptNames.allTextContents(), ['Bruno Lima'])
    await window.getByRole('button', { name: text['voices.forget'].replace('{name}', 'Bruno Lima') }).click()
    await keptNames.first().waitFor({ state: 'detached' })
    assert.deepEqual(JSON.parse(fs.readFileSync(knownFile, 'utf8')), [])

    await window.locator('#tell-participants-apart').uncheck()
    assert.equal(await window.locator('#recognize-voices').isDisabled(), true)

    await window.locator('#forget-all-voices').click()
    await keptRow.waitFor({ state: 'hidden' })
    assert.equal(fs.existsSync(voicesDir), false)
    assert.deepEqual(startupErrors, [])
  })
})

test('keeps the name typed in Seu nome, without what a name cannot have', async () => {
  await launchedIn(homeWithOneMeeting(), async (window) => {
    const savedName = async () => ((await window.evaluate('window.api.getSettings()')) as Settings).userName
    await window.locator('button[data-view="settings"]').click()
    await window.locator('button[data-page="recording"]').click()
    const field = window.locator('#user-name')
    assert.equal(await field.inputValue(), '')
    assert.notEqual(await window.evaluate("document.querySelector('#user-name').labels[0].textContent"), '')

    await field.fill('  Ana: <Souza>  ')
    await field.press('Tab')
    assert.equal(await field.inputValue(), 'Ana Souza')
    for (let waited = 0; waited < 5000 && (await savedName()) !== 'Ana Souza'; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(await savedName(), 'Ana Souza')

    await window.reload()
    await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
    assert.equal(await window.locator('#user-name').inputValue(), 'Ana Souza')
  })
})

const MIC_HEARD_SECONDS = 2
const SYSTEM_HEARD_FROM_SECONDS = 2.5
const RECORDED_SECONDS = 5
const HEARD_DB = -40
// Stands in for the microphone and for the system audio, which no test machine can be asked for: a tone on the
// first from the start, and a tone on the second once the first has stopped.
const SOURCES_HEARD_IN_TURN = `(() => {
  const context = new AudioContext()
  const toneBetween = (frequency, from, to) => {
    const tone = new OscillatorNode(context, { frequency })
    const volume = new GainNode(context, { gain: 0 })
    const heard = new MediaStreamAudioDestinationNode(context)
    volume.gain.setValueAtTime(0.5, context.currentTime + from)
    volume.gain.setValueAtTime(0, context.currentTime + to)
    tone.connect(volume).connect(heard)
    tone.start()
    return heard.stream
  }
  navigator.mediaDevices.getUserMedia = async () => toneBetween(300, 0, ${MIC_HEARD_SECONDS})
  navigator.mediaDevices.getDisplayMedia = async () => toneBetween(500, ${SYSTEM_HEARD_FROM_SECONDS}, 3600)
})()`
const AUDIO_CLOCK_RUNS = 'new Promise((resolve) => { const context = new AudioContext(); setTimeout(() => resolve(context.currentTime > 0), 500) })'

const framesHeard = (levels: Float32Array) => [...levels].flatMap((level, frame) => (level > HEARD_DB ? [frame] : []))

test('records next to the audio which source was heard when: the microphone first, the system audio after it', { skip: process.platform === 'linux' && 'no system audio capture' }, async (context) => {
  const recordingHome = homeWithOneMeeting()
  const recorder = await launch(recordingHome)
  try {
    const window = await mainWindow(recorder)
    const errors: string[] = []
    collectErrors(window, errors)
    await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
    if (!(await window.evaluate(AUDIO_CLOCK_RUNS))) return context.skip('this machine has no audio clock to record with')
    await recorder.evaluate(({ systemPreferences }) => {
      systemPreferences.askForMediaAccess = async () => true
    })
    await window.evaluate(SOURCES_HEARD_IN_TURN)

    await window.locator('#record').click()
    await window.locator('#record.on').waitFor()
    await new Promise((resolve) => setTimeout(resolve, RECORDED_SECONDS * 1000))
    // Stopping from the button would go on to transcribe, and that downloads the speech models.
    const id = (await window.evaluate('window.api.stopRecording()')) as string

    const recorded = (name: string) => fs.readFileSync(path.join(meetingDirIn(recordingHome, id), name))
    const track = decodeActivityTrack(recorded('quem-falou.bin'))
    assert.ok(track)
    const mic = framesHeard(track.mic)
    const system = framesHeard(track.system)
    const audioFrames = (recorded('audio.wav').length - HEADER_BYTES) / 2 / ACTIVITY_FRAME_SAMPLES
    assert.ok(mic.length >= 10, `microphone heard in ${mic.length} frames`)
    assert.ok(system.length >= 10, `system audio heard in ${system.length} frames`)
    assert.ok((mic.at(-1) ?? 0) < (system[0] ?? 0), `microphone until frame ${mic.at(-1)}, system audio from frame ${system[0]}`)
    assert.ok(Math.abs(track.mic.length - audioFrames) <= 5, `${track.mic.length} frames for ${audioFrames} frames of audio`)
    assert.deepEqual(errors, [])
  } finally {
    await recorder.close()
    fs.rmSync(recordingHome, { recursive: true, force: true })
  }
})

const SECONDS_BEFORE_MARKING = 1.5
const SECONDS_TO_KEEP_A_RECORDING = 3.5

test('marks moments from the recording bar while recording, one of them with a note', { skip: process.platform === 'linux' && 'no system audio capture' }, async (context) => {
  const recordingHome = homeWithOneMeeting()
  const recorder = await launch(recordingHome)
  const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  try {
    const window = await mainWindow(recorder)
    const errors: string[] = []
    collectErrors(window, errors)
    await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
    if (!(await window.evaluate(AUDIO_CLOCK_RUNS))) return context.skip('this machine has no audio clock to record with')
    await recorder.evaluate(({ systemPreferences }) => {
      systemPreferences.askForMediaAccess = async () => true
    })
    await window.evaluate(SOURCES_HEARD_IN_TURN)
    const bar = recorder.windows().find((each) => each.url().includes('overlay.html'))
    assert.ok(bar)
    collectErrors(bar, errors)

    await window.locator('#record').click()
    await window.locator('#record.on').waitFor()
    await wait(SECONDS_BEFORE_MARKING)
    await bar.locator('#moment').click()
    await bar.locator('#moment-note').waitFor()
    assert.equal(await bar.locator('#chip-llm').isVisible(), false)
    await bar.locator('#moment-note').pressSequentially('  decisão do   orçamento ')
    await bar.locator('#moment-note').press('Enter')
    await bar.locator('#moment-form').waitFor({ state: 'hidden' })
    await bar.locator('#chip-llm').waitFor()

    await bar.locator('#moment').click()
    await bar.locator('#moment-note').waitFor()
    await bar.locator('#moment-note').press('Escape')
    await bar.locator('#moment-form').waitFor({ state: 'hidden' })
    await wait(SECONDS_TO_KEEP_A_RECORDING - SECONDS_BEFORE_MARKING)
    // Stopping from the button would go on to transcribe, and that downloads the speech models.
    const id = (await window.evaluate('window.api.stopRecording()')) as string

    const moments = JSON.parse(fs.readFileSync(path.join(meetingDirIn(recordingHome, id), 'momentos.json'), 'utf8')) as { seconds: number; note: string }[]
    assert.deepEqual(
      moments.map((moment) => moment.note),
      ['decisão do orçamento', ''],
    )
    assert.ok(
      moments.every((moment) => moment.seconds >= 1 && moment.seconds <= SECONDS_TO_KEEP_A_RECORDING),
      JSON.stringify(moments),
    )
    assert.deepEqual(errors, [])
  } finally {
    await recorder.close()
    fs.rmSync(recordingHome, { recursive: true, force: true })
  }
})

function homeWithMoments() {
  const folder = homeWithOneMeeting()
  const dir = meetingDirIn(folder, MEETING_ID)
  fs.writeFileSync(path.join(dir, 'audio.wav'), encodeWav(new Float32Array(SAMPLE_RATE * 60)))
  fs.writeFileSync(
    path.join(dir, 'momentos.json'),
    JSON.stringify([
      { seconds: 5, note: '' },
      { seconds: 40, note: 'orçamento fechado' },
    ]),
  )
  return folder
}

test('shows each marked moment after the line it was marked in, plays it from a little before and removes it', async () => {
  const home = homeWithMoments()
  const savedMoments = () => path.join(meetingDirIn(home, MEETING_ID), 'momentos.json')
  await launchedIn(home, async (window, startupErrors) => {
    const text = await textsShown(window)
    const rows = () =>
      window.evaluate("[...document.querySelectorAll('#panel-transcript .card > *')].map((row) => row.className + ': ' + row.querySelector('.moment-note, span:last-of-type').textContent)") as Promise<
        string[]
      >
    window.on('dialog', (asked) => asked.accept())
    await window.locator('#tab-transcript').click()
    await window.locator('#panel-transcript .moment').first().waitFor()
    assert.deepEqual(await rows(), ['line: Vamos começar pelo orçamento.', `moment: ${text['moment.label']}`, 'line: O orçamento foi aprovado.', 'moment: orçamento fechado'])

    await window.getByRole('button', { name: text['moment.playFrom'].replace('{time}', '00:40') }).click()
    await window.locator('#panel-transcript .line.playing').getByText('O orçamento foi aprovado.').waitFor()
    const [playingAt, paused] = (await window.evaluate("[document.querySelector('#player').currentTime, document.querySelector('#player').paused]")) as [number, boolean]
    assert.ok(playingAt >= 25 && playingAt < 40 && !paused, `at ${playingAt}, paused ${paused}`)
    await window.evaluate("document.querySelector('#player').pause()")

    await window.getByRole('button', { name: text['moment.remove'].replace('{time}', '00:05') }).click()
    await window.locator('#panel-transcript .moment').nth(1).waitFor({ state: 'detached' })
    assert.deepEqual(JSON.parse(fs.readFileSync(savedMoments(), 'utf8')), [{ seconds: 40, note: 'orçamento fechado' }])

    await window.getByRole('button', { name: text['moment.remove'].replace('{time}', '00:40') }).click()
    await window.locator('#panel-transcript .moment').waitFor({ state: 'detached' })
    assert.equal(fs.existsSync(savedMoments()), false)
    assert.deepEqual(startupErrors, [])
  })
})

const COMPRESSED_ID = '2026-01-20 10-00-00'
const UNTRANSCRIBED_ID = '2026-01-21 10-00-00'
const BEEPS = 75

function beepingWav() {
  const samples = new Float32Array(BEEPS * SAMPLE_RATE)
  for (let at = 0; at < samples.length; at++) if (at % SAMPLE_RATE < SAMPLE_RATE / 10) samples[at] = 0.5 * Math.sin((2 * Math.PI * 440 * at) / SAMPLE_RATE)
  return encodeWav(samples)
}

function homeWithAudioToCompress() {
  const folder = homeWithOneMeeting()
  seedTranscribedMeeting(folder, COMPRESSED_ID)
  fs.writeFileSync(path.join(meetingDirIn(folder, COMPRESSED_ID), 'audio.wav'), beepingWav())
  fs.mkdirSync(meetingDirIn(folder, UNTRANSCRIBED_ID))
  fs.writeFileSync(path.join(meetingDirIn(folder, UNTRANSCRIBED_ID), 'audio.wav'), beepingWav())
  // Transcribing stops at this file, after the WAV is back and without downloading any model.
  fs.mkdirSync(path.join(folder, 'userData', 'models'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'userData', 'models', 'silero_vad.onnx'), 'not a model')
  fs.writeFileSync(
    path.join(folder, 'userData', 'settings.json'),
    JSON.stringify({ transcription: { provider: 'custom', baseURL: 'http://127.0.0.1:9', model: 'fake', apiKey: 'k' }, llm: { provider: 'ollama' } }),
  )
  return folder
}

test('compresses the audio of a transcribed meeting, which still plays from its time marks and can be transcribed again', async () => {
  const folder = homeWithAudioToCompress()
  fs.writeFileSync(meetingsToCompress(folder), JSON.stringify({ ids: [COMPRESSED_ID, UNTRANSCRIBED_ID] }))
  const has = (id: string, name: string) => fs.existsSync(path.join(meetingDirIn(folder, id), name))
  await launchedIn(folder, async (window, startupErrors) => {
    await waitUntil(() => has(COMPRESSED_ID, 'audio.opus') && !has(COMPRESSED_ID, 'audio.wav'), 'the meeting to be compressed')
    assert.deepEqual([has(UNTRANSCRIBED_ID, 'audio.wav'), has(UNTRANSCRIBED_ID, 'audio.opus')], [true, false])
    assert.ok(fs.statSync(path.join(meetingDirIn(folder, COMPRESSED_ID), 'audio.opus')).size < beepingWav().length / 5)

    await window.evaluate("document.querySelector('#meetings .row:nth-child(2)').click()")
    await window.locator('#tab-transcript').click()
    await window.locator('#panel-transcript .time-mark[aria-label*="00:12"]').click()
    await window.locator('#panel-transcript .line.playing').getByText('O orçamento foi aprovado.').waitFor()
    const [at, duration] = (await window.evaluate("[document.querySelector('#player').currentTime, document.querySelector('#player').duration]")) as [number, number]
    assert.ok(at >= 12 && at < 20, `plays from 12 s, not from ${at}`)
    assert.ok(Math.abs(duration - BEEPS) < 0.1, `plays for ${duration} s`)
    await window.evaluate("document.querySelector('#player').pause()")
    assert.deepEqual(startupErrors, [])

    await window.evaluate(`window.api.processMeeting(${JSON.stringify(COMPRESSED_ID)}, 'transcribe').catch(() => {})`)
    assertBeepsKeepTheirPace(meetingSamples(folder, COMPRESSED_ID), 'the WAV brought back')
    assert.equal(has(COMPRESSED_ID, 'audio.opus'), true)
  })
})

const meetingsToCompress = (folder: string) => path.join(folder, 'userData', 'audio-to-compress.json')
const audioOf = (folder: string, id: string) => fs.readdirSync(meetingDirIn(folder, id)).filter((name) => name.startsWith('audio.'))

async function openRecordingSettings(window: Page) {
  await window.locator('button[data-view="settings"]').click()
  await window.locator('button[data-page="recording"]').click()
}

test('leaves the meetings from before as WAV until asked to compress them in the settings', async () => {
  const folder = homeWithAudioToCompress()
  await launchedIn(folder, async (window, startupErrors) => {
    const text = await textsShown(window)
    await openRecordingSettings(window)
    await window.locator('#compression-hint').getByText(text['compression.waiting.one'].replace('{size}', '2 MB')).waitFor()
    assert.equal(await window.locator('#compress-audio').isChecked(), true)
    assert.equal(await window.evaluate('window.api.audioConversion.nextToCompress()'), null)
    assert.deepEqual(audioOf(folder, COMPRESSED_ID), ['audio.wav'])
    await window.locator('button[data-view="meetings"]').click()
    assert.equal(await window.locator('#compression-card').isVisible(), false)

    await openRecordingSettings(window)
    await window.locator('#compression-row-start').click()
    await window.locator('#compression-hint').getByText(text['compression.done.one'].replace('{size}', '2 MB')).waitFor()
    assert.deepEqual([audioOf(folder, COMPRESSED_ID), audioOf(folder, UNTRANSCRIBED_ID)], [['audio.opus'], ['audio.wav']])
    assert.deepEqual(startupErrors, [])

    await window.evaluate(`window.api.processMeeting(${JSON.stringify(UNTRANSCRIBED_ID)}, 'transcribe').catch(() => {})`)
    assert.deepEqual(JSON.parse(fs.readFileSync(meetingsToCompress(folder), 'utf8')).ids, [UNTRANSCRIBED_ID])
    await window.locator('#compress-audio').uncheck()
    await waitUntil(() => JSON.parse(fs.readFileSync(meetingsToCompress(folder), 'utf8')).ids.length === 0, 'turning it off to empty the line')
    await window.evaluate(`window.api.processMeeting(${JSON.stringify(UNTRANSCRIBED_ID)}, 'transcribe').catch(() => {})`)
    assert.deepEqual(JSON.parse(fs.readFileSync(meetingsToCompress(folder), 'utf8')).ids, [])
  })
})

test('says which meetings could not be compressed, and leaves them as they were', async () => {
  const folder = homeWithAudioToCompress()
  const wav = path.join(meetingDirIn(folder, COMPRESSED_ID), 'audio.wav')
  const recording = fs.readFileSync(wav)
  fs.writeFileSync(wav, 'not a recording')
  await launchedIn(folder, async (window) => {
    const text = await textsShown(window)
    const hint = window.locator('#compression-hint')
    await openRecordingSettings(window)
    await window.locator('#compression-row-start').click()
    await hint.getByText(text['compression.failed.one']).waitFor()
    assert.equal(await window.locator('#compression-row-start').textContent(), text['step.retry'])
    assert.equal(fs.readFileSync(wav, 'utf8'), 'not a recording')

    fs.writeFileSync(wav, recording)
    await window.locator('#compression-row-start').click()
    await waitUntil(() => audioOf(folder, COMPRESSED_ID).join() === 'audio.opus', 'the second try to compress it')
    await hint.getByText(text['compression.failed.one']).waitFor({ state: 'detached' })
  })
})

// An hour of silence that takes no room on the disk.
function makeItAnHourLong(wav: string) {
  const bytes = 3600 * SAMPLE_RATE * 2
  fs.writeFileSync(wav, wavHeader(bytes))
  fs.truncateSync(wav, HEADER_BYTES + bytes)
}

test('offers once, beside the list, to compress the meetings from before, which can be stopped or turned down', async () => {
  const folder = homeWithAudioToCompress()
  makeItAnHourLong(path.join(meetingDirIn(folder, COMPRESSED_ID), 'audio.wav'))
  const unfinished = () => fs.readdirSync(path.dirname(meetingDirIn(folder, COMPRESSED_ID))).filter((name) => name.startsWith('.audio-conversion-'))
  await launchedIn(folder, async (window, startupErrors) => {
    const text = await textsShown(window)
    const card = window.locator('#compression-card')
    await card.getByText(text['compression.offerTitle'].replace('{size}', '100 MB')).waitFor()
    assert.equal(await window.locator('#compression-keep').isVisible(), true)

    await window.locator('#compression-start').focus()
    await window.keyboard.press('Enter')
    await card.getByText(text['compression.running.one']).waitFor()
    await waitUntil(() => unfinished().length === 1, 'the compression to start')
    assert.equal(await window.evaluate('document.activeElement.id'), 'compression-stop')
    await window.keyboard.press('Enter')
    await card.waitFor({ state: 'hidden' })
    assert.deepEqual([audioOf(folder, COMPRESSED_ID), unfinished()], [['audio.wav'], []])

    await openRecordingSettings(window)
    assert.equal(await window.locator('#compression-row-start').isVisible(), true)

    fs.rmSync(meetingsToCompress(folder))
    await window.reload()
    await window.locator('#compression-keep').click()
    await card.waitFor({ state: 'hidden' })
    await window.reload()
    await window.locator('#meetings .row').first().waitFor()
    assert.equal(((await window.evaluate('window.api.audioConversion.status()')) as CompressionStatus).offer, false)
    assert.equal(await card.isVisible(), false)
    assert.deepEqual(audioOf(folder, COMPRESSED_ID), ['audio.wav'])
    assert.deepEqual(startupErrors, [])
  })
})

const AUDIO_FIXTURES = path.join(ROOT, 'test', 'fixtures', 'audio')
const MARCH_1_AT_9 = new Date(2026, 2, 1, 9, 0, 0)
const BEEP_LEVEL = 0.1 * 0x7fff

// What a phone or a recorder saves: CD-quality stereo, which the import turns into the meeting's 16 kHz mono.
function stereoWav(seconds: number) {
  const rate = 44100
  const frames = rate * seconds
  const wav = Buffer.alloc(HEADER_BYTES + frames * 4)
  wavHeader(frames * 4).copy(wav)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 4, 28)
  wav.writeUInt16LE(4, 32)
  for (let frame = 0; frame < frames; frame++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * frame) / rate) * 0x3fff)
    wav.writeInt16LE(sample, HEADER_BYTES + frame * 4)
    wav.writeInt16LE(sample, HEADER_BYTES + frame * 4 + 2)
  }
  return wav
}

function meetingSamples(folder: string, id: string) {
  const wav = fs.readFileSync(path.join(meetingDirIn(folder, id), 'audio.wav'))
  assert.deepEqual(wav.subarray(0, HEADER_BYTES), wavHeader(wav.length - HEADER_BYTES), `${id} is 16 kHz mono 16-bit with a complete header`)
  return Array.from({ length: (wav.length - HEADER_BYTES) / 2 }, (_, sample) => wav.readInt16LE(HEADER_BYTES + sample * 2))
}

// The fixtures play a short beep at the start of every second.
function beepStarts(samples: number[]) {
  const starts: number[] = []
  let quiet = SAMPLE_RATE
  samples.forEach((sample, at) => {
    if (Math.abs(sample) < BEEP_LEVEL) return quiet++
    if (quiet > SAMPLE_RATE / 2) starts.push(at)
    quiet = 0
  })
  return starts
}

const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length

// A file longer than a minute is decoded in pieces. A piece joined a frame early or late would shift every beep after it.
function assertBeepsKeepTheirPace(samples: number[], what: string) {
  const lateness = beepStarts(samples).map((start, second) => (start - second * SAMPLE_RATE) / SAMPLE_RATE)
  assert.equal(lateness.length, 75, `${what} has its 75 beeps`)
  const shift = mean(lateness.slice(60)) - mean(lateness.slice(44, 60))
  assert.ok(Math.abs(shift) < 0.01, `${what}: the beeps after the first minute are ${shift.toFixed(4)} s off the pace of those before it`)
}

async function recordedInTheBrowser(window: Page, mimeType: string) {
  const bytes = (await window.evaluate(`(async () => {
    const context = new AudioContext()
    const tone = context.createOscillator()
    const output = context.createMediaStreamDestination()
    tone.connect(output)
    tone.start()
    const recorder = new MediaRecorder(output.stream, { mimeType: ${JSON.stringify(mimeType)} })
    const parts = []
    recorder.ondataavailable = (event) => parts.push(event.data)
    const stopped = new Promise((resolve) => (recorder.onstop = resolve))
    recorder.start()
    await new Promise((resolve) => setTimeout(resolve, 2500))
    recorder.stop()
    await stopped
    await context.close()
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
  })()`)) as number[]
  return Buffer.from(bytes)
}

test('turns audio and video files into meetings, from the meetings view, the settings and a drop on the list', async () => {
  const importHome = homeWithOneMeeting()
  const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-taker-e2e-files-'))
  const notes = path.join(importHome, 'documents', 'Free AI Note Taker')
  const launched = await launch(importHome)
  const changedAt = (secondsAfterNine: number) => new Date(MARCH_1_AT_9.getTime() + secondsAfterNine * 1000)
  const idAt = (secondsAfterNine: number) => changedAt(secondsAfterNine).toLocaleString('sv').replaceAll(':', '-')
  function sourceFile(name: string, bytes: Buffer, secondsAfterNine: number) {
    const file = path.join(sourceDir, name)
    fs.writeFileSync(file, bytes)
    fs.utimesSync(file, changedAt(secondsAfterNine), changedAt(secondsAfterNine))
    return file
  }
  const fixture = (name: string) => fs.readFileSync(path.join(AUDIO_FIXTURES, name))
  const choose = (files: string[]) => launched.evaluate(({ dialog }, chosen) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: chosen })), files)
  const titleOf = (id: string) => fs.readFileSync(path.join(notes, id, 'titulo.txt'), 'utf8')
  const secondsOf = (id: string) => meetingSamples(importHome, id).length / SAMPLE_RATE
  try {
    const window = await mainWindow(launched)
    const errors: string[] = []
    collectErrors(window, errors)
    await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
    const idle = () => window.locator('#audio-import-progress').waitFor({ state: 'hidden' })
    // The real transcription would download its models. Its failure is the one a user without internet sees.
    await launched.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('meeting:process')
      ipcMain.handle('meeting:process', async (_event, id: string, from: string) => {
        throw new Error(`e2e cannot transcribe ${id} from ${from}`)
      })
    })

    await choose([
      sourceFile('Reunião com a Ana.wav', stereoWav(3), 0),
      sourceFile('same second.mp3', fixture('beeps.mp3'), 0),
      sourceFile('video da reunião.mp4', fixture('beeps.mp4'), 100),
      sourceFile('voz.ogg', fixture('beeps.ogg'), 200),
      sourceFile('tela.webm', fixture('beeps.webm'), 300),
      sourceFile('curto.aac', fixture('short.aac'), 400),
      sourceFile('curto.m4a', fixture('short.m4a'), 500),
      sourceFile('curto.flac', fixture('short.flac'), 600),
      sourceFile('gravado no navegador.webm', await recordedInTheBrowser(window, 'audio/webm;codecs=opus'), 700),
      sourceFile('gravado em fragmentos.mp4', await recordedInTheBrowser(window, 'audio/mp4;codecs=mp4a.40.2'), 800),
    ])
    await window.locator('#audio-import-open').click()
    await window.locator('#meetings').getByText('gravado em fragmentos').waitFor()
    await idle()

    assert.deepEqual(fs.readdirSync(notes).sort(), [MEETING_ID, idAt(0), idAt(1), idAt(100), idAt(200), idAt(300), idAt(400), idAt(500), idAt(600), idAt(700), idAt(800)].sort())
    assert.equal(titleOf(idAt(0)), 'Reunião com a Ana')
    assert.equal(titleOf(idAt(1)), 'same second')
    assert.equal(titleOf(idAt(100)), 'video da reunião')
    assert.equal(secondsOf(idAt(0)), 3)
    assert.ok(meetingSamples(importHome, idAt(0)).some((sample) => Math.abs(sample) > 0x3000))
    for (const [id, what] of [
      [idAt(1), 'the MP3'],
      [idAt(100), 'the MP4 video'],
      [idAt(200), 'the Ogg'],
      [idAt(300), 'the WebM'],
    ]) {
      assert.ok(Math.abs(secondsOf(id) - 75) < 0.2, `${what} lasts ${secondsOf(id)} s`)
      assertBeepsKeepTheirPace(meetingSamples(importHome, id), what)
    }
    assert.ok(Math.abs(secondsOf(idAt(400)) - 6) < 0.2)
    assert.ok(Math.abs(secondsOf(idAt(500)) - 6) < 0.2)
    assert.equal(secondsOf(idAt(600)), 4)
    assert.ok(Math.abs(secondsOf(idAt(700)) - 2.5) < 0.5, `the browser recording lasts ${secondsOf(idAt(700))} s`)
    assert.ok(Math.abs(secondsOf(idAt(800)) - 2.5) < 0.5, `the browser recording kept in fragments lasts ${secondsOf(idAt(800))} s`)

    // The first file imported is opened and processed like a recording that just ended; the failure keeps the audio.
    assert.equal(await window.locator('#title').textContent(), 'Reunião com a Ana')
    await window
      .locator('#steps [role="alert"]')
      .getByText(`e2e cannot transcribe ${idAt(0)} from transcribe`)
      .waitFor()
    await window.locator('#player').waitFor({ state: 'visible' })
    assert.equal(
      await window.evaluate(
        "new Promise((resolve) => { const player = document.querySelector('#player'); const answer = () => resolve(Math.round(player.duration)); player.readyState ? answer() : (player.onloadedmetadata = answer) })",
      ),
      3,
    )
    await window.locator('#meetings .row').filter({ hasText: 'video da reunião' }).click()
    await window
      .locator('#steps [role="alert"]')
      .getByText(`e2e cannot transcribe ${idAt(100)} from transcribe`)
      .waitFor()
    const listed = (await window.evaluate('window.api.listMeetings()')) as { id: string; title: string; minutes: number }[]
    assert.deepEqual(
      listed.find((meeting) => meeting.id === idAt(100)),
      { ...listed.find((meeting) => meeting.id === idAt(100)), title: 'video da reunião', minutes: 1 },
    )
    const found = (await window.evaluate("window.api.searchMeetings('reuniao com a ana')")) as { id: string }[]
    assert.deepEqual(
      found.map((hit) => hit.id),
      [idAt(0)],
    )
    assert.equal(
      fs.readdirSync(notes).some((name) => name.startsWith('.')),
      false,
    )

    // From the settings: a file that is not audio is refused by name, in plain words, and leaves nothing behind.
    await choose([sourceFile('notas da reunião.mp3', Buffer.from('not a recording\n'.repeat(500)), 800), sourceFile('sem som.mp4', fixture('no-sound.mp4'), 900)])
    await window.locator('button[data-view="settings"]').click()
    await window.locator('button[data-page="backup"]').click()
    assert.notEqual(await window.locator('#audio-import-hint').textContent(), '')
    await window.locator('#audio-import-choose').click()
    await window.locator('#app-notices .notice').nth(1).waitFor()
    await idle()
    const notices = await window.locator('#app-notices .notice span').allTextContents()
    assert.ok(notices[0].includes('notas da reunião.mp3') && /MP3, M4A|MP3, M4A/.test(notices[0]), notices[0])
    assert.ok(notices[1].includes('sem som.mp4'), notices[1])
    assert.equal(notices.join().includes('Error'), false, notices.join())
    assert.equal(fs.readdirSync(notes).length, 11)
    await window.locator('#app-notices .notice button').first().click()
    await window.locator('#app-notices .notice button').click()

    // Cancelling as soon as the conversion shows up drops the file being converted and the ones waiting.
    await choose([sourceFile('cancelada.mp4', fixture('beeps.mp4'), 1000), sourceFile('nem começou.ogg', fixture('beeps.ogg'), 1100)])
    await window.evaluate(`new Promise((resolve) => {
      const progress = document.querySelector('#audio-import-progress')
      new MutationObserver((_changes, observer) => {
        if (progress.hidden) return
        observer.disconnect()
        document.querySelector('#audio-import-cancel').click()
        resolve()
      }).observe(progress, { attributes: true })
      document.querySelector('#audio-import-choose').click()
    })`)
    await idle()
    assert.match(await untilLogged(importHome, 'audio import cancelled'), /audio import cancelled kind=mp4/)
    assert.equal(fs.readdirSync(notes).length, 11)
    assert.equal(await window.locator('#app-notices .notice').count(), 0)

    // Nothing is imported beside a recording, which the main process is the one to know about.
    const messages: Record<string, Record<string, string>> = MESSAGES
    const language = (await window.evaluate('document.documentElement.lang')) as string
    await window.evaluate('window.api.startRecording()')
    await choose([sourceFile('durante a gravação.m4a', fixture('short.m4a'), 1150)])
    await window.locator('#audio-import-choose').click()
    await window.locator('#app-notices .notice').getByText(messages[language]['audioImport.whileRecording']).waitFor()
    await idle()
    assert.equal(await window.evaluate('window.api.stopRecording()'), null)
    assert.equal(fs.readdirSync(notes).length, 11)
    await window.locator('#app-notices .notice button').click()

    // A file dropped on the list of meetings, and one dropped anywhere else, which must not take the app away.
    const dropped = sourceFile('solta na lista.m4a', fixture('short.m4a'), 1200)
    await window.locator('button[data-view="meetings"]').click()
    await window.evaluate("document.body.append(Object.assign(document.createElement('input'), { type: 'file', id: 'e2e-dropped', hidden: true }))")
    await window.locator('#e2e-dropped').setInputFiles(dropped)
    const prevented = await window.evaluate(`(() => {
      const transfer = new DataTransfer()
      transfer.items.add(document.querySelector('#e2e-dropped').files[0])
      const dropOn = (selector, type) => {
        const event = new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true })
        document.querySelector(selector).dispatchEvent(event)
        return event.defaultPrevented
      }
      const over = dropOn('.list-pane', 'dragover')
      const highlighted = document.querySelector('.list-pane').classList.contains('drop-target')
      return [dropOn('.detail', 'dragover'), dropOn('.detail', 'drop'), over, highlighted, dropOn('.list-pane', 'drop'), document.querySelector('.list-pane').classList.contains('drop-target')]
    })()`)
    assert.deepEqual(prevented, [true, true, true, true, true, false])
    await window.locator('#meetings').getByText('solta na lista').waitFor()
    await idle()
    assert.ok(Math.abs(secondsOf(idAt(1200)) - 6) < 0.2)
    assert.equal(await window.locator('#title').textContent(), 'solta na lista')

    const log = readLog(importHome)
    assert.match(log, /audio import \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2} done kind=matroska/)
    for (const name of ['Ana', 'notas', 'solta', sourceDir]) assert.equal(log.includes(name), false, `the log does not name the files (${name})`)
    assert.deepEqual(errors, [])
  } finally {
    await launched.close()
    fs.rmSync(importHome, { recursive: true, force: true })
    fs.rmSync(sourceDir, { recursive: true, force: true })
  }
})

const INTERRUPTED_ID = '2026-01-16 10-00-00'
const INTERRUPTED_TWICE_ID = '2026-01-17 10-00-00'
const RESUMED_TITLE = 'Retomada depois de fechar o app'
const PROCESSING_MARK = 'processando.json'

const meetingDirIn = (folder: string, id: string) => path.join(folder, 'documents', 'Free AI Note Taker', id)

function seedTranscribedMeeting(folder: string, id: string) {
  fs.mkdirSync(meetingDirIn(folder, id), { recursive: true })
  fs.writeFileSync(path.join(meetingDirIn(folder, id), 'transcricao-bruta.md'), TRANSCRIPT)
}

const ASKED = 'O orçamento foi aprovado?'
const ANSWER = '- Sim, o orçamento foi aprovado [00:12].'

// Stands in for an OpenAI-compatible service: hands the transcript back as its review, a fixed answer to a question about a
// meeting and a fixed summary for everything else. While `silent`, it takes the requests and never answers, like a service
// that is slow when the app gets closed.
async function fakeAiService() {
  const service = { silent: false, answer: (() => ANSWER) as (request: string) => string, requests: [] as string[], instructions: [] as string[], questions: [] as string[], url: '', close }
  const unanswered: http.ServerResponse[] = []
  const server = http.createServer((request, response) => {
    // The settings page asks the service which models it has.
    if (request.method !== 'POST') return response.end(JSON.stringify({ data: [{ id: 'fake' }] }))
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const { messages } = JSON.parse(body) as { messages: { content: string }[] }
      const isReview = messages[0].content.includes('transcrição automática')
      const isQuestion = messages[0].content.includes('responde perguntas')
      service.instructions.push(messages[0].content)
      if (isQuestion) service.questions.push(messages[1].content)
      else service.requests.push(isReview ? 'review' : 'summary')
      if (service.silent) return unanswered.push(response)
      const written = isReview ? messages[1].content : `# ${RESUMED_TITLE}\n\n## Resumo\n\n- Retomada.\n`
      response.end(JSON.stringify({ choices: [{ message: { content: isQuestion ? service.answer(messages[1].content) : written } }] }))
    })
  })
  function close() {
    server.closeAllConnections()
    server.close()
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  service.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return service
}

async function waitUntil(isTrue: () => boolean, what: string) {
  for (let waited = 0; waited < 15_000; waited += 100) {
    if (isTrue()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.fail(`Timed out waiting for ${what}`)
}

function useFakeAiService(folder: string, url: string) {
  fs.mkdirSync(path.join(folder, 'userData'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'userData', 'settings.json'), JSON.stringify({ transcription: { provider: 'local' }, llm: { provider: 'custom', baseURL: url, model: 'fake', apiKey: '' } }))
}

async function openAskTab(window: Page) {
  await window.locator('#meetings').getByText(MEETING_TITLE).click()
  await window.locator('#tab-ask').click()
  await window.locator('#panel-ask').waitFor({ state: 'visible' })
}

const VOCABULARY = `Kubernetes: cubernetes\n${'x'.repeat(80)}`
const SUMMARY_INSTRUCTIONS = 'Liste as decisões primeiro'

// The selects of the window are hidden behind a list of their own, so an option is picked where the user picks it.
async function pickOption(window: Page, select: string, value: string) {
  const position = (await window.evaluate(`[...document.querySelector('${select}').options].findIndex((option) => option.value === '${value}')`)) as number
  await window.locator(`.combo:has(+ ${select}) .combo-trigger`).click()
  await window.locator(`.combo:has(+ ${select}) .combo-option`).nth(position).click()
}

test('writes the summary as the kind of meeting, with the names and the instructions typed in the settings', async () => {
  const ai = await fakeAiService()
  const writingHome = homeWithOneMeeting()
  const savedSettings = () => JSON.parse(fs.readFileSync(path.join(writingHome, 'userData', 'settings.json'), 'utf8')) as Partial<Settings>
  const styleFile = path.join(meetingDirIn(writingHome, MEETING_ID), 'tipo-de-reuniao.txt')
  useFakeAiService(writingHome, ai.url)
  const launched = await launch(writingHome)
  try {
    const window = await mainWindow(launched)
    const errors: string[] = []
    collectErrors(window, errors)
    await untilReady(window)
    await window.locator('button[data-view="settings"]').click()
    await window.locator('button[data-page="llm"]').click()
    await pickOption(window, '#summary-style', 'standup')
    await window.locator('#vocabulary').fill(VOCABULARY)
    await window.locator('#vocabulary-status.warn').getByText('60').waitFor()
    await window.locator('#summary-instructions').fill(SUMMARY_INSTRUCTIONS)
    await waitUntil(() => savedSettings().summaryInstructions === SUMMARY_INSTRUCTIONS, 'the settings to be saved')
    assert.deepEqual([savedSettings().summaryStyle, savedSettings().vocabulary], ['standup', VOCABULARY])

    await window.locator('button[data-view="meetings"]').click()
    assert.equal(await window.locator('.combo:has(+ #meeting-summary-style) .combo-trigger').textContent(), await window.evaluate("document.querySelector('#meeting-summary-style').options[0].text"))
    await pickOption(window, '#meeting-summary-style', 'client')
    await window.locator('#title').getByText(RESUMED_TITLE).waitFor()

    assert.equal(fs.readFileSync(styleFile, 'utf8').trim(), 'client')
    assert.deepEqual(ai.requests, ['summary'])
    assert.match(ai.instructions[0], /## Objeções e dúvidas\n/)
    assert.match(ai.instructions[0], /## Próximos passos\n- \[ \] /)
    assert.match(ai.instructions[0], /<vocabulario>\nKubernetes ← cubernetes\n<\/vocabulario>/)
    assert.ok(ai.instructions[0].includes(`<preferencias>\n${SUMMARY_INSTRUCTIONS}\n</preferencias>`), ai.instructions[0])
    assert.equal(await window.evaluate("document.querySelector('#meeting-summary-style').value"), 'client')
    assert.deepEqual(errors, [])
  } finally {
    await launched.close()
    ai.close()
    fs.rmSync(writingHome, { recursive: true, force: true })
  }
})

test('answers a question about the meeting with a time mark that plays, keeps it for the next start and clears it', async () => {
  const ai = await fakeAiService()
  const askHome = homeWithOneMeeting()
  const questionsFile = path.join(meetingDirIn(askHome, MEETING_ID), 'perguntas.json')
  fs.writeFileSync(path.join(meetingDirIn(askHome, MEETING_ID), 'audio.wav'), encodeWav(new Float32Array(SAMPLE_RATE * 30)))
  useFakeAiService(askHome, ai.url)
  try {
    const asking = await launch(askHome)
    try {
      const window = await mainWindow(asking)
      const errors: string[] = []
      collectErrors(window, errors)
      await openAskTab(window)
      assert.equal(await window.locator('#ask-log .ask-suggestions button').count(), 4)
      assert.equal(await window.locator('#ask-clear').isHidden(), true)

      ai.silent = true
      await window.locator('#ask-input').fill(ASKED)
      await window.locator('#ask-input').press('Enter')
      await window.locator('#ask-log .ask-waiting').waitFor()
      assert.equal(await window.locator('#ask-input').isDisabled(), true)
      assert.equal(await window.locator('#ask-send').isHidden(), true)
      await waitUntil(() => ai.questions.length > 0, 'the question to reach the service')
      await window.locator('#ask-cancel').click()
      await window.locator('#ask-log .ask-suggestions').waitFor()
      assert.equal(await window.locator('#ask-input').inputValue(), ASKED)
      assert.equal(await window.locator('#ask-input').isEnabled(), true)
      assert.equal(fs.existsSync(questionsFile), false)

      ai.silent = false
      await window.locator('#ask-send').click()
      await window.locator('#ask-log h2').getByText(ASKED).waitFor()
      await window.locator('#ask-log li').getByText('Sim, o orçamento foi aprovado').waitFor()
      assert.equal(await window.locator('#ask-input').inputValue(), '')
      assert.match(ai.questions[1], /<transcricao>\n\[00:00\] Vamos começar pelo orçamento\.\n\[00:12\] O orçamento foi aprovado\.\n<\/transcricao>/)
      assert.ok(ai.questions[1].includes(`<pergunta>\n${ASKED}\n</pergunta>`), ai.questions[1])

      await window.locator('#ask-log .time-mark[aria-label*="00:12"]').click()
      await window.locator('#panel-transcript .line.playing').waitFor({ state: 'attached' })
      assert.deepEqual(await window.evaluate("[document.querySelector('#player').currentTime >= 12, document.querySelector('#player').paused]"), [true, false])
      await window.evaluate("document.querySelector('#player').pause()")
      assert.deepEqual(
        (JSON.parse(fs.readFileSync(questionsFile, 'utf8')) as { question: string; answer: string }[]).map(({ question, answer }) => [question, answer]),
        [[ASKED, ANSWER]],
      )

      await window.evaluate("navigator.clipboard.write = ([item]) => (window.copied = item.getType('text/plain').then((blob) => blob.text()))")
      await window.locator('#copy').click()
      assert.equal(await window.evaluate('window.copied'), `${ASKED}\n${ANSWER}`)

      await window.locator('#ask-input').fill('E quem aprovou?')
      await window.locator('#ask-input').press('Enter')
      await window.locator('#ask-log .card').nth(1).locator('.time-mark').waitFor()
      assert.ok(ai.questions[2].includes(`<conversa>\nPergunta: ${ASKED}\nResposta: ${ANSWER}`), ai.questions[2])
      assert.deepEqual(errors, [])
    } finally {
      await asking.close()
    }

    const nextStart = await launch(askHome)
    try {
      const window = await mainWindow(nextStart)
      await openAskTab(window)
      assert.equal(await window.locator('#ask-log .card').count(), 2)
      await window.locator('#ask-log .card').first().getByText('Sim, o orçamento foi aprovado').waitFor()
      await window.locator('#ask-log .card').first().locator('.time-mark[aria-label*="00:12"]').waitFor()

      window.once('dialog', (dialog) => dialog.accept())
      await window.locator('#ask-clear').click()
      await window.locator('#ask-log .ask-suggestions').waitFor()
      assert.equal(await window.locator('#ask-log h2').count(), 0)
      assert.equal(await window.locator('#ask-clear').isHidden(), true)
      assert.equal(fs.existsSync(questionsFile), false)
    } finally {
      await nextStart.close()
    }
  } finally {
    ai.close()
    fs.rmSync(askHome, { recursive: true, force: true })
  }
})

const SECOND_MEETING_ID = '2026-01-18 14-00-00'
const SECOND_MEETING_TITLE = 'Revisão do contrato'
const SECOND_MEETING_SUMMARY = `# ${SECOND_MEETING_TITLE}\n\n## Decisões\n\n- Contrato segue para assinatura do orçamento.\n`
const SECOND_MEETING_TRANSCRIPT = '[00:00] Bruno: O contrato do orçamento está pronto para assinatura.\n'

test('answers a question across meetings, opens cited meetings and moments, marks deleted ones and clears them', async () => {
  const ai = await fakeAiService()
  const askHome = homeWithOneMeeting()
  const secondDir = meetingDirIn(askHome, SECOND_MEETING_ID)
  const questionsFile = path.join(askHome, 'userData', 'questions.json')
  fs.writeFileSync(path.join(meetingDirIn(askHome, MEETING_ID), 'audio.wav'), encodeWav(new Float32Array(SAMPLE_RATE * 30)))
  fs.mkdirSync(secondDir, { recursive: true })
  fs.writeFileSync(path.join(secondDir, 'resumo.md'), SECOND_MEETING_SUMMARY)
  fs.writeFileSync(path.join(secondDir, 'transcricao.md'), SECOND_MEETING_TRANSCRIPT)
  useFakeAiService(askHome, ai.url)
  const libraryQuestion = 'O que ficou decidido sobre o orçamento e o contrato?'
  ai.answer = (request) => {
    const budgetRef = request.match(/<reuniao ref="(R\d+)" data="2026-01-15/)?.[1] ?? 'R1'
    const contractRef = request.match(/<reuniao ref="(R\d+)" data="2026-01-18/)?.[1] ?? 'R2'
    return `- O orçamento foi aprovado [${budgetRef} 00:12] e o contrato segue para assinatura [${contractRef}].`
  }
  try {
    const asking = await launch(askHome)
    try {
      const window = await mainWindow(asking)
      const errors: string[] = []
      collectErrors(window, errors)
      await untilReady(window)
      await window.locator('button[data-view="ask"]').click()
      await window.locator('#ask-all-log .ask-suggestions').waitFor()
      assert.equal(await window.locator('#ask-all-log .ask-suggestions button').count(), 3)
      assert.equal(await window.locator('#ask-all-clear').isHidden(), true)

      ai.silent = true
      await window.locator('#ask-all-input').fill(libraryQuestion)
      await window.locator('#ask-all-input').press('Enter')
      await window.locator('#ask-all-log .ask-waiting').waitFor()
      assert.equal(await window.locator('#ask-all-input').isDisabled(), true)
      await waitUntil(() => ai.questions.length > 0, 'the library question to reach the service')
      await window.locator('#ask-all-cancel').click()
      await window.locator('#ask-all-log .ask-suggestions').waitFor()
      assert.equal(await window.locator('#ask-all-input').inputValue(), libraryQuestion)
      assert.equal(fs.existsSync(questionsFile), false)

      ai.silent = false
      await window.locator('#ask-all-send').click()
      await window.locator('#ask-all-log h2').getByText(libraryQuestion).waitFor()
      await window.locator('#ask-all-log li').getByText('O orçamento foi aprovado').waitFor()
      assert.match(ai.questions[1], /<lista>/)
      assert.match(ai.questions[1], /<reuniao ref="R1"/)
      assert.match(ai.questions[1], /<reuniao ref="R2"/)
      assert.equal(await window.locator('#ask-all-log .ask-sources .source-mark').count(), 2)

      await window.locator('#ask-all-log li button.source-mark').first().click()
      await window.locator('#view-meetings').waitFor({ state: 'visible' })
      await window.locator('#panel-transcript .line.found').getByText('O orçamento foi aprovado.').waitFor()
      assert.deepEqual(await window.evaluate("[document.querySelector('#player').currentTime >= 12, document.querySelector('#player').paused]"), [true, false])
      await window.evaluate("document.querySelector('#player').pause()")

      await window.locator('button[data-view="ask"]').click()
      await window.locator('#ask-all-log li button.source-mark').nth(1).click()
      await window.locator('#view-meetings').waitFor({ state: 'visible' })
      await window.locator('#title').getByText(SECOND_MEETING_TITLE).waitFor()
      await window.locator('#panel-summary').waitFor({ state: 'visible' })

      await window.locator('button[data-view="ask"]').click()
      await window.locator('#ask-all-input').fill('E quem assina?')
      await window.locator('#ask-all-input').press('Enter')
      await window.locator('#ask-all-log .card').nth(1).waitFor()
      assert.match(ai.questions[2], /<conversa>/)
      assert.ok(ai.questions[2].includes(`(${MEETING_TITLE}, 00:12)`), ai.questions[2])
      assert.deepEqual(errors, [])
    } finally {
      await asking.close()
    }

    fs.rmSync(secondDir, { recursive: true, force: true })
    const nextStart = await launch(askHome)
    try {
      const window = await mainWindow(nextStart)
      const errors: string[] = []
      collectErrors(window, errors)
      await untilReady(window)
      await window.locator('button[data-view="ask"]').click()
      await window.locator('#ask-all-log .card').nth(1).waitFor()
      await window.locator('#ask-all-log .source-mark.gone').getByText(SECOND_MEETING_TITLE).first().waitFor()

      window.once('dialog', (dialog) => dialog.accept())
      await window.locator('#ask-all-clear').click()
      await window.locator('#ask-all-log .ask-suggestions').waitFor()
      assert.equal(await window.locator('#ask-all-log h2').count(), 0)
      assert.equal(await window.locator('#ask-all-clear').isHidden(), true)
      assert.equal(fs.existsSync(questionsFile), false)
      assert.deepEqual(errors, [])
    } finally {
      await nextStart.close()
    }
  } finally {
    ai.close()
    fs.rmSync(askHome, { recursive: true, force: true })
  }
})

test('picks up on the next start a meeting whose processing was cut short by closing the app', async () => {
  const ai = await fakeAiService()
  const interruptedHome = homeWithOneMeeting()
  const fileOf = (id: string, name: string) => path.join(meetingDirIn(interruptedHome, id), name)
  const hasMark = (id: string) => fs.existsSync(fileOf(id, PROCESSING_MARK))
  seedTranscribedMeeting(interruptedHome, INTERRUPTED_ID)
  fs.mkdirSync(path.join(interruptedHome, 'userData'), { recursive: true })
  fs.writeFileSync(
    path.join(interruptedHome, 'userData', 'settings.json'),
    JSON.stringify({ transcription: { provider: 'local' }, llm: { provider: 'custom', baseURL: ai.url, model: 'fake', apiKey: '' } }),
  )
  try {
    ai.silent = true
    const closedMidway = await launch(interruptedHome)
    try {
      const window = await mainWindow(closedMidway)
      await window.locator('#meetings .row').filter({ hasNotText: MEETING_TITLE }).click()
      await window.locator('#steps button').click()
      await waitUntil(() => ai.requests.length > 0, 'the review to reach the service')
      assert.equal(hasMark(INTERRUPTED_ID), true)
    } finally {
      await closedMidway.close()
    }
    assert.equal(hasMark(INTERRUPTED_ID), true)
    assert.equal(fs.existsSync(fileOf(INTERRUPTED_ID, 'transcricao.md')), false)

    // Marks with nothing to resume: a meeting that is already complete, and one that was cut short twice in a row.
    fs.writeFileSync(fileOf(MEETING_ID, PROCESSING_MARK), '{"resumed":false}')
    seedTranscribedMeeting(interruptedHome, INTERRUPTED_TWICE_ID)
    fs.writeFileSync(fileOf(INTERRUPTED_TWICE_ID, PROCESSING_MARK), '{"resumed":true}')
    ai.silent = false
    ai.requests.length = 0
    const nextStart = await launch(interruptedHome)
    try {
      const window = await mainWindow(nextStart)
      const errors: string[] = []
      collectErrors(window, errors)
      await window.locator('#meetings').getByText(RESUMED_TITLE).waitFor()
      await waitUntil(() => !hasMark(INTERRUPTED_ID), 'the resumed meeting to lose its mark')

      assert.equal(fs.readFileSync(fileOf(INTERRUPTED_ID, 'transcricao.md'), 'utf8').trim(), TRANSCRIPT.trim())
      assert.match(fs.readFileSync(fileOf(INTERRUPTED_ID, 'resumo.md'), 'utf8'), new RegExp(RESUMED_TITLE))
      assert.deepEqual(ai.requests, ['review', 'summary'])
      assert.equal(hasMark(MEETING_ID), false)
      assert.equal(hasMark(INTERRUPTED_TWICE_ID), false)
      assert.equal(fs.existsSync(fileOf(INTERRUPTED_TWICE_ID, 'transcricao.md')), false)
      await window.locator('#meetings').getByText(MEETING_TITLE).click()
      await window.locator('#panel-summary').getByText('Orçamento aprovado para o trimestre.').waitFor()
      assert.equal(await window.locator('#app-notices .notice').count(), 0)
      assert.deepEqual(errors, [])
    } finally {
      await nextStart.close()
    }
  } finally {
    ai.close()
    fs.rmSync(interruptedHome, { recursive: true, force: true })
  }
})

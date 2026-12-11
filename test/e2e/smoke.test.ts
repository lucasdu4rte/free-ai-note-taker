import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { _electron as electron } from 'playwright-core'
import type { ElectronApplication, Page } from 'playwright-core'

const ROOT = path.join(import.meta.dirname, '..', '..')
const MEETING_ID = '2026-01-15 10-00-00'
const MEETING_TITLE = 'Planejamento do trimestre'
const SUMMARY = `# ${MEETING_TITLE}\n\n## Resumo\n\n- Orçamento aprovado para o trimestre.\n\n## Tarefas\n\n- [ ] Ana: enviar a proposta revisada\n`
const TRANSCRIPT = '[00:00] Vamos começar pelo orçamento.\n[00:12] O orçamento foi aprovado.\n'
const SETTINGS_PAGES = ['transcription', 'llm', 'recording', 'backup', 'appearance', 'agents', 'about']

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

function collectErrors(window: Page, errors: string[]) {
  window.on('pageerror', (error) => errors.push(error.message))
  window.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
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

test('keeps the recording overlay hidden until a recording starts', async () => {
  const overlayIsVisible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('overlay.html') && window.isVisible()))
  assert.equal(overlayIsVisible, false)
})

test('runs without script errors', () => {
  assert.deepEqual(pageErrors, [])
})

test('still lists the meetings and readies Record when the settings cannot be read', async () => {
  const brokenHome = homeWithOneMeeting()
  fs.mkdirSync(path.join(brokenHome, 'userData'), { recursive: true })
  fs.writeFileSync(path.join(brokenHome, 'userData', 'settings.json'), '{ not json')
  const brokenApp = await launch(brokenHome)
  try {
    const window = await mainWindow(brokenApp)
    const startupErrors: string[] = []
    collectErrors(window, startupErrors)
    // The first load may have reported its errors before anyone listened, so the window starts over.
    await window.reload()
    await window.locator('#meetings').getByText(MEETING_TITLE).waitFor()
    await window.locator('#meeting').waitFor({ state: 'visible' })
    assert.equal(await window.locator('#title').textContent(), MEETING_TITLE)
    assert.equal(await window.evaluate("typeof document.querySelector('#record').onclick"), 'function')
    assert.notEqual(await window.locator('#record-label').textContent(), '')
    assert.match((await window.locator('#app-version').textContent()) ?? '', /\d+\.\d+\.\d+/)
    assert.notEqual(await window.locator('#shortcut-setting').textContent(), '')
    assert.equal(await window.locator('#transcription-list .provider').count(), 0)
    assert.match((await window.locator('#save-state').textContent()) ?? '', /^✗ /)
    assert.equal(startupErrors.length, 1)
    assert.match(startupErrors.join(), /^Could not load the settings:/)
  } finally {
    await brokenApp.close()
    fs.rmSync(brokenHome, { recursive: true, force: true })
  }
})

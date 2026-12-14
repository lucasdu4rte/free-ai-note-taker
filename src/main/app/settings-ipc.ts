import { ipcMain } from 'electron'
import { t } from '../../shared/i18n.ts'
import { LOCAL_MODELS } from '../../shared/local-models.ts'
import { listModels, testLlm } from '../processing/llm.ts'
import { deleteLocalModel, downloadLocalModel, localModelStatus } from '../processing/models.ts'
import { testTranscription } from '../processing/pipeline.ts'
import { log, logFailure } from './log.ts'
import { modelsDir } from './paths.ts'
import { transcribeInWorker } from './transcribe-in-worker.ts'
import type { LlmConfig, ModelListRequest, Settings, SettingsSection, TranscriptionConfig } from '../../shared/types.ts'
import type { SettingsStore } from './settings-store.ts'

const modelDownloads = new Map<string, AbortController>()

export function registerSettingsIpc({ loadSettings, saveSettings, takeProblems }: SettingsStore) {
  ipcMain.handle('settings:get', loadSettings)
  ipcMain.handle('settings:save', (_event, settings: Settings) => saveSettings(settings))
  ipcMain.handle('settings:problems', () => takeProblems())
  ipcMain.handle('llm:models', (_event, config: ModelListRequest) => listModels(config))
  ipcMain.handle('settings:test', (event, section: SettingsSection, config: TranscriptionConfig | LlmConfig, samples?: Float32Array) => {
    const what = `settings test of ${section === 'llm' ? 'the AI service' : 'the transcription'} (${config.provider})`
    if (section === 'llm') return logFailure(what, testLlm(config as LlmConfig))
    return logFailure(
      what,
      testTranscription(config as TranscriptionConfig, modelsDir(), (status: string) => event.sender.send('settings:test-status', section, status), transcribeInWorker, samples),
    )
  })

  ipcMain.handle('models:status', () => localModelStatus(modelsDir()))
  ipcMain.handle('models:download', async (event, id: string) => {
    if (!Object.hasOwn(LOCAL_MODELS, id)) throw new Error(t('error.unknownModel', { id: String(id).slice(0, 40) }))
    const controller = new AbortController()
    modelDownloads.set(id, controller)
    let reported = -1
    const report = (percent: number) => {
      if (percent !== reported) event.sender.send('models:progress', id, (reported = percent))
    }
    try {
      await downloadLocalModel(modelsDir(), id, report, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) log.error(`download of the local model ${String(id).slice(0, 40)} failed`, error)
      throw error
    } finally {
      modelDownloads.delete(id)
    }
  })
  ipcMain.on('models:cancel', (_event, id: string) => modelDownloads.get(id)?.abort())
  ipcMain.handle('models:delete', (_event, id: string) => deleteLocalModel(modelsDir(), id))
}

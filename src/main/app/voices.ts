import { ipcMain } from 'electron'
import { createVoiceMemory } from '../meetings/voice-memory.ts'
import { voicesDir } from './paths.ts'
import type { KeptVoices } from '../../shared/types.ts'

export const voiceMemory = createVoiceMemory(voicesDir)

export function registerVoicesIpc() {
  ipcMain.handle('voices:kept', (): KeptVoices => ({ names: voiceMemory.known().map((voice) => voice.name), meetings: voiceMemory.meetingsKept() }))
  ipcMain.handle('voices:forget', (_event, name: string) => voiceMemory.forget(name))
  ipcMain.handle('voices:forget-all', () => voiceMemory.forgetAll())
}

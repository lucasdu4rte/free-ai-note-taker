import { safeStorage } from 'electron'

export const encryptSecret = async (text: string) => (await safeStorage.encryptStringAsync(text)).toString('base64')
export const decryptSecret = async (stored: string) => (await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))).result

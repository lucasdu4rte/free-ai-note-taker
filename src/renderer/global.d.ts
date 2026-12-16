import type { Api } from '../shared/api.ts'

declare global {
  /** In the WebCodecs Opus registration and in Chromium, but not yet in TypeScript's DOM types. */
  interface OpusEncoderConfig {
    application?: 'voip' | 'audio' | 'lowdelay'
    signal?: 'auto' | 'music' | 'voice'
  }
  interface Window {
    api: Api
  }
}

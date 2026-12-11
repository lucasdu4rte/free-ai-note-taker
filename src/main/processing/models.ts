import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { t } from '../../shared/i18n.ts'
import { LOCAL_MODELS, localModel } from '../../shared/local-models.ts'
import { isHttpError } from './llm.ts'
import type { HttpError, OnStatus } from './llm.ts'

/** A model's files by role (`encoder`, `tokens`, `vad`...): their URLs in the catalog, their paths once on disk. */
export type ModelFiles = Record<string, string>

export type OnDownloadProgress = (percent: number, received: number) => void

const DOWNLOAD_ATTEMPTS = 4

export const VAD_FILES = { vad: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx' }
export const localAsrFiles = (id: string | undefined) => ({ ...VAD_FILES, ...localModel(id).files })

const fileOf = (dir: string, url: string) => path.join(dir, path.basename(url))

export async function ensureModels(dir: string, urls: ModelFiles, onStatus: OnStatus = () => {}) {
  fs.mkdirSync(dir, { recursive: true })
  const paths: ModelFiles = {}
  for (const [name, url] of Object.entries(urls)) {
    const file = fileOf(dir, url)
    paths[name] = file
    if (fs.existsSync(file)) continue
    await downloadFile(url, file, (percent) => onStatus(t('status.downloadingModel', { file: path.basename(file), percent })))
  }
  return paths
}

const isDownloaded = (dir: string, id: string) => Object.values(LOCAL_MODELS[id].files).every((url) => fs.existsSync(fileOf(dir, url)))

export const localModelStatus = (dir: string) => Object.fromEntries(Object.keys(LOCAL_MODELS).map((id) => [id, isDownloaded(dir, id)]))

export function deleteLocalModel(dir: string, id: string) {
  for (const url of Object.values(LOCAL_MODELS[id].files)) fs.rmSync(fileOf(dir, url), { force: true })
}

// onPercent reports the whole model, not each file, and stays under 100 until every file is on disk.
export async function downloadLocalModel(dir: string, id: string, onPercent: (percent: number) => void = () => {}, signal: AbortSignal | undefined = undefined) {
  const model = LOCAL_MODELS[id]
  fs.mkdirSync(dir, { recursive: true })
  let finished = 0
  for (const url of Object.values(localAsrFiles(id))) {
    const file = fileOf(dir, url)
    if (!fs.existsSync(file)) await downloadFile(url, file, (_percent, received) => onPercent(Math.min(99, Math.floor(((finished + received) * 100) / model.bytes))), signal)
    finished += fs.statSync(file).size
  }
}

// GitHub and Hugging Face downloads fail with the odd 5xx or dropped connection; the user should not have to retry by hand.
export async function downloadFile(url: string, file: string, onProgress: OnDownloadProgress, signal: AbortSignal | undefined = undefined, attempt = 1) {
  try {
    await download(url, file, onProgress, signal)
  } catch (error) {
    fs.rmSync(`${file}.part`, { force: true })
    const retryable = !isHttpError(error) || error.status === 429 || error.status >= 500
    if (signal?.aborted || !retryable || attempt >= DOWNLOAD_ATTEMPTS) throw error
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)))
    await downloadFile(url, file, onProgress, signal, attempt + 1)
  }
}

async function download(url: string, file: string, onProgress: OnDownloadProgress, signal: AbortSignal | undefined) {
  const res = await fetch(url, { signal })
  if (!res.ok) throw Object.assign(new Error(t('error.download', { url, status: res.status })), { status: res.status }) satisfies HttpError
  const total = Number(res.headers.get('content-length'))
  let received = 0
  let lastPct = -1
  const body = Readable.fromWeb(res.body!)
  body.on('data', (chunk: Uint8Array) => {
    received += chunk.length
    const pct = total ? Math.floor((received * 100) / total) : 0
    if (pct !== lastPct) onProgress((lastPct = pct), received)
  })
  // The .part file keeps an interrupted download from being mistaken for a complete model.
  await pipeline(body, fs.createWriteStream(`${file}.part`), { signal })
  fs.renameSync(`${file}.part`, file)
}

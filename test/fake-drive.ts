import crypto from 'node:crypto'
import fs from 'node:fs'
import type { AppProperties, Drive } from '../src/main/backup/drive.ts'

export interface FakeItem {
  id: string
  name: string
  parentId?: string
  appProperties?: AppProperties
  folder?: boolean
  trashed?: boolean
  md5Checksum?: string
  size?: string
}

/** A folder the tests looked up by its app properties, so they are always there. */
export type FakeFolder = FakeItem & { appProperties: AppProperties }

export type TransferHook = (transfer: { name: string | undefined; signal: AbortSignal | undefined }) => Promise<unknown>

export interface FakeDrive extends Drive {
  items: Map<string, FakeItem>
  contents: Map<string, Buffer>
  uploads: string[]
  removals: string[]
  failOnce: Set<string>
  failDownloadOnce: Set<string>
  signals: (AbortSignal | undefined)[]
  beforeUpload: TransferHook
  beforeDownload: TransferHook
  email: string
  namesIn(folderId: string): string[]
}

export function fakeDrive(): FakeDrive {
  let nextId = 1
  const items = new Map<string, FakeItem>()
  const uploads: string[] = []
  const removals: string[] = []
  const failOnce = new Set<string>()
  const failDownloadOnce = new Set<string>()
  const contents = new Map<string, Buffer>()
  const matches = (q: string, key: string, value: string) => q.includes(`key='${key}' and value='${value}'`)

  const drive: FakeDrive = {
    items,
    contents,
    uploads,
    removals,
    failOnce,
    failDownloadOnce,
    signals: [],
    beforeUpload: async () => {},
    beforeDownload: async () => {},
    email: 'me@example.com',
    async findFiles(q) {
      const parent = q.match(/'([^']+)' in parents/)?.[1]
      const foldersOnly = q.includes('mimeType')
      const meetingId = q.match(/key='meetingId' and value='([^']+)'/)?.[1]
      return [...items.values()]
        .filter((item) => {
          if (item.trashed) return false
          if (parent && item.parentId !== parent) return false
          if (foldersOnly && !item.folder) return false
          if (meetingId) return item.appProperties?.meetingId === meetingId
          if (matches(q, 'role', 'root')) return item.appProperties?.role === 'root' && item.appProperties?.app === 'free-ai-note-taker'
          return Boolean(parent)
        })
        .map(({ parentId, trashed, ...file }) => file)
    },
    async createFolder({ name, parentId, appProperties }) {
      const id = `id${nextId++}`
      items.set(id, { id, name, parentId, appProperties: { ...appProperties }, folder: true })
      return { id, name, appProperties }
    },
    async updateAppProperties(fileId, appProperties) {
      const item = items.get(fileId)
      if (!item) throw Object.assign(new Error('not found'), { status: 404 })
      item.appProperties = { ...item.appProperties, ...appProperties }
    },
    async upload({ filePath, name, parentId, fileId, onProgress, signal }) {
      drive.signals.push(signal)
      await drive.beforeUpload({ name, signal })
      if (failOnce.delete(name)) throw Object.assign(new Error('network down'), { status: 503 })
      const content = fs.readFileSync(filePath)
      const md5Checksum = crypto.createHash('md5').update(content).digest('hex')
      if (!fileId && !items.has(parentId)) throw Object.assign(new Error('not found'), { status: 404 })
      if (fileId && !items.has(fileId)) throw Object.assign(new Error('not found'), { status: 404 })
      const id = fileId ?? `id${nextId++}`
      const previous = items.get(id)
      items.set(id, { id, name, parentId: previous?.parentId ?? parentId, md5Checksum, size: String(content.length) })
      contents.set(id, content)
      uploads.push(name)
      onProgress?.(1)
      return { id, name, md5Checksum }
    },
    async download(fileId, destPath, onProgress, signal) {
      drive.signals.push(signal)
      const item = items.get(fileId)
      await drive.beforeDownload({ name: item?.name, signal })
      if (!item) throw Object.assign(new Error('not found'), { status: 404 })
      if (failDownloadOnce.delete(item.name)) throw Object.assign(new Error('network down'), { status: 503 })
      fs.writeFileSync(destPath, contents.get(fileId)!)
      onProgress?.(1)
    },
    async remove(fileId) {
      if (!items.has(fileId)) throw Object.assign(new Error('not found'), { status: 404 })
      removals.push(items.get(fileId)!.name)
      items.delete(fileId)
    },
    async accountEmail() {
      return drive.email
    },
    namesIn(folderId) {
      return [...items.values()]
        .filter((item) => item.parentId === folderId)
        .map((item) => item.name)
        .sort()
    },
  }
  return drive
}

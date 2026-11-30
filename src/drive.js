import fs from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const FILE_FIELDS = 'id,name,md5Checksum,size,appProperties'
const LIST_FIELDS = `nextPageToken,files(${FILE_FIELDS},parents)`
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder'
const MULTIPART_LIMIT_BYTES = 5 * 1024 * 1024

export function createDrive({ getAccessToken, baseUrl = 'https://www.googleapis.com', chunkBytes = 8 * 1024 * 1024, retries = 3, sleep = wait }) {
  async function send(url, { method = 'GET', headers = {}, body } = {}, { accept = [], retryServerErrors = true } = {}) {
    let freshToken = false
    for (let attempt = 1; ; attempt++) {
      const token = await getAccessToken(freshToken ? { force: true } : undefined)
      const res = await fetch(url, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body })
      if (res.ok || accept.includes(res.status)) return res
      if (res.status === 401 && !freshToken) {
        freshToken = true
        attempt--
        continue
      }
      const retryable = res.status === 429 || (retryServerErrors && res.status >= 500)
      if (!retryable || attempt > retries) throw await httpError(res)
      await sleep(retryDelaySeconds(res, attempt) * 1000)
    }
  }

  async function sendJson(url, method, payload) {
    const res = await send(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    return res.json()
  }

  function filesUrl(fileId = '', query = {}) {
    return withQuery(`${baseUrl}/drive/v3/files${fileId && `/${fileId}`}`, query)
  }

  function uploadUrl(fileId, query) {
    return withQuery(`${baseUrl}/upload/drive/v3/files${fileId ? `/${fileId}` : ''}`, { fields: FILE_FIELDS, ...query })
  }

  async function findFiles(q) {
    const files = []
    let pageToken
    do {
      const res = await send(filesUrl('', { q, fields: LIST_FIELDS, pageSize: 1000, pageToken }))
      const page = await res.json()
      files.push(...page.files)
      pageToken = page.nextPageToken
    } while (pageToken)
    return files
  }

  function createFolder({ name, parentId, appProperties }) {
    const metadata = { name, mimeType: FOLDER_MIME_TYPE, parents: [parentId], appProperties }
    return sendJson(filesUrl('', { fields: FILE_FIELDS }), 'POST', metadata)
  }

  async function updateAppProperties(fileId, appProperties) {
    await sendJson(filesUrl(fileId, { fields: 'id' }), 'PATCH', { appProperties })
  }

  async function upload({ filePath, name, parentId, fileId, onProgress }) {
    const { size } = await fs.promises.stat(filePath)
    const method = fileId ? 'PATCH' : 'POST'
    const metadata = fileId ? { name } : { name, parents: [parentId] }
    const handle = await fs.promises.open(filePath, 'r')
    try {
      const file = size <= Math.min(MULTIPART_LIMIT_BYTES, chunkBytes)
        ? await uploadMultipart({ handle, size, method, fileId, metadata })
        : await uploadResumable({ handle, size, method, fileId, metadata, onProgress })
      onProgress?.(1)
      return file
    } finally {
      await handle.close()
    }
  }

  async function uploadMultipart({ handle, size, method, fileId, metadata }) {
    const boundary = `drive-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const content = await readSlice(handle, 0, size)
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
      content,
      Buffer.from(`\r\n--${boundary}--`)
    ])
    const res = await send(uploadUrl(fileId, { uploadType: 'multipart' }), {
      method,
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body
    })
    return res.json()
  }

  async function uploadResumable({ handle, size, method, fileId, metadata, onProgress }) {
    const session = await send(uploadUrl(fileId, { uploadType: 'resumable' }), {
      method,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify(metadata)
    })
    const sessionUrl = session.headers.get('location')
    let offset = 0
    let failures = 0
    while (true) {
      const end = Math.min(offset + chunkBytes, size)
      const chunk = await readSlice(handle, offset, end - offset)
      const res = await send(sessionUrl, {
        method: 'PUT',
        headers: { 'Content-Range': `bytes ${offset}-${end - 1}/${size}` },
        body: chunk
      }, { accept: [308, 500, 502, 503, 504], retryServerErrors: false })
      if (res.ok) return res.json()
      if (res.status >= 500) {
        if (++failures > retries) throw await httpError(res)
        await sleep(retryDelaySeconds(res, failures) * 1000)
      }
      const previousOffset = offset
      offset = res.status === 308 ? receivedBytes(res) : await queryReceivedBytes(sessionUrl, size)
      if (offset > previousOffset) failures = 0
      onProgress?.(offset / size)
    }
  }

  async function queryReceivedBytes(sessionUrl, size) {
    const res = await send(sessionUrl, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } }, { accept: [308] })
    return receivedBytes(res)
  }

  async function download(fileId, destPath, onProgress) {
    const res = await send(filesUrl(fileId, { alt: 'media' }))
    const total = Number(res.headers.get('content-length')) || 0
    let received = 0
    const countProgress = new Transform({
      transform(chunk, encoding, callback) {
        received += chunk.length
        if (total) onProgress?.(received / total)
        callback(null, chunk)
      }
    })
    try {
      await pipeline(Readable.fromWeb(res.body), countProgress, fs.createWriteStream(destPath))
    } catch (error) {
      await fs.promises.rm(destPath, { force: true })
      throw error
    }
    onProgress?.(1)
  }

  async function remove(fileId) {
    await send(filesUrl(fileId), { method: 'DELETE' }, { accept: [404] })
  }

  async function accountEmail() {
    const res = await send(`${baseUrl}/drive/v3/about?fields=user(emailAddress)`)
    const about = await res.json()
    return about.user.emailAddress
  }

  return { findFiles, createFolder, updateAppProperties, upload, download, remove, accountEmail }
}

function withQuery(url, query) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value)
  }
  const queryString = params.toString()
  return queryString ? `${url}?${queryString}` : url
}

async function readSlice(handle, position, length) {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)
  return buffer.subarray(0, bytesRead)
}

function receivedBytes(res) {
  const range = res.headers.get('range')
  if (!range) return 0
  return Number(range.split('-').at(-1)) + 1
}

async function httpError(res) {
  const data = await res.json().catch(() => null)
  const detail = data?.error?.message ?? res.statusText
  const error = new Error(`Google Drive answered ${res.status}: ${detail}`)
  error.status = res.status
  return error
}

function retryDelaySeconds(res, attempt) {
  const retryAfter = res.headers.get('retry-after')
  return retryAfter === null || Number.isNaN(Number(retryAfter)) ? attempt : Number(retryAfter)
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

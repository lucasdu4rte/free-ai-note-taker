import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDrive } from '../src/main/backup/drive.ts'
import type { DriveError, DriveOptions } from '../src/main/backup/drive.ts'

type FakeApi = http.Server & { url: string }
type FakeRequest = http.IncomingMessage & { method: string; url: string }
type FakeHandler = (req: FakeRequest, res: http.ServerResponse) => unknown

interface Exchange {
  req: FakeRequest
  res: http.ServerResponse
  range: string
  lastReceived: number
}

interface StatusQuery extends Exchange {
  status: true
  start?: undefined
  end?: undefined
  accept?: undefined
  attempt?: undefined
}

interface ChunkUpload extends Exchange {
  status?: undefined
  start: number
  end: number
  accept: () => void
  attempt: number
}

const FOLDER_MIME = 'application/vnd.google-apps.folder'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'drive-test-'))
}

function fileOfSize(bytes: number) {
  const filePath = path.join(tempDir(), 'audio.wav')
  fs.writeFileSync(filePath, Buffer.alloc(bytes, 7))
  return filePath
}

function driveFor(server: FakeApi, options: Partial<DriveOptions> = {}) {
  return createDrive({ getAccessToken: async () => 'token', baseUrl: server.url, sleep: async () => {}, ...options })
}

test('small files go up as one multipart request', async () => {
  const requests: { method: string; url: string; type: string | undefined; body: string }[] = []
  const server = await fakeApi(async (req, res) => {
    requests.push({ method: req.method, url: req.url, type: req.headers['content-type'], body: await readBody(req) })
    json(res, 200, { id: 'f1', name: 'a.md' })
  })
  const filePath = path.join(tempDir(), 'a.md')
  fs.writeFileSync(filePath, 'hello drive')

  const file = await driveFor(server).upload({ filePath, name: 'a.md', parentId: 'folder1' })

  assert.equal(file.id, 'f1')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].method, 'POST')
  assert.match(requests[0].url, /^\/upload\/drive\/v3\/files\?.*uploadType=multipart/)
  assert.match(requests[0].type!, /^multipart\/related; boundary=/)
  assert.ok(requests[0].body.includes('"name":"a.md"'))
  assert.ok(requests[0].body.includes('"parents":["folder1"]'))
  assert.ok(requests[0].body.includes('hello drive'))
})

test('large files go up in 8 MB chunks', async () => {
  const puts: { range: string | undefined; length: number }[] = []
  const server = await fakeApi(async (req, res) => {
    if (req.method === 'POST') {
      await readBody(req)
      res.writeHead(200, { Location: `${server.url}/session/1` }).end()
      return
    }
    const body = await readBody(req)
    puts.push({ range: req.headers['content-range'], length: body.length })
    if (puts.length < 3) return res.writeHead(308, { Range: `bytes=0-${puts.length * 262144 - 1}` }).end()
    json(res, 200, { id: 'big', name: 'audio.wav' })
  })
  const progress: number[] = []

  const file = await driveFor(server, { chunkBytes: 256 * 1024 }).upload({
    filePath: fileOfSize(614400),
    name: 'audio.wav',
    parentId: 'folder1',
    onProgress: (fraction) => progress.push(fraction),
  })

  assert.equal(file.id, 'big')
  assert.deepEqual(
    puts.map((put) => put.range),
    ['bytes 0-262143/614400', 'bytes 262144-524287/614400', 'bytes 524288-614399/614400'],
  )
  assert.deepEqual(
    puts.map((put) => put.length),
    [262144, 262144, 90112],
  )
  assert.equal(progress.at(-1), 1)
  assert.ok(progress.every((fraction) => fraction >= 0 && fraction <= 1))
})

test('a resumable upload retries a chunk after a 5xx', async () => {
  const puts: string[] = []
  let created = 0
  const server = await fakeApi(async (req, res) => {
    if (req.method === 'POST') {
      await readBody(req)
      created++
      res.writeHead(200, { Location: `${server.url}/session/1` }).end()
      return
    }
    await readBody(req)
    const range = req.headers['content-range']!
    puts.push(range)
    if (puts.length === 1) return res.writeHead(308, { Range: 'bytes=0-262143' }).end()
    if (puts.length === 2) return res.writeHead(503).end()
    if (range === 'bytes */614400') return res.writeHead(308, { Range: 'bytes=0-262143' }).end()
    if (range.startsWith('bytes 262144-524287')) return res.writeHead(308, { Range: 'bytes=0-524287' }).end()
    json(res, 200, { id: 'big' })
  })

  const file = await driveFor(server, { chunkBytes: 256 * 1024 }).upload({
    filePath: fileOfSize(614400),
    name: 'audio.wav',
    parentId: 'folder1',
  })

  assert.equal(file.id, 'big')
  assert.equal(created, 1)
  assert.deepEqual(puts, ['bytes 0-262143/614400', 'bytes 262144-524287/614400', 'bytes */614400', 'bytes 262144-524287/614400', 'bytes 524288-614399/614400'])
})

test('updating a file patches it instead of creating another', async () => {
  const requests: { method: string; url: string }[] = []
  const server = await fakeApi(async (req, res) => {
    requests.push({ method: req.method, url: req.url })
    await readBody(req)
    json(res, 200, { id: 'existing' })
  })
  const filePath = path.join(tempDir(), 'a.md')
  fs.writeFileSync(filePath, 'v2')

  await driveFor(server).upload({ filePath, name: 'a.md', parentId: 'folder1', fileId: 'existing' })

  assert.equal(requests.length, 1)
  assert.equal(requests[0].method, 'PATCH')
  assert.match(requests[0].url, /^\/upload\/drive\/v3\/files\/existing\?/)
})

test('queries follow nextPageToken', async () => {
  const urls: URL[] = []
  const server = await fakeApi(async (req, res) => {
    urls.push(new URL(req.url, server.url))
    if (!urls.at(-1)!.searchParams.get('pageToken')) return json(res, 200, { files: [{ id: 'a' }], nextPageToken: 'next' })
    json(res, 200, { files: [{ id: 'b' }] })
  })

  const files = await driveFor(server).findFiles("name = 'x'")

  assert.deepEqual(
    files.map((file) => file.id),
    ['a', 'b'],
  )
  assert.equal(urls[0].searchParams.get('q'), "name = 'x'")
  assert.equal(urls[1].searchParams.get('pageToken'), 'next')
})

test('downloads stream to disk', async () => {
  const server = await fakeApi((req, res) => {
    assert.equal(req.url, '/drive/v3/files/f1?alt=media')
    res.writeHead(200, { 'Content-Length': 11 }).end('hello drive')
  })
  const destPath = path.join(tempDir(), 'out.md')
  const progress: number[] = []

  await driveFor(server).download('f1', destPath, (fraction) => progress.push(fraction))

  assert.equal(fs.readFileSync(destPath, 'utf8'), 'hello drive')
  assert.equal(progress.at(-1), 1)
})

test('removing a missing file is not an error', async () => {
  const server = await fakeApi((_req, res) => json(res, 404, { error: { message: 'not found' } }))

  await driveFor(server).remove('gone')
})

test('a 401 asks for a fresh token once and retries', async () => {
  const tokens: (string | undefined)[] = []
  const server = await fakeApi((req, res) => {
    tokens.push(req.headers.authorization)
    if (req.headers.authorization === 'Bearer stale') return json(res, 401, { error: { message: 'expired' } })
    json(res, 200, { user: { emailAddress: 'me@example.com' } })
  })
  const calls: boolean[] = []
  const drive = createDrive({
    baseUrl: server.url,
    getAccessToken: async ({ force } = {}) => {
      calls.push(Boolean(force))
      return force ? 'fresh' : 'stale'
    },
  })

  assert.equal(await drive.accountEmail(), 'me@example.com')
  assert.deepEqual(tokens, ['Bearer stale', 'Bearer fresh'])
  assert.deepEqual(calls, [false, true])
})

test('a second 401 throws an error carrying the status', async () => {
  const server = await fakeApi((_req, res) => json(res, 401, { error: { message: 'nope' } }))

  await assert.rejects(driveFor(server).accountEmail(), (error: unknown) => (error as DriveError).status === 401)
})

test('folders are created with the folder mime type and app properties', async () => {
  let body!: { name: string }
  const server = await fakeApi(async (req, res) => {
    body = JSON.parse(await readBody(req))
    json(res, 200, { id: 'folder', name: body.name })
  })

  const folder = await driveFor(server).createFolder({ name: '2026-01-01 10-00-00', parentId: 'root1', appProperties: { meetingId: 'x' } })

  assert.equal(folder.id, 'folder')
  assert.deepEqual(body, { name: '2026-01-01 10-00-00', mimeType: FOLDER_MIME, parents: ['root1'], appProperties: { meetingId: 'x' } })
})

test('app properties are patched on the file', async () => {
  let request!: { method: string; url: string; body: unknown }
  const server = await fakeApi(async (req, res) => {
    request = { method: req.method, url: req.url, body: JSON.parse(await readBody(req)) }
    json(res, 200, { id: 'f1' })
  })

  await driveFor(server).updateAppProperties('f1', { hash: 'abc' })

  assert.equal(request.method, 'PATCH')
  assert.match(request.url, /^\/drive\/v3\/files\/f1/)
  assert.deepEqual(request.body, { appProperties: { hash: 'abc' } })
})

test('a Drive error carries the reason Drive gave', async () => {
  const server = await fakeApi((_req, res) =>
    json(res, 403, {
      error: { code: 403, message: "The user's Drive storage quota has been exceeded.", errors: [{ reason: 'storageQuotaExceeded' }] },
    }),
  )

  await assert.rejects(driveFor(server).accountEmail(), { status: 403, reason: 'storageQuotaExceeded' })
})

test('a 429 is retried after the Retry-After wait and then succeeds', async () => {
  let calls = 0
  const waits: number[] = []
  const server = await fakeApi((_req, res) => {
    if (++calls === 1) return res.writeHead(429, { 'Retry-After': '0' }).end()
    json(res, 200, { user: { emailAddress: 'me@example.com' } })
  })

  const email = await driveFor(server, { sleep: async (ms) => waits.push(ms) }).accountEmail()

  assert.equal(email, 'me@example.com')
  assert.deepEqual(waits, [0])
})

test('a 5xx is retried and throws with the status after the retries', async () => {
  let calls = 0
  const waits: number[] = []
  const server = await fakeApi((_req, res) => {
    calls++
    json(res, 503, { error: { message: 'busy' } })
  })

  await assert.rejects(driveFor(server, { retries: 2, sleep: async (ms) => waits.push(ms) }).accountEmail(), (error: unknown) => (error as DriveError).status === 503)
  assert.equal(calls, 3)
  assert.deepEqual(waits, [1000, 2000])
})

test('a chunk that keeps failing with 5xx gives up after the retries', async () => {
  const waits: number[] = []
  const server = await fakeApi(async (req, res) => {
    await readBody(req)
    if (req.method === 'POST') return res.writeHead(200, { Location: `${server.url}/session/1` }).end()
    if (req.headers['content-range']!.startsWith('bytes */')) return res.writeHead(308).end()
    res.writeHead(503, { 'Retry-After': '2' }).end()
  })

  await assert.rejects(
    driveFor(server, { chunkBytes: 256 * 1024, retries: 2, sleep: async (ms) => waits.push(ms) }).upload({ filePath: fileOfSize(614400), name: 'a.wav', parentId: 'p' }),
    (error: unknown) => (error as DriveError).status === 503,
  )
  assert.deepEqual(waits, [2000, 2000])
})

test('isolated chunk failures do not add up across a long upload', async () => {
  let chunkRequests = 0
  const server = await fakeApi(async (req, res) => {
    await readBody(req)
    if (req.method === 'POST') return res.writeHead(200, { Location: `${server.url}/session/1` }).end()
    const range = req.headers['content-range']!
    if (range.startsWith('bytes */')) return res.writeHead(308, { Range: `bytes=0-${lastReceived}` }).end()
    const [, start, end] = range.match(/bytes (\d+)-(\d+)\//)!.map(Number)
    chunkRequests++
    if (chunkRequests % 2 === 1 && end < 614399 && start === lastReceived + 1) {
      return res.writeHead(503).end()
    }
    lastReceived = end
    if (end === 614399) return json(res, 200, { id: 'big' })
    res.writeHead(308, { Range: `bytes=0-${end}` }).end()
  })
  let lastReceived = -1

  const file = await driveFor(server, { chunkBytes: 65536, retries: 1 }).upload({ filePath: fileOfSize(614400), name: 'a.wav', parentId: 'p' })

  assert.equal(file.id, 'big')
})

function resumableServer(onChunk: (exchange: StatusQuery | ChunkUpload) => unknown) {
  const puts: string[] = []
  let created = 0
  let lastReceived = -1
  const server = fakeApi(async (req, res) => {
    await readBody(req)
    if (req.method === 'POST') {
      created++
      return res.writeHead(200, { Location: `${(await server).url}/session/1` }).end()
    }
    const range = req.headers['content-range']!
    puts.push(range)
    if (range.startsWith('bytes */')) return onChunk({ req, res, range, status: true, lastReceived })
    const [, start, end] = range.match(/bytes (\d+)-(\d+)\//)!.map(Number)
    const accept = () => {
      lastReceived = end
      if (end === 614399) return json(res, 200, { id: 'big' })
      res.writeHead(308, { Range: `bytes=0-${end}` }).end()
    }
    onChunk({ req, res, range, start, end, accept, lastReceived, attempt: puts.length })
  })
  return { server, puts, created: () => created, lastReceived: () => lastReceived }
}

const answerStatus = (res: http.ServerResponse, lastReceived: number) => res.writeHead(308, lastReceived < 0 ? {} : { Range: `bytes=0-${lastReceived}` }).end()

test('a network drop mid-upload resumes from what Drive already received', async () => {
  let dropped = false
  const { server, puts, created } = resumableServer(({ req, res, status, start, accept, lastReceived }) => {
    if (status) return answerStatus(res, lastReceived)
    if (start === 262144 && !dropped) {
      dropped = true
      return req.socket.destroy()
    }
    accept()
  })
  const waits: number[] = []

  const file = await driveFor(await server, { chunkBytes: 256 * 1024, sleep: async (ms) => waits.push(ms) }).upload({ filePath: fileOfSize(614400), name: 'audio.wav', parentId: 'p' })

  assert.equal(file.id, 'big')
  assert.equal(created(), 1)
  assert.deepEqual(puts, ['bytes 0-262143/614400', 'bytes 262144-524287/614400', 'bytes */614400', 'bytes 262144-524287/614400', 'bytes 524288-614399/614400'])
  assert.deepEqual(waits, [1000])
})

test('a network drop that does not go away gives up after the retries', async () => {
  const { server, puts } = resumableServer(({ req, res, status, lastReceived }) => {
    if (status) return answerStatus(res, lastReceived)
    req.socket.destroy()
  })
  const waits: number[] = []

  await assert.rejects(
    driveFor(await server, { chunkBytes: 256 * 1024, retries: 2, sleep: async (ms) => waits.push(ms) }).upload({ filePath: fileOfSize(614400), name: 'a.wav', parentId: 'p' }),
    TypeError,
  )
  assert.deepEqual(waits, [1000, 2000])
  assert.equal(puts.filter((range) => !range.startsWith('bytes */')).length, 3)
})

test('a status check that finds the upload finished returns the file instead of starting over', async () => {
  const { server, puts } = resumableServer(({ req, res, status, end, accept }) => {
    if (status) return json(res, 200, { id: 'big' })
    if (end !== 614399) return accept()
    req.socket.destroy()
  })

  const file = await driveFor(await server, { chunkBytes: 256 * 1024 }).upload({ filePath: fileOfSize(614400), name: 'audio.wav', parentId: 'p' })

  assert.equal(file.id, 'big')
  assert.deepEqual(puts, ['bytes 0-262143/614400', 'bytes 262144-524287/614400', 'bytes 524288-614399/614400', 'bytes */614400'])
})

test('chunks that Drive keeps answering without progress give up after the retries', async () => {
  const { server, puts } = resumableServer(({ res, status, accept, attempt }) => {
    if (status) return res.writeHead(308, { Range: 'bytes=0-262143' }).end()
    if (attempt === 1) return accept()
    if (attempt > 10) return json(res, 400, { error: { message: 'endless loop' } })
    res.writeHead(308, { Range: 'bytes=0-262143' }).end()
  })

  await assert.rejects(driveFor(await server, { chunkBytes: 256 * 1024, retries: 2 }).upload({ filePath: fileOfSize(614400), name: 'a.wav', parentId: 'p' }), /stopped accepting/)
  assert.equal(puts.length, 4)
})

test('aborting an upload stops it before the next chunk', async () => {
  const { server, puts } = resumableServer(({ res, status, accept, lastReceived }) => {
    if (status) return answerStatus(res, lastReceived)
    accept()
  })
  const controller = new AbortController()

  await assert.rejects(
    driveFor(await server, { chunkBytes: 256 * 1024 }).upload({
      filePath: fileOfSize(614400),
      name: 'audio.wav',
      parentId: 'p',
      signal: controller.signal,
      onProgress: (fraction) => {
        if (fraction > 0 && fraction < 1) controller.abort(new Error('cancelled'))
      },
    }),
    { message: 'cancelled' },
  )
  assert.equal(puts.length, 1)
})

test('aborting a download stops it and leaves no partial file', async () => {
  const server = await fakeApi((_req, res) => {
    res.writeHead(200, { 'Content-Length': 14 })
    res.write('partial')
    setTimeout(() => res.end('-ending'), 300)
  })
  const destPath = path.join(tempDir(), 'out.md')
  const controller = new AbortController()

  await assert.rejects(driveFor(server).download('f1', destPath, () => controller.abort(new Error('cancelled')), controller.signal))
  assert.equal(fs.existsSync(destPath), false)
})

test('a download that fails mid-stream leaves no partial file', async () => {
  const server = await fakeApi((_req, res) => {
    res.writeHead(200, { 'Content-Length': 100 })
    res.write('partial')
    setTimeout(() => res.destroy(), 20)
  })
  const destPath = path.join(tempDir(), 'out.md')

  await assert.rejects(driveFor(server).download('f1', destPath))
  assert.equal(fs.existsSync(destPath), false)
})

function json(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
}

async function fakeApi(handler: FakeHandler) {
  const server = http.createServer(handler as http.RequestListener) as FakeApi
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  server.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return server
}

async function readBody(req: http.IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

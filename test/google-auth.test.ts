import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { oauthCredentials, pkcePair, authUrl, signIn, refreshAccessToken, tokenProvider } from '../src/main/backup/google-auth.ts'
import type { AuthError, OAuthEndpoints } from '../src/main/backup/google-auth.ts'

type FakeApi = http.Server & { url: string }

const credentials = { clientId: 'client-id', clientSecret: 'client-secret' }

async function fakeApi(handler: http.RequestListener) {
  const server = http.createServer(handler) as FakeApi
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

function fakeTokenServer(respond: (count: number) => { status?: number; body: unknown }) {
  const requests: URLSearchParams[] = []
  const serverPromise = fakeApi(async (req, res) => {
    requests.push(new URLSearchParams(await readBody(req)))
    const { status = 200, body } = respond(requests.length)
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  return { requests, serverPromise }
}

test('credentials come from the environment before the file', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-')), 'google-oauth.json')
  fs.writeFileSync(file, JSON.stringify({ clientId: 'file-id', clientSecret: 'file-secret' }))

  const fromEnv = oauthCredentials({
    env: { GOOGLE_OAUTH_CLIENT_ID: 'env-id', GOOGLE_OAUTH_CLIENT_SECRET: 'env-secret' },
    file,
  })
  assert.deepEqual(fromEnv, { clientId: 'env-id', clientSecret: 'env-secret' })

  assert.deepEqual(oauthCredentials({ env: {}, file }), { clientId: 'file-id', clientSecret: 'file-secret' })
  assert.equal(oauthCredentials({ env: {}, file: path.join(os.tmpdir(), 'missing-oauth.json') }), null)
})

test('the PKCE challenge is the base64url SHA-256 of the verifier', () => {
  const { verifier, challenge } = pkcePair()
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/)
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'))
})

test('the auth URL asks for offline access with a single scope', () => {
  const url = new URL(authUrl({ clientId: 'c', redirectUri: 'http://127.0.0.1:1', challenge: 'ch', state: 's' }))
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file')
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.equal(url.searchParams.get('prompt'), 'consent')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
})

test('sign-in exchanges the code sent to the loopback server', async () => {
  const { requests, serverPromise } = fakeTokenServer(() => ({
    body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 },
  }))
  const tokenServer = await serverPromise

  const result = await signIn({
    credentials,
    endpoints: { token: `${tokenServer.url}/token` },
    openBrowser: async (url) => {
      const params = new URL(url).searchParams
      const callback = new URL(params.get('redirect_uri')!)
      callback.searchParams.set('code', 'abc')
      callback.searchParams.set('state', params.get('state')!)
      const response = await fetch(callback)
      assert.equal(response.status, 200)
      assert.match(await response.text(), /<html/i)
    },
  })

  assert.equal(result.refreshToken, 'refresh-1')
  assert.equal(result.accessToken, 'access-1')
  assert.ok(result.expiresAt > Date.now())
  assert.equal(requests.length, 1)
  const sent = requests[0]
  assert.equal(sent.get('grant_type'), 'authorization_code')
  assert.equal(sent.get('code'), 'abc')
  assert.equal(sent.get('client_secret'), 'client-secret')
  assert.ok(sent.get('code_verifier'))
})

test('a callback with the wrong state is refused', async () => {
  let callbackUrl!: URL
  const attempt = signIn({
    credentials,
    endpoints: { token: 'http://127.0.0.1:1/token' },
    openBrowser: async (url) => {
      const params = new URL(url).searchParams
      callbackUrl = new URL(params.get('redirect_uri')!)
      callbackUrl.searchParams.set('code', 'abc')
      callbackUrl.searchParams.set('state', 'forged')
      await fetch(callbackUrl)
    },
  })

  await assert.rejects(attempt)
  await assert.rejects(fetch(callbackUrl))
})

test('sign-in gives up after the timeout', async () => {
  let redirectUri!: string
  const attempt = signIn({
    credentials,
    timeoutMs: 50,
    openBrowser: async (url) => {
      redirectUri = new URL(url).searchParams.get('redirect_uri')!
    },
  })

  await assert.rejects(attempt, { code: 'sign-in-timeout' })
  await assert.rejects(fetch(redirectUri))
})

test('sign-in stops when cancelled', async () => {
  const controller = new AbortController()
  const attempt = signIn({
    credentials,
    signal: controller.signal,
    openBrowser: async () => controller.abort(),
  })
  await assert.rejects(attempt)
})

test('refresh reports invalid_grant', async () => {
  const { serverPromise } = fakeTokenServer(() => ({ status: 400, body: { error: 'invalid_grant' } }))
  const tokenServer = await serverPromise

  await assert.rejects(
    refreshAccessToken({
      credentials,
      refreshToken: 'revoked',
      endpoints: { token: `${tokenServer.url}/token` },
    }),
    (error: unknown) => (error as AuthError).code === 'reconnect',
  )
})

test('the token provider refreshes only near expiry', async () => {
  const { requests, serverPromise } = fakeTokenServer((count) => ({
    body: { access_token: `access-${count}`, expires_in: 3600 },
  }))
  const tokenServer = await serverPromise
  let clock = 1_000_000
  const getAccessToken = tokenProvider({
    credentials,
    refreshToken: 'refresh',
    endpoints: { token: `${tokenServer.url}/token` },
    now: () => clock,
  })

  assert.equal(await getAccessToken(), 'access-1')
  assert.equal(await getAccessToken(), 'access-1')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].get('grant_type'), 'refresh_token')

  clock += 3600 * 1000 - 30_000
  assert.equal(await getAccessToken(), 'access-2')
  assert.equal(requests.length, 2)
})

test('the token provider can be forced to refresh', async () => {
  const { requests, serverPromise } = fakeTokenServer((count) => ({
    body: { access_token: `access-${count}`, expires_in: 3600 },
  }))
  const tokenServer = await serverPromise
  const getAccessToken = tokenProvider({
    credentials,
    refreshToken: 'refresh',
    endpoints: { token: `${tokenServer.url}/token` },
    now: () => 1_000_000,
  })

  assert.equal(await getAccessToken(), 'access-1')
  assert.equal(await getAccessToken({ force: true }), 'access-2')
  assert.equal(requests.length, 2)
})

async function signInThroughBrowser({ endpoints, callbackParams, expectedError }: { endpoints?: Partial<OAuthEndpoints>; callbackParams: Record<string, string>; expectedError?: object }) {
  let pageRead!: Promise<string>
  const attempt = signIn({
    credentials,
    endpoints,
    openBrowser: async (url) => {
      const params = new URL(url).searchParams
      const callback = new URL(params.get('redirect_uri')!)
      callback.searchParams.set('state', params.get('state')!)
      for (const [key, value] of Object.entries(callbackParams)) callback.searchParams.set(key, value)
      pageRead = fetch(callback).then((response) => response.text())
    },
  })
  await assert.rejects(attempt, expectedError!)
  return pageRead
}

test('the sign-in tab is told when the token exchange fails', async () => {
  const { serverPromise } = fakeTokenServer(() => ({ status: 400, body: { error: 'invalid_client' } }))
  const tokenServer = await serverPromise

  const pageText = await signInThroughBrowser({
    endpoints: { token: `${tokenServer.url}/token` },
    callbackParams: { code: 'abc' },
  })

  assert.match(pageText, /failed/i)
})

test('the sign-in tab is told when consent is denied', async () => {
  const pageText = await signInThroughBrowser({ callbackParams: { error: 'access_denied' }, expectedError: { code: 'consent-denied' } })
  assert.match(pageText, /failed/i)
})

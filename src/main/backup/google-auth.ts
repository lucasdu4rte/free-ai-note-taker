import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface OAuthCredentials {
  clientId: string
  clientSecret: string
}

export interface OAuthEndpoints {
  auth: string
  token: string
  revoke: string
}

export interface AccessToken {
  accessToken: string
  expiresAt: number
}

export interface GoogleTokens extends AccessToken {
  refreshToken?: string
}

export type GetAccessToken = (options?: { force?: boolean }) => Promise<string>

/** `reconnect` means the refresh token no longer works, so the user has to sign in again. */
export interface AuthError extends Error {
  code?: 'reconnect' | 'sign-in-timeout' | 'consent-denied'
}

export interface SignInOptions {
  credentials: OAuthCredentials
  openBrowser: (url: string) => unknown
  endpoints?: Partial<OAuthEndpoints>
  timeoutMs?: number
  signal?: AbortSignal
}

export interface TokenRefreshOptions {
  credentials: OAuthCredentials
  refreshToken: string
  endpoints?: Partial<OAuthEndpoints>
  now?: () => number
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
  error?: string
}

interface AuthCallback {
  code: string
  respond: (ok: boolean) => Promise<void>
}

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const EXPIRY_MARGIN_MS = 60_000

const DEFAULT_ENDPOINTS: OAuthEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
}

const page = (portuguese: string, english: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Free AI Note Taker</title></head>
<body style="font-family:sans-serif;text-align:center;margin-top:20vh">
<p>${portuguese}</p>
<p>${english}</p>
</body></html>`

const SUCCESS_PAGE = page('Pronto! Você já pode fechar esta aba e voltar ao app.', 'Done! You can close this tab and go back to the app.')
const FAILURE_PAGE = page('Não foi possível entrar com o Google. Volte ao app e tente de novo.', 'Google sign-in failed. Go back to the app and try again.')

function sendPage(res: http.ServerResponse, ok: boolean) {
  return new Promise<void>((resolve) => {
    res.once('close', resolve)
    res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' }).end(ok ? SUCCESS_PAGE : FAILURE_PAGE)
  })
}

export function oauthCredentials({ env = process.env, file }: { env?: NodeJS.ProcessEnv; file?: string } = {}): OAuthCredentials | null {
  const fromEnv = { clientId: env.GOOGLE_OAUTH_CLIENT_ID, clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET }
  if (fromEnv.clientId && fromEnv.clientSecret) return fromEnv as OAuthCredentials
  return readCredentialsFile(file)
}

function readCredentialsFile(file: string | undefined): OAuthCredentials | null {
  if (!file) return null
  try {
    const { clientId, clientSecret } = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<OAuthCredentials>
    return clientId && clientSecret ? { clientId, clientSecret } : null
  } catch {
    return null
  }
}

export function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function authUrl({ clientId, redirectUri, challenge, state, endpoints = {} }: { clientId: string; redirectUri: string; challenge: string; state: string; endpoints?: Partial<OAuthEndpoints> }) {
  const url = new URL({ ...DEFAULT_ENDPOINTS, ...endpoints }.auth)
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: DRIVE_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString()
  return url.toString()
}

async function postToken(tokenEndpoint: string, form: Record<string, string>) {
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  })
  const body = (await response.json().catch(() => ({}))) as TokenResponse
  if (response.ok) return body
  const error: AuthError = new Error(`Google token endpoint returned ${response.status}: ${body.error ?? 'unknown error'}`)
  if (body.error === 'invalid_grant') error.code = 'reconnect'
  throw error
}

function expiryOf(tokens: TokenResponse, now: number) {
  return now + tokens.expires_in * 1000
}

function waitForCallback({ server, state, signal, timeoutMs }: { server: http.Server; state: string; signal: AbortSignal | undefined; timeoutMs: number }) {
  return new Promise<AuthCallback>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('Google sign-in timed out'), { code: 'sign-in-timeout' })), timeoutMs)
    const abort = () => reject(new Error('Google sign-in was cancelled'))
    if (signal?.aborted) abort()
    signal?.addEventListener('abort', abort, { once: true })
    server.on('request', (req, res) => {
      const params = new URL(req.url!, 'http://127.0.0.1').searchParams
      if (!params.has('code') && !params.has('error')) {
        res.writeHead(404).end()
        return
      }
      if (params.get('state') !== state) {
        sendPage(res, false).then(() => reject(new Error('Google sign-in returned an unexpected state')))
        return
      }
      if (params.has('error')) {
        const failure: AuthError = new Error(`Google sign-in failed: ${params.get('error')}`)
        if (params.get('error') === 'access_denied') failure.code = 'consent-denied'
        sendPage(res, false).then(() => reject(failure))
        return
      }
      resolve({ code: params.get('code')!, respond: (ok) => sendPage(res, ok) })
    })
    server.once('close', () => clearTimeout(timer))
  })
}

export async function signIn({ credentials, openBrowser, endpoints = {}, timeoutMs = 300_000, signal }: SignInOptions): Promise<GoogleTokens> {
  const resolved = { ...DEFAULT_ENDPOINTS, ...endpoints }
  const server = http.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const { verifier, challenge } = pkcePair()
    const state = crypto.randomBytes(16).toString('base64url')
    const callback = waitForCallback({ server, state, signal, timeoutMs })
    const url = authUrl({ clientId: credentials.clientId, redirectUri, challenge, state, endpoints: resolved })
    const browserOpened = Promise.resolve(openBrowser(url))
    const { code, respond } = await Promise.race([callback, browserOpened.then(() => callback)])
    const tokens = await postToken(resolved.token, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
    }).catch(async (error: unknown) => {
      await respond(false)
      throw error
    })
    await respond(true)
    return { refreshToken: tokens.refresh_token, accessToken: tokens.access_token, expiresAt: expiryOf(tokens, Date.now()) }
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

export async function refreshAccessToken({ credentials, refreshToken, endpoints = {}, now = Date.now }: TokenRefreshOptions): Promise<AccessToken> {
  const tokens = await postToken({ ...DEFAULT_ENDPOINTS, ...endpoints }.token, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
  })
  return { accessToken: tokens.access_token, expiresAt: expiryOf(tokens, now()) }
}

export async function revokeToken(token: string, endpoints: Partial<OAuthEndpoints> = {}) {
  try {
    await fetch({ ...DEFAULT_ENDPOINTS, ...endpoints }.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    })
  } catch {}
}

export function tokenProvider({ credentials, refreshToken, endpoints, now = Date.now }: TokenRefreshOptions): GetAccessToken {
  let cached: AccessToken | null = null
  return async function getAccessToken({ force = false } = {}) {
    const stillValid = cached && now() < cached.expiresAt - EXPIRY_MARGIN_MS
    if (!force && stillValid) return cached!.accessToken
    cached = await refreshAccessToken({ credentials, refreshToken, endpoints, now })
    return cached.accessToken
  }
}

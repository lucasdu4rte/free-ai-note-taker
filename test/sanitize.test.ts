import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_ERROR_CHARS, REMOVED, REMOVED_EMAIL, REMOVED_REQUEST, errorMessage, errorWithStack, sanitizeLogText } from '../src/main/diagnostics/sanitize.ts'

const OPENAI_KEY = 'sk-proj-Zx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4lP7oI9uY1tR3eW5q'
const ANTHROPIC_KEY = 'sk-ant-api03-Hq3-kV9xT2mB7nC4zL8wP1yR6uE3aS5dF0gH2jK4lP7oI9uY_1tR3eW5qAA'
const GROQ_KEY = 'gsk_8hT2mB7nC4zL8wP1yR6uE3aS5dF0gH2jK4lP7oI9uY1tR3eW5q'
const GEMINI_KEY = 'AIzaSyD-9tSrke72PouQMnMX-a7eZSW0jkFMBWY'
const GOOGLE_ACCESS_TOKEN = 'ya29.a0AfB_byC8mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4lP7oI9uY1tR3eW5q-x_y'
const GOOGLE_REFRESH_TOKEN = '1//0gHq3kV9xT2mBCgYIARAAGBASNwF-L9IrZx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0'
const GOOGLE_CLIENT_SECRET = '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'
const GITHUB_TOKEN = 'ghp_Zx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4'
const UNKNOWN_SERVICE_KEY = '9f8e7d6c5b4a39281706f5e4d3c2b1a0'
const EMAIL = 'ana.souza+reunioes@empresa.com.br'

function assertClean(text: string, secrets: string[]) {
  for (const secret of secrets) assert.equal(text.includes(secret), false, `"${secret}" survived in: ${text}`)
}

test('an OpenAI error that repeats the rejected key loses the key and keeps the explanation', () => {
  const error = `api.openai.com respondeu HTTP 401: Incorrect API key provided: ${OPENAI_KEY}. You can find your API key at https://platform.openai.com/account/api-keys.`

  const logged = sanitizeLogText(error)

  assertClean(logged, [OPENAI_KEY])
  assert.match(logged, /api\.openai\.com respondeu HTTP 401: Incorrect API key provided: \[removed\]/)
  assert.match(logged, /platform\.openai\.com\/account\/api-keys/)
})

test('a key that OpenAI already masked with asterisks is removed too', () => {
  const logged = sanitizeLogText('Incorrect API key provided: sk-proj-********************************W5qA.')

  assert.equal(logged, `Incorrect API key provided: ${REMOVED}`)
})

test('a Gemini error that carries the request URL loses the key in the query string', () => {
  const body = {
    error: {
      code: 400,
      message: 'API key not valid. Please pass a valid API key.',
      status: 'INVALID_ARGUMENT',
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }],
    },
  }
  const error = `GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${GEMINI_KEY} failed: ${JSON.stringify(body)}`

  const logged = sanitizeLogText(error)

  assertClean(logged, [GEMINI_KEY])
  assert.match(logged, /models\?pageSize=1000&key=\[removed\] failed/)
  assert.match(logged, /"reason":"API_KEY_INVALID"/)
  assert.match(logged, /API key not valid/)
})

test('an Anthropic error keeps its type and loses the key sent in a header dump', () => {
  const error = `401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_011CSHoEeqs5C35K2UUqR7Fy"} headers: {"x-api-key":"${ANTHROPIC_KEY}","anthropic-version":"2023-06-01"}`

  const logged = sanitizeLogText(error)

  assertClean(logged, [ANTHROPIC_KEY])
  assert.match(logged, /"type":"authentication_error","message":"invalid x-api-key"/)
  assert.match(logged, /"anthropic-version":"2023-06-01"/)
})

test('a Groq rate-limit answer passes through untouched, model name included', () => {
  const error =
    'api.groq.com respondeu HTTP 429: Rate limit reached for model `meta-llama/llama-4-scout-17b-16e-instruct` in organization `org_01hx` service tier `on_demand` on tokens per minute (TPM): Limit 6000, Used 5200, Requested 1900. Please try again in 11s.'

  assert.equal(sanitizeLogText(error), error)
})

test('model names, meeting ids, versions and file names are not mistaken for keys', () => {
  const lines = [
    'meeting 2026-11-30 14-02-11 clean: started service=anthropic model=claude-haiku-4-5-20251001',
    'meeting 2026-11-30 14-02-11 transcribe: started service=local model=parakeet-v3',
    'gemini-2.5-flash-preview-09-2025: generativelanguage.googleapis.com não respondeu em 30 s.',
    'app started version=0.19.1 os=macOS 15.2.0 arch=arm64 electron=45.0.0 chrome=140.0.7339.41',
    'update: Downloading update from Free-AI-Note-Taker-Setup-0.20.0.exe',
    'model download whisper-turbo failed: Não foi possível baixar https://huggingface.co/csukuangfj/sherpa-onnx-whisper-turbo/resolve/main/turbo-encoder.int8.onnx (HTTP 503)',
    'at processTicksAndRejections (node:internal/process/task_queues:105:5)',
  ]

  for (const line of lines) assert.equal(sanitizeLogText(line), line)
})

test('bearer tokens and authorization headers are removed whatever the service', () => {
  const error = `request failed: POST https://llm.interno.example/v1/chat/completions headers={"Authorization":"Bearer ${GROQ_KEY}","Content-Type":"application/json"} · curl -H "Authorization: Bearer ${UNKNOWN_SERVICE_KEY}"`

  const logged = sanitizeLogText(error)

  assertClean(logged, [GROQ_KEY, UNKNOWN_SERVICE_KEY, 'Bearer gsk'])
  assert.match(logged, /"Content-Type":"application\/json"/)
  assert.match(logged, /llm\.interno\.example\/v1\/chat\/completions/)
})

test('a key from a service the app does not know is removed by its shape alone', () => {
  const logged = sanitizeLogText(`llm.interno.example respondeu HTTP 403: key ${UNKNOWN_SERVICE_KEY} is not allowed to use model llama3`)

  assertClean(logged, [UNKNOWN_SERVICE_KEY])
  assert.match(logged, /is not allowed to use model llama3/)
})

test('a Google sign-in failure loses the tokens, the client secret and the authorization code', () => {
  const error = `oauth2.googleapis.com answered HTTP 400: {"error":"invalid_grant","error_description":"Token has been expired or revoked."} request: client_secret=${GOOGLE_CLIENT_SECRET}&refresh_token=${GOOGLE_REFRESH_TOKEN}&grant_type=refresh_token · {"access_token":"${GOOGLE_ACCESS_TOKEN}","expires_in":3599} · http://127.0.0.1:53124/?state=Hq3kV9&code=4/0AeanS0aZx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4lP7oI9uY&scope=drive.file`

  const logged = sanitizeLogText(error)

  assertClean(logged, [GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, GOOGLE_ACCESS_TOKEN, '4/0AeanS0a', 'Hq3kV9'])
  assert.match(logged, /"error":"invalid_grant","error_description":"Token has been expired or revoked\."/)
  assert.match(logged, /grant_type=refresh_token/)
})

test('a Google Drive error loses the account e-mail', () => {
  const error = `backup.failed: The user ${EMAIL} has exceeded their Drive storage quota. (storageQuotaExceeded)`

  const logged = sanitizeLogText(error)

  assertClean(logged, [EMAIL, 'ana.souza', 'empresa.com.br'])
  assert.equal(logged, `backup.failed: The user ${REMOVED_EMAIL} has exceeded their Drive storage quota. (storageQuotaExceeded)`)
})

test('an update error with the request headers loses the GitHub token and the cookie', () => {
  const error = `Cannot download "https://github.com/lucasdu4rte/free-ai-note-taker/releases/download/v0.20.0/latest.yml", status 403: Forbidden headers: {"authorization":"token ${GITHUB_TOKEN}","set-cookie":"_gh_sess=Zx9mQ2vL7kT4bN8cR1wY6uE3aS5dF0gH2jK4lP7oI9uY%3D%3D; Path=/; HttpOnly","x-github-request-id":"C0FF:1A2B:3C4D"}`

  const logged = sanitizeLogText(error)

  assertClean(logged, [GITHUB_TOKEN, '_gh_sess=Zx9'])
  assert.match(logged, /releases\/download\/v0\.20\.0\/latest\.yml", status 403: Forbidden/)
  assert.match(logged, /"x-github-request-id":"C0FF:1A2B:3C4D"/)
})

test('a base URL with a user and a password keeps only the host', () => {
  const logged = sanitizeLogText('fetch failed: https://lucas:s3nh4-secreta@proxy.empresa.example:8443/v1/chat/completions')

  assertClean(logged, ['lucas:', 's3nh4-secreta'])
  assert.match(logged, /https:\/\/\[removed\]@proxy\.empresa\.example:8443\/v1\/chat\/completions/)
})

test('a signed session token is removed', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFuYSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'

  assertClean(sanitizeLogText(`id token rejected: ${jwt}`), [jwt, 'eyJhbGci'])
})

const TRANSCRIPT = '[00:00] Vamos falar do aumento salarial da Ana antes de ela entrar na chamada.'
const PROMPT = 'Você escreve atas de reunião. A partir da transcrição, escreva em Markdown'

function assertNoRequestEcho(logged: string) {
  assert.equal(logged.includes('aumento salarial'), false, logged)
  assert.equal(logged.includes('atas de reunião'), false, logged)
  assert.ok(logged.endsWith(REMOVED_REQUEST), logged)
}

test('a LiteLLM proxy that answers with the messages it received loses them', () => {
  const error = `litellm.interno.example respondeu HTTP 400: litellm.BadRequestError: OpenAIException - context length exceeded. Received Model Group=gpt-4o-mini. Available Model Group Fallbacks=None. Received Messages=[{'role': 'system', 'content': '${PROMPT}'}, {'role': 'user', 'content': '${TRANSCRIPT}'}]`

  const logged = sanitizeLogText(error)

  assertNoRequestEcho(logged)
  assert.match(logged, /^litellm\.interno\.example respondeu HTTP 400: litellm\.BadRequestError: OpenAIException - context length exceeded\. Received Model Group=gpt-4o-mini/)
})

test('a local server that answers a validation error with the whole request loses the request', () => {
  const body = {
    detail: [
      {
        type: 'missing',
        loc: ['body', 'max_tokens'],
        msg: 'Field required',
        input: {
          model: 'llama3',
          messages: [
            { role: 'system', content: PROMPT },
            { role: 'user', content: TRANSCRIPT },
          ],
        },
      },
    ],
  }
  const error = `localhost:8000 respondeu HTTP 422: ${JSON.stringify(body)}`

  const logged = sanitizeLogText(error)

  assertNoRequestEcho(logged)
  assert.match(logged, /^localhost:8000 respondeu HTTP 422: \{"detail":\[\{"type":"missing","loc":\["body","max_tokens"\],"msg":"Field required",/)
})

test('a server that repeats the request body in its message loses the body and keeps the model', () => {
  const request = {
    model: 'fake-model-1',
    messages: [
      { role: 'system', content: PROMPT },
      { role: 'user', content: TRANSCRIPT },
    ],
  }
  const error = `fake-model-1: 127.0.0.1:51335 respondeu HTTP 400: Bad request. Request was: ${JSON.stringify(request)}`

  const logged = sanitizeLogText(error)

  assertNoRequestEcho(logged)
  assert.match(logged, /Bad request\. Request was: \{"model":"fake-model-1",/)
})

test('an error that only talks about messages or content, without echoing them, is kept whole', () => {
  const errors = [
    'api.anthropic.com respondeu HTTP 400: {"type":"error","error":{"type":"invalid_request_error","message":"messages: text content blocks must be non-empty"}}',
    'api.openai.com respondeu HTTP 400: Invalid content type. Expected input to be a string.',
    'generativelanguage.googleapis.com respondeu HTTP 400: The prompt was blocked by the content filter (reason: SAFETY).',
  ]

  for (const error of errors) assert.equal(sanitizeLogText(error), error)
})

test('a very long answer from a service is cut even when nothing in it looks like a request', () => {
  const error = `proxy.interno.example respondeu HTTP 502: ${'<html><body>Bad gateway while talking upstream</body></html> '.repeat(40)}`

  const logged = sanitizeLogText(error, { maxChars: MAX_ERROR_CHARS })

  assert.match(logged, /^proxy\.interno\.example respondeu HTTP 502: <html>/)
  assert.match(logged, /… \(\+\d+ characters\)$/)
  assert.ok(logged.length < MAX_ERROR_CHARS + 40)
})

test('a short message is not trimmed and a long one says how much was cut', () => {
  assert.equal(sanitizeLogText('recording started', { maxChars: 20 }), 'recording started')
  assert.equal(sanitizeLogText('a'.repeat(30), { maxChars: 20 }), `${'a'.repeat(20)}… (+10 characters)`)
})

test('a key that the trimming would cut in half is removed whole', () => {
  const logged = sanitizeLogText(`${'x '.repeat(10)}${OPENAI_KEY}`, { maxChars: 30 })

  assertClean(logged, ['sk-proj'])
})

test('the home folder, which carries the user name, becomes ~', () => {
  const windows = sanitizeLogText("ENOENT: no such file or directory, open 'C:\\Users\\Ana Souza\\AppData\\Roaming\\Free AI Note Taker\\settings.json'", { homeDir: 'C:\\Users\\Ana Souza' })
  const mac = sanitizeLogText('EACCES: permission denied, mkdir /Users/anasouza/Documents/Free AI Note Taker/2026-11-30 14-02-11', { homeDir: '/Users/anasouza' })

  assert.equal(windows, "ENOENT: no such file or directory, open '~\\AppData\\Roaming\\Free AI Note Taker\\settings.json'")
  assert.equal(mac, 'EACCES: permission denied, mkdir ~/Documents/Free AI Note Taker/2026-11-30 14-02-11')
})

test('sanitizing twice changes nothing more', () => {
  const once = sanitizeLogText(`Authorization: Bearer ${GROQ_KEY} for ${EMAIL} with key=${GEMINI_KEY}`)

  assert.equal(sanitizeLogText(once), once)
})

test('an error is described by its message and by what caused it', () => {
  const offline = new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.groq.com') })

  assert.equal(errorMessage(offline), 'fetch failed (cause: getaddrinfo ENOTFOUND api.groq.com)')
  assert.equal(errorMessage(new Error('plain')), 'plain')
  assert.equal(errorMessage('a thrown string'), 'a thrown string')
  assert.equal(errorMessage(undefined), 'undefined')
})

test('an error with a stack is described with the stack', () => {
  const error = new RangeError('Invalid array length')

  assert.match(errorWithStack(error), /^RangeError: Invalid array length\n\s+at /)
  assert.equal(errorWithStack({ not: 'an error' }), '[object Object]')
})

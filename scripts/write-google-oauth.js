import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out', 'google-oauth.json')
const { GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret } = process.env

if (clientId && clientSecret) {
  fs.writeFileSync(target, JSON.stringify({ clientId, clientSecret }))
  console.log('Google OAuth credentials written to out/google-oauth.json')
} else {
  fs.rmSync(target, { force: true })
  console.warn('GOOGLE_OAUTH_CLIENT_ID/SECRET not set: this build ships with Google Drive backup turned off')
}

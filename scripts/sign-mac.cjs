const { execFileSync } = require('node:child_process')
const path = require('node:path')

const IDENTITY = 'Free AI Note Taker'

const hasIdentity = () => execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' }).includes(`"${IDENTITY}"`)

// electron-builder only signs with identities macOS trusts, which a self-signed certificate is not, so it leaves the
// app ad-hoc signed. An ad-hoc app is identified by its hash, which changes on every build, so macOS asked again for
// the Keychain and the microphone after each update. Signing with the same certificate keeps both granted.
exports.default = async function signMac({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return
  if (!hasIdentity()) {
    console.warn(`No "${IDENTITY}" signing certificate: the app stays ad-hoc signed, so macOS asks for the Keychain and the microphone after each update`)
    return
  }
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`)
  const entitlements = path.join(packager.info.buildResourcesDir, 'entitlements.mac.plist')
  execFileSync('codesign', ['--force', '--deep', '--options', 'runtime', '--timestamp=none', '--entitlements', entitlements, '--sign', IDENTITY, app], { stdio: 'inherit' })
}

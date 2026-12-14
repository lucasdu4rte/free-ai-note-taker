// Compiles src/ to out/ (one tsc run per environment) and copies the files tsc does not emit.
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.join(import.meta.dirname, '..')
const src = path.join(root, 'src')
const out = path.join(root, 'out')
const STATIC_FILE = /\.(html|png|wav)$/

fs.rmSync(out, { recursive: true, force: true })
for (const config of ['tsconfig.node.json', 'tsconfig.web.json']) execSync(`tsc -p ${config}`, { cwd: root, stdio: 'inherit' })
fs.cpSync(src, out, { recursive: true, filter: (file) => fs.statSync(file).isDirectory() || STATIC_FILE.test(file) })

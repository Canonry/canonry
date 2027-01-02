#!/usr/bin/env node

/** Build or reuse the SPA, then copy changed assets into the publishable package. */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyWebAssets } from '../../scripts/web-assets.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(dirname, '../..')
const args = process.argv.slice(2)
if (args.some(arg => arg !== '--force')) throw new Error('Usage: build-web.ts [--force]')

const webRoot = path.join(repoRoot, 'apps/web')
execFileSync(process.execPath, ['--import', 'tsx', 'build.ts', ...args], {
  cwd: webRoot,
  stdio: 'inherit',
})

const count = copyWebAssets(path.join(webRoot, 'dist'), path.join(dirname, 'assets'), {
  cacheFile: path.join(repoRoot, '.tmp/web-build/assets.sha256'),
  force: args.includes('--force'),
})
console.log(`SPA assets ready (${count} references checked)`)

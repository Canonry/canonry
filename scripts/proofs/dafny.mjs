// Pin the official self-contained archives, including the matching Z3 build.
// https://github.com/dafny-lang/dafny/releases/tag/v4.11.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const version = '4.11.0'
const releases = {
  'darwin-arm64': ['arm64-macos-13', 'c90c75e7d5db9c6ccbb7127840dfe43f0ac938b039a7ebed146d8ead383a572f'],
  'darwin-x64': ['x64-macos-13', '5fc0de946c5b2fad33f16bd22a5b06f4fd0dfa7f6d770284237e3f1f3ca9f73d'],
  'linux-x64': ['x64-ubuntu-22.04', 'a46a9ff7cdd720f7955854c78e95df13f4cfe6b80691b05f8654fe19e8267179'],
  'win32-x64': ['x64-windows-2022', '3653f05a111ca21e234709ea7b25ce96083fd6c6f10484256ba54110dbc0654d'],
}

export function dafny() {
  if (process.env.DAFNY_PATH) {
    const binary = resolve(process.env.DAFNY_PATH)
    assert.equal(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim().split('+')[0], version, 'DAFNY_PATH must point to Dafny ' + version)
    return binary
  }

  const platform = process.platform + '-' + process.arch
  const release = releases[platform]
  assert.ok(release, 'Set DAFNY_PATH to the Dafny ' + version + ' executable on ' + platform)
  const [target, digest] = release
  const cache = fileURLToPath(new URL('../../node_modules/.cache/', import.meta.url))
  const name = 'dafny-' + version + '-' + target
  const directory = join(cache, name)
  const binary = join(directory, process.platform === 'win32' ? 'dafny.exe' : 'dafny')
  if (existsSync(binary)) return binary

  mkdirSync(cache, { recursive: true })
  const staging = mkdtempSync(join(cache, 'dafny-install-'))
  try {
    const zip = join(staging, name + '.zip')
    const url = 'https://github.com/dafny-lang/dafny/releases/download/v' + version + '/' + name + '.zip'
    console.log('[prove] Installing ' + name)
    execFileSync('curl', ['--proto', '=https', '-fsSL', '--retry', '2', '--max-time', '120', '-o', zip, url])
    assert.equal(createHash('sha256').update(readFileSync(zip)).digest('hex'), digest, 'Dafny archive checksum mismatch')
    if (process.platform === 'win32') execFileSync('tar', ['-xf', zip, '-C', staging])
    else execFileSync('unzip', ['-q', zip, '-d', staging])
    try {
      renameSync(join(staging, 'dafny'), directory)
    } catch (error) {
      if (!existsSync(binary)) throw error // A concurrent install may have completed first.
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return binary
}

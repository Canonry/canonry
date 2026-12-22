// Pin the official self-contained archives, including the matching Z3 build.
// https://github.com/dafny-lang/dafny/releases/tag/v4.11.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const version = '4.11.0'
const releases = {
  'darwin-arm64': ['arm64-macos-13', 'c90c75e7d5db9c6ccbb7127840dfe43f0ac938b039a7ebed146d8ead383a572f'],
  'darwin-x64': ['x64-macos-13', '5fc0de946c5b2fad33f16bd22a5b06f4fd0dfa7f6d770284237e3f1f3ca9f73d'],
  'linux-x64': ['x64-ubuntu-22.04', 'a46a9ff7cdd720f7955854c78e95df13f4cfe6b80691b05f8654fe19e8267179'],
  'win32-x64': ['x64-windows-2022', '3653f05a111ca21e234709ea7b25ce96083fd6c6f10484256ba54110dbc0654d'],
}

// Node unpacks the archive itself: many Linux machines have no `unzip`, and GNU tar
// cannot read a zip. The checksum pins its shape: deflated files with a Unix mode.
function unpack(zip, folder) {
  const end = zip.lastIndexOf('PK\x05\x06')
  let entry = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const nameEnd = entry + 46 + zip.readUInt16LE(entry + 28)
    const name = zip.toString('utf8', entry + 46, nameEnd)
    const local = zip.readUInt32LE(entry + 42)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const content = zip.subarray(start, start + zip.readUInt32LE(entry + 20))
    const file = join(folder, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, inflateRawSync(content), { mode: zip.readUInt16LE(entry + 40) & 0o777 })
    entry = nameEnd + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32)
  }
}

// One copy per user, shared by every worktree. Tests replace HOME, so homedir() would install it again.
// A container or sandbox can lack an account or a writable home: there, this checkout keeps its own copy.
export function cacheFor(installed, env = process.env, home = () => userInfo().homedir) {
  try {
    const cache = join(env.XDG_CACHE_HOME || env.LOCALAPPDATA
      || join(home(), process.platform === 'win32' ? 'AppData/Local' : '.cache'), 'canonry')
    if (!existsSync(join(cache, installed))) {
      mkdirSync(cache, { recursive: true })
      rmdirSync(mkdtempSync(join(cache, 'dafny-install-'))) // Only a real write shows that it takes one.
    }
    return cache
  } catch {
    return fileURLToPath(new URL('../../node_modules/.cache', import.meta.url))
  }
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
  const name = 'dafny-' + version + '-' + target
  const installed = join(name, process.platform === 'win32' ? 'dafny.exe' : 'dafny')
  const cache = cacheFor(installed)
  const directory = join(cache, name)
  const binary = join(cache, installed)
  if (existsSync(binary)) return binary

  mkdirSync(cache, { recursive: true })
  const staging = mkdtempSync(join(cache, 'dafny-install-'))
  try {
    const zip = join(staging, name + '.zip')
    const url = 'https://github.com/dafny-lang/dafny/releases/download/v' + version + '/' + name + '.zip'
    console.log('[prove] Installing ' + name + ' in ' + cache)
    execFileSync('curl', ['--proto', '=https', '-fsSL', '--retry', '2', '--max-time', '120', '-o', zip, url])
    const archive = readFileSync(zip)
    assert.equal(createHash('sha256').update(archive).digest('hex'), digest, 'Dafny archive checksum mismatch')
    unpack(archive, staging)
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

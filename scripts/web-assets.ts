import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { fingerprint, snapshotDirectory, syncDirectory } from './artifact-cache.js'

const preserve = ['agent-workspace']

function assetSignature(source: Record<string, string>, output: string): string {
  return fingerprint([import.meta.filename, path.join(import.meta.dirname, 'artifact-cache.ts')], {
    source, assets: snapshotDirectory(output, preserve),
    versions: process.versions, platform: process.platform, arch: process.arch,
  })
}

function precompressAssets(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) precompressAssets(file)
    else if (entry.isFile() && /\.(?:js|css)$/.test(entry.name)) {
      const source = fs.readFileSync(file)
      for (const [extension, compress] of [
        ['.br', () => brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })],
        ['.gz', () => gzipSync(source, { level: 6 })],
      ] as const) {
        const compressed = source.length >= 1024 && compress()
        if (compressed && compressed.length < source.length) fs.writeFileSync(file + extension, compressed)
        else fs.rmSync(file + extension, { force: true })
      }
    }
  }
}

export function copyWebAssets(webDistDir: string, assetsDir: string, cache?: { cacheFile: string; force?: boolean }): number {
  const html = fs.readFileSync(path.join(webDistDir, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map(match => match[1]!)
  const missing = refs.filter(ref => !fs.existsSync(path.join(webDistDir, ref)))
  if (missing.length > 0) throw new Error(`Web build references missing assets: ${missing.join(', ')}`)
  if (cache && !cache.force) {
    let saved: string | undefined
    try {
      saved = fs.readFileSync(cache.cacheFile, 'utf8')
    } catch {
      // A missing or unreadable stamp requires fresh encodings.
    }
    if (saved && saved === assetSignature(snapshotDirectory(webDistDir, preserve), assetsDir)) return refs.length
  }
  // Stage encodings outside Vite's output so its artifact cache remains valid.
  const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-web-assets-'))
  try {
    syncDirectory(webDistDir, staged, preserve)
    // Bind the stamp to exactly the bytes we encoded, even during another build.
    const source = cache && snapshotDirectory(staged)
    precompressAssets(staged)
    syncDirectory(staged, assetsDir, preserve)
    if (cache && source) {
      fs.mkdirSync(path.dirname(cache.cacheFile), { recursive: true })
      const temporary = `${cache.cacheFile}.${randomUUID()}.tmp`
      fs.writeFileSync(temporary, assetSignature(source, staged))
      fs.renameSync(temporary, cache.cacheFile)
    }
  } finally {
    fs.rmSync(staged, { recursive: true, force: true })
  }
  return refs.length
}

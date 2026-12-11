import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import { syncDirectory } from './artifact-cache.js'

function precompressAssets(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) precompressAssets(file)
    else if (entry.isFile() && /\.(?:js|css)$/.test(entry.name)) {
      const source = fs.readFileSync(file)
      for (const [extension, compressed] of [
        ['.br', brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })],
        ['.gz', gzipSync(source, { level: 6 })],
      ] as const) {
        if (source.length >= 1024 && compressed.length < source.length) fs.writeFileSync(file + extension, compressed)
        else fs.rmSync(file + extension, { force: true })
      }
    }
  }
}

export function copyWebAssets(webDistDir: string, assetsDir: string): number {
  const html = fs.readFileSync(path.join(webDistDir, 'index.html'), 'utf8')
  const refs = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map(match => match[1]!)
  const missing = refs.filter(ref => !fs.existsSync(path.join(webDistDir, ref)))
  if (missing.length > 0) throw new Error(`Web build references missing assets: ${missing.join(', ')}`)
  // Stage encodings outside Vite's output so its artifact cache remains valid.
  const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-web-assets-'))
  try {
    syncDirectory(webDistDir, staged, ['agent-workspace'])
    precompressAssets(staged)
    syncDirectory(staged, assetsDir, ['agent-workspace'])
  } finally {
    fs.rmSync(staged, { recursive: true, force: true })
  }
  return refs.length
}

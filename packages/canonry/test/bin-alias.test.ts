import { describe, it, expect, onTestFinished } from 'vitest'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const _require = createRequire(import.meta.url)
const pkg = _require('../package.json') as { version: string; bin: Record<string, string> }

describe('cnry bin alias', () => {
  it('exposes both canonry and cnry pointing at the same CLI shim', () => {
    expect(pkg.bin.canonry).toBe('./bin/canonry.mjs')
    expect(pkg.bin.cnry).toBe('./bin/canonry.mjs')
    // cnry is an alias, not a separate entrypoint — it must resolve to the same shim.
    expect(pkg.bin.cnry).toBe(pkg.bin.canonry)
  })

  it('reports the installed version without loading any command modules', () => {
    const root = mkdtempSync(join(tmpdir(), 'canonry-version-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, 'bin'))
    for (const file of ['package.json', pkg.bin.canonry!]) {
      copyFileSync(join(import.meta.dirname, '..', file), join(root, file))
    }
    for (const flag of ['-v', '--version']) {
      const result = spawnSync(process.execPath, [join(root, pkg.bin.canonry!), flag], {
        encoding: 'utf8', env: { ...process.env, CANONRY_FORMAT: undefined },
      })
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toBe(pkg.version + '\n')
      expect(result.stderr).toBe('')
    }
  })

  it('leaves the canonry-mcp bin under its full name', () => {
    expect(pkg.bin['canonry-mcp']).toBe('./bin/canonry-mcp.mjs')
    expect(pkg.bin['cnry-mcp']).toBeUndefined()
  })
})

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, onTestFinished, test } from 'vitest'

test('the declaration build rejects type errors and private dependencies with no emitted entry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-public-types-'))
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.resolve(import.meta.dirname, '../../..')
  const cwd = path.join(root, 'packages/canonry')
  const config = path.join(root, 'packages/config/src')
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true })
  fs.mkdirSync(config, { recursive: true })
  for (const file of ['tsconfig.base.json', 'packages/config/package.json', 'packages/canonry/package.json',
    'packages/canonry/tsconfig.json', 'packages/canonry/scripts']) {
    fs.cpSync(path.join(repo, file), path.join(root, file), { recursive: true })
  }
  for (const dir of ['scripts', 'node_modules', 'packages/canonry/node_modules']) {
    fs.symlinkSync(path.join(repo, dir), path.join(root, dir), 'junction')
  }
  fs.writeFileSync(path.join(cwd, 'src/index.ts'), `
    import type { ServerConfig } from '@canonry/canonry-config'
    export function loadConfig(): ServerConfig { return { port: 4100 } }
  `)
  const build = () => spawnSync(process.execPath, ['scripts/build-types.mjs'], { cwd, encoding: 'utf8' })
  const output = path.join(cwd, 'dist/index.d.ts')
  const entry = path.join(config, 'index.ts')
  const valid = 'export interface ServerConfig { port: number }'
  fs.writeFileSync(entry, 'export interface ServerConfig { port: string }')
  const invalid = build()
  expect(invalid.stdout).toContain('error TS2322')
  expect(invalid.status).toBe(1)
  expect(fs.existsSync(output)).toBe(false)

  // A declaration-only dependency can pass the checker but would leave an
  // unresolvable private import in the published package.
  fs.unlinkSync(entry)
  fs.writeFileSync(path.join(config, 'index.d.ts'), valid)
  const project = path.join(cwd, 'scripts/tsconfig.dts.json')
  const original = fs.readFileSync(project, 'utf8')
  const options = JSON.parse(original)
  options.compilerOptions.paths['@canonry/canonry-config'] = ['../../config/src/index.d.ts']
  fs.writeFileSync(project, JSON.stringify(options))
  const missing = build()
  expect(missing.stderr).toContain('Missing private declaration for @canonry/canonry-config')
  expect(missing.status).toBe(1)
  expect(fs.existsSync(output)).toBe(false)

  fs.unlinkSync(path.join(config, 'index.d.ts'))
  fs.writeFileSync(project, original)
  fs.writeFileSync(entry, valid)
  const checked = build()
  expect(checked.status, checked.stdout + checked.stderr).toBe(0)
  fs.writeFileSync(path.join(cwd, 'consumer.ts'), `
    import { loadConfig } from './dist/index.js'
    loadConfig().port.toFixed()
    // @ts-expect-error A missing declaration can widen the port to any.
    loadConfig().port.toUpperCase()
  `)
  execFileSync(process.execPath, ['../../scripts/typecheck.mjs', '--ignoreConfig', '--noEmit',
    '--module', 'nodenext', '--strict', '--skipLibCheck', 'consumer.ts'], { cwd })
}, 30_000)

test('npm pack rejects a JS-only build until the public declaration is present', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-prepack-'))
  onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }))
  for (const entry of ['package.json', 'bin', 'scripts']) {
    fs.cpSync(path.resolve(import.meta.dirname, '..', entry), path.join(cwd, entry), { recursive: true })
  }
  fs.mkdirSync(path.join(cwd, 'dist'))
  fs.writeFileSync(path.join(cwd, 'dist/index.js'), 'export function loadConfig() { return {} }')
  for (const file of ['cli.js', 'mcp.js']) {
    fs.writeFileSync(path.join(cwd, 'dist', file), 'export async function main() {}')
  }
  const pack = () => spawnSync('npm', ['pack', '--offline', '--ignore-scripts=false', '--foreground-scripts'], { cwd, encoding: 'utf8' })
  const rejected = pack()
  expect(rejected.status).toBe(1)
  expect(rejected.stderr).toContain('INCOMPLETE_PACKAGE: ./dist/index.d.ts')
  expect(fs.globSync('*.tgz', { cwd })).toEqual([])

  fs.writeFileSync(path.join(cwd, 'dist/index.d.ts'), 'export declare function loadConfig(): object')
  const missingWorker = pack()
  expect(missingWorker.status).toBe(1)
  expect(missingWorker.stderr).toContain('INCOMPLETE_PACKAGE: ./dist/visibility-report-worker.js')
  fs.writeFileSync(path.join(cwd, 'dist/visibility-report-worker.js'), 'export {}')
  const packed = pack()
  expect(packed.status, packed.stderr).toBe(0)
  const [archive] = fs.globSync('*.tgz', { cwd })
  expect(execFileSync('tar', ['-tzf', archive], { cwd, encoding: 'utf8' }).split('\n'))
    .toEqual(expect.arrayContaining(['package/dist/index.d.ts', 'package/dist/visibility-report-worker.js']))
})

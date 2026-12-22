import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { parse as parseYaml } from 'yaml'

const repoRoot = path.resolve(import.meta.dirname, '..')
const dispatcher = path.join(repoRoot, 'scripts/typecheck.mjs')

function typecheck(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [dispatcher, ...args], { cwd, encoding: 'utf8' })
}

function workspaceArgs(command: string) {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
  const [node, launcher, ...args] = scripts[command].split(/\s+/)
  expect([node, path.resolve(repoRoot, launcher)]).toEqual(['node', dispatcher])
  return args
}

test('focused package checks use the workspace compiler', () => {
  const web = path.join(repoRoot, 'apps/web')
  const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'node_modules/typescript/package.json'), 'utf8'))
  expect(typecheck(web, '--version').stdout.trim()).toBe(`Version ${version}`)
})

test('workspace checks reuse unchanged contracts and reject missing or mismatched declarations', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-typecheck-'))
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
  const compilerOptions = { strict: true, types: [], module: 'nodenext', target: 'es2022', incremental: true, skipLibCheck: true }
  function project(dir: string, source: string, config = 'tsconfig.json') {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.writeFileSync(path.join(root, dir, config), JSON.stringify({ compilerOptions, files: ['index.ts'] }))
    fs.writeFileSync(path.join(root, dir, 'index.ts'), source)
  }
  for (const dir of ['scripts', 'test', 'test-setup']) project(dir, 'export {}')
  // Exercise the real package export, including resolution through a workspace link.
  const contracts = path.join(root, 'packages/contracts')
  fs.mkdirSync(path.join(contracts, 'src'), { recursive: true })
  for (const file of ['package.json', 'tsconfig.json']) {
    fs.copyFileSync(path.join(repoRoot, 'packages/contracts', file), path.join(contracts, file))
  }
  fs.writeFileSync(path.join(root, 'tsconfig.base.json'), JSON.stringify({ compilerOptions }))
  fs.mkdirSync(path.join(root, 'node_modules/@canonry'), { recursive: true })
  fs.symlinkSync(contracts, path.join(root, 'node_modules/@canonry/canonry-contracts'), 'junction')
  fs.writeFileSync(path.join(contracts, 'src/index.ts'), "export { count } from './counts.js'")
  const source = path.join(contracts, 'src/counts.ts')
  fs.writeFileSync(source, 'export const count: number = 1')
  const consumer = "import { count } from '@canonry/canonry-contracts'\nexport const total: number = count"
  project('apps/web', consumer)
  project('packages/sdk', consumer, 'tsconfig.test.json')

  const build = () => typecheck(root, ...workspaceArgs('typecheck'), '--pretty', 'false', '--verbose')
  const focused = () => typecheck(path.join(root, 'apps/web'), '--noEmit', '--pretty', 'false', '-p', 'tsconfig.json')
  expect(focused().status).toBe(0)
  const initial = build()
  expect(initial.status, initial.stdout + initial.stderr).toBe(0)
  expect(fs.existsSync(path.join(root, 'apps/web/index.js'))).toBe(false)
  expect(fs.existsSync(path.join(contracts, 'src/counts.js'))).toBe(false)

  fs.writeFileSync(source, 'export const count: number = 2')
  const internal = build()
  expect(internal.status, internal.stdout + internal.stderr).toBe(0)
  const rebuilt = internal.stdout.replaceAll('\\', '/').split('\n').filter(line => line.includes('Building project'))
  expect(rebuilt).toEqual([expect.stringContaining('packages/contracts/')])

  const declaration = path.join(contracts, '.tmp/typecheck/types/counts.d.ts')
  fs.unlinkSync(declaration)
  expect(build().status).toBe(0)
  expect(fs.existsSync(declaration)).toBe(true)

  // Orphaned declarations must be purged on cache mismatch or missing buildinfo.
  const orphan = path.join(contracts, '.tmp/typecheck/types/obsolete.d.ts')
  fs.writeFileSync(orphan, 'export declare const stale: string')
  expect(build().status).toBe(0)
  expect(fs.existsSync(orphan)).toBe(false)
  fs.unlinkSync(path.join(contracts, '.tmp/typecheck/tsconfig.tsbuildinfo'))
  fs.writeFileSync(orphan, 'export declare const stale: string')
  expect(build().status).toBe(0)
  expect(fs.existsSync(orphan)).toBe(false)

  fs.writeFileSync(source, "export const count = 'one'")
  // A focused check must see the edit before the workspace refreshes its declarations.
  const direct = focused()
  expect(direct.stdout).toContain('index.ts(2,14): error TS2322')
  expect(direct.status).toBe(2)
  const result = build()
  expect(result.status).toBe(2)
  for (const dir of ['apps/web', 'packages/sdk']) {
    expect(result.stdout.replaceAll('\\', '/')).toContain(`${dir}/index.ts(2,14): error TS2322`)
  }
  fs.writeFileSync(source, 'export const count: number = 3')
  expect(build().status).toBe(0)

  // Restored output can be older than build info. Interrupted writes can be newer.
  const webSource = path.join(root, 'apps/web/index.ts')
  const invalid = consumer.replace('total: number', 'total: string')
  for (const stamp of [new Date(0), new Date(Date.now() + 2_000)]) {
    fs.writeFileSync(declaration, 'export declare const count: any')
    fs.utimesSync(declaration, stamp, stamp)
    fs.writeFileSync(webSource, invalid)
    const stale = build()
    expect(stale.stdout.replaceAll('\\', '/')).toContain('apps/web/index.ts(2,14): error TS2322')
    expect(stale.status).toBe(2)
    // Restore a valid build before the next independent cache corruption.
    fs.writeFileSync(webSource, consumer)
    expect(build().status).toBe(0)
  }

  // Source verification must diagnose the consumer even with a poisoned cache,
  // without refreshing it or leaving a JS bundle next to the original source.
  fs.writeFileSync(declaration, 'export declare const count: any')
  fs.writeFileSync(webSource, invalid)
  const verify = () => typecheck(root, ...workspaceArgs('typecheck:source'), '--pretty', 'false', '--verbose')
  const fromSource = verify()
  // Simulate a live watcher holding the workspace cache.
  const active = path.join(contracts, '.tmp/typecheck', `${process.pid}.active`)
  fs.writeFileSync(active, '')
  for (const check of [fromSource, build()]) {
    expect(check.stdout.replaceAll('\\', '/')).toContain('apps/web/index.ts(2,14): error TS2322')
    expect(check.status).toBe(2)
  }
  expect(fs.readFileSync(declaration, 'utf8')).toBe('export declare const count: any')
  expect(fs.existsSync(path.join(root, 'apps/web/index.js'))).toBe(false)
  fs.unlinkSync(active)
  fs.writeFileSync(webSource, consumer)
  expect(build().status).toBe(0)
  expect(fs.readFileSync(declaration, 'utf8')).not.toContain('count: any')

  // Even a fully warm source check must rebuild an unchanged consumer.
  expect(verify().status).toBe(0)
  const repeated = verify()
  expect(repeated.status).toBe(0)
  expect(repeated.stdout.replaceAll('\\', '/')).toContain("Building project 'apps/web/tsconfig.json'")
})

test.each(['typecheck', 'typecheck:source'])('%s covers every project checked through the package scripts', command => {
  const workspace = parseYaml(fs.readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  const manifests = fs.globSync(workspace.packages.map(glob => `${glob}/package.json`), { cwd: repoRoot })
  const build = typecheck(repoRoot, ...workspaceArgs(command), '--dry', '--verbose')
  expect(build.status, build.stdout + build.stderr).toBe(0)
  const plan = build.stdout.replaceAll('\\', '/').replaceAll('/.tmp/typecheck/', '/')
  for (const dir of ['scripts', 'test', 'test-setup']) expect(plan).toContain(`${dir}/tsconfig.json`)
  expect(manifests.map(file => file.replaceAll('\\', '/'))).toEqual(expect.arrayContaining(['apps/web/package.json', 'packages/canonry/package.json']))
  for (const file of manifests) {
    const dir = path.dirname(file)
    const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8')) as { scripts?: { typecheck?: string } }
    const script = scripts?.typecheck
    if ((!script || script === 'true') && !fs.existsSync(path.join(repoRoot, dir, 'tsconfig.json'))) continue
    if (!script) throw new Error(`Missing typecheck script in ${file}`)
    expect(script, `${dir}: call scripts/typecheck.mjs instead of tsc`).not.toMatch(/(^|[\s&;|])tsc(\s|$)/)
    expect(script).toContain('typecheck.mjs')
    for (const [, config] of script.matchAll(/(?:-p|--project) (\S+)/g)) {
      expect(plan).toContain(path.join(dir, config).replaceAll('\\', '/'))
    }
    for (const [, target] of script.matchAll(/node (\S*typecheck\.mjs)/g)) {
      expect(path.resolve(repoRoot, dir, target), `${dir}: typecheck script path`).toBe(dispatcher)
    }
  }
})

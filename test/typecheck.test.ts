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

test('package checks use the root compiler even where the legacy API is installed', () => {
  const web = path.join(repoRoot, 'apps/web')
  const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'node_modules/typescript/package.json'), 'utf8'))
  expect(typecheck(web, '--version').stdout.trim()).toBe(`Version ${version}`)
})

test('workspace builds recheck unchanged consumers and secondary configs after a shared type changes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-typecheck-'))
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
  const compilerOptions = { strict: true, types: [], module: 'nodenext', target: 'es2022', incremental: true }
  function project(dir: string, source: string, config = 'tsconfig.json') {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
    fs.writeFileSync(path.join(root, dir, config), JSON.stringify({ compilerOptions, files: ['index.ts'] }))
    fs.writeFileSync(path.join(root, dir, 'index.ts'), source)
  }
  for (const dir of ['scripts', 'test', 'test-setup']) project(dir, 'export {}')
  project('packages/contracts', 'export const count = 1')
  const consumer = "import { count } from '../../packages/contracts/index.js'\nexport const total: number = count"
  project('apps/web', consumer)
  project('packages/sdk', consumer, 'tsconfig.test.json')

  const build = () => typecheck(root, '--workspace', '--pretty', 'false')
  const initial = build()
  expect(initial.status, initial.stdout + initial.stderr).toBe(0)
  expect(fs.existsSync(path.join(root, 'apps/web/index.js'))).toBe(false)
  fs.writeFileSync(path.join(root, 'packages/contracts/index.ts'), "export const count = 'one'")
  const result = build()
  expect(result.status).toBe(2)
  for (const dir of ['apps/web', 'packages/sdk']) {
    expect(result.stdout.replaceAll('\\', '/')).toContain(`${dir}/index.ts(2,14): error TS2322`)
  }
  const focused = typecheck(path.join(root, 'apps/web'), '--noEmit', '--pretty', 'false', '-p', 'tsconfig.json')
  expect(focused.stdout).toContain('index.ts(2,14): error TS2322')
  expect(focused.status).toBe(2)

  fs.writeFileSync(path.join(root, 'packages/contracts/index.ts'), 'export const count = 2')
  expect(build().status).toBe(0)
})

test('the native build covers every project checked through the package scripts', () => {
  const workspace = parseYaml(fs.readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  const manifests = fs.globSync(workspace.packages.map(glob => `${glob}/package.json`), { cwd: repoRoot })
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts: { typecheck: string } }
  const [node, launcher, ...args] = scripts.typecheck.split(/\s+/)
  expect([node, path.resolve(repoRoot, launcher)]).toEqual(['node', dispatcher])
  const build = typecheck(repoRoot, ...args, '--dry', '--verbose')
  expect(build.status, build.stdout + build.stderr).toBe(0)
  const plan = build.stdout.replaceAll('\\', '/')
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

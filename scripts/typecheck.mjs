#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import typescript from 'typescript/package.json' with { type: 'json' }

const compiler = new URL(typescript.bin.tsc, import.meta.resolve('typescript/package.json'))
const contracts = join('packages', 'contracts', 'tsconfig.json')
const cache = join('.tmp', 'typecheck')
const contractsCache = join(dirname(contracts), cache)

function writeChanged(file, contents) {
  if (existsSync(file) && readFileSync(file, 'utf8') === contents) return
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}`
  writeFileSync(temp, contents)
  renameSync(temp, file)
}

// Only the workspace build consumes declarations. Focused checks, editors and
// bundlers always see source, even after an interrupted or stale build.
function workspaceConfig(project) {
  const dir = join(dirname(project), cache)
  const file = join(dir, basename(project))
  const overrides = project === contracts ? {
    compilerOptions: {
      composite: true, emitDeclarationOnly: true, outDir: './types',
      tsBuildInfoFile: './tsconfig.tsbuildinfo',
    },
  } : {
    compilerOptions: { noEmit: true, customConditions: ['canonry-typecheck'] },
    references: [{ path: relative(dir, contractsCache).replaceAll('\\', '/') }],
  }
  writeChanged(file, JSON.stringify({ extends: `../../${basename(project)}`, ...overrides }))
  return file
}

// A second invocation can check source independently while a build or watcher
// owns the declarations. A crashed process must not block future builds.
function anotherBuildActive() {
  for (const file of globSync('*.active', { cwd: contractsCache })) {
    const pid = Number.parseInt(file, 10)
    if (!Number.isInteger(pid) || pid === process.pid || pid <= 0) continue
    try {
      process.kill(pid, 0)
      return true
    } catch (err) {
      if (err.code !== 'ESRCH') return true
      rmSync(join(contractsCache, file), { force: true })
    }
  }
  return false
}

async function workspaceBuild(projects, args) {
  const { fingerprint } = await import('./artifact-cache.ts')
  const active = join(contractsCache, `${process.pid}.active`)
  mkdirSync(contractsCache, { recursive: true })
  writeFileSync(active, '')
  try {
    if (anotherBuildActive()) return runCompiler([...args, '--force', '--noEmit', ...projects])

    // Build mode trusts .tsbuildinfo even if declarations have been replaced.
    // Bind the exact emitted tree to the producer state after successful builds,
    // and wipe orphaned declarations whenever the cache is missing or invalid.
    const state = join(contractsCache, 'tsconfig.tsbuildinfo')
    const types = join(contractsCache, 'types')
    const stamp = join(contractsCache, 'declarations.sha256')
    const digest = () => fingerprint([state, types])
    const cacheValid = existsSync(state) && existsSync(stamp) && readFileSync(stamp, 'utf8') === digest()
    if (!cacheValid) {
      rmSync(state, { force: true })
      rmSync(types, { recursive: true, force: true })
    }
    const status = runCompiler([...args, ...projects.map(workspaceConfig)])
    if (status === 0 && existsSync(state)) writeChanged(stamp, digest())
    return status
  } finally {
    rmSync(active, { force: true })
  }
}

function runCompiler(args) {
  const result = spawnSync(process.execPath, [fileURLToPath(compiler), ...args], { stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}

const [mode, ...flags] = process.argv.slice(2)
if (mode === '--workspace' || mode === '--source') {
  const projects = globSync(['apps/*/tsconfig*.json', 'packages/*/tsconfig*.json']).sort()
  for (const dir of ['scripts', 'test', 'test-setup']) projects.push(join(dir, 'tsconfig.json'))
  // Limit concurrent projects and use one checker per project to bound peak memory.
  const memory = process.constrainedMemory() || totalmem()
  const builders = Math.max(1, Math.min(4, availableParallelism(), Math.floor(memory / (2 * 1024 ** 3))))
  const args = ['--build', '--builders', String(builders), '--checkers', '1', ...flags]
  if (mode === '--workspace' && !flags.includes('--dry')) {
    process.exitCode = await workspaceBuild(projects, args)
  } else {
    // Only cache writers need the parent process to outlive the compiler.
    const targets = mode === '--source' ? ['--force', '--noEmit', ...projects] : projects.map(workspaceConfig)
    process.argv.splice(2, process.argv.length - 2, ...args, ...targets)
    await import(compiler.href)
  }
} else {
  await import(compiler.href)
}

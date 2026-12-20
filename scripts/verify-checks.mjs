// Drift checks only read the workspace. Source typechecking uses --noEmit
// and bypasses the declaration cache. Keep Vitest's worker pool to itself.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { enforceBudget } from './test-budget.mjs'

const memory = process.constrainedMemory() || totalmem()
const parallel = availableParallelism() >= 8 && memory >= 24 * 1024 ** 3
const stages = [
  ['gen:check', 'plugin:check', 'typecheck'],
  ['typecheck:source', 'lint', 'prove'],
]

function check(name, env = process.env) {
  return new Promise(resolve => {
    const start = performance.now()
    const child = spawn('pnpm', ['run', name], { env, stdio: 'inherit', shell: process.platform === 'win32' })
    child.on('error', error => console.error(error.message))
    child.once('close', (code, signal) => {
      const seconds = ((performance.now() - start) / 1000).toFixed(2)
      console.log(`[verify] ${name} ${seconds}s ${code === 0 ? 'passed' : 'failed'}${signal ? ` (${signal})` : ''}`)
      resolve(code === 0)
    })
  })
}

for (const stage of parallel ? stages : stages.flat().map(name => [name])) {
  const results = await Promise.all(stage.map(name => check(name)))
  if (!results.every(Boolean)) {
    process.exitCode = 1
    break
  }
}

// A private report path prevents a stale or concurrent run from passing this gate.
if (!process.exitCode) {
  const dir = mkdtempSync(join(tmpdir(), 'canonry-verify-'))
  try {
    const report = join(dir, 'test-budget-report.json')
    if (await check('test', { ...process.env, CANONRY_TEST_BUDGET_REPORT: report })) {
      enforceBudget([JSON.parse(readFileSync(report, 'utf8'))])
    } else {
      process.exitCode = 1
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

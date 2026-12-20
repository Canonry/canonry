// Drift checks only read the workspace. Source typechecking uses --noEmit
// and bypasses the declaration cache. Keep Vitest's worker pool to itself.
import { spawn } from 'node:child_process'
import { availableParallelism, totalmem } from 'node:os'

const memory = process.constrainedMemory() || totalmem()
const parallel = availableParallelism() >= 8 && memory >= 24 * 1024 ** 3
const stages = [
  ['gen:check', 'plugin:check', 'typecheck'],
  ['typecheck:source', 'lint'],
]

function check(name) {
  return new Promise(resolve => {
    const start = performance.now()
    const child = spawn('pnpm', ['run', name], { stdio: 'inherit', shell: process.platform === 'win32' })
    child.on('error', error => console.error(error.message))
    child.once('close', (code, signal) => {
      const seconds = ((performance.now() - start) / 1000).toFixed(2)
      console.log(`[verify] ${name} ${seconds}s ${code === 0 ? 'passed' : 'failed'}${signal ? ` (${signal})` : ''}`)
      resolve(code === 0)
    })
  })
}

for (const stage of parallel ? stages : stages.flat().map(name => [name])) {
  const results = await Promise.all(stage.map(check))
  if (!results.every(Boolean)) {
    process.exitCode = 1
    break
  }
}

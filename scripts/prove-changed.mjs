// The second half of `pnpm check`: run the proofs when an uncommitted change can
// affect them. Lint and tests alone can pass on a broken proved rule.
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('..', import.meta.url))
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean)
const diff = (...args) => git('diff', '--name-only', '--no-renames', '-z', ...args, '--')
// Deleted files count: removing a proved function must fail too.
const unstaged = diff()
const staged = diff('--cached')
const changed = [...unstaged, ...staged, ...git('ls-files', '--others', '--exclude-standard', '-z')]

// The proof code, the reviewed count, the translator version, and contracts, which hold the shared constants.
const isInput = file => /^(?:scripts\/prove|scripts\/proofs\/|test-setup\/test-budget\.json$|pnpm-lock\.yaml$|packages\/contracts\/src\/)/.test(file)

async function affected() {
  const inputs = changed.filter(isInput)
  // Load the registry only for source changes, so documentation checks need no dependencies.
  if (inputs.length || !changed.some(file => /^(?:packages|apps)\/[^/]+\/src\//.test(file))) return inputs
  const { rules } = await import('./proofs/rules.mjs')
  const proved = new Set(rules.map(rule => rule.file))
  return changed.filter(file => proved.has(file))
}

const files = await affected()
if (files.length) {
  console.log('prove: a change can affect the proofs')
  const mixed = [...new Set(files)].filter(file => staged.includes(file) && unstaged.includes(file))
  if (mixed.length) console.warn(`prove: warning: checking the working copy, which differs from what is staged: ${mixed.join(', ')}`)
  const { status, error } = spawnSync('pnpm', ['run', 'prove'], { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (error) throw error
  process.exitCode = status ?? 1
}

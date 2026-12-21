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

// The proof code, the reviewed counts, the translator version, and production code.
// The models scan routes, CLI commands, dashboard bindings, SQL and the WordPress
// plugin across the workspace, so any source change can affect them.
const isInput = file => /^(?:scripts\/prove|scripts\/proofs\/|test-setup\/test-budget\.json$|pnpm-lock\.yaml$|(?:packages|apps)\/[^/]+\/src\/|plugins\/|packages\/canonry\/test\/helpers\/cli-registration\.ts$)/.test(file)

async function affected() {
  return changed.filter(isInput)
}

const files = await affected()
if (files.length) {
  console.log('prove: a change can affect the proofs')
  const mixed = [...new Set(files)].filter(file => staged.includes(file) && unstaged.includes(file))
  if (mixed.length) console.warn(`prove: warning: checking the working copy, which differs from what is staged: ${mixed.join(', ')}`)
  const { status, error } = spawnSync('pnpm', ['run', 'prove'], { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (error) throw error
  if ((status ?? 1) === 0
    && files.some(file => /^(?:packages|apps)\/[^/]+\/src\//.test(file))
    && !files.some(file => file.startsWith('scripts/proofs/'))) {
    console.log('prove: note: src/ changed with no proof updates — check whether any new guard, state transition, cap, or threshold belongs in scripts/proofs/')
  }
  process.exitCode = status ?? 1
}

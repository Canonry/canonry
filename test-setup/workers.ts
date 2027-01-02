import fs from 'node:fs'
import path from 'node:path'
import type { TestSpecification } from 'vitest/node'

export const aggregateDefaults = {
  setupFiles: [path.resolve(import.meta.dirname, 'vitest-defaults.ts')],
  testTimeout: 30_000,
  hookTimeout: 30_000,
}
export const testFiles = ['test/**/*.test.ts', 'test/**/*.test.tsx']

// A VM pool needs synchronous ES module evaluation to run a CommonJS
// require() of an ESM-only package: Fastify's inject loads `cookie` and
// @fastify/static loads `content-disposition` that way. Node 22's vm cannot,
// so those files fail with "Unexpected token 'export'" there. Node 24 and 26
// can (the supported 24.22 and 26.12 lines). On Node 22 the same files run in
// per-file forks, which isolate at least as strictly.
export const vmPool = Number(process.versions.node.split('.')[0]) >= 24 ? 'vmForks' as const : 'forks' as const

// The projects that use `vmPool`. Their Node 22 forks are reviewed by the rule above.
const vmPoolProjects = new Set(['api-routes:isolated', 'canonry (sandbox)'])

// Pin exceptions to individual files. A second file in a singleton project
// should trigger a worker review, just like a new import-time module mock.
const reviewedForks = new Set([
  // Native DOMException identity changes the persisted cancellation in a VM.
  'packages/canonry/test/execute-site-audit.test.ts',
  // Native child_process and DNS mocks must stay out of shared Node workers.
  'packages/integration-commoncrawl/test/plugin-installer.test.ts',
  'packages/provider-cdp/test/healthcheck.test.ts',
  // Each adapter is the only suite in its project, with no process to reuse.
  'packages/integration-dataforseo/test/adapter.test.ts',
  'packages/provider-openrouter/test/adapter.test.ts',
])

// Inspect the actual assignments before Vitest starts workers. Never switch
// an unknown suite into a shared process to satisfy this check.
export function assertReviewedForks(root: string, specs: readonly TestSpecification[]) {
  const unexpected = specs
    .filter(spec => spec.pool === 'forks' && spec.project.config.isolate)
    .filter(spec => !(vmPool === 'forks' && vmPoolProjects.has(spec.project.name)))
    .map(spec => path.relative(root, spec.moduleId).split(path.sep).join('/'))
    .filter(file => !reviewedForks.has(file))
  if (unexpected.length) {
    throw Object.assign(new Error(
      `Unreviewed per-file Vitest forks:\n${unexpected.join('\n')}\n`
      + 'Prefer scoped spies and teardown. Review worker safety in docs/testing.md#shared-workers. '
      + 'Document unavoidable native isolation per file in test-setup/workers.ts.',
    ), { code: 'UNREVIEWED_TEST_FORK' })
  }
}

// A helper with module mocks would leak into every shared file that imports it.
const moduleMock = /\b(?:vi|vitest)\s*\.\s*(?:mock|doMock|unmock|doUnmock|resetModules)\s*\(/

// A VM pool can give each file a fresh module graph inside a reused process.
// Pools sharing evaluated modules must keep the default for module mocks.
export function isolatedTests(
  root: string,
  needsFork?: (file: string, source: string, mocks: boolean) => boolean,
  { isolateModuleMocks = true } = {},
): string[] {
  const testDir = path.join(root, 'test')
  const files: string[] = []
  for (const file of fs.readdirSync(testDir, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue
    const source = fs.readFileSync(path.join(testDir, file), 'utf8')
    const mocks = moduleMock.test(source)
    if (!/\.test\.tsx?$/.test(file)) {
      if (mocks) throw new Error(`${path.join(testDir, file)} mocks a module outside a test file.`)
      continue
    }
    if ((mocks && isolateModuleMocks) || needsFork?.(file, source, mocks)) {
      files.push(['test', ...file.split(path.sep)].join('/'))
    }
  }
  return files
}

import fs from 'node:fs'
import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { aggregateDefaults, assertReviewedForks, isolatedTests, testFiles, vmPool } from './test-setup/workers.js'

/**
 * Workspace-level vitest config — defines every package + app as a
 * project, each with the shared `setupFiles` from
 * `test-setup/vitest-defaults.ts` (throwaway home and config directories,
 * telemetry off, network and DNS blocked).
 *
 * Projects can still be filtered: `pnpm test -- --project canonry`.
 *
 * An inline project takes its Vite config from this file; Vitest 5 never reads
 * a package's own `vitest.config.ts` or `vite.config.ts` for it. Every package
 * and app with tests still keeps a `vitest.config.ts`, because Vitest looks
 * for a config only in the directory it starts in: a run started inside a
 * package by hand (`pnpm exec vitest run test/x.test.ts`) would otherwise load
 * no setup and touch the real home directory. Those files call
 * `packageTestConfig()` from `vitest.package.config.ts`, and
 * `test/package-vitest-configs.test.ts` checks every starting point.
 *
 * Special cases:
 *   - `web` runs browser tests in jsdom and pure helpers in Node. Here it runs without
 *     `apps/web/vite.config.ts` (React + Tailwind plugins); apps/web's own
 *     `pnpm test` loads that file through `apps/web/vitest.config.ts`.
 *   - `integration-commoncrawl` only has `.test.ts` (no `.test.tsx`), but
 *     including the broader glob is harmless and keeps every project shape
 *     identical.
 */

const NODE_PACKAGES = [
  'api-client-generated',
  'api-routes',
  'config',
  'contracts',
  'db',
  'integration-bing',
  'integration-cloro',
  'integration-cloud-run',
  'integration-cloudflare-queue',
  'integration-cloudflare-worker',
  'integration-commoncrawl',
  'integration-dataforseo',
  'integration-google',
  'integration-google-ads',
  'integration-google-analytics',
  'integration-google-business-profile',
  'integration-google-places',
  'integration-google-tag-manager',
  'integration-indexnow',
  'integration-openai-ads',
  'integration-social-stats',
  'integration-traffic',
  'integration-typesafe',
  'integration-vercel',
  'integration-web-analytics',
  'integration-webflow',
  'integration-wordpress',
  'integration-wordpress-traffic',
  'intelligence',
  'provider-answer-services',
  'provider-cdp',
  'provider-claude',
  'provider-gemini',
  'provider-local',
  'provider-muse',
  'provider-openai',
  'provider-openrouter',
  'provider-perplexity',
] as const

const NODE_APPS = ['api', 'connect', 'mcp-gateway'] as const

/**
 * Projects whose test files share a worker, and its module cache, instead of
 * each file starting in a fresh process: the package graph is imported once
 * per worker rather than once per file. The shared setup file puts back
 * process state between files (see test-setup/vitest-defaults.ts).
 *
 * Vitest keeps module mocks across the files of a shared worker, so a file
 * that calls `vi.mock` or `vi.doMock` needs a fresh module graph: a project
 * with such files runs as `<name>:shared` and `<name>:isolated`. Select both
 * with `--project '<name>:*'`.
 *
 * The CLI and browser use their own worker policies in test-setup/.
 * Projects with process-wide state keep the regular pool.
 */
const SHARED_WORKER_PROJECTS: ReadonlySet<string> = new Set([
  'api-client-generated',
  'api-routes',
  'config',
  'contracts',
  'db',
  'integration-bing',
  'integration-cloro',
  'integration-cloud-run',
  'integration-cloudflare-queue',
  'integration-cloudflare-worker',
  'integration-commoncrawl',
  'integration-google',
  'integration-google-ads',
  'integration-google-analytics',
  'integration-google-business-profile',
  'integration-google-places',
  'integration-google-tag-manager',
  'integration-indexnow',
  'integration-openai-ads',
  'integration-social-stats',
  'integration-traffic',
  'integration-typesafe',
  'integration-vercel',
  'integration-web-analytics',
  'integration-webflow',
  'integration-wordpress',
  'integration-wordpress-traffic',
  'intelligence',
  'provider-answer-services',
  'provider-cdp',
  'provider-claude',
  'provider-gemini',
  'provider-local',
  'provider-muse',
  'provider-openai',
  'provider-perplexity',
  'api',
  'connect',
  'mcp-gateway',
])

// `dir` scopes discovery while letting Node projects share Vite's transforms.
// A different env directory can change those transforms, so retain a package
// server whenever the workspace or the package has its own environment files.
function hasEnvFiles(dir: string) {
  return fs.readdirSync(dir).some(file => file === '.env' || file.startsWith('.env.'))
}
const workspaceEnv = hasEnvFiles(import.meta.dirname)

function nodeProjects(name: string, root: string) {
  const dir = path.resolve(import.meta.dirname, root)
  const scope = workspaceEnv || hasEnvFiles(dir) ? { root } : { dir }
  const base = { ...scope, include: testFiles, ...aggregateDefaults }
  if (!SHARED_WORKER_PROJECTS.has(name)) return [{ test: { ...base, name } }]
  const mocking = isolatedTests(dir)
  if (mocking.length === 0) return [{ test: { ...base, name, isolate: false } }]
  // The upload tests substitute guarded fetch at import time. A fresh VM
  // graph preserves that boundary. Native module mocks still use forks.
  const vm = mocking.filter(file => name === 'api-routes'
    && file === 'test/webflow-authorization.test.ts')
  const forks = mocking.filter(file => !vm.includes(file))
  return [
    { test: { ...base, name: `${name}:shared`, isolate: false, exclude: [...configDefaults.exclude, ...mocking] } },
    ...(vm.length ? [{ test: { ...base, name: `${name}:isolated`, include: vm, pool: vmPool } }] : []),
    ...(forks.length ? [{ test: { ...base, name: vm.length ? `${name}:forks` : `${name}:isolated`, include: forks, pool: 'forks' as const } }] : []),
  ]
}

const budgetReport = process.env.CANONRY_TEST_BUDGET_REPORT
let shard = { index: 1, count: 1 }

export default defineConfig({
  test: {
    // Share Node bytecode across local forks. Preserve CI's shard cache and
    // Node's NODE_DISABLE_COMPILE_CACHE opt-out. Vitest disables it for coverage.
    env: { NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? path.resolve(import.meta.dirname, '.tmp/test-compilation/node') },
    reporters: [...configDefaults.reporters, {
      onInit(vitest) {
        if (vitest.config.shard) shard = vitest.config.shard
      },
      onTestRunStart(specs) {
        assertReviewedForks(import.meta.dirname, specs)
      },
      onTestRunEnd(modules) {
        if (!budgetReport && modules.length < 10 && process.env.CANONRY_TEST_TIMINGS !== '1') return
        const timings = modules.map(file => {
          const { duration, collectDuration, setupDuration, environmentSetupDuration, prepareDuration, workerId } = file.diagnostic()
          const total = duration + collectDuration + setupDuration + environmentSetupDuration + prepareDuration
          const { pool, isolate } = file.project.config
          const meta = file.meta()
          return {
            file: path.relative(import.meta.dirname, file.moduleId).split(path.sep).join('/'),
            project: file.project.name, workerId,
            tests: Array.from(file.children.allTests()).length,
            isolated: pool === 'vmForks' || (pool === 'forks' && isolate),
            cpuSeconds: 'canonryCpuSeconds' in meta ? meta.canonryCpuSeconds : 0,
            total, duration, collectDuration, setupDuration, environmentSetupDuration, prepareDuration,
          }
        }).sort((a, b) => b.total - a.total)
        // A shard reports observations only. The parent validates complete
        // runs, grouped by Node version, after Vitest has exited successfully.
        if (budgetReport) {
          fs.writeFileSync(budgetReport, JSON.stringify({ node: process.versions.node, shard, files: timings }))
        }
        if (process.env.CANONRY_TEST_TIMINGS === '1') {
          const dir = path.resolve(import.meta.dirname, '.tmp/ci-local')
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, 'test-timings.json'), JSON.stringify(timings, null, 2))
        }
        if (modules.length < 10) return
        console.log('Slowest files in ms (total / tests and hooks / collection)')
        for (const { file, total, duration, collectDuration } of timings.slice(0, 10)) {
          console.log(`  ${Math.round(total)} / ${Math.round(duration)} / ${Math.round(collectDuration)}  ${file}`)
        }
      },
    }],
    // Migrates one database per run for the tests to replay; see
    // test-setup/migrated-database.ts.
    globalSetup: [path.resolve(import.meta.dirname, 'test-setup/global-setup.ts')],
    projects: [
      ...NODE_PACKAGES.flatMap((name) => nodeProjects(name, `./packages/${name}`)),
      ...NODE_APPS.flatMap((name) => nodeProjects(name, `./apps/${name}`)),
      './test-setup/vitest.canonry.config.ts',
      './test-setup/vitest.web.config.ts',
    ],
  },
})

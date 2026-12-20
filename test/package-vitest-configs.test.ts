import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, onTestFinished, test } from 'vitest'
import { createVitest, resolveConfig, type ResolvedConfig } from 'vitest/node'
import { parse } from 'yaml'

/**
 * Every way Vitest can start on a package's or an app's tests loads the shared
 * setup, `test-setup/vitest-defaults.ts`: a throwaway home directory and
 * CANONRY_CONFIG_DIR, telemetry off, network and DNS lookups blocked.
 *
 * Vitest 5 looks for its config only in the directory it starts in, never in a
 * parent. On 2026-12-03, targeted runs started inside a package
 * (`pnpm --filter <pkg> exec vitest run test/x.test.ts`) found no config and ran
 * with no setup, and the CLI code under test wrote skill files into the real
 * `~/.claude/skills/canonry` and skills-sync fields into the real
 * `~/.canonry/config.yaml`.
 *
 * So each tested package and app keeps a `vitest.config.ts` that calls
 * `packageTestConfig(import.meta.dirname)` from `vitest.package.config.ts`.
 * This test asks Vitest itself which config it would load from each starting
 * point, so it catches a missing config, a config without the setup, and a
 * `test` script that points somewhere else.
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const SHARED_SETUP = path.join(repoRoot, 'test-setup/vitest-defaults.ts')
// What `vitest run` collects when no config narrows it: Vitest's default
// include, outside its default exclude (node_modules and .git).
const VITEST_TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const VITEST_SKIPPED_DIRS = new Set(['node_modules', '.git'])

const relative = (target: string) => path.relative(repoRoot, target) || '.'

/** The directories `pnpm-workspace.yaml` makes workspace packages. */
function workspacePackageDirs(): string[] {
  const workspace = parse(fs.readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  return workspace.packages.flatMap((pattern) => {
    // Every pattern is `<dir>/*` today. A new shape must extend this function,
    // not match nothing and leave its packages unchecked.
    const parent = /^([\w.-]+(?:\/[\w.-]+)*)\/\*$/.exec(pattern)?.[1]
    if (parent === undefined) throw new Error(`Extend workspacePackageDirs() for the pnpm-workspace.yaml pattern "${pattern}".`)
    return fs.readdirSync(path.join(repoRoot, parent), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && fs.existsSync(path.join(repoRoot, parent, entry.name, 'package.json')))
      .map(entry => path.join(repoRoot, parent, entry.name))
  })
}

function hasVitestTests(dir: string): boolean {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && !VITEST_SKIPPED_DIRS.has(entry.name) && hasVitestTests(path.join(dir, entry.name))) return true
    if (entry.isFile() && VITEST_TEST_FILE.test(entry.name)) return true
  }
  return false
}

/** Packages and apps with files a plain `vitest run` started there would execute. */
const testedDirs = workspacePackageDirs().filter(hasVitestTests)

/** The config Vitest resolves when started in `root`, from `configFile` or else by its own search. */
async function resolveVitest(root: string, configFile?: string): Promise<{ configFile: string | undefined, test: ResolvedConfig }> {
  const resolved = await resolveConfig({ root, config: configFile, watch: false })
  // Vitest puts its resolved options on `test`, a field Vite's type lacks.
  const { test: config } = resolved as typeof resolved & { test: ResolvedConfig }
  return { configFile: resolved.configFile, test: config }
}

test('finds the tested packages and apps, so an empty list cannot pass', () => {
  const found = testedDirs.map(relative)
  expect(found).toEqual(expect.arrayContaining(['apps/web', 'packages/canonry', 'packages/contracts']))
  // PHP tests only: Vitest has nothing to run there.
  expect(found).not.toContain('packages/wordpress-traffic-logger-plugin')
})

test('vitest started at the repository root gives every project the shared setup', async () => {
  const vitest = await createVitest({ root: repoRoot, watch: false })
  onTestFinished(() => vitest.close())
  const projects = vitest.projects.map(project => project.config)
  const missing = projects.filter(project => !project.setupFiles.includes(SHARED_SETUP)).map(project => project.name)
  expect(missing, 'root vitest.config.ts projects without test-setup/vitest-defaults.ts').toEqual([])
  const discovery = new Set(projects.map(project => path.resolve(project.dir ?? project.root)))
  expect(testedDirs.filter(dir => !discovery.has(dir)), 'packages omitted from workspace discovery').toEqual([])
  // Splitting a package can silently skip a mocked file or execute it twice.
  // Compare actual Vitest discovery, not just project names or include globs.
  const specs = await vitest.globTestSpecifications()
  const expected = testedDirs.flatMap(dir => fs.globSync('test/**/*.test.{ts,tsx}', { cwd: dir }).map(file => path.resolve(dir, file)))
  expect(specs.map(spec => path.resolve(spec.moduleId)).sort()).toEqual(expected.sort())

  // Exercise the configured guard without spawning a worker. The same CLI
  // file must pass in its shared pool and fail if assigned a fresh process.
  async function checkAssignments(assignments: typeof specs) {
    for (const reporter of vitest.config.reporters) {
      if (!Array.isArray(reporter)) await reporter.onTestRunStart?.(assignments)
    }
  }
  await checkAssignments(specs)
  const isolated = specs.find(spec => path.resolve(spec.moduleId) === path.join(repoRoot, 'packages/canonry/test/execute-site-audit.test.ts'))!
  const moved = 'packages/canonry/test/cli-fields-list.test.ts'
  await expect(checkAssignments([isolated.project.createSpecification(path.join(repoRoot, moved))])).rejects.toMatchObject({
    code: 'UNREVIEWED_TEST_FORK', message: expect.stringContaining(moved),
  })

  function workers(file: string) {
    return specs.filter(spec => path.resolve(spec.moduleId) === path.join(repoRoot, file))
      .map(({ project }) => [project.config.pool, project.config.isolate])
  }
  for (const file of [
    'packages/integration-commoncrawl/test/plugin-installer.test.ts',
    'packages/canonry/test/execute-site-audit.test.ts',
    'packages/provider-cdp/test/healthcheck.test.ts',
  ]) expect(workers(file), file).toEqual([['forks', true]])
  for (const file of [
    'packages/api-routes/test/doctor-other-checks.test.ts',
    'packages/canonry/test/cli-fields-list.test.ts',
    'packages/canonry/test/job-runner-shared-provider-gate.test.ts',
    'packages/canonry/test/cli-usage-requirements.test.ts',
    'packages/canonry/test/cli-option-refusals.test.ts',
    'packages/canonry/test/discovery-native-product-reproduction.test.ts',
    'packages/canonry/test/mcp-http-modern.test.ts',
    'packages/canonry/test/mcp-google-marketing.test.ts',
    'apps/web/test/aero-stream.test.ts',
    'apps/web/test/dashboard-startup.test.ts',
  ]) expect(workers(file), file).toEqual([['forks', false]])
  for (const file of [
    'packages/api-routes/test/webflow-authorization.test.ts',
    'packages/canonry/test/telemetry.test.ts',
    'apps/web/test/managed-sweeps.test.tsx',
  ]) expect(workers(file), file).toEqual([['vmForks', false]])
  // Server fixtures need both a sandbox before imports and a budget reset
  // after teardown. A shared fork without the runtime setup leaks limits.
  const server = path.join(repoRoot, 'packages/canonry/test/server-embed.test.ts')
  const runtime = specs.find(spec => path.resolve(spec.moduleId) === server)?.project.config
  expect(runtime?.isolate).toBe(false)
  expect(runtime?.sequence.setupFiles).toBe('list')
  expect(runtime?.setupFiles).toEqual([
    SHARED_SETUP,
    path.join(repoRoot, 'packages/canonry/test/helpers/runtime-worker.ts'),
  ])
  // A module mock can use a fresh VM graph, but must never enter the Node
  // helper group where other files would see its imported dependencies.
  expect(workers('apps/web/test/sr-only-table.test.tsx')).toEqual([['vmForks', false]])
  expect(workers('apps/web/test/site-health-paths.test.ts')).toEqual([['forks', false]])
  expect(workers('apps/web/test/advanced-measurement-overview.test.tsx')).toEqual([['vmForks', false]])
}, 60_000)

test('vitest started by hand in a package or app directory loads the shared setup', async () => {
  const problems: string[] = []
  for (const dir of testedDirs) {
    const { configFile, test: config } = await resolveVitest(dir)
    if (!config.setupFiles.includes(SHARED_SETUP)) {
      problems.push(configFile
        ? `${relative(dir)}: ${relative(configFile)} does not load test-setup/vitest-defaults.ts`
        : `${relative(dir)}: no Vitest config; add a vitest.config.ts calling packageTestConfig(import.meta.dirname), as packages/contracts/vitest.config.ts does`)
    }
  }
  expect(problems).toEqual([])
}, 60_000)

test('each package and app test script loads the shared setup', async () => {
  const problems: string[] = []
  for (const dir of testedDirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
    const script = manifest.scripts?.test
    // Without --config the script finds the same config as a run by hand,
    // which the test above checks.
    const configArg = script && /\bvitest\b/.test(script) ? /(?:--config[= ]|-c )(\S+)/.exec(script)?.[1] : undefined
    if (!configArg) continue
    const { test: config } = await resolveVitest(dir, path.resolve(dir, configArg))
    if (!config.setupFiles.includes(SHARED_SETUP)) problems.push(`${relative(dir)}: \`${script}\` does not load test-setup/vitest-defaults.ts`)
  }
  expect(problems).toEqual([])
}, 60_000)

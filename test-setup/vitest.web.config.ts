import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { aggregateDefaults, isolatedTests, testFiles } from './workers.js'

const root = path.resolve(import.meta.dirname, '../apps/web')

// Only opt in Node-compatible files after checking imports and cleanup.
// A later module mock still takes priority over this list.
const nodeCandidates = [
  'test/advanced-measurement-mode.test.ts',
  'test/advanced-measurement-setup-model.test.ts',
  'test/advanced-measurement-v1-adapter.test.ts',
  'test/aero-stream.test.ts',
  'test/aero-view.test.ts',
  'test/answer-movement.test.ts',
  'test/api-error-details.test.ts',
  'test/build-dashboard.test.ts',
  'test/design-tokens.test.ts',
  'test/embed.test.ts',
  'test/embed-evidence-narrow-layout.test.ts',
  'test/evidence-detail-signals.test.ts',
  'test/evidence-table-signals.test.ts',
  'test/extract-error-message.test.ts',
  'test/find-evidence-for-modal.test.ts',
  'test/format-helpers.test.ts',
  'test/gsc-remediation.test.ts',
  'test/health-helpers.test.ts',
  'test/highlight.test.ts',
  'test/insight-mapper.test.ts',
  'test/measurement-view-url.test.ts',
  'test/onboarding-launchpad.test.ts',
  'test/project-detail-invalidation.test.ts',
  'test/project-route.test.ts',
  'test/query-citation-state.test.ts',
  'test/query-invalidation.test.ts',
  'test/release-notes.test.ts',
  'test/run-invalidations.test.ts',
  'test/setup-progress.test.ts',
  'test/site-graph-sigma-adapter.test.ts',
  'test/site-health-paths.test.ts',
  'test/social-source-label.test.ts',
  'test/source-markup.test.ts',
  'test/sparkline.test.tsx',
  'test/stacked-chart-rows.test.ts',
  'test/traffic-event-filter.test.ts',
  'test/traffic-sync-summary.test.ts',
  'test/visibility-selection-url.test.ts',
  'test/visibility-trend-helpers.test.ts',
]

// Keep Vite's process-wide state out of the application and browser pools.
const nativeCandidates = ['test/dashboard-startup.test.ts', 'test/vite-dev-proxy.test.ts']

// Vitest creates a fresh jsdom window, module graph and mock registry for
// each VM file, even with a single worker.
const isolated = isolatedTests(root, (file, source, mocks) => {
  const node = nodeCandidates.includes(`test/${file}`) || nativeCandidates.includes(`test/${file}`)
  const environment = /@vitest-environment\s+(\S+)/.exec(source)?.[1]
  if (node) return mocks || (environment !== undefined && environment !== 'node')
  if (environment) return true
  // Fixture reads, file streams and a nested theme script work in the VM.
  // jsdom's VM window itself is non-configurable.
  return /['"`]node:(?!(?:fs(?:\/promises)?|path|url|buffer|zlib|vm)['"`])|test-setup\/typescript|compiled-app-css|from ['"]vite['"]/.test(source)
    || /\.window\s*=|delete\s+\S+\.window\b|stubGlobal\s*\(\s*['"]window['"]/.test(source)
}, { isolateModuleMocks: false })
const nodeTests = nodeCandidates.filter(file => !isolated.includes(file))
const nativeTests = nativeCandidates.filter(file => !isolated.includes(file))

// Vitest appends child setup files to the shared sandbox inherited below.
const browser = {
  environment: 'jsdom',
  setupFiles: [path.join(root, 'test/testing-library-defaults.ts')],
}

export default defineConfig({
  root,
  test: {
    name: 'web',
    ...aggregateDefaults,
    projects: [
      { test: { name: 'node', environment: 'node', include: nodeTests, isolate: false } },
      { test: { name: 'native', environment: 'node', include: nativeTests, isolate: false } },
      { test: { ...browser, name: 'dom', include: testFiles, exclude: [...configDefaults.exclude, ...isolated, ...nodeTests, ...nativeTests], pool: 'vmForks' } },
      ...(isolated.length ? [{ test: { ...browser, name: 'isolated', include: isolated } }] : []),
    ],
  },
})

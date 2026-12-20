import path from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { aggregateDefaults, isolatedTests, testFiles } from './workers.js'

const root = path.resolve(import.meta.dirname, '../apps/web')
// Native modules, build tools and file-level mocks keep regular forks.
// VM forks reuse the jsdom library but create a new window and module graph
// for every file, including React, Testing Library and application stores.
const isolated = isolatedTests(root, (_, source) =>
  /node:|test-setup\/typescript|compiled-app-css|@vitest-environment|from ['"]vite['"]/.test(source)
  // jsdom's VM window is non-configurable and lacks native web streams.
  || /\b(?:ReadableStream|WritableStream|TransformStream)\b/.test(source)
  || /\.window\s*=|delete\s+\S+\.window\b|stubGlobal\s*\(\s*['"]window['"]/.test(source),
)

// Only opt in pure helpers after checking their imports for browser APIs
// and mutable stores. A later module mock still takes priority over this list.
const nodeTests = [
  'test/advanced-measurement-mode.test.ts',
  'test/advanced-measurement-v1-adapter.test.ts',
  'test/aero-view.test.ts',
  'test/answer-movement.test.ts',
  'test/build-dashboard.test.ts',
  'test/extract-error-message.test.ts',
  'test/find-evidence-for-modal.test.ts',
  'test/format-helpers.test.ts',
  'test/gsc-remediation.test.ts',
  'test/health-helpers.test.ts',
  'test/highlight.test.ts',
  'test/insight-mapper.test.ts',
  'test/measurement-view-url.test.ts',
  'test/project-route.test.ts',
  'test/project-scope.test.ts',
  'test/query-citation-state.test.ts',
  'test/release-notes.test.ts',
  'test/social-source-label.test.ts',
  'test/stacked-chart-rows.test.ts',
  'test/tone-helpers.test.ts',
  'test/traffic-event-filter.test.ts',
].filter(file => !isolated.includes(file))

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
      { test: { ...browser, name: 'dom', include: testFiles, exclude: [...configDefaults.exclude, ...isolated, ...nodeTests], pool: 'vmForks' } },
      { test: { ...browser, name: 'isolated', include: isolated } },
    ],
  },
})

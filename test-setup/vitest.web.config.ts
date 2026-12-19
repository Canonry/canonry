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

export default defineConfig({
  root,
  test: {
    name: 'web',
    ...aggregateDefaults,
    setupFiles: [...aggregateDefaults.setupFiles, path.join(root, 'test/testing-library-defaults.ts')],
    environment: 'jsdom',
    projects: [
      { test: { name: 'dom', include: testFiles, exclude: [...configDefaults.exclude, ...isolated], pool: 'vmForks' } },
      { test: { name: 'isolated', include: isolated } },
    ],
  },
})

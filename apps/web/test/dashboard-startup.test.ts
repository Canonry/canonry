// @vitest-environment node

import { resolve } from 'node:path'
import { build } from 'vite'
import { expect, onTestFinished, test, vi } from 'vitest'

test('the dashboard and its initial Overview route stay under 1 MiB of minified JavaScript', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  onTestFinished(() => vi.unstubAllEnvs())
  let bytes = 0
  await build({
    root: resolve(import.meta.dirname, '..'),
    logLevel: 'silent',
    build: { write: false },
    plugins: [{
      name: 'measure-overview',
      generateBundle(_options, bundle) {
        const chunks = Object.values(bundle).filter(file => file.type === 'chunk')
        const overview = chunks.find(chunk => chunk.moduleIds.some(id => id.endsWith('/src/pages/OverviewPage.tsx')))
        expect(overview).toBeDefined()
        const initial = new Set(chunks.filter(chunk => chunk.isEntry || chunk === overview).map(chunk => chunk.fileName))
        // Traverse the emitted imports, including shared vendor chunks, once.
        // A project-only dependency must not move to startup via a shared helper.
        for (const name of initial) {
          const chunk = bundle[name]
          if (chunk?.type !== 'chunk') throw new Error(`Missing dashboard asset ${name}`)
          bytes += Buffer.byteLength(chunk.code)
          for (const dependency of chunk.imports) initial.add(dependency)
        }
      },
    }],
  })
  expect(bytes).toBeGreaterThan(0)
  expect(bytes).toBeLessThan(1024 * 1024)
}, 30_000)

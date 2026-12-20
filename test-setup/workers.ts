import fs from 'node:fs'
import path from 'node:path'

export const aggregateDefaults = {
  setupFiles: [path.resolve(import.meta.dirname, 'vitest-defaults.ts')],
  testTimeout: 30_000,
  hookTimeout: 30_000,
}
export const testFiles = ['test/**/*.test.ts', 'test/**/*.test.tsx']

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

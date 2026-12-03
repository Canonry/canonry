import path from 'node:path'
import { defineConfig } from 'vitest/config'

const rootDir = import.meta.dirname

/**
 * The Vitest config for one package's or app's tests, rooted at `root`, with
 * the shared setup (`test-setup/vitest-defaults.ts`) and global setup.
 *
 * Package `test` scripts that pass `--config ../../vitest.package.config.ts`
 * run the default export below, rooted where pnpm starts them. Each tested
 * package and app also keeps a `vitest.config.ts` of its own that calls this
 * with `import.meta.dirname`, because Vitest 5 looks for a config only in the
 * directory it starts in: without one, a run started there by hand
 * (`pnpm exec vitest run test/x.test.ts`) skips the setup and touches the real
 * home directory. `test/package-vitest-configs.test.ts` enforces it.
 */
export function packageTestConfig(root: string) {
  return defineConfig({
    test: {
      root,
      include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
      setupFiles: [path.resolve(rootDir, 'test-setup/vitest-defaults.ts')],
      globalSetup: [path.resolve(rootDir, 'test-setup/global-setup.ts')],
    },
  })
}

export default packageTestConfig(process.cwd())

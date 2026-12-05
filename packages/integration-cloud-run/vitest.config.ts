// Gives a Vitest run started in this directory, including by hand, the shared
// test setup. See vitest.package.config.ts.
import { packageTestConfig } from '../../vitest.package.config.ts'

export default packageTestConfig(import.meta.dirname)

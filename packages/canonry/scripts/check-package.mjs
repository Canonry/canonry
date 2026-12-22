import { lstatSync } from 'node:fs'
import manifest from '../package.json' with { type: 'json' }

const required = new Set([
  manifest.types,
  ...Object.values(manifest.exports['.']),
  ...Object.values(manifest.bin),
  // The bin wrappers load these bundles at runtime.
  './dist/cli.js',
  './dist/mcp.js',
  './dist/visibility-report-worker.js',
])

for (const file of required) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || !stat.size) {
    console.error(`INCOMPLETE_PACKAGE: ${file} is missing or empty. Run pnpm build before packing.`)
    process.exitCode = 1
  }
}

#!/usr/bin/env node
import { createRequire } from 'node:module'

// Leave format validation and all compound invocations to the full CLI.
if (process.argv.length === 3 && ['--version', '-v'].includes(process.argv[2]) && !process.env.CANONRY_FORMAT) {
  console.log(createRequire(import.meta.url)('../package.json').version)
} else {
  import('../dist/cli.js').then(({ main }) => main())
}

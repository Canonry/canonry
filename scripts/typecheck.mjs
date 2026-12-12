#!/usr/bin/env node
import { globSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import typescript from 'typescript/package.json' with { type: 'json' }

// One native build shares work across projects without merging their compiler options.
// Package scripts still pass ordinary tsc arguments for focused checks.
if (process.argv[2] === '--workspace') {
  const projects = globSync(['apps/*/tsconfig*.json', 'packages/*/tsconfig*.json']).sort()
  // Parallelize projects instead of duplicating checker state within each one.
  // Eight builders peaked near 7 GiB here. Leave room for other work on smaller hosts.
  const memory = process.constrainedMemory() || totalmem()
  const builders = String(Math.max(1, Math.min(8, availableParallelism(), Math.floor(memory / (2 * 1024 ** 3)))))
  process.argv.splice(2, 1, '--build', '--noEmit', '--builders', builders, '--checkers', '1',
    ...projects, 'scripts', 'test', 'test-setup')
}

// Resolve here so a package's private TypeScript 6 dependency cannot shadow tsc.
await import(new URL(typescript.bin.tsc, import.meta.resolve('typescript/package.json')).href)

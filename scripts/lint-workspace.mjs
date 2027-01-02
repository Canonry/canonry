#!/usr/bin/env node
// Package scripts own the scope. Load the same plugins and TypeScript projects
// once for the workspace, keeping package-level lint independently runnable.
import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import oxlint from 'oxlint/package.json' with { type: 'json' }
import { parse } from 'yaml'

const workspace = parse(readFileSync('pnpm-workspace.yaml', 'utf8'))
const targets = []
for (const pattern of workspace.packages) {
  // The package scripts below resolve the repository config from two levels down.
  if (!/^[\w.-]+\/\*$/.test(pattern)) throw new Error(`Unsupported workspace pattern: ${pattern}`)
  const manifests = globSync(`${pattern}/package.json`)
  if (!manifests.length) throw new Error(`No package manifests under ${pattern}`)
  for (const file of manifests) {
    const { scripts } = JSON.parse(readFileSync(file, 'utf8'))
    const command = scripts?.lint
    if (scripts?.prelint || scripts?.postlint) throw new Error(`Unsupported lint hooks in ${file}`)
    if (command === 'true') continue // The WordPress PHP plugin has no JS/TS lint step.
    // Only literal paths can be relocated. Never drop an extra flag or shell command.
    const match = /^oxlint -c \.\.\/\.\.\/\.oxlintrc\.json --type-aware (src\/ test\/(?: \w[\w.-]*\/?)*)$/.exec(command)
    if (!match) throw new Error(`Unsupported lint script in ${file}: ${command}`)
    for (const entry of match[1].split(' ')) {
      const target = join(dirname(file), entry)
      if (!existsSync(target)) throw new Error(`Missing lint target: ${target}`)
      targets.push(target)
    }
  }
}
if (!targets.length) throw new Error('No workspace lint targets')

// Run the installed CLI in this process, preserving its exit status and any
// caller flags. A relative -c keeps JS plugin globs rooted at the workspace.
process.argv.splice(2, 0, '-c', '.oxlintrc.json', '--type-aware', ...targets)
await import(new URL(oxlint.bin.oxlint, import.meta.resolve('oxlint/package.json')).href)

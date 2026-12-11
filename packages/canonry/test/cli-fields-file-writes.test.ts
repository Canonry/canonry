import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OperationAccesses } from '@canonry/canonry-contracts'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { resolveCliAccess } from '../src/cli-access.js'
import type { CliValues } from '../src/cli-dispatch.js'

// --fields is checked when JSON prints. A command that writes a local file
// before it prints would find a field typo only after the file was written,
// so the dispatcher refuses --fields on it up front: a write or live command
// by its access, a stored read by `writesLocalFile`.
//
// Every module under src/ that writes a file, or calls one of the helpers
// below that write one, is listed here: a command module with the commands
// that write through it and the flags that make them write, any other module
// with why its writes are no command's result. A new writer fails this test
// until it is listed. A write reached through some other helper is found only
// once that helper is named in WRITE_CALL.
const WRITE_CALL = new RegExp(`\\b(?:${[
  'writeFileSync', 'appendFileSync', 'copyFileSync', 'cpSync', 'renameSync', 'symlinkSync', 'createWriteStream', 'writeFile',
  // Helpers in other modules that write a file for the command that calls them.
  'saveConfig', 'saveConfigPatch', 'clearDashboardPassword', 'writeSnapshotPdf',
  'deployCloudflareWorker', 'preflightCloudflareWrangler', 'writeCloudflareWorkerArtifacts',
].join('|')})\\(`)

type CommandWrite = { command: string; values?: CliValues }

const FILE_WRITERS: Readonly<Record<string, readonly CommandWrite[] | string>> = {
  'cli-commands/webflow-drafts.ts': [{ command: 'webflow.preview', values: { out: 'private-review.html' } }],
  'commands/bootstrap.ts': [{ command: 'bootstrap' }],
  'commands/cdp.ts': [{ command: 'cdp.connect' }],
  'commands/daemon.ts': [{ command: 'start' }, { command: 'stop' }],
  'commands/dashboard.ts': [{ command: 'dashboard.reset-password' }],
  'commands/discover-eval.ts': [{ command: 'discover.eval', values: { 'update-baseline': true } }],
  'commands/init.ts': [{ command: 'init' }],
  'commands/mcp.ts': [{ command: 'mcp.install', values: { client: 'cursor' } }],
  'commands/results-export.ts': [
    { command: 'results.export' },
    { command: 'results.export', values: { output: 'results.csv', format: 'csv' } },
    { command: 'results.export', values: { output: 'exports/results.json', format: 'json' } },
  ],
  'commands/settings.ts': [{ command: 'settings.google' }],
  'commands/skills.ts': [{ command: 'skills.install', values: { force: true } }],
  'commands/snapshot.ts': [{ command: 'snapshot' }],
  'commands/traffic.ts': [{ command: 'traffic.connect.cloudflare', values: { deploy: true } }],
  'activation-notice.ts': 'records that the activation notice was shown, on any call',
  'cloudflare-worker-deploy.ts': 'writes Worker artifacts for commands/traffic.ts, listed above',
  'config.ts': 'defines the config writers; every command module that calls one is listed above',
  'google-marketing-runtime.ts': 'server-side sync state',
  'job-runner.ts': 'server-side run work',
  'server-crash-telemetry.ts': 'the server crash marker',
  'server.ts': 'the server, which `serve` and `start` run',
  'skills-autosync.ts': 'the background skill refresh, on any call',
  'snapshot-pdf.ts': 'writes the PDF for commands/snapshot.ts, listed above',
  'telemetry-environment.ts': 'the install reference, written by init and bootstrap',
  'telemetry.ts': 'the install identity, on any call',
  'update-check.ts': 'the update-check cache, refreshed in the background on any call',
}

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path.relative(SRC, full).split(path.sep).join('/')] : []
  })
}

describe('--fields and commands that write local files', () => {
  it('lists every module under src that writes a file', () => {
    const writers = sourceFiles(SRC).filter(file => WRITE_CALL.test(fs.readFileSync(path.join(SRC, file), 'utf-8'))).sort()
    expect(writers).toEqual(Object.keys(FILE_WRITERS).sort())
  })

  it('names the commands of every command module that writes', () => {
    const unnamed = Object.entries(FILE_WRITERS).filter(([file, entry]) => file.startsWith('commands/') && typeof entry === 'string')
    expect(unnamed).toEqual([])
  })

  it('refuses --fields up front on every command that writes a file, with the flags that make it write', () => {
    for (const [file, entry] of Object.entries(FILE_WRITERS)) {
      if (typeof entry === 'string') continue
      for (const { command, values = {} } of entry) {
        const spec = REGISTERED_CLI_COMMANDS.find(candidate => candidate.path.join('.') === command)
        expect(spec, `${command} (${file})`).toBeDefined()
        const refusedByAccess = resolveCliAccess(spec!) !== OperationAccesses.stored
        const declaresFile = spec!.writesLocalFile?.({ positionals: ['demo'], values, dryRun: false }) === true
        expect(refusedByAccess || declaresFile, `${command} ${JSON.stringify(values)} writes a file`).toBe(true)
      }
    }
  })

  it('lets results export print to stdout, where nothing is written first', () => {
    const spec = REGISTERED_CLI_COMMANDS.find(command => command.path.join('.') === 'results.export')!
    expect(spec.writesLocalFile?.({ positionals: ['demo'], values: { output: '-', format: 'csv' }, dryRun: false })).toBe(false)
    expect(spec.writesLocalFile?.({ positionals: ['demo'], values: { output: '-' }, dryRun: false })).toBe(false)
  })
})

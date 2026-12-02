import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OperationAccesses } from '@canonry/canonry-contracts'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { resolveCliAccess } from '../src/cli-access.js'

// --fields is checked when JSON prints. A command that writes a local file
// before it prints would find a field typo only after the file was written,
// so the dispatcher refuses --fields on it up front: a write or live command
// by its access, a stored read by `writesLocalFile`. Every command module that
// writes files is listed here with the commands that write through it, and a
// new file-writing module fails this test until it is classified.
const FILE_WRITERS: Readonly<Record<string, readonly string[]>> = {
  'daemon.ts': ['start', 'stop'],
  'discover-eval.ts': ['discover.eval'],
  'mcp.ts': ['mcp.install'],
  'results-export.ts': ['results.export'],
  'skills.ts': ['skills.install'],
  'snapshot.ts': ['snapshot'],
}

const WRITE_CALL = /\b(?:writeFileSync|appendFileSync|copyFileSync|renameSync|symlinkSync|createWriteStream|writeFile)\(/
const COMMANDS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'commands')

describe('--fields and commands that write local files', () => {
  it('classifies every command module that writes files', () => {
    const writers = fs.readdirSync(COMMANDS_DIR)
      .filter(file => file.endsWith('.ts') && WRITE_CALL.test(fs.readFileSync(path.join(COMMANDS_DIR, file), 'utf-8')))
      .sort()
    expect(writers).toEqual(Object.keys(FILE_WRITERS).sort())
  })

  it('refuses --fields up front on every command that writes a file', () => {
    for (const id of Object.values(FILE_WRITERS).flat()) {
      const spec = REGISTERED_CLI_COMMANDS.find(command => command.path.join('.') === id)
      expect(spec, id).toBeDefined()
      const refusedByAccess = resolveCliAccess(spec!) !== OperationAccesses.stored
      const declaresFile = spec!.writesLocalFile?.({ positionals: ['demo'], values: {}, dryRun: false }) === true
      expect(refusedByAccess || declaresFile, `${id} writes a file`).toBe(true)
    }
  })

  it('lets results export print to stdout, where nothing is written first', () => {
    const spec = REGISTERED_CLI_COMMANDS.find(command => command.path.join('.') === 'results.export')!
    expect(spec.writesLocalFile?.({ positionals: ['demo'], values: { output: 'results.csv' }, dryRun: false })).toBe(true)
    expect(spec.writesLocalFile?.({ positionals: ['demo'], values: {}, dryRun: false })).toBe(true)
    expect(spec.writesLocalFile?.({ positionals: ['demo'], values: { output: '-' }, dryRun: false })).toBe(false)
  })
})

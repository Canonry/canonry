import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OperationAccesses } from '@canonry/canonry-contracts'
import * as search from '../src/commands/search.js'
import type { CliCommandSpec } from '../src/cli-dispatch.js'

// After `--` every word is the command's text, as parseArgs reads it: a query
// that reads --help or -v is searched for, never taken as a help or version
// request, and it never changes the call's format or a stored-only refusal.

const searchProject = vi.fn()

const { invokeCli } = await import('./cli-test-utils.js')
const { dispatchRegisteredCommand } = await import('../src/cli-dispatch.js')
const { helpFlagPassed, versionFlagPassed } = await import('../src/cli-format.js')

const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

beforeEach(() => {
  searchProject.mockReset()
  vi.spyOn(search, 'searchProject').mockImplementation(searchProject)
  // The shared test setup pins text; these tests read the real default, JSON off a terminal.
  vi.stubEnv('CANONRY_FORMAT', undefined)
  Object.defineProperty(process.stdout, 'isTTY', { value: undefined, configurable: true, writable: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
  else delete (process.stdout as { isTTY?: boolean }).isTTY
})

describe('help and version flags after --', () => {
  it.each(['-v', '--version', '-h', '--help'])('cnry search demo -- %s searches for it, in the call\'s format', async (word) => {
    const result = await invokeCli(['search', 'demo', '--', word])
    expect(result.exitCode).toBeUndefined()
    // No version number and no usage text: the search ran.
    expect(result.stdout).toBe('')
    expect(searchProject).toHaveBeenCalledExactlyOnceWith('demo', { query: word, limit: undefined, format: 'json' })
  })

  it('still prints help for a --help before --, and leaves a -v after it alone', async () => {
    const result = await invokeCli(['search', '--help', '--', '-v'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toContain('canonry search <project> <query>')
    expect(result.stdout).not.toMatch(/^\d+\.\d+\.\d+$/m)
    expect(searchProject).not.toHaveBeenCalled()
  })

  it('still prints the version for a -v before --', async () => {
    const result = await invokeCli(['search', '-v', '--', '--help'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/)
    expect(searchProject).not.toHaveBeenCalled()
  })

  it('refuses a write under --stored-only when the -v follows --, instead of printing the version', async () => {
    const result = await invokeCli(['query', 'add', 'demo', '--stored-only', '--', '-v'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'STORED_ONLY_REFUSED', details: { command: 'query.add', access: 'write' } } })
  })

  it('reads --help, -h, --version and -v only before --', () => {
    expect(helpFlagPassed(['search', '--help'])).toBe(true)
    expect(helpFlagPassed(['search', '-h', '--', 'x'])).toBe(true)
    expect(helpFlagPassed(['search', 'demo', '--', '--help'])).toBe(false)
    expect(helpFlagPassed(['search', 'demo', '--', '-h'])).toBe(false)
    expect(helpFlagPassed(['search', '--helpful'])).toBe(false)
    expect(versionFlagPassed(['--version'])).toBe(true)
    expect(versionFlagPassed(['search', '-v'])).toBe(true)
    expect(versionFlagPassed(['search', 'demo', '--', '-v'])).toBe(false)
    expect(versionFlagPassed(['search', 'demo', '--', '--version'])).toBe(false)
    expect(versionFlagPassed(['search', '-vv'])).toBe(false)
  })

  it('dispatches a --help after -- to the command as a positional, and keeps it there when help is asked for before --', async () => {
    const run = vi.fn()
    const spec: CliCommandSpec = { path: ['thing'], usage: 'canonry thing <text>', access: OperationAccesses.stored, run }
    await dispatchRegisteredCommand(['thing', '--', '--help'], 'json', [spec])
    expect(run).toHaveBeenCalledOnce()
    expect(run.mock.calls[0]![0]).toMatchObject({ positionals: ['--help'] })

    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { lines.push(parts.join(' ')) })
    try {
      await dispatchRegisteredCommand(['thing', '-h', '--', '-h'], 'text', [spec])
    } finally {
      log.mockRestore()
    }
    expect(run).toHaveBeenCalledOnce()
    expect(lines.join('\n')).toContain('canonry thing <text>')
  })
})

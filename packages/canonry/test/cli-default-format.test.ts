import { parseArgs } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OperationAccesses } from '@canonry/canonry-contracts'
import { accessFilterFromArgs, dispatchRegisteredCommand, type CliCommandSpec } from '../src/cli-dispatch.js'
import { CliError } from '../src/cli-error.js'
import { globalFlagPassed, readGlobalOption, resolveCliFormat } from '../src/cli-format.js'
import { printJson, printJsonLine } from '../src/cli-output.js'
import { invokeCli } from './cli-test-utils.js'

// Agents are the CLI's main users: off a terminal the default is compact JSON,
// at a terminal it is text, and --format then CANONRY_FORMAT override both.

const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
function setStdoutTTY(value: boolean | undefined): void {
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true, writable: true })
}
function restoreStdoutTTY(): void {
  if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
  else delete (process.stdout as { isTTY?: boolean }).isTTY
}

describe('resolveCliFormat', () => {
  it.each([
    [{ flag: 'text', env: 'json', stdoutIsTTY: false }, { format: 'text', source: 'flag' }],
    [{ flag: 'jsonl', env: 'text', stdoutIsTTY: true }, { format: 'jsonl', source: 'flag' }],
    [{ env: 'json', stdoutIsTTY: true }, { format: 'json', source: 'env' }],
    [{ env: ' text ', stdoutIsTTY: false }, { format: 'text', source: 'env' }],
    [{ stdoutIsTTY: false }, { format: 'json', source: 'destination' }],
    [{ stdoutIsTTY: true }, { format: 'text', source: 'destination' }],
    [{ env: '', stdoutIsTTY: false }, { format: 'json', source: 'destination' }],
    // A value a command owns (`results export --format csv`) leaves the default for everything else it prints.
    [{ flag: 'csv', stdoutIsTTY: false }, { format: 'json', source: 'destination' }],
    // A command that keeps text keeps it over CANONRY_FORMAT and the destination, but not over --format.
    [{ env: 'json', stdoutIsTTY: false, textByDefault: true }, { format: 'text', source: 'command' }],
    [{ flag: 'json', stdoutIsTTY: false, textByDefault: true }, { format: 'json', source: 'flag' }],
  ] as const)('%j resolves to %j', (input, expected) => {
    expect(resolveCliFormat(input)).toEqual(expected)
  })

  it('refuses an unknown CANONRY_FORMAT instead of falling back to text', () => {
    expect(() => resolveCliFormat({ env: 'yaml', stdoutIsTTY: false })).toThrow(CliError)
    expect(() => resolveCliFormat({ env: 'yaml', stdoutIsTTY: false, textByDefault: true })).toThrow(CliError)
  })
})

describe('readGlobalOption reads argv the way the command\'s parseArgs will', () => {
  const cases: string[][] = [
    ['thing'],
    ['thing', '--format', 'json'],
    ['thing', '--format=json'],
    ['thing', '--format', 'json', '--format=text'],
    ['thing', '--format=text', '--format', 'jsonl'],
    ['thing', '--format=json', 'extra', '--format', 'text', 'more'],
    ['thing', '--', '--format', 'json'],
    ['thing', '--format', 'json', '--', '--format', 'text'],
    ['thing', '--format=json', '--', '--format=text'],
    ['thing', '--format'],
    ['thing', '--format', '--help'],
    ['thing', '--format', '--'],
    ['thing', '--format', 'json', '--format'],
    ['thing', '--format', '-'],
    ['thing', '--format='],
    ['thing', '--formats=json'],
  ]

  it.each(cases.map(args => [args]))('%j', (args) => {
    let expected: string | null | undefined
    try {
      expected = parseArgs({ args, options: { format: { type: 'string' }, formats: { type: 'string' }, help: { type: 'boolean' } }, allowPositionals: true, strict: true }).values.format
    } catch {
      // parseArgs refuses the call; the reader says the option has no value.
      expected = null
    }
    expect(readGlobalOption(args, 'format')).toBe(expected)
  })

  it('reads a boolean global flag only before --', () => {
    expect(globalFlagPassed(['thing', '--stored-only'], 'stored-only')).toBe(true)
    expect(globalFlagPassed(['thing', '--', '--stored-only'], 'stored-only')).toBe(false)
    expect(globalFlagPassed(['thing', '--stored-only-ish'], 'stored-only')).toBe(false)
  })

  it('reads help\'s --access the same way: the last value, nothing after --, a missing value refused', () => {
    expect(accessFilterFromArgs(['--access', 'live', '--access=write'])).toBe('write')
    expect(accessFilterFromArgs(['--access=stored'])).toBe('stored')
    expect(accessFilterFromArgs(['--', '--access', 'live'])).toBeUndefined()
    for (const args of [['--access'], ['--access='], ['--access', '--format', 'json']]) {
      expect(() => accessFilterFromArgs(args), args.join(' ')).toThrow('--access requires stored, live, or write')
    }
  })
})

describe('per-command format in dispatch', () => {
  const spec = (over: Partial<CliCommandSpec> = {}): CliCommandSpec => ({ path: ['thing'], usage: 'canonry thing [--format json]', access: OperationAccesses.stored, run: vi.fn(), ...over })
  const formatOf = (s: CliCommandSpec) => (s.run as ReturnType<typeof vi.fn>).mock.calls[0]![0].format

  it('passes the call\'s format, and an explicit --format wins', async () => {
    const byDefault = spec()
    await dispatchRegisteredCommand(['thing'], 'json', [byDefault])
    expect(formatOf(byDefault)).toBe('json')
    const asked = spec()
    await dispatchRegisteredCommand(['thing', '--format', 'text'], 'json', [asked])
    expect(formatOf(asked)).toBe('text')
  })

  it('keeps text for a textByDefault command unless --format is passed', async () => {
    const quiet = spec({ textByDefault: true })
    await dispatchRegisteredCommand(['thing'], 'json', [quiet])
    expect(formatOf(quiet)).toBe('text')
    const asked = spec({ textByDefault: true })
    await dispatchRegisteredCommand(['thing', '--format', 'json'], 'text', [asked])
    expect(formatOf(asked)).toBe('json')
  })

  it('keeps a JSON document on one line under --format jsonl, at a terminal too', async () => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    const printer = (): CliCommandSpec => spec({ run: () => { printJson({ status: 'detached', project: 'demo' }) } })
    try {
      setStdoutTTY(true)
      await dispatchRegisteredCommand(['thing', '--format', 'jsonl'], 'text', [printer()])
      await dispatchRegisteredCommand(['thing', '--format', 'json'], 'text', [printer()])
    } finally {
      log.mockRestore()
      restoreStdoutTTY()
    }
    // A command with no list to stream degrades jsonl to its document: one line, JSONL's contract.
    expect(lines[0]).toBe('{"status":"detached","project":"demo"}')
    // --format json at a terminal stays indented for a person to read.
    expect(lines[1]).toBe(JSON.stringify({ status: 'detached', project: 'demo' }, null, 2))
  })

  it('refuses a --format value the command does not take', async () => {
    await expect(dispatchRegisteredCommand(['thing', '--format', 'yaml'], 'json', [spec()]))
      .rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', message: '--format must be one of text, json, jsonl' })
  })

  it('gives a command whose --format names a file only those values, and never sets the output format from them', async () => {
    const files = { fileFormats: ['json', 'csv'] } as const
    await expect(dispatchRegisteredCommand(['thing', '--format', 'yaml'], 'json', [spec(files)]))
      .rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', message: '--format must be one of json, csv' })
    // text is an output format, not a file format.
    await expect(dispatchRegisteredCommand(['thing', '--format', 'text'], 'json', [spec(files)]))
      .rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', message: '--format must be one of json, csv' })
    for (const [fileFormat, callFormat] of [['csv', 'json'], ['json', 'text'], ['csv', 'text']] as const) {
      const owner = spec(files)
      await dispatchRegisteredCommand(['thing', '--format', fileFormat], callFormat, [owner])
      // The output (the receipt) keeps the call's format whichever file is written.
      expect((owner.run as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({ format: callFormat, values: { format: fileFormat } })
    }
  })
})

describe('runCli output format', () => {
  beforeEach(() => {
    // The shared test setup pins text; these tests exercise the real default.
    delete process.env.CANONRY_FORMAT
  })
  afterEach(() => {
    restoreStdoutTTY()
  })

  it('prints one line of JSON off a terminal and text at a terminal', async () => {
    setStdoutTTY(undefined)
    const piped = await invokeCli(['skills', 'list'])
    expect(piped.exitCode).toBeUndefined()
    expect(piped.stdout.split('\n')).toHaveLength(1)
    expect(JSON.parse(piped.stdout).skills.map((skill: { name: string }) => skill.name)).toEqual(expect.arrayContaining(['canonry', 'aero']))

    setStdoutTTY(true)
    const terminal = await invokeCli(['skills', 'list'])
    expect(terminal.stdout).toContain('Bundled canonry skills:')
    expect(() => JSON.parse(terminal.stdout)).toThrow()
  })

  it('lets CANONRY_FORMAT force text off a terminal and JSON at a terminal', async () => {
    setStdoutTTY(undefined)
    process.env.CANONRY_FORMAT = 'text'
    expect((await invokeCli(['skills', 'list'])).stdout).toContain('Bundled canonry skills:')

    setStdoutTTY(true)
    process.env.CANONRY_FORMAT = 'json'
    const forced = await invokeCli(['skills', 'list'])
    expect(JSON.parse(forced.stdout).skills.length).toBeGreaterThan(0)
    // At a terminal the same JSON is indented for a person to read.
    expect(forced.stdout.split('\n').length).toBeGreaterThan(1)
  })

  it('keeps help as text off a terminal unless --format asks for JSON', async () => {
    setStdoutTTY(undefined)
    const help = await invokeCli(['--help'])
    expect(help.stdout).toContain('Usage:  cnry <command> [options]')
    expect(help.stdout).toContain('--format text')
    const groupHelp = await invokeCli(['skills', '--help'])
    expect(() => JSON.parse(groupHelp.stdout)).toThrow()

    const catalog = await invokeCli(['--help', '--format', 'json'])
    expect(JSON.parse(catalog.stdout).groups.length).toBeGreaterThan(0)
  })

  it('refuses a --format value that help and --version cannot print, instead of printing text and exiting 0', async () => {
    setStdoutTTY(undefined)
    for (const args of [['--help', '--format', 'yaml'], ['skills', '--help', '--format=yaml'], ['--version', '--format', 'yaml']]) {
      const result = await invokeCli(args)
      expect(result.exitCode, args.join(' ')).toBe(1)
      expect(result.stdout, args.join(' ')).toBe('')
      // Help and --version print text unless --format names json or jsonl, and their errors follow.
      expect(result.stderr, args.join(' ')).toBe('Error: --format must be one of text, json, jsonl (got "yaml")')
    }
    // A format either can print still works; the version stays bare.
    expect((await invokeCli(['--version', '--format', 'json'])).stdout).toMatch(/^\d+\.\d+\.\d+/)
    expect(JSON.parse((await invokeCli(['skills', '--help', '--format', 'json'])).stdout)).toBeTruthy()
  })

  it('reports errors as JSON on stderr off a terminal, with nothing on stdout', async () => {
    setStdoutTTY(undefined)
    const unknownCommand = await invokeCli(['no-such-command'])
    expect(unknownCommand.exitCode).toBe(1)
    expect(unknownCommand.stdout).toBe('')
    expect(JSON.parse(unknownCommand.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR' } })

    const badFlag = await invokeCli(['skills', 'list', '--format', 'yaml'])
    expect(badFlag.exitCode).toBe(1)
    expect(JSON.parse(badFlag.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: '--format must be one of text, json, jsonl' } })
  })

  it('refuses --format with no value on every path, help and --version included, as parseArgs does', async () => {
    setStdoutTTY(undefined)
    for (const args of [['--help', '--format'], ['--version', '--format'], ['skills', '--help', '--format'], ['help', '--format'], ['--format', '--help']]) {
      const result = await invokeCli(args)
      expect(result.exitCode, args.join(' ')).toBe(1)
      expect(result.stdout, args.join(' ')).toBe('')
      // Help prints text unless --format asks otherwise, and so do its errors.
      expect(result.stderr, args.join(' ')).toBe('Error: --format needs a value: text, json, jsonl')
    }
    const command = await invokeCli(['skills', 'list', '--format'])
    expect(command.exitCode).toBe(1)
    expect(JSON.parse(command.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: '--format needs a value: text, json, jsonl' } })
    const fileCommand = await invokeCli(['results', 'export', 'demo', '--format'])
    expect(JSON.parse(fileCommand.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: '--format needs a value: json, csv' } })
  })

  it('takes --format=value before the command, as it does after it', async () => {
    setStdoutTTY(undefined)
    const leading = await invokeCli(['--format=text', 'skills', 'list'])
    expect(leading.exitCode).toBeUndefined()
    expect(leading.stdout).toContain('Bundled canonry skills:')
  })

  it('ignores a --format after --, which the command reads as a positional', async () => {
    setStdoutTTY(undefined)
    const terminated = await invokeCli(['skills', 'list', '--', '--format', 'text'])
    expect(terminated.exitCode).toBeUndefined()
    // The default applies: JSON off a terminal.
    expect(JSON.parse(terminated.stdout).skills.length).toBeGreaterThan(0)
  })

  it('moves a leading --format ahead of --, where the command still parses it', async () => {
    setStdoutTTY(true)
    const result = await invokeCli(['--format', 'json', 'help', '--', 'skills'])
    expect(result.exitCode).toBeUndefined()
    expect(JSON.parse(result.stdout)).toBeTruthy()
  })

  it('formats an error by the last --format, the one the command reads, not the first', async () => {
    setStdoutTTY(undefined)
    const result = await invokeCli(['skills', 'list', '--format', 'text', '--format', 'yaml'])
    expect(result.exitCode).toBe(1)
    // yaml is refused, so the error is in the default format: JSON off a terminal.
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: '--format must be one of text, json, jsonl', details: { format: 'yaml' } } })
  })

  it('prints the errors of a command that keeps text as text off a terminal', async () => {
    setStdoutTTY(undefined)
    const result = await invokeCli(['export'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toMatch(/^Error: /)
    expect(() => JSON.parse(result.stderr)).toThrow()
    // --format json still turns them into JSON.
    const asked = await invokeCli(['export', '--format', 'json'])
    expect(JSON.parse(asked.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR' } })
  })

  it('names the file formats when results export gets a --format it cannot write', async () => {
    setStdoutTTY(undefined)
    for (const value of ['yaml', 'text', 'jsonl']) {
      const result = await invokeCli(['results', 'export', 'demo', '--format', value])
      expect(result.exitCode, value).toBe(1)
      expect(JSON.parse(result.stderr), value).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: '--format must be one of json, csv', details: { format: value } } })
    }
  })

  it('writes a JSON error as one line, so stderr stays one record per line like its notices', async () => {
    for (const tty of [undefined, true]) {
      setStdoutTTY(tty)
      for (const format of ['json', 'jsonl']) {
        const result = await invokeCli(['no-such-command', '--format', format])
        expect(result.exitCode).toBe(1)
        expect(result.stderr.split('\n'), `${format} tty=${String(tty)}`).toHaveLength(1)
        expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: 'unknown command: no-such-command' } })
      }
    }
  })

  it('refuses an unknown CANONRY_FORMAT and says so in the default format', async () => {
    setStdoutTTY(undefined)
    process.env.CANONRY_FORMAT = 'xml'
    const result = await invokeCli(['skills', 'list'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: 'CANONRY_FORMAT must be text, json or jsonl' } })
  })
})

describe('printJson', () => {
  afterEach(() => {
    restoreStdoutTTY()
  })

  it('prints compact JSON off a terminal and indented JSON at a terminal', () => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    try {
      setStdoutTTY(undefined)
      printJson({ a: 1, b: [2] })
      setStdoutTTY(true)
      printJson({ a: 1, b: [2] })
    } finally {
      log.mockRestore()
    }
    expect(lines[0]).toBe('{"a":1,"b":[2]}')
    expect(lines[1]).toBe(JSON.stringify({ a: 1, b: [2] }, null, 2))
  })

  it('printJsonLine keeps one line at a terminal: the jsonl form of an object command', () => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
    try {
      setStdoutTTY(true)
      printJsonLine({ a: 1, b: [2] })
    } finally {
      log.mockRestore()
    }
    expect(lines).toEqual(['{"a":1,"b":[2]}'])
  })
})

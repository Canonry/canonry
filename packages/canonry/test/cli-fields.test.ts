import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OperationAccesses } from '@canonry/canonry-contracts'
import { dispatchRegisteredCommand, type CliCommandSpec } from '../src/cli-dispatch.js'
import { CliError } from '../src/cli-error.js'
import { resolveCliFormat, resolveFieldSelection } from '../src/cli-format.js'
import { emitJsonl, emitJsonlPage, printJson, printJsonLine, withFieldSelection } from '../src/cli-output.js'
import { invokeCli } from './cli-test-utils.js'

// `--fields` trims JSON output to the paths an agent asks for, so a list read
// costs the fields it needs and not the rest.

const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
function setStdoutTTY(value: boolean | undefined): void {
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true, writable: true })
}
function restoreStdoutTTY(): void {
  if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
  else delete (process.stdout as { isTTY?: boolean }).isTTY
}

/** Capture what the helpers write: printJson and printJsonLine use console.log, emitJsonl one stdout.write per call. */
function captureOutput(): { lines: () => string[]; restore: () => void } {
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    lines.push(...String(chunk).split('\n').filter(Boolean))
    return true
  }) as typeof process.stdout.write)
  return { lines: () => lines, restore: () => { log.mockRestore(); write.mockRestore() } }
}

const page = {
  project: 'demo',
  rows: [
    { query: 'emergency dentist near me', mentioned: 3, checked: 4 },
    { query: 'teeth whitening cost', mentioned: 0, checked: 4 },
  ],
  total: 120,
  nextCursor: 'opaque-next',
}

describe('resolveFieldSelection and the format it implies', () => {
  it('reads --fields as a value or with =, and reports no selection without the flag', () => {
    expect(resolveFieldSelection(['runs', 'list', '--fields', 'id,status'], undefined)).toEqual([['id'], ['status']])
    expect(resolveFieldSelection(['runs', 'list', '--fields=rows.query'], 'jsonl')).toEqual([['rows', 'query']])
    expect(resolveFieldSelection(['runs', 'list'], 'text')).toBeUndefined()
  })

  it.each([
    [['x', '--fields'], 'needs a comma-separated list of fields'],
    [['x', '--fields', '--format', 'json'], 'needs a comma-separated list of fields'],
    [['x', '--fields', 'a..b'], 'Join field names with dots'],
    [['x', '--fields', ','], 'No field named'],
  ])('refuses %j', (args, message) => {
    expect(() => resolveFieldSelection(args, undefined)).toThrow(CliError)
    expect(() => resolveFieldSelection(args, undefined)).toThrow(message)
  })

  it('refuses an explicit --format that is not JSON instead of ignoring --fields', () => {
    for (const format of ['text', 'csv']) {
      expect(() => resolveFieldSelection(['x', '--fields', 'id'], format)).toThrow(`--fields needs --format json or jsonl, not ${format}`)
    }
  })

  it.each([
    [{ fields: true, stdoutIsTTY: true }, { format: 'json', source: 'fields' }],
    [{ fields: true, env: 'text', stdoutIsTTY: false }, { format: 'json', source: 'fields' }],
    [{ fields: true, env: 'jsonl', stdoutIsTTY: true }, { format: 'jsonl', source: 'env' }],
    [{ fields: true, flag: 'jsonl', stdoutIsTTY: true }, { format: 'jsonl', source: 'flag' }],
  ] as const)('%j resolves to %j', (input, expected) => {
    expect(resolveCliFormat(input)).toEqual(expected)
  })

  it('gives a text-by-default command JSON when --fields is passed', async () => {
    const run = vi.fn()
    const spec: CliCommandSpec = { path: ['thing'], usage: 'canonry thing', access: OperationAccesses.stored, textByDefault: true, run }
    await dispatchRegisteredCommand(['thing', '--fields', 'id'], 'text', [spec])
    expect(run.mock.calls[0]![0].format).toBe('json')
  })
})

describe('the JSON helpers under a selection', () => {
  afterEach(() => restoreStdoutTTY())

  it('trims a document and keeps its paging fields, compact off a terminal and indented at one', async () => {
    const out = captureOutput()
    try {
      setStdoutTTY(undefined)
      const { applied } = await withFieldSelection([['rows', 'query']], async () => printJson(page))
      expect(applied).toBe(true)
      setStdoutTTY(true)
      await withFieldSelection([['rows', 'query']], async () => printJson(page))
    } finally {
      out.restore()
    }
    const expected = { rows: [{ query: 'emergency dentist near me' }, { query: 'teeth whitening cost' }], total: 120, nextCursor: 'opaque-next' }
    expect(out.lines()[0]).toBe(JSON.stringify(expected))
    expect(out.lines().slice(1).join('\n')).toBe(JSON.stringify(expected, null, 2))
  })

  it('keeps printJsonLine on one line and trims it the same way', async () => {
    const out = captureOutput()
    try {
      setStdoutTTY(true)
      await withFieldSelection([['project']], async () => printJsonLine(page))
    } finally {
      out.restore()
    }
    expect(out.lines()).toEqual(['{"project":"demo","total":120,"nextCursor":"opaque-next"}'])
  })

  it('trims each JSONL line: a header keeps its kind and paging fields, a row only what was asked', async () => {
    const header = { kind: 'technical-aeo-crawl-pages-header', project: 'demo', runId: 'run-1', total: 2, nextCursor: null, inventorySummary: { pages: 2 } }
    const rows = [
      { kind: 'crawl-page', url: 'https://example.com/', score: 91, depth: 0 },
      { kind: 'crawl-page', url: 'https://example.com/about', score: 74, depth: 1 },
    ]
    const out = captureOutput()
    try {
      await withFieldSelection([['url'], ['score']], async () => emitJsonlPage(header, rows))
      // A field only the header has is valid too: the rows keep nothing, the header keeps it.
      await withFieldSelection([['inventorySummary']], async () => emitJsonlPage(header, rows))
    } finally {
      out.restore()
    }
    expect(out.lines().map(line => JSON.parse(line))).toEqual([
      { kind: 'technical-aeo-crawl-pages-header', total: 2, nextCursor: null },
      { url: 'https://example.com/', score: 91 },
      { url: 'https://example.com/about', score: 74 },
      { kind: 'technical-aeo-crawl-pages-header', total: 2, nextCursor: null, inventorySummary: { pages: 2 } },
      {},
      {},
    ])
  })

  it('writes nothing at all when a field is unknown to the header and every row', async () => {
    const header = { kind: 'site-health-changes-header', fromRunId: 'run-1', toRunId: 'run-2', nextCursor: 'next' }
    const out = captureOutput()
    try {
      await expect(withFieldSelection([['scroe']], async () => emitJsonlPage(header, [{ url: 'https://example.com/', change: 'added' }])))
        .rejects.toThrow('Unknown field "scroe". Fields: change, fromRunId, kind, nextCursor, toRunId, url')
    } finally {
      out.restore()
    }
    expect(out.lines()).toEqual([])
  })

  it('refuses an unknown field before anything is printed, and names the fields that exist', async () => {
    const out = captureOutput()
    let error: unknown
    try {
      await withFieldSelection([['rows', 'qury']], async () => printJson(page))
    } catch (caught) {
      error = caught
    } finally {
      out.restore()
    }
    expect(out.lines()).toEqual([])
    expect(error).toBeInstanceOf(CliError)
    expect(error).toMatchObject({
      code: 'CLI_USAGE_ERROR',
      message: 'Unknown field "rows.qury". Fields under rows: checked, mentioned, query',
      details: { option: 'fields', field: 'rows.qury', available: ['checked', 'mentioned', 'query'] },
    })
  })

  it('checks a plain JSONL list against its rows, and passes what an empty list cannot show', async () => {
    const out = captureOutput()
    try {
      await expect(withFieldSelection([['nope']], async () => emitJsonl([{ url: 'https://example.com/' }]))).rejects.toThrow('Unknown field "nope". Fields: url')
      // A row's own kind (a run's kind) is data: it is checked and trimmed like any field.
      await withFieldSelection([['id']], async () => emitJsonl([{ id: 'run-1', kind: 'answer-visibility' }]))
      await withFieldSelection([['nope']], async () => emitJsonl([]))
    } finally {
      out.restore()
    }
    expect(out.lines()).toEqual(['{"id":"run-1"}'])
  })

  it('reports nothing applied when the body printed JSON some other way, and leaves output alone outside a selection', async () => {
    const out = captureOutput()
    try {
      const { applied } = await withFieldSelection([['id']], async () => { console.log(JSON.stringify({ id: 1, status: 'x' })) })
      expect(applied).toBe(false)
      printJson({ id: 2, status: 'y' })
    } finally {
      out.restore()
    }
    expect(out.lines()).toEqual(['{"id":1,"status":"x"}', '{"id":2,"status":"y"}'])
  })
})

describe('runCli --fields', () => {
  beforeEach(() => {
    // The shared test setup pins text; these tests exercise the real default.
    delete process.env.CANONRY_FORMAT
  })
  afterEach(() => restoreStdoutTTY())

  it('prints only the selected fields, off a terminal and at one', async () => {
    setStdoutTTY(undefined)
    const piped = await invokeCli(['skills', 'list', '--fields', 'skills.name'])
    expect(piped.exitCode).toBeUndefined()
    const document = JSON.parse(piped.stdout) as { skills: Array<Record<string, unknown>> }
    expect(document.skills.map(skill => Object.keys(skill))).toEqual(document.skills.map(() => ['name']))
    expect(document.skills.map(skill => skill.name)).toEqual(expect.arrayContaining(['canonry', 'aero']))

    // --fields asks for JSON, so a terminal gets JSON too.
    setStdoutTTY(true)
    const terminal = await invokeCli(['skills', 'list', '--fields=skills.name'])
    expect(JSON.parse(terminal.stdout)).toEqual(document)
  })

  it('beats CANONRY_FORMAT=text and works before the command', async () => {
    setStdoutTTY(undefined)
    process.env.CANONRY_FORMAT = 'text'
    const result = await invokeCli(['--fields', 'skills.name', 'skills', 'list'])
    expect(result.exitCode).toBeUndefined()
    expect(Object.keys((JSON.parse(result.stdout) as { skills: object[] }).skills[0]!)).toEqual(['name'])
  })

  it('exits 1 with a JSON error and empty stdout for an unknown field', async () => {
    setStdoutTTY(undefined)
    const result = await invokeCli(['skills', 'list', '--fields', 'skills.nmae'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'CLI_USAGE_ERROR',
        message: 'Unknown field "skills.nmae". Fields under skills: claudePath, codexPath, description, name',
        details: { option: 'fields', field: 'skills.nmae', available: ['claudePath', 'codexPath', 'description', 'name'] },
      },
    })
  })

  it('refuses --fields with --format text', async () => {
    setStdoutTTY(undefined)
    const result = await invokeCli(['skills', 'list', '--format', 'text', '--fields', 'skills.name'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--fields selects JSON fields, so it needs --format json or jsonl, not text')
  })

  it('reads --format and --fields as the command will: the last value wins', async () => {
    setStdoutTTY(undefined)
    const textLast = await invokeCli(['skills', 'list', '--format', 'json', '--format', 'text', '--fields', 'skills.name'])
    expect(textLast.exitCode).toBe(1)
    expect(textLast.stdout).toBe('')
    expect(textLast.stderr).toContain('--fields selects JSON fields, so it needs --format json or jsonl, not text')

    const jsonLast = await invokeCli(['skills', 'list', '--format', 'text', '--format', 'json', '--fields', 'skills.description', '--fields', 'skills.name'])
    expect(jsonLast.exitCode).toBeUndefined()
    expect(Object.keys((JSON.parse(jsonLast.stdout) as { skills: object[] }).skills[0]!)).toEqual(['name'])
  })

  it('takes --fields=<paths> before the command', async () => {
    setStdoutTTY(undefined)
    const result = await invokeCli(['--fields=skills.name', 'skills', 'list'])
    expect(result.exitCode).toBeUndefined()
    expect(Object.keys((JSON.parse(result.stdout) as { skills: object[] }).skills[0]!)).toEqual(['name'])
  })

  it.each([['help'], ['--help']])('trims the help catalog from %s, which is JSON under --fields', async (help) => {
    setStdoutTTY(undefined)
    const result = await invokeCli([help, '--fields', 'groups.root'])
    expect(result.exitCode).toBeUndefined()
    const catalog = JSON.parse(result.stdout) as { groups: Array<Record<string, unknown>> }
    expect(Object.keys(catalog)).toEqual(['groups'])
    expect(catalog.groups.every(group => Object.keys(group).join() === 'root')).toBe(true)
    expect(catalog.groups.map(group => group.root)).toContain('skills')
  })

  it('says on stderr when the command printed nothing it could trim', async () => {
    setStdoutTTY(undefined)
    const result = await invokeCli(['--version', '--fields', 'version'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/)
    expect(JSON.parse(result.stderr)).toEqual({
      notice: { code: 'FIELDS_NOT_APPLIED', message: '--fields was not applied: this command printed no JSON document or JSONL record to trim' },
    })
  })
})

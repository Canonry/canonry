import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// --fields through runCli on real list commands, with the API client mocked:
// a bare list (`runs`) and a cursor-paged envelope with a JSONL header line
// (`technical-aeo crawl-pages`), each in json and jsonl.

const mockListRuns = vi.fn()
const mockCrawlPages = vi.fn()
const mockCreateApiKey = vi.fn()
const mockDoctor = vi.fn()

vi.mock('../src/client.js', () => ({
  createApiClient: () => ({
    listRuns: mockListRuns,
    getTechnicalAeoCrawlPages: mockCrawlPages,
    createApiKey: mockCreateApiKey,
    getDoctor: mockDoctor,
    getProjectDoctor: mockDoctor,
  }),
}))

const { runCli } = await import('../src/cli.js')

const runRows = [
  { id: 'run-1', status: 'completed', kind: 'answer-visibility', trigger: 'manual', createdAt: '2026-11-30T00:00:00.000Z' },
  { id: 'run-2', status: 'failed', kind: 'answer-visibility', trigger: 'scheduled', createdAt: '2026-12-01T00:00:00.000Z', error: 'provider timeout' },
]

const crawlPage = {
  project: 'demo',
  runId: 'run-9',
  complete: false,
  termination: 'max-pages',
  inventorySummary: { pages: 1000, indexable: 812 },
  total: 1000,
  nextCursor: 'page-2',
  pages: [
    { url: 'https://example.com/', nodeKey: 'page:root', depth: 0, indexable: true },
    { url: 'https://example.com/pricing', nodeKey: 'page:pricing', depth: 1, indexable: false },
  ],
}

/** Run the CLI off a terminal and capture stdout from console.log (json) and stdout.write (jsonl). */
async function cli(args: string[]): Promise<{ exitCode: number; stdout: string[]; stderr: string }> {
  const stdout: string[] = []
  const stderr: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { stdout.push(parts.join(' ')) })
  const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { stderr.push(parts.join(' ')) })
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdout.push(...String(chunk).split('\n').filter(Boolean))
    return true
  }) as typeof process.stdout.write)
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  }) as typeof process.stderr.write)
  try {
    const exitCode = await runCli(args)
    return { exitCode, stdout, stderr: stderr.join('').trim() }
  } finally {
    log.mockRestore()
    error.mockRestore()
    out.mockRestore()
    err.mockRestore()
  }
}

const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

describe('--fields on list commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CANONRY_FORMAT
    Object.defineProperty(process.stdout, 'isTTY', { value: undefined, configurable: true, writable: true })
    mockListRuns.mockResolvedValue(runRows)
    mockCrawlPages.mockResolvedValue(crawlPage)
  })
  afterEach(() => {
    if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
    else delete (process.stdout as { isTTY?: boolean }).isTTY
  })

  it('trims every run in a bare json list', async () => {
    const result = await cli(['runs', 'demo', '--fields', 'id,status'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.map(line => JSON.parse(line))).toEqual([[{ id: 'run-1', status: 'completed' }, { id: 'run-2', status: 'failed' }]])
  })

  it('trims every jsonl line to the fields asked, without the stamped project or the run kind', async () => {
    const result = await cli(['runs', 'demo', '--format', 'jsonl', '--fields', 'id,status'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.map(line => JSON.parse(line))).toEqual([{ id: 'run-1', status: 'completed' }, { id: 'run-2', status: 'failed' }])
  })

  it('keeps total and nextCursor on a trimmed json page', async () => {
    const result = await cli(['technical-aeo', 'crawl-pages', 'demo', '--fields', 'pages.url'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.map(line => JSON.parse(line))).toEqual([{
      pages: [{ url: 'https://example.com/' }, { url: 'https://example.com/pricing' }],
      total: 1000,
      nextCursor: 'page-2',
    }])
  })

  it('keeps the jsonl header line with its kind, total and nextCursor, and trims the rows', async () => {
    const result = await cli(['technical-aeo', 'crawl-pages', 'demo', '--format', 'jsonl', '--fields', 'url,indexable'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.map(line => JSON.parse(line))).toEqual([
      { kind: 'technical-aeo-crawl-pages-header', total: 1000, nextCursor: 'page-2' },
      { url: 'https://example.com/', indexable: true },
      { url: 'https://example.com/pricing', indexable: false },
    ])
  })

  it('accepts a field only the header has, and a typo prints nothing at all, header included', async () => {
    const headerOnly = await cli(['technical-aeo', 'crawl-pages', 'demo', '--format', 'jsonl', '--fields', 'inventorySummary'])
    expect(headerOnly.exitCode).toBe(0)
    expect(headerOnly.stdout.map(line => JSON.parse(line))).toEqual([
      { kind: 'technical-aeo-crawl-pages-header', inventorySummary: { pages: 1000, indexable: 812 }, total: 1000, nextCursor: 'page-2' },
      {},
      {},
    ])

    const typo = await cli(['technical-aeo', 'crawl-pages', 'demo', '--format', 'jsonl', '--fields', 'urll'])
    expect(typo.exitCode).toBe(1)
    expect(typo.stdout).toEqual([])
    expect(JSON.parse(typo.stderr).error).toMatchObject({ code: 'CLI_USAGE_ERROR', details: { field: 'urll' } })
  })

  it('refuses --fields on a write before anything is written, so a one-time result is never lost', async () => {
    const result = await cli(['key', 'create', '--name', 'agent', '--fields', 'typo'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toEqual([])
    expect(mockCreateApiKey).not.toHaveBeenCalled()
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'CLI_USAGE_ERROR',
      message: '--fields works only on commands that read stored data; "key create" changes state, so it prints its whole result. Drop --fields.',
      details: { option: 'fields', command: 'key.create', access: 'write' },
    })
  })

  it('refuses --fields on a live provider read before the call is made', async () => {
    const result = await cli(['doctor', '--fields', 'checks.id'])
    expect(result.exitCode).toBe(1)
    expect(mockDoctor).not.toHaveBeenCalled()
    expect(JSON.parse(result.stderr).error).toMatchObject({ code: 'CLI_USAGE_ERROR', details: { option: 'fields', command: 'doctor', access: 'live' } })
  })

  it('refuses a field no run has, lists the fields that exist, and prints nothing', async () => {
    const result = await cli(['runs', 'demo', '--fields', 'id,stauts'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toEqual([])
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'CLI_USAGE_ERROR',
        message: 'Unknown field "stauts". Fields: createdAt, error, id, kind, status, trigger',
        details: { option: 'fields', field: 'stauts', available: ['createdAt', 'error', 'id', 'kind', 'status', 'trigger'] },
      },
    })
  })
})

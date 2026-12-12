import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// --fields through runCli on real list commands, with the API client mocked:
// a bare list (`runs`) and a cursor-paged envelope with a JSONL header line
// (`technical-aeo crawl-pages`), each in json and jsonl.

const mockListRuns = vi.fn()
const mockCrawlPages = vi.fn()
const mockCreateApiKey = vi.fn()
const mockDoctor = vi.fn()
const mockPropertyEvidence = vi.fn()
const mockOverview = vi.fn()
const mockCommitQueryTracking = vi.fn()
const mockResultsExport = vi.fn()
const mockGetProjectOverviews = vi.fn()
const mockSearchProject = vi.fn()
const agentClient = {
  listAgentProviders: vi.fn(),
  listAgentConversations: vi.fn(),
  getAgentConversation: vi.fn(),
  createAgentConversation: vi.fn(),
  listAgentMemory: vi.fn(),
  setAgentMemory: vi.fn(),
  forgetAgentMemory: vi.fn(),
  getAgentTranscript: vi.fn(),
  resetAgentTranscript: vi.fn(),
}

vi.mock('../src/client.js', () => ({
  createApiClient: () => ({
    listRuns: mockListRuns,
    getTechnicalAeoCrawlPages: mockCrawlPages,
    createApiKey: mockCreateApiKey,
    getDoctor: mockDoctor,
    getProjectDoctor: mockDoctor,
    getMeasurementPropertyEvidence: mockPropertyEvidence,
    getMeasurementOverview: mockOverview,
    commitQueryTracking: mockCommitQueryTracking,
    downloadResultsExport: mockResultsExport,
    getProjectOverviews: mockGetProjectOverviews,
    searchProject: mockSearchProject,
    ...agentClient,
  }),
}))

const { runCli } = await import('../src/cli.js')
const { CliError } = await import('../src/cli-error.js')
const { buildCliCatalog } = await import('../src/cli-catalog.js')
const { REGISTERED_CLI_COMMANDS } = await import('../src/cli-commands.js')

const FIELDS_NOT_APPLIED = {
  notice: { code: 'FIELDS_NOT_APPLIED', message: '--fields was not applied: this command printed no JSON document or JSONL record to trim' },
}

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

// Advanced property evidence nests its page: the cursor sits beside the
// evidence rows, not at the top of the document.
const propertyEvidence = {
  property: { targetKey: 'harbor-view', label: 'Harbor View' },
  queryClass: 'non-brand',
  measurement: { state: 'measured', displayedRunId: 'run-9' },
  evidence: {
    items: [
      { url: 'https://example.com/a', cited: true, queryText: 'emergency dentist' },
      { url: 'https://example.com/b', cited: false, queryText: 'teeth whitening' },
    ],
    nextCursor: 'evidence-2',
    totalEstimate: 140,
  },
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

  it('keeps the cursor of a page nested in the document, as Advanced property evidence nests it', async () => {
    mockPropertyEvidence.mockResolvedValue(propertyEvidence)
    const result = await cli(['measurement-plan', 'property-evidence', 'demo', '--target-key', 'harbor-view', '--fields', 'evidence.items.url'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.map(line => JSON.parse(line))).toEqual([{
      evidence: {
        items: [{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }],
        nextCursor: 'evidence-2',
        totalEstimate: 140,
      },
    }])
  })

  it('trims the stored Advanced overview, and still refuses an Advanced write before it is sent', async () => {
    mockOverview.mockResolvedValue({ properties: [{ targetKey: 'harbor-view', label: 'Harbor View', mentionRate: 0.5 }], nextCursor: null })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-fields-overview-'))
    const input = path.join(dir, 'overview.json')
    fs.writeFileSync(input, JSON.stringify({ scope: 'all' }))
    const overview = await cli(['measurement-plan', 'advanced', 'demo', 'overview', input, '--fields', 'properties.targetKey'])
    fs.rmSync(dir, { recursive: true, force: true })
    expect(overview.stderr).toBe('')
    expect(overview.exitCode).toBe(0)
    expect(overview.stdout.map(line => JSON.parse(line))).toEqual([{ properties: [{ targetKey: 'harbor-view' }], nextCursor: null }])

    const commit = await cli(['measurement-plan', 'advanced', 'demo', 'query-commit', '--fields', 'typo'])
    expect(commit.exitCode).toBe(1)
    expect(mockCommitQueryTracking).not.toHaveBeenCalled()
    expect(JSON.parse(commit.stderr).error).toMatchObject({ code: 'CLI_USAGE_ERROR', details: { option: 'fields', command: 'measurement-plan.advanced', access: 'write' } })
  })

  it('refuses --fields before an export writes its file, so a typo never replaces a file', async () => {
    mockResultsExport.mockResolvedValue({ filename: 'results.json', content: '{"observations":[]}' })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-fields-export-'))
    const target = path.join(dir, 'results.json')
    fs.writeFileSync(target, '{"kept":true}')
    try {
      const result = await cli(['results', 'export', 'demo', '--output', target, '--fields', 'typo'])
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toEqual([])
      expect(mockResultsExport).not.toHaveBeenCalled()
      expect(fs.readFileSync(target, 'utf-8')).toBe('{"kept":true}')
      expect(JSON.parse(result.stderr).error).toEqual({
        code: 'CLI_USAGE_ERROR',
        message: '--fields works only on output a command prints; "results export" writes a file first, so a field typo would be found after the file was written. Drop --fields.',
        details: { option: 'fields', command: 'results.export', writesLocalFile: true },
      })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prints an empty project list as a JSON list it can trim, with no notice', async () => {
    mockGetProjectOverviews.mockResolvedValue([])
    const result = await cli(['overview', '--all', '--fields', 'project'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEqual(['[]'])
    expect(result.stderr).toBe('')
  })

  it('reads nothing after -- as --fields, the way the command reads its arguments', async () => {
    const hits = { query: '--fields', totalHits: 0, truncated: false, hits: [] }
    mockSearchProject.mockResolvedValue(hits)
    const result = await cli(['search', 'demo', '--', '--fields'])
    expect(result.exitCode).toBe(0)
    expect(mockSearchProject).toHaveBeenCalledWith('demo', { q: '--fields', limit: undefined })
    expect(result.stdout.map(line => JSON.parse(line))).toEqual([hits])
    expect(result.stderr).toBe('')
  })

  it('keeps help in its line form under CANONRY_FORMAT=jsonl, one trimmed line per command', async () => {
    process.env.CANONRY_FORMAT = 'jsonl'
    const result = await cli(['help', '--fields', 'root'])
    expect(result.exitCode).toBe(0)
    const catalog = buildCliCatalog(REGISTERED_CLI_COMMANDS)
    expect(result.stdout.map(line => JSON.parse(line))).toEqual(catalog.groups.flatMap(group => group.commands.map(() => ({ root: group.root }))))
  })

  it('prints what it cannot trim whole, such as an export sent to stdout, and says so on stderr', async () => {
    mockResultsExport.mockResolvedValue({ filename: 'results.json', content: '{"observations":[]}' })
    const result = await cli(['results', 'export', 'demo', '--output', '-', '--fields', 'observations'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEqual(['{"observations":[]}'])
    expect(JSON.parse(result.stderr)).toEqual(FIELDS_NOT_APPLIED)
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

describe('agent commands report a failed call through the CLI', () => {
  const exitCodeBefore = process.exitCode
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CANONRY_FORMAT
    Object.defineProperty(process.stdout, 'isTTY', { value: undefined, configurable: true, writable: true })
  })
  afterEach(() => {
    process.exitCode = exitCodeBefore
    if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
    else delete (process.stdout as { isTTY?: boolean }).isTTY
  })

  // A handler that printed its own error and returned left runCli reporting
  // success: exit 0, a FIELDS_NOT_APPLIED notice after the error, telemetry
  // counting a success and the setup nudge printed.
  it.each([
    [['agent', 'providers', 'demo', '--fields', 'providers.id'], 'listAgentProviders'],
    [['agent', 'conversations', 'list', 'demo', '--fields', 'conversations.id'], 'listAgentConversations'],
    [['agent', 'conversations', 'show', 'demo', '--id', 'c1', '--fields', 'messages'], 'getAgentConversation'],
    [['agent', 'memory', 'list', 'demo', '--fields', 'entries.key'], 'listAgentMemory'],
    [['agent', 'transcript', 'demo', '--fields', 'messages'], 'getAgentTranscript'],
    [['agent', 'conversations', 'new', 'demo'], 'createAgentConversation'],
    [['agent', 'memory', 'set', 'demo', '--key', 'icp', '--value', 'agencies'], 'setAgentMemory'],
    [['agent', 'memory', 'forget', 'demo', '--key', 'icp'], 'forgetAgentMemory'],
    [['agent', 'reset', 'demo'], 'resetAgentTranscript'],
  ] as const)('%j exits 1 with the one JSON error', async (args, method) => {
    agentClient[method].mockRejectedValue(new CliError({ code: 'FORBIDDEN', message: 'forbidden', exitCode: 1 }))
    const result = await cli([...args])
    expect(agentClient[method]).toHaveBeenCalledTimes(1)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toEqual([])
    expect(result.stderr).toBe('{"error":{"code":"FORBIDDEN","message":"forbidden"}}')
  })

  it('exits 1 on a field the providers list does not have, with no notice after the error', async () => {
    agentClient.listAgentProviders.mockResolvedValue({
      defaultProvider: 'claude',
      providers: [{ id: 'claude', label: 'Claude', defaultModel: 'sonnet', configured: true, keySource: 'config' }],
    })
    const result = await cli(['agent', 'providers', 'demo', '--fields', 'typo'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toEqual([])
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'CLI_USAGE_ERROR',
        message: 'Unknown field "typo". Fields: defaultProvider, providers',
        details: { option: 'fields', field: 'typo', available: ['defaultProvider', 'providers'] },
      },
    })
  })
})

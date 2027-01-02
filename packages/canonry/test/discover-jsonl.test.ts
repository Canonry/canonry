import { mockApiClient } from './helpers/mock-api-client.js'
import type { DiscoveryRunStartResponse } from '../src/client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import type { DiscoveryPromotePreview, DiscoveryPromoteResult, DiscoverySessionDetailDto, DiscoverySessionDto } from '@canonry/canonry-contracts'

const mockListDiscoverySessions = vi.fn()
const mockGetDiscoverySession = vi.fn()
const mockTriggerDiscoveryRun = vi.fn()
const mockPreviewDiscoveryPromote = vi.fn()
const mockPromoteDiscovery = vi.fn()

mockApiClient(() => ({
  listDiscoverySessions: mockListDiscoverySessions,
  getDiscoverySession: mockGetDiscoverySession,
  triggerDiscoveryRun: mockTriggerDiscoveryRun,
  previewDiscoveryPromote: mockPreviewDiscoveryPromote,
  promoteDiscovery: mockPromoteDiscovery,
}))

const { discoverList, discoverShow, discoverProbe, discoverRun, discoverPromotePreview, discoverPromote } = await import('../src/commands/discover.js')

function session(id: string): DiscoverySessionDto {
  return {
    id,
    projectId: 'proj-1',
    status: 'completed',
    probeCount: 2,
    citedCount: 1,
    aspirationalCount: 0,
    wastedCount: 1,
    competitorMap: [],
    createdAt: '2026-05-01T00:00:00.000Z',
  }
}

function probe(query: string, bucket: DiscoverySessionDetailDto['probes'][number]['bucket']) {
  return {
    id: `probe-${query}`,
    sessionId: 'sess-1',
    projectId: 'proj-1',
    query,
    bucket,
    citationState: 'cited' as const,
    answerMentioned: null,
    citedDomains: ['example.com'],
    createdAt: '2026-05-01T00:00:00.000Z',
  }
}

const detail: DiscoverySessionDetailDto = {
  ...session('sess-1'),
  probes: [probe('best crm', 'cited'), probe('cheap crm', 'wasted-surface')],
}

describe('discoverList --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one self-contained session per line, each tagged with project', async () => {
    const sessions = [session('sess-a'), session('sess-b'), session('sess-c')]
    mockListDiscoverySessions.mockResolvedValue(sessions)
    const lines = await captureJsonl(() => discoverList('demo', { format: 'jsonl' }))
    expect(lines).toHaveLength(3)
    const records = lines.map(l => JSON.parse(l))
    expect(records.map(r => r.id)).toEqual(['sess-a', 'sess-b', 'sess-c'])
    expect(records.every(r => r.project === 'demo')).toBe(true)
    // Record fields survive — the record is spread last so its own fields win.
    expect(records[0]).toMatchObject({ project: 'demo', id: 'sess-a', status: 'completed' })
  })

  it('empty collection emits nothing', async () => {
    mockListDiscoverySessions.mockResolvedValue([])
    const lines = await captureJsonl(() => discoverList('demo', { format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('--format json is unchanged — prints the full session array envelope', async () => {
    const sessions = [session('sess-a'), session('sess-b')]
    mockListDiscoverySessions.mockResolvedValue(sessions)
    const output = await captureLog(() => discoverList('demo', { format: 'json' }))
    expect(JSON.parse(output)).toEqual(sessions)
  })
})

describe('discoverShow --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('streams probes one per line, each stamped with project + sessionId', async () => {
    mockGetDiscoverySession.mockResolvedValue(detail)
    const lines = await captureJsonl(() => discoverShow('demo', 'sess-1', { format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    expect(records.map(r => r.query)).toEqual(['best crm', 'cheap crm'])
    expect(records.every(r => r.project === 'demo' && r.sessionId === 'sess-1')).toBe(true)
    expect(records[0]).toMatchObject({
      project: 'demo',
      sessionId: 'sess-1',
      query: 'best crm',
      bucket: 'cited',
      citationState: 'cited',
    })
  })

  it('session with no probes emits nothing', async () => {
    mockGetDiscoverySession.mockResolvedValue({ ...session('sess-1'), probes: [] })
    const lines = await captureJsonl(() => discoverShow('demo', 'sess-1', { format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('--format json is unchanged — prints the full session detail envelope', async () => {
    mockGetDiscoverySession.mockResolvedValue(detail)
    const output = await captureLog(() => discoverShow('demo', 'sess-1', { format: 'json' }))
    expect(JSON.parse(output)).toEqual(detail)
  })
})

describe('discoverProbe --format jsonl (alias of show)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('streams probes one per line with the same project + sessionId stamp', async () => {
    mockGetDiscoverySession.mockResolvedValue(detail)
    const lines = await captureJsonl(() => discoverProbe('demo', 'sess-1', { format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    expect(records.every(r => r.project === 'demo' && r.sessionId === 'sess-1')).toBe(true)
    expect(records.map(r => r.query)).toEqual(['best crm', 'cheap crm'])
  })

  it('--format json is unchanged — prints the full session detail envelope', async () => {
    mockGetDiscoverySession.mockResolvedValue(detail)
    const output = await captureLog(() => discoverProbe('demo', 'sess-1', { format: 'json' }))
    expect(JSON.parse(output)).toEqual(detail)
  })
})

const start: DiscoveryRunStartResponse = {
  runId: 'run-1',
  sessionId: 'sess-1',
  status: 'running',
  consolidated: false,
}

const preview: DiscoveryPromotePreview = {
  sessionId: 'sess-1',
  projectId: 'proj-1',
  status: 'completed',
  queriesByBucket: {
    cited: ['best crm', 'crm for startups'],
    aspirational: ['enterprise crm'],
    'wasted-surface': ['cheap crm'],
  },
  suggestedCompetitors: [
    { domain: 'rival.com', hits: 4, competitorType: 'direct-competitor', sources: [{ domain: 'offers.rival.com', hits: 4, competitorType: 'direct-competitor' }] },
  ],
  skippedCompetitors: [
    {
      domain: 'pagehost.com',
      hits: 3,
      competitorType: 'direct-competitor',
      sources: [
        { domain: 'a.pagehost.com', hits: 2, competitorType: 'direct-competitor' },
        { domain: 'b.pagehost.com', hits: 1, competitorType: 'direct-competitor' },
      ],
      reason: 'shared-host',
      message: 'pagehost.com was cited as 2 different subdomains (a.pagehost.com, b.pagehost.com), which may be different sites on one shared host',
    },
  ],
}

const promoteResult: DiscoveryPromoteResult = {
  sessionId: 'sess-1',
  projectId: 'proj-1',
  promoted: { queries: ['best crm'], competitors: ['rival.com'] },
  skipped: { queries: ['crm for startups'], competitors: ['pagehost.com', 'tracked.com'] },
  competitorDetails: {
    promoted: preview.suggestedCompetitors,
    skipped: [
      ...preview.skippedCompetitors,
      { domain: 'tracked.com', hits: 2, competitorType: 'direct-competitor', sources: [{ domain: 'tracked.com', hits: 2, competitorType: 'direct-competitor' }], reason: 'already-tracked', message: 'tracked.com is already tracked' },
    ],
  },
}

describe('discoverRun (no-wait) — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockTriggerDiscoveryRun.mockResolvedValue(start)
  })

  it('starts discovery only for valid thresholds and emits the same JSON and JSONL document', async () => {
    const { DISCOVER_CLI_COMMANDS } = await import('../src/cli-commands/discover.js')
    const { dispatchRegisteredCommand } = await import('../src/cli-dispatch.js')
    async function startDiscovery(command: string, threshold: string, format: string) {
      await dispatchRegisteredCommand([
        'discover', command, 'demo', '--icp', 'crm buyers', '--dedup-threshold=' + threshold, '--format', format,
      ], 'json', DISCOVER_CLI_COMMANDS)
    }
    for (const value of ['0.95junk', '', '0x1', '1e999', '1.1']) {
      await expect(startDiscovery('run', value, 'json')).rejects.toMatchObject({
        code: 'CLI_USAGE_ERROR', exitCode: 1, details: { command: 'discover.run', option: 'dedup-threshold', value },
      })
    }
    await expect(startDiscovery('seed', 'Infinity', 'jsonl')).rejects.toMatchObject({
      code: 'CLI_USAGE_ERROR', details: { command: 'discover.seed', option: 'dedup-threshold', value: 'Infinity' },
    })
    expect(mockTriggerDiscoveryRun).not.toHaveBeenCalled()
    const jsonOut = await captureLog(() => startDiscovery('run', '95e-2', 'json'))
    const jsonlOut = await captureLog(() => startDiscovery('seed', '0', 'jsonl'))
    expect(mockTriggerDiscoveryRun).toHaveBeenNthCalledWith(1, 'demo', { icpDescription: 'crm buyers', dedupThreshold: 0.95 })
    expect(mockTriggerDiscoveryRun).toHaveBeenNthCalledWith(2, 'demo', { icpDescription: 'crm buyers', dedupThreshold: 0 })

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(start)
    expect(jsonlOut).not.toMatch(/Discovery run started/)
    expect(jsonlOut).not.toMatch(/Tail:/)
  })

  it('no format → human text output is unchanged (prints the started headline)', async () => {
    const out = await captureLog(() => discoverRun('demo', { icp: 'crm buyers' }))
    expect(out).toMatch(/Discovery run started: run-1/)
    expect(out).toMatch(/Session: sess-1/)
    // Human path must not emit the JSON envelope.
    expect(() => JSON.parse(out)).toThrow()
  })
})

describe('discoverPromotePreview — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPreviewDiscoveryPromote.mockResolvedValue(preview)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => discoverPromotePreview('demo', 'sess-1', { format: 'json' }))
    const jsonlOut = await captureLog(() => discoverPromotePreview('demo', 'sess-1', { format: 'jsonl' }))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(preview)
    expect(jsonlOut).not.toMatch(/Promote preview for session/)
    expect(jsonlOut).not.toMatch(/Suggested new competitors/)
  })

  it('no format → human text output is unchanged (prints the decorated preview)', async () => {
    const out = await captureLog(() => discoverPromotePreview('demo', 'sess-1', {}))
    expect(out).toMatch(/Promote preview for session sess-1/)
    // The cited host a stored domain comes from, and why an eligible one is left out.
    expect(out).toContain('    - rival.com (4 hits, direct-competitor) (from offers.rival.com)')
    expect(out).toContain('    ! pagehost.com (shared-host): pagehost.com was cited as 2 different subdomains')
    expect(() => JSON.parse(out)).toThrow()
  })
})

describe('discoverPromote — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPromoteDiscovery.mockResolvedValue(promoteResult)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => discoverPromote('demo', 'sess-1', { format: 'json' }))
    const jsonlOut = await captureLog(() => discoverPromote('demo', 'sess-1', { format: 'jsonl' }))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(promoteResult)
    expect(jsonlOut).not.toMatch(/Promoted discovery session/)
    expect(jsonlOut).not.toMatch(/Queries:/)
  })

  it('no format → human text output is unchanged (prints the decorated result)', async () => {
    const out = await captureLog(() => discoverPromote('demo', 'sess-1', {}))
    expect(out).toMatch(/Promoted discovery session sess-1/)
    expect(out).toContain('  Competitors: 1 added, 1 already tracked, 1 left out')
    expect(out).toContain('    + rival.com (from offers.rival.com)')
    expect(out).toContain('    ! pagehost.com (shared-host): ')
    expect(out).not.toContain('tracked.com (already-tracked)')
    expect(() => JSON.parse(out)).toThrow()
  })
})

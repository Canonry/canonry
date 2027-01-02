import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import type { BacklinkListResponse, BacklinksInstallStatusDto, CcCachedRelease } from '@canonry/canonry-contracts'

const mockBacklinksDomains = vi.fn()
const mockBacklinksCachedReleases = vi.fn()
const mockBacklinksStatus = vi.fn()

mockApiClient(() => ({
  backlinksDomains: mockBacklinksDomains,
  backlinksCachedReleases: mockBacklinksCachedReleases,
  backlinksStatus: mockBacklinksStatus,
}))

const { backlinksList, backlinksReleases, backlinksDoctor } = await import('../src/commands/backlinks.js')

const listResponse: BacklinkListResponse = {
  source: 'commoncrawl',
  summary: {
    source: 'commoncrawl',
    projectId: 'proj-1',
    release: 'CC-MAIN-2026-05',
    targetDomain: 'example.com',
    totalLinkingDomains: 2,
    totalHosts: 7,
    top10HostsShare: '1.000000',
    queriedAt: '2026-04-28T00:00:00.000Z',
  },
  total: 2,
  rows: [
    { source: 'commoncrawl', linkingDomain: 'partner-a.com', numHosts: 4 },
    { source: 'commoncrawl', linkingDomain: 'partner-b.com', numHosts: 3 },
  ],
}

const cachedReleases: CcCachedRelease[] = [
  { release: 'CC-MAIN-2026-05', syncStatus: 'ready', bytes: 1024, lastUsedAt: '2026-04-28T00:00:00.000Z' },
  { release: 'CC-MAIN-2026-01', syncStatus: 'ready', bytes: 2048, lastUsedAt: null },
]

describe('backlinksList --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one self-contained linking-domain record per line, each carrying project + release + targetDomain', async () => {
    mockBacklinksDomains.mockResolvedValue(listResponse)
    const lines = await captureJsonl(() => backlinksList({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    // Context injected from the envelope so each line stands alone.
    expect(records[0]).toMatchObject({
      project: 'demo',
      release: 'CC-MAIN-2026-05',
      targetDomain: 'example.com',
      linkingDomain: 'partner-a.com',
      numHosts: 4,
    })
    expect(records[1]).toMatchObject({
      project: 'demo',
      release: 'CC-MAIN-2026-05',
      targetDomain: 'example.com',
      linkingDomain: 'partner-b.com',
      numHosts: 3,
    })
  })

  it('emits nothing when there are no rows', async () => {
    mockBacklinksDomains.mockResolvedValue({ source: 'commoncrawl', summary: listResponse.summary, total: 0, rows: [] })
    const lines = await captureJsonl(() => backlinksList({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('emits nothing when there is no ready release (summary null, rows empty)', async () => {
    mockBacklinksDomains.mockResolvedValue({ source: 'commoncrawl', summary: null, total: 0, rows: [] })
    const lines = await captureJsonl(() => backlinksList({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('leaves --format json output unchanged (full envelope)', async () => {
    mockBacklinksDomains.mockResolvedValue(listResponse)
    const output = await captureLog(() => backlinksList({ project: 'demo', format: 'json' }))
    expect(JSON.parse(output)).toEqual(listResponse)
  })
})

describe('backlinksReleases --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one bare cached-release record per line — no project tag (global workspace scope)', async () => {
    mockBacklinksCachedReleases.mockResolvedValue(cachedReleases)
    const lines = await captureJsonl(() => backlinksReleases({ format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    // Records self-identify by `release`; no `project` tag is injected.
    expect(records.every(r => !('project' in r))).toBe(true)
    expect(records[0]).toEqual(cachedReleases[0])
    expect(records[1]).toEqual(cachedReleases[1])
  })

  it('emits nothing when there are no cached releases', async () => {
    mockBacklinksCachedReleases.mockResolvedValue([])
    const lines = await captureJsonl(() => backlinksReleases({ format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('leaves --format json output unchanged (full array)', async () => {
    mockBacklinksCachedReleases.mockResolvedValue(cachedReleases)
    const output = await captureLog(() => backlinksReleases({ format: 'json' }))
    expect(JSON.parse(output)).toEqual(cachedReleases)
  })
})

const status: BacklinksInstallStatusDto = {
  duckdbInstalled: true,
  duckdbVersion: '1.1.0',
  duckdbSpec: 'duckdb@1.1.0',
  pluginDir: '/home/u/.canonry/plugins',
}

describe('backlinksDoctor — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockBacklinksStatus.mockResolvedValue(status)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => backlinksDoctor({ format: 'json' }))
    const jsonlOut = await captureLog(() => backlinksDoctor({ format: 'jsonl' }))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(status)
    expect(jsonlOut).not.toMatch(/DuckDB: installed/)
  })

  it('no format → human status block is unchanged', async () => {
    const out = await captureLog(() => backlinksDoctor({}))
    expect(out).toMatch(/DuckDB: installed/)
    expect(out).toMatch(/Version: 1\.1\.0/)
    expect(() => JSON.parse(out)).toThrow()
  })
})

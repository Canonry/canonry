import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import type { TimelineDto } from '../src/client.js'

const mockGetTimeline = vi.fn()

mockApiClient(() => ({
  getTimeline: mockGetTimeline,
}))

const { showEvidence } = await import('../src/commands/evidence.js')

const timeline: TimelineDto[] = [
  {
    query: 'best widgets',
    runs: [
      { runId: 'r1', createdAt: '2026-04-28T00:00:00.000Z', citationState: 'not-cited', transition: 'new' },
      { runId: 'r2', createdAt: '2026-04-29T00:00:00.000Z', citationState: 'cited', transition: 'emerging' },
    ],
  },
  {
    query: 'top gizmos',
    runs: [
      { runId: 'r3', createdAt: '2026-04-29T00:00:00.000Z', citationState: 'not-cited', transition: 'lost' },
    ],
  },
]

describe('showEvidence — jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('format=jsonl emits one self-contained record per tracked query', async () => {
    mockGetTimeline.mockResolvedValue(timeline)
    const lines = await captureJsonl(() => showEvidence('demo', 'jsonl'))
    expect(lines).toHaveLength(2)
    // Each line parses on its own.
    const records = lines.map(l => JSON.parse(l))
    expect(records[0]).toMatchObject({ project: 'demo', query: 'best widgets', cited: true })
    expect(records[1]).toMatchObject({ project: 'demo', query: 'top gizmos', cited: false })
    // The full enriched TimelineDto rides each line.
    expect(records[0].runs).toHaveLength(2)
  })

  it('format=jsonl derives cited from the latest run, not any run', async () => {
    // First run is cited, latest is not — `cited` must read the last run.
    mockGetTimeline.mockResolvedValue([
      {
        query: 'fading query',
        runs: [
          { runId: 'a', createdAt: '2026-04-01T00:00:00.000Z', citationState: 'cited', transition: 'new' },
          { runId: 'b', createdAt: '2026-04-02T00:00:00.000Z', citationState: 'not-cited', transition: 'lost' },
        ],
      },
    ] satisfies TimelineDto[])
    const lines = await captureJsonl(() => showEvidence('demo', 'jsonl'))
    expect(JSON.parse(lines[0]!).cited).toBe(false)
  })

  it('format=jsonl reads a query no answer measured as cited null, not false', async () => {
    // Local returns no sources: the latest run is not measured, never a miss.
    mockGetTimeline.mockResolvedValue([
      {
        query: 'local only',
        runs: [
          { runId: 'a', createdAt: '2026-04-01T00:00:00.000Z', citationState: 'cited', transition: 'new' },
          { runId: 'b', createdAt: '2026-04-02T00:00:00.000Z', citationState: 'not-measured', transition: 'not-measured' },
        ],
      },
    ] satisfies TimelineDto[])
    const lines = await captureJsonl(() => showEvidence('demo', 'jsonl'))
    expect(JSON.parse(lines[0]!).cited).toBeNull()
  })

  it('human output labels a not-measured query and leaves it out of the cited base', async () => {
    mockGetTimeline.mockResolvedValue([
      { query: 'cited query', runs: [{ runId: 'a', createdAt: '2026-04-02T00:00:00.000Z', citationState: 'cited', transition: 'new' }] },
      { query: 'local only', runs: [{ runId: 'a', createdAt: '2026-04-02T00:00:00.000Z', citationState: 'not-measured', transition: 'not-measured' }] },
      { query: 'never answered', runs: [] },
    ] satisfies TimelineDto[])
    const out = await captureLog(() => showEvidence('demo'))
    expect(out).toContain('  · not measured (no sources)  local only')
    expect(out).toContain('  Queries: 3')
    // Out of the one query whose latest answers carried sources.
    expect(out).toContain('  Cited:    1 / 1')
    expect(out).toContain('  Not measured: 1 (no answer carried sources)')
  })

  it('format=jsonl writes nothing for an empty timeline', async () => {
    mockGetTimeline.mockResolvedValue([])
    const lines = await captureJsonl(() => showEvidence('demo', 'jsonl'))
    expect(lines).toHaveLength(0)
  })

  it('format=json is unchanged — prints the full enriched envelope', async () => {
    mockGetTimeline.mockResolvedValue(timeline)
    const output = await captureLog(() => showEvidence('demo', 'json'))
    expect(JSON.parse(output)).toEqual([
      { ...timeline[0], cited: true },
      { ...timeline[1], cited: false },
    ])
  })
})

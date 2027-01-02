import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import type { InsightDto } from '@canonry/canonry-contracts'

const mockGetInsights = vi.fn()
const mockDismissInsight = vi.fn()

mockApiClient(() => ({
  getInsights: mockGetInsights,
  dismissInsight: mockDismissInsight,
}))

const { listInsights, dismissInsight } = await import('../src/commands/insights.js')

const insights: InsightDto[] = [
  {
    id: 'insight-1',
    projectId: 'proj-1',
    runId: 'run-1',
    type: 'regression',
    severity: 'critical',
    title: 'Lost citation for "best crm"',
    query: 'best crm',
    provider: 'openai',
    recommendation: {
      action: 'publish-comparison',
      target: 'example.com/crm',
      reason: 'Competitor now ranks where you did',
    },
    dismissed: false,
    createdAt: '2026-05-28T00:00:00.000Z',
  },
  {
    id: 'insight-2',
    projectId: 'proj-1',
    runId: null,
    type: 'competitor-gained',
    severity: 'high',
    title: 'Competitor surged on "crm pricing"',
    query: 'crm pricing',
    provider: 'gemini',
    cause: {
      cause: 'New comparison content',
      competitorDomain: 'rival.com',
    },
    dismissed: false,
    createdAt: '2026-05-28T00:00:00.000Z',
  },
]

describe('listInsights — jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('format=jsonl emits one self-contained record per line', async () => {
    mockGetInsights.mockResolvedValue(insights)
    const lines = await captureJsonl(() => listInsights('demo', { format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    // Each line parses on its own — no envelope to unwrap.
    const records = lines.map(l => JSON.parse(l))
    expect(records[0]).toMatchObject({
      project: 'demo',
      recommendation: {
        action: 'publish-comparison',
        target: 'example.com/crm',
        reason: 'Competitor now ranks where you did',
      },
      id: 'insight-1',
      type: 'regression',
      severity: 'critical',
      title: 'Lost citation for "best crm"',
      runId: 'run-1',
    })
    expect(records[1]).toMatchObject({
      project: 'demo',
      id: 'insight-2',
      type: 'competitor-gained',
      severity: 'high',
      runId: null,
    })
  })

  it('empty collection → emitJsonl writes nothing', async () => {
    mockGetInsights.mockResolvedValue([])
    const lines = await captureJsonl(() => listInsights('demo', { format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('forwards dismissed + runId filters to the client', async () => {
    mockGetInsights.mockResolvedValue([])
    await captureJsonl(() =>
      listInsights('demo', { format: 'jsonl', dismissed: true, runId: 'run-9' }),
    )
    expect(mockGetInsights).toHaveBeenCalledWith('demo', { dismissed: true, runId: 'run-9' })
  })

  it('format=json is unchanged — prints the full envelope exactly as before', async () => {
    mockGetInsights.mockResolvedValue(insights)
    const output = await captureLog(() => listInsights('demo', { format: 'json' }))
    // The json branch prints the bare InsightDto[] envelope, no project tag.
    expect(JSON.parse(output)).toEqual(insights)
  })
})

const result = { ok: true }

describe('dismissInsight — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDismissInsight.mockResolvedValue(result)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => dismissInsight('demo', 'insight-1', { format: 'json' }))
    const jsonlOut = await captureLog(() => dismissInsight('demo', 'insight-1', { format: 'jsonl' }))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(result)
    expect(jsonlOut).not.toMatch(/dismissed\./)
  })

  it('no format → human confirmation line is unchanged', async () => {
    const out = await captureLog(() => dismissInsight('demo', 'insight-1', {}))
    expect(out).toBe('Insight insight-1 dismissed.')
  })
})

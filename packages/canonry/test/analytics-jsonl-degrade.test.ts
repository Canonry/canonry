import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureLog } from './helpers/command-output.js'
import type { BrandMetricsDto, GapAnalysisDto, SourceBreakdownDto } from '@canonry/canonry-contracts'

const mockGetMetrics = vi.fn()
const mockGetReport = vi.fn()

mockApiClient(() => ({
  getAnalyticsMetrics: mockGetMetrics,
  getAnalyticsReport: mockGetReport,
}))

const { showAnalytics } = await import('../src/commands/analytics.js')

const metrics: BrandMetricsDto = {
  window: '30d',
  overall: { cited: 3, total: 10, citationRate: 0.3 },
  trend: 'up',
  byProvider: { openai: { cited: 2, total: 5, citationRate: 0.4 } },
  buckets: [{ startDate: '2026-05-01T00:00:00.000Z', endDate: '2026-05-08T00:00:00.000Z', cited: 1, total: 5, citationRate: 0.2, byProvider: { openai: { cited: 1, total: 5, citationRate: 0.2, mentionRate: 0.2, mentionedCount: 1 } } }],
} as unknown as BrandMetricsDto

const gaps: GapAnalysisDto = {
  cited: [],
  gap: [],
  uncited: [],
} as unknown as GapAnalysisDto

const sources: SourceBreakdownDto = {
  overall: [],
} as unknown as SourceBreakdownDto

describe('showAnalytics — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetMetrics.mockResolvedValue(metrics)
    mockGetReport.mockResolvedValue({ metrics, gaps, sources })
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => showAnalytics('demo', { format: 'json' }))
    const jsonlOut = await captureLog(() => showAnalytics('demo', { format: 'jsonl' }))

    // jsonl emits the same JSON document as json — byte-identical, both parseable.
    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toMatchObject({ metrics, gaps, sources })
    expect(jsonlOut).not.toMatch(/Citation Rate Trends/)
    expect(jsonlOut).not.toMatch(/Brand Gap Analysis/)
    expect(jsonlOut).not.toMatch(/Source Origin Breakdown/)
  })

  it('format=jsonl with a single feature emits only that feature, equal to json', async () => {
    const jsonOut = await captureLog(() => showAnalytics('demo', { feature: 'metrics', format: 'json' }))
    const jsonlOut = await captureLog(() => showAnalytics('demo', { feature: 'metrics', format: 'jsonl' }))

    expect(jsonlOut).toBe(jsonOut)
    const parsed = JSON.parse(jsonlOut)
    expect(parsed).toHaveProperty('metrics')
    expect(parsed).not.toHaveProperty('gaps')
    expect(parsed).not.toHaveProperty('sources')
  })

  it('no format → human text output is unchanged (prints the decorated tables)', async () => {
    const out = await captureLog(() => showAnalytics('demo', {}))
    expect(out).toMatch(/Citation Rate Trends/)
    expect(out).toMatch(/Brand Gap Analysis/)
    expect(out).toMatch(/Source Origin Breakdown/)
    // Human path must not emit the JSON envelope.
    expect(() => JSON.parse(out)).toThrow()
  })
})

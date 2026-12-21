import { mockApiClient } from './helpers/mock-api-client.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrandMetricsDto } from '@canonry/canonry-contracts'

const mockGetAnalyticsMetrics = vi.fn()

mockApiClient(() => ({ getAnalyticsMetrics: mockGetAnalyticsMetrics }))

const { dispatchRegisteredCommand } = await import('../src/cli-dispatch.js')
const { OPERATOR_CLI_COMMANDS } = await import('../src/cli-commands/operator.js')

const metrics = {
  window: 'all',
  mentionShareScope: 'non-brand',
  queryClass: 'all',
  topic: { topicId: 't1', name: 'Therapy', membership: 'current' },
  buckets: [],
  overall: { citationRate: 0.5, cited: 2, total: 4, citationNotMeasured: 0, citedTotal: 4, mentionRate: 0.5, mentionedCount: 2 },
  byProvider: {},
  trend: 'stable',
  mentionTrend: 'stable',
  windowChange: { citationRate: null, mentionRate: null, mentionShare: null },
  queryChanges: [],
  basketChanges: [],
  executionIdentityChanges: [],
  referenceBasketRevision: null,
  modelAttribution: {},
  servedModelAttribution: {},
  modelServiceMismatch: {},
  modelPointerChanges: {},
  competitorIdentityChangedAt: null,
  competitorSetChangedAt: null,
} as unknown as BrandMetricsDto

async function run(args: string[], format: 'json' | 'text' = 'text'): Promise<{ output: string; error?: unknown }> {
  let output = ''
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { output += `${parts.join(' ')}\n` })
  try {
    await dispatchRegisteredCommand(args, format, OPERATOR_CLI_COMMANDS)
    return { output }
  } catch (error) {
    return { output, error }
  } finally {
    log.mockRestore()
  }
}

describe('canonry analytics --topic', () => {
  beforeEach(() => {
    mockGetAnalyticsMetrics.mockReset()
    mockGetAnalyticsMetrics.mockResolvedValue(metrics)
  })

  it('passes the topic to the metrics read and names it above the trend', async () => {
    const { output, error } = await run(['analytics', 'demo', '--feature', 'metrics', '--topic', 'Therapy'])
    expect(error).toBeUndefined()
    expect(mockGetAnalyticsMetrics).toHaveBeenCalledWith('demo', undefined, undefined, 'Therapy')
    expect(output).toContain('Topic: Therapy (its current queries only)')
  })

  it('refuses --topic without --feature metrics, before any read', async () => {
    const { error } = await run(['analytics', 'demo', '--topic', 'Therapy'])
    expect(error).toMatchObject({ code: 'CLI_USAGE_ERROR', message: '--topic needs --feature metrics', exitCode: 1 })
    expect(mockGetAnalyticsMetrics).not.toHaveBeenCalled()
  })
})

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  batchDispatchRefusalMessage,
  describeBatchIneligibility,
  ProviderBatchIneligibilityReasons,
  resolveRunDispatchModes,
  summarizeRunUsage,
} from '../src/run-dispatch.js'
import { projectDtoSchema, projectUpsertRequestSchema } from '../src/project.js'
import { configSpecSchema } from '../src/config-schema.js'
import { runDetailDtoSchema, runDtoSchema, runTriggerRequestSchema } from '../src/run.js'
import type { SnapshotUsage } from '../src/provider-batch.js'

it('normalizes duplicate provider names and preserves both decisions through JSON', () => {
  const resolution = resolveRunDispatchModes({
    trigger: 'scheduled',
    requestedMode: null,
    scoped: false,
    providers: ['CLAUDE', '__proto__', 'constructor', 'Claude'],
    expectedSlots: [
      { provider: 'claude', requestedModel: 'claude-sonnet-4-6' },
      { provider: '__proto__', requestedModel: 'custom' },
    ],
    projectModes: { Claude: 'batch', ['__proto__']: 'batch', constructor: 'batch' },
    batchEligibleProviders: ['CLAUDE', '__PROTO__'],
  })
  expect(JSON.parse(JSON.stringify(resolution))).toEqual({
    requested: ['__proto__', 'claude', 'constructor'],
    modes: { claude: 'batch', ['__proto__']: 'batch' },
    ineligible: { constructor: ProviderBatchIneligibilityReasons.batch_unavailable },
  })
})

describe('batch ineligibility copy', () => {
  it('names every reason', () => {
    for (const reason of Object.values(ProviderBatchIneligibilityReasons)) {
      expect(describeBatchIneligibility('claude', reason), reason).toMatch(/\S/)
    }
    expect(describeBatchIneligibility('claude', 'batch_unavailable')).toContain('providers.claude.batch.enabled')
  })

  it('names each provider and its reason in the refusal', () => {
    const message = batchDispatchRefusalMessage({ claude: 'model_not_frozen', gemini: 'batch_unavailable' })
    expect(message).toMatch(/^No provider in this run can use batch dispatch\./)
    expect(message).toContain('claude: ')
    expect(message).toContain('gemini: ')
    expect(message.indexOf('claude: ')).toBeLessThan(message.indexOf('gemini: '))
  })
})

function usage(overrides: Partial<SnapshotUsage> = {}): SnapshotUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    searchCount: 0,
    pricingTier: 'standard',
    estimatedCostMicros: 0,
    priceSource: 'default',
    ...overrides,
  }
}

describe('summarizeRunUsage', () => {
  it('sums each provider and tier exactly, excluding rows with no usage', () => {
    const rows = [
      { provider: 'claude', usage: usage({ inputTokens: 1000, cachedInputTokens: 200, cacheWriteTokens: 50, outputTokens: 300, searchCount: 2, pricingTier: 'batch', estimatedCostMicros: 21_000 }) },
      { provider: 'claude', usage: usage({ inputTokens: 1500, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 450, searchCount: 3, pricingTier: 'batch', estimatedCostMicros: 32_125 }) },
      // A fill answer for the same provider, at the sync price: its own row.
      { provider: 'claude', usage: usage({ inputTokens: 900, outputTokens: 100, searchCount: 1, pricingTier: 'standard', estimatedCostMicros: 14_200 }) },
      // Predates usage capture: counted nowhere.
      { provider: 'claude', usage: null },
      { provider: 'openai', usage: usage({ inputTokens: 800, outputTokens: 120, searchCount: 1, estimatedCostMicros: 12_000 }) },
      // An unpriced model: its tokens count, its cost does not.
      { provider: 'openai', usage: usage({ inputTokens: 700, outputTokens: 80, searchCount: 0, estimatedCostMicros: null, priceSource: null }) },
    ]

    expect(summarizeRunUsage(rows)).toEqual([
      {
        provider: 'claude', pricingTier: 'standard', answers: 1,
        inputTokens: 900, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 100, searchCount: 1,
        estimatedCostMicros: 14_200, unpricedAnswers: 0,
      },
      {
        provider: 'claude', pricingTier: 'batch', answers: 2,
        inputTokens: 2500, cachedInputTokens: 200, cacheWriteTokens: 50, outputTokens: 750, searchCount: 5,
        estimatedCostMicros: 53_125, unpricedAnswers: 0,
      },
      {
        provider: 'openai', pricingTier: 'standard', answers: 2,
        inputTokens: 1500, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 200, searchCount: 1,
        estimatedCostMicros: 12_000, unpricedAnswers: 1,
      },
    ])
  })

  it('preserves unknown pricing separately from measured zero and still counts every answer', () => {
    const prices = fc.array(fc.option(fc.nat(50_000)), { minLength: 1, maxLength: 8 })
    fc.assert(fc.property(prices, costs => {
      const rows = costs.map((price, i) => ({
        provider: 'local',
        usage: usage({
          inputTokens: 10 * (i + 1), outputTokens: 5 + 2 * i, estimatedCostMicros: price,
          priceSource: price === null ? null : 'default',
        }),
      }))
      const priced = costs.filter(n => n !== null)
      const n = costs.length
      expect(summarizeRunUsage(rows)).toEqual([{
        provider: 'local', pricingTier: 'standard', answers: n,
        inputTokens: 5 * n * (n + 1), cachedInputTokens: 0, cacheWriteTokens: 0,
        outputTokens: n * (n + 4), searchCount: 0,
        estimatedCostMicros: priced.length ? priced.reduce((a, b) => a + b, 0) : null,
        unpricedAnswers: n - priced.length,
      }])
    }), { seed: 1201, numRuns: 16, examples: [[[null, null]], [[0]], [[null, 0]], [[204, null, 51]]] })
  })

  it('returns nothing when no row carries usage', () => {
    expect(summarizeRunUsage([])).toEqual([])
    expect(summarizeRunUsage([{ provider: 'claude', usage: null }, { provider: 'gemini', usage: null }])).toEqual([])
  })
})

describe('dispatch fields on the wire', () => {
  it('accepts dispatchMode on a run request and rejects anything but sync or batch', () => {
    expect(runTriggerRequestSchema.parse({ dispatchMode: 'batch' }).dispatchMode).toBe('batch')
    expect(runTriggerRequestSchema.parse({ dispatchMode: 'sync' }).dispatchMode).toBe('sync')
    expect(runTriggerRequestSchema.parse({}).dispatchMode).toBeUndefined()
    expect(runTriggerRequestSchema.safeParse({ dispatchMode: 'flex' }).success).toBe(false)
  })

  it('carries providerDispatchModes on the project request, DTO and config spec', () => {
    const request = { displayName: 'Acme', canonicalDomain: 'acme.com', country: 'US', language: 'en' }
    expect(projectUpsertRequestSchema.parse({ ...request, providerDispatchModes: { claude: 'batch' } }).providerDispatchModes).toEqual({ claude: 'batch' })
    expect(projectUpsertRequestSchema.parse(request).providerDispatchModes).toBeUndefined()
    expect(projectUpsertRequestSchema.safeParse({ ...request, providerDispatchModes: { claude: 'later' } }).success).toBe(false)

    expect(projectDtoSchema.parse({ id: 'p', name: 'acme', canonicalDomain: 'acme.com', country: 'US', language: 'en' }).providerDispatchModes).toEqual({})

    // Omitted means "this apply does not manage it", so there is no default here.
    expect(configSpecSchema.parse(request).providerDispatchModes).toBeUndefined()
    expect(configSpecSchema.parse({ ...request, providerDispatchModes: { claude: 'batch' } }).providerDispatchModes).toEqual({ claude: 'batch' })
  })

  it('carries frozen modes on a run and batches plus usage on its detail', () => {
    const run = { id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'running', createdAt: '2026-09-24T00:00:00.000Z' }
    expect(runDtoSchema.parse({ ...run, dispatchModes: { claude: 'batch' } }).dispatchModes).toEqual({ claude: 'batch' })
    expect(runDtoSchema.safeParse({ ...run, dispatchModes: { claude: 'sync' } }).success).toBe(false)

    const detail = runDetailDtoSchema.parse({
      ...run,
      providerBatches: [{
        id: 'b1', provider: 'claude', model: 'claude-sonnet-4-6', status: 'submitted', requestCount: 120,
        ingestedCount: 0, recordedCount: 0, submittedAt: '2026-09-24T00:00:05.000Z', endedAt: null,
        deadlineAt: '2026-09-25T00:00:05.000Z', error: null,
      }],
      usage: [],
    })
    expect(detail.providerBatches?.[0]?.status).toBe('submitted')
  })
})

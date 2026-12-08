import { describe, it, expect } from 'vitest'
import {
  MODEL_ATTRIBUTION_EVENT_LIMIT,
  modelIdsEquivalent,
  normalizeModelId,
  mentionShareBucketMetricSchema,
  modelEvidenceStateSchema,
  modelAttributionSchema,
  providerMetricSchema,
  timeBucketSchema,
  brandMetricsDtoSchema,
  sourceCategoryCountSchema,
  sourceCategoryAnswerCountSchema,
  sourceRankEntrySchema,
  surfaceClassCountSchema,
  rankedSourceListSchema,
  sourceBreakdownCountUnitsSchema,
  sourceBreakdownDtoSchema,
  sourceBreakdownQuerySchema,
  SOURCE_BREAKDOWN_COUNT_UNITS,
  SOURCE_BREAKDOWN_MAX_LAST_SWEEPS,
  competitorLandscapeQuerySchema,
  competitorLandscapeResponseSchema,
  competitorLandscapeModelComparisonSchema,
  parseWindow,
  resolveDateRange,
} from '../src/analytics.js'
import { AppError } from '../src/errors.js'

const providerMetric = {
  citationRate: 0.5,
  cited: 1,
  total: 2,
  citationNotMeasured: 0,
  mentionRate: 1,
  mentionedCount: 2,
}

// The synthetic boundary is deliberately NOT one of the sweep times inside it:
// that gap is the production shape, and it is what `dataStartDate`/`dataEndDate`
// exist to carry.
const bucket = {
  startDate: '2026-04-01T00:00:00.000Z',
  endDate: '2026-04-08T00:00:00.000Z',
  dataStartDate: '2026-04-03T14:20:00.000Z',
  dataEndDate: '2026-04-05T09:11:00.000Z',
  sweepCount: 2,
  citationRate: 0.5,
  cited: 2,
  total: 4,
  citationNotMeasured: 0,
  queryCount: 2,
  mentionRate: 0.75,
  mentionedCount: 3,
  mentionShare: { scope: 'non-brand', rate: 0.6, projectMentionSnapshots: 3, competitorMentionSnapshots: 2 },
  byProvider: {
    gemini: providerMetric,
    openai: { citationRate: 0.5, cited: 1, total: 2, citationNotMeasured: 0, mentionRate: 0.5, mentionedCount: 1 },
  },
}

describe('providerMetricSchema', () => {
  it('round-trips a metric', () => {
  expect(providerMetricSchema.parse(providerMetric)).toEqual(providerMetric)
  })

  it('rejects a missing field', () => {
    const { mentionRate: _mentionRate, ...partial } = providerMetric
    expect(() => providerMetricSchema.parse(partial)).toThrow()
  })
})

describe('model attribution schemas', () => {
  it('represents known, unknown, and canonical mixed evidence', () => {
    expect(modelEvidenceStateSchema.parse({ status: 'known', model: 'gpt-5.5' })).toEqual({
      status: 'known',
      model: 'gpt-5.5',
    })
    expect(modelEvidenceStateSchema.parse({ status: 'unknown' })).toEqual({ status: 'unknown' })
    expect(modelEvidenceStateSchema.parse({
      status: 'mixed',
      models: ['claude-opus-5', 'claude-sonnet-5'],
      includesUnknown: false,
    })).toEqual({
      status: 'mixed',
      models: ['claude-opus-5', 'claude-sonnet-5'],
      includesUnknown: false,
    })
  })

  it('rejects non-canonical mixed evidence', () => {
    expect(() => modelEvidenceStateSchema.parse({
      status: 'mixed',
      models: ['claude-sonnet-5', 'claude-opus-5'],
      includesUnknown: false,
    })).toThrow()
    expect(() => modelEvidenceStateSchema.parse({
      status: 'mixed',
      models: ['claude-sonnet-5', 'claude-sonnet-5'],
      includesUnknown: false,
    })).toThrow()
  })

  it('round-trips window-scoped observations and first-observed events', () => {
    expect(modelAttributionSchema.parse({
      claude: {
        latestObservation: {
          observedAt: '2026-07-14T12:00:00.000Z',
          state: { status: 'known', model: 'claude-sonnet-5' },
        },
        events: [{
          observedAt: '2026-03-20T12:00:00.000Z',
          bucketStartDate: '2026-03-01T00:00:00.000Z',
          from: { status: 'known', model: 'claude-opus-5' },
          to: { status: 'known', model: 'claude-sonnet-5' },
        }],
      },
    })).toEqual({
      claude: {
        latestObservation: {
          observedAt: '2026-07-14T12:00:00.000Z',
          state: { status: 'known', model: 'claude-sonnet-5' },
        },
        events: [{
          observedAt: '2026-03-20T12:00:00.000Z',
          bucketStartDate: '2026-03-01T00:00:00.000Z',
          from: { status: 'known', model: 'claude-opus-5' },
          to: { status: 'known', model: 'claude-sonnet-5' },
        }],
      },
    })
  })

  it('carries the anchor flag and the pre-truncation event total', () => {
    const input = {
      perplexity: {
        latestObservation: { observedAt: '2026-07-15T12:00:00.000Z', state: { status: 'known', model: 'sonar-pro' } },
        events: [{ observedAt: '2026-07-15T12:00:00.000Z', bucketStartDate: '2026-07-15T00:00:00.000Z', from: { status: 'known', model: 'sonar' }, to: { status: 'known', model: 'sonar-pro' }, fromPreWindowAnchor: true }],
        eventTotal: 84,
      },
    }
    expect(modelAttributionSchema.parse(input)).toEqual(input)
    // Retain the existing weak producer-limit guard until its native owner repair lands.
    expect(MODEL_ATTRIBUTION_EVENT_LIMIT).toBeGreaterThan(0)
  })

  it('accepts an older server response with neither field', () => {
    const parsed = modelAttributionSchema.parse({
      claude: {
        latestObservation: {
          observedAt: '2026-07-14T12:00:00.000Z',
          state: { status: 'unknown' },
        },
        events: [],
      },
    })
    expect(parsed.claude!.eventTotal).toBeUndefined()
    expect(parsed.claude!.anchorUnavailable).toBeUndefined()
  })

  it('closes the date range on an anchor-derived transition', () => {
    const parsed = modelAttributionSchema.parse({
      perplexity: {
        latestObservation: {
          observedAt: '2026-07-15T12:00:00.000Z',
          state: { status: 'known', model: 'sonar-pro' },
        },
        events: [{
          observedAt: '2026-07-15T12:00:00.000Z',
          bucketStartDate: '2026-07-15T00:00:00.000Z',
          from: { status: 'known', model: 'sonar' },
          to: { status: 'known', model: 'sonar-pro' },
          fromPreWindowAnchor: true,
          anchorObservedAt: '2026-03-17T12:00:00.000Z',
        }],
        eventTotal: 1,
      },
    })
    // Bounded on both sides: the change happened after the anchor sweep and on
    // or before `observedAt`, so it is never presented as an in-window event.
    expect(parsed.perplexity!.events[0]!.anchorObservedAt).toBe('2026-03-17T12:00:00.000Z')
  })

  it('marks a provider whose pre-window history could not be resolved', () => {
    const parsed = modelAttributionSchema.parse({
      gemini: {
        latestObservation: {
          observedAt: '2026-07-15T12:00:00.000Z',
          state: { status: 'known', model: 'gemini-2.5-flash' },
        },
        events: [],
        eventTotal: 0,
        anchorUnavailable: true,
      },
    })
    // An empty event list plus this flag means "we did not look far enough",
    // which a consumer must not render as "no model change".
    expect(parsed.gemini!.anchorUnavailable).toBe(true)
  })
})

describe('mentionShareBucketMetricSchema', () => {
  it('round-trips a bucket-level mention share metric', () => {
    expect(mentionShareBucketMetricSchema.parse(bucket.mentionShare)).toEqual(bucket.mentionShare)
  })

  it('allows null rate when no competitive brand mentions exist', () => {
    const input = { scope: 'pooled', rate: null, projectMentionSnapshots: 0, competitorMentionSnapshots: 0 }
    expect(mentionShareBucketMetricSchema.parse(input)).toEqual(input)
  })
})

describe('timeBucketSchema', () => {
  it('round-trips a bucket carrying per-provider metrics', () => {
    expect(timeBucketSchema.parse(bucket)).toEqual({ ...bucket, modelEvidenceByProvider: {}, basketRevision: null })
  })

  it('requires byProvider (per-provider breakdown is not optional)', () => {
    const { byProvider: _byProvider, ...withoutProviders } = bucket
    expect(() => timeBucketSchema.parse(withoutProviders)).toThrow()
  })
})

describe('brandMetricsDtoSchema', () => {
  it('round-trips a full payload with per-bucket byProvider', () => {
    const dto = {
      window: 'all' as const, mentionShareScope: 'non-brand' as const, buckets: [bucket], overall: providerMetric,
      byProvider: { gemini: providerMetric }, trend: 'improving' as const, mentionTrend: 'stable' as const,
      queryChanges: [{ date: '2026-04-03', delta: 2, label: '+2 queries' }],
    }
    expect(brandMetricsDtoSchema.parse(dto)).toEqual({
      ...dto, buckets: [{ ...bucket, modelEvidenceByProvider: {}, basketRevision: null }],
      // A server that predates the class filter pooled both classes.
      queryClass: 'all',
      windowChange: { citationRate: null, mentionRate: null, mentionShare: null }, basketChanges: [], executionIdentityChanges: [],
      referenceBasketRevision: null, modelAttribution: {}, servedModelAttribution: {}, modelServiceMismatch: {}, modelPointerChanges: {},
    })
  })

  it('rejects an unknown window', () => {
    expect(() =>
      brandMetricsDtoSchema.parse({
        window: '14d',
        mentionShareScope: 'non-brand',
        buckets: [],
        overall: providerMetric,
        byProvider: {},
        trend: 'stable',
        mentionTrend: 'stable',
        queryChanges: [],
      }),
    ).toThrow()
  })

  it('rejects an unknown trend direction', () => {
    const valid = {
      window: 'all', mentionShareScope: 'non-brand', buckets: [], overall: providerMetric,
      byProvider: {}, trend: 'stable', mentionTrend: 'stable', queryChanges: [],
    }
    expect(brandMetricsDtoSchema.parse(valid)).toEqual({
      ...valid, queryClass: 'all', windowChange: { citationRate: null, mentionRate: null, mentionShare: null }, basketChanges: [], executionIdentityChanges: [],
      referenceBasketRevision: null, modelAttribution: {}, servedModelAttribution: {}, modelServiceMismatch: {}, modelPointerChanges: {},
    })
    const invalid = brandMetricsDtoSchema.safeParse({ ...valid, trend: 'up' })
    expect(invalid.success).toBe(false)
    if (!invalid.success) expect(invalid.error.issues.map(issue => issue.path)).toEqual([['trend']])
  })
})

const categoryCount = {
  category: 'directory' as const,
  label: 'Directories & review sites',
  count: 6,
  percentage: 0.6,
  topDomains: [{ domain: 'yelp.com', count: 4 }, { domain: 'g2.com', count: 2 }],
}

const rankEntry = {
  domain: 'yelp.com',
  count: 4,
  percentage: 0.4,
  category: 'directory' as const,
  label: 'Yelp',
  surfaceClass: 'ota-aggregator' as const,
}

const surfaceClassCount = {
  surfaceClass: 'ota-aggregator' as const,
  label: 'Aggregators & marketplaces',
  count: 6,
  percentage: 0.6,
  domainCount: 2,
}

const rankedList = {
  totalCitedSlots: 10,
  domainTotal: 3,
  entries: [rankEntry],
  truncatedDomainCount: 2,
  truncatedCitedSlots: 6,
  bySurfaceClass: [surfaceClassCount],
}

describe('sources DTO schemas', () => {
  it('round-trips a category count', () => {
    expect(sourceCategoryCountSchema.parse(categoryCount)).toEqual(categoryCount)
  })

  it('round-trips a ranked entry carrying its surface class', () => {
    expect(sourceRankEntrySchema.parse(rankEntry)).toEqual(rankEntry)
  })

  it('rejects a ranked entry with an unknown surface class', () => {
    expect(() => sourceRankEntrySchema.parse({ ...rankEntry, surfaceClass: 'partner' })).toThrow()
  })

  it('round-trips a surface-class roll-up', () => {
    expect(surfaceClassCountSchema.parse(surfaceClassCount)).toEqual(surfaceClassCount)
  })

  it('round-trips a ranked source list with long-tail rollup fields', () => {
    expect(rankedSourceListSchema.parse(rankedList)).toEqual(rankedList)
  })

  it('round-trips a full SourceBreakdownDto with ranked + byProvider + limit', () => {
    const openai = {
      totalCitedSlots: 3, domainTotal: 1,
      entries: [{ domain: 'marketplace.example', count: 3, percentage: 1, category: 'directory', label: 'Marketplace', surfaceClass: 'ota-aggregator' }],
      truncatedDomainCount: 0, truncatedCitedSlots: 0,
      bySurfaceClass: [{ surfaceClass: 'ota-aggregator', label: 'Aggregators & marketplaces', count: 3, percentage: 1, domainCount: 1 }],
    }
    const input = {
      overall: [categoryCount], byQuery: { 'best crm': [categoryCount] }, ranked: rankedList,
      byProvider: { gemini: rankedList, openai }, runId: 'run_1', window: 'all', limit: 5,
    }
    expect(sourceBreakdownDtoSchema.parse(input)).toEqual(input)
  })

  it('accepts a null limit (full ranked list)', () => {
    const parsed = sourceBreakdownDtoSchema.parse({
      overall: [],
      byQuery: {},
      ranked: { totalCitedSlots: 0, domainTotal: 0, entries: [], truncatedDomainCount: 0, truncatedCitedSlots: 0, bySurfaceClass: [] },
      byProvider: {},
      runId: '',
      window: 'all',
      limit: null,
    })
    expect(parsed.limit).toBeNull()
  })

  it('carries the category mix in answers on a ranked list, and still reads a list without one', () => {
    const forum = {
      category: 'forum' as const, label: 'Forums & Q&A', answers: 14, answerShare: 0.35, domainCount: 3,
      topDomains: [{ domain: 'reddit.com', answers: 9 }, { domain: 'quora.com', answers: 6 }],
    }
    expect(sourceCategoryAnswerCountSchema.parse(forum)).toEqual(forum)
    expect(rankedSourceListSchema.parse({ ...rankedList, answerTotal: 40, byCategory: [forum] }).byCategory).toEqual([forum])
    // An older server sends no mix.
    expect(rankedSourceListSchema.parse(rankedList).byCategory).toBeUndefined()
    expect(() => sourceCategoryAnswerCountSchema.parse({ ...forum, category: 'podcast' })).toThrow()
  })

  it('reads lastSweeps from a query string as a whole number within its bounds', () => {
    expect(sourceBreakdownQuerySchema.parse({ lastSweeps: '4' }).lastSweeps).toBe(4)
    expect(sourceBreakdownQuerySchema.parse({}).lastSweeps).toBeUndefined()
    expect(sourceBreakdownQuerySchema.parse({ lastSweeps: String(SOURCE_BREAKDOWN_MAX_LAST_SWEEPS) }).lastSweeps).toBe(SOURCE_BREAKDOWN_MAX_LAST_SWEEPS)
    for (const value of ['0', '-2', '1.5', 'two', '', String(SOURCE_BREAKDOWN_MAX_LAST_SWEEPS + 1)]) {
      expect(sourceBreakdownQuerySchema.safeParse({ lastSweeps: value }).success, value).toBe(false)
    }
  })

  it('files the new counts under their unit, and still reads count units without sweeps', () => {
    expect(sourceBreakdownCountUnitsSchema.parse(SOURCE_BREAKDOWN_COUNT_UNITS)).toEqual(SOURCE_BREAKDOWN_COUNT_UNITS)
    expect(SOURCE_BREAKDOWN_COUNT_UNITS.answers).toEqual(expect.arrayContaining(['byCategory[].answers', 'byCategory[].topDomains[].answers']))
    expect(SOURCE_BREAKDOWN_COUNT_UNITS.distinctDomains).toContain('byCategory[].domainCount')
    expect(SOURCE_BREAKDOWN_COUNT_UNITS.sweeps).toEqual(['sweepCount'])
    expect(SOURCE_BREAKDOWN_COUNT_UNITS.runs).toEqual(['runCount'])
    const older = { answers: [], distinctDomains: [], answerDomainPairs: [], runs: ['runCount'] }
    expect(sourceBreakdownCountUnitsSchema.parse(older)).toEqual(older)
  })
})

describe('normalizeModelId', () => {
  it('strips a dated snapshot suffix — a dated snapshot IS the same model', () => {
    expect(normalizeModelId('gpt-5.4-2026-03-05')).toBe('gpt-5.4')
    expect(normalizeModelId('gpt-4o-2024-08-06')).toBe('gpt-4o')
    // The compact form providers also ship.
    expect(normalizeModelId('claude-3-5-sonnet-20241022')).toBe('claude-3-5-sonnet')
  })

  it('preserves a capability tier — a different model at a different price', () => {
    expect(normalizeModelId('gpt-5.6-sol')).toBe('gpt-5.6-sol')
    expect(normalizeModelId('gpt-5.6-terra')).toBe('gpt-5.6-terra')
    expect(normalizeModelId('gpt-5.6-luna')).toBe('gpt-5.6-luna')
  })

  it('preserves an UNKNOWN suffix rather than silently swallowing it', () => {
    // The rule is derived from the date shape, not an allow-list of tier names,
    // so a tier nobody has seen yet survives and shows up as a real change.
    expect(normalizeModelId('gpt-6-quasar')).toBe('gpt-6-quasar')
    expect(normalizeModelId('gpt-6-2026')).toBe('gpt-6-2026')
    expect(normalizeModelId('gpt-6-v2')).toBe('gpt-6-v2')
    // Date-SHAPED but not a plausible date.
    expect(normalizeModelId('gpt-6-2026-13-45')).toBe('gpt-6-2026-13-45')
    // Never normalize an id away to nothing.
    expect(normalizeModelId('-2026-03-05')).toBe('-2026-03-05')
  })

  it('treats a dated snapshot as equivalent and a tier as different', () => {
    expect(modelIdsEquivalent('gpt-5.4', 'gpt-5.4-2026-03-05')).toBe(true)
    expect(modelIdsEquivalent('gpt-5.6', 'gpt-5.6-sol')).toBe(false)
  })
})

describe('parseWindow', () => {
  it('accepts every supported window value unchanged', () => {
    expect(parseWindow('7d')).toBe('7d')
    expect(parseWindow('30d')).toBe('30d')
    expect(parseWindow('90d')).toBe('90d')
    expect(parseWindow('all')).toBe('all')
  })

  it('defaults to "all" when no window was supplied', () => {
    expect(parseWindow(undefined)).toBe('all')
    expect(parseWindow()).toBe('all')
    // An absent query param can arrive as an empty string; that is still "no
    // window asked for", not an unrecognised one.
    expect(parseWindow('')).toBe('all')
  })

  it('REJECTS an unrecognised window instead of silently widening to all history', () => {
    // The silent fallback was worse than a missing feature: "--window 60d"
    // returned every row ever stored, labelled as the 60-day window the caller
    // asked for, with no way for the caller to tell.
    expect(() => parseWindow('60d')).toThrow(AppError)
    expect(() => parseWindow('60d')).toThrow(/60d/)
    expect(() => parseWindow('1y')).toThrow(AppError)
    expect(() => parseWindow('7D')).toThrow(AppError)
    expect(() => parseWindow('last-month')).toThrow(AppError)
  })

  it('surfaces the rejection as a clean 400 validation error', () => {
    let thrown: unknown
    try {
      parseWindow('60d')
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(AppError)
    const err = thrown as AppError
    expect(err.code).toBe('VALIDATION_ERROR')
    expect(err.statusCode).toBe(400)
    expect(err.message).toMatch(/7d/)
    expect(err.message).toMatch(/30d/)
    expect(err.message).toMatch(/90d/)
    expect(err.message).toMatch(/all/)
  })
})

describe('resolveDateRange', () => {
  it('returns an explicit calendar month exactly as asked', () => {
    const range = resolveDateRange({ startDate: '2026-05-01', endDate: '2026-05-31' })
    expect(range.startDate).toBe('2026-05-01')
    expect(range.endDate).toBe('2026-05-31')
    expect(range.explicitDates).toBe(true)
  })

  it('computes a rolling cutoff from the window when no startDate is given', () => {
    const range = resolveDateRange({ window: '7d' })
    const expected = new Date()
    expected.setDate(expected.getDate() - 7)
    expect(range.startDate).toBe(expected.toISOString().slice(0, 10))
    expect(range.endDate).toBeNull()
    expect(range.window).toBe('7d')
    expect(range.explicitDates).toBe(false)
  })

  it('leaves both bounds open when nothing is supplied', () => {
    const range = resolveDateRange({})
    expect(range.startDate).toBeNull()
    expect(range.endDate).toBeNull()
    expect(range.window).toBe('all')
    expect(range.explicitDates).toBe(false)
  })

  it('lets explicit dates win over a window supplied alongside them', () => {
    const range = resolveDateRange({ startDate: '2026-05-01', endDate: '2026-05-31', window: '7d' })
    expect(range.startDate).toBe('2026-05-01')
    expect(range.endDate).toBe('2026-05-31')
    expect(range.explicitDates).toBe(true)
  })

  it('applies the window cutoff when only an endDate is given', () => {
    const range = resolveDateRange({ endDate: '2026-05-31', window: '7d' })
    const expected = new Date()
    expected.setDate(expected.getDate() - 7)
    expect(range.startDate).toBe(expected.toISOString().slice(0, 10))
    expect(range.endDate).toBe('2026-05-31')
    expect(range.explicitDates).toBe(true)
  })

  it('rejects a malformed date rather than comparing garbage in SQL', () => {
    expect(() => resolveDateRange({ startDate: '05/01/2026' })).toThrow(AppError)
    expect(() => resolveDateRange({ startDate: '2026-5-1' })).toThrow(AppError)
    expect(() => resolveDateRange({ endDate: 'yesterday' })).toThrow(AppError)
    expect(() => resolveDateRange({ startDate: '2026-13-01' })).toThrow(AppError)
    expect(() => resolveDateRange({ endDate: '2026-02-30' })).toThrow(AppError)
  })

  it('rejects an inverted range', () => {
    expect(() => resolveDateRange({ startDate: '2026-05-31', endDate: '2026-05-01' })).toThrow(/before/i)
  })

  it('rejects an unrecognised window even when dates are also supplied', () => {
    expect(() => resolveDateRange({ startDate: '2026-05-01', window: '60d' })).toThrow(AppError)
  })
})

describe('competitor landscape DTO schemas', () => {
  const row = {
    domain: 'rival.example',
    label: 'Rival',
    surfaceClass: 'direct-competitor' as const,
    pinned: false,
    mentionCount: 3,
    shareOfVoice: 37.5,
    citationCount: 4,
    answeredResults: 8,
    firstSeenAt: '2026-08-01T00:00:00.000Z',
    lastSeenAt: '2026-08-10T00:00:00.000Z',
    sampleUrls: ['https://rival.example/review'],
  }

  it('round-trips a stored-evidence landscape with an explicit percentage denominator', () => {
    const input = {
      window: '30d', scope: { kind: 'project' },
      project: { ...row, domain: 'acme.example', label: 'Acme', surfaceClass: 'own', pinned: false, mentionCount: 5, shareOfVoice: 62.5 },
      pinned: [{ ...row, domain: 'pinned.example', pinned: true, mentionCount: 0, citationCount: 0, shareOfVoice: 0, firstSeenAt: null, lastSeenAt: null, sampleUrls: [] }],
      observed: [row], otherSources: [{ ...row, domain: 'news.example', surfaceClass: 'editorial-media', mentionCount: 0, shareOfVoice: null }],
      evidence: { answeredResults: 8, sourceResults: 9, missingAnswerTextResults: 1, mentionCredits: 8, incompleteSourceResults: 2, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
      marketState: null, filters: { scope: 'project', groupKey: null, provider: null, queryClass: 'non-brand', location: null, runId: null }, truncated: false,
    }
    expect(competitorLandscapeResponseSchema.parse(input)).toEqual(input)
    const parsed = competitorLandscapeResponseSchema.parse(input)
    expect(parsed).not.toHaveProperty('modelComparison')
    expect(parsed.filters).not.toHaveProperty('groupBy')
    expect(parsed.filters).not.toHaveProperty('model')
  })

  it('accepts opt-in requested-model grouping and provider-qualified model filters', () => {
    expect(competitorLandscapeQuerySchema.parse({ groupBy: 'model' })).toEqual({ groupBy: 'model' })
    expect(competitorLandscapeQuerySchema.parse({
      provider: ' openai ', model: ' gpt-test ', groupBy: 'model', groupKey: 'north',
    })).toEqual({ provider: 'openai', model: 'gpt-test', groupBy: 'model', groupKey: 'north' })
    expect(competitorLandscapeQuerySchema.parse({
      provider: 'openai', model: 'gpt-test', scope: 'all-markets',
    })).toEqual({ provider: 'openai', model: 'gpt-test', scope: 'all-markets' })
  })

  it.each([
    { model: 'gpt-test' },
    { provider: '', model: 'gpt-test' },
    { provider: 'openai', model: ' ' },
    { groupBy: 'provider' },
    { groupBy: 'served-model' },
    { groupBy: 'model', groupKey: 'north', scope: 'all-markets' },
    { byModel: true },
  ])('rejects invalid or ambiguous model selection %j', input => {
    expect(competitorLandscapeQuerySchema.safeParse(input).success).toBe(false)
  })

  it('preserves requested-model unknowns and separate raw served-model evidence', () => {
    const group = {
      provider: 'openai',
      model: null,
      servedModels: { status: 'mixed', models: ['gpt-test-2026-08-01'], includesUnknown: true },
      snapshotCount: 2,
      project: { ...row, surfaceClass: 'own', mentionCount: 1, citationCount: 0, answeredResults: 2, shareOfVoice: 50 },
      pinned: [],
      observed: [{ ...row, mentionCount: 1, citationCount: 1, answeredResults: 2, shareOfVoice: 50 }],
      otherSources: [],
      evidence: {
        answeredResults: 2, sourceResults: 1, missingAnswerTextResults: 0, mentionCredits: 2,
        incompleteSourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 0,
      },
      truncated: false,
    }
    const comparison = { basis: 'requested-model', groups: [group], totalGroups: 1, truncated: false }
    expect(competitorLandscapeModelComparisonSchema.parse(comparison)).toEqual(comparison)
    const known = { ...comparison, groups: [{ ...group, model: 'gpt-test', servedModels: { status: 'unknown' } }] }
    expect(competitorLandscapeModelComparisonSchema.parse(known)).toEqual(known)
    for (const [input, path] of [
      [{ ...comparison, groups: [{ ...group, snapshotCount: 0 }] }, ['groups', 0, 'snapshotCount']],
      [{ ...comparison, basis: 'served-model' }, ['basis']],
      [{ ...comparison, groups: Array.from({ length: 51 }, () => group), totalGroups: 51 }, ['groups']],
    ] as const) {
      const invalid = competitorLandscapeModelComparisonSchema.safeParse(input)
      expect(invalid.success).toBe(false)
      if (!invalid.success) expect(invalid.error.issues.map(issue => issue.path)).toEqual([path])
    }
    const atLimit = { ...comparison, groups: Array.from({ length: 50 }, () => group), totalGroups: 50 }
    expect(competitorLandscapeModelComparisonSchema.parse(atLimit)).toEqual(atLimit)
    const empty = { basis: 'requested-model', groups: [], totalGroups: 0, truncated: false }
    expect(competitorLandscapeModelComparisonSchema.parse(empty)).toEqual(empty)
  })

  it('accepts a market/group filter and rejects an ambiguous share scale', () => {
    expect(competitorLandscapeQuerySchema.parse({ window: '7d', groupKey: 'new-york' })).toEqual({
      window: '7d',
      groupKey: 'new-york',
    })
    expect(() => competitorLandscapeResponseSchema.parse({
      window: 'all',
      scope: { kind: 'project' },
      project: { ...row, domain: 'acme.example', label: 'Acme', surfaceClass: 'own', shareOfVoice: 101 },
      pinned: [],
      observed: [],
      otherSources: [],
      evidence: {
        answeredResults: 0,
        sourceResults: 0,
        missingAnswerTextResults: 0,
        mentionCredits: 0,
        incompleteSourceResults: 0,
        excludedProbeResults: 0,
        excludedNonCompletedResults: 0,
      },
      marketState: null,
      filters: { scope: 'project', groupKey: null, provider: null, queryClass: 'all', location: null, runId: null },
      truncated: false,
    })).toThrow()
  })
})

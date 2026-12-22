/**
 * IntelligenceService severity tiering — verifies that the pure
 * classifier in @canonry/canonry-intelligence is wired into analyzeAndPersist
 * so the persisted insight rows carry traffic-aware and recurrence-aware
 * severity instead of the legacy hardcoded 'high'.
 */

import crypto from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { createSchemaFixture } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  runs,
  queries,
  querySnapshots,
  insights,
  gscQueryDailyTotals,
  gscSearchData,
} from '@canonry/canonry-db'
import { IntelligenceService } from '../src/intelligence-service.js'

interface SeededRegression {
  projectId: string
  queryId: string
  previousRunId: string
  currentRunId: string
}

function seedRegressionScenario(
  db: ReturnType<typeof createClient>,
  opts: {
    gscImpressions?: number
    gscDate?: string
    skipAccurateGsc?: boolean
    priorRegressions?: number
    provider?: string
  } = {},
): SeededRegression {
  const now = new Date()
  const provider = opts.provider ?? 'gemini'
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'sev',
    displayName: 'Sev',
    canonicalDomain: 'sev.example.com',
    country: 'US',
    language: 'en',
    providers: [provider],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }).run()

  const queryId = crypto.randomUUID()
  db.insert(queries).values({
    id: queryId,
    projectId,
    query: 'foo query',
    createdAt: now.toISOString(),
  }).run()

  const previousRunId = crypto.randomUUID()
  const currentRunId = crypto.randomUUID()
  const previousAt = new Date(now.getTime() - 24 * 60 * 60_000).toISOString()
  db.insert(runs).values({
    id: previousRunId,
    projectId,
    status: 'completed',
    createdAt: previousAt,
    finishedAt: previousAt,
  }).run()
  db.insert(runs).values({
    id: currentRunId,
    projectId,
    status: 'completed',
    createdAt: now.toISOString(),
    finishedAt: now.toISOString(),
  }).run()

  // Previous run: cited
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: previousRunId,
    queryId,
    provider,
    model: 'test',
    citationState: 'cited',
    citedDomains: ['sev.example.com'],
    competitorOverlap: [],
    createdAt: previousAt,
  }).run()
  // Current run: not-cited (regression)
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: currentRunId,
    queryId,
    provider,
    model: 'test',
    citationState: 'not-cited',
    citedDomains: [],
    competitorOverlap: [],
    createdAt: now.toISOString(),
  }).run()

  if (opts.gscImpressions !== undefined) {
    // Severity reads gsc_query_daily_totals, not gsc_search_data. The latter is
    // keyed by page as well as query, so summing it counts one SERP impression
    // once per ranking page. The date is inside the severity window, which is
    // anchored on the newest published GSC day.
    const gscDate = opts.gscDate ?? '2026-04-01'
    if (!opts.skipAccurateGsc) db.insert(gscQueryDailyTotals).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: currentRunId,
      date: gscDate,
      query: 'foo query',
      impressions: opts.gscImpressions,
      clicks: 0,
      position: '10',
      syncedAt: now.toISOString(),
      createdAt: now.toISOString(),
    }).run()
    // A page-fanned row for the same query on the same day. If severity ever
    // reverts to gsc_search_data this doubles the impressions and the tier
    // assertions below fail, which is the point of seeding it.
    db.insert(gscSearchData).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: currentRunId,
      date: gscDate,
      query: 'foo query',
      page: '/foo',
      impressions: opts.gscImpressions,
      clicks: 0,
      ctr: '0',
      position: '10',
      createdAt: now.toISOString(),
    }).run()
  }

  // Pre-existing regression insights for recurrence signal
  for (let i = 0; i < (opts.priorRegressions ?? 0); i++) {
    const oldRunId = crypto.randomUUID()
    const oldAt = new Date(now.getTime() - (i + 2) * 24 * 60 * 60_000).toISOString()
    db.insert(runs).values({
      id: oldRunId,
      projectId,
      status: 'completed',
      createdAt: oldAt,
      finishedAt: oldAt,
    }).run()
    db.insert(insights).values({
      id: crypto.randomUUID(),
      projectId,
      runId: oldRunId,
      type: 'regression',
      severity: 'high',
      title: `Lost ${provider} citation for "foo query"`,
      query: 'foo query',
      provider,
      recommendation: null,
      cause: null,
      dismissed: false,
      createdAt: oldAt,
    }).run()
  }

  return { projectId, queryId, previousRunId, currentRunId }
}

function persistedSeverity(db: ReturnType<typeof createClient>, runId: string): string | undefined {
  const row = db.select({ severity: insights.severity, type: insights.type })
    .from(insights)
    .where(eq(insights.runId, runId))
    .all()
    .find(r => r.type === 'regression')
  return row?.severity
}

import { eq } from 'drizzle-orm'

describe('IntelligenceService — regression severity tiering', () => {
  it('counts recurrence only for the same query and provider, including routed models', () => {
    const db = createSchemaFixture()
    const provider = 'openrouter:openai/gpt-5:gemini'
    const { projectId, previousRunId, currentRunId } = seedRegressionScenario(db, {
      gscImpressions: 500, priorRegressions: 2, provider,
    })

    // The same delimiter-joined text represents a different query with no prior losses.
    const query = 'foo query:openrouter:openai/gpt-5'
    const queryId = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    db.insert(queries).values({ id: queryId, projectId, query, createdAt }).run()
    const sibling = { queryId, provider: 'gemini', model: 'test', competitorOverlap: [], createdAt }
    db.insert(querySnapshots).values([
      { ...sibling, id: crypto.randomUUID(), runId: previousRunId, citationState: 'cited', citedDomains: ['sev.example.com'] },
      { ...sibling, id: crypto.randomUUID(), runId: currentRunId, citationState: 'not-cited', citedDomains: [] },
    ]).run()

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(db.select({ query: insights.query, provider: insights.provider, severity: insights.severity })
      .from(insights).where(eq(insights.runId, currentRunId)).orderBy(insights.query).all()).toEqual([
      { query: 'foo query', provider, severity: 'critical' },
      { query, provider: 'gemini', severity: 'low' },
    ])
  })

  it('persists "high" when only one signal qualifies (high traffic, no history)', () => {
    const db = createSchemaFixture()
    const { projectId, currentRunId } = seedRegressionScenario(db, { gscImpressions: 500 })

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(persistedSeverity(db, currentRunId)).toBe('high')
  })

  it('persists "medium" when traffic is moderate and no recurrence', () => {
    const db = createSchemaFixture()
    const { projectId, currentRunId } = seedRegressionScenario(db, { gscImpressions: 25 })

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(persistedSeverity(db, currentRunId)).toBe('medium')
  })

  it('falls back to page-summed impressions when the accurate table has no row for that day', () => {
    // readLatestGscDataDate anchors on the watermark, the property table or the
    // dimensioned table, never on gsc_query_daily_totals, so a project can look
    // connected while the accurate table lags the window. An empty fallback
    // would report zero impressions for every query and tier every regression
    // DOWN, which is the direction the fixed 100/10 thresholds are least able
    // to survive. 500 page-summed impressions must still reach "high".
    const db = createSchemaFixture()
    const { projectId, currentRunId } = seedRegressionScenario(db, {
      gscImpressions: 500,
      skipAccurateGsc: true,
    })

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(persistedSeverity(db, currentRunId)).toBe('high')
  })

  it('persists "low" when neither traffic nor recurrence qualify', () => {
    const db = createSchemaFixture()
    const { projectId, currentRunId } = seedRegressionScenario(db, { gscImpressions: 0 })

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(persistedSeverity(db, currentRunId)).toBe('low')
  })

  it('persists "low" when no GSC data exists but history confirms it is a one-off (recurrence=0)', () => {
    // Scenario seeds a previous run with no prior regression — history is
    // available and reports "no recurrence", so we trust that signal even
    // without GSC traffic data.
    const db = createSchemaFixture()
    const { projectId, currentRunId } = seedRegressionScenario(db) // no GSC, prior run is clean

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(persistedSeverity(db, currentRunId)).toBe('low')
  })

  it('returns and persists severity from the five sweep groups before the analyzed run', () => {
    // The current sibling, a future regression and day six cannot promote
    // one prior group. Earlier sweeps can have more locations than today.
    const scenarios = [
      { historicalLocations: 2, regressionDays: [-1, 2, 6], expectedSeverity: 'high' },
      { historicalLocations: 4, regressionDays: [4, 5], expectedSeverity: 'critical' },
    ]
    for (const scenario of scenarios) {
      const db = createSchemaFixture()
      const { projectId, queryId, previousRunId, currentRunId } = seedRegressionScenario(db, { gscImpressions: 500 })
      db.update(projects).set({
        locations: ['loc0', 'loc1'].map(label => ({ label, city: 'Orlando', region: 'Florida', country: 'US' })),
      }).where(eq(projects.id, projectId)).run()
      db.update(runs).set({ location: 'loc0' }).where(eq(runs.projectId, projectId)).run()
      const anchor = db.select().from(runs).where(eq(runs.id, currentRunId)).get()!
      const sweeps: (typeof runs.$inferInsert)[] = []
      const observations: (typeof querySnapshots.$inferInsert)[] = []
      const receipts: (typeof insights.$inferInsert)[] = []
      for (let day = -1; day <= 6; day++) {
        const at = new Date(Date.parse(anchor.createdAt) - day * 86_400_000).toISOString()
        const locations = day > 1 ? scenario.historicalLocations : 2
        for (let location = 0; location < locations; location++) {
          if (location === 0 && (day === 0 || day === 1)) continue // existing pair
          const runId = `sweep-${day}-loc${location}`
          const lost = scenario.regressionDays.includes(day) || day === 0
          sweeps.push({
            id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
            location: `loc${location}`, createdAt: at, finishedAt: at,
          })
          observations.push({
            id: crypto.randomUUID(), runId, queryId, provider: 'gemini', model: 'test',
            citationState: lost ? 'not-cited' : 'cited', citedDomains: lost ? [] : ['sev.example.com'],
            competitorOverlap: [], createdAt: at,
          })
          if (lost) receipts.push({
            id: crypto.randomUUID(), projectId, runId, type: 'regression', severity: 'high', title: 'Citation loss',
            query: 'foo query', provider: 'gemini', dismissed: false, createdAt: at,
          })
        }
      }
      db.insert(runs).values(sweeps).run()
      db.insert(querySnapshots).values(observations).run()
      db.insert(insights).values(receipts).run()

      const result = new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)!
      const label = `${scenario.historicalLocations} historical locations`
      const expected = { query: 'foo query', provider: 'gemini', type: 'regression', severity: scenario.expectedSeverity }
      expect(result.regressions, label).toEqual([{
        query: 'foo query', provider: 'gemini', currentRunId, previousRunId, previousCitationUrl: 'sev.example.com',
      }])
      // The coordinator dispatches from the returned result, not a second DB read.
      expect.soft(result.insights.filter(i => i.type === 'regression'), label).toMatchObject([expected])
      expect.soft(db.select({
        projectId: insights.projectId, runId: insights.runId, query: insights.query,
        provider: insights.provider, type: insights.type, severity: insights.severity,
      }).from(insights).where(eq(insights.runId, currentRunId)).all(), label).toEqual([
        { ...expected, projectId, runId: currentRunId },
      ])
    }
  })

  it('keeps empty sweeps and sync receipts out of the recurrence window', () => {
    const db = createSchemaFixture()
    const { projectId, currentRunId } = seedRegressionScenario(db, { gscImpressions: 500, priorRegressions: 2 })
    // Either category alone could push both older regressions out of the
    // five-sweep window. GBP syncs have real insights but no query snapshots.
    const intervening = Array.from({ length: 8 }, (_, i) => {
      const at = new Date(Date.now() - (25 + i) * 60 * 60_000).toISOString()
      return {
        id: crypto.randomUUID(), projectId, kind: i < 4 ? 'gbp-sync' : 'answer-visibility',
        status: 'completed', createdAt: at, finishedAt: at,
      }
    })
    db.insert(runs).values(intervening).run()
    db.insert(insights).values(intervening.slice(0, 4).map((run, i) => ({
      id: crypto.randomUUID(), projectId, runId: run.id, type: 'gbp-cta-gap', severity: 'medium',
      title: 'Missing action', query: `locations/${i}`, provider: 'gbp', dismissed: false, createdAt: run.createdAt,
    }))).run()

    new IntelligenceService(db).analyzeAndPersist(currentRunId, projectId)

    expect(persistedSeverity(db, currentRunId)).toBe('critical')
  })
})

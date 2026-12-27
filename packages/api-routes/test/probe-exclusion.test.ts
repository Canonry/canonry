import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { RunKinds, RunStatuses, RunTriggers, SeoCapabilities, SeoProviders, SeoRunStatuses, emptySeoResults, type AnswerMentionsResponse, type AnswerabilityDto, type ContentTargetsResponseDto, type ProjectOverviewDto, type ProjectSetupDto, type SeoProfileInput, type SeoTrends, type VisibilityReportResponse } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  queries as queriesTable,
  competitors,
  runs,
  healthSnapshots,
  insights,
  querySnapshots,
  siteAuditSnapshots,
  siteCrawlSnapshots,
  seoProfiles,
  seoJobs,
  seoTasks,
  gaAcquisitionDaily,
  gaSearchLandingWindows,
  gscUrlInspections,
} from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { captureWebflowSeoProjectSignals, captureWebflowSeoSignals } from '../src/webflow-seo-signals.js'
import { seedSeoEvidence, seoProfileFixture } from './seo-fixture.js'

/**
 * Probe runs (`runs.trigger = 'probe'`) write snapshots so an operator can
 * inspect what a provider returned, but they must NEVER influence
 * dashboard / analytics / report / timeline aggregates. The aggregates
 * read directly from `runs` + `query_snapshots`, so the filter has to live
 * at the query layer.
 *
 * This file is the single chokepoint for that invariant: it seeds one
 * project with two runs — a `manual` (real) run that cites the brand and
 * a `probe` run that intentionally does NOT cite the brand — and verifies
 * every aggregate endpoint surfaces only the real run.
 *
 * If you add a new read-aggregate endpoint that reads from `runs`, add a
 * case to this file. The map in the original PR (.probe-exclusion-map.txt)
 * enumerates the surface.
 */

interface Ctx {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  projectId: string
  queryId: string
  realRunId: string
  probeRunId: string
}

function buildCtx(): Ctx {
  const db = createTestDatabase()
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })

  const now = new Date()
  const realCreatedAt = new Date(now.getTime() - 60_000).toISOString() // 1 min ago
  const probeCreatedAt = now.toISOString() // newer than the real run

  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'probe-excl',
    displayName: 'Probe Exclusion',
    canonicalDomain: 'real-brand.example.com',
    country: 'US',
    language: 'en',
    providers: ['openai'],
    locations: [],
    createdAt: realCreatedAt,
    updatedAt: realCreatedAt,
  }).run()

  const queryId = crypto.randomUUID()
  db.insert(queriesTable).values({
    id: queryId,
    projectId,
    query: 'best AEO platform',
    createdAt: realCreatedAt,
  }).run()

  db.insert(competitors).values({
    id: crypto.randomUUID(),
    projectId,
    domain: 'competitor.example.com',
    createdAt: realCreatedAt,
  }).run()

  // Real run — cites the brand. Should appear in every aggregate.
  const realRunId = crypto.randomUUID()
  db.insert(runs).values({
    id: realRunId,
    projectId,
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    createdAt: realCreatedAt,
    finishedAt: realCreatedAt,
  }).run()
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: realRunId,
    queryId,
    provider: 'openai',
    citationState: 'cited',
    answerMentioned: true,
    citedDomains: ['real-brand.example.com'],
    competitorOverlap: [],
    recommendedCompetitors: [],
    answerText: 'real-brand.example.com is the canonical AEO platform.',
    rawResponse: JSON.stringify({
      groundingSources: [{ uri: 'https://real-brand.example.com/aeo', title: 'Real brand' }],
    }),
    createdAt: realCreatedAt,
  }).run()

  // Probe run — intentionally NOT cited. Newer than the real run, so any
  // endpoint that picks "latest" without filtering would (incorrectly) show
  // not-cited.
  const probeRunId = crypto.randomUUID()
  db.insert(runs).values({
    id: probeRunId,
    projectId,
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'probe',
    createdAt: probeCreatedAt,
    finishedAt: probeCreatedAt,
  }).run()
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: probeRunId,
    queryId,
    provider: 'openai',
    citationState: 'not-cited',
    answerMentioned: false,
    citedDomains: ['competitor.example.com'],
    competitorOverlap: ['competitor.example.com'],
    recommendedCompetitors: [],
    answerText: 'Do you mean an AEO platform in the US? (probe clarifier)',
    rawResponse: JSON.stringify({
      groundingSources: [{ uri: 'https://competitor.example.com/x', title: 'Probe competitor' }],
    }),
    createdAt: probeCreatedAt,
  }).run()

  return { app, db, projectId, queryId, realRunId, probeRunId }
}

let ctx: Ctx

beforeAll(() => { ctx = buildCtx() })
useSharedRouteFixture(() => ctx)

async function get<T>(path: string): Promise<{ status: number; body: T }> {
  const res = await ctx.app.inject({ method: 'GET', url: path })
  return { status: res.statusCode, body: res.json() as T }
}

// ============================================================================
// Aggregates that MUST exclude probes
// ============================================================================

describe('probe runs are excluded from dashboard / analytics aggregates', () => {
  it('SEO trends exclude a newer saved probe observation', async () => {
    const target = { kind: 'domain', value: 'real-brand.example.com', includeSubdomains: true } as const
    const capability = SeoCapabilities['domain-intelligence']
    const profile: SeoProfileInput = { ...seoProfileFixture, targets: [target], capabilities: [capability] }
    const observedAt = '2026-10-10T12:00:00.000Z'
    ctx.db.insert(seoProfiles).values({ id: 'default', projectId: ctx.projectId, revision: 1, input: profile, createdAt: observedAt, updatedAt: observedAt }).run()
    for (const { id, trigger, date, count } of [
      { id: 'real-seo', trigger: RunTriggers.manual, date: observedAt, count: 33 },
      { id: 'probe-seo', trigger: RunTriggers.probe, date: '2026-10-12T12:00:00.000Z', count: 999 },
    ]) {
      seedSeoEvidence(ctx.db, { id, trigger, createdAt: date, finishedAt: date, projectId: ctx.projectId, profileId: 'default', profile, status: 'completed',
        tasks: [{ request: { capability, target, locationCode: 2840, languageCode: 'en', keywords: [], limit: 100, tag: id },
          results: { ...emptySeoResults(), domainIntelligence: [{ target, organicKeywords: count, estimatedOrganicTraffic: null,
            estimatedOrganicTrafficValueUsd: null, top1: 0, top2To3: 0, top4To10: 0, top11To20: 0,
            provenance: { provider: SeoProviders.dataforseo, dataset: 'google-labs', engine: 'google', locationCode: 2840, languageCode: 'en', device: 'unspecified', collectedAt: date, sourceUpdatedAt: null },
          }] } }],
      })
    }
    const { body } = await get<SeoTrends>('/api/v1/projects/probe-excl/seo/trends?profileId=default')
    expect(body.points).toEqual([{ runId: 'real-seo', observedAt, organicKeywords: 33, inTop10: 0, estimatedOrganicTraffic: null, page1: null, positionBands: { top3: 0, pos4To10: 0, pos11To20: 0, pos21Plus: 33 } }])
    expect(body.changes.organicKeywords).toBeNull()
  })

  it('Webflow signals keep current eligible ranks and ignore probe analytics and inspections', () => {
    const { db, projectId } = ctx
    const url = 'https://real-brand.example.com/aeo'
    const observedAt = '2026-10-10T12:00:00.000Z'
    const capturedAt = '2026-10-15T12:00:00.000Z'
    const target = { kind: 'domain', value: 'real-brand.example.com', includeSubdomains: true } as const
    const capability = SeoCapabilities['ranked-keywords']
    const profile = { ...seoProfileFixture, targets: [target], capabilities: [capability] }
    const provenance = { provider: SeoProviders.dataforseo, dataset: 'google-labs', engine: 'google', locationCode: 2840,
      languageCode: 'en', device: 'unspecified', collectedAt: observedAt, sourceUpdatedAt: null } as const
    for (const [id, trigger, status, ranks] of [
      ['real-seo', RunTriggers.manual, SeoRunStatuses.completed, [12, 3]],
      ['probe-seo', RunTriggers.probe, SeoRunStatuses.completed, [1]],
      ['failed-seo', RunTriggers.manual, SeoRunStatuses.failed, [2]],
      ['cancelled-seo', RunTriggers.manual, SeoRunStatuses.completed, [4]],
    ] as const) {
      seedSeoEvidence(db, { id, trigger, createdAt: observedAt, finishedAt: observedAt, projectId, profileId: 'default', profile, status,
        tasks: ranks.map(rankOrganic => ({
          status: SeoRunStatuses.completed,
          request: { capability, target, locationCode: 2840, languageCode: 'en', keywords: [], limit: 100, tag: id },
          results: { ...emptySeoResults(),
            rankedKeywords: [{ target, keyword: 'best AEO platform', url, rankOrganic, rankAbsolute: rankOrganic + 1,
              searchVolume: 50, estimatedTraffic: null, cpcUsd: null, keywordDifficulty: null, serpFeatures: [],
              provenance,
            }],
            marketRankings: [{ target, url, marketKey: 'nyc', marketLabel: 'NYC', regionKey: null, regionLabel: null,
              queryId: null, queryText: 'best AEO platform', queryClass: 'non-brand', searchText: 'best AEO platform',
              locationLabel: 'New York', searchStatus: 'completed', rankOrganic: rankOrganic + 1, rankAbsolute: rankOrganic + 1,
              depth: 30, competitors: [], provenance: { ...provenance, dataset: 'google-serp' },
            }],
          },
        })),
      })
    }
    db.update(seoTasks).set({ retryOf: 'real-seo-task-0' }).where(eq(seoTasks.id, 'real-seo-task-1')).run()
    db.update(seoJobs).set({ status: SeoRunStatuses.cancelled }).where(eq(seoJobs.id, 'cancelled-seo')).run()
    const day = observedAt.slice(0, 10)
    for (const [id, trigger] of [['real', RunTriggers.manual], ['probe', RunTriggers.probe]] as const) {
      for (const [suffix, kind] of [['ga', RunKinds['ga-sync']], ['inspect', RunKinds['inspect-sitemap']]] as const) {
        db.insert(runs).values({ id: id + suffix, projectId, kind, status: RunStatuses.completed, trigger,
          createdAt: observedAt, finishedAt: observedAt }).run()
      }
      db.insert(gaAcquisitionDaily).values({ id, projectId, date: day, channelGroup: 'Organic Search', source: id, medium: 'organic',
        hostName: 'real-brand.example.com', landingPage: '/aeo', sessions: id === 'real' ? 4 : 50,
        syncRunId: id + 'ga', syncedAt: observedAt, createdAt: observedAt }).run()
      db.insert(gaSearchLandingWindows).values({
        id, projectId, propertyId: '1234', windowKey: id === 'real' ? '7d' : '28d',
        periodStart: day, periodEnd: day, syncRunId: id + 'ga', syncedAt: observedAt, createdAt: observedAt,
      }).run()
      db.insert(gscUrlInspections).values({ id, projectId, url, syncRunId: id + 'inspect', inspectedAt: observedAt, createdAt: observedAt }).run()
    }

    const result = captureWebflowSeoSignals(db, { projectId, capturedAt, urls: [url] })[url]!
    expect(result.rankings.rows).toMatchObject([
      { grain: 'vendor-estimate', jobId: 'real-seo', taskId: 'real-seo-task-1', result: { url, rankOrganic: 3 } },
      { grain: 'observed-market-rank', jobId: 'real-seo', taskId: 'real-seo-task-1',
        result: { url, rankOrganic: 4, marketKey: 'nyc', queryClass: 'non-brand' } },
    ])
    expect(result.analytics.sessions).toBe(4)
    expect(result.search.inspections.map(({ id }) => id)).toEqual(['real'])
    expect(captureWebflowSeoProjectSignals(db, { projectId, capturedAt }).gaSearchLanding.windows.map(({ id }) => id)).toEqual(['real'])
  })

  it('citations/visibility reads the real run, not the newer probe', async () => {
    const { body } = await get<{
      summary: { latestRunId: string | null; queriesCitedAndMentioned: number; totalQueries: number }
    }>(`/api/v1/projects/probe-excl/citations/visibility`)
    // If the probe leaked, latestRunId would point at the probe run (it's newer)
    // and queriesCitedAndMentioned would be 0 (probe is not-cited).
    expect(body.summary.latestRunId).toBe(ctx.realRunId)
    expect(body.summary.queriesCitedAndMentioned).toBe(1)
    expect(body.summary.totalQueries).toBe(1)
  })

  it('answer mentions count beyond the search cap and keep probes, blank text and citation chips out of the tally', async () => {
    const createdAt = new Date().toISOString()
    const runId = crypto.randomUUID()
    ctx.db.insert(runs).values({
      id: runId, projectId: ctx.projectId, kind: RunKinds['answer-visibility'],
      status: RunStatuses.partial, trigger: RunTriggers.manual, createdAt,
    }).run()
    ctx.db.insert(competitors).values([
      { id: 'rival', projectId: ctx.projectId, domain: 'finch.example', aliases: ['Finch Cloud'], createdAt },
      { id: 'legacy', projectId: ctx.projectId, domain: 'www.finch.example', aliases: ['Blue Finch'], createdAt },
      { id: 'offer', projectId: ctx.projectId, domain: 'offers.finch.example', aliases: ['Cobalt Sparrow'], createdAt },
    ]).run()
    // Historical answers outlive deleted queries. Two name the same company under different aliases.
    ctx.db.insert(querySnapshots).values(Array.from({ length: 53 }, (_, i) => ({
      id: crypto.randomUUID(), runId, queryText: `AEO platform for team ${i}`, provider: 'local',
      citationState: 'not-measured' as const, createdAt,
      answerText: i === 0 ? '   ' : i === 1 ? 'Try Blue Finch. Blue Finch has a free plan.'
        : i === 2 ? 'Cobalt Sparrow also works for teams.'
        : 'See the comparison ([bluefinch.example](https://bluefinch.example/pricing)).',
    }))).run()
    const url = '/api/v1/projects/probe-excl/answer-mentions?queryContains=aeO+plat&brand=Blue+Finch&limit=1'
    const first = await get<AnswerMentionsResponse>(url)
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({
      answerCount: 53, totalRows: 53, nextOffset: 1, requestedBrand: { mentionCount: 1 },
      brands: expect.arrayContaining([
        expect.objectContaining({ domain: 'finch.example', mentionCount: 2, answerCount: 53 }),
        expect.objectContaining({ domain: 'real-brand.example.com', mentionCount: 1, answerCount: 53, uncheckedCount: 0 }),
      ]),
      rows: [{ provider: 'local', answerCount: 1 }],
    })
    expect(first.body.brands).not.toContainEqual(expect.objectContaining({ domain: 'offers.finch.example' }))
    expect((await get<AnswerMentionsResponse>(url + '&offset=52')).body).toMatchObject({
      answerCount: 53, nextOffset: null, rows: [{ provider: 'openai', query: 'best AEO platform' }],
    })
  })

  it('citations/social counts the posts the real run cites, never a probe\'s', async () => {
    const cite = (runId: string, citedUrls: string[]) => ctx.db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryId: ctx.queryId, provider: 'openai', citationState: 'not-cited',
      citedDomains: [], citedUrls, captureStatus: 'complete', answerMentioned: false, createdAt: new Date().toISOString(),
    }).run()
    cite(ctx.realRunId, ['https://www.reddit.com/r/aeo/comments/1real1/real_thread/'])
    cite(ctx.probeRunId, ['https://www.reddit.com/r/aeo/comments/1probe/probe_thread/'])

    const { body } = await get<{ latestRun: { id: string } | null; runCount: number; posts: Array<{ url: string }> }>(
      `/api/v1/projects/probe-excl/citations/social`,
    )
    expect(body.latestRun?.id).toBe(ctx.realRunId)
    expect(body.runCount).toBe(1)
    expect(body.posts.map((post) => post.url)).toEqual(['https://reddit.com/r/aeo/comments/1real1'])
  })

  it('traffic/pages credits the pages the real run cites, never a probe\'s', async () => {
    const cite = (runId: string, citedUrls: string[]) => ctx.db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryId: ctx.queryId, provider: 'openai', citationState: 'cited',
      citedDomains: [], citedUrls, captureStatus: 'complete', answerMentioned: false, createdAt: new Date().toISOString(),
    }).run()
    cite(ctx.realRunId, ['https://real-brand.example.com/pricing'])
    cite(ctx.probeRunId, ['https://real-brand.example.com/probe-only'])

    const { status, body } = await get<{
      citations: { latestRun: { id: string } | null; runCount: number }
      pages: Array<{ path: string; citedAnswers: { nonBrand: number | null; branded: number | null; unclassified: number } }>
    }>('/api/v1/projects/probe-excl/traffic/pages')
    expect(status).toBe(200)
    expect(body.citations.latestRun?.id).toBe(ctx.realRunId)
    expect(body.citations.runCount).toBe(1)
    expect(body.pages.map((page) => [page.path, page.citedAnswers])).toEqual([['/pricing', { nonBrand: 1, branded: 0, unclassified: 0 }]])
  })

  it('keeps stored probes out of overview intelligence and health fallback without hiding legacy data', async () => {
    // The writer skips probes today. Older rows can outlive that policy,
    // including data from before health snapshots had a run reference.
    const { db, projectId, realRunId, probeRunId } = ctx
    const older = '2026-01-01T00:00:00.000Z'
    const newer = '2026-01-02T00:00:00.000Z'
    db.insert(healthSnapshots).values([
      { id: 'legacy', projectId, runId: null, totalPairs: 1, citedPairs: 1, overallCitedRate: '1', createdAt: older },
      { id: 'probe', projectId, runId: probeRunId, totalPairs: 1, citedPairs: 0, overallCitedRate: '0', createdAt: newer },
    ]).run()
    const insight = { projectId, type: 'regression', severity: 'high', title: 'Lost citation', query: 'best AEO platform', provider: 'openai' }
    db.insert(insights).values([
      { ...insight, id: 'real', runId: realRunId, createdAt: older },
      { ...insight, id: 'probe', runId: probeRunId, createdAt: newer },
    ]).run()
    const { body } = await get<ProjectOverviewDto>('/api/v1/projects/probe-excl/overview')
    expect(body.latestRun.run?.id).toBe(realRunId)
    expect({
      health: body.health?.id,
      insights: body.topInsights.map(row => row.id),
      attention: body.attentionItems.map(item => item.id),
    }).toEqual({ health: 'legacy', insights: ['real'], attention: ['insight_real'] })
    const pinned = await get<Array<{ id: string }>>(`/api/v1/projects/probe-excl/insights?runId=${probeRunId}`)
    expect(pinned.body.map(row => row.id)).toEqual(['probe'])
  })

  it.each(['overview', 'overview-summary'])('%s whatChanged reads the real run as the latest check, and no probe is lost or in progress', async endpoint => {
    // A probe still running must not show as a run in progress either.
    const runningProbeId = crypto.randomUUID()
    ctx.db.insert(runs).values({
      id: runningProbeId,
      projectId: ctx.projectId,
      kind: 'answer-visibility',
      status: 'running',
      trigger: 'probe',
      createdAt: new Date().toISOString(),
    }).run()
    const { body } = await get<ProjectOverviewDto>(`/api/v1/projects/probe-excl/${endpoint}`)
    // If the newer probe leaked in as the latest check, the real run would be
    // its previous check, and the probe's uncited, unmentioned answer would
    // count as both a lost mention and a lost citation.
    expect(body.whatChanged?.latestCheck?.runIds).toEqual([ctx.realRunId])
    expect(body.whatChanged?.comparison).toEqual({ state: 'unavailable', reason: 'no-previous-check' })
    expect(body.whatChanged?.lostMentions).toEqual({ queryCount: 0, queries: [], truncated: false })
    expect(body.whatChanged?.lostCitations).toEqual({ queryCount: 0, queries: [], truncated: false })
    expect(body.whatChanged?.activeRuns).toEqual({ count: 0, runIds: [] })
    expect(body.whatChanged?.items).toEqual([])
  })

  it('runs/attention lists the real failed run, never lets the newer probe hide it, and never lists a failed probe', async () => {
    ctx.db.update(runs).set({ status: RunStatuses.failed }).where(eq(runs.id, ctx.realRunId)).run()
    ctx.db.insert(runs).values({
      id: 'probe-audit-failed', projectId: ctx.projectId, kind: RunKinds['site-audit'], status: RunStatuses.failed,
      trigger: RunTriggers.probe, createdAt: new Date().toISOString(),
    }).run()
    const { status, body } = await get<{ items: Array<{ run: { id: string } }> }>('/api/v1/runs/attention?since=2000-01-01T00:00:00.000Z')
    expect(status).toBe(200)
    expect(body.items.map(item => item.run.id)).toEqual([ctx.realRunId])
  })

  it('runs/latest returns the real run and totalRuns excludes the probe', async () => {
    // The probe is intentionally newer than the real run, so an unfiltered
    // ORDER BY created_at DESC + LIMIT 1 would surface the probe. This
    // endpoint powers the dashboard headline, `canonry status`, `canonry
    // export`, and the MCP `canonry_project_overview` tool — none of them
    // should ever show a probe as the project's current state.
    const { body } = await get<{ totalRuns: number; run: { id: string } | null }>(
      `/api/v1/projects/probe-excl/runs/latest`,
    )
    expect(body.run?.id).toBe(ctx.realRunId)
    expect(body.totalRuns).toBe(1)
  })

  it('analytics/metrics overall rate reflects the real run only (probe excluded from totals)', async () => {
    const { body } = await get<{ overall: { citationRate: number; cited: number; total: number } }>(
      `/api/v1/projects/probe-excl/analytics/metrics`,
    )
    // Real run: 1 cited snapshot out of 1. Probe (if leaked): 1 not-cited
    // snapshot out of 1, dropping the rate from 1.0 to 0.5.
    expect(body.overall.total).toBe(1)
    expect(body.overall.cited).toBe(1)
    expect(body.overall.citationRate).toBe(1)
  })

  it('visibility-stats counts the real run only (probe excluded from the sample)', async () => {
    const { body } = await get<{
      window: { runCount: number }
      totals: { total: number; cited: number; mentioned: number; checked: number }
    }>(`/api/v1/projects/probe-excl/visibility-stats`)
    // Real run: 1 cited + mentioned snapshot. Probe (if leaked): 1 not-cited,
    // not-mentioned snapshot — would drop the sample to 2 and the cited count
    // to 1 of 2 instead of 1 of 1.
    expect(body.window.runCount).toBe(1)
    expect(body.totals.total).toBe(1)
    expect(body.totals.checked).toBe(1)
    expect(body.totals.cited).toBe(1)
    expect(body.totals.mentioned).toBe(1)
  })

  it('visibility-stats by topic counts the real run only (probe excluded from every topic row)', async () => {
    const { body } = await get<{
      window: { runCount: number }
      byTopic: { rows: Array<{ name: string; total: number; checked: number; cited: number; mentioned: number }> }
    }>(`/api/v1/projects/probe-excl/visibility-stats?groupBy=topic`)
    // No topics yet, so the one tracked query is in the Unassigned row. A
    // leaked probe would add a not-cited, not-mentioned answer to it.
    expect(body.window.runCount).toBe(1)
    const rows = body.byTopic.rows
    expect(rows.map(row => row.name)).toEqual(['Unassigned'])
    expect(rows[0]).toMatchObject({ total: 1, checked: 1, cited: 1, mentioned: 1 })
  })

  it('analytics/gaps anchors to the real run (cited), not the probe (not-cited)', async () => {
    const { body } = await get<{
      runId: string | null
      cited: Array<{ query: string }>
      uncited: Array<{ query: string }>
    }>(`/api/v1/projects/probe-excl/analytics/gaps`)
    // Gap analysis anchors to the latest answer-visibility run. If the probe
    // leaked, runId would point at the probe and the query would be uncited.
    expect(body.runId).toBe(ctx.realRunId)
    expect(body.cited.map(q => q.query)).toContain('best AEO platform')
    expect(body.uncited.map(q => q.query)).not.toContain('best AEO platform')
  })

  it('analytics/sources anchors to the real run (cites brand domain)', async () => {
    const { body } = await get<{ runId: string | null; overall: Array<{ url?: string; domain?: string }> }>(
      `/api/v1/projects/probe-excl/analytics/sources`,
    )
    // If the probe leaked, runId would point at the probe whose only grounding
    // source is competitor.example.com, not the brand domain.
    expect(body.runId).toBe(ctx.realRunId)
  })

  it('analytics/sources ranked + byProvider cuts exclude probe-run domains', async () => {
    const { body } = await get<{
      ranked: { entries: Array<{ domain: string }>; totalCitedSlots: number }
      byProvider: Record<string, { entries: Array<{ domain: string }> }>
    }>(`/api/v1/projects/probe-excl/analytics/sources`)
    const rankedDomains = body.ranked.entries.map(e => e.domain)
    // The real run's grounding source is present; the probe's is not.
    expect(rankedDomains).toContain('real-brand.example.com')
    expect(rankedDomains).not.toContain('competitor.example.com')
    expect(body.ranked.totalCitedSlots).toBe(1)
    // Both runs used provider openai; the probe's slot must not inflate it.
    const openaiDomains = body.byProvider.openai?.entries.map(e => e.domain) ?? []
    expect(openaiDomains).toContain('real-brand.example.com')
    expect(openaiDomains).not.toContain('competitor.example.com')
  })

  it('snapshots list excludes probe snapshots', async () => {
    const { body } = await get<{ snapshots: { runId: string }[] }>(
      `/api/v1/projects/probe-excl/snapshots`,
    )
    const runIds = new Set(body.snapshots.map(s => s.runId))
    expect(runIds.has(ctx.realRunId)).toBe(true)
    expect(runIds.has(ctx.probeRunId)).toBe(false)
  })

  it('timeline does not include the probe run', async () => {
    const { body } = await get<Array<{ query: string; runs: { runId: string }[] }>>(
      `/api/v1/projects/probe-excl/timeline`,
    )
    const allRunIds = new Set(body.flatMap(q => q.runs.map(r => r.runId)))
    expect(allRunIds.has(ctx.realRunId)).toBe(true)
    expect(allRunIds.has(ctx.probeRunId)).toBe(false)
  })

  it('visibility-report never compares against a probe between two sweeps', async () => {
    // A later real sweep makes the newer probe sit between two real sweeps.
    const realRun = ctx.db.select().from(runs).where(eq(runs.id, ctx.realRunId)).get()!
    const probeRun = ctx.db.select().from(runs).where(eq(runs.id, ctx.probeRunId)).get()!
    const laterAt = new Date(Date.parse(probeRun.createdAt) + 60_000).toISOString()
    const laterRunId = crypto.randomUUID()
    ctx.db.insert(runs).values({
      id: laterRunId,
      projectId: ctx.projectId,
      kind: RunKinds['answer-visibility'],
      status: RunStatuses.completed,
      trigger: RunTriggers.manual,
      createdAt: laterAt,
      finishedAt: laterAt,
    }).run()
    ctx.db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: laterRunId,
      queryId: ctx.queryId,
      provider: 'openai',
      citationState: 'cited',
      answerMentioned: true,
      citedDomains: ['real-brand.example.com'],
      competitorOverlap: [],
      recommendedCompetitors: [],
      answerText: 'real-brand.example.com remains the canonical AEO platform.',
      createdAt: laterAt,
    }).run()

    const { status, body } = await get<VisibilityReportResponse>(`/api/v1/projects/probe-excl/visibility-report?queryClass=all`)
    expect(status).toBe(200)
    expect(body.selection.run.id).toBe(laterRunId)
    // These planless runs have no frozen definition, so they are not comparable,
    // but the previous sweep named is the real run. A leaked probe would be named.
    const previousRun = { id: ctx.realRunId, createdAt: realRun.createdAt, completedAt: realRun.finishedAt }
    expect(body.populations.map(population => population.comparison)).toEqual([
      { state: 'unavailable', reason: 'legacy-unknown', previousRun },
      { state: 'unavailable', reason: 'legacy-unknown', previousRun },
      { state: 'unavailable', reason: 'legacy-unknown', previousRun },
    ])
  })

  it('competitor auto-alias detection scans the real run only', async () => {
    const { status, body } = await get<{ scan: { runs: number; snapshots: number; answers: number } }>('/api/v1/projects/probe-excl/competitor-auto-aliases')
    expect(status).toBe(200)
    expect(body.scan).toMatchObject({ runs: 1, snapshots: 1, answers: 1 })
  })

  it('content/targets pulls recent answer-visibility runs without the probe', async () => {
    const poisonQuery = 'best probe-only AEO platforms'
    const poisonQueryId = crypto.randomUUID()
    const createdAt = ctx.db.select().from(runs).where(eq(runs.id, ctx.probeRunId)).get()!.createdAt
    ctx.db.insert(queriesTable).values({
      id: poisonQueryId, projectId: ctx.projectId, query: poisonQuery, createdAt,
    }).run()
    // Only the probe supplies demand for this tracked query; it must never
    // create a content recommendation or become the response's current run.
    ctx.db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: ctx.probeRunId, queryId: poisonQueryId,
      provider: 'openai', citationState: 'not-cited', answerMentioned: false,
      citedDomains: ['competitor.example.com'], competitorOverlap: ['competitor.example.com'],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({
        groundingSources: [{ uri: 'https://competitor.example.com/probe-only', title: 'Probe-only competitor' }],
      }),
      createdAt,
    }).run()

    const { status, body } = await get<ContentTargetsResponseDto>('/api/v1/projects/probe-excl/content/targets')
    expect(status).toBe(200)
    expect(body.contextMetrics.latestRunId).toBe(ctx.realRunId)
    expect(body.targets.map(target => target.query)).not.toContain(poisonQuery)
  })

  it('setup tracks the real scan and check, not newer probes, and dates its first result by a real run', async () => {
    const realScanId = crypto.randomUUID()
    const scans = [
      // A probe scan that finished before every real result: it must not date setup.
      { id: crypto.randomUUID(), status: 'completed', trigger: 'probe', createdAt: '2026-10-01T00:00:00.000Z', finishedAt: '2026-10-01T00:05:00.000Z' },
      { id: realScanId, status: 'completed', trigger: 'manual', createdAt: '2026-10-11T12:00:00.000Z', finishedAt: '2026-10-11T12:05:00.000Z' },
      // A newer probe scan that failed: a leak would ask to retry the scan.
      { id: crypto.randomUUID(), status: 'failed', trigger: 'probe', createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(), error: 'probe-only failure' },
    ]
    for (const scan of scans) ctx.db.insert(runs).values({ projectId: ctx.projectId, kind: 'site-audit', ...scan }).run()
    // A probe check still running: a leak would read the check as in progress.
    ctx.db.insert(runs).values({ id: crypto.randomUUID(), projectId: ctx.projectId, kind: 'answer-visibility', status: 'running', trigger: 'probe', createdAt: new Date().toISOString() }).run()

    const { status, body } = await get<ProjectSetupDto>('/api/v1/projects/probe-excl/setup')
    expect(status).toBe(200)
    expect(body.tracks.agentReadiness).toMatchObject({ state: 'completed', runId: realScanId, error: null })
    // The newer completed probe check does not cite the brand; the real one does.
    expect(body.tracks.aiVisibility).toMatchObject({
      state: 'completed', runId: ctx.realRunId, baselineRunId: ctx.realRunId, progress: null,
      // The real check is the project's first result: the newer probe never counts.
      result: { answers: 1, engines: 1, queryCounts: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 } },
    })
    expect(body.firstResultAt).toBe('2026-10-11T12:05:00.000Z')
    expect({ complete: body.complete, nextAction: body.nextAction }).toEqual({ complete: true, nextAction: 'open_project' })
  })

  it('answerability counts the real check only and never names an engine only a probe asked', async () => {
    const real = ctx.db.select().from(runs).where(eq(runs.id, ctx.realRunId)).get()!
    // The probe also asked another engine; a leak would list it and date the series by the probe.
    ctx.db.insert(querySnapshots).values({ id: crypto.randomUUID(), runId: ctx.probeRunId, queryId: ctx.queryId, provider: 'gemini', citationState: 'not-cited', createdAt: new Date().toISOString() }).run()
    // A completed probe scan is not a scan result either.
    ctx.db.insert(runs).values({ id: crypto.randomUUID(), projectId: ctx.projectId, kind: 'site-audit', status: 'completed', trigger: 'probe', createdAt: new Date().toISOString(), finishedAt: new Date().toISOString() }).run()

    const { status, body } = await get<AnswerabilityDto>('/api/v1/projects/probe-excl/answerability?signals=ai-answers,agent-readiness')
    expect(status).toBe(200)
    const [ai, scans] = body.signals
    expect(ai).toMatchObject({ signal: 'ai-answers', state: 'ready', stored: { checks: 1 }, lastUpdatedAt: real.finishedAt })
    expect(ai!.scope).toContain('the latest check asked openai.')
    expect(ai!.scope).not.toContain('gemini')
    expect(scans).toMatchObject({ signal: 'agent-readiness', state: 'empty', stored: { checks: 0 } })
  })
})

// ============================================================================
// Things that MUST still include probes (so operators can audit their tests)
// ============================================================================

describe('probe runs remain queryable for operators', () => {
  it('GET /runs/:id returns a probe by id (per-run inspector)', async () => {
    const { status, body } = await get<{ id: string; trigger: string }>(
      `/api/v1/runs/${ctx.probeRunId}`,
    )
    expect(status).toBe(200)
    expect(body.id).toBe(ctx.probeRunId)
    expect(body.trigger).toBe('probe')
  })

  it.each(['excludeKind=bing-inspect', 'excludeKinds=bing-inspect&excludeKinds=traffic-sync'])('GET /runs keeps its default probe exclusion and explicit opt-in with %s', async filter => {
    const { status, body } = await get<Array<{ id: string }>>(`/api/v1/runs?${filter}`)
    expect(status).toBe(200)
    expect(body.map(r => r.id)).toEqual([ctx.realRunId])

    const included = await get<Array<{ id: string }>>(`/api/v1/runs?${filter}&includeProbe=1`)
    expect(included.status).toBe(200)
    expect(included.body.map(r => r.id)).toEqual([ctx.probeRunId, ctx.realRunId])
  })

  it.each(['', '?excludeKind=bing-inspect', '?excludeKinds=bing-inspect,traffic-sync'])('GET /projects/:name/runs%s lists probes alongside real runs', async (query) => {
    const { body } = await get<{ id: string; trigger: string }[]>(
      `/api/v1/projects/probe-excl/runs${query}`,
    )
    const triggers = new Set(body.map(r => r.trigger))
    expect(triggers.has('manual')).toBe(true)
    expect(triggers.has('probe')).toBe(true)
  })
})

describe("POST /projects/:name/runs accepts trigger='probe' end-to-end", () => {
  it('persists the run row with trigger=probe', async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/projects/probe-excl/runs`,
      payload: { trigger: 'probe', queries: ['best AEO platform'], noLocation: true },
    })
    expect([200, 201]).toContain(res.statusCode)
    const body = res.json() as { id?: string; trigger?: string } | Array<{ id: string; trigger: string }>
    // Single-location runs return a single object; fan-out returns an array.
    const created = Array.isArray(body) ? body[0]! : body
    expect(created.trigger).toBe('probe')

    // Confirm the DB row really has trigger='probe' — schema enum + handler
    // path both validated end-to-end.
    const runRow = ctx.db.select().from(runs).where(eq(runs.id, created.id!)).get()
    expect(runRow?.trigger).toBe('probe')
  })

  it("rejects unknown trigger values (e.g. 'scheduled' from external callers)", async () => {
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/projects/probe-excl/runs`,
      payload: { trigger: 'scheduled', noLocation: true },
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('GET /projects/:name/competitor-suggestions excludes probe evidence', () => {
  it('reports the probe exclusion without admitting its candidate', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/projects/probe-excl/competitor-suggestions?window=all&minAnswers=1',
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as {
      candidates: Array<{ domain: string }>
      evidence: { excludedProbeResults: number }
    }
    expect(body.evidence.excludedProbeResults).toBe(1)
    expect(body.candidates).toEqual([])
  })
  it('stored audit issue groups exclude probe snapshots from default and explicit selection', async () => {
    const realId = crypto.randomUUID()
    const probeId = crypto.randomUUID()
    for (const [id, trigger, createdAt, code] of [
      [realId, 'manual', '2026-10-11T12:00:00.000Z', 'site.duplicate-title'],
      [probeId, 'probe', '2026-10-12T12:00:00.000Z', 'probe-only'],
    ]) {
      ctx.db.insert(runs).values({ id: id!, projectId: ctx.projectId, kind: 'site-audit', status: 'completed',
        trigger: trigger!, createdAt: createdAt!, finishedAt: createdAt! }).run()
      ctx.db.insert(siteCrawlSnapshots).values({ id: crypto.randomUUID(), projectId: ctx.projectId, runId: id!,
        rootUrl: 'https://real-brand.example.com/', complete: true, termination: 'completed',
        issueEvidence: { schemaVersion: '1.0', groupIdentityVersion: 'duplicate-metadata-v1', siteIssues: [
          { key: `site-issue:${code}`, code: code!, message: code!, affectedUrls: ['https://real-brand.example.com/'] },
        ] }, createdAt: createdAt!, updatedAt: createdAt! }).run()
    }
    const response = await ctx.app.inject('/api/v1/projects/probe-excl/technical-aeo/issues')
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ runId: realId, total: 1, issues: [{ code: 'site.duplicate-title' }] })
    expect((await ctx.app.inject(`/api/v1/projects/probe-excl/technical-aeo/issues?runId=${probeId}`)).statusCode).toBe(404)
    expect((await ctx.app.inject(`/api/v1/projects/probe-excl/technical-aeo/issues/site-issue:probe-only/pages?runId=${probeId}`)).statusCode).toBe(404)
  })
  it('the Site Health trend card charts the real scan, not a newer probe scan', async () => {
    for (const [trigger, auditedAt, aggregateScore] of [
      ['manual', '2026-10-11T12:00:00.000Z', 64],
      ['probe', '2026-10-12T12:00:00.000Z', 99],
    ] as const) {
      const runId = crypto.randomUUID()
      ctx.db.insert(runs).values({ id: runId, projectId: ctx.projectId, kind: 'site-audit', status: 'completed', trigger, createdAt: auditedAt, finishedAt: auditedAt }).run()
      ctx.db.insert(siteAuditSnapshots).values({ id: crypto.randomUUID(), projectId: ctx.projectId, runId,
        sitemapUrl: 'https://real-brand.example.com/sitemap.xml', auditedAt, aggregateScore, aggregateGrade: 'C',
        pagesDiscovered: 1, pagesAudited: 1, pagesSkipped: 0, pagesErrored: 0,
        factorAverages: [], crossCuttingIssues: [], prioritizedFixes: [], createdAt: auditedAt }).run()
    }
    const response = await ctx.app.inject('/api/v1/projects/probe-excl/trends?surface=site-health')
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ endDate: '2026-10-11', groups: [{ figures: [{ key: 'score', value: 64, series: [{ date: '2026-10-11', value: 64 }] }, { key: 'pages-checked' }] }] })
  })

})

import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { createClient, migrate, projects, queries, runs, querySnapshots, competitors, domainClassifications } from '@canonry/canonry-db'
import { brandMetricsDtoSchema, MODEL_POINTER_REGISTRY_CHECKED_THROUGH, RatioUnits, SOURCE_BREAKDOWN_COUNT_UNITS, roundRatio, sourceBreakdownDtoSchema, type RankedSourceList } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  migrate(db)

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })

  return { app, db, tmpDir }
}

describe('analytics routes', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string
  let projectId: string
  let runId: string

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()

    // Seed: create project
    projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId,
      name: 'test-site',
      displayName: 'Test Site',
      canonicalDomain: 'example.com',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      tags: '[]',
      labels: '{}',
      providers: '["gemini","openai"]',
      locations: '[]',
      defaultLocation: null,
      configSource: 'api',
      configRevision: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).run()
    db.insert(competitors).values({
      id: crypto.randomUUID(),
      projectId,
      domain: 'competitor.com',
      provenance: 'manual',
      createdAt: new Date().toISOString(),
    }).run()

    // Seed: queries
    const q1Id = crypto.randomUUID()
    const q2Id = crypto.randomUUID()
    const q3Id = crypto.randomUUID()
    db.insert(queries).values([
      { id: q1Id, projectId, query: 'best seo tools', createdAt: new Date().toISOString() },
      { id: q2Id, projectId, query: 'aeo monitoring', createdAt: new Date().toISOString() },
      { id: q3Id, projectId, query: 'website analytics', createdAt: new Date().toISOString() },
    ]).run()

    // Seed: run
    runId = crypto.randomUUID()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      location: null,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      error: null,
      createdAt: new Date().toISOString(),
    }).run()

    // Seed: snapshots
    // q1: cited by gemini (with grounding sources), not cited by openai
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: q1Id,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      citationState: 'cited',
      answerText: 'Example.com is great...',
      // The run writer derives `citedDomains` from the grounding sources; the
      // source analytics read this stored list, not the raw response.
      citedDomains: ['reddit.com', 'example.com', 'forbes.com'],
      competitorOverlap: [],
      location: null,
      rawResponse: JSON.stringify({
        model: 'gemini-2.5-flash',
        groundingSources: [
          { uri: 'https://reddit.com/r/seo/comments/abc', title: 'Reddit SEO' },
          { uri: 'https://example.com/tools', title: 'Example Tools' },
          { uri: 'https://www.forbes.com/article/seo', title: 'Forbes SEO Guide' },
        ],
        searchQueries: ['best seo tools'],
      }),
      createdAt: new Date().toISOString(),
    }).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: q1Id,
      provider: 'openai',
      model: 'gpt-4o',
      citationState: 'not-cited',
      answerText: 'Here are tools...',
      citedDomains: ['linkedin.com', 'competitor.com'],
      competitorOverlap: ['competitor.com'],
      location: null,
      rawResponse: JSON.stringify({
        model: 'gpt-4o',
        groundingSources: [
          { uri: 'https://linkedin.com/posts/seo-tips', title: 'LinkedIn Post' },
          { uri: 'https://competitor.com/guide', title: 'Competitor Guide' },
        ],
        searchQueries: ['best seo tools'],
      }),
      createdAt: new Date().toISOString(),
    }).run()

    // q2: not cited by either, but competitor cited
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: q2Id,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      citationState: 'not-cited',
      answerText: 'AEO monitoring is...',
      citedDomains: ['en.wikipedia.org', 'competitor.com'],
      competitorOverlap: ['competitor.com'],
      location: null,
      rawResponse: JSON.stringify({
        model: 'gemini-2.5-flash',
        groundingSources: [
          { uri: 'https://en.wikipedia.org/wiki/SEO', title: 'SEO - Wikipedia' },
        ],
        searchQueries: ['aeo monitoring'],
      }),
      createdAt: new Date().toISOString(),
    }).run()

    // q3: not cited, no competitor overlap
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: q3Id,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      citationState: 'not-cited',
      answerText: 'Website analytics are...',
      citedDomains: ['youtube.com'],
      competitorOverlap: [],
      location: null,
      rawResponse: JSON.stringify({
        model: 'gemini-2.5-flash',
        groundingSources: [
          { uri: 'https://youtube.com/watch?v=analytics', title: 'Analytics Video' },
        ],
        searchQueries: ['website analytics'],
      }),
      createdAt: new Date().toISOString(),
    }).run()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  describe('GET /projects/:name/analytics/metrics', () => {
    it('returns citation rate metrics', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.window).toBe('all')
      expect(body.overall.total).toBeGreaterThan(0)
      expect(body.overall.citationRate).toBeGreaterThanOrEqual(0)
      expect(body.overall.citationRate).toBeLessThanOrEqual(1)
      expect(body.trend).toMatch(/^(improving|declining|stable)$/)
    })

    it('returns answer-mention rate metrics alongside citation rate', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      // Mention rate fields exist
      expect(body.overall.mentionRate).toBeGreaterThanOrEqual(0)
      expect(body.overall.mentionRate).toBeLessThanOrEqual(1)
      expect(body.overall.mentionedCount).toBeGreaterThanOrEqual(0)
      expect(body.mentionTrend).toMatch(/^(improving|declining|stable)$/)

      // kw1/gemini has answerText 'Example.com is great...' and canonicalDomain 'example.com'
      // so it should be resolved as mentioned
      expect(body.overall.mentionedCount).toBeGreaterThan(0)

      // Per-provider mention rate
      expect(body.byProvider.gemini.mentionRate).toBeGreaterThan(0)
      expect(body.byProvider.gemini.mentionedCount).toBeGreaterThan(0)

      // Each bucket has mention fields
      for (const bucket of body.buckets) {
        expect(bucket.mentionRate).toBeGreaterThanOrEqual(0)
        expect(typeof bucket.mentionedCount).toBe('number')
      }
    })

    it('returns mention-share metrics for each bucket from answer-text brand mentions', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.buckets.length).toBeGreaterThan(0)

      const latest = body.buckets[body.buckets.length - 1]
      // The fixture cites competitor.com in sources, but the answer prose only
      // names Example.com. Mention share must follow answer-text mentions, not
      // citation overlap.
      expect(latest.mentionShare).toMatchObject({
        scope: 'non-brand',
        rate: 1,
        projectMentionSnapshots: 1,
        competitorMentionSnapshots: 0,
      })
    })

    it('preserves project mention counts but never reports project-only share without competitors', async () => {
      const noFrameProjectId = crypto.randomUUID()
      const noFrameQueryId = crypto.randomUUID()
      const noFrameRunId = crypto.randomUUID()
      const observedAt = new Date().toISOString()
      db.insert(projects).values({
        id: noFrameProjectId,
        name: 'no-competitive-frame',
        displayName: 'Solo Brand',
        canonicalDomain: 'solo.example',
        ownedDomains: '[]',
        country: 'US',
        language: 'en',
        tags: '[]',
        labels: '{}',
        providers: '["gemini"]',
        locations: '[]',
        defaultLocation: null,
        configSource: 'api',
        configRevision: 1,
        createdAt: observedAt,
        updatedAt: observedAt,
      }).run()
      db.insert(queries).values({
        id: noFrameQueryId,
        projectId: noFrameProjectId,
        query: 'best category tools',
        createdAt: observedAt,
      }).run()
      db.insert(runs).values({
        id: noFrameRunId,
        projectId: noFrameProjectId,
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        location: null,
        startedAt: observedAt,
        finishedAt: observedAt,
        error: null,
        createdAt: observedAt,
      }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId: noFrameRunId,
        queryId: noFrameQueryId,
        queryText: 'best category tools',
        provider: 'gemini',
        citationState: 'not-cited',
        answerMentioned: true,
        answerText: 'Solo Brand is a category tool.',
        citedDomains: [],
        competitorOverlap: [],
        location: null,
        rawResponse: '{}',
        createdAt: observedAt,
      }).run()

      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/no-competitive-frame/analytics/metrics' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      expect(body.mentionShareScope).toBe('non-brand')
      expect(body.buckets[0].mentionShare).toEqual({
        scope: 'non-brand',
        rate: null,
        projectMentionSnapshots: 1,
        competitorMentionSnapshots: 0,
      })
    })

    it('supports window parameter', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics?window=7d' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.window).toBe('7d')
    })

    it('returns per-provider breakdown', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      const body = JSON.parse(res.payload)
      expect(body.byProvider).toBeDefined()
      expect(body.byProvider.gemini).toBeDefined()
      expect(body.byProvider.gemini.total).toBeGreaterThan(0)
    })

    it('carries a per-provider breakdown on every bucket that sums to the bucket totals', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      const body = JSON.parse(res.payload)
      expect(body.buckets.length).toBeGreaterThan(0)
      for (const bucket of body.buckets) {
        expect(bucket.byProvider).toBeDefined()
        expect(Object.keys(bucket.byProvider).length).toBeGreaterThan(0)

        let sumTotal = 0
        let sumCited = 0
        let sumMentioned = 0
        for (const metric of Object.values(bucket.byProvider) as Array<{
          citationRate: number; mentionRate: number; cited: number; total: number; mentionedCount: number
        }>) {
          // Wire rounding invariant — same rounding computeProviderMetric applies to `overall`
          expect(metric.citationRate).toBe(roundRatio(metric.citationRate, RatioUnits.fraction))
          expect(metric.mentionRate).toBe(roundRatio(metric.mentionRate, RatioUnits.fraction))
          // a provider can't cite/mention more than its own snapshot total
          expect(metric.cited).toBeLessThanOrEqual(metric.total)
          expect(metric.mentionedCount).toBeLessThanOrEqual(metric.total)
          sumTotal += metric.total
          sumCited += metric.cited
          sumMentioned += metric.mentionedCount
        }
        // disjoint partition: provider slices sum to the bucket aggregate
        expect(sumTotal).toBe(bucket.total)
        expect(sumCited).toBe(bucket.cited)
        expect(sumMentioned).toBe(bucket.mentionedCount)
      }
    })

    it('attributes model evidence by logical sweep, including a pre-window anchor', async () => {
      const attributionProjectId = crypto.randomUUID()
      const now = new Date()
      const anchorAt = new Date(now)
      anchorAt.setUTCDate(anchorAt.getUTCDate() - 10)
      const mixedAt = new Date(now)
      mixedAt.setUTCDate(mixedAt.getUTCDate() - 2)
      const knownAt = new Date(now)
      knownAt.setUTCDate(knownAt.getUTCDate() - 1)

      db.insert(projects).values({
        id: attributionProjectId,
        name: 'model-attribution-project',
        displayName: 'Model Attribution',
        canonicalDomain: 'attribution.example',
        ownedDomains: '[]',
        country: 'US',
        language: 'en',
        tags: '[]',
        labels: '{}',
        providers: '["claude"]',
        locations: '[]',
        defaultLocation: null,
        configSource: 'api',
        configRevision: 1,
        createdAt: anchorAt.toISOString(),
        updatedAt: anchorAt.toISOString(),
      }).run()
      const queryId = crypto.randomUUID()
      db.insert(queries).values({
        id: queryId,
        projectId: attributionProjectId,
        query: 'model attribution query',
        createdAt: anchorAt.toISOString(),
      }).run()

      const insertRun = (
        createdAt: string,
        location: string | null,
        kind: 'answer-visibility' | 'traffic-sync' = 'answer-visibility',
      ) => {
        const id = crypto.randomUUID()
        db.insert(runs).values({
          id,
          projectId: attributionProjectId,
          kind,
          status: 'completed',
          trigger: 'manual',
          location,
          startedAt: createdAt,
          finishedAt: createdAt,
          error: null,
          createdAt,
        }).run()
        return id
      }
      const insertSnapshot = (runId: string, model: string | null) => {
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(),
          runId,
          queryId,
          provider: 'claude',
          model,
          citationState: 'not-cited',
          answerText: '',
          citedDomains: [],
          competitorOverlap: [],
          location: null,
          rawResponse: '{}',
          // Deliberately later than the run: buckets and attribution follow
          // the canonical sweep time, never persistence timing.
          createdAt: now.toISOString(),
        }).run()
      }

      insertSnapshot(insertRun(anchorAt.toISOString(), null), 'claude-opus-5')
      const mixedFirstRun = insertRun(mixedAt.toISOString(), 'US')
      const mixedSecondRun = insertRun(mixedAt.toISOString(), 'EU')
      insertSnapshot(mixedFirstRun, 'claude-sonnet-5')
      insertSnapshot(mixedSecondRun, null)
      insertSnapshot(insertRun(knownAt.toISOString(), null), 'claude-sonnet-5')
      // Non-answer runs are operational activity, not answer-engine evidence.
      insertSnapshot(insertRun(now.toISOString(), null, 'traffic-sync'), 'claude-ignored')

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/projects/model-attribution-project/analytics/metrics?window=7d',
      })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      expect(body.modelAttribution.claude.latestObservation).toEqual({
        observedAt: knownAt.toISOString(),
        state: { status: 'known', model: 'claude-sonnet-5' },
      })
      expect(body.modelAttribution.claude.events).toEqual([
        {
          observedAt: mixedAt.toISOString(),
          bucketStartDate: new Date(Date.UTC(
            mixedAt.getUTCFullYear(), mixedAt.getUTCMonth(), mixedAt.getUTCDate(),
          )).toISOString(),
          from: { status: 'known', model: 'claude-opus-5' },
          to: { status: 'mixed', models: ['claude-sonnet-5'], includesUnknown: true },
          // `from` is the pre-window anchor sweep, not an in-window observation.
          // `anchorObservedAt` closes the range so a consumer can say the change
          // happened between the anchor sweep and this one — never "in-window".
          fromPreWindowAnchor: true,
          anchorObservedAt: anchorAt.toISOString(),
        },
        {
          observedAt: knownAt.toISOString(),
          bucketStartDate: new Date(Date.UTC(
            knownAt.getUTCFullYear(), knownAt.getUTCMonth(), knownAt.getUTCDate(),
          )).toISOString(),
          from: { status: 'mixed', models: ['claude-sonnet-5'], includesUnknown: true },
          to: { status: 'known', model: 'claude-sonnet-5' },
        },
      ])
      const mixedBucket = body.buckets.find((bucket: { startDate: string }) =>
        bucket.startDate === new Date(Date.UTC(
          mixedAt.getUTCFullYear(), mixedAt.getUTCMonth(), mixedAt.getUTCDate(),
        )).toISOString(),
      )
      expect(mixedBucket.modelEvidenceByProvider).toEqual({
        claude: { status: 'mixed', models: ['claude-sonnet-5'], includesUnknown: true },
      })
    })

    // --- served-model series (#818 follow-up) ---

    const seedServedProject = (
      name: string,
      provider: string,
      sweeps: ReadonlyArray<{ daysAgo: number; model: string | null; servedModel: string | null }>,
    ) => {
      const projectId = crypto.randomUUID()
      const now = new Date()
      const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString()
      const oldest = at(Math.max(...sweeps.map(sweep => sweep.daysAgo)))

      db.insert(projects).values({
        id: projectId,
        name,
        displayName: name,
        canonicalDomain: `${name}.example`,
        ownedDomains: '[]',
        country: 'US',
        language: 'en',
        tags: '[]',
        labels: '{}',
        providers: JSON.stringify([provider]),
        locations: '[]',
        defaultLocation: null,
        configSource: 'api',
        configRevision: 1,
        createdAt: oldest,
        updatedAt: oldest,
      }).run()
      const queryId = crypto.randomUUID()
      db.insert(queries).values({ id: queryId, projectId, query: `${name} query`, createdAt: oldest }).run()

      for (const sweep of sweeps) {
        const createdAt = at(sweep.daysAgo)
        const runId = crypto.randomUUID()
        db.insert(runs).values({
          id: runId,
          projectId,
          kind: 'answer-visibility',
          status: 'completed',
          trigger: 'manual',
          location: null,
          startedAt: createdAt,
          finishedAt: createdAt,
          error: null,
          createdAt,
        }).run()
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(),
          runId,
          queryId,
          provider,
          model: sweep.model,
          servedModel: sweep.servedModel,
          citationState: 'not-cited',
          answerText: '',
          citedDomains: [],
          competitorOverlap: [],
          location: null,
          rawResponse: '{}',
          createdAt,
        }).run()
      }
      return { at }
    }

    const metricsFor = async (name: string, window: string) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${name}/analytics/metrics?window=${window}`,
      })
      expect(res.statusCode).toBe(200)
      return JSON.parse(res.payload)
    }

    it('leaves the configured series untouched when no sweep recorded a served model', async () => {
      // The invariant for the whole served lane: a project that predates served
      // capture must read EXACTLY as it did before the lane existed. An absent
      // served id is no observation — never `unknown`, never a bootstrap event.
      const { at } = seedServedProject('served-null-project', 'openai', [
        { daysAgo: 6, model: 'gpt-5.4', servedModel: null },
        { daysAgo: 2, model: 'gpt-5.6', servedModel: null },
      ])

      const body = await metricsFor('served-null-project', '30d')

      expect(body.servedModelAttribution).toEqual({})
      expect(body.modelServiceMismatch).toEqual({})
      expect(body.modelAttribution.openai.latestObservation).toEqual({
        observedAt: at(2),
        state: { status: 'known', model: 'gpt-5.6' },
      })
      expect(body.modelAttribution.openai.events).toHaveLength(1)
      expect(body.modelAttribution.openai.events[0].from).toEqual({ status: 'known', model: 'gpt-5.4' })
      expect(body.modelAttribution.openai.events[0].to).toEqual({ status: 'known', model: 'gpt-5.6' })
    })

    it('emits no served change when capture starts mid-window or only the snapshot date moves', async () => {
      // Sweep 1 predates capture; sweeps 2 and 3 are the same model on two
      // different dated snapshots. Neither the capture boundary nor the
      // redeploy is a model change.
      const { at } = seedServedProject('served-rollout-project', 'openai', [
        { daysAgo: 6, model: 'gpt-5.4', servedModel: null },
        { daysAgo: 4, model: 'gpt-5.4', servedModel: 'gpt-5.4-2026-01-09' },
        { daysAgo: 2, model: 'gpt-5.4', servedModel: 'gpt-5.4-2026-03-05' },
      ])

      const body = await metricsFor('served-rollout-project', '30d')

      expect(body.servedModelAttribution.openai.events).toEqual([])
      expect(body.servedModelAttribution.openai.latestObservation).toEqual({
        observedAt: at(2),
        state: { status: 'known', model: 'gpt-5.4' },
      })
      expect(body.servedModelAttribution.openai.latestServedModelIds).toEqual(['gpt-5.4-2026-03-05'])
      // A dated snapshot of the configured model is agreement, not a swap.
      expect(body.modelServiceMismatch).toEqual({})
      expect(body.modelAttribution.openai.events).toEqual([])
    })

    it('reports a real served swap and the substitution, leaving the configured series silent', async () => {
      const { at } = seedServedProject('served-swap-project', 'openai', [
        { daysAgo: 6, model: 'gpt-5.6', servedModel: 'gpt-5.6' },
        { daysAgo: 2, model: 'gpt-5.6', servedModel: 'gpt-5.6-sol' },
      ])

      const body = await metricsFor('served-swap-project', '30d')

      // Configuration never changed, so the configured series says nothing —
      // which is exactly the blind spot the served lane exists to close.
      expect(body.modelAttribution.openai.events).toEqual([])
      expect(body.servedModelAttribution.openai.events).toHaveLength(1)
      const [event] = body.servedModelAttribution.openai.events
      expect(event.observedAt).toBe(at(2))
      expect(event.from).toEqual({ status: 'known', model: 'gpt-5.6' })
      expect(event.to).toEqual({ status: 'known', model: 'gpt-5.6-sol' })
      expect(event.fromPreWindowAnchor).toBeUndefined()
      expect(body.modelServiceMismatch.openai).toEqual({
        observedAt: at(2),
        configured: { status: 'known', model: 'gpt-5.6' },
        served: { status: 'known', model: 'gpt-5.6-sol' },
      })
    })

    it('keeps a change whose anchor predates the window, dated to the anchor range', async () => {
      // A provider paused for months and came back on a different model. The
      // change is real and must not be dropped, but it is only datable to the
      // gap between the two sweeps — so it is reported with the anchor's own
      // observation time rather than as something that happened in-window.
      const staleProjectId = crypto.randomUUID()
      const now = new Date()
      const pausedAt = new Date(now)
      pausedAt.setUTCDate(pausedAt.getUTCDate() - 120)
      const resumedAt = new Date(now)
      resumedAt.setUTCDate(resumedAt.getUTCDate() - 5)

      db.insert(projects).values({
        id: staleProjectId,
        name: 'stale-anchor-project',
        displayName: 'Stale Anchor',
        canonicalDomain: 'stale.example',
        ownedDomains: '[]',
        country: 'US',
        language: 'en',
        tags: '[]',
        labels: '{}',
        providers: '["perplexity"]',
        locations: '[]',
        defaultLocation: null,
        configSource: 'api',
        configRevision: 1,
        createdAt: pausedAt.toISOString(),
        updatedAt: pausedAt.toISOString(),
      }).run()
      const queryId = crypto.randomUUID()
      db.insert(queries).values({
        id: queryId,
        projectId: staleProjectId,
        query: 'stale anchor query',
        createdAt: pausedAt.toISOString(),
      }).run()

      const insertSweep = (createdAt: string, model: string) => {
        const id = crypto.randomUUID()
        db.insert(runs).values({
          id,
          projectId: staleProjectId,
          kind: 'answer-visibility',
          status: 'completed',
          trigger: 'manual',
          location: null,
          startedAt: createdAt,
          finishedAt: createdAt,
          error: null,
          createdAt,
        }).run()
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(),
          runId: id,
          queryId,
          provider: 'perplexity',
          model,
          citationState: 'not-cited',
          answerText: '',
          citedDomains: [],
          competitorOverlap: [],
          location: null,
          rawResponse: '{}',
          createdAt,
        }).run()
      }

      insertSweep(pausedAt.toISOString(), 'sonar')
      insertSweep(resumedAt.toISOString(), 'sonar-pro')

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/projects/stale-anchor-project/analytics/metrics?window=30d',
      })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      expect(body.modelAttribution.perplexity.latestObservation).toEqual({
        observedAt: resumedAt.toISOString(),
        state: { status: 'known', model: 'sonar-pro' },
      })
      // A 120-day-old anchor is far outside any absolute lookback cap. Capping
      // it would silently delete this transition from the trend; the flag plus
      // `anchorObservedAt` keep it visible AND honestly dated.
      expect(body.modelAttribution.perplexity.events).toHaveLength(1)
      const [event] = body.modelAttribution.perplexity.events
      expect(event.from).toEqual({ status: 'known', model: 'sonar' })
      expect(event.to).toEqual({ status: 'known', model: 'sonar-pro' })
      expect(event.fromPreWindowAnchor).toBe(true)
      expect(event.anchorObservedAt).toBe(pausedAt.toISOString())
      expect(body.modelAttribution.perplexity.eventTotal).toBe(1)
      // The search reached the project's whole pre-window history, so the
      // absence of anything earlier is a real answer, not a truncated one.
      expect(body.modelAttribution.perplexity.anchorUnavailable).toBeUndefined()
    })

    it('reports anchorUnavailable when the pre-window scan bound is reached', async () => {
      // A provider that appears in-window but only ever swept beyond the scan
      // bound: the response must say "we did not look far enough" instead of
      // presenting an unchanged history as settled fact.
      const boundedProjectId = crypto.randomUUID()
      const now = new Date()
      const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString()

      db.insert(projects).values({
        id: boundedProjectId,
        name: 'anchor-bound-project',
        displayName: 'Anchor Bound',
        canonicalDomain: 'bound.example',
        ownedDomains: '[]',
        country: 'US',
        language: 'en',
        tags: '[]',
        labels: '{}',
        providers: '["openai","gemini"]',
        locations: '[]',
        defaultLocation: null,
        configSource: 'api',
        configRevision: 1,
        createdAt: at(400),
        updatedAt: at(0),
      }).run()
      const queryId = crypto.randomUUID()
      db.insert(queries).values({
        id: queryId,
        projectId: boundedProjectId,
        query: 'anchor bound query',
        createdAt: at(400),
      }).run()

      const insertSweep = (createdAt: string, provider: string, model: string) => {
        const id = crypto.randomUUID()
        db.insert(runs).values({
          id,
          projectId: boundedProjectId,
          kind: 'answer-visibility',
          status: 'completed',
          trigger: 'manual',
          location: null,
          startedAt: createdAt,
          finishedAt: createdAt,
          error: null,
          createdAt,
        }).run()
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(),
          runId: id,
          queryId,
          provider,
          model,
          citationState: 'not-cited',
          answerText: '',
          citedDomains: [],
          competitorOverlap: [],
          location: null,
          rawResponse: '{}',
          createdAt,
        }).run()
      }

      // `gemini` last swept 300 days ago, then 80 openai-only sweeps sit
      // between it and the window — more than the 60-sweep scan bound.
      insertSweep(at(300), 'gemini', 'gemini-2.0-flash')
      for (let day = 90; day > 10; day--) insertSweep(at(day), 'openai', 'gpt-5')
      insertSweep(at(2), 'openai', 'gpt-5')
      insertSweep(at(2), 'gemini', 'gemini-2.5-flash')

      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/projects/anchor-bound-project/analytics/metrics?window=7d',
      })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      // openai is anchored by the sweep immediately before the window, so its
      // history is conclusive and no caveat is attached.
      expect(body.modelAttribution.openai.anchorUnavailable).toBeUndefined()
      // gemini's only pre-window sweep is past the bound. Rather than claiming
      // "no model change", the response marks the history as incomplete.
      expect(body.modelAttribution.gemini.events).toEqual([])
      expect(body.modelAttribution.gemini.anchorUnavailable).toBe(true)
    })
  })

  describe('GET /projects/:name/analytics/gaps', () => {
    it('classifies queries correctly with consistency', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/gaps' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      expect(body.window).toBe('all')

      // q1 is cited by gemini
      expect(body.cited).toHaveLength(1)
      expect(body.cited[0].query).toBe('best seo tools')
      expect(body.cited[0].providers).toContain('gemini')
      expect(body.cited[0].consistency.citedRuns).toBe(1)
      expect(body.cited[0].consistency.totalRuns).toBe(1)

      // q2 is a gap — not cited but competitor is
      expect(body.gap).toHaveLength(1)
      expect(body.gap[0].query).toBe('aeo monitoring')
      expect(body.gap[0].competitorsCiting).toContain('competitor.com')
      expect(body.gap[0].consistency.citedRuns).toBe(0)
      expect(body.gap[0].consistency.totalRuns).toBe(1)

      // q3 is uncited — nobody cited
      expect(body.uncited).toHaveLength(1)
      expect(body.uncited[0].query).toBe('website analytics')

      expect(body.runId).toBe(runId)
    })

    it('classifies queries by answer-mention alongside citation', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/gaps' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      // Answer-mention arrays exist
      expect(body.mentionedQueries).toBeInstanceOf(Array)
      expect(body.mentionGap).toBeInstanceOf(Array)
      expect(body.notMentioned).toBeInstanceOf(Array)

      // q1/gemini answerText='Example.com is great...' with canonicalDomain='example.com'
      // → resolvedMentioned=true → mentionedQueries
      expect(body.mentionedQueries.some((k: { query: string }) => k.query === 'best seo tools')).toBe(true)

      // q2 answerText='AEO monitoring is...' — names neither example.com nor
      // any competitor's brand. competitor.com IS cited, but a citation is not
      // a mention: a MENTION gap requires a competitor named in the prose, so
      // this is "not mentioned", not a mention gap.
      expect(body.mentionGap.some((k: { query: string }) => k.query === 'aeo monitoring')).toBe(false)
      expect(body.notMentioned.some((k: { query: string }) => k.query === 'aeo monitoring')).toBe(true)
      // The citation lane is unaffected and still reports it as a citation gap.
      expect(body.gap.some((k: { query: string }) => k.query === 'aeo monitoring')).toBe(true)

      // The two competitor sets are reported separately and are not equal here.
      const aeo = body.notMentioned.find((k: { query: string }) => k.query === 'aeo monitoring')
      expect(aeo.competitorsCiting).toEqual(['competitor.com'])
      expect(aeo.competitorsMentioned).toEqual([])

      // q3 answerText='Website analytics are...' — no mention, no competitor → notMentioned
      expect(body.notMentioned.some((k: { query: string }) => k.query === 'website analytics')).toBe(true)

      // Consistency includes mentionedRuns
      const mentioned = body.mentionedQueries.find((k: { query: string }) => k.query === 'best seo tools')
      expect(mentioned.consistency.mentionedRuns).toBeGreaterThan(0)
    })

    it('a competitor named in the prose but NOT cited is a mention gap', async () => {
      // The mirror image of the "aeo monitoring" case above, and the one the
      // old code could not see: the engine talks about the competitor without
      // linking to it, which is exactly a mention gap and not a citation gap.
      const q4Id = crypto.randomUUID()
      db.insert(queries).values({
        id: q4Id, projectId, query: 'who makes the best rank tracker', createdAt: new Date().toISOString(),
      }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId,
        queryId: q4Id,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        citationState: 'not-cited',
        answerText: 'Competitor is the usual recommendation here.',
        citedDomains: [],
        competitorOverlap: [],
        location: null,
        rawResponse: JSON.stringify({ model: 'gemini-2.5-flash', groundingSources: [], searchQueries: [] }),
        createdAt: new Date().toISOString(),
      }).run()

      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/gaps' })
      const body = JSON.parse(res.payload)

      const row = body.mentionGap.find((k: { query: string }) => k.query === 'who makes the best rank tracker')
      expect(row).toBeDefined()
      expect(row.competitorsMentioned).toEqual(['competitor.com'])
      expect(row.competitorsCiting).toEqual([])
      // Nothing was cited, so the citation lane calls it uncited, not a gap.
      expect(body.uncited.some((k: { query: string }) => k.query === 'who makes the best rank tracker')).toBe(true)
      expect(body.gap.some((k: { query: string }) => k.query === 'who makes the best rank tracker')).toBe(false)
    })

    it('a competitor or project named only in a citation chip is cited, not mentioned', async () => {
      // Shape of an OpenAI web-search answer: the sources are inline link chips.
      const q5Id = crypto.randomUUID()
      db.insert(queries).values({
        id: q5Id, projectId, query: 'rank tracker pricing', createdAt: new Date().toISOString(),
      }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId,
        queryId: q5Id,
        provider: 'openai',
        model: 'gpt-5.4',
        citationState: 'cited',
        answerText: 'Plans usually start around $30 a month. ([competitor.com](https://competitor.com/pricing?utm_source=chatgpt.com), [example.com](https://example.com/pricing?utm_source=chatgpt.com))',
        citedDomains: ['competitor.com', 'example.com'],
        competitorOverlap: [],
        location: null,
        rawResponse: JSON.stringify({ model: 'gpt-5.4', groundingSources: [], searchQueries: [] }),
        createdAt: new Date().toISOString(),
      }).run()

      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/gaps' })
      const body = JSON.parse(res.payload)

      const row = body.notMentioned.find((k: { query: string }) => k.query === 'rank tracker pricing')
      expect(row).toBeDefined()
      expect(row.competitorsMentioned).toEqual([])
      expect(row.competitorsCiting).toEqual(['competitor.com'])
      expect(body.mentionedQueries.some((k: { query: string }) => k.query === 'rank tracker pricing')).toBe(false)
      expect(body.cited.some((k: { query: string }) => k.query === 'rank tracker pricing')).toBe(true)
    })

    it('supports window parameter', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/gaps?window=7d' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.window).toBe('7d')
    })
  })

  describe('GET /projects/:name/analytics/sources', () => {
    it('returns source category breakdown', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/sources' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      expect(body.window).toBe('all')
      expect(body.overall).toBeInstanceOf(Array)
      expect(body.overall.length).toBeGreaterThan(0)

      // Check that categories include forum (reddit), social (linkedin), news (forbes), reference (wikipedia), video (youtube)
      const categories = body.overall.map((c: { category: string }) => c.category)
      expect(categories).toContain('forum')

      // Each category should have percentage summing to ~1
      const totalPct = body.overall.reduce((s: number, c: { percentage: number }) => s + c.percentage, 0)
      expect(totalPct).toBeCloseTo(1, 1)
    })

    it('includes per-query breakdown', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/sources' })
      const body = JSON.parse(res.payload)
      expect(body.byQuery).toBeDefined()
      expect(Object.keys(body.byQuery).length).toBeGreaterThan(0)
    })

    it('supports window parameter', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/sources?window=30d' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.window).toBe('30d')
    })
  })

  it('returns 404 for non-existent project', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/nonexistent/analytics/metrics' })
    expect(res.statusCode).toBe(404)
  })

  it('excludes provider infrastructure domains from source breakdown', async () => {
    // Seed a snapshot that mixes real sources with provider infra URIs
    const infraQId = crypto.randomUUID()
    db.insert(queries).values({ id: infraQId, projectId, query: 'infra-filter-test', createdAt: new Date().toISOString() }).run()
    const infraRunId = crypto.randomUUID()
    db.insert(runs).values({
      id: infraRunId, projectId, kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', location: null, startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(), error: null, createdAt: new Date().toISOString(),
    }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: infraRunId, queryId: infraQId,
      provider: 'gemini', model: 'gemini-2.5-flash', citationState: 'not-cited',
      answerText: 'test', competitorOverlap: [], location: null,
      // Infra hosts are never persisted by the writer; seeded here anyway so the
      // read-side filter is exercised on both stored fields.
      citedDomains: ['reddit.com', 'openai.com'],
      citedUrls: ['https://vertexaisearch.cloud.google.com/grounding-api-redirect/AbC123', 'https://reddit.com/r/real'],
      rawResponse: JSON.stringify({
        groundingSources: [
          { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AbC123', title: 'Vertex proxy' },
          { uri: 'https://openai.com/research/gpt4', title: 'OpenAI research' },
          { uri: 'https://reddit.com/r/real', title: 'Real source' },
        ],
      }),
      createdAt: new Date().toISOString(),
    }).run()

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    const allDomains = body.overall.flatMap((c: { topDomains: Array<{ domain: string }> }) => c.topDomains.map(d => d.domain))
    expect(allDomains).not.toContain('vertexaisearch.cloud.google.com')
    expect(allDomains).not.toContain('openai.com')
    const ranked = body.ranked.entries.map((e: { domain: string }) => e.domain)
    expect(ranked).not.toContain('vertexaisearch.cloud.google.com')
    expect(ranked).not.toContain('openai.com')
    expect(ranked).toContain('reddit.com')
  })

  it('omits buckets for days with no sweep data', async () => {
    // Create a project with runs on non-consecutive days
    const gapProjectId = crypto.randomUUID()
    db.insert(projects).values({
      id: gapProjectId,
      name: 'gap-bucket-project',
      displayName: 'Gap Bucket',
      canonicalDomain: 'gapbucket.com',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      tags: '[]',
      labels: '{}',
      providers: '["gemini"]',
      locations: '[]',
      defaultLocation: null,
      configSource: 'api',
      configRevision: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).run()

    const gapQId = crypto.randomUUID()
    db.insert(queries).values({
      id: gapQId,
      projectId: gapProjectId,
      query: 'gap test query',
      createdAt: new Date().toISOString(),
    }).run()

    // Run 1: 5 days ago
    const day1 = new Date()
    day1.setDate(day1.getDate() - 5)
    const run1Id = crypto.randomUUID()
    db.insert(runs).values({
      id: run1Id,
      projectId: gapProjectId,
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      location: null,
      startedAt: day1.toISOString(),
      finishedAt: day1.toISOString(),
      error: null,
      createdAt: day1.toISOString(),
    }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: run1Id,
      queryId: gapQId,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      citationState: 'cited',
      answerText: 'test',
      citedDomains: ['gapbucket.com'],
      competitorOverlap: [],
      location: null,
      rawResponse: '{}',
      createdAt: day1.toISOString(),
    }).run()

    // Run 2: today (skipping days in between)
    const day2 = new Date()
    const run2Id = crypto.randomUUID()
    db.insert(runs).values({
      id: run2Id,
      projectId: gapProjectId,
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      location: null,
      startedAt: day2.toISOString(),
      finishedAt: day2.toISOString(),
      error: null,
      createdAt: day2.toISOString(),
    }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: run2Id,
      queryId: gapQId,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      citationState: 'not-cited',
      answerText: 'test',
      citedDomains: [],
      competitorOverlap: [],
      location: null,
      rawResponse: '{}',
      createdAt: day2.toISOString(),
    }).run()

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/gap-bucket-project/analytics/metrics' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)

    // Every bucket should have actual data (total > 0), no empty gap-fill buckets
    for (const bucket of body.buckets) {
      expect(bucket.total).toBeGreaterThan(0)
    }
    // Should have exactly 2 buckets (one per day with data), not 6 (filling every day)
    expect(body.buckets.length).toBe(2)
  })

  describe('citation rate normalization', () => {
    it('normalizes buckets to exclude newly added queries', async () => {
      const normProjectId = crypto.randomUUID()
      db.insert(projects).values({
        id: normProjectId, name: 'norm-project', displayName: 'Norm',
        canonicalDomain: 'norm.com', ownedDomains: '[]', country: 'US', language: 'en',
        tags: '[]', labels: '{}', providers: '["gemini"]', locations: '[]',
        defaultLocation: null, configSource: 'api', configRevision: 1,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }).run()

      // Day 1: 2 original queries
      const day1 = new Date()
      day1.setDate(day1.getDate() - 5)
      const day1ISO = day1.toISOString()

      const origQ1 = crypto.randomUUID()
      const origQ2 = crypto.randomUUID()
      db.insert(queries).values([
        { id: origQ1, projectId: normProjectId, query: 'orig query 1', createdAt: day1ISO },
        { id: origQ2, projectId: normProjectId, query: 'orig query 2', createdAt: day1ISO },
      ]).run()

      // Run 1 on day 1
      const run1Id = crypto.randomUUID()
      db.insert(runs).values({
        id: run1Id, projectId: normProjectId, kind: 'answer-visibility', status: 'completed',
        trigger: 'manual', location: null, startedAt: day1ISO, finishedAt: day1ISO,
        error: null, createdAt: day1ISO,
      }).run()
      db.insert(querySnapshots).values([
        { id: crypto.randomUUID(), runId: run1Id, queryId: origQ1, provider: 'gemini', citationState: 'cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day1ISO },
        { id: crypto.randomUUID(), runId: run1Id, queryId: origQ2, provider: 'gemini', citationState: 'cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day1ISO },
      ]).run()

      // Day 2: add 3 new queries
      const day2 = new Date()
      const day2ISO = day2.toISOString()

      const newQ1 = crypto.randomUUID()
      const newQ2 = crypto.randomUUID()
      const newQ3 = crypto.randomUUID()
      db.insert(queries).values([
        { id: newQ1, projectId: normProjectId, query: 'new query 1', createdAt: day2ISO },
        { id: newQ2, projectId: normProjectId, query: 'new query 2', createdAt: day2ISO },
        { id: newQ3, projectId: normProjectId, query: 'new query 3', createdAt: day2ISO },
      ]).run()

      // Run 2 on day 2: original queries still cited, new ones not
      const run2Id = crypto.randomUUID()
      db.insert(runs).values({
        id: run2Id, projectId: normProjectId, kind: 'answer-visibility', status: 'completed',
        trigger: 'manual', location: null, startedAt: day2ISO, finishedAt: day2ISO,
        error: null, createdAt: day2ISO,
      }).run()
      db.insert(querySnapshots).values([
        { id: crypto.randomUUID(), runId: run2Id, queryId: origQ1, provider: 'gemini', model: 'gemini-2.5-flash', citationState: 'cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day2ISO },
        { id: crypto.randomUUID(), runId: run2Id, queryId: origQ2, provider: 'gemini', model: 'gemini-2.5-flash', citationState: 'cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day2ISO },
        { id: crypto.randomUUID(), runId: run2Id, queryId: newQ1, provider: 'gemini', model: 'gemini-2.5-pro', citationState: 'not-cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day2ISO },
        { id: crypto.randomUUID(), runId: run2Id, queryId: newQ2, provider: 'gemini', model: 'gemini-2.5-pro', citationState: 'not-cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day2ISO },
        { id: crypto.randomUUID(), runId: run2Id, queryId: newQ3, provider: 'gemini', model: 'gemini-2.5-pro', citationState: 'not-cited', answerText: '', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: day2ISO },
      ]).run()

      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/norm-project/analytics/metrics' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)

      // Second bucket should be normalized to only original queries (100% cited)
      // Without normalization it would be 2/5 = 40%
      const lastBucket = body.buckets[body.buckets.length - 1]
      expect(lastBucket.citationRate).toBe(1) // 2/2 = 100%
      expect(lastBucket.queryCount).toBe(2)
      // Per-provider rides the SAME normalized `usable` set — gemini's bucket
      // slice excludes the 3 newly-added queries too (total 2, not 5).
      expect(lastBucket.byProvider.gemini.total).toBe(2)
      expect(lastBucket.byProvider.gemini.citationRate).toBe(1)
      expect(lastBucket.modelEvidenceByProvider.gemini).toEqual({
        status: 'known',
        model: 'gemini-2.5-flash',
      })
    })

    it('returns queryChanges annotations', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/norm-project/analytics/metrics' })
      const body = JSON.parse(res.payload)

      expect(body.queryChanges).toBeInstanceOf(Array)
      expect(body.queryChanges.length).toBe(1)
      expect(body.queryChanges[0].delta).toBe(3)
      expect(body.queryChanges[0].label).toBe('+3 kp')
    })

    it('returns empty queryChanges when all queries created same day', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      const body = JSON.parse(res.payload)
      expect(body.queryChanges).toEqual([])
    })

    it('includes queryCount on each bucket', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/test-site/analytics/metrics' })
      const body = JSON.parse(res.payload)
      for (const bucket of body.buckets) {
        expect(bucket.queryCount).toBeGreaterThan(0)
      }
    })
  })

  it('serves each series\' change across the window from its own first and latest bucket', async () => {
    const wcProjectId = crypto.randomUUID()
    const created = '2026-05-01T00:00:00.000Z'
    db.insert(projects).values({
      id: wcProjectId,
      name: 'window-change-project',
      displayName: 'Window Change',
      canonicalDomain: 'windowchange.com',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      tags: '[]',
      labels: '{}',
      providers: '["gemini"]',
      locations: '[]',
      defaultLocation: null,
      configSource: 'api',
      configRevision: 1,
      createdAt: created,
      updatedAt: created,
    }).run()
    db.insert(competitors).values({ id: crypto.randomUUID(), projectId: wcProjectId, domain: 'rival.com', createdAt: created }).run()
    const queryA = crypto.randomUUID()
    const queryB = crypto.randomUUID()
    db.insert(queries).values([
      { id: queryA, projectId: wcProjectId, query: 'best roof coating', createdAt: created },
      { id: queryB, projectId: wcProjectId, query: 'roof coating cost', createdAt: created },
    ]).run()
    // Three sweeps, a day-sized bucket each. The middle one names nobody, so
    // its mention share is undefined and it cannot be an end of that change.
    const sweeps: Array<{ at: string; a: [boolean, string]; b: [boolean, string] }> = [
      { at: '2026-06-01T12:00:00.000Z', a: [true, 'Windowchange.com leads the category.'], b: [false, 'Rival.com wins this one.'] },
      { at: '2026-06-05T12:00:00.000Z', a: [false, 'Nobody stands out.'], b: [false, 'Nobody stands out here.'] },
      { at: '2026-06-10T12:00:00.000Z', a: [true, 'Windowchange.com again.'], b: [true, 'Windowchange.com and Rival.com.'] },
    ]
    for (const sweep of sweeps) {
      const sweepRunId = crypto.randomUUID()
      db.insert(runs).values({
        id: sweepRunId, projectId: wcProjectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
        location: null, startedAt: sweep.at, finishedAt: sweep.at, error: null, createdAt: sweep.at,
      }).run()
      for (const [queryId, [cited, answerText]] of [[queryA, sweep.a], [queryB, sweep.b]] as const) {
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(), runId: sweepRunId, queryId, provider: 'gemini', model: 'gemini-2.5-flash',
          citationState: cited ? 'cited' : 'not-cited', answerText,
          citedDomains: cited ? ['windowchange.com'] : [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: sweep.at,
        }).run()
      }
    }

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/window-change-project/analytics/metrics' })
    expect(res.statusCode).toBe(200)
    const body = brandMetricsDtoSchema.parse(JSON.parse(res.payload))
    expect(body.buckets.map(b => [b.citationRate, b.mentionRate, b.mentionShare.rate])).toEqual([
      [0.5, 0.5, 0.5],
      [0, 0, null],
      [1, 1, 0.66666667],
    ])
    expect(body.windowChange).toEqual({
      citationRate: { first: 0.5, latest: 1, delta: 0.5 },
      mentionRate: { first: 0.5, latest: 1, delta: 0.5 },
      // 2 of 3 namings minus 1 of 2, from the two buckets that had a share.
      mentionShare: { first: 0.5, latest: 0.66666667, delta: 0.16666667 },
    })
  })

  it('returns empty data when no runs exist', async () => {
    // Create a project with no runs
    const emptyProjectId = crypto.randomUUID()
    db.insert(projects).values({
      id: emptyProjectId,
      name: 'empty-project',
      displayName: 'Empty',
      canonicalDomain: 'empty.com',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      tags: '[]',
      labels: '{}',
      providers: '["gemini"]',
      locations: '[]',
      defaultLocation: null,
      configSource: 'api',
      configRevision: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).run()

    const metricsRes = await app.inject({ method: 'GET', url: '/api/v1/projects/empty-project/analytics/metrics' })
    expect(metricsRes.statusCode).toBe(200)
    const metricsBody = JSON.parse(metricsRes.payload)
    expect(metricsBody.overall.total).toBe(0)
    expect(metricsBody.overall.mentionRate).toBe(0)
    expect(metricsBody.overall.mentionedCount).toBe(0)
    expect(metricsBody.mentionTrend).toBe('stable')
    expect(metricsBody.modelAttribution).toEqual({})
    // No bucket, so no change to report on any series.
    expect(metricsBody.windowChange).toEqual({ citationRate: null, mentionRate: null, mentionShare: null })

    const gapsRes = await app.inject({ method: 'GET', url: '/api/v1/projects/empty-project/analytics/gaps' })
    expect(gapsRes.statusCode).toBe(200)
    const gapsBody = JSON.parse(gapsRes.payload)
    expect(gapsBody.cited).toEqual([])
    expect(gapsBody.mentionedQueries).toEqual([])
    expect(gapsBody.mentionGap).toEqual([])
    expect(gapsBody.notMentioned).toEqual([])

    const sourcesRes = await app.inject({ method: 'GET', url: '/api/v1/projects/empty-project/analytics/sources' })
    expect(sourcesRes.statusCode).toBe(200)
    expect(JSON.parse(sourcesRes.payload).overall).toEqual([])

    // No sweep yet: `latest` answers empty and says so, it never errors.
    const latestRes = await app.inject({ method: 'GET', url: '/api/v1/projects/empty-project/analytics/sources?runId=latest' })
    expect(latestRes.statusCode).toBe(200)
    expect(JSON.parse(latestRes.payload)).toMatchObject({
      runCount: 0, runIds: [], pooledAcrossRuns: false, runId: '', filters: { runId: 'latest' },
    })
  })
})

// Regression suite for #480: multi-location `--all-locations` fan-out used to
// collapse to a single non-deterministic location's run for both gap-analysis
// classification and the source-breakdown's `latestRunId` field.
describe('analytics fan-out (#480)', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    tmpDir = ctx.tmpDir
    const db = ctx.db
    await app.ready()

    const projectId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const flLatestId = '00000000-0000-0000-0000-0000000000a1'
    const miLatestId = 'ffffffff-ffff-ffff-ffff-fffffffff0a1'
    const latestCreatedAt = '2026-05-13T17:23:20.060Z'

    db.insert(projects).values({
      id: projectId,
      name: 'fanout-analytics',
      displayName: 'Fan-out Analytics',
      canonicalDomain: 'acmecoatings.test',
      country: 'US',
      language: 'en',
      ownedDomains: '[]',
      tags: '[]',
      labels: '{}',
      providers: '["gemini"]',
      locations: JSON.stringify([
        { label: 'florida',  city: 'Orlando', region: 'Florida',  country: 'US' },
        { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' },
      ]),
      defaultLocation: null,
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-05-10T00:00:00.000Z',
      updatedAt: latestCreatedAt,
    }).run()
    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'polyurea roof coating',
      createdAt: '2026-05-10T00:00:00.000Z',
    }).run()
    db.insert(runs).values([
      { id: flLatestId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'florida',  startedAt: latestCreatedAt, finishedAt: latestCreatedAt, error: null, createdAt: latestCreatedAt },
      { id: miLatestId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'michigan', startedAt: latestCreatedAt, finishedAt: latestCreatedAt, error: null, createdAt: latestCreatedAt },
    ]).run()
    // Florida: cited. Michigan: not cited. Aggregating across the group means
    // the query is "cited" project-wide but the not-cited michigan snapshot
    // should still surface providers in the cited/gap classification logic.
    db.insert(querySnapshots).values([
      { id: crypto.randomUUID(), runId: flLatestId, queryId, provider: 'gemini', model: 'gemini-2.5', citationState: 'cited',     answerMentioned: true,  answerText: 'florida answer', citedDomains: ['acmecoatings.test'], competitorOverlap: [], recommendedCompetitors: [], location: 'florida',  rawResponse: '{}', createdAt: latestCreatedAt },
      { id: crypto.randomUUID(), runId: miLatestId, queryId, provider: 'gemini', model: 'gemini-2.5', citationState: 'not-cited', answerMentioned: false, answerText: 'michigan answer', citedDomains: [],                       competitorOverlap: [], recommendedCompetitors: [], location: 'michigan', rawResponse: '{}', createdAt: latestCreatedAt },
    ]).run()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('/analytics/gaps classification spans both fan-out locations', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/gaps' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    // The query has at least one cited provider (florida-gemini); it should
    // appear in `cited` rather than `gap` or `uncited`. Pre-fix, depending on
    // which location's run won the non-deterministic tiebreak, the query
    // could be classified differently across calls.
    const allCited = body.cited.map((q: { query: string }) => q.query)
    expect(allCited).toContain('polyurea roof coating')
  })

  it('excludes the entire older fan-out from a bounded report, including gap classifications', async () => {
    const read = async (window: string) => {
      const res = await app.inject({ method: 'GET', url: `/api/v1/projects/fanout-analytics/analytics/report?window=${window}` })
      expect(res.statusCode).toBe(200)
      return res.json()
    }
    expect(await read('7d')).toMatchObject({
      metrics: { overall: { total: 0 } },
      gaps: { runId: '', cited: [], gap: [], uncited: [], mentionedQueries: [], mentionGap: [], notMentioned: [] },
      sources: { runCount: 0 },
    })
    expect(await read('all')).toMatchObject({
      gaps: { cited: [{ query: 'polyurea roof coating', consistency: { totalRuns: 1 } }] },
      sources: { runCount: 2 },
    })
  })

  it('/analytics/gaps returns a deterministic representative runId', async () => {
    const res1 = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/gaps' })
    const res2 = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/gaps' })
    const body1 = JSON.parse(res1.payload)
    const body2 = JSON.parse(res2.payload)
    expect(body1.runId).toBe(body2.runId)
    // The id-DESC tiebreak picks michigan (its id is lexicographically greater).
    expect(body1.runId).toBe('ffffffff-ffff-ffff-ffff-fffffffff0a1')
  })

  it('/analytics/sources returns a deterministic representative runId', async () => {
    const res1 = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/sources' })
    const res2 = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/sources' })
    const body1 = JSON.parse(res1.payload)
    const body2 = JSON.parse(res2.payload)
    expect(body1.runId).toBe(body2.runId)
    expect(body1.runId).toBe('ffffffff-ffff-ffff-ffff-fffffffff0a1')
  })

  it('/analytics/sources runId=latest reads every location run of the newest sweep', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/sources?runId=latest' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.runIds).toEqual(['ffffffff-ffff-ffff-ffff-fffffffff0a1', '00000000-0000-0000-0000-0000000000a1'])
    expect(body).toMatchObject({ runCount: 2, pooledAcrossRuns: true, runId: 'ffffffff-ffff-ffff-ffff-fffffffff0a1', answerTotal: 2 })
    expect(body.filters.runId).toBe('latest')
  })

  it('/analytics/sources refuses runId=latest when the latest sweep is outside the window', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/fanout-analytics/analytics/sources?runId=latest&window=7d' })
    expect(res.statusCode).toBe(400)
    expect(JSON.parse(res.payload).error.message).toContain('7d')
  })
})

// #675 — full ranked, per-provider, and classified source rankings. Dedicated
// suite with a deterministic fixture so the calculation invariants (counts sum
// to totals, per-provider reconciliation, surface-class roll-up) can be asserted
// exactly, not just by shape.
describe('GET /projects/:name/analytics/sources — ranked + byProvider + classification', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>

  const iso = new Date().toISOString()

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    await app.ready()

    const projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId, name: 'rank-site', displayName: 'Rank Site',
      canonicalDomain: 'acme.com', ownedDomains: ['acme.io'],
      country: 'US', language: 'en', tags: [], labels: {},
      providers: ['gemini', 'openai'], locations: [], defaultLocation: null,
      configSource: 'api', configRevision: 1, createdAt: iso, updatedAt: iso,
    }).run()

    // Tracked competitor — drives the direct-competitor surface class.
    db.insert(competitors).values({
      id: crypto.randomUUID(), projectId, domain: 'rival.com', provenance: 'manual', createdAt: iso,
    }).run()

    const qId = crypto.randomUUID()
    const qId2 = crypto.randomUUID()
    const qId3 = crypto.randomUUID()
    db.insert(queries).values([
      { id: qId, projectId, query: 'best hotels', createdAt: iso },
      { id: qId2, projectId, query: 'hotels near the harbor', createdAt: iso },
      { id: qId3, projectId, query: 'boutique hotel deals', createdAt: iso },
    ]).run()

    const realRunId = crypto.randomUUID()
    db.insert(runs).values({
      id: realRunId, projectId, kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', location: null, startedAt: iso, finishedAt: iso, error: null, createdAt: iso,
    }).run()

    // Counts come from each answer's STORED source list (citedDomains plus the
    // hosts of citedUrls), one credit per (answer, domain). Gemini's raw
    // grounding links are vertexaisearch redirects, so the raw response names
    // no real host at all; only the stored list the writer resolved does.
    const vertexRedirect = (id: string) => ({
      uri: `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${id}`, title: 'redirect',
    })

    // gemini answer 1: 11 distinct domains, including the 6 long-tail 'other'
    // ones that prove the old top-5-per-category cap is gone. acme.com appears
    // as a domain AND as two URLs, www.booking.com as a URL: still one credit
    // each. Infra hosts are seeded defensively and must never count.
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: realRunId, queryId: qId, provider: 'gemini',
      model: 'gemini-2.5-flash', citationState: 'cited', answerText: 'acme is great',
      citedDomains: [
        'acme.com', 'rival.com', 'booking.com', 'forbes.com', 'reddit.com',
        'g1.io', 'g2.io', 'g3.io', 'g4.io', 'g5.io', 'g6.io', 'openai.com',
      ],
      citedUrls: [
        'https://acme.com/a', 'https://acme.com/b', 'https://www.booking.com/hotel/y',
        'https://vertexaisearch.cloud.google.com/grounding-api-redirect/Z',
      ],
      captureStatus: 'complete',
      competitorOverlap: [], location: null,
      rawResponse: JSON.stringify({ groundingSources: Array.from({ length: 12 }, (_, i) => vertexRedirect(`a${i}`)) }),
      createdAt: iso,
    }).run()

    // gemini answers 2 and 3 cite acme.com again: 3 answers → count 3.
    for (const [queryId, url] of [[qId2, 'https://acme.com/c'], [qId3, 'https://acme.com/d']] as const) {
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId: realRunId, queryId, provider: 'gemini',
        model: 'gemini-2.5-flash', citationState: 'cited', answerText: 'acme again',
        citedDomains: ['acme.com'], citedUrls: [url], captureStatus: 'complete',
        competitorOverlap: [], location: null,
        rawResponse: JSON.stringify({ groundingSources: [vertexRedirect(queryId)] }),
        createdAt: iso,
      }).run()
    }

    // openai: 4 distinct domains. acme + rival overlap with gemini; expedia +
    // oa1.io are openai-only. A legacy row with no URL capture (citedUrls null).
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: realRunId, queryId: qId, provider: 'openai',
      model: 'gpt-4o', citationState: 'cited', answerText: 'hotels',
      citedDomains: ['rival.com', 'expedia.com', 'acme.io', 'oa1.io'], competitorOverlap: [], location: null,
      rawResponse: JSON.stringify({
        groundingSources: [
          { uri: 'https://rival.com/y', title: 'Rival' },
          { uri: 'https://www.expedia.com/h', title: 'Expedia' },
          { uri: 'https://acme.io/z', title: 'Acme alias' },
          { uri: 'https://oa1.io/p', title: 'oa1' },
        ],
      }),
      createdAt: iso,
    }).run()

    // claude: answered but grounded on nothing usable (empty list). Contributes
    // zero slots/domains — must be OMITTED from byProvider entirely, not surfaced
    // as an empty bucket, and named in providersWithoutSources instead.
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: realRunId, queryId: qId, provider: 'claude',
      model: 'claude-sonnet', citationState: 'cited', answerText: 'no sources',
      citedDomains: [], competitorOverlap: [], location: null,
      rawResponse: JSON.stringify({ groundingSources: [] }),
      createdAt: iso,
    }).run()
  })

  afterAll(async () => {
    await app.close()
  })

  // Expected overall (gemini 13 + openai 4 = 17 answer credits, 14 distinct domains,
  // 5 answers of which 4 cite something):
  //   own:               acme.com 3 + acme.io 1 = count 4, domainCount 2
  //   direct-competitor: rival.com 2,                       domainCount 1
  //   ota-aggregator:    booking 1 + expedia 1 = count 2,   domainCount 2
  //   editorial-media:   forbes 1,                          domainCount 1
  //   other:             reddit + g1..g6 + oa1 = count 8,   domainCount 8

  it('returns the full ranked list (no per-category top-5 cap) sorted desc with ties broken by domain', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)

    expect(body.limit).toBeNull()
    expect(body.ranked.totalCitedSlots).toBe(17)
    expect(body.ranked.domainTotal).toBe(14)
    expect(body.ranked.entries).toHaveLength(14)
    expect(body.ranked.truncatedDomainCount).toBe(0)
    expect(body.ranked.truncatedCitedSlots).toBe(0)

    // sum of entry counts reconciles to the total cited slots
    const sum = body.ranked.entries.reduce((s: number, e: { count: number }) => s + e.count, 0)
    expect(sum).toBe(17)

    // top two by count, then count-1 ties alphabetically (acme.io is first)
    expect(body.ranked.entries[0]).toMatchObject({ domain: 'acme.com', count: 3, surfaceClass: 'own' })
    expect(body.ranked.entries[1]).toMatchObject({ domain: 'rival.com', count: 2, surfaceClass: 'direct-competitor' })
    expect(body.ranked.entries[2]).toMatchObject({ domain: 'acme.io', count: 1, surfaceClass: 'own' })

    // all 6 long-tail 'other' domains surface (old cap was 5/category)
    const domains = body.ranked.entries.map((e: { domain: string }) => e.domain)
    for (const d of ['g1.io', 'g2.io', 'g3.io', 'g4.io', 'g5.io', 'g6.io']) expect(domains).toContain(d)
  })

  it('tags every ranked domain with category + surface class', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    const byDomain: Record<string, { surfaceClass: string; category: string }> = {}
    for (const e of body.ranked.entries) byDomain[e.domain] = e
    expect(byDomain['acme.io']!.surfaceClass).toBe('own')
    expect(byDomain['rival.com']!.surfaceClass).toBe('direct-competitor')
    expect(byDomain['booking.com']).toMatchObject({ surfaceClass: 'ota-aggregator', category: 'directory' })
    expect(byDomain['expedia.com']!.surfaceClass).toBe('ota-aggregator')
    expect(byDomain['forbes.com']).toMatchObject({ surfaceClass: 'editorial-media', category: 'news' })
    expect(byDomain['reddit.com']).toMatchObject({ surfaceClass: 'other', category: 'forum' })
  })

  it('computes each ranked entry percentage as count / totalCitedSlots (wire precision)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    const byDomain: Record<string, { count: number; percentage: number }> = {}
    for (const e of body.ranked.entries) byDomain[e.domain] = e
    // denominator is totalCitedSlots (17), NOT domainTotal — pins numerator,
    // denominator, and the wire rounding in one assertion.
    expect(byDomain['acme.com']!.percentage).toBe(0.17647059) // 3/17 at eight decimals
    expect(byDomain['rival.com']!.percentage).toBe(0.11764706) // 2/17
    expect(byDomain['forbes.com']!.percentage).toBe(0.05882353) // 1/17
  })

  it('rolls up cited slots by surface class over the FULL scope, summing to the total', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    const roll: Record<string, { count: number; domainCount: number; percentage: number }> = {}
    for (const r of body.ranked.bySurfaceClass) roll[r.surfaceClass] = r

    expect(roll['own']).toMatchObject({ count: 4, domainCount: 2 })
    expect(roll['direct-competitor']).toMatchObject({ count: 2, domainCount: 1 })
    expect(roll['ota-aggregator']).toMatchObject({ count: 2, domainCount: 2 })
    expect(roll['editorial-media']).toMatchObject({ count: 1, domainCount: 1 })
    expect(roll['other']).toMatchObject({ count: 8, domainCount: 8 })

    // exact rollup percentages = class count / totalCitedSlots (17), at wire precision
    expect(roll['own']!.percentage).toBe(0.23529412) // 4/17
    expect(roll['other']!.percentage).toBe(0.47058824) // 8/17

    const countSum = body.ranked.bySurfaceClass.reduce((s: number, r: { count: number }) => s + r.count, 0)
    const domainSum = body.ranked.bySurfaceClass.reduce((s: number, r: { domainCount: number }) => s + r.domainCount, 0)
    const pctSum = body.ranked.bySurfaceClass.reduce((s: number, r: { percentage: number }) => s + r.percentage, 0)
    expect(countSum).toBe(17)
    expect(domainSum).toBe(14)
    // Per-class rounding can leave the sum a hair off 1 (at most half a unit of the last place per class).
    expect(pctSum).toBeCloseTo(1, 6)
  })

  it('excludes AI provider infrastructure domains from the ranked list', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    const domains = body.ranked.entries.map((e: { domain: string }) => e.domain)
    expect(domains).not.toContain('vertexaisearch.cloud.google.com')
    expect(domains).not.toContain('openai.com')
  })

  it('honors ?limit=N with an explicit long-tail rollup that preserves totals', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources?limit=3' })
    const body = JSON.parse(res.payload)

    expect(body.limit).toBe(3)
    expect(body.ranked.entries).toHaveLength(3)
    expect(body.ranked.domainTotal).toBe(14)
    expect(body.ranked.truncatedDomainCount).toBe(11) // 14 - 3
    // entries: acme.com(3) + rival.com(2) + acme.io(1) = 6; tail = 17 - 6
    const shown = body.ranked.entries.reduce((s: number, e: { count: number }) => s + e.count, 0)
    expect(shown).toBe(6)
    expect(body.ranked.truncatedCitedSlots).toBe(11)
    expect(shown + body.ranked.truncatedCitedSlots).toBe(body.ranked.totalCitedSlots)

    // the surface-class rollup still spans the full scope, not just the 3 shown
    const countSum = body.ranked.bySurfaceClass.reduce((s: number, r: { count: number }) => s + r.count, 0)
    expect(countSum).toBe(17)
  })

  it('breaks the ranking down by provider; per-provider counts reconcile to overall', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)

    expect(Object.keys(body.byProvider).sort()).toEqual(['gemini', 'openai'])
    expect(body.byProvider.gemini.totalCitedSlots).toBe(13)
    expect(body.byProvider.gemini.domainTotal).toBe(11)
    expect(body.byProvider.openai.totalCitedSlots).toBe(4)
    expect(body.byProvider.openai.domainTotal).toBe(4)

    const find = (entries: Array<{ domain: string; count: number }>, d: string) =>
      entries.find(e => e.domain === d)?.count ?? 0

    // acme.com cited 3x by gemini; openai cites the acme.io alias instead.
    expect(find(body.byProvider.gemini.entries, 'acme.com')).toBe(3)
    expect(find(body.byProvider.openai.entries, 'acme.io')).toBe(1)
    // rival.com cited once by each provider, twice overall
    expect(find(body.byProvider.gemini.entries, 'rival.com')).toBe(1)
    expect(find(body.byProvider.openai.entries, 'rival.com')).toBe(1)
    expect(find(body.ranked.entries, 'rival.com')).toBe(2)

    // disjointness: a gemini-only domain never leaks into the openai cut
    expect(find(body.byProvider.openai.entries, 'g1.io')).toBe(0)
    expect(find(body.byProvider.gemini.entries, 'expedia.com')).toBe(0)

    // each provider's slots reconcile to the sum of its entry counts
    for (const p of ['gemini', 'openai'] as const) {
      const sum = body.byProvider[p].entries.reduce((s: number, e: { count: number }) => s + e.count, 0)
      expect(sum).toBe(body.byProvider[p].totalCitedSlots)
    }
    // the two providers' slots sum to the overall total
    expect(body.byProvider.gemini.totalCitedSlots + body.byProvider.openai.totalCitedSlots).toBe(body.ranked.totalCitedSlots)
  })

  it('applies the limit to each provider cut too', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources?limit=2' })
    const body = JSON.parse(res.payload)
    expect(body.byProvider.gemini.entries).toHaveLength(2)
    expect(body.byProvider.gemini.truncatedDomainCount).toBe(9) // 11 - 2
    expect(body.byProvider.openai.entries).toHaveLength(2) // openai has exactly 4 distinct
  })

  it('finishes the overall ranking even after every provider page has ended', async () => {
    const url = '/api/v1/projects/rank-site/analytics/sources?limit=3&offset=12'
    const page = sourceBreakdownDtoSchema.parse((await app.inject({ method: 'GET', url })).json())
    expect(page).toMatchObject({
      offset: 12, nextOffset: null,
      ranked: {
        entries: [{ rank: 3, count: 1 }, { rank: 3, count: 1 }],
        domainTotal: 14, totalCitedSlots: 17, truncatedDomainCount: 12, truncatedCitedSlots: 15,
      },
      byProvider: {
        gemini: { entries: [], domainTotal: 11, truncatedCitedSlots: 13 },
        openai: { entries: [], domainTotal: 4, truncatedCitedSlots: 4 },
      },
    })
  })

  it.each(['limit=0', 'offset=-1', 'offset=1.5'])('rejects invalid source pagination %s', async query => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/rank-site/analytics/sources?${query}` })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('VALIDATION_ERROR')
  })

  it('omits a provider that produced a snapshot but no grounding sources from byProvider', async () => {
    // claude answered (a snapshot exists) but grounded on nothing — it must not
    // appear in byProvider at all (no empty bucket), so the keys stay the two
    // providers that actually cited sources.
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    expect(Object.keys(body.byProvider).sort()).toEqual(['gemini', 'openai'])
    expect(body.byProvider.claude).toBeUndefined()
  })

  it('returns the full list (no truncation, echoed limit) when limit >= domainTotal', async () => {
    for (const n of [14, 99]) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/projects/rank-site/analytics/sources?limit=${n}` })
      const body = JSON.parse(res.payload)
      expect(body.limit).toBe(n) // echoed, not nulled
      expect(body.ranked.entries).toHaveLength(14) // all domains, none dropped
      expect(body.ranked.truncatedDomainCount).toBe(0)
      expect(body.ranked.truncatedCitedSlots).toBe(0)
    }
  })

  it('returns the real runId and an empty ranked list when a run produced only infra grounding', async () => {
    // Distinct from the no-runs case: this project HAS a completed run, but every
    // grounding source is filtered as provider infra. The handler skips the
    // early empty return, exercises the zero-denominator percentage guards, and
    // must still anchor to the real run id (not '').
    const projId = crypto.randomUUID()
    db.insert(projects).values({
      id: projId, name: 'infra-only', displayName: 'Infra Only', canonicalDomain: 'infra.com',
      ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {},
      providers: ['gemini'], locations: [], defaultLocation: null,
      configSource: 'api', configRevision: 1, createdAt: iso, updatedAt: iso,
    }).run()
    const qId2 = crypto.randomUUID()
    db.insert(queries).values({ id: qId2, projectId: projId, query: 'infra q', createdAt: iso }).run()
    const realRun = crypto.randomUUID()
    db.insert(runs).values({
      id: realRun, projectId: projId, kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', location: null, startedAt: iso, finishedAt: iso, error: null, createdAt: iso,
    }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: realRun, queryId: qId2, provider: 'gemini',
      model: 'gemini-2.5-flash', citationState: 'not-cited', answerText: 'x',
      citedDomains: [], competitorOverlap: [], location: null,
      rawResponse: JSON.stringify({
        groundingSources: [{ uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/Q', title: 'proxy' }],
      }),
      createdAt: iso,
    }).run()

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/infra-only/analytics/sources' })
    const body = JSON.parse(res.payload)
    expect(body.runId).toBe(realRun) // anchored to the real run, not ''
    expect(body.ranked).toMatchObject({ totalCitedSlots: 0, domainTotal: 0, entries: [], truncatedDomainCount: 0, truncatedCitedSlots: 0, bySurfaceClass: [] })
    expect(body.byProvider).toEqual({}) // gemini produced no usable domains → omitted
    // ...but its answers are not silently dropped: the omission is named.
    expect(body.providersWithoutSources).toEqual(['gemini'])
    expect(body.answerTotal).toBe(1)
  })

  it('enriches the surface class from discovery domain_classifications (LLM), with own/competitor still authoritative', async () => {
    const projId = crypto.randomUUID()
    db.insert(projects).values({
      id: projId, name: 'enrich-site', displayName: 'Enrich', canonicalDomain: 'enrich.com',
      ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {},
      providers: ['gemini'], locations: [], defaultLocation: null,
      configSource: 'api', configRevision: 1, createdAt: iso, updatedAt: iso,
    }).run()
    db.insert(competitors).values({ id: crypto.randomUUID(), projectId: projId, domain: 'erival.com', provenance: 'manual', createdAt: iso }).run()
    const qId2 = crypto.randomUUID()
    db.insert(queries).values({ id: qId2, projectId: projId, query: 'q', createdAt: iso }).run()
    const runId2 = crypto.randomUUID()
    db.insert(runs).values({
      id: runId2, projectId: projId, kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', location: null, startedAt: iso, finishedAt: iso, error: null, createdAt: iso,
    }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: runId2, queryId: qId2, provider: 'gemini',
      model: 'gemini-2.5-flash', citationState: 'cited', answerText: 'x',
      citedDomains: ['enrich.com', 'erival.com', 'nicheota.io', 'plainsite.io'], competitorOverlap: [], location: null,
      rawResponse: JSON.stringify({
        groundingSources: [
          { uri: 'https://enrich.com/a', title: 'own' },
          { uri: 'https://erival.com/b', title: 'competitor' },
          { uri: 'https://nicheota.io/c', title: 'niche OTA (heuristic would say other)' },
          { uri: 'https://plainsite.io/d', title: 'unclassified other' },
        ],
      }),
      createdAt: iso,
    }).run()
    // Discovery's LLM classified these. Note the deliberately STALE rows for
    // enrich.com (own) and erival.com (tracked competitor) — local membership
    // must override them.
    db.insert(domainClassifications).values([
      { id: crypto.randomUUID(), projectId: projId, domain: 'nicheota.io', competitorType: 'ota-aggregator', hits: 3, sessionId: null, updatedAt: iso },
      { id: crypto.randomUUID(), projectId: projId, domain: 'enrich.com', competitorType: 'other', hits: 1, sessionId: null, updatedAt: iso },
      { id: crypto.randomUUID(), projectId: projId, domain: 'erival.com', competitorType: 'editorial-media', hits: 2, sessionId: null, updatedAt: iso },
    ]).run()

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/enrich-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    const byDomain: Record<string, { surfaceClass: string }> = {}
    for (const e of body.ranked.entries) byDomain[e.domain] = e
    // stored LLM class lifts a domain the heuristic would call 'other'
    expect(byDomain['nicheota.io']!.surfaceClass).toBe('ota-aggregator')
    // no stored row → heuristic 'other'
    expect(byDomain['plainsite.io']!.surfaceClass).toBe('other')
    // own + tracked-competitor override the (stale) stored rows
    expect(byDomain['enrich.com']!.surfaceClass).toBe('own')
    expect(byDomain['erival.com']!.surfaceClass).toBe('direct-competitor')
  })

  it('returns an empty-but-valid shape for a project with no runs', async () => {
    const emptyId = crypto.randomUUID()
    db.insert(projects).values({
      id: emptyId, name: 'empty-rank', displayName: 'Empty', canonicalDomain: 'empty.com',
      ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {},
      providers: ['gemini'], locations: [], defaultLocation: null,
      configSource: 'api', configRevision: 1, createdAt: iso, updatedAt: iso,
    }).run()
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/empty-rank/analytics/sources' })
    const body = JSON.parse(res.payload)
    expect(body.ranked).toMatchObject({ totalCitedSlots: 0, domainTotal: 0, entries: [], truncatedDomainCount: 0, truncatedCitedSlots: 0, bySurfaceClass: [] })
    expect(body.byProvider).toEqual({})
    expect(body.limit).toBeNull()
  })

  it('counts Gemini answers from the stored source list even though every raw grounding link is a redirect', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    // Every gemini rawResponse link is a vertexaisearch redirect. Reading the raw
    // links dropped gemini entirely; the stored list keeps all 13 credits.
    expect(body.byProvider.gemini).toMatchObject({ totalCitedSlots: 13, domainTotal: 11, answerTotal: 3, answersWithSources: 3 })
    expect(body.byProvider.gemini.entries[0]).toMatchObject({ domain: 'acme.com', count: 3, answerShare: 1 })
    expect(body.byProvider.gemini.entries.map((e: { domain: string }) => e.domain)).toContain('booking.com')
  })

  it('ranks every entry by count over the whole scope, with equal counts sharing a rank', async () => {
    const body = JSON.parse((await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })).payload)
    type Entry = { domain: string; count: number; rank: number }
    for (const list of [body.ranked, ...Object.values(body.byProvider)] as Array<{ entries: Entry[] }>) {
      // Competition rank: one more than the domains cited strictly more often.
      for (const entry of list.entries) expect(entry.rank).toBe(1 + list.entries.filter(other => other.count > entry.count).length)
    }
    const tied = (body.byProvider.gemini.entries as Entry[]).filter(entry => entry.count === 1)
    expect(tied.length).toBeGreaterThan(1)
    expect(new Set(tied.map(entry => entry.rank)).size).toBe(1)
    // A limit trims the list, never the ranks.
    const limited = JSON.parse((await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources?limit=2' })).payload)
    expect((limited.ranked.entries as Entry[]).map(entry => entry.rank)).toEqual((body.ranked.entries as Entry[]).slice(0, 2).map(entry => entry.rank))
  })

  it('credits a domain once per answer and reports answer shares over every answer in scope', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/rank-site/analytics/sources' })
    const body = JSON.parse(res.payload)
    // 5 answers: 3 gemini, 1 openai, 1 claude (no sources).
    expect(body.answerTotal).toBe(5)
    expect(body.ranked).toMatchObject({ answerTotal: 5, answersWithSources: 4 })
    // acme.com: 2 URLs + the domain in answer 1, one each in answers 2 and 3.
    expect(body.ranked.entries[0]).toMatchObject({ domain: 'acme.com', count: 3, answerShare: 0.6 })
    expect(body.ranked.entries.find((e: { domain: string }) => e.domain === 'booking.com')).toMatchObject({ count: 1, answerShare: 0.2 })
    expect(body.providersWithoutSources).toEqual(['claude'])
    expect(body.byProvider.openai).toMatchObject({ answerTotal: 1, answersWithSources: 1 })
  })
})

describe('GET /projects/:name/analytics/sources: run, query class and byQuery filters', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string

  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()
  const RUN_OLD = 'aaaaaaaa-0000-4000-8000-000000000001'
  const RUN_NEW = 'aaaaaaaa-0000-4000-8000-000000000002'
  const RUN_PROBE = 'aaaaaaaa-0000-4000-8000-000000000003'
  const RUN_FAILED = 'aaaaaaaa-0000-4000-8000-000000000004'
  const OTHER_PROJECT_RUN = 'aaaaaaaa-0000-4000-8000-000000000005'

  const get = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/harbor-homes/analytics/sources${query}` })
    return { status: res.statusCode, body: JSON.parse(res.payload) }
  }

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()

    const projectId = crypto.randomUUID()
    const otherProjectId = crypto.randomUUID()
    db.insert(projects).values([
      {
        id: projectId, name: 'harbor-homes', displayName: 'Harbor Homes', canonicalDomain: 'harborhomes.example',
        ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {}, providers: ['gemini', 'openai'],
        locations: [], defaultLocation: null, configSource: 'api', configRevision: 1, createdAt: iso(20), updatedAt: iso(20),
      },
      {
        id: otherProjectId, name: 'other-homes', displayName: 'Other Homes', canonicalDomain: 'otherhomes.example',
        ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {}, providers: ['gemini'],
        locations: [], defaultLocation: null, configSource: 'api', configRevision: 1, createdAt: iso(20), updatedAt: iso(20),
      },
    ]).run()
    const brandedQ = crypto.randomUUID()
    const nonBrandQ = crypto.randomUUID()
    db.insert(queries).values([
      { id: brandedQ, projectId, query: 'harbor homes reviews', createdAt: iso(20) },
      { id: nonBrandQ, projectId, query: 'apartments near the waterfront', createdAt: iso(20) },
    ]).run()
    db.insert(runs).values([
      { id: RUN_OLD, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: iso(10) },
      { id: RUN_NEW, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: iso(2) },
      { id: RUN_PROBE, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'probe', location: null, createdAt: iso(1) },
      { id: RUN_FAILED, projectId, kind: 'answer-visibility', status: 'failed', trigger: 'manual', location: null, createdAt: iso(1) },
      { id: OTHER_PROJECT_RUN, projectId: otherProjectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: iso(1) },
    ]).run()
    const snapshot = (runId: string, queryId: string, provider: string, citedDomains: string[], citedUrls: string[] | null = null) => ({
      id: crypto.randomUUID(), runId, queryId, provider, citationState: 'not-cited', answerText: 'answer',
      citedDomains, citedUrls, competitorOverlap: [], location: null, rawResponse: '{}', createdAt: iso(1),
    })
    db.insert(querySnapshots).values([
      snapshot(RUN_OLD, brandedQ, 'gemini', ['harborhomes.example']),
      snapshot(RUN_NEW, nonBrandQ, 'gemini', ['listings.example', 'harborhomes.example'], ['https://listings.example/a']),
      snapshot(RUN_NEW, brandedQ, 'openai', ['harborhomes.example', 'reviews.example']),
      snapshot(RUN_NEW, nonBrandQ, 'openai', ['listings.example']),
      snapshot(RUN_PROBE, nonBrandQ, 'openai', ['probe.example']),
      snapshot(RUN_FAILED, nonBrandQ, 'openai', ['failed.example']),
    ]).run()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('leads with the ranked list, echoes the filters, and keeps byQuery by default', async () => {
    const { status, body } = await get()
    expect(status).toBe(200)
    const keys = Object.keys(body)
    expect(keys[0]).toBe('ranked')
    expect(keys.at(-1)).toBe('byQuery')
    expect(body.filters).toEqual({ runId: null, queryClass: 'all', queryClassBasis: null, includeByQuery: true, lastSweeps: null })
    expect(body.runCount).toBe(2)
    expect(body.runId).toBe(RUN_NEW)
    expect(body.answerTotal).toBe(4)
    expect(body.unclassifiedAnswers).toBe(0)
  })

  it('names every pooled run instead of letting one runId stand for a pooled read', async () => {
    const { body } = await get()
    expect(body.runIds).toEqual([RUN_NEW, RUN_OLD])
    expect(body.pooledAcrossRuns).toBe(true)
    // `runId` stays for compatibility: the newest run in the window.
    expect(body.runId).toBe(RUN_NEW)

    const single = await get(`?runId=${RUN_OLD}`)
    expect(single.body).toMatchObject({ runIds: [RUN_OLD], pooledAcrossRuns: false, runCount: 1 })
  })

  it('labels what each count counts, so distinct domains never read as answers', async () => {
    const { body } = await get()
    expect(body.countUnits).toEqual(SOURCE_BREAKDOWN_COUNT_UNITS)
    expect(body.countUnits.distinctDomains).toContain('domainTotal')
    expect(body.countUnits.answers).toContain('entries[].count')
  })

  it('reads the latest sweep with runId=latest instead of pooling the window', async () => {
    const { status, body } = await get('?runId=latest&includeByQuery=false')
    expect(status).toBe(200)
    expect(body).toMatchObject({ runId: RUN_NEW, runIds: [RUN_NEW], runCount: 1, pooledAcrossRuns: false, answerTotal: 3 })
    // The echo keeps what was asked for; runIds says what it resolved to.
    expect(body.filters.runId).toBe('latest')
    expect(body.ranked).toEqual((await get(`?runId=${RUN_NEW}&includeByQuery=false`)).body.ranked)

    const nonBrand = await get('?runId=latest&queryClass=non-brand')
    expect(nonBrand.body).toMatchObject({ runIds: [RUN_NEW], answerTotal: 2 })
  })

  it('sums the per-query breakdown over every answer to the query', async () => {
    const { body } = await get()
    const rows = body.byQuery['apartments near the waterfront'] as Array<{ topDomains: Array<{ domain: string; count: number }> }>
    const listings = rows.flatMap(row => row.topDomains).find(d => d.domain === 'listings.example')
    // gemini and openai both cite it; the last-read answer no longer wins.
    expect(listings?.count).toBe(2)
  })

  it.each(['false', '0'])('omits byQuery with includeByQuery=%s and leaves every other field unchanged', async flag => {
    const full = await get()
    const { status, body } = await get(`?includeByQuery=${flag}`)
    expect(status).toBe(200)
    expect(body).not.toHaveProperty('byQuery')
    expect(body.filters.includeByQuery).toBe(false)
    expect(body.ranked).toEqual(full.body.ranked)
    expect(body.byProvider).toEqual(full.body.byProvider)
    expect(body.overall).toEqual(full.body.overall)
  })

  it('rejects an unrecognised includeByQuery or queryClass value', async () => {
    expect((await get('?includeByQuery=maybe')).status).toBe(400)
    expect((await get('?queryClass=brand')).status).toBe(400)
  })

  it('reads one run with runId instead of pooling the window', async () => {
    const { status, body } = await get(`?runId=${RUN_OLD}`)
    expect(status).toBe(200)
    expect(body.runId).toBe(RUN_OLD)
    expect(body.runCount).toBe(1)
    expect(body.answerTotal).toBe(1)
    expect(body.filters.runId).toBe(RUN_OLD)
    expect(body.ranked.entries.map((e: { domain: string }) => e.domain)).toEqual(['harborhomes.example'])
  })

  it('says why a runId has no source analytics instead of returning an empty list', async () => {
    expect((await get('?runId=aaaaaaaa-0000-4000-8000-00000000ffff')).status).toBe(404)
    expect((await get(`?runId=${OTHER_PROJECT_RUN}`)).status).toBe(404)
    const probe = await get(`?runId=${RUN_PROBE}`)
    expect(probe.status).toBe(400)
    expect(probe.body.error.message).toContain('probe')
    const failed = await get(`?runId=${RUN_FAILED}`)
    expect(failed.status).toBe(400)
    expect(failed.body.error.message).toContain('failed')
  })

  it('refuses a runId outside the requested window instead of answering empty', async () => {
    const outside = await get(`?runId=${RUN_OLD}&window=7d`)
    expect(outside.status).toBe(400)
    expect(outside.body.error.message).toContain('7d')
    expect((await get(`?runId=${RUN_NEW}&window=7d`)).status).toBe(200)
  })

  it('splits by query class with the text classifier when the project has no v2 plan', async () => {
    const nonBrand = await get('?queryClass=non-brand')
    expect(nonBrand.status).toBe(200)
    expect(nonBrand.body.filters).toMatchObject({ queryClass: 'non-brand', queryClassBasis: 'query-text' })
    expect(nonBrand.body.answerTotal).toBe(2)
    expect(nonBrand.body.ranked.entries[0]).toMatchObject({ domain: 'listings.example', count: 2, answerShare: 1 })
    expect(nonBrand.body.ranked.entries.map((e: { domain: string }) => e.domain)).not.toContain('reviews.example')

    const branded = await get('?queryClass=branded')
    expect(branded.body.answerTotal).toBe(2)
    expect(branded.body.ranked.entries[0]).toMatchObject({ domain: 'harborhomes.example', count: 2 })

    const brandedLatest = await get(`?queryClass=branded&runId=${RUN_NEW}`)
    expect(brandedLatest.body.answerTotal).toBe(1)
    expect(brandedLatest.body.byProvider).toHaveProperty('openai')
    expect(brandedLatest.body.byProvider).not.toHaveProperty('gemini')
  })
})

describe('GET /projects/:name/analytics/sources: category mix in answers and lastSweeps', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string

  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()
  const RUN_OLDEST = 'bbbbbbbb-0000-4000-8000-000000000001'
  // One sweep over two locations: two runs that share a timestamp.
  const RUN_MIDDLE_EAST = 'bbbbbbbb-0000-4000-8000-000000000002'
  const RUN_MIDDLE_WEST = 'bbbbbbbb-0000-4000-8000-000000000003'
  const RUN_NEWEST = 'bbbbbbbb-0000-4000-8000-000000000004'
  const RUN_PROBE = 'bbbbbbbb-0000-4000-8000-000000000005'

  const get = async (query = '') => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/sources${query}` })
    return { status: res.statusCode, body: JSON.parse(res.payload) }
  }
  const read = async (query = '') => sourceBreakdownDtoSchema.parse((await get(query)).body)
  /** [category, answers, answerShare, domainCount, top domains as "domain answers"]. */
  const mix = (list: RankedSourceList) => (list.byCategory ?? []).map(row => [
    row.category, row.answers, row.answerShare, row.domainCount, row.topDomains.map(d => `${d.domain} ${d.answers}`),
  ])

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()

    const projectId = crypto.randomUUID()
    db.insert(projects).values([
      {
        id: projectId, name: 'northwind', displayName: 'Northwind Outfitters', canonicalDomain: 'northwind-outfitters.example',
        ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {}, providers: ['gemini', 'openai', 'local'],
        locations: [], defaultLocation: null, configSource: 'api', configRevision: 1, createdAt: iso(40), updatedAt: iso(40),
      },
      {
        id: crypto.randomUUID(), name: 'northwind-empty', displayName: 'Northwind Empty', canonicalDomain: 'northwind-empty.example',
        ownedDomains: [], country: 'US', language: 'en', tags: [], labels: {}, providers: ['gemini'],
        locations: [], defaultLocation: null, configSource: 'api', configRevision: 1, createdAt: iso(40), updatedAt: iso(40),
      },
    ]).run()
    const branded = crypto.randomUUID()
    const boots = crypto.randomUUID()
    const tents = crypto.randomUUID()
    db.insert(queries).values([
      { id: branded, projectId, query: 'northwind outfitters reviews', createdAt: iso(40) },
      { id: boots, projectId, query: 'best hiking boots for wide feet', createdAt: iso(40) },
      { id: tents, projectId, query: 'waterproof tents under 300 dollars', createdAt: iso(40) },
    ]).run()
    const middleAt = iso(10)
    db.insert(runs).values([
      { id: RUN_OLDEST, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: iso(30) },
      { id: RUN_MIDDLE_EAST, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'east', createdAt: middleAt },
      { id: RUN_MIDDLE_WEST, projectId, kind: 'answer-visibility', status: 'partial', trigger: 'manual', location: 'west', createdAt: middleAt },
      { id: RUN_NEWEST, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: iso(2) },
      { id: RUN_PROBE, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'probe', location: null, createdAt: iso(1) },
    ]).run()
    const answer = (runId: string, queryId: string, provider: string, citedDomains: string[], extra: Record<string, unknown> = {}) => ({
      id: crypto.randomUUID(), runId, queryId, provider, citationState: 'not-cited', retrievalStatus: 'used', answerText: 'answer',
      citedDomains, citedUrls: null, competitorOverlap: [], location: null, rawResponse: '{}', createdAt: iso(1), ...extra,
    })
    db.insert(querySnapshots).values([
      // Newest sweep: 5 answers with sources checked, 1 from an engine that returns none.
      answer(RUN_NEWEST, boots, 'openai', ['reddit.com', 'quora.com', 'stackexchange.com']),
      answer(RUN_NEWEST, tents, 'openai', ['reddit.com'], { citedUrls: ['https://www.youtube.com/watch?v=aaaaaaaaaaa', 'https://www.reddit.com/r/camping/comments/abc123/tents/'] }),
      answer(RUN_NEWEST, branded, 'openai', ['northwind-outfitters.example']),
      answer(RUN_NEWEST, boots, 'gemini', ['youtube.com']),
      answer(RUN_NEWEST, tents, 'gemini', []),
      answer(RUN_NEWEST, boots, 'local', [], { citationState: 'not-measured', retrievalStatus: 'not-applicable' }),
      // Middle sweep, two locations: 3 answers.
      answer(RUN_MIDDLE_EAST, boots, 'openai', ['youtube.com', 'vimeo.com']),
      answer(RUN_MIDDLE_WEST, boots, 'openai', ['reddit.com']),
      answer(RUN_MIDDLE_EAST, tents, 'gemini', ['linkedin.com']),
      // Oldest sweep: 2 answers.
      answer(RUN_OLDEST, boots, 'openai', ['quora.com']),
      answer(RUN_OLDEST, boots, 'gemini', ['reddit.com', 'youtube.com']),
      // A probe never enters the read.
      answer(RUN_PROBE, boots, 'openai', ['reddit.com', 'facebook.com']),
    ]).run()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('counts an answer once per category it cites, with the share of all checked answers', async () => {
    const body = await read('?window=all')

    expect(body).toMatchObject({ answerTotal: 10, citationNotMeasuredAnswers: 1, runCount: 4, sweepCount: 3 })
    expect(body.ranked.answerTotal).toBe(10)
    expect(mix(body.ranked)).toEqual([
      // The answer that cites three forums counts once, so 5 answers, not 7.
      ['forum', 5, 0.5, 3, ['reddit.com 4', 'quora.com 2', 'stackexchange.com 1']],
      ['video', 4, 0.4, 2, ['youtube.com 4', 'vimeo.com 1']],
      ['other', 1, 0.1, 1, ['northwind-outfitters.example 1']],
      ['social', 1, 0.1, 1, ['linkedin.com 1']],
    ])
    // Two answers cite a forum and a video: each is in both rows, so the rows pass the 9 answers that cite anything.
    expect((body.ranked.byCategory ?? []).reduce((sum, row) => sum + row.answers, 0)).toBe(11)
    expect(body.ranked.answersWithSources).toBe(9)
    expect(body.ranked.byCategory?.[0]?.label).toBe('Forums & Q&A')

    // The legacy breakdown still counts answer and domain pairs.
    const legacyForum = body.overall.find(row => row.category === 'forum')
    expect(legacyForum?.count).toBe(7)
    expect(body.countUnits?.answers).toContain('byCategory[].answers')
    expect(body.countUnits?.sweeps).toEqual(['sweepCount'])
  })

  it('gives each provider its own mix over its own answers', async () => {
    const body = await read('?window=all')

    expect(body.byProvider.openai?.answerTotal).toBe(6)
    expect(mix(body.byProvider.openai!)).toEqual([
      ['forum', 4, 0.66666667, 3, ['reddit.com 3', 'quora.com 2', 'stackexchange.com 1']],
      ['video', 2, 0.33333333, 2, ['youtube.com 2', 'vimeo.com 1']],
      ['other', 1, 0.16666667, 1, ['northwind-outfitters.example 1']],
    ])
    // The gemini answer that cited nothing stays in the denominator.
    expect(body.byProvider.gemini?.answerTotal).toBe(4)
    expect(mix(body.byProvider.gemini!)).toEqual([
      ['video', 2, 0.5, 1, ['youtube.com 2']],
      ['forum', 1, 0.25, 1, ['reddit.com 1']],
      ['social', 1, 0.25, 1, ['linkedin.com 1']],
    ])
    // The engine that returns no sources has no list and is in no count.
    expect(body.byProvider).not.toHaveProperty('local')
    expect(body.providersCitationNotMeasured).toEqual(['local'])
  })

  it('pools only the newest sweeps with lastSweeps, keeping a multi-location sweep whole', async () => {
    const body = await read('?lastSweeps=2')

    expect(body).toMatchObject({ sweepCount: 2, runCount: 3, pooledAcrossRuns: true, answerTotal: 8 })
    expect(body.filters).toEqual({ runId: null, queryClass: 'all', queryClassBasis: null, includeByQuery: true, lastSweeps: 2 })
    expect(body.runIds).toEqual([RUN_NEWEST, RUN_MIDDLE_WEST, RUN_MIDDLE_EAST])
    expect(mix(body.ranked).map(([category, answers, answerShare]) => [category, answers, answerShare])).toEqual([
      ['forum', 3, 0.375], ['video', 3, 0.375], ['other', 1, 0.125], ['social', 1, 0.125],
    ])

    const newest = await read('?lastSweeps=1')
    expect(newest).toMatchObject({ sweepCount: 1, runCount: 1, runIds: [RUN_NEWEST], pooledAcrossRuns: false, answerTotal: 5 })
    expect(newest.ranked).toEqual((await read(`?runId=${RUN_NEWEST}`)).ranked)
  })

  it('answers "what share of one engine\'s non-brand answers cite a forum" over the last two sweeps', async () => {
    const body = await read('?lastSweeps=2&queryClass=non-brand&includeByQuery=false')

    expect(body.filters).toMatchObject({ queryClass: 'non-brand', queryClassBasis: 'query-text', lastSweeps: 2 })
    expect(body.answerTotal).toBe(7)
    expect(body.byProvider.openai?.answerTotal).toBe(4)
    expect(mix(body.byProvider.openai!).map(([category, answers, answerShare]) => [category, answers, answerShare])).toEqual([
      ['forum', 3, 0.75], ['video', 2, 0.5],
    ])
  })

  it('says how many sweeps it pooled when the window holds fewer than asked for', async () => {
    const all = await read('?lastSweeps=5')
    expect(all).toMatchObject({ sweepCount: 3, runCount: 4, answerTotal: 10 })
    expect(all.filters?.lastSweeps).toBe(5)

    const inWindow = await read('?lastSweeps=2&window=7d')
    expect(inWindow).toMatchObject({ sweepCount: 1, runIds: [RUN_NEWEST], answerTotal: 5 })
  })

  it('keeps the whole mix under a limit that shortens the ranked list', async () => {
    const full = await read('?window=all')
    const limited = await read('?window=all&limit=1')

    expect(limited.ranked.entries).toHaveLength(1)
    expect(limited.ranked.truncatedDomainCount).toBe(6)
    expect(limited.ranked.byCategory).toEqual(full.ranked.byCategory)
    expect(limited.byProvider.openai?.byCategory).toEqual(full.byProvider.openai?.byCategory)
  })

  it.each([
    ['lastSweeps=0'], ['lastSweeps=-1'], ['lastSweeps=1.5'], ['lastSweeps=two'], ['lastSweeps='], ['lastSweeps=101'],
  ])('refuses %s', async (query) => {
    const { status, body } = await get(`?${query}`)
    expect(status).toBe(400)
    expect(body.error.code).toBe('VALIDATION_ERROR')
  })

  it.each([[RUN_NEWEST], ['latest']])('refuses lastSweeps together with runId=%s', async (runId) => {
    const { status, body } = await get(`?lastSweeps=2&runId=${runId}`)
    expect(status).toBe(400)
    expect(body.error.message).toBe('"lastSweeps" cannot be combined with "runId": name one run, or the newest sweeps, not both.')
  })

  it('returns an empty mix and zero sweeps for a project with no sweep', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind-empty/analytics/sources?lastSweeps=3' })
    const body = sourceBreakdownDtoSchema.parse(JSON.parse(res.payload))

    expect(res.statusCode).toBe(200)
    expect(body).toMatchObject({ answerTotal: 0, runCount: 0, sweepCount: 0 })
    expect(body.ranked.byCategory).toEqual([])
    expect(body.filters?.lastSweeps).toBe(3)
  })
})

// A project that also ingests traffic (or syncs GSC/GA/GBP) accumulates runs whose
// kind is not `answer-visibility`. Those runs carry zero query_snapshots, so any
// analytics read that resolves "the latest run" without filtering on kind lands on
// one of them and classifies an empty snapshot set. traffic-sync alone runs every
// 30 minutes, so for those projects the newest run is essentially never a sweep.
describe('analytics ignores non-sweep run kinds', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string
  let sweepOlderId: string
  let sweepLatestId: string

  const DAY_MS = 86_400_000
  const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString()

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()

    const projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId, name: 'kind-filter', displayName: 'Kind Filter',
      canonicalDomain: 'kindfilter.com', ownedDomains: [], country: 'US', language: 'en',
      tags: [], labels: {}, providers: ['gemini'], locations: [], defaultLocation: null,
      configSource: 'api', configRevision: 1, createdAt: iso(50), updatedAt: iso(50),
    }).run()

    // Queries predate every bucket so bucket normalization keeps them.
    const citedQId = crypto.randomUUID()
    const uncitedQId = crypto.randomUUID()
    db.insert(queries).values([
      { id: citedQId, projectId, query: 'cited query', createdAt: iso(50) },
      { id: uncitedQId, projectId, query: 'uncited query', createdAt: iso(50) },
    ]).run()

    // Two real sweeps, 3 days apart → a 3-day span → daily buckets.
    sweepOlderId = crypto.randomUUID()
    sweepLatestId = crypto.randomUUID()
    db.insert(runs).values([
      { id: sweepOlderId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, startedAt: iso(40), finishedAt: iso(40), error: null, createdAt: iso(40) },
      { id: sweepLatestId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, startedAt: iso(37), finishedAt: iso(37), error: null, createdAt: iso(37) },
    ]).run()

    for (const [runId, at] of [[sweepOlderId, iso(40)], [sweepLatestId, iso(37)]] as const) {
      db.insert(querySnapshots).values([
        { id: crypto.randomUUID(), runId, queryId: citedQId, provider: 'gemini', citationState: 'cited', answerMentioned: true, answerText: 'kindfilter.com is great', citedDomains: ['kindfilter.com'], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: at },
        { id: crypto.randomUUID(), runId, queryId: uncitedQId, provider: 'gemini', citationState: 'not-cited', answerMentioned: false, answerText: 'no mention here', citedDomains: [], competitorOverlap: [], location: null, rawResponse: '{}', createdAt: at },
      ]).run()
    }

    // The newest run is a traffic-sync with no snapshots — exactly what a
    // traffic-connected project looks like in production.
    db.insert(runs).values({
      id: crypto.randomUUID(), projectId, kind: 'traffic-sync', status: 'completed',
      trigger: 'scheduled', location: null, startedAt: iso(0), finishedAt: iso(0),
      error: null, createdAt: iso(0),
    }).run()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('gaps classifies the latest sweep, not the newer traffic-sync run', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/kind-filter/analytics/gaps' })
    const body = JSON.parse(res.payload)

    expect(body.runId).toBe(sweepLatestId)
    expect(body.cited.map((q: { query: string }) => q.query)).toEqual(['cited query'])
    expect(body.uncited.map((q: { query: string }) => q.query)).toEqual(['uncited query'])
    expect(body.mentionedQueries.map((q: { query: string }) => q.query)).toEqual(['cited query'])
    expect(body.notMentioned.map((q: { query: string }) => q.query)).toEqual(['uncited query'])
  })

  it('sources reports the latest sweep as runId, not the traffic-sync run', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/kind-filter/analytics/sources?window=all' })
    expect(JSON.parse(res.payload).runId).toBe(sweepLatestId)
  })

  it('metrics bucket size derives from the sweep span, not a distant non-sweep run', async () => {
    // Sweeps span 3 days → bucketSizeForSpan(3) = 1 (daily) → one bucket per sweep day.
    // Counting the traffic-sync run stretches the span to 40 days → 7-day buckets,
    // which collapses both sweeps into a single bucket.
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/kind-filter/analytics/metrics?window=all' })
    expect(JSON.parse(res.payload).buckets).toHaveLength(2)
  })
})

/**
 * Every other fixture in this file stamps `new Date().toISOString()`, so the
 * sweep span is always ~0 days, `bucketSizeForSpan` always returns 1, and each
 * bucket boundary lands on the same day as its data. That makes the bucket
 * boundary indistinguishable from the observation time — the drift these tests
 * exist to catch is literally unobservable at a 1-day bucket size.
 *
 * This fixture is deliberately SPARSE and dated: two months of span with a gap
 * in the middle, which is what the four production projects look like and what
 * pushes `bucketSizeForSpan` to 14-day buckets.
 */
describe('analytics metrics — bucket dates vs real observation dates', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string
  // Reproduces the reported case exactly: a sweep at 2026-07-20T01:52:51Z that
  // rendered as an early-July date.
  const FIRST_SWEEP = '2026-05-15T19:38:00.000Z'
  const POOLED_SWEEP = '2026-07-14T09:00:00.000Z'
  const LATEST_SWEEP = '2026-07-20T01:52:51.000Z'
  const SWEEP_TIMES = [FIRST_SWEEP, POOLED_SWEEP, LATEST_SWEEP]

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    tmpDir = ctx.tmpDir
    await app.ready()

    const projectId = crypto.randomUUID()
    ctx.db.insert(projects).values({
      id: projectId, name: 'sparse-history', displayName: 'Sparse History',
      canonicalDomain: 'sparse.example', ownedDomains: '[]', country: 'US', language: 'en',
      tags: '[]', labels: '{}', providers: '["gemini"]', locations: '[]', defaultLocation: null,
      configSource: 'api', configRevision: 1,
      createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z',
    }).run()

    const queryId = crypto.randomUUID()
    ctx.db.insert(queries).values({
      id: queryId, projectId, query: 'sparse query', createdAt: '2026-05-01T00:00:00.000Z',
    }).run()

    for (const at of SWEEP_TIMES) {
      const runId = crypto.randomUUID()
      ctx.db.insert(runs).values({
        id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
        location: null, startedAt: at, finishedAt: at, error: null, createdAt: at,
      }).run()
      ctx.db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId, queryId, provider: 'gemini', citationState: 'cited',
        answerMentioned: true, answerText: 'sparse.example is great', citedDomains: ['sparse.example'],
        competitorOverlap: [], location: null, rawResponse: '{}', createdAt: at,
      }).run()
    }
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  async function fetchBuckets() {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/sparse-history/analytics/metrics?window=all' })
    return JSON.parse(res.payload).buckets as Array<{
      startDate: string; endDate: string
      dataStartDate: string; dataEndDate: string; sweepCount: number
    }>
  }

  it('the synthetic bucket boundary really does drift days away from the sweep', async () => {
    // 66-day span → 14-day buckets anchored at UTC midnight of the EARLIEST run
    // (2026-05-15), so the last boundary is 2026-07-10 while its only sweeps ran
    // on 07-14 and 07-20. This asserts the drift exists, which is why the
    // boundary must never be shown to a reader.
    const buckets = await fetchBuckets()
    expect(buckets).toHaveLength(2)
    expect(buckets[0]!.startDate).toBe('2026-05-15T00:00:00.000Z')
    expect(buckets[1]!.startDate).toBe('2026-07-10T00:00:00.000Z')
  })

  it('reports the real first and last sweep times inside each bucket', async () => {
    const buckets = await fetchBuckets()
    expect(buckets[0]!.dataStartDate).toBe(FIRST_SWEEP)
    expect(buckets[0]!.dataEndDate).toBe(FIRST_SWEEP)
    expect(buckets[0]!.sweepCount).toBe(1)

    // The bucket labelled 2026-07-10 by its boundary actually covers 07-14..07-20.
    expect(buckets[1]!.dataStartDate).toBe(POOLED_SWEEP)
    expect(buckets[1]!.dataEndDate).toBe(LATEST_SWEEP)
    expect(buckets[1]!.sweepCount).toBe(2)
  })

  it('no emitted bucket claims a date on which no snapshot exists', async () => {
    const buckets = await fetchBuckets()
    expect(buckets.length).toBeGreaterThan(0)
    for (const bucket of buckets) {
      // The reported dates are real observations, not derived instants.
      expect(SWEEP_TIMES).toContain(bucket.dataStartDate)
      expect(SWEEP_TIMES).toContain(bucket.dataEndDate)
      // And they are genuinely inside the bucket they are reported for.
      expect(bucket.dataStartDate >= bucket.startDate).toBe(true)
      expect(bucket.dataEndDate < bucket.endDate).toBe(true)
      expect(bucket.dataStartDate <= bucket.dataEndDate).toBe(true)
    }
  })

  it('leaves every emitted timestamp in UTC — the backend never localizes', async () => {
    const buckets = await fetchBuckets()
    for (const bucket of buckets) {
      expect(bucket.dataStartDate.endsWith('Z')).toBe(true)
      expect(bucket.dataEndDate.endsWith('Z')).toBe(true)
    }
  })
})

// A model id like `chat-latest` is not a model — the provider re-points it at
// whatever it is currently serving and the response echoes the same id back on
// both sides of the swap. These use ABSOLUTE dates against `window=all` because
// the whole check is a comparison with real published change dates; a
// clock-relative seed would silently stop covering them.
describe('analytics metrics — model changes we cannot see in the response', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string

  // 2026-06-24 is a known re-point of `chat-latest` in the seeded registry.
  const BEFORE_CHANGE = '2026-06-10T09:00:00.000Z'
  const AFTER_CHANGE = '2026-07-02T09:00:00.000Z'

  const seed = (
    name: string,
    sweeps: ReadonlyArray<{ at: string; provider: string; model: string | null; servedModel: string | null }>,
  ) => {
    const projectId = crypto.randomUUID()
    const oldest = sweeps.map(s => s.at).sort()[0]!
    db.insert(projects).values({
      id: projectId, name, displayName: name, canonicalDomain: `${name}.example`,
      ownedDomains: '[]', country: 'US', language: 'en', tags: '[]', labels: '{}',
      providers: JSON.stringify([...new Set(sweeps.map(s => s.provider))]),
      locations: '[]', defaultLocation: null, configSource: 'api', configRevision: 1,
      createdAt: oldest, updatedAt: oldest,
    }).run()
    const queryId = crypto.randomUUID()
    db.insert(queries).values({ id: queryId, projectId, query: `${name} query`, createdAt: oldest }).run()

    // One run per distinct sweep time; providers observed in the same sweep
    // share it, exactly as a real multi-provider sweep does.
    const runIdByTime = new Map<string, string>()
    for (const sweep of sweeps) {
      let runId = runIdByTime.get(sweep.at)
      if (!runId) {
        runId = crypto.randomUUID()
        runIdByTime.set(sweep.at, runId)
        db.insert(runs).values({
          id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
          location: null, startedAt: sweep.at, finishedAt: sweep.at, error: null, createdAt: sweep.at,
        }).run()
      }
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId, queryId, provider: sweep.provider,
        model: sweep.model, servedModel: sweep.servedModel,
        citationState: 'not-cited', answerText: '', citedDomains: [], competitorOverlap: [],
        location: null, rawResponse: '{}', createdAt: sweep.at,
      }).run()
    }
  }

  const pointerChangesFor = async (name: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/${name}/analytics/metrics?window=all` })
    expect(res.statusCode).toBe(200)
    return JSON.parse(res.payload).modelPointerChanges as Record<string, {
      status: 'known-change' | 'no-known-change'
      modelIds: string[]; changeCount: number; unverifiedChangeCount: number
      changes: Array<{ modelId: string; date: string; confirmed: boolean; sourceUrl: string }>
      firstChangeDate?: string; lastChangeDate?: string
      knownGoodAsOf: string; checkedThroughPeriodEnd: boolean
    }>
  }

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('discloses a change that landed between two sweeps', async () => {
    seed('pointer-spans-one', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-spans-one')
    expect(Object.keys(changes)).toEqual(['openai'])
    expect(changes.openai!.changeCount).toBe(1)
    expect(changes.openai!.modelIds).toEqual(['chat-latest'])
    expect(changes.openai!.firstChangeDate).toBe('2026-06-24')
    expect(changes.openai!.lastChangeDate).toBe('2026-06-24')
    // The wire carries no prose. The sentence a reader sees is built from these
    // fields by `buildModelChangeNotice`, and is pinned in the contracts suite.
    expect(changes.openai!).not.toHaveProperty('summary')
  })

  it('the served id is identical on both sides, which is why the date has to come from elsewhere', async () => {
    // Guards the premise: #818 capture cannot detect this. If served capture
    // ever DID differ across a re-point, this test tells the next maintainer
    // the disclosure lane may be redundant.
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/pointer-spans-one/analytics/metrics?window=all' })
    const body = JSON.parse(res.payload)
    expect(body.servedModelAttribution.openai.events).toEqual([])
    expect(body.servedModelAttribution.openai.latestObservation.state).toEqual({ status: 'known', model: 'chat-latest' })
    expect(body.modelServiceMismatch).toEqual({})
  })

  it('asserts only the change the record confirms and hedges the doubtful one', async () => {
    // Both 2026-05-28 and 2026-06-24 fall in this span, but only 2026-06-24 is
    // unambiguous in the source. Reporting "changed more than once between
    // 2026-05-28 and 2026-06-24" would state a provider change to a client on
    // the strength of copy-pasted changelog wording.
    seed('pointer-spans-many', [
      { at: '2026-05-10T09:00:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: '2026-07-02T09:00:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-spans-many')
    expect(changes.openai!.changeCount).toBe(2)
    expect(changes.openai!.unverifiedChangeCount).toBe(1)
    expect(changes.openai!.changes.map(c => [c.date, c.confirmed])).toEqual([
      ['2026-05-28', false],
      ['2026-06-24', true],
    ])
    expect(changes.openai!.firstChangeDate).toBe('2026-05-28')
    expect(changes.openai!.lastChangeDate).toBe('2026-06-24')
  })

  it('reports a quiet period as "no known change", not as silence', async () => {
    // The fail-safe. This project IS on a moving id — the list simply has no
    // dated change in its period. That is a different answer from "you are not
    // exposed", and a list that has fallen behind produces exactly this state,
    // so it has to reach the surface with the date it was last checked.
    seed('pointer-spans-none', [
      { at: '2026-06-01T09:00:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: '2026-06-20T09:00:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-spans-none')
    expect(Object.keys(changes)).toEqual(['openai'])
    expect(changes.openai!.status).toBe('no-known-change')
    expect(changes.openai!.changeCount).toBe(0)
    expect(changes.openai!.changes).toEqual([])
    // The freshness marker has to be ON THE WIRE for a surface to be able to
    // say it; that it reaches a reader is pinned in the contracts suite.
    expect(changes.openai!.knownGoodAsOf).toBe(MODEL_POINTER_REGISTRY_CHECKED_THROUGH)
    expect(changes.openai!.checkedThroughPeriodEnd).toBe(true)
  })

  it('does not caveat a project for a change it had already switched away from', async () => {
    // Ran chat-latest through 2026-06-10, then moved to a pinned model. The
    // 2026-06-24 change happened while it was on the pinned model, so it
    // cannot be in these numbers. Crossing "ids seen in the period" with "the
    // period" warned here — the regression this test pins.
    seed('pointer-switched-away', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'gpt-5.6-terra', servedModel: 'gpt-5.6-terra-2026-06-01' },
    ])
    const changes = await pointerChangesFor('pointer-switched-away')
    expect(changes.openai!.status).toBe('no-known-change')
    expect(changes.openai!.changeCount).toBe(0)
    expect(changes.openai!.changes).toEqual([])
  })

  it('does not caveat a project for a change that predates its switch TO the id', async () => {
    // The mirror case: pinned until 2026-06-10, moved onto chat-latest on
    // 2026-07-02. The 2026-06-24 change is before its first sweep on that id.
    seed('pointer-switched-to', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'gpt-5.6-terra', servedModel: 'gpt-5.6-terra-2026-06-01' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-switched-to')
    expect(changes.openai!.status).toBe('no-known-change')
    expect(changes.openai!.changeCount).toBe(0)
    expect(changes.openai!.changes).toEqual([])
  })

  it('caveats the project that WAS on the id across the change, over the same sweeps', async () => {
    // Same two sweep dates as the two tests above; the only difference is that
    // this project stayed on the moving id. If the disclosure fires here and
    // not there, it is keyed on exposure and not on the window.
    seed('pointer-stayed-on', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-stayed-on')
    expect(changes.openai!.status).toBe('known-change')
    expect(changes.openai!.changes.map(c => c.date)).toEqual(['2026-06-24'])
  })

  it('says nothing for a project on a pinned model id across the same dates', async () => {
    seed('pointer-pinned', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'gpt-5.6-terra', servedModel: 'gpt-5.6-terra-2026-06-01' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'gpt-5.6-terra', servedModel: 'gpt-5.6-terra-2026-06-01' },
    ])
    expect(await pointerChangesFor('pointer-pinned')).toEqual({})
  })

  it('counts a change dated exactly on the first and last sweep day', async () => {
    seed('pointer-boundary-start', [
      { at: '2026-06-24T23:30:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: '2026-07-05T09:00:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    expect((await pointerChangesFor('pointer-boundary-start')).openai!.changeCount).toBe(1)

    seed('pointer-boundary-end', [
      { at: '2026-06-15T09:00:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: '2026-06-24T00:10:00.000Z', provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    expect((await pointerChangesFor('pointer-boundary-end')).openai!.changeCount).toBe(1)
  })

  it('scopes the period to each provider own sweeps', async () => {
    // gemini only ran after the change, so its numbers cannot straddle it and
    // it must not inherit openai's caveat — but it IS on a moving id, so it
    // gets the quiet state rather than nothing.
    seed('pointer-per-provider', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'chat-latest', servedModel: 'chat-latest' },
      { at: AFTER_CHANGE, provider: 'gemini', model: 'chat-latest', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-per-provider')
    expect(changes.openai!.status).toBe('known-change')
    expect(changes.gemini!.status).toBe('no-known-change')
    expect(changes.gemini!.changeCount).toBe(0)
    expect(changes.gemini!.changes).toEqual([])
  })

  it('discloses when the provider SERVED a moving id the project did not configure', async () => {
    seed('pointer-served-only', [
      { at: BEFORE_CHANGE, provider: 'openai', model: 'gpt-5.6-terra', servedModel: 'chat-latest' },
      { at: AFTER_CHANGE, provider: 'openai', model: 'gpt-5.6-terra', servedModel: 'chat-latest' },
    ])
    const changes = await pointerChangesFor('pointer-served-only')
    expect(changes.openai!.modelIds).toEqual(['chat-latest'])
  })

  it('is absent, not null, for a project with no runs at all', async () => {
    const projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId, name: 'pointer-empty', displayName: 'pointer-empty',
      canonicalDomain: 'pointer-empty.example', ownedDomains: '[]', country: 'US', language: 'en',
      tags: '[]', labels: '{}', providers: '["openai"]', locations: '[]', defaultLocation: null,
      configSource: 'api', configRevision: 1,
      createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
    }).run()
    expect(await pointerChangesFor('pointer-empty')).toEqual({})
  })
})

describe('analytics metrics excludes incomplete plan runs', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('keeps a half-measured sweep out of the citation-rate denominator', async () => {
    const projectId = crypto.randomUUID()
    const older = '2026-07-01T00:00:00.000Z'
    const newer = '2026-07-15T00:00:00.000Z'
    db.insert(projects).values({
      id: projectId, name: 'incomplete-plan-metrics', displayName: 'Incomplete Plan Metrics',
      canonicalDomain: 'example.com', ownedDomains: '[]', country: 'US', language: 'en',
      tags: '[]', labels: '{}', providers: '["openai","gemini"]', locations: '[]', defaultLocation: null,
      configSource: 'api', configRevision: 1, createdAt: older, updatedAt: older,
    }).run()
    const queryId = crypto.randomUUID()
    db.insert(queries).values({ id: queryId, projectId, query: 'widget pricing', createdAt: older }).run()

    // A fully-executed baseline sweep: both providers answered, both cited.
    const cleanRunId = crypto.randomUUID()
    db.insert(runs).values({
      id: cleanRunId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
      createdAt: older, finishedAt: older,
    }).run()
    db.insert(querySnapshots).values([
      {
        id: crypto.randomUUID(), runId: cleanRunId, queryId, provider: 'openai',
        citationState: 'cited', citedDomains: ['example.com'], competitorOverlap: [],
        location: null, rawResponse: '{}', createdAt: older,
      },
      {
        id: crypto.randomUUID(), runId: cleanRunId, queryId, provider: 'gemini',
        citationState: 'cited', citedDomains: ['example.com'], competitorOverlap: [],
        location: null, rawResponse: '{}', createdAt: older,
      },
    ]).run()

    // A plan-pinned sweep that only filled one of its two promised slots. The
    // one row it does have is uncited — folding it in would drag the rate down
    // over a question the sweep never finished asking.
    const partialRunId = crypto.randomUUID()
    db.insert(runs).values({
      id: partialRunId,
      projectId,
      kind: 'answer-visibility',
      status: 'partial',
      trigger: 'manual',
      measurementPlanVersionId: null,
      measurementManifest: {
        schemaVersion: 1,
        expectedSlots: [
          { executionId: 'e1', queryText: 'widget pricing', provider: 'openai', context: null },
          { executionId: 'e2', queryText: 'widget pricing', provider: 'gemini', context: null },
        ],
      },
      createdAt: newer,
      finishedAt: newer,
    }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: partialRunId, queryId, provider: 'openai',
      citationState: 'not-cited', citedDomains: [], competitorOverlap: [],
      measurementExecutionId: 'e1', location: null, rawResponse: '{}', createdAt: newer,
    }).run()

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/incomplete-plan-metrics/analytics/metrics?window=all' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)

    expect(body.overall.total).toBe(2)
    expect(body.overall.citationRate).toBe(1)
  })
})

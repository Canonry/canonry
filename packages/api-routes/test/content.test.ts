import { describe, it, beforeAll, beforeEach, expect } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  queries,
  competitors,
  runs,
  querySnapshots,
  gscSearchData,
  gaTrafficSnapshots,
  gaAiReferrals,
  domainClassifications,
  recommendationExplanations,
  recommendationBriefs,
} from '@canonry/canonry-db'
import { AppError, contentTargetsResponseDtoSchema } from '@canonry/canonry-contracts'
import type { SynthesizeContentBriefFn } from '../src/content.js'

import { contentRoutes } from '../src/content.js'
import { createOutcomeEmitter, type OutcomeTelemetryEvent } from '../src/outcome-telemetry.js'
import { featureOutcomes } from './feature-outcome-capture.js'

interface SeededProject {
  projectId: string
  latestRunId: string
}

function buildApp() {
  const db = createTestDatabase()

  const app = Fastify()
  app.decorate('db', db)
  // What `apiRoutes({ onOutcome })` would hand the host.
  const outcomes: OutcomeTelemetryEvent[] = []
  app.decorate('emitOutcome', createOutcomeEmitter(event => { outcomes.push(event) }))
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(error.toJSON())
    }
    throw error
  })
  return { app, db, outcomes }
}

function seedProject(db: ReturnType<typeof createClient>): SeededProject {
  const projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId,
    name: 'example',
    displayName: 'Example',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  const competitorDomains = ['competitor-a.com', 'competitor-b.com', 'competitor-c.com']
  for (const domain of competitorDomains) {
    db.insert(competitors).values({
      id: crypto.randomUUID(),
      projectId,
      domain,
      createdAt: now,
    }).run()
  }

  const queryDefs: Array<{ key: string; query: string; isBlogShape: boolean }> = [
    { key: 'q1_create', query: 'best crm for saas', isBlogShape: true },
    { key: 'q2_refresh', query: 'best email marketing software', isBlogShape: true },
    { key: 'q3_expand', query: 'what is mrr', isBlogShape: true },
    { key: 'q4_addschema_eligible', query: 'saas billing guide', isBlogShape: true },
    { key: 'q5_filtered', query: 'buy crm software', isBlogShape: false },
  ]

  const queryIds = new Map<string, string>()
  for (const def of queryDefs) {
    const id = crypto.randomUUID()
    queryIds.set(def.key, id)
    db.insert(queries).values({
      id,
      projectId,
      query: def.query,
      createdAt: now,
    }).run()
  }

  const latestRunId = crypto.randomUUID()
  db.insert(runs).values({
    id: latestRunId,
    projectId,
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    createdAt: now,
  }).run()

  // Q1: 2 competitors cited, 3 in the legacy overlap, our domain absent
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q1_create')!,
    provider: 'gemini',
    citationState: 'not-cited',
    competitorOverlap: ['competitor-a.com', 'competitor-b.com', 'competitor-c.com'],
    rawResponse: JSON.stringify({
      groundingSources: [
        // Q1's cited surface is dominated by a non-competitor aggregator
        // (crm-directory.example, 4 of 6 slots) plus two tracked competitors.
        // So the surface is winnable by default (competitors are ownable), and
        // a test can cede it by classifying the aggregator — without the
        // contradiction of labelling a tracked competitor an aggregator.
        { uri: 'https://crm-directory.example/best-crm', title: 'Best CRM Tools' },
        { uri: 'https://crm-directory.example/crm-reviews', title: 'CRM Reviews' },
        { uri: 'https://crm-directory.example/top-crm-2026', title: 'Top CRM 2026' },
        { uri: 'https://crm-directory.example/crm-comparison', title: 'CRM Comparison' },
        { uri: 'https://competitor-a.com/guides/crm', title: 'CRM Guide' },
        { uri: 'https://competitor-b.com/blog/best-crm', title: 'Best CRM' },
      ],
    }),
    createdAt: now,
  }).run()

  // Q2: 2 competitor citations in groundingSources
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q2_refresh')!,
    provider: 'gemini',
    citationState: 'not-cited',
    competitorOverlap: ['competitor-a.com', 'competitor-b.com'],
    rawResponse: JSON.stringify({
      groundingSources: [
        { uri: 'https://competitor-a.com/blog/email', title: 'Email Marketing' },
      ],
    }),
    createdAt: now,
  }).run()
  db.insert(gscSearchData).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    query: 'best email marketing software',
    page: '/blog/email-marketing-comparison',
    impressions: 2400,
    clicks: 95,
    ctr: '0.04',
    position: '4',
    createdAt: now,
  }).run()

  // Q3: competitor is mentioned in prose but never cited (we have a page that ranks weak)
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q3_expand')!,
    provider: 'local',
    // Before source measurement, Local copied domains from prose into citedDomains.
    citationState: 'not-cited',
    citedDomains: ['competitor-b.com'],
    answerText: 'Competitor B (competitor-b.com) is a popular option for recurring revenue teams.',
    competitorOverlap: ['competitor-b.com'],
    rawResponse: JSON.stringify({ groundingSources: [] }),
    createdAt: now,
  }).run()
  db.insert(gscSearchData).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    query: 'what is mrr',
    page: '/glossary/mrr',
    impressions: 800,
    clicks: 12,
    ctr: '0.015',
    position: '22',
    createdAt: now,
  }).run()

  // Q4: cited in groundingSources (our URL is in there)
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q4_addschema_eligible')!,
    provider: 'gemini',
    citationState: 'cited',
    competitorOverlap: [],
    rawResponse: JSON.stringify({
      groundingSources: [
        { uri: 'https://example.com/blog/saas-billing', title: 'SaaS Billing' },
      ],
    }),
    createdAt: now,
  }).run()
  db.insert(gscSearchData).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    query: 'saas billing guide',
    page: '/blog/saas-billing',
    impressions: 1200,
    clicks: 60,
    ctr: '0.05',
    position: '6',
    createdAt: now,
  }).run()

  // GA4 traffic per page
  for (const [page, sessions] of [
    ['/blog/email-marketing-comparison', 340],
    ['/blog/saas-billing', 580],
    ['/glossary/mrr', 110],
  ] as const) {
    db.insert(gaTrafficSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: latestRunId,
      date: '2026-04-01',
      landingPage: page,
      sessions,
      organicSessions: sessions,
      users: sessions,
      syncedAt: now,
    }).run()
  }

  // GA4 AI referrals (project-level)
  db.insert(gaAiReferrals).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    source: 'chat.openai.com',
    medium: 'referral',
    sessions: 142,
    users: 130,
    syncedAt: now,
  }).run()

  return { projectId, latestRunId }
}

describe('content routes', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    await app.register(contentRoutes)
    await app.ready()
  })

  useSharedRouteFixture(() => ({ app, db }))

  describe('GET /projects/:name/content/targets', () => {
    it('returns 404 when project does not exist', async () => {
      const res = await app.inject({ method: 'GET', url: '/projects/missing/content/targets' })
      expect(res.statusCode).toBe(404)
      expect(JSON.parse(res.payload).error.code).toBe('NOT_FOUND')
    })

    it('ranks the three eligible targets and chooses actions from page and competitor evidence', async () => {
      const { latestRunId } = seedProject(db)
      // Some engines supply source domains without a captured page URL.
      db.update(querySnapshots).set({ citedDomains: ['example.com'], rawResponse: null })
        .where(and(eq(querySnapshots.runId, latestRunId), eq(querySnapshots.citationState, 'cited'))).run()
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      expect(res.statusCode).toBe(200)
      const { targets, contextMetrics } = contentTargetsResponseDtoSchema.parse(res.json())
      expect(contextMetrics).toMatchObject({ totalAiReferralSessions: 142, latestRunId })
      // The cited billing guide and transactional query are absent.
      expect(targets).toHaveLength(3)
      expect(targets).toEqual(expect.arrayContaining([
        expect.objectContaining({
          query: 'best crm for saas', action: 'create', demandSource: 'competitor-evidence',
          ourBestPage: null, winningCompetitor: expect.any(Object), actionConfidence: 'low',
          citationAnswers: { checked: 1, citing: 0 },
          mostCitedCompetitor: { domain: expect.any(String), name: expect.any(String), answers: 1 },
          queryClass: 'non-brand',
        }),
        expect.objectContaining({
          query: 'best email marketing software', action: 'refresh', demandSource: 'both',
          ourBestPage: expect.objectContaining({ url: '/blog/email-marketing-comparison' }),
        }),
        expect.objectContaining({
          query: 'what is mrr', action: 'expand',
          drivers: expect.arrayContaining(['1 competitor mentioned only']),
        }),
      ]))
      const scores = targets.map(target => target.score)
      expect(scores).toEqual([...scores].sort((a, b) => b - a))
      for (const target of targets) {
        expect(target.targetRef).toBeTruthy()
        expect(target.winnabilityClass).toBe('ownable')
      }
    })

    it('counts one AI-referral visit once, not once per attribution lens', async () => {
      const { projectId, latestRunId } = seedProject(db)
      // GA4 returns `session`, `first_user` and `manual_utm` as three separate
      // reports over the SAME visits — overlapping lenses, not disjoint
      // traffic. The seeded row above is the `session` lens (schema default);
      // these two describe the same 142 sessions from the other two angles.
      // Summing all three reported ~3x on live data (800 vs 264).
      for (const sourceDimension of ['first_user', 'manual_utm']) {
        db.insert(gaAiReferrals).values({
          id: crypto.randomUUID(),
          projectId,
          syncRunId: latestRunId,
          date: '2026-04-01',
          source: 'chat.openai.com',
          medium: 'referral',
          sourceDimension,
          sessions: 138,
          users: 126,
          syncedAt: new Date().toISOString(),
        }).run()
      }

      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      // 142, not 142 + 138 + 138 = 418.
      expect(body.contextMetrics.totalAiReferralSessions).toBe(142)
    })

    it('respects limit query parameter', async () => {
      seedProject(db)
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets?limit=1' })
      const body = JSON.parse(res.payload)
      expect(body.targets).toHaveLength(1)
    })

    it('rejects invalid limit', async () => {
      seedProject(db)
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets?limit=-1' })
      expect(res.statusCode).toBe(400)
    })
  })

  describe('GET /projects/:name/content/targets winnabilityClass gate', () => {
    function classify(projectId: string, domain: string, competitorType: string) {
      db.insert(domainClassifications).values({
        id: crypto.randomUUID(),
        projectId,
        domain,
        competitorType,
        hits: 5,
        sessionId: 'sess_test',
        updatedAt: new Date().toISOString(),
      }).run()
    }

    it('puts the aggregator-dominated target last and filters by the same classification', async () => {
      const { projectId, latestRunId } = seedProject(db)
      classify(projectId, 'crm-directory.example', 'ota-aggregator')
      // Enough demand to outscore both ownable targets, so score order alone would put it first.
      db.insert(gscSearchData).values({
        id: crypto.randomUUID(), projectId, syncRunId: latestRunId, date: '2026-04-01',
        query: 'best crm for saas', page: '/', impressions: 5_000_000, clicks: 10, ctr: '0.000002', position: '40',
        createdAt: new Date().toISOString(),
      }).run()
      const read = async (filter = '') => {
        const res = await app.inject({ method: 'GET', url: `/projects/example/content/targets${filter}` })
        expect(res.statusCode).toBe(200)
        return contentTargetsResponseDtoSchema.parse(res.json()).targets
      }
      const targets = await read()
      expect(targets.map(target => target.winnabilityClass)).toEqual(['ownable', 'ownable', 'ceded'])
      expect(targets[2]!.query).toBe('best crm for saas')
      expect(targets[2]!.score).toBeGreaterThan(Math.max(targets[0]!.score, targets[1]!.score))
      // Four of the six source links point to the aggregator.
      expect(targets[2]!.winnability).toBeCloseTo(1 - 4 / 6, 5)
      const queries = (rows: typeof targets) => rows.map(row => row.query)
      const ownable = queries(targets.slice(0, 2))
      expect(queries(await read('?winnability-class=ownable'))).toEqual(ownable)
      expect(queries(await read('?ownable=true'))).toEqual(ownable)
      expect(queries(await read('?winnability-class=ceded'))).toEqual(['best crm for saas'])
    })

    it('rejects an invalid winnability-class value with 400', async () => {
      seedProject(db)
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets?winnability-class=winnable' })
      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.payload).error.message).toContain('winnability-class')
    })

    it('rejects the legacy surface-class filter instead of silently ignoring it', async () => {
      seedProject(db)
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets?surface-class=ownable' })
      expect(res.statusCode).toBe(400)
      expect(JSON.parse(res.payload).error.message).toContain('winnability-class')
    })
  })

  describe('GET /projects/:name/content/sources', () => {
    it('returns 404 when project does not exist', async () => {
      const res = await app.inject({ method: 'GET', url: '/projects/missing/content/sources' })
      expect(res.statusCode).toBe(404)
    })

    it('credits resolved owned pages once, keeping the shared host’s other pages external', async () => {
      const { projectId, latestRunId } = seedProject(db)
      db.update(projects).set({ ownedUrlPrefixes: ['github.com/Example/crm'] }).where(eq(projects.id, projectId)).run()
      db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain: 'github.com', createdAt: new Date().toISOString() }).run()
      const query = db.select().from(queries).where(eq(queries.query, 'best crm for saas')).get()!
      const direct = 'https://github.com/Example/crm'
      const resolved = direct + '/issues'
      const fork = direct + '-fork'
      const rival = 'https://competitor-a.com/pricing'
      db.update(querySnapshots).set({
        citationState: 'cited', citedDomains: ['github.com'], citedUrls: [direct, resolved, fork, rival],
        rawResponse: JSON.stringify({ groundingSources: [
          { uri: direct, title: 'CRM for teams' },
          { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/xyz', title: 'github.com' },
          { uri: fork, title: 'Fork' },
          { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'competitor-a.com' },
        ] }),
      }).where(and(eq(querySnapshots.runId, latestRunId), eq(querySnapshots.queryId, query.id))).run()

      const res = await app.inject({ method: 'GET', url: '/projects/example/content/sources' })
      const row = res.json().sources.find((item: { query: string }) => item.query === query.query)
      expect(row.groundingSources).toMatchObject([
        { uri: direct, isOurDomain: true, isCompetitor: false, title: 'CRM for teams', citationCount: 1 },
        { uri: resolved, isOurDomain: true, isCompetitor: false, citationCount: 1 },
        { uri: fork, isOurDomain: false, isCompetitor: true, citationCount: 1 },
        { uri: rival, isOurDomain: false, isCompetitor: true, citationCount: 1 },
      ])
    })

    it('marks our domain URLs distinct from competitor URLs', async () => {
      const { latestRunId } = seedProject(db)
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/sources' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.latestRunId).toBe(latestRunId)
      const q4 = body.sources.find((s: { query: string }) => s.query === 'saas billing guide')
      expect(q4).toBeDefined()
      const ours = q4.groundingSources.filter((g: { isOurDomain: boolean }) => g.isOurDomain)
      expect(ours).toHaveLength(1)
      expect(ours[0].domain).toBe('example.com')
    })
  })

  describe('GET /projects/:name/content/gaps', () => {
    it('returns gap rows for queries with competitor evidence', async () => {
      seedProject(db)
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/gaps' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload)
      expect(body.gaps).toBeInstanceOf(Array)
      const q1 = body.gaps.find((g: { query: string }) => g.query === 'best crm for saas')
      expect(q1).toBeDefined()
      expect(q1.competitorDomains.sort()).toEqual(['competitor-a.com', 'competitor-b.com'])
      expect(q1.competitorCount).toBe(2)
      expect(q1.missRate).toBe(1)
      // Mixed legacy overlap and a prose-only mention cannot create a citation gap.
      const queries = body.gaps.map((gap: { query: string }) => gap.query)
      expect(queries).not.toContain('what is mrr')
      expect(queries).not.toContain('saas billing guide')
    })

    it('reads the miss rate over answers whose sources were checked, never an engine without sources', async () => {
      const projectId = crypto.randomUUID()
      const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
      db.insert(projects).values({
        id: projectId, name: 'local-mix', displayName: 'Local Mix', canonicalDomain: 'example.com',
        country: 'US', language: 'en', createdAt: at(600), updatedAt: at(600),
      }).run()
      db.insert(competitors).values(['competitor-a.com', 'competitor-b.com', 'competitor-c.com'].map(domain => ({
        id: crypto.randomUUID(), projectId, domain, createdAt: at(600),
      }))).run()
      const queryId = crypto.randomUUID()
      db.insert(queries).values({ id: queryId, projectId, query: 'best crm for saas', createdAt: at(600) }).run()
      const grounding = (uri: string) => JSON.stringify({ groundingSources: [{ uri, title: '' }] })
      const answer = (runId: string, provider: string, citationState: 'cited' | 'not-cited' | 'not-measured', retrievalStatus: 'used' | 'not-applicable', rawResponse: string | null) => ({
        id: crypto.randomUUID(), runId, queryId, provider, citationState, retrievalStatus, rawResponse,
        citedDomains: [] as string[], competitorOverlap: [] as string[], createdAt: at(1),
      })
      const sweep = (minutesAgo: number, trigger: 'manual' | 'probe' = 'manual') => {
        const id = crypto.randomUUID()
        db.insert(runs).values({ id, projectId, kind: 'answer-visibility', status: 'completed', trigger, createdAt: at(minutesAgo) }).run()
        return id
      }
      const older = sweep(120)
      db.insert(querySnapshots).values([
        answer(older, 'gemini', 'cited', 'used', grounding('https://example.com/crm')),
        // Stored before `not-measured` existed; its retrieval status says it had no sources.
        { ...answer(older, 'local', 'not-cited', 'not-applicable', null), citedDomains: ['competitor-b.com'] },
      ]).run()
      const latest = sweep(60)
      // A planned sweep counts once both bound answers arrived, including
      // the one whose engine cannot measure citations.
      db.update(runs).set({ measurementManifest: {
        schemaVersion: 1,
        expectedSlots: ['gemini', 'local'].map(provider => ({ executionId: 'crm', queryText: 'best crm for saas', provider, context: null })),
      } }).where(eq(runs.id, latest)).run()
      db.insert(querySnapshots).values([
        { ...answer(latest, 'gemini', 'not-cited', 'used', grounding('https://competitor-a.com/crm')), measurementExecutionId: 'crm' },
        // Stale capture metadata must not add rivals to an unmeasured answer.
        {
          ...answer(latest, 'local', 'not-measured', 'not-applicable', grounding('https://competitor-b.com/crm')),
          measurementExecutionId: 'crm',
          citedUrls: ['https://competitor-c.com/crm'],
        },
      ]).run()
      // A spot check that cites must not move the rate.
      db.insert(querySnapshots).values(answer(sweep(1, 'probe'), 'gemini', 'cited', 'used', grounding('https://example.com/crm'))).run()

      const res = await app.inject({ method: 'GET', url: '/projects/local-mix/content/gaps' })
      expect(res.statusCode).toBe(200)
      const gap = JSON.parse(res.payload).gaps.find((g: { query: string }) => g.query === 'best crm for saas')
      // Gemini missed in 1 of its 2 checked answers. Counting Local's two
      // answers as misses would make it 3 of 4.
      expect(gap.missRate).toBe(0.5)
      expect(gap.competitorDomains).toEqual(['competitor-a.com'])
    })
  })

  describe('content sweep selection', () => {
    it('keeps both measured arms behind a window of incomplete plans, empty sweeps, syncs and spot checks', async () => {
      const { latestRunId, projectId } = seedProject(db)
      const { createdAt } = db.select({ createdAt: runs.createdAt }).from(runs).where(eq(runs.id, latestRunId)).get()!
      const later = (seconds: number) => new Date(Date.parse(createdAt) + seconds * 1000).toISOString()
      const sibling = 'z-' + latestRunId
      const common = { projectId, kind: 'answer-visibility', trigger: 'manual' } as const
      const queryText = 'best email marketing software'
      const { id: queryId } = db.select({ id: queries.id }).from(queries)
        .where(and(eq(queries.projectId, projectId), eq(queries.query, queryText))).get()!
      const incomplete = Array.from({ length: 5 }, (_, i) => ({
        ...common, id: crypto.randomUUID(), status: 'partial', createdAt: later(i + 1),
        measurementManifest: {
          schemaVersion: 1,
          expectedSlots: ['gemini', 'openai'].map(provider => ({ executionId: 'email', queryText, provider, context: null })),
        },
      }))
      const scoped = [
        {
          ...common, id: crypto.randomUUID(), status: 'completed', createdAt: later(40),
          measurementScope: { groups: [], targets: ['harbor'], queries: [], resolvedTargets: ['harbor'] },
        },
        { ...common, id: crypto.randomUUID(), status: 'completed', queries: [queryText], createdAt: later(60) },
      ]
      db.insert(runs).values([
        { ...common, id: sibling, status: 'partial', createdAt, location: 'Tempe' },
        ...incomplete,
        ...scoped,
        { ...common, id: crypto.randomUUID(), status: 'completed', createdAt: later(10) },
        { ...common, id: crypto.randomUUID(), kind: 'gsc-sync', status: 'completed', createdAt: later(30) },
        { ...common, id: crypto.randomUUID(), status: 'queued', createdAt: later(120) },
      ]).run()
      // Keep a citation in each arm. Selecting either sibling alone would
      // recommend a refresh for a query the project is already winning.
      db.insert(querySnapshots).values([
        { id: crypto.randomUUID(), runId: sibling, queryId, provider: 'gemini', citationState: 'cited', citedDomains: ['example.com'], createdAt },
        ...[...incomplete, ...scoped].map(run => ({
          id: crypto.randomUUID(), runId: run.id, queryId, provider: 'gemini', citationState: 'not-cited' as const,
          measurementExecutionId: 'measurementManifest' in run ? 'email' : null, createdAt: run.createdAt,
        })),
      ]).run()
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const body = contentTargetsResponseDtoSchema.parse(res.json())
      expect(body.contextMetrics.latestRunId).toBe(sibling)
      expect(body.targets.map(row => row.query).sort()).toEqual(['best crm for saas', 'what is mrr'])
    })
  })

  describe('regression: GSC page stored as full URL is normalized to a path', () => {
    it('joins GSC pages stored as full URLs against GA4 traffic and reports organicSessions', async () => {
      const { projectId, latestRunId } = seedProject(db)

      // GSC API returns full URLs for url-prefix properties. Add a query +
      // GA4 row with a matching path; the lookup must succeed.
      const fullUrl = 'https://example.com/blog/full-url-page'
      const path = '/blog/full-url-page'
      const now = new Date().toISOString()
      const kwId = crypto.randomUUID()
      db.insert(queries).values({
        id: kwId,
        projectId,
        query: 'full url normalization',
        createdAt: now,
      }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId: latestRunId,
        queryId: kwId,
        provider: 'gemini',
        citationState: 'not-cited',
        competitorOverlap: ['competitor-a.com'],
        rawResponse: JSON.stringify({ groundingSources: [] }),
        createdAt: now,
      }).run()
      db.insert(gscSearchData).values({
        id: crypto.randomUUID(),
        projectId,
        syncRunId: latestRunId,
        date: '2026-04-01',
        query: 'full url normalization',
        page: fullUrl,
        impressions: 500,
        clicks: 20,
        ctr: '0.04',
        position: '5',
        createdAt: now,
      }).run()
      db.insert(gaTrafficSnapshots).values({
        id: crypto.randomUUID(),
        projectId,
        syncRunId: latestRunId,
        date: '2026-04-01',
        landingPage: path,
        sessions: 222,
        organicSessions: 222,
        users: 222,
        syncedAt: now,
      }).run()

      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const body = JSON.parse(res.payload)
      const row = body.targets.find((t: { query: string }) => t.query === 'full url normalization')
      expect(row).toBeDefined()
      expect(row.ourBestPage.url).toBe(path)
      expect(row.ourBestPage.organicSessions).toBe(222)
    })
  })

  describe('regression: cited-state reflects the latest run, not the window union', () => {
    it('still surfaces a target when an older run cited us but the latest run misses', async () => {
      // Seed a project from scratch so we control every run + snapshot.
      const projectId = crypto.randomUUID()
      const now = new Date()
      const isoNow = now.toISOString()
      db.insert(projects).values({
        id: projectId,
        name: 'staletest',
        displayName: 'Stale',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        createdAt: isoNow,
        updatedAt: isoNow,
      }).run()
      db.insert(competitors).values({
        id: crypto.randomUUID(),
        projectId,
        domain: 'competitor-a.com',
        createdAt: isoNow,
      }).run()
      const kwId = crypto.randomUUID()
      db.insert(queries).values({
        id: kwId,
        projectId,
        query: 'best api gateway',
        createdAt: isoNow,
      }).run()

      // Older run: cited (we appear in groundingSources).
      const olderRunId = crypto.randomUUID()
      const older = new Date(now.getTime() - 60_000).toISOString()
      db.insert(runs).values({
        id: olderRunId,
        projectId,
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        createdAt: older,
      }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId: olderRunId,
        queryId: kwId,
        provider: 'gemini',
        citationState: 'cited',
        competitorOverlap: [],
        rawResponse: JSON.stringify({
          groundingSources: [{ uri: 'https://example.com/blog/api-gateway', title: 'Old' }],
        }),
        createdAt: older,
      }).run()

      // Newer run: not cited (only competitors appear).
      const newerRunId = crypto.randomUUID()
      db.insert(runs).values({
        id: newerRunId,
        projectId,
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        createdAt: isoNow,
      }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId: newerRunId,
        queryId: kwId,
        provider: 'gemini',
        citationState: 'not-cited',
        competitorOverlap: ['competitor-a.com'],
        rawResponse: JSON.stringify({
          groundingSources: [{ uri: 'https://competitor-a.com/api', title: 'Comp' }],
        }),
        createdAt: isoNow,
      }).run()
      db.insert(gscSearchData).values({
        id: crypto.randomUUID(),
        projectId,
        syncRunId: newerRunId,
        date: '2026-04-01',
        query: 'best api gateway',
        page: '/blog/api-gateway',
        impressions: 1500,
        clicks: 30,
        ctr: '0.02',
        position: '6',
        createdAt: isoNow,
      }).run()

      const res = await app.inject({ method: 'GET', url: '/projects/staletest/content/targets' })
      const body = JSON.parse(res.payload)
      const row = body.targets.find((t: { query: string }) => t.query === 'best api gateway')
      // Old behavior would set ourPageInGroundingSources=true (any-window union)
      // and, with empty wpSchemaAudit, classifier returns null → no row.
      // New behavior: latest run misses → REFRESH (position 6, not currently cited).
      expect(row).toBeDefined()
      expect(row.action).toBe('refresh')
    })
  })

  describe('regression: targetRef does not include latestRunId', () => {
    it('produces the same targetRef across two runs with identical query/action/page', async () => {
      const { projectId } = seedProject(db)

      const firstRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const firstBody = JSON.parse(firstRes.payload)
      const firstRow = firstBody.targets.find(
        (t: { query: string }) => t.query === 'best email marketing software',
      )
      expect(firstRow).toBeDefined()
      const firstRef = firstRow.targetRef

      // Insert a fresh AV run with the same evidence shape; should not change targetRef.
      const newRunId = crypto.randomUUID()
      const later = new Date(Date.now() + 90_000).toISOString()
      db.insert(runs).values({
        id: newRunId,
        projectId,
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        createdAt: later,
      }).run()
      const kwForQuery = db
        .select({ id: queries.id })
        .from(queries)
        .where(and(eq(queries.projectId, projectId), eq(queries.query, 'best email marketing software')))
        .get()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(),
        runId: newRunId,
        queryId: kwForQuery!.id,
        provider: 'gemini',
        citationState: 'not-cited',
        competitorOverlap: ['competitor-a.com', 'competitor-b.com'],
        rawResponse: JSON.stringify({
          groundingSources: [
            { uri: 'https://competitor-a.com/blog/email', title: 'Email' },
          ],
        }),
        createdAt: later,
      }).run()

      const secondRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const secondBody = JSON.parse(secondRes.payload)
      const secondRow = secondBody.targets.find(
        (t: { query: string }) => t.query === 'best email marketing software',
      )
      expect(secondRow).toBeDefined()
      expect(secondRow.targetRef).toBe(firstRef)
      expect(secondBody.contextMetrics.latestRunId).toBe(newRunId)
    })

    // Regression for the dismiss UX bug: a user marks a recommendation
    // addressed, refreshes, and the recommendation reappears because the
    // orchestrator picked a different "best matching owned page" between
    // runs — which used to flip the targetRef even though the
    // recommendation's intent (query + action) was identical. With
    // `targetPage` removed from the hash input, the ref is now stable
    // across that shift and the dismissal filter applies on subsequent
    // loads.
    it('produces the same targetRef when only the best-page candidate shifts', async () => {
      const { projectId, latestRunId } = seedProject(db)

      const before = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const beforeBody = JSON.parse(before.payload)
      const original = beforeBody.targets.find(
        (t: { query: string }) => t.query === 'best email marketing software',
      )
      expect(original).toBeDefined()

      // Shift the orchestrator's view of "best matching owned page" by
      // inserting a stronger GSC row pointing at a different blog slug
      // for the same query. The action stays 'refresh' (still poor SEO,
      // not cited), so the new recommendation IS conceptually the same;
      // only the inferred targetPage changes.
      db.insert(gscSearchData).values({
        id: crypto.randomUUID(),
        projectId,
        syncRunId: latestRunId,
        date: '2026-04-01',
        query: 'best email marketing software',
        page: 'https://example.com/blog/email-marketing-2026-roundup',
        clicks: 80,
        impressions: 8000,
        ctr: '0.01',
        position: '4.2',
        createdAt: new Date().toISOString(),
      }).onConflictDoNothing().run()

      const after = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const afterBody = JSON.parse(after.payload)
      const updated = afterBody.targets.find(
        (t: { query: string }) => t.query === 'best email marketing software',
      )
      expect(updated).toBeDefined()
      // Same intent (query + action) → same ref, regardless of which page
      // the orchestrator picked as "ourBestPage" this time.
      expect(updated.targetRef).toBe(original.targetRef)
    })
  })

  describe('regression: own-domain grounding tally preserves citationCount + providers', () => {
    it('counts a competitor once per answer, across all of its pages', async () => {
      const { projectId, latestRunId } = seedProject(db)
      const queryId = crypto.randomUUID()
      const createdAt = new Date().toISOString()
      db.insert(queries).values({ id: queryId, projectId, query: 'observability platform', createdAt }).run()
      const [small, large] = [`one-page.example`, `many-pages.example`]
      db.insert(competitors).values([small, large].map(domain => ({ id: crypto.randomUUID(), projectId, domain, createdAt }))).run()
      // Three answers each cite a different page of the large one, twice over. Two cite one page of the small one.
      for (const [index, provider] of ['gemini', 'openai', 'claude'].entries()) {
        const sources = [`https://${large}/a${index}`, `https://${large}/b${index}`, ...(index < 2 ? [`https://${small}/guide`] : [])]
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(), runId: latestRunId, queryId, provider, citationState: 'not-cited', competitorOverlap: [],
          rawResponse: JSON.stringify({ groundingSources: sources.map(uri => ({ uri, title: '' })) }), createdAt,
        }).run()
      }
      const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const row = contentTargetsResponseDtoSchema.parse(res.json()).targets.find(target => target.query === 'observability platform')
      expect(row).toMatchObject({
        citationAnswers: { checked: 3, citing: 0 },
        winningCompetitor: { domain: small, citationCount: 2 },
        mostCitedCompetitor: { domain: large, answers: 3 },
      })
    })

    it('aggregates our domain URL across providers the same way it does for competitors', async () => {
      // New project to control snapshot count.
      const projectId = crypto.randomUUID()
      const isoNow = new Date().toISOString()
      db.insert(projects).values({
        id: projectId,
        name: 'tally',
        displayName: 'Tally',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        createdAt: isoNow,
        updatedAt: isoNow,
      }).run()
      db.insert(competitors).values({
        id: crypto.randomUUID(),
        projectId,
        domain: 'competitor-a.com',
        createdAt: isoNow,
      }).run()
      const kwId = crypto.randomUUID()
      db.insert(queries).values({
        id: kwId,
        projectId,
        query: 'observability platform',
        createdAt: isoNow,
      }).run()
      const runId = crypto.randomUUID()
      db.insert(runs).values({
        id: runId,
        projectId,
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        createdAt: isoNow,
      }).run()

      // Two snapshots — same own URL cited from gemini and openai.
      for (const provider of ['gemini', 'openai']) {
        db.insert(querySnapshots).values({
          id: crypto.randomUUID(),
          runId,
          queryId: kwId,
          provider,
          citationState: 'cited',
          competitorOverlap: [],
          rawResponse: JSON.stringify({
            groundingSources: [
              { uri: 'https://example.com/blog/observability', title: 'Observability' },
            ],
          }),
          createdAt: isoNow,
        }).run()
      }

      const res = await app.inject({ method: 'GET', url: '/projects/tally/content/sources' })
      const body = JSON.parse(res.payload)
      const row = body.sources.find((s: { query: string }) => s.query === 'observability platform')
      expect(row).toBeDefined()
      const ours = row.groundingSources.filter((g: { isOurDomain: boolean }) => g.isOurDomain)
      expect(ours).toHaveLength(1)
      expect(ours[0].citationCount).toBe(2)
      expect(ours[0].providers.sort()).toEqual(['gemini', 'openai'])
    })
  })

  describe('content-target dismissals', () => {
    it('dismisses exactly one target, updates the same record and restores the original set', async () => {
      seedProject(db)
      const targets = async () => {
        const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
        expect(res.statusCode).toBe(200)
        return contentTargetsResponseDtoSchema.parse(res.json()).targets
      }
      const url = '/projects/example/content/dismissals'
      const dismissals = async () => {
        const res = await app.inject({ method: 'GET', url })
        expect(res.statusCode).toBe(200)
        return res.json().dismissals
      }
      const before = await targets()
      const targetRef = before.find(target => target.query === 'best crm for saas')!.targetRef
      const ids = before.map(target => target.targetRef).sort()
      expect(await dismissals()).toEqual([])

      const first = await app.inject({ method: 'POST', url, payload: { targetRef, note: 'initial' } })
      expect(first.statusCode).toBe(200)
      const dismissal = first.json()
      expect(dismissal).toMatchObject({ targetRef, note: 'initial', addressedUrl: null, query: 'best crm for saas', action: before.find(target => target.targetRef === targetRef)!.action })
      expect(dismissal.dismissedAt).toBeTruthy()
      expect((await targets()).map(target => target.targetRef).sort()).toEqual(ids.filter(id => id !== targetRef))
      expect(await dismissals()).toEqual([dismissal])
      // A query that is no longer tracked leaves a record nobody can name.
      const other = await app.inject({ method: 'POST', url, payload: { targetRef: 'tgt_gone' } })
      expect(other.json()).toMatchObject({ targetRef: 'tgt_gone', query: null, action: null })
      expect((await app.inject({ method: 'DELETE', url: `${url}/tgt_gone` })).statusCode).toBe(204)

      const payload = { targetRef, addressedUrl: 'https://example.com/blog/crm-guide', note: 'updated' }
      const updated = await app.inject({ method: 'POST', url, payload })
      expect(updated.statusCode).toBe(200)
      const revised = updated.json()
      expect(revised).toMatchObject(payload)
      expect(await dismissals()).toEqual([revised])

      const restored = await app.inject({ method: 'DELETE', url: `${url}/${targetRef}` })
      expect(restored.statusCode).toBe(204)
      expect((await targets()).map(target => target.targetRef).sort()).toEqual(ids)
      expect(await dismissals()).toEqual([])
    })

    it('DELETE returns 404 when no dismissal exists for that targetRef', async () => {
      seedProject(db)
      const res = await app.inject({
        method: 'DELETE',
        url: '/projects/example/content/dismissals/tgt_does_not_exist',
      })
      expect(res.statusCode).toBe(404)
    })

    it('POST rejects missing targetRef', async () => {
      seedProject(db)
      const res = await app.inject({
        method: 'POST',
        url: '/projects/example/content/dismissals',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ addressedUrl: 'https://example.com' }),
      })
      expect(res.statusCode).toBe(400)
    })

    it('POST rejects malformed URL', async () => {
      seedProject(db)
      const before = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(before.payload).targets[0].targetRef
      const res = await app.inject({
        method: 'POST',
        url: '/projects/example/content/dismissals',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ targetRef, addressedUrl: 'not-a-url' }),
      })
      expect(res.statusCode).toBe(400)
    })

    it('dismissals scoped to one project do not affect another project', async () => {
      seedProject(db)
      // Seed a second project. Reusing seedProject would clash on the
      // project name; create a minimal second project with no inventory so
      // /content/targets returns whatever the orchestrator produces.
      const otherId = crypto.randomUUID()
      const now = new Date().toISOString()
      db.insert(projects).values({
        id: otherId,
        name: 'other',
        displayName: 'Other',
        canonicalDomain: 'other.com',
        country: 'US',
        language: 'en',
        createdAt: now,
        updatedAt: now,
      }).run()

      const refs = async (): Promise<string[]> => (await app.inject({ method: 'GET', url: '/projects/example/content/targets' }))
        .json().targets.map((target: { targetRef: string }) => target.targetRef)
      const dismiss = (project: string, targetRef: string) => app.inject({
        method: 'POST', url: `/projects/${project}/content/dismissals`, payload: { targetRef },
      })
      const before = await refs()
      const ref = before[0]!

      // The same ref dismissed elsewhere hides nothing here, in the list or in the targets.
      expect((await dismiss('other', ref)).statusCode).toBeLessThan(300)
      expect((await app.inject({ method: 'GET', url: '/projects/example/content/dismissals' })).json().dismissals).toEqual([])
      expect(await refs()).toEqual(before)
      expect((await dismiss('example', ref)).statusCode).toBeLessThan(300)
      expect(await refs()).toEqual(before.filter(other => other !== ref))
    })
  })
})

// ─── Recommendation explanation routes ──────────────────────────────────────
//
// Separate `describe` because these routes require the explainer to be wired
// in via `app.register(contentRoutes, { explainContentRecommendation })`.
// The default registration above has no explainer (mirrors production with
// no LLM provider configured).

/** The test providers' public catalog; anything else must stay out of telemetry. */
const isPublicTelemetryModel = (provider: string, model: string): boolean =>
  (provider === 'claude' && model === 'claude-sonnet-4-6')
  || (provider === 'zai' && model === 'glm-5.3-flash')

describe('content recommendation explanation routes', () => {
  let app: ReturnType<typeof buildApp>['app']
  let db: ReturnType<typeof buildApp>['db']
  let outcomes: OutcomeTelemetryEvent[]
  /** Per-test mutable state so each test can swap the explainer behavior. */
  let mockState: {
    callCount: number
    lastInput: unknown
    response: {
      promptVersion: string
      provider: string
      model: string
      responseText: string
      costMillicents: number
    } | (() => never)
  }

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    outcomes = ctx.outcomes
    await app.register(contentRoutes, {
      isPublicTelemetryModel,
      explainContentRecommendation: async (input) => {
        mockState.callCount++
        mockState.lastInput = input
        if (typeof mockState.response === 'function') mockState.response()
        return mockState.response as Exclude<typeof mockState.response, () => never>
      },
    })
    await app.ready()
  })

  useSharedRouteFixture(() => ({ app, db }))

  beforeEach(() => {
    outcomes.length = 0
    mockState = {
      callCount: 0,
      lastInput: null,
      response: {
        promptVersion: 'v1',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        responseText: '- First reason\n- Action\n- Outcome',
        costMillicents: 42,
      },
    }
  })

  describe('GET /projects/:name/content/recommendations/:targetRef/analysis', () => {
    it('returns 404 when project does not exist', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/projects/missing/content/recommendations/tgt_x/analysis',
      })
      expect(res.statusCode).toBe(404)
    })
  })

  describe('POST /projects/:name/content/recommendations/:targetRef/analyze', () => {
    it('returns 404 when project does not exist', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/projects/missing/content/recommendations/tgt_x/analyze',
        headers: { 'content-type': 'application/json' },
        payload: '{}',
      })
      expect(res.statusCode).toBe(404)
    })

    it('returns 404 when targetRef does not match any current recommendation', async () => {
      seedProject(db)
      const res = await app.inject({
        method: 'POST',
        url: '/projects/example/content/recommendations/tgt_not_a_real_ref/analyze',
        headers: { 'content-type': 'application/json' },
        payload: '{}',
      })
      expect(res.statusCode).toBe(404)
      expect(mockState.callCount).toBe(0)
    })

    it('generates once, reuses the stored explanation and replaces it only on refresh', async () => {
      seedProject(db)
      const targets = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const target = contentTargetsResponseDtoSchema.parse(targets.json()).targets[0]!
      const path = `/projects/example/content/recommendations/${target.targetRef}`
      const read = () => app.inject({ method: 'GET', url: `${path}/analysis` })
      const analyze = (payload: { forceRefresh?: boolean }) => app.inject({ method: 'POST', url: `${path}/analyze`, payload })

      const miss = await read()
      expect(miss.statusCode).toBe(404)
      expect(miss.json().error.code).toBe('NOT_FOUND')
      expect(mockState.callCount).toBe(0)

      const first = await analyze({})
      expect(first.statusCode).toBe(200)
      const explanation = first.json()
      expect(explanation).toMatchObject({
        targetRef: target.targetRef, promptVersion: 'v1', provider: 'claude', model: 'claude-sonnet-4-6',
        responseText: '- First reason\n- Action\n- Outcome', costMillicents: 42,
      })
      expect(explanation.generatedAt).toBeTruthy()
      expect(mockState.lastInput).toMatchObject({
        projectName: 'example', canonicalDomain: 'example.com',
        recommendation: { targetRef: target.targetRef, query: target.query },
      })
      expect(mockState.callCount).toBe(1)

      const cached = await read()
      expect(cached.statusCode).toBe(200)
      expect(cached.json()).toEqual(explanation)
      const repeated = await analyze({})
      expect(repeated.statusCode).toBe(200)
      expect(repeated.json()).toEqual(explanation)
      expect(mockState.callCount).toBe(1)

      mockState.response = {
        promptVersion: 'v1', provider: 'gemini', model: 'gemini-2.5-flash',
        responseText: '- Refreshed reason', costMillicents: 7,
      }
      const refreshed = await analyze({ forceRefresh: true })
      expect(refreshed.statusCode).toBe(200)
      const replacement = refreshed.json()
      expect(replacement).toMatchObject({ targetRef: target.targetRef, ...mockState.response })
      expect((await read()).json()).toEqual(replacement)
      expect(mockState.callCount).toBe(2)
    })

    it('passes through provider + model overrides to the explainer', async () => {
      seedProject(db)
      const targetsRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef

      const res = await app.inject({
        method: 'POST',
        url: `/projects/example/content/recommendations/${targetRef}/analyze`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ provider: 'openai', model: 'gpt-5-mini' }),
      })
      expect(res.statusCode).toBe(200)
      const input = mockState.lastInput as { providerOverride?: string; modelOverride?: string }
      expect(input.providerOverride).toBe('openai')
      expect(input.modelOverride).toBe('gpt-5-mini')
    })

    it('rejects an invalid body shape with 400', async () => {
      seedProject(db)
      const targetsRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef

      const res = await app.inject({
        method: 'POST',
        url: `/projects/example/content/recommendations/${targetRef}/analyze`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ forceRefresh: 'yes' }),
      })
      expect(res.statusCode).toBe(400)
      expect(mockState.callCount).toBe(0)
    })
  })

  describe('analyze outcome telemetry', () => {
    const analyze = (targetRef: string, payload = '{}') => app.inject({
      method: 'POST',
      url: `/projects/example/content/recommendations/${targetRef}/analyze`,
      headers: { 'content-type': 'application/json' },
      payload,
    })

    it('reports a generated explanation with its model call and cost, and a cached one without', async () => {
      seedProject(db)
      const targetsRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef

      expect((await analyze(targetRef)).statusCode).toBe(200)
      expect((await analyze(targetRef)).statusCode).toBe(200)

      const base = { feature: 'content', operation: 'analyze', durationBucket: expect.any(String) }
      const model = { modelProvider: 'claude', model: 'claude-sonnet-4-6' }
      expect(featureOutcomes(outcomes)).toEqual([
        // 42 millicents is 420 micro-USD.
        { ...base, ...model, status: 'succeeded', counts: { targets: 1, modelCalls: 1, costMicros: 420 } },
        { ...base, ...model, status: 'succeeded', counts: { targets: 1 } },
      ])
    })

    it('reports a provider outside the sweep enum as modelProvider and omits unusable provider or model values', async () => {
      seedProject(db)
      const targetsRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef
      mockState.response = { promptVersion: 'v1', provider: 'zai', model: 'glm-5.3-flash', responseText: 'ok', costMillicents: 42 }

      expect((await analyze(targetRef)).statusCode).toBe(200)
      // An invalid provider cannot prove a model is public; a private fine-tune alias is rejected even when the provider is valid.
      mockState.response = { promptVersion: 'v1', provider: 'Bad Provider!', model: 'glm-5.3-flash', responseText: 'ok', costMillicents: 42 }
      expect((await analyze(targetRef, JSON.stringify({ forceRefresh: true }))).statusCode).toBe(200)
      mockState.response = { promptVersion: 'v1', provider: 'zai', model: 'ft:gpt-5:acme-corp:merger:abc', responseText: 'ok', costMillicents: 42 }
      expect((await analyze(targetRef, JSON.stringify({ forceRefresh: true }))).statusCode).toBe(200)
      mockState.response = { promptVersion: 'v1', provider: 'zai', model: 'https://bad.example/model', responseText: 'ok', costMillicents: 42 }
      expect((await analyze(targetRef, JSON.stringify({ forceRefresh: true }))).statusCode).toBe(200)
      mockState.response = { promptVersion: 'v1', provider: 'https://bad.example', model: 'https://bad.example/model', responseText: 'ok', costMillicents: 42 }
      expect((await analyze(targetRef, JSON.stringify({ forceRefresh: true }))).statusCode).toBe(200)

      const base = { feature: 'content', operation: 'analyze', durationBucket: expect.any(String), status: 'succeeded', counts: { targets: 1, modelCalls: 1, costMicros: 420 } }
      expect(featureOutcomes(outcomes)).toEqual([
        { ...base, modelProvider: 'zai', model: 'glm-5.3-flash' },
        { ...base },
        { ...base, modelProvider: 'zai' },
        { ...base, modelProvider: 'zai' },
        { ...base },
      ])
    })

    it('reports a failed LLM call by reason and error class, never its message', async () => {
      seedProject(db)
      const targetsRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef
      mockState.response = () => { throw Object.assign(new Error('429 from https://llm.example/v1 for key sk-secret'), { status: 429 }) }

      expect((await analyze(targetRef)).statusCode).toBe(429)
      expect(featureOutcomes(outcomes)).toEqual([{
        feature: 'content', operation: 'analyze', durationBucket: expect.any(String),
        status: 'failed', reasonCode: 'RATE_LIMITED', errorName: 'Error',
      }])
      expect(JSON.stringify(outcomes)).not.toMatch(/llm\.example|sk-secret/)
    })

    it('reports an unknown recommendation as not found', async () => {
      seedProject(db)
      expect((await analyze('tgt_not_a_real_ref')).statusCode).toBe(404)
      expect(featureOutcomes(outcomes)).toEqual([{
        feature: 'content', operation: 'analyze', durationBucket: expect.any(String),
        status: 'failed', reasonCode: 'NOT_FOUND', errorName: 'AppError',
      }])
    })
  })

  describe('without an explainer wired in', () => {
    let bareApp: ReturnType<typeof buildApp>['app']
    let bareDb: ReturnType<typeof buildApp>['db']
    let bareOutcomes: OutcomeTelemetryEvent[]

    beforeAll(async () => {
      const ctx = buildApp()
      bareApp = ctx.app
      bareDb = ctx.db
      bareOutcomes = ctx.outcomes
      // No `explainContentRecommendation` — production state when no LLM
      // provider is configured.
      await bareApp.register(contentRoutes)
      await bareApp.ready()
    })

    useSharedRouteFixture(() => ({ app: bareApp, db: bareDb }))
    beforeEach(() => { bareOutcomes.length = 0 })

    it('POST returns PROVIDER_ERROR when no explainer is wired', async () => {
      seedProject(bareDb)
      const targetsRes = await bareApp.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef
      const res = await bareApp.inject({
        method: 'POST',
        url: `/projects/example/content/recommendations/${targetRef}/analyze`,
        headers: { 'content-type': 'application/json' },
        payload: '{}',
      })
      expect(res.statusCode).toBe(502)
      expect(JSON.parse(res.payload).error.code).toBe('PROVIDER_ERROR')
      // No LLM provider is configured: a missing connection, not an upstream 5xx.
      expect(featureOutcomes(bareOutcomes)).toEqual([{
        feature: 'content', operation: 'analyze', durationBucket: expect.any(String),
        status: 'failed', reasonCode: 'NOT_CONNECTED', errorName: 'AppError',
      }])
    })

    it('GET still works as a cache-only read when no explainer is wired', async () => {
      seedProject(bareDb)
      const targetsRes = await bareApp.inject({ method: 'GET', url: '/projects/example/content/targets' })
      const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef
      const res = await bareApp.inject({
        method: 'GET',
        url: `/projects/example/content/recommendations/${targetRef}/analysis`,
      })
      // No prior write means 404 — but the route doesn't depend on the
      // explainer for read access.
      expect(res.statusCode).toBe(404)
    })
  })
})

// ─── Content brief routes (Feature B) ────────────────────────────────────────

describe('content brief routes', () => {
  let app: ReturnType<typeof buildApp>['app']
  let db: ReturnType<typeof buildApp>['db']
  let outcomes: OutcomeTelemetryEvent[]
  let briefState: { callCount: number; throwError: Error | null }

  const stubSynthesizer: SynthesizeContentBriefFn = async (input) => {
    briefState.callCount++
    if (briefState.throwError) throw briefState.throwError
    return {
      promptVersion: 'v1',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      brief: {
        targetQuery: input.recommendation.query,
        winnabilityClass: input.recommendation.winnabilityClass,
        angle: 'Differentiated first-party angle',
        whyWinnable: 'Cited surface is rivals, not aggregators.',
        schemaHookup: 'FAQPage + Product',
        controllableSurfaceRationale: 'Direct competitors cited — controllable.',
      },
      costMillicents: 88,
    }
  }

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    outcomes = ctx.outcomes
    await app.register(contentRoutes, {
      isPublicTelemetryModel,
      // Register both so the cache-isolation test can write an explanation too.
      explainContentRecommendation: async () => ({
        promptVersion: 'v1', provider: 'claude', model: 'claude-sonnet-4-6',
        responseText: '- prose explanation', costMillicents: 5,
      }),
      briefContentRecommendation: stubSynthesizer,
      briefPromptVersion: 'v1',
    })
    await app.ready()
  })

  useSharedRouteFixture(() => ({ app, db }))

  beforeEach(() => {
    outcomes.length = 0
    briefState = { callCount: 0, throwError: null }
  })

  function classify(projectId: string, domain: string, competitorType: string) {
    db.insert(domainClassifications).values({
      id: crypto.randomUUID(), projectId, domain, competitorType, hits: 5,
      sessionId: 'sess', updatedAt: new Date().toISOString(),
    }).run()
  }

  async function ownableTargetRef(query = 'best crm for saas'): Promise<string> {
    const res = await app.inject({ method: 'GET', url: '/projects/example/content/targets?winnability-class=ownable' })
    const targets = JSON.parse(res.payload).targets
    const target = targets.find((t: { query: string }) => t.query === query) ?? targets[0]
    expect(target).toBeDefined()
    return target.targetRef
  }

  it('synthesizes a structured brief for an ownable target', async () => {
    seedProject(db)
    const targetRef = await ownableTargetRef()
    const res = await app.inject({
      method: 'POST',
      url: `/projects/example/content/recommendations/${targetRef}/brief`,
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.targetRef).toBe(targetRef)
    expect(body.brief.angle).toBe('Differentiated first-party angle')
    expect(body.brief.winnabilityClass).toBe('ownable')
    expect(body.brief.schemaHookup).toBe('FAQPage + Product')
    expect(body.costMillicents).toBe(88)
    expect(briefState.callCount).toBe(1)
  })

  it('rejects a ceded target with 400 and never calls the synthesizer', async () => {
    const { projectId } = seedProject(db)
    classify(projectId, 'crm-directory.example', 'ota-aggregator')
    const cededRes = await app.inject({ method: 'GET', url: '/projects/example/content/targets?winnability-class=ceded' })
    const targetRef = JSON.parse(cededRes.payload).targets[0].targetRef

    const res = await app.inject({
      method: 'POST',
      url: `/projects/example/content/recommendations/${targetRef}/brief`,
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    })
    expect(res.statusCode).toBe(400)
    expect(JSON.parse(res.payload).error.code).toBe('VALIDATION_ERROR')
    expect(briefState.callCount).toBe(0)
    // The winnability gate refused it: a skip, not a failure.
    expect(featureOutcomes(outcomes)).toEqual([{
      feature: 'content', operation: 'brief', durationBucket: expect.any(String),
      status: 'skipped', reasonCode: 'GATE_REFUSED',
    }])
  })

  it('returns the cached brief on a second POST without forceRefresh', async () => {
    seedProject(db)
    const targetRef = await ownableTargetRef()
    const url = `/projects/example/content/recommendations/${targetRef}/brief`
    await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{}' })
    await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{}' })
    expect(briefState.callCount).toBe(1) // second call served from cache
    const base = { feature: 'content', operation: 'brief', durationBucket: expect.any(String) }
    const model = { modelProvider: 'claude', model: 'claude-sonnet-4-6' }
    expect(featureOutcomes(outcomes)).toEqual([
      { ...base, ...model, status: 'succeeded', counts: { briefs: 1, modelCalls: 1, costMicros: 880 } },
      { ...base, ...model, status: 'succeeded', counts: { briefs: 1 } },
    ])
  })

  it('re-synthesizes when forceRefresh is true', async () => {
    seedProject(db)
    const targetRef = await ownableTargetRef()
    const url = `/projects/example/content/recommendations/${targetRef}/brief`
    await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{}' })
    await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ forceRefresh: true }) })
    expect(briefState.callCount).toBe(2)
  })

  it('GET brief is a cache-only read: 404 before synthesis, the brief after', async () => {
    seedProject(db)
    const targetRef = await ownableTargetRef()
    const url = `/projects/example/content/recommendations/${targetRef}/brief`
    const before = await app.inject({ method: 'GET', url })
    expect(before.statusCode).toBe(404)
    await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{}' })
    const after = await app.inject({ method: 'GET', url })
    expect(after.statusCode).toBe(200)
    expect(JSON.parse(after.payload).brief.angle).toBe('Differentiated first-party angle')
  })

  it('GET brief revalidates the current recommendation before returning a cached row', async () => {
    const { projectId } = seedProject(db)
    const targetRef = await ownableTargetRef('best crm for saas')
    const url = `/projects/example/content/recommendations/${targetRef}/brief`

    const first = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{}' })
    expect(first.statusCode).toBe(200)
    classify(projectId, 'crm-directory.example', 'ota-aggregator')

    const after = await app.inject({ method: 'GET', url })
    expect(after.statusCode).toBe(400)
    expect(JSON.parse(after.payload).error.code).toBe('VALIDATION_ERROR')
    expect(briefState.callCount).toBe(1)
  })

  it('brief and explanation caches are isolated (dedicated tables, no bleed)', async () => {
    seedProject(db)
    const targetRef = await ownableTargetRef()
    // Write a brief and an explanation for the SAME (project, targetRef).
    await app.inject({ method: 'POST', url: `/projects/example/content/recommendations/${targetRef}/brief`, headers: { 'content-type': 'application/json' }, payload: '{}' })
    await app.inject({ method: 'POST', url: `/projects/example/content/recommendations/${targetRef}/analyze`, headers: { 'content-type': 'application/json' }, payload: '{}' })

    const briefRes = await app.inject({ method: 'GET', url: `/projects/example/content/recommendations/${targetRef}/brief` })
    const analysisRes = await app.inject({ method: 'GET', url: `/projects/example/content/recommendations/${targetRef}/analysis` })
    // GET brief returns the structured brief; GET analysis returns the prose —
    // never each other.
    expect(JSON.parse(briefRes.payload).brief).toBeDefined()
    expect(JSON.parse(briefRes.payload).responseText).toBeUndefined()
    expect(JSON.parse(analysisRes.payload).responseText).toBe('- prose explanation')
    expect(JSON.parse(analysisRes.payload).brief).toBeUndefined()
    // Both rows physically coexist.
    expect(db.select().from(recommendationBriefs).all()).toHaveLength(1)
    expect(db.select().from(recommendationExplanations).all()).toHaveLength(1)
  })

  it('404s when the targetRef matches no current recommendation', async () => {
    seedProject(db)
    const res = await app.inject({
      method: 'POST',
      url: '/projects/example/content/recommendations/tgt_not_real/brief',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    })
    expect(res.statusCode).toBe(404)
  })

  it('GET 404s when the targetRef matches no current recommendation', async () => {
    seedProject(db)
    const res = await app.inject({
      method: 'GET',
      url: '/projects/example/content/recommendations/tgt_not_real/brief',
    })
    expect(res.statusCode).toBe(404)
  })

  it('502s when no synthesizer is wired', async () => {
    const ctx = buildApp()
    await ctx.app.register(contentRoutes) // no briefContentRecommendation
    await ctx.app.ready()
    seedProject(ctx.db)
    const targetsRes = await ctx.app.inject({ method: 'GET', url: '/projects/example/content/targets' })
    const targetRef = JSON.parse(targetsRes.payload).targets[0].targetRef
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/projects/example/content/recommendations/${targetRef}/brief`,
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    })
    expect(res.statusCode).toBe(502)
    expect(JSON.parse(res.payload).error.code).toBe('PROVIDER_ERROR')
    await ctx.app.close()
    ctx.db.$client.close()
  })

  it('GET domain-classifications returns the project rows ranked by hits', async () => {
    const { projectId } = seedProject(db)
    classify(projectId, 'booking.com', 'ota-aggregator')
    db.insert(domainClassifications).values({
      id: crypto.randomUUID(), projectId, domain: 'rival.com', competitorType: 'direct-competitor',
      hits: 99, sessionId: 'sess', updatedAt: new Date().toISOString(),
    }).run()

    const res = await app.inject({ method: 'GET', url: '/projects/example/content/domain-classifications' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.classifications).toHaveLength(2)
    expect(body.classifications[0].domain).toBe('rival.com') // highest hits first
    expect(body.classifications[0].competitorType).toBe('direct-competitor')
  })
})

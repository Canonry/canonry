import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import Fastify from 'fastify'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  auditLog,
  apiKeys,
  competitors,
  domainClassifications,
  measurementPlans,
  measurementPlanDrafts,
  measurementPlanVersions,
  projects,
  queries,
  querySnapshots,
  runs,
  simpleMeasurementDefinitions,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  buildSimpleMeasurementDefinition,
  canonicalMeasurementPlanV2Json,
  canonicalSimpleMeasurementDefinitionJson,
  COMPETITOR_LANDSCAPE_COUNT_UNITS,
  competitorLandscapeResponseSchema,
  measurementPlanV2Schema,
} from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { selectLandscapePopulation } from '../src/competitor-landscape.js'
import { readVisibilityReport } from '../src/visibility-report.js'
import { buildMeasurementPlanV2Manifest } from '../src/measurement-report-adapter.js'

const NOW = '2026-08-20T12:00:00.000Z'

let db: DatabaseClient
let app: ReturnType<typeof Fastify>

beforeAll(async () => {
  db = createTestDatabase()
  db.insert(projects).values({
    id: 'project_northwind',
    name: 'northwind',
    displayName: 'Northwind',
    canonicalDomain: 'northwind.example',
    ownedDomains: ['shop.northwind.example'],
    country: 'US',
    language: 'en',
    providers: ['openai'],
    locations: [],
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
  db.insert(competitors).values({
    id: 'pinned_rival',
    projectId: 'project_northwind',
    domain: 'rival.example',
    provenance: 'manual',
    createdAt: NOW,
  }).run()
  db.insert(queries).values({
    id: 'market-query',
    projectId: 'project_northwind',
    query: 'homes near northwind',
    createdAt: NOW,
  }).run()
  db.insert(domainClassifications).values([
    {
      id: crypto.randomUUID(),
      projectId: 'project_northwind',
      domain: 'challenger.example',
      competitorType: 'direct-competitor',
      hits: 2,
      sessionId: null,
      updatedAt: NOW,
    },
    {
      id: crypto.randomUUID(),
      projectId: 'project_northwind',
      domain: 'guide.example',
      competitorType: 'editorial-media',
      hits: 1,
      sessionId: null,
      updatedAt: NOW,
    },
  ]).run()
  db.insert(runs).values([
    {
      id: 'run_normal',
      projectId: 'project_northwind',
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      location: null,
      createdAt: NOW,
    },
    {
      id: 'run_probe',
      projectId: 'project_northwind',
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'probe',
      location: null,
      createdAt: NOW,
    },
    {
      id: 'run_failed',
      projectId: 'project_northwind',
      kind: 'answer-visibility',
      status: 'failed',
      trigger: 'manual',
      location: null,
      createdAt: NOW,
    },
  ]).run()
  db.insert(querySnapshots).values([
    {
      id: 'snapshot_answer',
      runId: 'run_normal',
      queryId: null,
      provider: 'openai',
      citationState: 'not-cited',
      answerMentioned: true,
      answerText: 'Northwind, Rival, and Challenger are all relevant choices.',
      citedDomains: ['rival.example', 'challenger.example', 'guide.example'],
      citedUrls: ['https://guide.example/overview'],
      captureStatus: 'complete',
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    },
    {
      id: 'snapshot_source_only',
      runId: 'run_normal',
      queryId: null,
      provider: 'openai',
      citationState: 'not-cited',
      answerMentioned: null,
      answerText: null,
      citedDomains: ['rival.example'],
      citedUrls: null,
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    },
    {
      id: 'snapshot_probe',
      runId: 'run_probe',
      queryId: null,
      provider: 'openai',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Probe Rival',
      citedDomains: ['rival.example'],
      citedUrls: null,
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    },
    {
      id: 'snapshot_failed',
      runId: 'run_failed',
      queryId: null,
      provider: 'openai',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Failed Rival result',
      citedDomains: ['rival.example'],
      citedUrls: null,
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    },
  ]).run()

  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

useSharedRouteFixture(() => ({ app, db }))

describe('GET /projects/:name/analytics/competitors', () => {
  it('withholds competitive shares for a mention-conditioned answer selection, including every model group', async () => {
    db.delete(querySnapshots).run()
    db.update(queries).set({ query: 'best homes in the city' }).run()
    db.insert(querySnapshots).values(['Northwind and Rival are good.', 'Rival is good.'].map((answerText, index): typeof querySnapshots.$inferInsert => ({
      id: `conditioned-${index}`, runId: 'run_normal', queryId: 'market-query', queryText: 'best homes in the city',
      provider: 'openai', model: 'model-one', citationState: 'not-cited', answerMentioned: index === 0,
      answerText, citedDomains: ['rival.example'], citedUrls: ['https://rival.example/listing'],
      captureStatus: 'complete', createdAt: NOW,
    }))).run()
    const all = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&groupBy=model' })
    expect(all.statusCode).toBe(200)
    expect(all.json()).toMatchObject({ availability: 'measured', project: { mentionCount: 1, shareOfVoice: 33.333333 }, pinned: [{ mentionCount: 2, shareOfVoice: 66.666667 }] })
    const absent = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&answers=not-mentioned&groupBy=model' })
    expect(absent.statusCode).toBe(200)
    const body = absent.json()
    expect(body).toMatchObject({
      availability: 'not-measured', reason: 'answer-selection',
      answerSelection: { answers: 'not-mentioned', populationSize: 2, answerCount: 1, unknownMentionAnswers: 0 },
      project: { mentionCount: 0, shareOfVoice: null }, pinned: [{ mentionCount: 1, citationCount: 1, shareOfVoice: null }],
    })
    expect(body.modelComparison.groups).toHaveLength(1)
    expect(body.trend).toBeUndefined()
    expect(body.modelComparison.groups[0]).toMatchObject({
      availability: 'not-measured', reason: 'answer-selection', project: { shareOfVoice: null }, pinned: [{ shareOfVoice: null }],
    })
    expect(competitorLandscapeResponseSchema.safeParse(body).success).toBe(true)
  })

  it('filters Simple landscape evidence to captured answers that did not mention the project, keeping missing-text answers unknown', async () => {
    db.update(querySnapshots).set({ recommendedCompetitors: ['Co Named Rival'] }).where(eq(querySnapshots.id, 'snapshot_answer')).run()
    const stored = db.select().from(querySnapshots).where(eq(querySnapshots.id, 'snapshot_answer')).get()!
    db.insert(querySnapshots).values({
      ...stored, id: 'snapshot_unmentioned', answerMentioned: false,
      answerText: 'Rival is recommended.', recommendedCompetitors: ['Missed Rival', 'Missed Rival'],
      citedDomains: ['rival.example'], citedUrls: ['https://rival.example/listing'],
    }).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&answers=not-mentioned' })
    expect(response.statusCode).toBe(200)
    const body = competitorLandscapeResponseSchema.parse(response.json())
    expect(body.answerSelection).toEqual({ answers: 'not-mentioned', populationSize: 3, answerCount: 1, unknownMentionAnswers: 1 })
    expect(body.observedNames).toEqual([{ name: 'Missed Rival', answerCount: 1 }])
    expect(body.pinned[0]).toMatchObject({ domain: 'rival.example', mentionCount: 1, citationCount: 1 })
    expect(body.otherSources).toEqual([])
    expect(body.filters.answers).toBe('not-mentioned')
    const all = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&answers=all' })
    expect(all.statusCode).toBe(200)
    expect(all.json().observedNames).toEqual([{ name: 'Co Named Rival', answerCount: 1 }, { name: 'Missed Rival', answerCount: 1 }])
    expect(all.json().answerSelection).toBeUndefined()
  })
  it('withholds share of voice without a comparison set, including model groups', async () => {
    db.delete(competitors).run()
    db.delete(domainClassifications).run()
    db.update(querySnapshots).set({ queryText: 'best homes', queryId: null }).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&groupBy=model' })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.pinned).toEqual([])
    expect(body.observed).toEqual([])
    expect(body.project.mentionCount).toBe(1)
    expect(body.project.shareOfVoice).toBeNull()
    expect(body).toMatchObject({ basis: null, availability: 'not-measured', reason: 'no-competitors' })
    expect(body.modelComparison.groups[0].project.shareOfVoice).toBeNull()
  })

  it('returns probe-excluded stored answer and citation evidence with pinned rows first', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all',
    })

    expect(response.statusCode, response.body).toBe(200)
    const body = response.json()
    expect(competitorLandscapeResponseSchema.safeParse(body).success).toBe(true)
    expect(body).not.toHaveProperty('modelComparison')
    expect(body.filters).not.toHaveProperty('model')
    expect(body.filters).not.toHaveProperty('groupBy')
    expect(body).toMatchObject({
      window: 'all',
      scope: { kind: 'project' },
      evidence: {
        answeredResults: 1,
        sourceResults: 2,
        missingAnswerTextResults: 1,
        mentionCredits: 2,
        incompleteSourceResults: 1,
        excludedProbeResults: 1,
        excludedNonCompletedResults: 1,
      },
    })
    // Pooled read: the counts stand, the ratio is withheld.
    expect(body.project).toMatchObject({ domain: 'northwind.example', mentionCount: 1, shareOfVoice: null })
    expect(body.pinned).toEqual([expect.objectContaining({
      domain: 'rival.example',
      pinned: true,
      mentionCount: 1,
      shareOfVoice: null,
      citationCount: 2,
    })])
    expect(body.observed).toEqual([expect.objectContaining({
      domain: 'challenger.example',
      pinned: false,
      mentionCount: 1,
      shareOfVoice: null,
      citationCount: 1,
    })])
    expect(body.otherSources).toEqual([expect.objectContaining({
      domain: 'guide.example',
      surfaceClass: 'editorial-media',
      shareOfVoice: null,
      citationCount: 1,
    })])

    db.insert(auditLog).values({
      id: 'set-marker-query-class', projectId: 'project_northwind', actor: 'api', action: 'competitors.appended', entityType: 'competitor',
      diff: JSON.stringify({ added: ['marker.example'] }), createdAt: '2026-08-21T00:00:00.000Z',
    }).run()
    const allClass = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=all' })
    const nonBrand = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand' })
    expect(allClass.statusCode, allClass.body).toBe(200)
    expect(nonBrand.statusCode, nonBrand.body).toBe(200)
    expect(allClass.json().competitorSetChangedAt).toBe('2026-08-21T00:00:00.000Z')
    expect(nonBrand.json().competitorSetChangedAt).toBe('2026-08-21T00:00:00.000Z')
    // The server computes this against the exact filtered counted-run set.
    expect(allClass.json().competitorListRestated).toBe(true)
    // This fixture has no usable query text for the non-brand class, so its
    // exact counted population is empty and no restatement is claimed.
    expect(nonBrand.json().competitorListRestated).toBe(false)
    expect(allClass.json().evidence.excludedProbeResults).toBe(1)
    expect(nonBrand.json().evidence.excludedProbeResults).toBe(0)
  })

  it.each([null, '', ' \t '])('keeps an unavailable Simple question (%j) only in All, including model groups', async unavailableQuery => {
    db.insert(querySnapshots).values([
      { id: 'unavailable-query', queryText: unavailableQuery },
      { id: 'known-branded-query', queryText: 'Northwind options' },
      { id: 'known-non-brand-query', queryText: 'Housing options' },
    ].map(row => ({
      ...marketSnapshot(row.id, 'run_normal', null, 'Northwind and Rival.', 'rival.example'),
      queryId: null,
      queryText: row.queryText,
      model: 'query-class-model',
    }))).run()

    for (const [queryClass, expectedCount] of [['all', 3], ['branded', 1], ['non-brand', 1]] as const) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=query-class-model&groupBy=model&queryClass=${queryClass}`,
      })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json()).toMatchObject({
        evidence: { answeredResults: expectedCount },
        project: { mentionCount: expectedCount },
        modelComparison: {
          totalGroups: 1,
          groups: [{
            model: 'query-class-model',
            snapshotCount: expectedCount,
            evidence: { answeredResults: expectedCount },
          }],
        },
      })
    }
  })

  it.each(['', '&groupKey=regional', '&scope=all-markets'])('counts a short generated project pin label as a word (%s)', async scope => {
    db.insert(competitors).values(['car.com', 'www.car.com'].map((domain, index) => ({
      id: `short-domain-pin-${index}`,
      projectId: 'project_northwind',
      domain,
      provenance: 'manual',
      createdAt: NOW,
    }))).run()
    const plan = marketPlan('short-label-node', 'car.com', 'Car Services')
    plan.groups[0]!.competitors[0]!.aliases = []
    seedVersion('short_label_plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'short_label_plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'short_label_run', projectId: 'project_northwind', kind: 'answer-visibility',
      status: 'completed', trigger: 'manual', measurementPlanVersionId: 'short_label_plan', createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values({
      ...marketSnapshot('short_label_snapshot', 'short_label_run', 'short-label-node', 'Northwind helps you rent a car.', 'car.com'),
      // The Advanced class remains available through the frozen execution,
      // even when both legacy question text and the current query are absent.
      queryId: null,
      queryText: null,
      model: 'short-label-model',
    }).run()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=short-label-model&groupBy=model${scope}${scope ? '&queryClass=non-brand' : ''}`,
    })
    expect(response.statusCode, response.body).toBe(200)
    const body = competitorLandscapeResponseSchema.parse(response.json())
    const share = (value: number) => (scope ? value : null)
    // A tracked competitor's 3-letter label counts as a word: "rent a car".
    expect(body.project).toMatchObject({ mentionCount: 1, shareOfVoice: share(50) })
    expect(body.pinned.find(row => row.domain === 'car.com'))
      .toMatchObject({ mentionCount: 1, citationCount: 1, shareOfVoice: share(50) })
    expect(body.modelComparison!.groups[0]!.pinned.find(row => row.domain === 'car.com'))
      .toMatchObject({ mentionCount: 1, citationCount: 1, shareOfVoice: share(50) })
    expect(body.evidence.answeredResults).toBe(1)
  })

  it.each([
    // A domain-only pin counts its 3-letter label too; the stored identities stay distinct.
    { input: {}, label: 'car.com', aliases: [], mentions: 1 },
    { input: { label: 'CAR' }, label: 'CAR', aliases: ['CAR'], mentions: 1 },
    { input: { aliases: ['CAR'] }, label: 'car.com', aliases: ['CAR'], mentions: 1 },
  ])('keeps Advanced domain-only pins distinct from explicit brand names ($input)', async ({ input, label, aliases, mentions }) => {
    const plan = marketPlan('domain-pin-node', 'market-rival.example', 'Market Rival')
    seedVersion('domain_pin_plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'domain_pin_plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'domain_pin_run', projectId: 'project_northwind', kind: 'answer-visibility',
      status: 'completed', trigger: 'manual', measurementPlanVersionId: 'domain_pin_plan', createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values({
      ...marketSnapshot('domain_pin_snapshot', 'domain_pin_run', 'domain-pin-node', 'Northwind helps you rent a car.', 'car.com'),
      model: 'domain-pin-model',
    }).run()

    const pin = await app.inject({
      method: 'POST', url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'domain-only-pin' },
      payload: { expectedActiveRevision: 1, groupKey: 'regional', domain: 'car.com', ...input },
    })
    expect(pin.statusCode, pin.body).toBe(200)
    expect(pin.json().competitor).toMatchObject({ label, domain: 'car.com', aliases })
    // A later domain-only upsert must preserve an already-curated identity.
    const retained = await app.inject({
      method: 'POST', url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'retain-pin-identity' },
      payload: { expectedActiveRevision: 1, groupKey: 'regional', domain: 'car.com' },
    })
    expect(retained.statusCode, retained.body).toBe(200)
    expect(retained.json().competitor).toEqual(pin.json().competitor)

    for (const scope of ['groupKey=regional', 'scope=all-markets']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=domain-pin-model&groupBy=model&${scope}`,
      })
      expect(response.statusCode, response.body).toBe(200)
      const body = competitorLandscapeResponseSchema.parse(response.json())
      expect(body.pinned.find(row => row.domain === 'car.com')).toMatchObject({ mentionCount: mentions, citationCount: 1 })
      expect(body.modelComparison!.groups[0]!.pinned.find(row => row.domain === 'car.com')).toMatchObject({ mentionCount: mentions, citationCount: 1 })
      // A market scope is not a query class, so this pooled read still withholds it.
      expect(body.project.shareOfVoice).toBeNull()
    }
  })

  it('counts a tracked competitor\'s curated alias in an Advanced market once it is pinned by domain', async () => {
    db.insert(competitors).values({
      id: 'aliased-car-pin', projectId: 'project_northwind', domain: 'car.com', aliases: ['CAR'], provenance: 'manual', createdAt: NOW,
    }).run()
    const plan = marketPlan('aliased-pin-node', 'market-rival.example', 'Market Rival')
    seedVersion('aliased_pin_plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'aliased_pin_plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'aliased_pin_run', projectId: 'project_northwind', kind: 'answer-visibility',
      status: 'completed', trigger: 'manual', measurementPlanVersionId: 'aliased_pin_plan', createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values({
      ...marketSnapshot('aliased_pin_snapshot', 'aliased_pin_run', 'aliased-pin-node', 'Northwind and CAR both rent cars.', 'guide.example'),
      model: 'aliased-pin-model',
    }).run()

    const pin = await app.inject({
      method: 'POST', url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'aliased-domain-pin' },
      payload: { expectedActiveRevision: 1, groupKey: 'regional', domain: 'car.com' },
    })
    expect(pin.statusCode, pin.body).toBe(200)
    // The Simple identity (generated label + curated alias) carries over.
    expect(pin.json().competitor).toMatchObject({ label: 'car.com', domain: 'car.com', aliases: ['CAR'] })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=aliased-pin-model&groupKey=regional&queryClass=non-brand',
    })
    expect(response.statusCode, response.body).toBe(200)
    const body = competitorLandscapeResponseSchema.parse(response.json())
    expect(body.project).toMatchObject({ mentionCount: 1, shareOfVoice: 50 })
    expect(body.pinned.find(row => row.domain === 'car.com')).toMatchObject({ mentionCount: 1, citationCount: 0, shareOfVoice: 50 })
  })

  it('groups stored requested identities by provider with separate sample counts and raw served evidence', async () => {
    db.insert(querySnapshots).values([
      { ...marketSnapshot('shared_openai_1', 'run_normal', null, 'Rival.', 'rival.example'), model: 'shared', servedModel: 'shared-2026-01', answerMentioned: false },
      { ...marketSnapshot('shared_openai_2', 'run_normal', null, 'Rival.', 'rival.example'), model: 'shared', servedModel: 'shared-2026-02', answerMentioned: false },
      { ...marketSnapshot('shared_openai_3', 'run_normal', null, 'No brands.', 'guide.example'), model: ' shared ', servedModel: null, answerMentioned: false },
      { ...marketSnapshot('shared_gemini', 'run_normal', null, 'Northwind.', 'northwind.example'), provider: 'gemini', model: 'shared', servedModel: 'different-served-id' },
      { ...marketSnapshot('empty_requested', 'run_normal', null, 'Northwind.', 'northwind.example'), model: '  ', servedModel: 'reported-only-id' },
      { ...marketSnapshot('excluded_only', 'run_probe', null, 'Rival.', 'rival.example'), model: 'not-measured' },
    ]).run()
    db.update(querySnapshots).set({ model: 'shared' }).where(eq(querySnapshots.id, 'snapshot_probe')).run()
    db.update(querySnapshots).set({ model: 'shared' }).where(eq(querySnapshots.id, 'snapshot_failed')).run()
    db.update(projects).set({ providerModels: { openai: 'current-unmeasured-model' } }).where(eq(projects.id, 'project_northwind')).run()

    const aggregate = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all' })
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupBy=model' })
    expect(response.statusCode, response.body).toBe(200)
    const body = competitorLandscapeResponseSchema.parse(response.json())
    const { modelComparison, ...combined } = body
    const { groupBy: _groupBy, ...unchangedFilters } = combined.filters
    expect({ ...combined, filters: unchangedFilters }).toEqual(aggregate.json())
    expect(modelComparison).toMatchObject({ basis: 'requested-model', totalGroups: 3, truncated: false })
    expect(modelComparison!.groups.map(group => [group.provider, group.model])).toEqual([
      ['gemini', 'shared'], ['openai', null], ['openai', 'shared'],
    ])
    const [gemini, unknown, openai] = modelComparison!.groups
    expect(gemini).toMatchObject({
      snapshotCount: 1,
      servedModels: { status: 'known', model: 'different-served-id' },
      project: { mentionCount: 1, citationCount: 1, shareOfVoice: null },
      pinned: [{ domain: 'rival.example', mentionCount: 0, citationCount: 0, answeredResults: 1 }],
      evidence: { answeredResults: 1, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
    })
    expect(unknown).toMatchObject({
      snapshotCount: 3,
      servedModels: { status: 'mixed', models: ['reported-only-id'], includesUnknown: true },
      evidence: { answeredResults: 2, sourceResults: 3, missingAnswerTextResults: 1, incompleteSourceResults: 1 },
    })
    expect(openai).toMatchObject({
      snapshotCount: 3,
      servedModels: { status: 'mixed', models: ['shared-2026-01', 'shared-2026-02'], includesUnknown: true },
      project: { mentionCount: 0, citationCount: 0, shareOfVoice: null },
      pinned: [{ domain: 'rival.example', mentionCount: 2, citationCount: 2, answeredResults: 3, shareOfVoice: null }],
      evidence: { answeredResults: 3, excludedProbeResults: 1, excludedNonCompletedResults: 1 },
    })
    expect(modelComparison!.groups.reduce((sum, group) => sum + group.snapshotCount, 0)).toBe(7)
    expect(modelComparison!.groups.reduce((sum, group) => sum + group.evidence.answeredResults, 0)).toBe(body.evidence.answeredResults)
    expect(modelComparison!.groups.reduce((sum, group) => sum + group.evidence.mentionCredits, 0)).toBe(body.evidence.mentionCredits)
    for (const row of [body.project, ...body.pinned, ...body.observed, ...body.otherSources]) {
      const pieces = modelComparison!.groups.flatMap(group => [group.project, ...group.pinned, ...group.observed, ...group.otherSources])
        .filter(piece => piece.domain === row.domain)
      expect(pieces.reduce((sum, piece) => sum + piece.mentionCount, 0)).toBe(row.mentionCount)
      expect(pieces.reduce((sum, piece) => sum + piece.citationCount, 0)).toBe(row.citationCount)
    }
    const filtered = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=%20shared%20&groupBy=model',
    })
    expect(filtered.statusCode, filtered.body).toBe(200)
    expect(filtered.json()).toMatchObject({
      filters: { model: 'shared' },
      evidence: { answeredResults: 3, excludedProbeResults: 1, excludedNonCompletedResults: 1 },
      modelComparison: { totalGroups: 1, groups: [{ provider: 'openai', model: 'shared', snapshotCount: 3 }] },
    })

  })

  it('filters exact requested model before aggregate totals, exclusions, and optional groups', async () => {
    db.update(querySnapshots).set({ model: 'model-a', servedModel: 'model-b' }).where(eq(querySnapshots.id, 'snapshot_answer')).run()
    db.update(querySnapshots).set({ model: 'model-b', servedModel: 'model-a' }).where(eq(querySnapshots.id, 'snapshot_source_only')).run()
    db.update(querySnapshots).set({ model: 'model-b' }).where(eq(querySnapshots.id, 'snapshot_probe')).run()
    db.update(querySnapshots).set({ model: 'model-a' }).where(eq(querySnapshots.id, 'snapshot_failed')).run()
    db.insert(querySnapshots).values({
      ...marketSnapshot('other_provider_same_id', 'run_normal', null, 'Northwind.', 'northwind.example'),
      provider: 'gemini', model: 'model-a',
    }).run()

    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=model-a' })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({
      filters: { provider: 'openai', model: 'model-a' },
      evidence: { answeredResults: 1, sourceResults: 1, missingAnswerTextResults: 0, incompleteSourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 1 },
      pinned: [{ domain: 'rival.example', mentionCount: 1, citationCount: 1 }],
    })
    expect(response.json()).not.toHaveProperty('modelComparison')
    const empty = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=absent&groupBy=model' })
    expect(empty.statusCode, empty.body).toBe(200)
    expect(empty.json()).toMatchObject({
      evidence: { answeredResults: 0, sourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
      modelComparison: { basis: 'requested-model', totalGroups: 0, groups: [], truncated: false },
      pinned: [{ domain: 'rival.example', answeredResults: 0, shareOfVoice: null }],
    })
  })

  it('publishes share of voice only for a single query class, and keeps the counts either way', async () => {
    db.insert(querySnapshots).values([
      { id: 'sov-branded', queryText: 'Northwind options' },
      { id: 'sov-non-brand', queryText: 'Housing options' },
    ].map(row => ({
      ...marketSnapshot(row.id, 'run_normal', null, 'Northwind and Rival.', 'rival.example'),
      queryId: null,
      queryText: row.queryText,
      model: 'sov-model',
    }))).run()

    const read = async (query: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=sov-model&${query}`,
      })
      expect(response.statusCode, response.body).toBe(200)
      return competitorLandscapeResponseSchema.parse(response.json())
    }

    // One class behind the denominator: the project and its rival split it.
    for (const queryClass of ['branded', 'non-brand'] as const) {
      const scoped = await read(`queryClass=${queryClass}`)
      expect(scoped.evidence.answeredResults).toBe(1)
      expect(scoped.project).toMatchObject({ mentionCount: 1, shareOfVoice: 50 })
      expect(scoped.pinned[0]).toMatchObject({ domain: 'rival.example', mentionCount: 1, shareOfVoice: 50 })
      expect(scoped.trend?.points).toMatchObject([{ runId: 'run_normal', mentionCredits: 2 }])
    }

    // Both classes in one basket: the same counts, and no ratio over them.
    const pooled = await read('queryClass=all')
    expect(pooled.trend).toBeUndefined()
    expect(pooled.evidence).toMatchObject({ answeredResults: 2, mentionCredits: 4 })
    expect(pooled.project).toMatchObject({ mentionCount: 2, shareOfVoice: null })
    expect(pooled.pinned[0]).toMatchObject({ domain: 'rival.example', mentionCount: 2, shareOfVoice: null })

    // Omitting the filter is the same pooled reading, not a scoped one.
    expect((await read('groupBy=model')).project.shareOfVoice).toBeNull()
    expect((await read('runId=run_normal&queryClass=branded')).trend).toBeUndefined()
  })

  it('names the runs it pools and reads the latest sweep with runId=latest, or the runs named', async () => {
    const OLDER = '2026-08-10T12:00:00.000Z'
    db.insert(runs).values({
      id: 'run_older', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', location: null, createdAt: OLDER,
    }).run()
    db.insert(querySnapshots).values(
      marketSnapshot('snapshot_older', 'run_older', null, 'Northwind and Rival.', 'rival.example', OLDER),
    ).run()

    const read = async (query = '') => {
      const response = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all${query}` })
      expect(response.statusCode, response.body).toBe(200)
      return competitorLandscapeResponseSchema.parse(response.json())
    }

    const pooled = await read()
    // Probe and failed runs are excluded, so they are not pooled either.
    expect(pooled).toMatchObject({ runCount: 2, runIds: ['run_normal', 'run_older'], latestCheck: { createdAt: NOW, runIds: ['run_normal'] }, evidence: { answeredResults: 2 } })
    expect(pooled.countUnits).toEqual(COMPETITOR_LANDSCAPE_COUNT_UNITS)
    expect(pooled.countUnits?.distinctNames).toEqual(['observedNamesTotal'])

    const latest = await read('&runId=latest')
    expect(latest).toMatchObject({ runCount: 1, runIds: ['run_normal'], evidence: { answeredResults: 1 }, competitorListRestated: false })
    expect(latest.filters.runId).toBe('latest')
    expect((await read('&runId=run_older')).runIds).toEqual(['run_older'])
    // A check of several locations is one run each, so a read can name them all.
    expect(await read('&runId=run_older,%20run_normal,run_older')).toMatchObject({ runCount: 2, runIds: ['run_normal', 'run_older'], evidence: { answeredResults: 2 } })
    // One of them gone would read as a smaller check, so the read names it instead. So does another project's run, or an audit.
    db.insert(projects).values({
      id: 'project_other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example',
      country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values([
      { id: 'run_elsewhere', projectId: 'project_other', kind: 'answer-visibility' as const, status: 'completed' as const, createdAt: NOW },
      { id: 'run_audit', projectId: 'project_northwind', kind: 'site-audit' as const, status: 'completed' as const, createdAt: NOW },
    ]).run()
    for (const id of ['run_gone', 'run_elsewhere', 'run_audit']) {
      const gone = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&runId=run_older,${id}` })
      expect(gone.statusCode, gone.body).toBe(404)
      expect(gone.json().error).toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining(id) })
    }
    const nobody = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&runId=,' })
    expect(nobody.statusCode, nobody.body).toBe(400)
    expect(nobody.json().error).toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('resolves runId=latest to the run the measurement reads display on a v2 project', async () => {
    const plan = marketPlan('latest-node', 'plan-rival.example', 'Plan Rival')
    seedVersion('latest-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'latest-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    const plannedRun = (id: string, status: 'completed' | 'partial', createdAt: string) => ({
      id, projectId: 'project_northwind', kind: 'answer-visibility' as const, status, trigger: 'manual' as const,
      measurementPlanVersionId: 'latest-plan', measurementManifest: buildMeasurementPlanV2Manifest(plan), location: null, createdAt,
    })
    db.insert(runs).values([
      plannedRun('plan-older', 'completed', '2026-08-10T12:00:00.000Z'),
      plannedRun('plan-current', 'completed', NOW),
      // Newer, but partial: the measurement reads never display it, so neither does `latest`.
      plannedRun('plan-partial', 'partial', '2026-08-21T12:00:00.000Z'),
    ]).run()
    db.insert(querySnapshots).values([
      marketSnapshot('plan-older-answer', 'plan-older', 'latest-node', 'Northwind and Plan Rival.', 'plan-rival.example', '2026-08-10T12:00:00.000Z'),
      marketSnapshot('plan-current-answer', 'plan-current', 'latest-node', 'Northwind and Plan Rival.', 'plan-rival.example'),
      marketSnapshot('plan-partial-answer', 'plan-partial', 'latest-node', 'Northwind.', 'listings.example', '2026-08-21T12:00:00.000Z'),
    ]).run()

    const landscape = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?queryClass=non-brand&runId=latest',
    })
    expect(landscape.statusCode, landscape.body).toBe(200)
    expect(landscape.json()).toMatchObject({
      scope: { kind: 'all-markets' }, runCount: 1, runIds: ['plan-current'], evidence: { answeredResults: 1 },
    })

    const pooledLandscape = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?queryClass=non-brand',
    })
    // The planless fixture run has no frozen class, so it contributes no answer and is not pooled.
    // The newest check is the one its trend ends on, partial or not.
    expect(pooledLandscape.json()).toMatchObject({
      runCount: 3, runIds: ['plan-partial', 'plan-current', 'plan-older'],
      latestCheck: { createdAt: '2026-08-21T12:00:00.000Z', runIds: ['plan-partial'] }, trend: { points: [{}, {}, { runId: 'plan-partial' }] },
    })

    const sources = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/sources?queryClass=non-brand&runId=latest&includeByQuery=false',
    })
    expect(sources.statusCode, sources.body).toBe(200)
    expect(sources.json()).toMatchObject({
      runId: 'plan-current', runIds: ['plan-current'], runCount: 1, pooledAcrossRuns: false,
      answerTotal: 1, unclassifiedAnswers: 0, filters: { runId: 'latest', queryClassBasis: 'measurement-plan' },
    })
  })

  it.each([
    // The frozen branded query names the Property's alias, so the answer is
    // about it even though the engine asked which one was meant.
    { queryClass: 'branded' as const, unknownMentionAnswers: 0 },
    // The same words as a non-brand query use the name as a place: the answer
    // stays unresolved and is neither named nor selected as naming nobody.
    { queryClass: 'non-brand' as const, unknownMentionAnswers: 1 },
  ])('reads a clarifying answer on a $queryClass query that contains the Property\'s name before selecting answers that named nobody', async ({ queryClass, unknownMentionAnswers }) => {
    seedVersion('clarify-plan', 1, marketPlan('clarify-node', 'plan-rival.example', 'Plan Rival', queryClass))
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'clarify-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'clarify-run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed', trigger: 'manual',
      measurementPlanVersionId: 'clarify-plan', location: null, createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values(marketSnapshot(
      'clarify-answer', 'clarify-run', 'clarify-node', 'Which Northwind do you mean? Plan Rival is nearby.', 'plan-rival.example',
    )).run()

    const absent = await app.inject({
      method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?queryClass=${queryClass}&runId=clarify-run&answers=not-mentioned`,
    })
    expect(absent.statusCode, absent.body).toBe(200)
    expect(absent.json().answerSelection).toEqual({ answers: 'not-mentioned', populationSize: 1, answerCount: 0, unknownMentionAnswers })
  })

  it('refuses a class-scoped read it cannot classify instead of reporting an empty landscape', async () => {
    db.update(projects)
      .set({ displayName: '', canonicalDomain: '', ownedDomains: [] })
      .where(eq(projects.id, 'project_northwind'))
      .run()

    const scoped = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand' })
    expect(scoped.statusCode, scoped.body).toBe(400)
    expect(scoped.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('brand name or alias') })

    // The pooled reading is still honest without a brand, so it still answers.
    const pooled = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all' })
    expect(pooled.statusCode, pooled.body).toBe(200)

    for (const queryClass of ['', '&queryClass=all']) {
      const absent = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&answers=not-mentioned${queryClass}` })
      expect(absent.statusCode, absent.body).toBe(200)
      const body = absent.json()
      expect(body.answerSelection).toEqual({ answers: 'not-mentioned', populationSize: 2, answerCount: 0, unknownMentionAnswers: 2 })
      expect(body.pinned[0]).toMatchObject({ mentionCount: 0, citationCount: 0 })
      expect(body.otherSources).toEqual([])
    }
  })

  it.each(['model=model-a', 'provider=openai&model=', 'provider=openai&model=%20%20', 'groupBy=provider', 'groupBy=model&groupKey=regional&scope=all-markets'])(
    'rejects invalid model comparison filters: %s', async query => {
      const response = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&${query}` })
      expect(response.statusCode, response.body).toBe(400)
    },
  )

  it('caps model groups deterministically without truncating combined totals', async () => {
    db.insert(querySnapshots).values(Array.from({ length: 52 }, (_, index) => ({
      ...marketSnapshot(`model_cap_${index}`, 'run_normal', null, 'Rival.', 'rival.example'),
      model: `model-${String(51 - index).padStart(2, '0')}`,
    }))).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupBy=model' })
    expect(response.statusCode, response.body).toBe(200)
    const body = competitorLandscapeResponseSchema.parse(response.json())
    expect(body).toMatchObject({
      truncated: false,
      evidence: { answeredResults: 53 },
      modelComparison: { totalGroups: 53, truncated: true },
    })
    expect(body.modelComparison!.groups).toHaveLength(50)
    expect(body.modelComparison!.groups.map(group => group.model)).toEqual([
      null, ...Array.from({ length: 49 }, (_, index) => `model-${String(index).padStart(2, '0')}`),
    ])
    expect(body.modelComparison!.groups[1]).toMatchObject({
      servedModels: { status: 'unknown' }, snapshotCount: 1, pinned: [{ domain: 'rival.example' }],
    })
  })

  it('uses the run creation timestamp for rolling windows', async () => {
    const now = new Date().toISOString()
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
    db.insert(runs).values([
      {
        id: 'window_current_run',
        projectId: 'project_northwind',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        location: null,
        createdAt: now,
      },
      {
        id: 'window_old_run',
        projectId: 'project_northwind',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        location: null,
        createdAt: old,
      },
    ]).run()
    db.insert(querySnapshots).values([
      marketSnapshot('window_current_snapshot', 'window_current_run', null, 'Northwind and Rival.', 'rival.example', now),
      marketSnapshot('window_old_snapshot', 'window_old_run', null, 'Northwind and Rival.', 'rival.example', old),
    ]).run()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=7d',
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({
      window: '7d',
      evidence: { answeredResults: 1 },
      pinned: [expect.objectContaining({ domain: 'rival.example', mentionCount: 1 })],
    })
  })

  it('caps ranked observed and other source rows deterministically without dropping pins', async () => {
    const ranked = Array.from({ length: 101 }, (_, index) => String(index).padStart(3, '0'))
    db.insert(domainClassifications).values(ranked.map((index): typeof domainClassifications.$inferInsert => ({
      id: crypto.randomUUID(),
      projectId: 'project_northwind',
      domain: `ranked-${index}.example`,
      competitorType: 'direct-competitor',
      hits: 1,
      sessionId: null,
      updatedAt: NOW,
    }))).run()
    db.insert(querySnapshots).values(ranked.map(index => ({
      id: `ranked-source-${index}`,
      runId: 'run_normal',
      queryId: null,
      provider: 'openai',
      citationState: 'not-cited' as const,
      answerMentioned: null,
      answerText: null,
      citedDomains: [`ranked-${index}.example`, `source-${index}.example`],
      citedUrls: null,
      captureStatus: 'complete' as const,
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    }))).run()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all',
    })
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json()
    expect(body).toMatchObject({ truncated: true })
    expect(body.pinned.map((row: { domain: string }) => row.domain)).toEqual(['rival.example'])
    expect(body.observed).toHaveLength(100)
    expect(body.otherSources).toHaveLength(100)
    expect(body.observed.map((row: { domain: string }) => row.domain)).toEqual(
      [...body.observed.map((row: { domain: string }) => row.domain)].sort((a, b) => a.localeCompare(b)),
    )
    expect(body.otherSources.map((row: { domain: string }) => row.domain)).toEqual(
      [...body.otherSources.map((row: { domain: string }) => row.domain)].sort((a, b) => a.localeCompare(b)),
    )
    const grouped = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupBy=model',
    })
    const group = competitorLandscapeResponseSchema.parse(grouped.json()).modelComparison!.groups[0]!
    expect(group).toMatchObject({ model: null, truncated: true, snapshotCount: 103 })
    expect(group.observed).toHaveLength(100)
    expect(group.otherSources).toHaveLength(100)
    expect(group.pinned.map(row => row.domain)).toEqual(['rival.example'])
  })

  it('uses each run\'s frozen v2 market membership and supports an explicit all-markets aggregate', async () => {
    const historicalPlan = marketPlan('old-node', 'legacy-rival.example', 'Legacy Rival')
    const activePlan = marketPlan('current-node', 'current-rival.example', 'Current Rival')
    activePlan.groups.push({
      stableKey: 'southern',
      label: 'Southern',
      targetKeys: ['market-target'],
      competitors: [],
    })
    seedVersion('plan_v1', 1, historicalPlan)
    seedVersion('plan_v2', 2, activePlan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind',
      activeVersionId: 'plan_v2',
      createdAt: NOW,
      updatedAt: NOW,
    }).run()
    db.insert(runs).values([
      {
        id: 'market_old_run',
        projectId: 'project_northwind',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        measurementPlanVersionId: 'plan_v1',
        location: null,
        createdAt: '2026-08-10T12:00:00.000Z',
      },
      {
        id: 'market_current_run',
        projectId: 'project_northwind',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        measurementPlanVersionId: 'plan_v2',
        location: null,
        createdAt: NOW,
      },
    ]).run()
    db.insert(querySnapshots).values([
      marketSnapshot('market_old_snapshot', 'market_old_run', 'old-node', 'Northwind and Legacy Rival are alternatives.', 'legacy-rival.example'),
      marketSnapshot('market_current_snapshot', 'market_current_run', 'current-node', 'Northwind and Current Rival are alternatives.', 'current-rival.example'),
      marketSnapshot('market_out_of_scope', 'market_current_run', 'not-a-market-node', 'Northwind and Rival are alternatives.', 'rival.example'),
    ]).run()

    const regionalPopulation = selectLandscapePopulation({ db }, 'northwind', {
      window: 'all', groupKey: 'regional', queryClass: 'non-brand',
    }, { answerTextCap: 2 })
    expect(regionalPopulation.eligibleSnapshots.map(snapshot => snapshot.id).sort()).toEqual([
      'market_current_snapshot', 'market_old_snapshot',
    ])
    expect(regionalPopulation.eligibleSnapshots.every(snapshot => snapshot.answerText !== null)).toBe(true)
    expect(regionalPopulation.eligibleSnapshots.every(snapshot => snapshot.rawResponse === null)).toBe(true)

    const groupResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupKey=regional',
    })
    expect(groupResponse.statusCode, groupResponse.body).toBe(200)
    const group = groupResponse.json()
    expect(group).toMatchObject({
      scope: { kind: 'group', groupKey: 'regional' },
      filters: { scope: 'project', groupKey: 'regional' },
      evidence: { answeredResults: 2 },
      marketState: { activeRevision: 2, draft: null },
    })
    expect(group.pinned.map((row: { domain: string }) => row.domain)).toEqual([
      'current-rival.example',
      'rival.example',
    ])
    expect(group.observed).toEqual([expect.objectContaining({
      domain: 'legacy-rival.example',
      surfaceClass: 'direct-competitor',
      mentionCount: 1,
      citationCount: 1,
    })])
    expect(group.otherSources.some((row: { domain: string }) => row.domain === 'legacy-rival.example')).toBe(false)
    // Only the older plan has it, and its answers were searched for it. The one that named it named the project too.
    const legacy = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupKey=regional&namedInstead=legacy-rival.example' })
    expect(legacy.statusCode, legacy.body).toBe(200)
    expect(legacy.json().namedInstead).toEqual({ domain: 'legacy-rival.example', queries: [] })

    // A removed tracked-query row leaves its historic snapshot query_id NULL,
    // but the frozen execution still identifies its assigned class. The market reading
    // must retain that stored answer under its frozen non-brand scope.
    db.insert(querySnapshots).values({
      ...marketSnapshot(
        'market_orphaned_query_snapshot',
        'market_current_run',
        'current-node',
        'Northwind and Current Rival are alternatives.',
        'current-rival.example',
        NOW,
        null,
        'homes near northwind',
      ),
      provider: 'gemini',
    }).run()
    const nonBrandResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupKey=regional&queryClass=non-brand',
    })
    expect(nonBrandResponse.statusCode, nonBrandResponse.body).toBe(200)
    expect(nonBrandResponse.json()).toMatchObject({
      scope: { kind: 'group', groupKey: 'regional' },
      evidence: { answeredResults: 3 },
      trend: { truncated: false, points: [
        // "Rival" matches both answers. The retired pin remains outside the tracked frame.
        { runId: 'market_old_run', createdAt: '2026-08-10T12:00:00.000Z', comparableToPrevious: false, mentionCredits: 2, brands: [
          { domain: 'northwind.example', mentionCount: 1, shareOfVoice: 50 },
          { domain: 'current-rival.example', mentionCount: 0, shareOfVoice: 0 },
          { domain: 'rival.example', mentionCount: 1, shareOfVoice: 50 },
        ] },
        { runId: 'market_current_run', createdAt: NOW, comparableToPrevious: false, mentionCredits: 6, brands: [
          { domain: 'northwind.example', mentionCount: 2, shareOfVoice: 33.333333 },
          { domain: 'current-rival.example', mentionCount: 2, shareOfVoice: 33.333333 },
          { domain: 'rival.example', mentionCount: 2, shareOfVoice: 33.333333 },
        ] },
      ] },
    })

    const pinned = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'pin-legacy-rival' },
      payload: {
        expectedActiveRevision: 2,
        groupKey: 'regional',
        domain: 'legacy-rival.example',
        label: 'Legacy Rival',
      },
    })
    expect(pinned.statusCode, pinned.body).toBe(200)
    expect(pinned.json()).toMatchObject({
      draftCreated: true,
      groupKey: 'regional',
      competitor: { domain: 'legacy-rival.example', label: 'Legacy Rival' },
      published: { revision: 2, competitorsChanged: false },
    })
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'pin-legacy-rival' },
      payload: {
        expectedActiveRevision: 2,
        groupKey: 'regional',
        domain: 'legacy-rival.example',
        label: 'Legacy Rival',
      },
    })
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(pinned.json())
    expect(db.select().from(measurementPlanDrafts)
      .where(eq(measurementPlanDrafts.projectId, 'project_northwind')).all()).toHaveLength(1)
    const activeFrozen = JSON.parse(db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.id, 'plan_v2')).get()!.canonicalJson) as { groups: Array<{ competitors: Array<{ domain: string }> }> }
    expect(activeFrozen.groups[0]!.competitors.map(competitor => competitor.domain)).toEqual(['current-rival.example'])

    const rescanned = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupKey=regional&groupBy=model',
    })
    expect(rescanned.statusCode, rescanned.body).toBe(200)
    expect(rescanned.json()).toMatchObject({
      marketState: {
        activeRevision: 2,
        draft: { pendingCompetitorDomains: ['legacy-rival.example'] },
      },
    })
    expect(rescanned.json().pinned.map((row: { domain: string }) => row.domain)).toEqual([
      'legacy-rival.example',
      'current-rival.example',
      'rival.example',
    ])
    expect(rescanned.json().pinned.find((row: { domain: string }) => row.domain === 'legacy-rival.example'))
      .toMatchObject({ mentionCount: 1, citationCount: 1 })
    expect(rescanned.json().modelComparison.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({
        provider: 'openai', model: null,
        pinned: expect.arrayContaining([expect.objectContaining({ domain: 'legacy-rival.example', mentionCount: 1, citationCount: 1 })]),
      }),
      expect.objectContaining({
        provider: 'gemini', model: null,
        pinned: expect.arrayContaining([expect.objectContaining({ domain: 'legacy-rival.example', mentionCount: 0, citationCount: 0 })]),
      }),
    ]))

    const allMarketsResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&queryClass=non-brand',
    })
    expect(allMarketsResponse.statusCode, allMarketsResponse.body).toBe(200)
    expect(allMarketsResponse.json()).toMatchObject({
      scope: { kind: 'all-markets' },
      filters: { scope: 'all-markets', groupKey: null, queryClass: 'non-brand' },
      evidence: { answeredResults: 3 },
    })

    // A domain can be published in one market while still pending in another.
    // All-markets must compare draft membership per group, not against the
    // union of published competitors across every group.
    const crossMarketPin = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'pin-current-rival-southern' },
      payload: {
        expectedActiveRevision: 2,
        groupKey: 'southern',
        domain: 'current-rival.example',
      },
    })
    expect(crossMarketPin.statusCode, crossMarketPin.body).toBe(200)
    const allMarketsWithCrossMarketDraft = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets',
    })
    expect(allMarketsWithCrossMarketDraft.statusCode, allMarketsWithCrossMarketDraft.body).toBe(200)
    expect(allMarketsWithCrossMarketDraft.json().marketState.draft.pendingCompetitorDomains)
      .toEqual(['legacy-rival.example', 'current-rival.example'])

    const longDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(40)}.example`
    const longDomainPin = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'pin-long-valid-domain' },
      payload: {
        expectedActiveRevision: 2,
        groupKey: 'regional',
        domain: longDomain,
      },
    })
    expect(longDomainPin.statusCode, longDomainPin.body).toBe(200)
    expect(longDomainPin.json().competitor).toMatchObject({ domain: longDomain })
    expect(longDomainPin.json().competitor.stableKey).toHaveLength(128)

    const removedGroup = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/measurement-plan/draft/actions/remove-group',
      headers: { 'if-match': longDomainPin.json().etag, 'idempotency-key': 'remove-regional-group' },
      payload: { groupKey: 'regional' },
    })
    expect(removedGroup.statusCode, removedGroup.body).toBe(200)
    const missingGroupDraft = db.select().from(measurementPlanDrafts).get()!
    const rejectedPin = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/measurement-plan/draft/actions/pin-competitor',
      headers: { 'idempotency-key': 'do-not-restore-regional-group' },
      payload: {
        expectedActiveRevision: 2,
        groupKey: 'regional',
        domain: 'should-not-recreate.example',
      },
    })
    expect(rejectedPin.statusCode, rejectedPin.body).toBe(400)
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(missingGroupDraft)
  })

  it.each(['groupKey=regional', 'scope=all-markets'])('retains frozen competitor identities within each model group (%s)', async scope => {
    const historicalPlan = marketPlan('old-only-node', 'alphaco.example', 'AlphaCo')
    const activePlan = marketPlan('current-only-node', 'betaco.example', 'BetaCo')
    seedVersion('frozen_plan_v1', 1, historicalPlan)
    seedVersion('frozen_plan_v2', 2, activePlan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'frozen_plan_v2', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values([
      {
        id: 'frozen_old_run', projectId: 'project_northwind', kind: 'answer-visibility',
        status: 'completed', trigger: 'manual', measurementPlanVersionId: 'frozen_plan_v1',
        location: null, createdAt: '2026-08-10T12:00:00.000Z',
      },
      {
        id: 'frozen_current_run', projectId: 'project_northwind', kind: 'answer-visibility',
        status: 'completed', trigger: 'manual', measurementPlanVersionId: 'frozen_plan_v2',
        location: null, createdAt: NOW,
      },
    ]).run()
    db.insert(querySnapshots).values([
      { ...marketSnapshot('frozen_old_snapshot', 'frozen_old_run', 'old-only-node', 'Northwind and BetaCo.', 'betaco.example'), model: 'historical-model', servedModel: 'historical-served-id' },
      { ...marketSnapshot('frozen_current_snapshot', 'frozen_current_run', 'current-only-node', 'Northwind and AlphaCo.', 'alphaco.example'), model: 'current-model' },
      { ...marketSnapshot('frozen_out_of_scope', 'frozen_current_run', 'unrelated-node', 'Northwind and AlphaCo.', 'alphaco.example'), model: 'unrelated-model' },
    ]).run()

    const response = await app.inject({
      method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&${scope}&groupBy=model`,
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().pinned).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: 'betaco.example', mentionCount: 1 }),
    ]))
    expect(response.json().evidence.mentionCredits).toBe(3)
    expect(response.json().observed.find((row: { domain: string }) => row.domain === 'alphaco.example')?.mentionCount ?? 0).toBe(0)
    const modelComparison = competitorLandscapeResponseSchema.parse(response.json()).modelComparison!
    expect(modelComparison).toMatchObject({ totalGroups: 2, truncated: false })
    expect(modelComparison.groups.map(group => group.model)).toEqual(['current-model', 'historical-model'])
    expect(modelComparison.groups[0]).toMatchObject({
      snapshotCount: 1,
      servedModels: { status: 'unknown' },
      evidence: { answeredResults: 1, mentionCredits: 1 },
      observed: [],
      otherSources: [expect.objectContaining({ domain: 'alphaco.example', surfaceClass: 'unknown' })],
    })
    expect(modelComparison.groups[1]).toMatchObject({
      snapshotCount: 1,
      servedModels: { status: 'known', model: 'historical-served-id' },
      pinned: expect.arrayContaining([expect.objectContaining({ domain: 'betaco.example', mentionCount: 1 })]),
    })
    const filtered = await app.inject({
      method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&${scope}&provider=openai&model=historical-model&queryClass=non-brand&runId=frozen_old_run&groupBy=model`,
    })
    expect(filtered.statusCode, filtered.body).toBe(200)
    expect(filtered.json()).toMatchObject({
      evidence: { answeredResults: 1, mentionCredits: 2 },
      modelComparison: { totalGroups: 1, groups: [{ model: 'historical-model', snapshotCount: 1 }] },
    })
  })

  it('resolves sibling-host classification conflicts deterministically', async () => {
    db.insert(domainClassifications).values([
      {
        id: crypto.randomUUID(), projectId: 'project_northwind', domain: 'shop.contoso.com',
        competitorType: 'direct-competitor', hits: 1, sessionId: null, updatedAt: NOW,
      },
      {
        id: crypto.randomUUID(), projectId: 'project_northwind', domain: 'news.contoso.com',
        competitorType: 'editorial-media', hits: 1, sessionId: null, updatedAt: NOW,
      },
    ]).run()
    db.insert(querySnapshots).values({
      id: 'classified_subdomain_snapshot', runId: 'run_normal', queryId: null,
      provider: 'openai', citationState: 'not-cited', answerMentioned: null, answerText: null,
      citedDomains: ['shop.contoso.com'], citedUrls: null, captureStatus: 'complete',
      competitorOverlap: [], location: null, createdAt: NOW,
    }).run()

    const response = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all',
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().observed).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: 'contoso.com', surfaceClass: 'direct-competitor', citationCount: 1 }),
    ]))
  })

  it.each([
    { scope: 'groupKey=regional', queryId: 'market-query' },
    { scope: 'scope=all-markets', queryId: 'market-query' },
    { scope: 'groupKey=regional', queryId: null },
    { scope: 'scope=all-markets', queryId: null },
  ])('keeps same-query classes bound to their frozen Target execution context ($scope, queryId=$queryId)', async ({ scope, queryId }) => {
    const plan = marketPlan('branded-node', 'market-rival.example', 'Market Rival')
    plan.assignments[0]!.queryClass = 'branded'
    plan.executionNodes[0]!.context.models = { openai: 'branded-model' }
    plan.targets.push({ ...plan.targets[0]!, stableKey: 'other-target', label: 'Other Target' })
    plan.groups[0]!.targetKeys.push('other-target')
    plan.assignments.push({ targetKey: 'other-target', queryId: 'market-query', queryClass: 'non-brand', executionNodeKey: 'non-brand-node' })
    plan.executionNodes.push({
      ...plan.executionNodes[0]!, stableKey: 'non-brand-node',
      context: { providers: ['openai'], models: { openai: 'non-brand-model' }, location: null },
    })
    plan.usageEdges.push({ targetKey: 'other-target', queryId: 'market-query', executionNodeKey: 'non-brand-node' })
    seedVersion('class-context-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'class-context-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'class-context-run', projectId: 'project_northwind', kind: 'answer-visibility',
      status: 'completed', trigger: 'manual', measurementPlanVersionId: 'class-context-plan', location: null, createdAt: NOW,
    }).run()
    db.update(runs).set({ measurementPlanVersionId: 'class-context-plan' }).where(eq(runs.id, 'run_probe')).run()
    db.insert(querySnapshots).values([
      { ...marketSnapshot('class-context-branded', 'class-context-run', 'branded-node', 'Northwind and Rival.', 'rival.example', NOW, queryId), model: 'branded-model' },
      { ...marketSnapshot('class-context-non-brand', 'class-context-run', 'non-brand-node', 'Northwind and Challenger.', 'challenger.example', NOW, queryId), model: 'non-brand-model' },
      { ...marketSnapshot('class-context-probe', 'run_probe', 'non-brand-node', 'Northwind and Challenger.', 'challenger.example', NOW, queryId), model: 'non-brand-model' },
    ]).run()

    for (const [queryClass, model, excludedProbeResults] of [
      ['branded', 'branded-model', 0], ['non-brand', 'non-brand-model', 1],
    ] as const) {
      const response = await app.inject({
        method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&${scope}&queryClass=${queryClass}&groupBy=model`,
      })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json()).toMatchObject({
        evidence: { answeredResults: 1, excludedProbeResults },
        modelComparison: { totalGroups: 1, groups: [{ model, snapshotCount: 1, evidence: { answeredResults: 1, excludedProbeResults } }] },
      })
    }
  })

  it('unions aliases when one competitor domain appears in multiple markets', async () => {
    const plan = marketPlan('north-alias-node', 'parentco.com', 'AlphaCo')
    plan.targets.push({
      stableKey: 'south-target', label: 'South Target', aliases: ['Southwind'],
      urlMatchers: [{ kind: 'host', host: 'northwind.example' }], mentionNotApplicable: false, discoveryIdentity: null,
    })
    plan.groups.push({
      stableKey: 'southern', label: 'Southern', targetKeys: ['south-target'],
      competitors: [{ stableKey: 'parentco-south', label: 'BetaCo', domain: 'parentco.com', aliases: ['BetaCo'] }],
    })
    plan.groups[0]!.competitors.push({ stableKey: 'regional-only', label: 'RegionalName', domain: 'regionalonly.example', aliases: ['RegionalName'] })
    plan.querySnapshots.push({
      queryId: 'south-query', queryText: 'south homes',
      provenance: { source: 'manual', sourceId: null, capturedAt: NOW },
    })
    plan.assignments.push({
      targetKey: 'south-target', queryId: 'south-query', queryClass: 'non-brand', executionNodeKey: 'south-alias-node',
    })
    plan.executionNodes.push({
      stableKey: 'south-alias-node', queryId: 'south-query', queryText: 'south homes',
      context: { providers: ['openai'], models: {}, location: null }, expectedSnapshots: 1,
    })
    plan.usageEdges.push({ executionNodeKey: 'south-alias-node', targetKey: 'south-target', queryId: 'south-query' })
    seedVersion('multi_market_alias_plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'multi_market_alias_plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'multi_market_alias_run', projectId: 'project_northwind', kind: 'answer-visibility',
      status: 'completed', trigger: 'manual', measurementPlanVersionId: 'multi_market_alias_plan',
      location: null, createdAt: NOW,
    }).run()
    db.insert(queries).values({
      id: 'south-query', projectId: 'project_northwind', query: 'south homes', createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values([
      { ...marketSnapshot('north_alias', 'multi_market_alias_run', 'north-alias-node', 'Northwind and AlphaCo.', 'parentco.com'), model: 'north-model', location: 'North' },
      { ...marketSnapshot('south_alias', 'multi_market_alias_run', 'south-alias-node', 'Northwind and BetaCo. RegionalName.', 'parentco.com', NOW, 'south-query', 'south homes'), model: 'south-model', location: 'South', citedDomains: ['parentco.com', 'regionalonly.example'] },
    ]).run()

    const response = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets',
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().pinned).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: 'parentco.com', mentionCount: 2, citationCount: 2 }),
    ]))
    const suggestions = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all',
    })
    expect(suggestions.statusCode, suggestions.body).toBe(200)
    expect(suggestions.json()).toMatchObject({
      scope: { kind: 'all-markets' },
      filters: { queryClass: 'non-brand' },
      evidence: { answeredResults: 2, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
      runIds: ['multi_market_alias_run'],
      candidates: [expect.objectContaining({
        domain: 'parentco.com',
        tracked: true,
        status: 'tracked',
        namingAnswers: 2,
        citingAnswers: 2,
        bothAnswers: 2,
        pairedAnswers: 2,
        marketKeys: expect.arrayContaining(['regional', 'southern']),
        names: expect.arrayContaining([
          expect.objectContaining({ name: 'AlphaCo', answerCount: 1, pairedAnswers: 1 }),
          expect.objectContaining({ name: 'BetaCo', answerCount: 1, pairedAnswers: 1 }),
        ]),
      }), expect.objectContaining({ domain: 'regionalonly.example', tracked: true, namingAnswers: 1, citingAnswers: 1, names: [expect.objectContaining({ name: 'RegionalName', answerCount: 1 })] })],
    })
    const allLandscapeResponse = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&queryClass=all' })
    const allLandscapeBody = allLandscapeResponse.json()
    const allLandscapeRow = [...allLandscapeBody.pinned, ...allLandscapeBody.observed, ...allLandscapeBody.otherSources].find((row: { domain: string }) => row.domain === 'regionalonly.example')
    expect(allLandscapeRow).toMatchObject({ mentionCount: 1, citationCount: 1 })
    const allSuggestionResponse = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&queryClass=all' })
    expect(allSuggestionResponse.statusCode, allSuggestionResponse.body).toBe(200)
    const allSuggestionRow = allSuggestionResponse.json().candidates.find((row: { domain: string }) => row.domain === 'regionalonly.example')
    expect(allSuggestionResponse.json()).toMatchObject({ scope: { kind: 'all-markets' }, filters: { queryClass: 'all' } })
    expect(allSuggestionRow).toMatchObject({ namingAnswers: 1, citingAnswers: 1, names: [expect.objectContaining({ name: 'RegionalName', answerCount: 1 })] })
    const southLandscapeResponse = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupKey=southern&queryClass=all' })
    const southLandscapeBody = southLandscapeResponse.json()
    const southLandscapeRow = [...southLandscapeBody.pinned, ...southLandscapeBody.observed, ...southLandscapeBody.otherSources].find((row: { domain: string }) => row.domain === 'regionalonly.example')
    const southSuggestionResponse = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&groupKey=southern&queryClass=all' })
    const southSuggestionRow = southSuggestionResponse.json().candidates.find((row: { domain: string }) => row.domain === 'regionalonly.example')
    expect(southLandscapeRow).toMatchObject({ mentionCount: 0, citationCount: 1 })
    expect(southSuggestionRow).toMatchObject({ namingAnswers: 0, citingAnswers: 1 })

    db.update(querySnapshots).set({ answerText: 'Northwind and BetaCo. Regionalonly.' }).where(eq(querySnapshots.id, 'south_alias')).run()
    const bareAllLandscape = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&queryClass=all' })
    const bareAllLandscapeBody = bareAllLandscape.json()
    const bareAllLandscapeRow = [...bareAllLandscapeBody.pinned, ...bareAllLandscapeBody.observed, ...bareAllLandscapeBody.otherSources].find((row: { domain: string }) => row.domain === 'regionalonly.example')
    const bareAllSuggestion = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&queryClass=all' })
    const bareAllSuggestionRow = bareAllSuggestion.json().candidates.find((row: { domain: string }) => row.domain === 'regionalonly.example')
    const bareSouthLandscape = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupKey=southern&queryClass=all' })
    const bareSouthLandscapeBody = bareSouthLandscape.json()
    const bareSouthLandscapeRow = [...bareSouthLandscapeBody.pinned, ...bareSouthLandscapeBody.observed, ...bareSouthLandscapeBody.otherSources].find((row: { domain: string }) => row.domain === 'regionalonly.example')
    const bareSouthSuggestion = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&groupKey=southern&queryClass=all' })
    const bareSouthSuggestionRow = bareSouthSuggestion.json().candidates.find((row: { domain: string }) => row.domain === 'regionalonly.example')
    expect(bareAllLandscapeRow).toMatchObject({ mentionCount: 1, citationCount: 1 })
    expect(bareAllSuggestionRow).toMatchObject({ namingAnswers: 1, citingAnswers: 1, names: [expect.objectContaining({ name: 'Regionalonly', answerCount: 1 })] })
    expect(bareSouthLandscapeRow).toMatchObject({ mentionCount: 0, citationCount: 1 })
    expect(bareSouthSuggestionRow).toMatchObject({ namingAnswers: 0, citingAnswers: 1 })

    db.update(querySnapshots).set({ answerText: 'Northwind and AlphaCo. Regionalonly.' }).where(eq(querySnapshots.id, 'south_alias')).run()
    const crossMarketLandscape = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&queryClass=all' })
    const crossMarketParent = crossMarketLandscape.json().pinned.find((row: { domain: string }) => row.domain === 'parentco.com')
    const crossMarketSuggestion = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&queryClass=all' })
    const crossMarketCandidate = crossMarketSuggestion.json().candidates.find((row: { domain: string }) => row.domain === 'parentco.com')
    expect(crossMarketParent).toMatchObject({ mentionCount: 2, citationCount: 2 })
    expect(crossMarketCandidate).toMatchObject({ namingAnswers: 2, citingAnswers: 2, names: [
      expect.objectContaining({ name: 'AlphaCo', answerCount: 2 }),
    ] })

    // Where a competitor was named and the project was not, by the names the market in view counts.
    db.update(querySnapshots).set({ answerText: 'BetaCo and RegionalName.' }).where(eq(querySnapshots.id, 'south_alias')).run()
    const south = [{ query: 'south homes', providers: ['openai'] }]
    for (const [scope, domain, mentionCount, queries] of [
      ['scope=all-markets', 'parentco.com', 2, south], ['groupKey=southern', 'parentco.com', 1, south], ['groupKey=regional', 'parentco.com', 1, []],
      ['scope=all-markets', 'regionalonly.example', 1, south],
    ] as const) {
      const opened = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&${scope}&namedInstead=${domain}` })
      expect(opened.statusCode, opened.body).toBe(200)
      const body = competitorLandscapeResponseSchema.parse(opened.json())
      expect(body.namedInstead, `${scope} ${domain}`).toEqual({ domain, queries })
      expect([...body.pinned, ...body.observed, ...body.otherSources].find(row => row.domain === domain)?.mentionCount).toBe(mentionCount)
    }
    // Southern only sees it cited. Its name was never looked for there, so no list can say it was not named.
    const unread = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&groupKey=southern&namedInstead=regionalonly.example' })
    expect([unread.statusCode, unread.json().error?.code]).toEqual([404, 'NOT_FOUND'])
    db.update(querySnapshots).set({ answerText: 'Northwind and AlphaCo. Regionalonly.' }).where(eq(querySnapshots.id, 'south_alias')).run()

    const regionalSuggestions = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&groupKey=regional',
    })
    expect(regionalSuggestions.statusCode, regionalSuggestions.body).toBe(200)
    expect(regionalSuggestions.json()).toMatchObject({
      scope: { kind: 'group', groupKey: 'regional' },
      candidates: [expect.objectContaining({ domain: 'parentco.com', namingAnswers: 1, names: [expect.objectContaining({ name: 'AlphaCo', answerCount: 1 })] })],
    })
    const allClassSuggestions = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&queryClass=all',
    })
    expect(allClassSuggestions.statusCode, allClassSuggestions.body).toBe(200)
    expect(allClassSuggestions.json()).toMatchObject({ scope: { kind: 'all-markets' }, evidence: { answeredResults: 2 } })
    const marketSuggestions = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&groupKey=southern',
    })
    expect(marketSuggestions.statusCode, marketSuggestions.body).toBe(200)
    expect(marketSuggestions.json()).toMatchObject({ scope: { kind: 'group', groupKey: 'southern' }, evidence: { answeredResults: 1 } })
    const preview = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/northwind/competitor-changes/preview',
      payload: { change: 'add', competitors: ['preview-rival.example'] },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().impact).toMatchObject({ scope: 'all-markets', queryClass: 'non-brand', runCount: 1 })
    expect(preview.json().impact.restatesHistory).toBe(true)
    const grouped = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&groupBy=model',
    })
    const groups = competitorLandscapeResponseSchema.parse(grouped.json()).modelComparison!.groups
    expect(groups.map(group => [group.model, group.snapshotCount])).toEqual([['north-model', 1], ['south-model', 1]])
    for (const group of groups) {
      expect(group.pinned).toEqual(expect.arrayContaining([
        expect.objectContaining({ domain: 'parentco.com', mentionCount: 1, citationCount: 1 }),
      ]))
    }
    const selected = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&groupBy=model&provider=openai&model=south-model&location=South&queryClass=non-brand',
    })
    expect(selected.json()).toMatchObject({
      evidence: { answeredResults: 1 },
      modelComparison: { totalGroups: 1, groups: [{ model: 'south-model', snapshotCount: 1 }] },
    })
    db.update(projects).set({ displayName: '', canonicalDomain: '', aliases: [] }).where(eq(projects.id, 'project_northwind')).run()
    const frozenClassSuggestions = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all&queryClass=non-brand',
    })
    expect(frozenClassSuggestions.statusCode, frozenClassSuggestions.body).toBe(200)
    expect(frozenClassSuggestions.json()).toMatchObject({ scope: { kind: 'all-markets' }, filters: { queryClass: 'non-brand' }, evidence: { answeredResults: 2 } })

  })

  it('unions current pins with names frozen to the revision that measured the answer', async () => {
    const oldPlan = marketPlan('frozen-name-old-node', 'sharedbrand.example', 'AlphaCo')
    const currentPlan = marketPlan('frozen-name-current-node', 'sharedbrand.example', 'BetaCo')
    seedVersion('frozen_name_old', 1, oldPlan)
    seedVersion('frozen_name_current', 2, currentPlan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'frozen_name_current', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values([
      { id: 'frozen_name_old_run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: 'frozen_name_old', location: null, createdAt: '2026-08-10T12:00:00.000Z' },
      { id: 'frozen_name_current_run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: 'frozen_name_current', location: null, createdAt: NOW },
    ]).run()
    db.insert(querySnapshots).values([
      { ...marketSnapshot('frozen_name_old_answer', 'frozen_name_old_run', 'frozen-name-old-node', 'Northwind recommends AlphaCo.', 'sharedbrand.example', '2026-08-10T12:00:00.000Z') },
      { ...marketSnapshot('frozen_name_old_current_word', 'frozen_name_old_run', 'frozen-name-old-node', 'Northwind recommends BetaCo.', 'sharedbrand.example', '2026-08-10T12:00:00.000Z'), provider: 'anthropic' },
      { ...marketSnapshot('frozen_name_current_answer', 'frozen_name_current_run', 'frozen-name-current-node', 'Northwind recommends BetaCo.', 'sharedbrand.example') },
      { ...marketSnapshot('frozen_name_current_old_word', 'frozen_name_current_run', 'frozen-name-current-node', 'Northwind mentions AlphaCo.', 'sharedbrand.example'), provider: 'anthropic' },
    ]).run()

    const response = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/competitor-suggestions?window=all',
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({
      scope: { kind: 'all-markets' },
      candidates: [expect.objectContaining({
        domain: 'sharedbrand.example',
        tracked: true,
        namingAnswers: 3,
        citingAnswers: 4,
        names: expect.arrayContaining([
          expect.objectContaining({ name: 'AlphaCo', answerCount: 1 }),
          expect.objectContaining({ name: 'BetaCo', answerCount: 2 }),
        ]),
      })],
    })
    const frozenLandscape = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&scope=all-markets&queryClass=all',
    })
    const frozenLandscapeCandidate = frozenLandscape.json().pinned.find((row: { domain: string }) => row.domain === 'sharedbrand.example')
    expect(frozenLandscapeCandidate).toMatchObject({ mentionCount: 3, citationCount: 4 })
  })

  it('scopes classes to Target usages when two markets share one execution', async () => {
    const plan = marketPlan('shared-class-node', 'market-rival.example', 'Market Rival')
    plan.assignments[0]!.queryClass = 'branded'
    plan.targets.push({ ...plan.targets[0]!, stableKey: 'other-target', label: 'Other Target' })
    plan.groups.push({ stableKey: 'southern', label: 'Southern', targetKeys: ['other-target'], competitors: [] })
    plan.assignments.push({ targetKey: 'other-target', queryId: 'market-query', queryClass: 'non-brand', executionNodeKey: 'shared-class-node' })
    plan.usageEdges.push({ targetKey: 'other-target', queryId: 'market-query', executionNodeKey: 'shared-class-node' })
    seedVersion('shared-class-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'shared-class-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'shared-class-run', projectId: 'project_northwind', kind: 'answer-visibility',
      status: 'completed', trigger: 'manual', measurementPlanVersionId: 'shared-class-plan', location: null, createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values({
      ...marketSnapshot('shared-class-snapshot', 'shared-class-run', 'shared-class-node', 'Northwind and Rival.', 'rival.example'),
      model: 'shared-model',
    }).run()
    for (const [scope, queryClass, count] of [
      ['groupKey=regional', 'branded', 1], ['groupKey=regional', 'non-brand', 0],
      ['groupKey=southern', 'branded', 0], ['groupKey=southern', 'non-brand', 1],
      ['scope=all-markets', 'branded', 1], ['scope=all-markets', 'non-brand', 1], ['scope=all-markets', 'all', 1],
    ] as const) {
      const response = await app.inject({
        method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&${scope}&queryClass=${queryClass}&groupBy=model`,
      })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json()).toMatchObject({
        evidence: { answeredResults: count },
        modelComparison: { totalGroups: count, groups: count === 0 ? [] : [{ model: 'shared-model', snapshotCount: 1 }] },
      })
    }
  })

  it('allows scoped read-only keys in Simple and Advanced scopes without changing stored evidence', async () => {
    const plan = marketPlan('reader-node', 'market-rival.example', 'Market Rival')
    seedVersion('reader-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'reader-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.update(runs).set({ measurementPlanVersionId: 'reader-plan' }).where(eq(runs.id, 'run_normal')).run()
    db.update(querySnapshots).set({ model: 'reader-model', measurementExecutionId: 'reader-node' })
      .where(eq(querySnapshots.id, 'snapshot_answer')).run()
    db.insert(projects).values({
      id: 'project_foreign', name: 'foreign', displayName: 'Foreign', canonicalDomain: 'foreign.example',
      country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: NOW, updatedAt: NOW,
    }).run()
    const key = 'cnry_competitor_model_reader'
    db.insert(apiKeys).values({
      id: 'model-reader-key', name: 'Model reader', keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9),
      scopes: ['read'], projectId: 'project_northwind', createdAt: NOW,
    }).run()
    const writeKey = 'cnry_competitor_model_writer'
    db.insert(apiKeys).values({
      id: 'model-writer-key', name: 'Model writer', keyHash: hashApiKey(writeKey), keyPrefix: writeKey.slice(0, 9),
      scopes: ['write'], projectId: 'project_northwind', createdAt: NOW,
    }).run()
    const shared = app
    app = Fastify()
    onTestFinished(async () => {
      const secured = app
      app = shared
      await secured.close()
    })
    app.register(apiRoutes, { db })
    await app.ready()
    const before = {
      snapshots: db.select().from(querySnapshots).all(),
      competitors: db.select().from(competitors).all(),
      classifications: db.select().from(domainClassifications).all(),
      versions: db.select().from(measurementPlanVersions).all(),
      drafts: db.select().from(measurementPlanDrafts).all(),
    }
    const headers = { authorization: `Bearer ${key}` }
    for (const scope of ['', '&groupKey=regional', '&scope=all-markets']) {
      const response = await app.inject({
        method: 'GET', headers,
        url: `/api/v1/projects/northwind/analytics/competitors?window=all&provider=openai&model=reader-model&groupBy=model${scope}`,
      })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json()).toMatchObject({ modelComparison: { totalGroups: 1, groups: [{ model: 'reader-model', snapshotCount: 1 }] } })
    }
    const foreign = await app.inject({
      method: 'GET', headers, url: '/api/v1/projects/foreign/analytics/competitors?window=all&groupBy=model',
    })
    expect(foreign.statusCode, foreign.body).toBe(403)
    const previewWithReadKey = await app.inject({
      method: 'POST', headers,
      url: '/api/v1/projects/northwind/competitor-changes/preview',
      payload: { change: 'add', competitors: ['preview-rival.example'] },
    })
    expect(previewWithReadKey.statusCode, previewWithReadKey.body).toBe(403)
    const previewWithWriteKey = await app.inject({
      method: 'POST', headers: { authorization: `Bearer ${writeKey}` },
      url: '/api/v1/projects/northwind/competitor-changes/preview',
      payload: { change: 'add', competitors: ['preview-rival.example'] },
    })
    expect(previewWithWriteKey.statusCode, previewWithWriteKey.body).toBe(200)
    const previewForeign = await app.inject({
      method: 'POST', headers,
      url: '/api/v1/projects/foreign/competitor-changes/preview',
      payload: { change: 'add', competitors: ['preview-rival.example'] },
    })
    expect(previewForeign.statusCode, previewForeign.body).toBe(403)
    expect({
      snapshots: db.select().from(querySnapshots).all(),
      competitors: db.select().from(competitors).all(),
      classifications: db.select().from(domainClassifications).all(),
      versions: db.select().from(measurementPlanVersions).all(),
      drafts: db.select().from(measurementPlanDrafts).all(),
    }).toEqual(before)
  })

  it('caps observed answer-text names at the top 50 and reports the full count', async () => {
    // 60 distinct names; Name 00 and Name 01 each appear in 2 answers, the rest in 1.
    const names = Array.from({ length: 60 }, (_, index) => `Name ${String(index).padStart(2, '0')}`)
    db.insert(querySnapshots).values([
      ...names.map((name, index) => ({
        ...marketSnapshot(`observed-name-${index}`, 'run_normal', null, 'Northwind is one choice.', 'guide.example'),
        queryId: null,
        recommendedCompetitors: index === 0 ? [name, names[1]!] : [name],
      })),
      { ...marketSnapshot('observed-name-extra', 'run_normal', null, 'Northwind again.', 'guide.example'), queryId: null, recommendedCompetitors: [names[0]!] },
    ]).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&groupBy=model' })
    expect(response.statusCode, response.body).toBe(200)
    const body = competitorLandscapeResponseSchema.parse(response.json())
    expect(body.observedNames).toHaveLength(50)
    expect(body.observedNamesTotal).toBe(60)
    expect(body.observedNames!.slice(0, 2)).toEqual([
      { name: 'Name 00', answerCount: 2 },
      { name: 'Name 01', answerCount: 2 },
    ])
    for (const group of body.modelComparison!.groups) {
      expect(group.observedNames!.length).toBeLessThanOrEqual(50)
      expect(group.observedNamesTotal).toBeGreaterThanOrEqual(group.observedNames!.length)
    }
  })

  it('reads a class split on a v2 project from the plan (all-markets) unless a scope is explicit', async () => {
    // The plan assigns "homes near northwind" NON-BRAND; the text classifier
    // calls it branded because it names the brand. The plan must win.
    seedVersion('class-plan', 1, marketPlan('class-node', 'plan-rival.example', 'Plan Rival'))
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'class-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'class-run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', measurementPlanVersionId: 'class-plan', location: null, createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values(
      marketSnapshot('class-snapshot', 'class-run', 'class-node', 'Northwind and Plan Rival are alternatives.', 'plan-rival.example'),
    ).run()

    const defaulted = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand',
    })
    expect(defaulted.statusCode, defaulted.body).toBe(200)
    expect(defaulted.json()).toMatchObject({
      scope: { kind: 'all-markets' },
      filters: { scope: 'all-markets', groupKey: null, queryClass: 'non-brand' },
      evidence: { answeredResults: 1 },
      marketState: { activeRevision: 1 },
      trend: { points: [{ runId: 'class-run', mentionCredits: 3 }] },
    })

    const explicitProject = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&scope=project',
    })
    expect(explicitProject.statusCode, explicitProject.body).toBe(200)
    // Project scope keeps the text classifier: the plan's non-brand query reads as branded there.
    expect(explicitProject.json()).toMatchObject({ scope: { kind: 'project' }, evidence: { answeredResults: 0 } })

    const reclassified = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=branded&scope=project',
    })
    expect(reclassified.statusCode, reclassified.body).toBe(200)
    expect(reclassified.json()).toMatchObject({ availability: 'measured', runIds: ['class-run'], evidence: { mentionCredits: 2 } })
    expect(reclassified.json().trend).toBeUndefined()

    // A pooled read has no class to resolve, so it keeps the project scope.
    const pooled = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all' })
    expect(pooled.json()).toMatchObject({ scope: { kind: 'project' } })
  })

  it('splits analytics sources by the plan classes and counts the same answers as the landscape', async () => {
    const plan = marketPlan('sources-node', 'plan-rival.example', 'Plan Rival')
    plan.executionNodes[0]!.context.providers = ['openai', 'gemini']
    plan.executionNodes[0]!.expectedSnapshots = 2
    seedVersion('sources-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'sources-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'sources-run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', measurementPlanVersionId: 'sources-plan', measurementManifest: buildMeasurementPlanV2Manifest(plan), location: null, createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values([
      marketSnapshot('sources-openai', 'sources-run', 'sources-node', 'Northwind and Plan Rival.', 'plan-rival.example'),
      // Gemini: the stored list is resolved hosts, whatever the raw links were.
      { ...marketSnapshot('sources-gemini', 'sources-run', 'sources-node', 'Northwind.', 'listings.example'), provider: 'gemini', citedUrls: ['https://listings.example/unit'] },
    ]).run()

    const nonBrand = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/sources?queryClass=non-brand&runId=sources-run&includeByQuery=false',
    })
    expect(nonBrand.statusCode, nonBrand.body).toBe(200)
    const body = nonBrand.json()
    expect(body.filters).toEqual({ runId: 'sources-run', queryClass: 'non-brand', queryClassBasis: 'measurement-plan', includeByQuery: false, lastSweeps: null })
    expect(body).not.toHaveProperty('byQuery')
    expect(body.answerTotal).toBe(2)
    expect(body.unclassifiedAnswers).toBe(0)
    expect(Object.keys(body.byProvider).sort()).toEqual(['gemini', 'openai'])
    expect(body.ranked.entries.map((e: { domain: string }) => e.domain).sort()).toEqual(['listings.example', 'plan-rival.example'])

    // The text classifier would call this query branded; the plan says otherwise.
    const branded = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/sources?queryClass=branded&runId=sources-run',
    })
    expect(branded.json()).toMatchObject({ answerTotal: 0, ranked: { entries: [] } })

    // Across the window the fixture's planless run cannot be classified: it is
    // excluded and counted, never guessed into a class.
    const windowed = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/sources?queryClass=non-brand&includeByQuery=false',
    })
    expect(windowed.json()).toMatchObject({ answerTotal: 2, unclassifiedAnswers: 2, runCount: 2 })

    const landscape = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&runId=sources-run',
    })
    expect(landscape.json()).toMatchObject({ scope: { kind: 'all-markets' }, evidence: { answeredResults: 2, sourceResults: 2 } })
  })

  it('reads class splits on a valid v2 plan with no groups from its frozen assignments', async () => {
    // Groups are reporting-only membership. A plan that defines none still
    // measured its Properties, and every answer carries a frozen class.
    const plan = marketPlan('no-group-node', 'plan-rival.example', 'Plan Rival')
    plan.groups.splice(0)
    plan.executionNodes[0]!.context.providers = ['openai', 'gemini']
    plan.executionNodes[0]!.expectedSnapshots = 2
    seedVersion('no-group-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'no-group-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(runs).values({
      id: 'no-group-run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', measurementPlanVersionId: 'no-group-plan', measurementManifest: buildMeasurementPlanV2Manifest(plan), location: null, createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values([
      marketSnapshot('no-group-openai', 'no-group-run', 'no-group-node', 'Northwind and Plan Rival are alternatives.', 'plan-rival.example'),
      { ...marketSnapshot('no-group-gemini', 'no-group-run', 'no-group-node', 'Northwind.', 'listings.example'), provider: 'gemini' },
    ]).run()

    for (const scope of ['', '&scope=all-markets']) {
      const nonBrand = await app.inject({
        method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand${scope}`,
      })
      expect(nonBrand.statusCode, nonBrand.body).toBe(200)
      expect(nonBrand.json()).toMatchObject({
        scope: { kind: 'all-markets' },
        filters: { scope: 'all-markets', groupKey: null, queryClass: 'non-brand' },
        evidence: { answeredResults: 2, sourceResults: 2 },
        marketState: { activeRevision: 1, draft: null },
      })
      const branded = await app.inject({
        method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=branded${scope}`,
      })
      expect(branded.statusCode, branded.body).toBe(200)
      expect(branded.json()).toMatchObject({ evidence: { answeredResults: 0 } })
    }

    const sources = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/sources?queryClass=non-brand&runId=no-group-run&includeByQuery=false',
    })
    expect(sources.statusCode, sources.body).toBe(200)
    expect(sources.json()).toMatchObject({
      answerTotal: 2,
      unclassifiedAnswers: 0,
      filters: { queryClass: 'non-brand', queryClassBasis: 'measurement-plan' },
    })
    expect(sources.json().ranked.entries.map((entry: { domain: string }) => entry.domain).sort())
      .toEqual(['listings.example', 'plan-rival.example'])
  })

  it('includes ungrouped Properties in class-filtered reads while a market keeps its own', async () => {
    const plan = marketPlan('grouped-node', 'plan-rival.example', 'Plan Rival')
    // A second Property that no group holds, measured on its own question.
    plan.targets.push({ ...plan.targets[0]!, stableKey: 'ungrouped-target', label: 'Ungrouped Target' })
    plan.querySnapshots.push({
      queryId: 'second-query', queryText: 'apartments downtown',
      provenance: { source: 'manual', sourceId: null, capturedAt: NOW },
    })
    plan.executionNodes.push({
      stableKey: 'ungrouped-node', queryId: 'second-query', queryText: 'apartments downtown',
      context: { providers: ['openai'], models: {}, location: null }, expectedSnapshots: 1,
    })
    plan.assignments.push({ targetKey: 'ungrouped-target', queryId: 'second-query', queryClass: 'non-brand', executionNodeKey: 'ungrouped-node' })
    plan.usageEdges.push({ targetKey: 'ungrouped-target', queryId: 'second-query', executionNodeKey: 'ungrouped-node' })
    seedVersion('mixed-plan', 1, plan)
    db.insert(measurementPlans).values({
      projectId: 'project_northwind', activeVersionId: 'mixed-plan', createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(queries).values({ id: 'second-query', projectId: 'project_northwind', query: 'apartments downtown', createdAt: NOW }).run()
    db.insert(runs).values({
      id: 'mixed-run', projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed',
      trigger: 'manual', measurementPlanVersionId: 'mixed-plan', measurementManifest: buildMeasurementPlanV2Manifest(plan), location: null, createdAt: NOW,
    }).run()
    db.insert(querySnapshots).values([
      marketSnapshot('grouped-answer', 'mixed-run', 'grouped-node', 'Northwind and Plan Rival are alternatives.', 'plan-rival.example'),
      marketSnapshot('ungrouped-answer', 'mixed-run', 'ungrouped-node', 'Northwind.', 'listings.example', NOW, 'second-query', 'apartments downtown'),
    ]).run()

    const defaulted = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand',
    })
    expect(defaulted.statusCode, defaulted.body).toBe(200)
    expect(defaulted.json()).toMatchObject({ scope: { kind: 'all-markets' }, evidence: { answeredResults: 2, sourceResults: 2 } })
    // The market's frozen competitor is still pinned on the plan-wide read.
    expect(defaulted.json().pinned.map((row: { domain: string }) => row.domain)).toContain('plan-rival.example')

    // A market still reads only the Properties it holds.
    const market = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&groupKey=regional',
    })
    expect(market.statusCode, market.body).toBe(200)
    expect(market.json()).toMatchObject({ scope: { kind: 'group', groupKey: 'regional' }, evidence: { answeredResults: 1 } })

    const sources = await app.inject({
      method: 'GET', url: '/api/v1/projects/northwind/analytics/sources?queryClass=non-brand&runId=mixed-run&includeByQuery=false',
    })
    expect(sources.statusCode, sources.body).toBe(200)
    expect(sources.json()).toMatchObject({ answerTotal: 2, unclassifiedAnswers: 0 })
    expect(sources.json().ranked.entries.map((entry: { domain: string }) => entry.domain).sort())
      .toEqual(['listings.example', 'plan-rival.example'])
  })
})

describe('share of voice comparison policy', () => {
  const answer = 'Northwind, 1500 Arlington, 1500 Arlington Apartments, 1500arlington.com, Elmpark, Oakgrove, Zillow and Apartments.com.'
  const names = ['1500 Arlington', '1500 Arlington Apartments', '1500arlington.com', 'Elmpark', 'Oakgrove', 'Zillow', 'Apartments.com', 'Unknown name']
  function seed(texts = [answer, answer, answer]) {
    db.delete(competitors).run()
    db.delete(domainClassifications).run()
    db.delete(querySnapshots).run()
    db.update(queries).set({ query: 'best homes' }).run()
    db.insert(domainClassifications).values([
      ...['1500arlington.com', 'elmpark.example', 'oakgrove.example'].map(domain => ({ domain, competitorType: 'direct-competitor' as const })),
      ...['zillow.com', 'apartments.com'].map(domain => ({ domain, competitorType: 'ota-aggregator' as const })),
    ].map((row, i) => ({ ...row, id: `class_${i}`, projectId: 'project_northwind', hits: 3, updatedAt: NOW }))).run()
    db.insert(querySnapshots).values(texts.map((text, i) => ({
      ...marketSnapshot(`sov_${i}`, 'run_normal', null, text, 'northwind.example'),
      queryText: 'best homes', model: 'model-one', recommendedCompetitors: names,
    }))).run()
  }
  async function read(extra = '', queryClass = 'non-brand') {
    const response = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=${queryClass}${extra}` })
    expect(response.statusCode, response.body).toBe(200)
    expect(competitorLandscapeResponseSchema.safeParse(response.json()).success).toBe(true)
    return response.json()
  }
  it('caps whole checks after grouping same-time Simple locations and excluding spot checks', async () => {
    db.delete(querySnapshots).run()
    db.update(queries).set({ query: 'best homes' }).run()
    const checks = Array.from({ length: 51 }, (_, i) => ({
      id: `daily-${i}`, projectId: 'project_northwind', kind: 'answer-visibility', status: 'completed', trigger: 'manual',
      location: 'Portland', createdAt: new Date(Date.UTC(2026, 6, 1 + i, 12)).toISOString(),
    }))
    const rows = [...checks, { ...checks[50]!, id: 'daily-50-west', location: 'Seattle' },
      { ...checks[50]!, id: 'spot', queries: ['best homes'], createdAt: '2026-08-20T16:00:00.000Z' }]
    db.insert(runs).values(rows).run()
    db.insert(querySnapshots).values(rows.map(run => ({
      ...marketSnapshot(`answer-${run.id}`, run.id, null, run.location === 'Portland' ? 'Northwind.' : 'Rival and Northwind.',
        'rival.example', run.createdAt, 'market-query', 'best homes'),
      // The engine ignored Seattle, so the answer kept only what it was asked for.
      ...(run.location === 'Seattle' ? { location: null, requestedContext: { label: 'Seattle', city: 'Seattle', region: 'Washington', country: 'US' } } : { location: run.location }),
    }))).run()
    const body = competitorLandscapeResponseSchema.parse(await read())
    // The spot check started later, and it is no check of the project.
    expect(body.latestCheck).toEqual({ createdAt: checks[50]!.createdAt, runIds: ['daily-50-west', 'daily-50'] })
    expect((await read('&runId=daily-50-west,daily-50')).evidence.answeredResults).toBe(2)
    expect((await read('&runId=spot')).latestCheck).toEqual({ createdAt: '2026-08-20T16:00:00.000Z', runIds: ['spot'] })
    expect(await read('&location=seattle')).toMatchObject({ runIds: ['daily-50-west'], latestCheck: { runIds: ['daily-50-west'] }, evidence: { answeredResults: 1 } })
    expect(await read('&location=Portland')).toMatchObject({ runCount: 52, latestCheck: { runIds: ['daily-50'] } })
    expect(await read('&location=Boise')).toMatchObject({ runCount: 0, evidence: { answeredResults: 0 } })
    expect((await read('&location=Boise')).latestCheck).toBeUndefined()
    expect(body.runCount).toBe(53)
    expect(body.evidence.mentionCredits).toBe(54)
    expect(body.trend?.truncated).toBe(true)
    const points = body.trend!.points
    expect(points.map(p => p.createdAt)).toEqual(checks.slice(1).map(run => run.createdAt))
    expect(points.at(-1)).toMatchObject({
      runId: 'daily-50-west', runIds: ['daily-50-west', 'daily-50'], mentionCredits: 3,
      brands: [
        { domain: 'northwind.example', mentionCount: 2, shareOfVoice: 66.666667 },
        { domain: 'rival.example', mentionCount: 1, shareOfVoice: 33.333333 },
      ],
    })
  })
  it('keeps the 101st rival in a check’s mention denominator', async () => {
    db.delete(querySnapshots).run()
    db.update(queries).set({ query: 'best homes' }).run()
    const aliases = Array.from({ length: 100 }, (_, i) => `City Homes ${i}`)
    db.insert(competitors).values(aliases.map((alias, i) => ({
      id: `rival-${i}`, projectId: 'project_northwind', domain: `housing-${i}.example`, aliases: [alias], createdAt: NOW,
    }))).run()
    const prose = ['Northwind', 'Rival', ...aliases].join(', ')
    db.insert(querySnapshots).values(marketSnapshot('many', 'run_normal', null, prose, 'rival.example', NOW, 'market-query', 'best homes')).run()
    const body = competitorLandscapeResponseSchema.parse(await read())
    expect(body.pinned).toHaveLength(101)
    expect(body.evidence.mentionCredits).toBe(102)
    expect(body.trend?.truncated).toBe(true)
    const point = body.trend!.points[0]!
    expect(point.brands).toHaveLength(101)
    expect(point.mentionCredits).toBe(102)
    expect(point.brands[0]).toEqual({ domain: 'northwind.example', mentionCount: 1, citationCount: 0, shareOfVoice: 0.980392 })
  })
  it('breaks the line at an Advanced revision even with the same slots and model', async () => {
    seedVersion('first', 1, marketPlan('same-node', 'plan-rival.example', 'Plan Rival'))
    seedVersion('second', 2, marketPlan('same-node', 'new-rival.example', 'New Rival'))
    const projectId = 'project_northwind'
    db.insert(measurementPlans).values({ projectId, activeVersionId: 'second', createdAt: NOW, updatedAt: NOW }).run()
    const model = 'gpt-5-demo'
    for (const [i, version] of ['first', 'first', 'second'].entries()) {
      const id = `plan-run-${i}`
      const createdAt = `2026-08-${i + 10}T12:00:00.000Z`
      db.insert(runs).values({
        id, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt,
        measurementPlanVersionId: version,
        measurementExecutionIdentity: { schemaVersion: 1, providers: ['openai'], models: { openai: model }, checksum: 'f'.repeat(64) },
      }).run()
      db.insert(querySnapshots).values({
        ...marketSnapshot(`response-${i}`, id, 'same-node', 'Northwind and Rival.', 'rival.example', createdAt),
        model, servedModel: model,
      }).run()
    }
    const body = competitorLandscapeResponseSchema.parse(await read('&groupKey=regional'))
    expect(body.trend?.points.map(p => [p.runId, p.mentionCredits, p.comparableToPrevious])).toEqual([
      ['plan-run-0', 2, false], ['plan-run-1', 2, true], ['plan-run-2', 2, false],
    ])
  })
  it('uses the observed floor across checks and breaks at a changed served model or a gap in credits', async () => {
    // Each rival clears the three-answer floor only across checks.
    seed([answer, answer, answer, 'No recommendation.', 'Elmpark.'])
    const dates = [15, 16, 17, 18, 19].map(day => `2026-08-${day}T12:00:00.000Z`)
    dates.forEach((capturedAt, i) => {
      const runId = `check-${i}`
      const projectId = 'project_northwind'
      db.insert(runs).values({
        id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: capturedAt,
      }).run()
      const definition = buildSimpleMeasurementDefinition({
        capturedAt, country: 'US', language: 'en', location: null,
        identity: {
          displayName: 'Northwind', canonicalDomain: 'northwind.example', ownedDomains: ['shop.northwind.example'],
          aliases: i === 1 ? ['Northwind Homes', 'Northwind Realty'] : ['Northwind Realty', 'Northwind Homes'],
        },
        engines: [{ provider: 'openai', requestedModel: 'model-one' }], competitors: [],
        queries: [{ queryId: 'market-query', queryText: 'best homes', provenance: 'manual' }],
      })
      db.insert(simpleMeasurementDefinitions).values({
        runId, projectId, definition, capturedAt,
        checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'),
      }).run()
      db.update(querySnapshots).set({
        runId, createdAt: capturedAt, servedModel: i < 2 ? 'model-one-2026-06' : 'model-one-2026-08',
        answerMentioned: i < 3,
      }).where(eq(querySnapshots.id, `sov_${i}`)).run()
    })
    const body = competitorLandscapeResponseSchema.parse(await read())
    expect(body.evidence.mentionCredits).toBe(13)
    const points = body.trend!.points
    expect(points.map(p => [p.runId, p.createdAt, p.mentionCredits, p.comparableToPrevious])).toEqual([
      ['check-0', dates[0], 4, false], ['check-1', dates[1], 4, true], ['check-2', dates[2], 4, false],
      ['check-3', dates[3], 0, false], ['check-4', dates[4], 1, false],
    ])
    expect(points[1]!.brands).toEqual([
      { domain: 'northwind.example', mentionCount: 1, citationCount: 1, shareOfVoice: 25 },
      { domain: 'elmpark.example', mentionCount: 1, citationCount: 0, shareOfVoice: 25 },
      { domain: '1500arlington.com', mentionCount: 1, citationCount: 0, shareOfVoice: 25 },
      { domain: 'oakgrove.example', mentionCount: 1, citationCount: 0, shareOfVoice: 25 },
    ])
    expect(points[3]!.brands.map(row => row.shareOfVoice)).toEqual([null, null, null, null])
    expect(points[4]!.brands.map(row => row.shareOfVoice)).toEqual([0, 100, 0, 0])
  })
  it('counts each resolved observed identity once per answer and excludes platforms', async () => {
    seed()
    const body = await read()
    expect(body).toMatchObject({ basis: 'observed', availability: 'measured', reason: null, project: { mentionCount: 3, shareOfVoice: 25 }, evidence: { mentionCredits: 12 } })
    expect(body.comparison).toEqual([
      { domain: '1500arlington.com', mentions: 3 }, { domain: 'elmpark.example', mentions: 3 }, { domain: 'oakgrove.example', mentions: 3 },
    ])
    expect(body.observed.map((row: { shareOfVoice: number }) => row.shareOfVoice)).toEqual([25, 25, 25])
    expect(body.observedNames).toContainEqual({ name: 'Unknown name', answerCount: 3 })
    expect(body.observedNames).toContainEqual({ name: 'Apartments.com', answerCount: 3 })
    const stats = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/visibility-stats?shareOfVoice=1' })
    expect(stats.json().shareOfVoice).toMatchObject({ basis: 'observed', availability: 'measured', projectMentions: 3, competitorMentions: 9, competitorCount: 3, percent: 25 })
  })
  it('uses tracked competitors exclusively without dropping observed evidence', async () => {
    seed([answer + ' Rival.', answer + ' Rival.', answer + ' Rival.'])
    db.insert(competitors).values({ id: 'new-pin', projectId: 'project_northwind', domain: 'rival.example', provenance: 'manual', createdAt: NOW }).run()
    const body = await read()
    expect(body).toMatchObject({ basis: 'tracked', availability: 'measured', project: { mentionCount: 3, shareOfVoice: 50 }, evidence: { mentionCredits: 6 } })
    expect(body.comparison).toEqual([{ domain: 'rival.example', mentions: 3 }])
    expect(body.observed.map((row: { shareOfVoice: number | null }) => row.shareOfVoice)).toEqual([null, null, null])
    expect(body.pinned[0].shareOfVoice).toBe(50)
  })
  it.each([
    ['competitor count', ['Northwind and Elmpark.', 'Northwind and Elmpark.', 'Northwind and Elmpark.'], 6],
    ['answers per competitor', [answer, answer, 'Northwind, Elmpark and Oakgrove.'], 9],
  ])('withholds observed ratios below the %s floor', async (_case, texts, denominator) => {
    seed(texts)
    const body = await read()
    expect(body).toMatchObject({ basis: 'observed', availability: 'not-measured', reason: 'insufficient-observed', project: { mentionCount: 3, shareOfVoice: null }, evidence: { mentionCredits: denominator } })
    expect(body.trend).toBeUndefined()
  })
  it('prioritizes selecting a class over the empty comparison set', async () => {
    seed(['Northwind.'])
    db.delete(domainClassifications).run()
    const body = await read('', 'all')
    expect(body).toMatchObject({ basis: null, availability: 'not-measured', reason: 'select-query-class', project: { mentionCount: 1, shareOfVoice: null } })
  })
  it('never promotes unclassified names into a denominator', async () => {
    seed()
    db.delete(domainClassifications).run()
    const body = await read()
    expect(body).toMatchObject({ basis: null, availability: 'not-measured', reason: 'no-competitors', project: { mentionCount: 3, shareOfVoice: null }, evidence: { mentionCredits: 3 } })
    expect(body.observed).toEqual([])
    expect(body.observedNames).toHaveLength(8)
  })
  it('applies the floor separately to model groups', async () => {
    seed()
    db.update(querySnapshots).set({ model: 'model-two' }).where(eq(querySnapshots.id, 'sov_2')).run()
    const body = await read('&groupBy=model')
    expect(body.project.shareOfVoice).toBe(25)
    expect(body.modelComparison.groups.map((group: { availability: string; project: { shareOfVoice: number | null } }) => [group.availability, group.project.shareOfVoice])).toEqual([['not-measured', null], ['not-measured', null]])
  })
  it('keeps branded and non-brand answer floors and denominators separate', async () => {
    seed([answer, answer, answer, answer, answer])
    db.insert(queries).values({ id: 'branded-query', projectId: 'project_northwind', query: 'homes from Northwind', createdAt: NOW }).run()
    for (const id of ['sov_0', 'sov_1', 'sov_2']) db.update(querySnapshots).set({ queryId: 'branded-query', queryText: 'homes from Northwind' }).where(eq(querySnapshots.id, id)).run()
    const branded = await read('', 'branded')
    expect(branded).toMatchObject({ availability: 'measured', project: { mentionCount: 3, shareOfVoice: 25 }, evidence: { mentionCredits: 12 } })
    const nonBrand = await read()
    expect(nonBrand).toMatchObject({ availability: 'not-measured', reason: 'insufficient-observed', project: { mentionCount: 2, shareOfVoice: null }, evidence: { mentionCredits: 2 } })
  })
  it('distinguishes a measured zero from a configured zero denominator', async () => {
    seed(['Rival.', 'Rival.', 'Rival.'])
    // Saved before domains were kept in one form.
    db.insert(competitors).values({ id: 'zero-pin', projectId: 'project_northwind', domain: 'www.Rival.example', provenance: 'manual', createdAt: NOW }).run()
    // One answer listed no source. Another engine returns none at all, though its old row stored a domain from the prose.
    db.update(querySnapshots).set({ citedDomains: [] }).where(eq(querySnapshots.id, 'sov_1')).run()
    db.update(querySnapshots).set({ provider: 'local', citationState: 'cited' }).where(eq(querySnapshots.id, 'sov_2')).run()
    const measured = await read('&groupBy=model')
    expect(measured).toMatchObject({ basis: 'tracked', availability: 'measured', project: { mentionCount: 0, shareOfVoice: 0 }, evidence: { mentionCredits: 3 } })
    const base = { answeredResults: 3, sourceResults: 1, citationMeasuredResults: 2 }
    expect(measured).toMatchObject({ project: { citationCount: 1 }, evidence: base, trend: { points: [base] } })
    expect(measured.namedInstead).toBeUndefined()
    expect((await read('&namedInstead=https://www.Rival.example/')).namedInstead).toEqual({ domain: 'rival.example', queries: [{ query: 'best homes', providers: ['local', 'openai'] }] })
    // Nobody tracks these two, or gave a name for a domain. An empty list would say no answer named them.
    for (const unknown of ['stranger.example', 'Rival']) {
      const refused = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/analytics/competitors?window=all&queryClass=non-brand&namedInstead=${unknown}` })
      expect([refused.statusCode, refused.json().error?.code], unknown).toEqual([404, 'NOT_FOUND'])
    }
    // The saved answers are searched for a competitor found in sources too, so its empty list is a true one.
    expect((await read('&namedInstead=elmpark.example')).namedInstead).toEqual({ domain: 'elmpark.example', queries: [] })
    expect(measured.modelComparison.groups.map((group: { provider: string; evidence: object; project: { citationCount: number } }) => [group.provider, group.evidence, group.project.citationCount])).toEqual([
      ['local', expect.objectContaining({ answeredResults: 1, sourceResults: 0, citationMeasuredResults: 0 }), 0],
      ['openai', expect.objectContaining({ answeredResults: 2, sourceResults: 1, citationMeasuredResults: 2 }), 1],
    ])
    db.update(querySnapshots).set({ answerText: 'No named brands.' }).run()
    const empty = await read()
    expect(empty).toMatchObject({ basis: 'tracked', availability: 'not-measured', reason: 'no-mentions', project: { mentionCount: 0, shareOfVoice: null }, evidence: { mentionCredits: 0 } })
    // Without a trend, this is how a page finds the newest check.
    expect(empty.trend).toBeUndefined()
    expect(empty.latestCheck).toEqual({ createdAt: NOW, runIds: ['run_normal'] })
  })
  it.each(['&groupKey=regional', '&scope=all-markets'])('uses the observed fallback within the frozen Advanced scope (%s)', async (scope) => {
    seed()
    const plan = marketPlan('sov-node', 'temporary.example', 'Temporary')
    plan.groups[0]!.competitors = []
    plan.executionNodes[0]!.context.providers = ['openai', 'gemini', 'claude']
    plan.executionNodes[0]!.expectedSnapshots = 3
    seedVersion('sov-plan', 1, plan)
    db.insert(measurementPlans).values({ projectId: 'project_northwind', activeVersionId: 'sov-plan', createdAt: NOW, updatedAt: NOW }).run()
    db.update(runs).set({ measurementPlanVersionId: 'sov-plan', measurementManifest: buildMeasurementPlanV2Manifest(plan) }).where(eq(runs.id, 'run_normal')).run()
    db.update(queries).set({ query: 'homes near northwind' }).run()
    db.update(querySnapshots).set({ provider: 'gemini' }).where(eq(querySnapshots.id, 'sov_1')).run()
    db.update(querySnapshots).set({ provider: 'claude' }).where(eq(querySnapshots.id, 'sov_2')).run()
    db.update(querySnapshots).set({ queryText: 'homes near northwind', measurementExecutionId: 'sov-node' }).run()
    const body = await read(scope)
    expect(body).toMatchObject({ basis: 'observed', availability: 'measured', project: { mentionCount: 3, shareOfVoice: 25 }, evidence: { mentionCredits: 12 } })
    const stats = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/visibility-stats?shareOfVoice=1' })
    expect(stats.json().shareOfVoice).toMatchObject({ measurementScope: 'all-markets', queryClass: 'non-brand', projectMentions: 3, competitorMentions: 9, percent: 25, basis: 'observed' })
    expect(readVisibilityReport(db, { id: 'project_northwind', displayName: 'Northwind', canonicalDomain: 'northwind.example' }, {}).selection.availability.state).toBe('available')
  })
  it.each(['&groupKey=regional', '&scope=all-markets'])('preserves the frozen Advanced class and handles an empty set (%s)', async (scope) => {
    seed(['Northwind.'])
    db.delete(domainClassifications).run()
    const plan = marketPlan('sov-node', 'temporary.example', 'Temporary')
    plan.groups[0]!.competitors = []
    seedVersion('sov-plan', 1, plan)
    db.insert(measurementPlans).values({ projectId: 'project_northwind', activeVersionId: 'sov-plan', createdAt: NOW, updatedAt: NOW }).run()
    db.update(runs).set({ measurementPlanVersionId: 'sov-plan', measurementManifest: buildMeasurementPlanV2Manifest(plan) }).where(eq(runs.id, 'run_normal')).run()
    // Text is branded, but the frozen assignment explicitly says non-brand.
    db.update(queries).set({ query: 'homes near northwind' }).run()
    db.update(querySnapshots).set({ queryText: 'homes near northwind', measurementExecutionId: 'sov-node' }).run()
    const body = await read(scope)
    expect(body).toMatchObject({ availability: 'not-measured', reason: 'no-competitors', project: { mentionCount: 1, shareOfVoice: null } })
    const stats = await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/visibility-stats?shareOfVoice=1' })
    expect(stats.json().shareOfVoice).toMatchObject({ measurementScope: 'all-markets', queryClass: 'non-brand', projectMentions: 1, percent: null, reason: 'no-competitors' })
    expect(readVisibilityReport(db, { id: 'project_northwind', displayName: 'Northwind', canonicalDomain: 'northwind.example' }, {}).selection.availability.state).toBe('available')
  })
})

function seedVersion(id: string, revision: number, plan: ReturnType<typeof marketPlan>) {
  db.insert(measurementPlanVersions).values({
    id,
    projectId: 'project_northwind',
    revision,
    canonicalJson: canonicalMeasurementPlanV2Json(plan),
    checksum: `${String(revision).repeat(64)}`,
    schemaVersion: 2,
    compiledChecksum: plan.compiledChecksum,
    createdAt: NOW,
  }).run()
}

function marketPlan(nodeKey: string, competitorDomain: string, competitorLabel: string, queryClass: 'branded' | 'non-brand' = 'non-brand') {
  return measurementPlanV2Schema.parse({
    schemaVersion: 2,
    identities: {
      projectBrand: { canonicalHost: 'northwind.example', ownedHosts: ['northwind.example'], names: ['Northwind'] },
    },
    targets: [{
      stableKey: 'market-target',
      label: 'Market Target',
      aliases: ['Northwind'],
      urlMatchers: [{ kind: 'host', host: 'northwind.example' }],
      mentionNotApplicable: false,
      discoveryIdentity: null,
    }],
    groups: [{
      stableKey: 'regional',
      label: 'Regional',
      targetKeys: ['market-target'],
      competitors: [{ stableKey: competitorDomain.replace('.', '-'), label: competitorLabel, domain: competitorDomain, aliases: [competitorLabel] }],
    }],
    querySnapshots: [{
      queryId: 'market-query',
      queryText: 'homes near northwind',
      provenance: { source: 'manual', sourceId: null, capturedAt: NOW },
    }],
    assignments: [{ targetKey: 'market-target', queryId: 'market-query', queryClass, executionNodeKey: nodeKey }],
    executionNodes: [{
      stableKey: nodeKey,
      queryId: 'market-query',
      queryText: 'homes near northwind',
      context: { providers: ['openai'], models: {}, location: null },
      expectedSnapshots: 1,
    }],
    usageEdges: [{ executionNodeKey: nodeKey, targetKey: 'market-target', queryId: 'market-query' }],
    compiledChecksum: 'a'.repeat(64),
  })
}

function marketSnapshot(
  id: string,
  runId: string,
  measurementExecutionId: string | null,
  answerText: string,
  citedDomain: string,
  createdAt = NOW,
  queryId: string | null = 'market-query',
  queryText = 'homes near northwind',
) {
  return {
    id,
    runId,
    queryId,
    queryText,
    provider: 'openai',
    citationState: 'not-cited' as const,
    answerMentioned: true,
    answerText,
    citedDomains: [citedDomain],
    citedUrls: null,
    captureStatus: 'complete' as const,
    competitorOverlap: [],
    location: null,
    measurementExecutionId,
    createdAt,
  }
}

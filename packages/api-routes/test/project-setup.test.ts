import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  buildProviderRunError,
  buildSimpleMeasurementDefinition,
  canonicalMeasurementPlanJson,
  canonicalMeasurementPlanV2Json,
  compileMeasurementPlan,
  dailyLimitMessage,
  profileRouteFamily,
  PROVIDER_ACCOUNT_FAILURE_STREAK,
  PROVIDER_ACCOUNT_RETRY_HOURS,
  projectSetupDtoSchema,
  RunFillStatuses,
  RunKinds,
  RunStatuses,
  RunTriggers,
  serializeRunError,
  weeklyRecurrenceFrom,
  withSkippedProviders,
  type ProjectSetupDto,
  type RunDetailDto,
  type RunStatus,
  type ScheduleDto,
  type SiteAuditEffectiveRequest,
} from '@canonry/canonry-contracts'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  auditLog,
  measurementPlanDrafts,
  measurementPlans,
  measurementPlanVersions,
  projects,
  queries,
  querySnapshots,
  runFills,
  runs,
  schedules,
  siteAuditSnapshots,
  siteCrawlAttempts,
  siteCrawlSnapshots,
  siteCrawlRunRequests,
} from '@canonry/canonry-db'
import { apiRoutes, captureSimpleMeasurementDefinition } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { HARBOR_CONTEXT, measurementPlanV2Fixture, publishPlanV2 } from './measurement-plan-v2-fixture.js'

const AT = '2026-09-01T12:00:00.000Z'
/** `AT` plus whole minutes, so seeded runs order by creation. */
const at = (minute: number) => new Date(Date.parse(AT) + minute * 60_000).toISOString()

const AUTH = '[provider-openai] 401 Incorrect API key provided'
const GEMINI_BAD_KEY = `[provider-gemini] ${JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } })}`
const FIRST_SCAN_REQUEST: SiteAuditEffectiveRequest = {
  schemaVersion: 3, sitemapUrl: null, maxPages: 100, maxEdges: null, maxDepth: null,
  checkDeadLinks: false, includeGeo: false, includeAgentSkills: true,
}
const TRACKED = { total: 3, nonBrand: 2, branded: 1, unclassified: 0 }
const NOT_STARTED_SCAN = { state: 'not_started', runId: null, startedAt: null, finishedAt: null, progress: null, result: null, error: null, schedule: null, schedulePageLimit: null }
const READY_CHECK = {
  state: 'not_started', runId: null, runIds: [], startedAt: null, finishedAt: null, baselineRunId: null, mode: 'simple', blockedBy: null,
  engines: ['gemini', 'openai'], queries: TRACKED, progress: null, providerFailures: null, result: null, error: null, failedEngines: null, fillable: false, filling: false, schedule: null,
}

const FINISHED = new Set<RunStatus>([RunStatuses.completed, RunStatuses.partial, RunStatuses.failed, RunStatuses.cancelled])

async function harness(options: { skipAuth?: boolean } = {}) {
  const db = createTestDatabase()
  let available = ['openai', 'gemini']
  const app = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: options.skipAuth ?? true,
    getRunnableProviderNames: () => available,
    getEffectiveProviderModels: () => ({ openai: 'gpt-5', gemini: 'gemini-2.5-flash' }),
    // Like OpenRouter's models, this service's profiles share one account, which only its adapter says.
    providerAdapters: [{
      name: 'search-service', displayName: 'Search service', mode: 'api', modelConfigurable: false, defaultModel: '', knownModels: [],
      modelValidationPattern: /^$/, modelValidationHint: '', routes: profileRouteFamily('search-service', ['cited', 'results']),
    }],
  })
  await app.ready()
  db.insert(projects).values({
    id: 'northstar', name: 'northstar', displayName: 'Northstar', canonicalDomain: 'northstar.example',
    country: 'US', language: 'en', providers: ['openai', 'gemini'],
    locations: [HARBOR_CONTEXT], defaultLocation: HARBOR_CONTEXT.label, createdAt: AT, updatedAt: AT,
  }).run()
  db.insert(queries).values([
    { id: 'generic-a', projectId: 'northstar', query: 'best nearby service', createdAt: AT },
    { id: 'generic-b', projectId: 'northstar', query: 'find a local service', createdAt: AT },
    { id: 'branded', projectId: 'northstar', query: 'is Northstar reliable', createdAt: AT },
  ]).run()

  /** A run of one kind, created at `minute`; a finished one ends a minute later. */
  const seedRun = (kind: typeof RunKinds['site-audit'] | typeof RunKinds['answer-visibility']) =>
    (id: string, status: RunStatus, minute: number, extra: Partial<typeof runs.$inferInsert> = {}) => {
      db.insert(runs).values({
        id, projectId: 'northstar', kind, status, trigger: RunTriggers.manual, createdAt: at(minute),
        ...(status === RunStatuses.queued ? {} : { startedAt: at(minute) }),
        ...(FINISHED.has(status) ? { finishedAt: at(minute + 1) } : {}),
        ...extra,
      }).run()
    }
  /** One stored answer; whether it mentions Northstar comes from its text, as every reader decides it. */
  const answer = (runId: string, queryId: string, provider: string, cited: boolean, answerText: string) => {
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryId, provider, citationState: cited ? 'cited' : 'not-cited', answerText, createdAt: AT,
    }).run()
  }
  const scorecard = (runId: string, aggregateScore: number, pagesAudited: number) => {
    db.insert(siteAuditSnapshots).values({
      id: crypto.randomUUID(), projectId: 'northstar', runId, sitemapUrl: 'https://northstar.example/sitemap.xml',
      auditedAt: AT, aggregateScore, pagesDiscovered: 75, pagesAudited, createdAt: AT,
    }).run()
  }
  const read = async (name = 'northstar', headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url: `/api/v1/projects/${name}/setup`, headers })
  const setup = async (): Promise<ProjectSetupDto> => {
    const response = await read()
    expect(response.statusCode, response.body).toBe(200)
    // Strict: the response carries exactly the contract's fields.
    return projectSetupDtoSchema.parse(response.json())
  }
  return {
    app, db, read, setup, answer, scorecard,
    scan: seedRun(RunKinds['site-audit']),
    check: seedRun(RunKinds['answer-visibility']),
    setAvailable: (value: string[]) => { available = value },
  }
}

describe('GET /projects/:name/setup', () => {
  let shared: Awaited<ReturnType<typeof harness>>
  beforeAll(async () => { shared = await harness() })
  useSharedRouteFixture(() => shared)
  beforeEach(() => { shared.setAvailable(['openai', 'gemini']) })

  it('reads a project with no runs: both tracks not started, the check ready, the scan first, and nothing written', async () => {
    const { db, setup } = shared
    expect(await setup()).toEqual({
      project: { name: 'northstar', displayName: 'Northstar', canonicalDomain: 'northstar.example' },
      complete: false,
      firstResultAt: null,
      nextAction: 'run_agent_readiness',
      tracks: { agentReadiness: NOT_STARTED_SCAN, aiVisibility: READY_CHECK },
    })
    expect(db.select().from(runs).all()).toEqual([])
    expect(db.select().from(auditLog).all()).toEqual([])
  })

  it('reports a queued and a running scan by its latest crawl attempt and the page budget it was started with', async () => {
    const { db, setup, scan } = shared
    scan('scan', RunStatuses.queued, 0)
    db.insert(siteCrawlRunRequests).values({ runId: 'scan', projectId: 'northstar', identityKey: 'first-scan', effectiveOptions: FIRST_SCAN_REQUEST, createdAt: at(0) }).run()
    expect((await setup()).tracks.agentReadiness).toEqual({
      state: 'queued', runId: 'scan', startedAt: null, finishedAt: null,
      progress: { phase: 'queued', pagesFound: null, pagesChecked: 0, pageLimit: 100, linksFound: null, pagesFailed: null },
      result: null, error: null, schedule: null, schedulePageLimit: null,
    })

    db.update(runs).set({ status: RunStatuses.running, startedAt: at(1) }).where(eq(runs.id, 'scan')).run()
    db.insert(siteCrawlAttempts).values({ id: 'attempt-1', projectId: 'northstar', runId: 'scan', attemptNumber: 1, state: 'running', pagesDiscovered: 40, createdAt: at(1), updatedAt: at(1) }).run()
    expect((await setup()).tracks.agentReadiness.progress).toEqual({ phase: 'discovering', pagesFound: 40, pagesChecked: 0, pageLimit: 100, linksFound: 0, pagesFailed: 0 })

    // A retry is a newer attempt of the same run; its counters are the ones reported.
    db.insert(siteCrawlAttempts).values({
      id: 'attempt-2', projectId: 'northstar', runId: 'scan', attemptNumber: 2, state: 'running',
      pagesDiscovered: 75, pagesFetched: 10, pagesErrored: 1, edgesDiscovered: 414, createdAt: at(2), updatedAt: at(2),
    }).run()
    expect((await setup()).tracks.agentReadiness).toEqual({
      state: 'running', runId: 'scan', startedAt: at(1), finishedAt: null,
      progress: { phase: 'checking', pagesFound: 75, pagesChecked: 10, pageLimit: 100, linksFound: 414, pagesFailed: 1 },
      result: null, error: null, schedule: null, schedulePageLimit: null,
    })
  })

  it('reports a finished scan by its own scorecard, a scan that scored no page without a score, and a failed scan by its stored reason', async () => {
    const { db, setup, scan, scorecard } = shared
    scan('complete-scan', RunStatuses.completed, 0)
    scorecard('complete-scan', 72, 58)
    expect((await setup()).tracks.agentReadiness).toEqual({
      state: 'completed', runId: 'complete-scan', startedAt: at(0), finishedAt: at(1), progress: null, result: { score: 72, pagesScored: 58 }, error: null, schedule: null, schedulePageLimit: null,
    })

    // A partial crawl that stopped before scoring a page stores no scorecard: no score, never 0.
    scan('partial-scan', RunStatuses.partial, 10)
    expect((await setup()).tracks.agentReadiness).toEqual({
      state: 'partial', runId: 'partial-scan', startedAt: at(10), finishedAt: at(11), progress: null, result: { score: null, pagesScored: 0 }, error: null, schedule: null, schedulePageLimit: null,
    })

    db.insert(siteCrawlSnapshots).values({
      id: 'limited-snapshot', projectId: 'northstar', runId: 'partial-scan', rootUrl: 'https://example.test',
      termination: 'max-pages', createdAt: at(11), updatedAt: at(11),
    }).run()
    expect((await setup()).tracks.agentReadiness.termination).toBe('max-pages')

    const warning = 'No page was scored. The server returned HTTP 403.'
    scan('partial-blocked', RunStatuses.partial, 15, { error: warning })
    expect((await setup()).tracks.agentReadiness).toMatchObject({
      runId: 'partial-blocked', result: { score: null, pagesScored: 0 }, error: warning,
    })

    const duplicateWarning = 'Only duplicate URL versions were observed.'
    scan('duplicates', RunStatuses.completed, 17, { error: duplicateWarning })
    expect((await setup()).tracks.agentReadiness).toMatchObject({
      runId: 'duplicates', result: { score: null, pagesScored: 0 }, error: duplicateWarning,
    })

    scan('failed-scan', RunStatuses.failed, 20, { error: 'Sitemap fetch failed: HTTP 503' })
    expect((await setup()).tracks.agentReadiness).toEqual({
      state: 'failed', runId: 'failed-scan', startedAt: at(20), finishedAt: at(21), progress: null, result: null, error: 'Sitemap fetch failed: HTTP 503', schedule: null, schedulePageLimit: null,
    })

    scan('cancelled-scan', RunStatuses.cancelled, 30, { error: serializeRunError({ message: 'Cancelled by user' }) })
    expect((await setup()).tracks.agentReadiness).toEqual({
      state: 'cancelled', runId: 'cancelled-scan', startedAt: at(30), finishedAt: at(31), progress: null, result: null, error: null, schedule: null, schedulePageLimit: null,
    })
  })

  it('blocks the first check by the run preview\'s readiness: no engine, no queries, then an edited unpublished Advanced draft', async () => {
    const { db, setup, scan, setAvailable } = shared
    scan('scan', RunStatuses.completed, 0)

    setAvailable([])
    const noEngine = await setup()
    expect(noEngine.tracks.aiVisibility).toEqual({ ...READY_CHECK, blockedBy: 'no_engine', engines: [] })
    expect(noEngine.nextAction).toBe('connect_engine')

    setAvailable(['openai', 'gemini'])
    db.delete(queries).where(eq(queries.projectId, 'northstar')).run()
    const noQueries = await setup()
    expect(noQueries.tracks.aiVisibility).toEqual({
      ...READY_CHECK, blockedBy: 'no_queries', engines: [], queries: { total: 0, nonBrand: 0, branded: 0, unclassified: 0 },
    })
    expect(noQueries.nextAction).toBe('add_queries')

    // With neither, the engine comes first. The preview reports the missing
    // queries first, but nothing can run until an engine is connected.
    setAvailable([])
    const neither = await setup()
    expect({ blockedBy: neither.tracks.aiVisibility.blockedBy, nextAction: neither.nextAction })
      .toEqual({ blockedBy: 'no_engine', nextAction: 'connect_engine' })
    setAvailable(['openai', 'gemini'])

    // ETag version 2: an operator has edited the draft, so a manual check would measure an unpublished plan.
    db.insert(measurementPlanDrafts).values({
      id: 'draft', projectId: 'northstar', etagVersion: 2, createdBy: 'test', updatedBy: 'test', createdAt: AT, updatedAt: AT,
      authoringJson: JSON.stringify({ defaultContext: { providers: ['openai'], locations: [] }, targets: [], assignments: [], groups: [] }),
    }).run()
    const unpublished = await setup()
    expect(unpublished.tracks.aiVisibility).toEqual({
      ...READY_CHECK, mode: 'advanced', blockedBy: 'plan_unpublished', engines: [], queries: { total: 0, nonBrand: 0, branded: 0, unclassified: 0 },
    })
    expect(unpublished.nextAction).toBe('publish_plan')
  })

  it('sends a project whose engines all keep failing on their accounts to repair, after a cancelled check too', async () => {
    const { db, setup, scan } = shared
    db.update(projects).set({ providers: ['openai'] }).where(eq(projects.id, 'northstar')).run()
    scan('scan', RunStatuses.completed, 0)
    // The streak is recent: a held engine is called again only a day after its newest failure.
    const now = Date.now()
    for (let index = 0; index < PROVIDER_ACCOUNT_FAILURE_STREAK; index++) {
      db.insert(runs).values({
        id: `failed-${index}`, projectId: 'northstar', kind: RunKinds['answer-visibility'], status: RunStatuses.failed,
        trigger: RunTriggers.scheduled, error: serializeRunError(buildProviderRunError([['openai', AUTH]])),
        createdAt: new Date(now - (30 - index) * 60_000).toISOString(),
      }).run()
    }
    const cancelledAt = new Date(now - 60_000).toISOString()
    db.insert(runs).values({
      id: 'cancelled-check', projectId: 'northstar', kind: RunKinds['answer-visibility'], status: RunStatuses.cancelled,
      trigger: RunTriggers.manual, createdAt: cancelledAt, finishedAt: cancelledAt,
    }).run()
    const body = await setup()
    expect(body.tracks.aiVisibility).toEqual({
      ...READY_CHECK, state: 'cancelled', runId: 'cancelled-check', runIds: ['cancelled-check'], finishedAt: cancelledAt, blockedBy: 'engines_failing', engines: [],
    })
    expect(body.nextAction).toBe('repair_ai_visibility')
  })

  it('says until when the next check leaves out an engine whose account keeps failing, under any of its routes, and not once the project drops it or the hold ends', async () => {
    const { db, setup, check, setAvailable } = shared
    const [first, second] = ['search-service:cited', 'search-service:results']
    const use = (providers: string[]) => { db.update(projects).set({ providers }).where(eq(projects.id, 'northstar')).run() }
    setAvailable(['search-service', 'openai', 'gemini'])
    use([first, 'gemini'])
    const now = Date.now()
    const failure = serializeRunError(buildProviderRunError([[first, 'Request failed (HTTP 402): Insufficient credits']]))
    // Each check fails on the same account while Gemini answers. Only the last one makes it a streak.
    for (let index = 0; index < PROVIDER_ACCOUNT_FAILURE_STREAK; index++) {
      const finishedAt = new Date(now - (30 - index) * 60_000).toISOString()
      check(`check-${index}`, RunStatuses.partial, 0, { error: failure, createdAt: finishedAt, startedAt: finishedAt, finishedAt })
    }
    const held = async () => {
      const track = (await setup()).tracks.aiVisibility
      return { engines: track.engines, held: track.failedEngines?.map(engine => [engine.provider, engine.skipped, engine.heldUntil]) }
    }
    const until = new Date(now - (31 - PROVIDER_ACCOUNT_FAILURE_STREAK) * 60_000 + PROVIDER_ACCOUNT_RETRY_HOURS * 3_600_000).toISOString()
    expect(await held()).toEqual({ engines: ['gemini'], held: [[first, false, until]] })
    // Another route of the account that has no credit is left out with it. Another engine is not.
    use([second, 'gemini'])
    expect(await held()).toEqual({ engines: ['gemini'], held: [[first, false, until]] })
    use(['openai', 'gemini'])
    expect(await held()).toEqual({ engines: ['gemini', 'openai'], held: [[first, false, null]] })

    // The next check is the one a person starts, which asks the project's engines whatever its schedule asks.
    use([first, 'gemini'])
    db.insert(schedules).values({ id: 'daily', projectId: 'northstar', kind: RunKinds['answer-visibility'], cronExpr: '0 9 * * *', timezone: 'UTC', enabled: true, providers: ['gemini'], createdAt: AT, updatedAt: AT }).run()
    expect(await held()).toEqual({ engines: ['gemini'], held: [[first, false, until]] })
    // A later check skipped the engine. It is asked again once the hold ends, though the stored text still gives the old time.
    const skippedUntil = (retryAfter: string) => {
      const skippedProviders = { [first]: { code: 'PROVIDER_BILLING' as const, consecutiveRuns: PROVIDER_ACCOUNT_FAILURE_STREAK, since: AT, latestRunId: 'check-9', retryAfter } }
      return { skippedProviders, error: serializeRunError(withSkippedProviders({ providers: {} }, skippedProviders)) }
    }
    const later = new Date(now - 60_000).toISOString()
    check('later', RunStatuses.partial, 0, { ...skippedUntil(until), createdAt: later, startedAt: later, finishedAt: later })
    expect(await held()).toEqual({ engines: ['gemini'], held: [[first, true, until]] })
    db.update(runs).set(skippedUntil(later)).where(eq(runs.id, 'later')).run()
    expect(await held()).toEqual({ engines: ['gemini', first], held: [[first, true, null]] })
  })

  it('reports a running check by its saved answers against the answers it planned, its failing engines and the engines it calls', async () => {
    const { db, setup, scan, check, answer } = shared
    scan('scan', RunStatuses.completed, 0)
    check('check', RunStatuses.queued, 5)
    // Queued: nothing planned yet, and the engines are those a new check would call.
    expect((await setup()).tracks.aiVisibility).toEqual({ ...READY_CHECK, state: 'queued', runId: 'check', runIds: ['check'], progress: { answersSaved: 0, answersPlanned: null } })

    const failures = { gemini: { message: 'Gemini rate limit reached.', failedQueries: 1, stopped: false } }
    db.update(runs).set({
      status: RunStatuses.running, startedAt: at(6), plannedAnswers: 3, providerFailures: failures,
      skippedProviders: { openai: { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: AT, latestRunId: 'older', retryAfter: at(1440) } },
    }).where(eq(runs.id, 'check')).run()
    captureSimpleMeasurementDefinition(db, {
      projectId: 'northstar', runId: 'check',
      definition: buildSimpleMeasurementDefinition({
        capturedAt: at(6), identity: { displayName: 'Northstar', aliases: [], canonicalDomain: 'northstar.example', ownedDomains: [] },
        country: 'US', language: 'en', location: HARBOR_CONTEXT,
        engines: [{ provider: 'gemini', requestedModel: 'gemini-2.5-flash' }, { provider: 'openai', requestedModel: 'gpt-5' }],
        queries: [{ queryId: 'generic-a', queryText: 'best nearby service', provenance: null }],
      }),
    })
    answer('check', 'generic-a', 'gemini', true, 'Northstar is a top pick.')
    answer('check', 'generic-b', 'gemini', false, 'Try a local directory.')
    // The check calls gemini only: it skips openai, which its frozen roster lists.
    expect((await setup()).tracks.aiVisibility).toEqual({
      ...READY_CHECK, state: 'running', runId: 'check', runIds: ['check'], startedAt: at(6), engines: ['gemini'],
      progress: { answersSaved: 2, answersPlanned: 3 }, providerFailures: failures,
    })
  })

  it('reports a finished check with non-brand and branded counts on their own denominators, exactly as the run detail does', async () => {
    const { app, setup, check, answer } = shared
    check('check', RunStatuses.completed, 5)
    // generic-a: gemini cites and mentions, openai neither; generic-b: openai mentions only;
    // branded: both mention, gemini cites.
    answer('check', 'generic-a', 'gemini', true, 'Northstar is a top pick.')
    answer('check', 'generic-a', 'openai', false, 'Several services operate nearby.')
    answer('check', 'generic-b', 'openai', false, 'Northstar has local staff.')
    answer('check', 'generic-b', 'gemini', false, 'Search a local directory.')
    answer('check', 'branded', 'gemini', true, 'Northstar is reliable.')
    answer('check', 'branded', 'openai', false, 'Northstar gets good reviews.')
    const completed = await setup()
    expect(completed.tracks.aiVisibility).toEqual({
      ...READY_CHECK, state: 'completed', runId: 'check', runIds: ['check'], startedAt: at(5), finishedAt: at(6), baselineRunId: 'check',
      result: {
        answers: 6,
        engines: 2,
        queryCounts: { totalQueries: 3, citedQueries: 2, mentionedQueries: 3, citationNotMeasuredQueries: 0 },
        queryCountsByClass: {
          nonBrand: { totalQueries: 2, citedQueries: 1, mentionedQueries: 2, citationNotMeasuredQueries: 0 },
          branded: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
          unclassifiedQueries: 0,
        },
      },
    })
    const detail = (await app.inject({ method: 'GET', url: '/api/v1/runs/check' })).json<RunDetailDto>()
    expect({ queryCounts: detail.queryCounts, queryCountsByClass: detail.queryCountsByClass }).toEqual({
      queryCounts: completed.tracks.aiVisibility.result?.queryCounts,
      queryCountsByClass: completed.tracks.aiVisibility.result?.queryCountsByClass,
    })
  })

  it('reports a partial check by what it saved and which engines failed, and a failed check by its error as one line and engine by engine', async () => {
    const { db, setup, check, answer } = shared
    check('partial-check', RunStatuses.partial, 0, { error: serializeRunError(buildProviderRunError([['openai', AUTH]])) })
    answer('partial-check', 'generic-a', 'gemini', true, 'Northstar is a top pick.')
    expect((await setup()).tracks.aiVisibility).toEqual({
      ...READY_CHECK, state: 'partial', runId: 'partial-check', runIds: ['partial-check'], startedAt: at(0), finishedAt: at(1), baselineRunId: 'partial-check',
      result: {
        answers: 1,
        engines: 1,
        queryCounts: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
        queryCountsByClass: {
          nonBrand: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
          branded: { totalQueries: 0, citedQueries: 0, mentionedQueries: 0, citationNotMeasuredQueries: 0 },
          unclassifiedQueries: 0,
        },
      },
      // The answers it saved do not hide the engine that gave none.
      failedEngines: [{ provider: 'openai', code: 'PROVIDER_AUTH', message: '401 Incorrect API key provided', skipped: false, answers: 0, modelChosenIn: 'connection', heldUntil: null }],
    })
    // An engine is listed after its first failed query, so the read also says how many others it answered.
    answer('partial-check', 'generic-a', 'openai', false, 'Try a local directory.')
    answer('partial-check', 'generic-b', 'openai', false, 'Compare a few services.')
    expect((await setup()).tracks.aiVisibility.failedEngines?.map(engine => engine.answers)).toEqual([2])

    check('failed-check', RunStatuses.failed, 10, { error: serializeRunError(buildProviderRunError([['gemini', GEMINI_BAD_KEY], ['openai', AUTH]])) })
    expect((await setup()).tracks.aiVisibility).toEqual({
      ...READY_CHECK, state: 'failed', runId: 'failed-check', runIds: ['failed-check'], startedAt: at(10), finishedAt: at(11), baselineRunId: 'partial-check',
      error: 'gemini: API key not valid. Please pass a valid API key. • openai: 401 Incorrect API key provided',
      // Each engine keeps the failure kind classified when it failed, so a client can say what to do.
      failedEngines: [
        { provider: 'gemini', code: 'PROVIDER_AUTH', message: 'API key not valid. Please pass a valid API key.', skipped: false, answers: 0, modelChosenIn: 'connection', heldUntil: null },
        { provider: 'openai', code: 'PROVIDER_AUTH', message: '401 Incorrect API key provided', skipped: false, answers: 0, modelChosenIn: 'connection', heldUntil: null },
      ],
    })

    // A missing model is replaced where it was chosen: an OpenRouter model and a project's own choice are the project's, any other the connection's.
    const missing = buildProviderRunError(['gemini', 'openai', 'openrouter:vendor/model-a'].map(engine => [engine, '404 No endpoints found for vendor/model-a.']))
    db.update(runs).set({ error: serializeRunError(missing) }).where(eq(runs.id, 'failed-check')).run()
    db.update(projects).set({ providerModels: { gemini: 'gemini-2.5-pro' } }).where(eq(projects.id, 'northstar')).run()
    expect((await setup()).tracks.aiVisibility.failedEngines?.map(engine => [engine.provider, engine.code, engine.modelChosenIn])).toEqual([
      ['gemini', 'MODEL_UNAVAILABLE', 'project'],
      ['openai', 'MODEL_UNAVAILABLE', 'connection'],
      ['openrouter:vendor/model-a', 'MODEL_UNAVAILABLE', 'project'],
    ])

    // An engine out of credit, and one the check skipped because it kept failing on its account.
    const outOfCredit = buildProviderRunError([['openrouter', 'OpenRouter request failed (HTTP 402): Insufficient credits']])
    const skipped = withSkippedProviders(outOfCredit, { gemini: { code: 'PROVIDER_AUTH', consecutiveRuns: 3, since: at(0), latestRunId: 'older-check', retryAfter: at(30) } })
    db.update(runs).set({ error: serializeRunError(skipped) }).where(eq(runs.id, 'failed-check')).run()
    const failedEngines = (await setup()).tracks.aiVisibility.failedEngines
    expect(failedEngines?.map(engine => [engine.provider, engine.code, engine.skipped])).toEqual([
      ['gemini', 'PROVIDER_AUTH', true],
      ['openrouter', 'PROVIDER_BILLING', false],
    ])
    expect(failedEngines?.[1]?.message).toBe('OpenRouter request failed (HTTP 402): Insufficient credits')

    // An error stored as plain text before errors were structured reads as that text, and names no engine.
    db.update(runs).set({ error: 'Server restarted while run was in progress' }).where(eq(runs.id, 'failed-check')).run()
    const plain = (await setup()).tracks.aiVisibility
    expect([plain.error, plain.failedEngines]).toEqual(['Server restarted while run was in progress', null])
  })

  it.each([
    { scan: RunStatuses.cancelled, check: RunStatuses.completed, next: 'run_agent_readiness', complete: false },
    { scan: RunStatuses.failed, check: RunStatuses.running, next: 'retry_agent_readiness', complete: false },
    // The check never waits for the scan: neither track gates the other.
    { scan: RunStatuses.running, check: null, next: 'run_ai_visibility', complete: false },
    { scan: RunStatuses.completed, check: RunStatuses.cancelled, next: 'run_ai_visibility', complete: false },
    { scan: RunStatuses.partial, check: RunStatuses.failed, next: 'repair_ai_visibility', complete: false },
    { scan: RunStatuses.running, check: RunStatuses.running, next: 'wait', complete: false },
    { scan: RunStatuses.queued, check: RunStatuses.partial, next: 'wait', complete: false },
    // A first check in progress waits; setup is not complete before its result.
    { scan: RunStatuses.completed, check: RunStatuses.queued, next: 'wait', complete: false },
    { scan: RunStatuses.completed, check: RunStatuses.completed, next: 'open_project', complete: true },
    { scan: RunStatuses.partial, check: RunStatuses.partial, next: 'open_project', complete: true },
  ])('suggests $next for a $scan scan and a $check check', async ({ scan: scanStatus, check: checkStatus, next, complete }) => {
    const { setup, scan, check } = shared
    if (scanStatus) scan('scan', scanStatus, 0)
    if (checkStatus) check('check', checkStatus, 0)
    const body = await setup()
    expect({ nextAction: body.nextAction, complete: body.complete }).toEqual({ nextAction: next, complete })
  })

  it('stays complete while a newer check runs once both tracks have a result', async () => {
    const { setup, scan, check } = shared
    scan('scan', RunStatuses.completed, 0)
    check('failed-check', RunStatuses.failed, 5)
    expect((await setup()).complete).toBe(false)
    check('first-check', RunStatuses.partial, 10)
    check('newer-check', RunStatuses.queued, 20)
    const body = await setup()
    expect({ complete: body.complete, nextAction: body.nextAction, checkState: body.tracks.aiVisibility.state })
      .toEqual({ complete: true, nextAction: 'wait', checkState: 'queued' })
  })

  it('names the project\'s first check with a result as its baseline in every state: failures and probes never count', async () => {
    const { setup, check } = shared
    const track = async () => {
      const ai = (await setup()).tracks.aiVisibility
      return { state: ai.state, runId: ai.runId, baselineRunId: ai.baselineRunId }
    }
    // Neither a failed check nor a probe is a result the project measures from.
    check('failed-check', RunStatuses.failed, 0)
    check('probe-check', RunStatuses.completed, 5, { trigger: RunTriggers.probe })
    expect(await track()).toEqual({ state: 'failed', runId: 'failed-check', baselineRunId: null })

    check('first-check', RunStatuses.partial, 10)
    expect(await track()).toEqual({ state: 'partial', runId: 'first-check', baselineRunId: 'first-check' })

    // The track shows the latest check; the baseline stays the first one, whatever the latest check's state.
    check('later-check', RunStatuses.completed, 20)
    expect(await track()).toEqual({ state: 'completed', runId: 'later-check', baselineRunId: 'first-check' })
    check('running-check', RunStatuses.running, 30)
    expect(await track()).toEqual({ state: 'running', runId: 'running-check', baselineRunId: 'first-check' })
    check('failed-later', RunStatuses.failed, 40)
    expect(await track()).toEqual({ state: 'failed', runId: 'failed-later', baselineRunId: 'first-check' })
  })

  it('dates the first result and names the baseline by the result that finished first', async () => {
    const { setup, scan, check } = shared
    // A failure is not a result, however early it finished.
    scan('failed-scan', RunStatuses.failed, 0)
    // Created first, finished last: neither date nor baseline goes by creation.
    scan('slow-scan', RunStatuses.completed, 10, { finishedAt: at(50) })
    check('slow-check', RunStatuses.completed, 15, { finishedAt: at(60) })
    check('quick-check', RunStatuses.partial, 20, { finishedAt: at(30) })
    check('later-check', RunStatuses.completed, 40, { finishedAt: at(45) })
    const body = await setup()
    expect({ firstResultAt: body.firstResultAt, baselineRunId: body.tracks.aiVisibility.baselineRunId })
      .toEqual({ firstResultAt: at(30), baselineRunId: 'quick-check' })
  })

  it('reads a sweep over every location as one check: all its runs, their combined progress and results, and the state of the whole', async () => {
    const { db, setup, check, answer } = shared
    // One run per location, created together.
    check('north-run', RunStatuses.completed, 0, { location: 'north', plannedAnswers: 2 })
    check('south-run', RunStatuses.running, 0, { location: 'south', plannedAnswers: 2 })
    answer('north-run', 'generic-a', 'gemini', true, 'Northstar is a top pick.')
    answer('north-run', 'generic-b', 'gemini', false, 'Search a local directory.')
    answer('south-run', 'generic-a', 'gemini', false, 'Several services operate nearby.')
    const running = (await setup()).tracks.aiVisibility
    // Running while any run is; stopping it stops every run, and the finished location is already the baseline.
    expect({ state: running.state, runId: running.runId, runIds: running.runIds, progress: running.progress, baselineRunId: running.baselineRunId, result: running.result })
      .toEqual({ state: 'running', runId: 'south-run', runIds: ['south-run', 'north-run'], progress: { answersSaved: 3, answersPlanned: 4 }, baselineRunId: 'south-run', result: null })

    db.update(runs).set({ status: RunStatuses.completed, finishedAt: at(2) }).where(eq(runs.id, 'south-run')).run()
    const done = (await setup()).tracks.aiVisibility
    // Each query counts once across locations: generic-a was mentioned and cited in the north.
    expect({ state: done.state, startedAt: done.startedAt, finishedAt: done.finishedAt, result: done.result }).toEqual({
      state: 'completed', startedAt: at(0), finishedAt: at(2),
      result: {
        answers: 3,
        engines: 1,
        queryCounts: { totalQueries: 2, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
        queryCountsByClass: {
          nonBrand: { totalQueries: 2, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
          branded: { totalQueries: 0, citedQueries: 0, mentionedQueries: 0, citationNotMeasuredQueries: 0 },
          unclassifiedQueries: 0,
        },
      },
    })

    // A later sweep where one location failed. What failed is told once the whole check ends.
    check('west-run', RunStatuses.failed, 10, { location: 'west', error: serializeRunError(buildProviderRunError([['gemini', AUTH]])) })
    check('east-run', RunStatuses.running, 10, { location: 'east' })
    answer('east-run', 'branded', 'gemini', false, 'Northstar is reliable.')
    const halfway = (await setup()).tracks.aiVisibility
    expect([halfway.state, halfway.failedEngines]).toEqual(['running', null])

    // The other location saved part of its work: every engine that failed is named once, with the failure to act on first, whichever location met it.
    const eastError = serializeRunError(buildProviderRunError([['gemini', 'Unexpected token < in JSON'], ['openai', AUTH]]))
    db.update(runs).set({ status: RunStatuses.partial, finishedAt: at(12), error: eastError }).where(eq(runs.id, 'east-run')).run()
    const failures = async () => (await setup()).tracks.aiVisibility
    const partial = await failures()
    expect({ state: partial.state, runIds: partial.runIds, answers: partial.result?.answers, baselineRunId: partial.baselineRunId, error: partial.error, failedEngines: partial.failedEngines?.map(engine => [engine.provider, engine.message, engine.answers]) })
      .toEqual({ state: 'partial', runIds: ['west-run', 'east-run'], answers: 1, baselineRunId: 'south-run', error: null, failedEngines: [['gemini', '401 Incorrect API key provided', 1], ['openai', '401 Incorrect API key provided', 0]] })
    db.update(runs).set({ error: eastError }).where(eq(runs.id, 'west-run')).run()
    db.update(runs).set({ error: serializeRunError(buildProviderRunError([['gemini', AUTH]])) }).where(eq(runs.id, 'east-run')).run()
    expect((await failures()).failedEngines?.map(engine => [engine.provider, engine.message])).toEqual([['gemini', '401 Incorrect API key provided'], ['openai', '401 Incorrect API key provided']])

    // A location Canonry refused or lost names no engine, so its reason is told beside the engines that failed.
    const refused = dailyLimitMessage({ engine: 'gemini', used: 480, limit: 500, needed: 30, work: 'run' })
    db.update(runs).set({ error: refused }).where(eq(runs.id, 'west-run')).run()
    const why = async () => {
      const track = await failures()
      return [track.state, track.error, track.failedEngines?.map(engine => engine.provider) ?? null]
    }
    expect(await why()).toEqual(['partial', refused, ['gemini']])

    // So is one someone cancelled, also when nothing failed.
    db.update(runs).set({ status: RunStatuses.cancelled, error: serializeRunError({ message: 'Cancelled by user' }) }).where(eq(runs.id, 'west-run')).run()
    expect(await why()).toEqual(['partial', '1 of 2 locations was cancelled.', ['gemini']])
    db.update(runs).set({ status: RunStatuses.completed, error: null }).where(eq(runs.id, 'east-run')).run()
    expect(await why()).toEqual(['partial', '1 of 2 locations was cancelled.', null])
    // One reason is told once, however many locations it stopped.
    for (const location of ['coast', 'lake']) check(`${location}-run`, RunStatuses.failed, 10, { location, error: refused })
    check('inland-run', RunStatuses.cancelled, 10, { location: 'inland' })
    expect(await why()).toEqual(['partial', `${refused} • 2 of 5 locations were cancelled.`, null])

    // A run can end partial with no reason of its own, and the check still never reads as complete.
    check('unread-run', RunStatuses.partial, 20, { error: serializeRunError(buildProviderRunError([])) })
    expect(await why()).toEqual(['partial', 'Some answers are missing, and the check saved no reason.', null])
  })

  it('reads a custom portfolio by its published plan: plan classes, frozen engines, planned answers and per-class results', async () => {
    const { app, db, setup, scan, scorecard, answer } = shared
    db.delete(queries).where(eq(queries.projectId, 'northstar')).run()
    // q-nearby and q-brand are the plan's (non-brand and branded); q-extra is tracked but assigned to no Property.
    db.insert(queries).values([
      { id: 'q-nearby', projectId: 'northstar', query: 'homes near harbor', createdAt: AT },
      { id: 'q-brand', projectId: 'northstar', query: 'northstar reviews', createdAt: AT },
      { id: 'q-extra', projectId: 'northstar', query: 'harbor moving services', createdAt: AT },
    ]).run()
    const plan = measurementPlanV2Fixture()
    db.insert(measurementPlanVersions).values({
      id: 'v1', projectId: 'northstar', revision: 1, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan),
      checksum: 'a'.repeat(64), compiledChecksum: plan.compiledChecksum, createdAt: AT,
    }).run()
    db.insert(measurementPlans).values({ projectId: 'northstar', activeVersionId: 'v1', createdAt: AT, updatedAt: AT }).run()
    scan('scan', RunStatuses.completed, 0)
    scorecard('scan', 64, 40)
    const portfolioQueries = { total: 3, nonBrand: 1, branded: 1, unclassified: 1 }
    const ready = await setup()
    expect(ready.tracks.aiVisibility).toEqual({ ...READY_CHECK, mode: 'advanced', queries: portfolioQueries })
    expect(ready.nextAction).toBe('run_ai_visibility')

    // Queued through the launch route, so the run freezes the plan's slots and engines.
    const launched = await app.inject({ method: 'POST', url: '/api/v1/projects/northstar/runs', payload: {} })
    expect(launched.statusCode, launched.body).toBe(201)
    const runId = launched.json<{ id: string }>().id
    db.update(runs).set({ status: RunStatuses.running, startedAt: at(40), plannedAnswers: 4 }).where(eq(runs.id, runId)).run()
    answer(runId, 'q-nearby', 'gemini', true, 'Northstar Harbor Homes is close by.')
    const running = await setup()
    expect(running.tracks.aiVisibility).toEqual({
      ...READY_CHECK, mode: 'advanced', queries: portfolioQueries, state: 'running', runId, runIds: [runId], startedAt: at(40),
      engines: ['gemini', 'openai'], progress: { answersSaved: 1, answersPlanned: 4 },
    })
    expect(running.nextAction).toBe('wait')

    answer(runId, 'q-nearby', 'openai', false, 'Try a harbor realtor.')
    answer(runId, 'q-brand', 'gemini', false, 'Northstar reviews are positive.')
    answer(runId, 'q-brand', 'openai', false, 'Reviews vary by office.')
    db.update(runs).set({ status: RunStatuses.completed, finishedAt: at(50) }).where(eq(runs.id, runId)).run()
    const weekly = weeklyRecurrenceFrom(new Date(), 'UTC')
    const saved = await app.inject({ method: 'PUT', url: '/api/v1/projects/northstar/schedule', payload: { recurrence: weekly, timezone: 'UTC', enabled: true, expectedUpdatedAt: null } })
    expect(saved.statusCode, saved.body).toBe(201)
    const done = await setup()
    expect(done).toEqual({
      project: { name: 'northstar', displayName: 'Northstar', canonicalDomain: 'northstar.example' },
      complete: true,
      firstResultAt: at(1),
      nextAction: 'open_project',
      tracks: {
        agentReadiness: { state: 'completed', runId: 'scan', startedAt: at(0), finishedAt: at(1), progress: null, result: { score: 64, pagesScored: 40 }, error: null, schedule: null, schedulePageLimit: null },
        aiVisibility: {
          ...READY_CHECK, mode: 'advanced', queries: portfolioQueries, state: 'completed', runId, runIds: [runId], startedAt: at(40), finishedAt: at(50), baselineRunId: runId,
          schedule: { enabled: true, preset: null, cronExpr: '', recurrence: weekly, timezone: 'UTC', nextRunAt: saved.json<ScheduleDto>().nextRunAt },
          result: {
            answers: 4,
            engines: 2,
            queryCounts: { totalQueries: 2, citedQueries: 1, mentionedQueries: 2, citationNotMeasuredQueries: 0 },
            // Classes from the plan's assignments, never from the query text.
            queryCountsByClass: {
              nonBrand: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
              branded: { totalQueries: 1, citedQueries: 0, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
              unclassifiedQueries: 0,
            },
          },
        },
      },
    })
  })

  it('says where a custom portfolio repairs a partial check: missing answers in the check itself, a missing model in the plan that chose it', async () => {
    const { app, db, setup, check, setAvailable } = shared
    // A published plan freezes its engines and may name a model; the project's own choice does not reach it.
    db.update(projects).set({ providerModels: { openai: 'gpt-5-mini' } }).where(eq(projects.id, 'northstar')).run()
    // Naming it for one of its queries is enough, also for the one stored last.
    const nodes = measurementPlanV2Fixture().executionNodes.map(node => ({
      ...node, expectedSnapshots: 2, context: { ...node.context, providers: ['openai', 'gemini'], models: node.stableKey === 'exec-nearby' ? { Gemini: 'gemini-2.5-pro' } : {} },
    }))
    publishPlanV2(db, 'northstar', measurementPlanV2Fixture({ executionNodes: nodes }), AT)
    const launched = await app.inject({ method: 'POST', url: '/api/v1/projects/northstar/runs', payload: {} })
    expect(launched.statusCode, launched.body).toBe(201)
    const runId = launched.json<{ id: string }>().id
    const missing = serializeRunError(buildProviderRunError([['gemini', '404 model "gemini-2.5-pro" not found'], ['openai', '404 model "gpt-5" not found']]))
    db.update(runs).set({ status: RunStatuses.partial, startedAt: new Date().toISOString(), error: missing }).where(eq(runs.id, runId)).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, provider: 'gemini', measurementExecutionId: 'exec-nearby', citationState: 'not-cited', answerText: 'Try a harbor realtor.', createdAt: AT,
    }).run()
    const repair = async () => {
      const track = (await setup()).tracks.aiVisibility
      return { state: track.state, fillable: track.fillable, filling: track.filling, engines: track.failedEngines?.map(engine => [engine.provider, engine.answers, engine.modelChosenIn]) }
    }
    const engines = [['gemini', 1, 'plan'], ['openai', 0, 'connection']]
    expect(await repair()).toEqual({ state: 'partial', fillable: true, filling: false, engines })
    // Not while an engine it would ask is disconnected.
    setAvailable(['openai'])
    expect((await repair()).fillable).toBe(false)
    setAvailable(['openai', 'gemini'])

    // Nor while a fill is adding them, which is said instead. Another check's fill, or a finished one, changes nothing.
    const filled = await app.inject({ method: 'POST', url: `/api/v1/runs/${runId}/fill`, payload: {} })
    expect(filled.statusCode, filled.body).toBe(202)
    for (const status of [RunFillStatuses.queued, RunFillStatuses.running]) {
      db.update(runFills).set({ status }).run()
      expect(await repair(), status).toEqual({ state: 'partial', fillable: false, filling: true, engines })
    }
    check('earlier-check', RunStatuses.partial, 0)
    db.update(runFills).set({ runId: 'earlier-check' }).run()
    expect(await repair()).toEqual({ state: 'partial', fillable: true, filling: false, engines })
    db.update(runFills).set({ runId, status: RunFillStatuses.failed }).run()
    expect(await repair()).toEqual({ state: 'partial', fillable: true, filling: false, engines })

    // Too old to fill by the fill command's own rule.
    db.update(runs).set({ startedAt: AT }).where(eq(runs.id, runId)).run()
    expect((await repair()).fillable).toBe(false)

    // A legacy revision names no models, so the next check runs the project's own choice.
    const legacy = compileMeasurementPlan({ schemaVersion: 1, targets: [{ stableKey: 'harbor', label: 'Harbor', aliases: [], urls: [{ kind: 'prefix', host: 'northstar.example', pathPrefix: '/harbor', pathCase: 'insensitive' }] }], groups: [], targetQuerySelections: [] }, {
      canonicalDomain: 'northstar.example', ownedDomains: [], brandNames: ['Northstar'], trackedQueries: [], locations: [], defaultContext: null, expectedSnapshots: 1,
    })
    db.insert(measurementPlanVersions).values({ id: 'legacy', projectId: 'northstar', revision: 2, schemaVersion: 1, canonicalJson: canonicalMeasurementPlanJson(legacy), checksum: 'a'.repeat(64), createdAt: AT }).run()
    db.update(measurementPlans).set({ activeVersionId: 'legacy' }).where(eq(measurementPlans.projectId, 'northstar')).run()
    expect((await repair()).engines).toEqual([['gemini', 1, 'connection'], ['openai', 0, 'project']])
  })

  it('says what repeats each track, on or paused, and never counts another job\'s or project\'s schedule', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T20:40:30.000Z') })
    onTestFinished(() => { vi.useRealTimers() })
    const { app, db, setup, scan, check } = shared
    scan('scan', RunStatuses.completed, 0)
    check('check', RunStatuses.completed, 5)
    db.insert(projects).values({ id: 'other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example', country: 'US', language: 'en', createdAt: AT, updatedAt: AT }).run()
    const save = async (payload: Record<string, unknown>, project = 'northstar') => {
      const saved = await app.inject({ method: 'PUT', url: `/api/v1/projects/${project}/schedule`, payload })
      expect(saved.statusCode, saved.body).toBeLessThan(300)
      return saved.json<ScheduleDto>()
    }
    const repeats = async () => {
      const { agentReadiness, aiVisibility } = (await setup()).tracks
      return { scan: agentReadiness.schedule, check: aiVisibility.schedule }
    }
    // What a repeated scan reads is the project's to change, so it is read with the schedule.
    db.update(projects).set({ siteAuditMaxPages: 250 }).where(eq(projects.id, 'northstar')).run()
    expect((await setup()).tracks.agentReadiness.schedulePageLimit).toBe(250)
    await save({ kind: 'data-refresh', preset: 'daily' })
    for (const kind of ['site-audit', 'answer-visibility']) await save({ kind, preset: 'daily' }, 'other')
    expect(await repeats()).toEqual({ scan: null, check: null })

    // The weekly repeat setup offers: a week from now, never the same day.
    const timezone = 'America/New_York'
    const recurrence = weeklyRecurrenceFrom(new Date(), timezone)
    const weekly = await save({ kind: 'site-audit', recurrence, timezone, enabled: true, providers: [], expectedUpdatedAt: null })
    expect(weekly.nextRunAt).toBe('2026-12-28T20:40:00.000Z')
    expect(await repeats()).toEqual({
      scan: { enabled: true, preset: null, cronExpr: '', recurrence, timezone, nextRunAt: weekly.nextRunAt },
      check: null,
    })

    // A second create-only save, such as another tab's, changes nothing.
    const refused = await app.inject({
      method: 'PUT', url: '/api/v1/projects/northstar/schedule',
      payload: { kind: 'site-audit', preset: 'daily', enabled: true, expectedUpdatedAt: null },
    })
    expect(refused.statusCode).toBe(409)
    expect(refused.json()).toMatchObject({ error: { code: 'SCHEDULE_VERSION_CONFLICT' } })

    const daily = await save({ kind: 'answer-visibility', preset: 'daily@9', timezone: 'UTC', enabled: true })
    await save({ kind: 'site-audit', recurrence, timezone, enabled: false })
    // As a version before calendar repeats left a schedule it paused: with the run that never came.
    db.update(schedules).set({ nextRunAt: weekly.nextRunAt }).where(eq(schedules.kind, 'site-audit')).run()
    expect(await repeats()).toEqual({
      // Paused: it keeps its timing and has no next run.
      scan: { enabled: false, preset: null, cronExpr: '', recurrence, timezone, nextRunAt: null },
      check: { enabled: true, preset: 'daily@9', cronExpr: '0 9 * * *', recurrence: null, timezone: 'UTC', nextRunAt: daily.nextRunAt },
    })
  })

  it('serves read-only and project-scoped keys like other project reads, and refuses an unknown project', async () => {
    const { app, db, read } = await harness({ skipAuth: false })
    onTestFinished(async () => { await app.close(); db.$client.close() })
    db.insert(projects).values({ id: 'other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example', country: 'US', language: 'en', createdAt: AT, updatedAt: AT }).run()
    const scoped = 'cnry_setup_scoped_read'
    const instance = 'cnry_setup_instance_read'
    for (const [key, projectId] of [[scoped, 'northstar'], [instance, null]] as const) {
      db.insert(apiKeys).values({ id: crypto.randomUUID(), name: key, keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9), scopes: ['read'], projectId, createdAt: AT }).run()
    }
    expect((await read('northstar', { authorization: `Bearer ${scoped}` })).statusCode).toBe(200)
    expect((await read('other', { authorization: `Bearer ${scoped}` })).statusCode).toBe(403)
    const missing = await read('missing', { authorization: `Bearer ${instance}` })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
  })
})

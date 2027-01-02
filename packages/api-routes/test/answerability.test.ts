import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  crawlerEventsHourly,
  gbpDailyMetrics,
  gbpLocations,
  gbpReviews,
  gscDailyTotals,
  gscDataWatermarks,
  measurementPlanVersions,
  measurementPlans,
  projects,
  queries,
  querySnapshots,
  runs,
  schedules,
  sentimentDefinitions,
  sentimentResults,
  sentimentSettings,
  sentimentWorkItems,
  trafficSources,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { answerabilityDtoSchema, answerabilitySignalSchema, calendarDateRange, canonicalMeasurementPlanV2Json, createSentimentEvaluationDefinition, type AnswerabilityDto, type AnswerabilitySignalDto } from '@canonry/canonry-contracts'
import { apiRoutes, type ApiRoutesOptions } from '../src/index.js'
import type { GoogleConnectionStore } from '../src/google.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const NOW = new Date('2026-11-29T12:00:00.000Z')
const DAY = 86_400_000
const PROJECT_ID = 'project-1'
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString()

let db: DatabaseClient

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  db = createTestDatabase()
  db.insert(projects).values({
    id: PROJECT_ID, name: 'demo', displayName: 'Demo', canonicalDomain: 'example.com', country: 'US', language: 'en',
    ownedDomains: '[]', tags: '[]', providers: '[]', createdAt: ago(90), updatedAt: ago(90),
  }).run()
})

afterEach(() => {
  vi.useRealTimers()
  db.$client.close()
})

async function read(query = '', options: Partial<ApiRoutesOptions> = {}): Promise<{ status: number; body: AnswerabilityDto & { error?: { message: string } } }> {
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, ...options })
  await app.ready()
  try {
    const response = await app.inject({ method: 'GET', url: `/api/v1/projects/demo/answerability${query}` })
    return { status: response.statusCode, body: response.json() }
  } finally {
    await app.close()
  }
}

function signal(body: AnswerabilityDto, id: AnswerabilitySignalDto['signal']): AnswerabilitySignalDto {
  const found = body.signals.find(item => item.signal === id)
  if (!found) throw new Error(`signal ${id} missing`)
  return found
}

function connectedGoogle(types: string[], createdAt = ago(60)): GoogleConnectionStore {
  return { getConnection: (_domain: string, type: string) => types.includes(type) ? { createdAt } : undefined } as unknown as GoogleConnectionStore
}

let runCounter = 0
function addRun(values: Partial<typeof runs.$inferInsert> & { createdAt: string }): string {
  const id = values.id ?? `run-${++runCounter}`
  db.insert(runs).values({ projectId: PROJECT_ID, kind: 'answer-visibility', status: 'completed', trigger: 'scheduled', finishedAt: values.createdAt, ...values, id }).run()
  return id
}

function addSnapshot(runId: string, provider: string): void {
  db.insert(querySnapshots).values({ id: `snap-${runId}-${provider}`, runId, provider, citationState: 'cited', createdAt: NOW.toISOString() }).run()
}

describe('GET /projects/:name/answerability', () => {
  it('lists every signal for a project with nothing set up, each with what it answers and how to read it', async () => {
    const { status, body } = await read()
    expect(status).toBe(200)
    expect(() => answerabilityDtoSchema.parse(body)).not.toThrow()
    expect(body.signals.map(item => item.signal)).toEqual(answerabilitySignalSchema.options)
    expect(body.period).toBeNull()
    expect(body.notCovered).toContain('say what is missing instead of estimating')
    for (const item of body.signals) {
      expect(item.answers.length).toBeGreaterThan(20)
      expect(item.readWith.length).toBeGreaterThan(0)
      expect(item.state).not.toBe('ready')
      expect(item.reason).not.toBeNull()
      expect(item.nextStep).not.toBeNull()
      expect(item.period).toBeNull()
    }
    expect(signal(body, 'ai-answers')).toMatchObject({ state: 'not-set-up', reason: 'The project tracks no queries.', stored: { unit: 'check', from: null, to: null, checks: 0 } })
    expect(signal(body, 'agent-readiness')).toMatchObject({ state: 'empty', reason: 'No scan has finished yet.' })
    // No Google store on this host: the source cannot be connected here at all.
    expect(signal(body, 'search-console')).toMatchObject({ state: 'not-set-up', reason: 'Search Console is not available on this Canonry host.', stored: { unit: 'day', from: null, to: null, checks: null } })
    expect(signal(body, 'server-traffic')).toMatchObject({ state: 'not-set-up', reason: 'No server-side traffic source is connected.' })
    expect(signal(body, 'backlinks')).toMatchObject({ state: 'not-set-up' })
    expect(body.summary).toEqual({ ready: 0, stale: 0, failing: 0, empty: 1, notSetUp: 12 })
  })

  it('counts whole-project checks once per sweep and names the engines the latest check asked', async () => {
    db.insert(queries).values({ id: 'q1', projectId: PROJECT_ID, query: 'best roofer', createdAt: ago(60) }).run()
    // Two locations of one sweep share createdAt: one check.
    const first = addRun({ createdAt: ago(20), location: 'us' })
    addRun({ createdAt: ago(20), location: 'ca', status: 'partial' })
    addSnapshot(first, 'openai')
    const latest = addRun({ createdAt: ago(2) })
    addSnapshot(latest, 'gemini')
    addSnapshot(latest, 'claude')
    // None of these is a whole-project check that saved results.
    addRun({ createdAt: ago(1), trigger: 'probe' })
    addRun({ createdAt: ago(1), queries: ['best roofer'] })
    addRun({ createdAt: ago(1), status: 'failed' })

    const { body } = await read()
    const ai = signal(body, 'ai-answers')
    expect(ai).toMatchObject({
      state: 'ready',
      reason: null,
      nextStep: null,
      scope: 'Simple project with 1 tracked query; the latest check asked claude, gemini.',
      stored: { unit: 'check', from: ago(20).slice(0, 10), to: ago(2).slice(0, 10), checks: 2 },
      lastUpdatedAt: ago(2),
    })
    expect(ai.readWith).not.toContain('canonry_measurement_portfolio_summary')
  })

  it('reads an Advanced project as set up without tracked queries, and points to the portfolio reads', async () => {
    const plan = measurementPlanV2Fixture()
    db.insert(measurementPlanVersions).values({ id: 'plan-v2', projectId: PROJECT_ID, revision: 1, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'plan-checksum', compiledChecksum: plan.compiledChecksum, createdAt: ago(30) }).run()
    db.insert(measurementPlans).values({ projectId: PROJECT_ID, activeVersionId: 'plan-v2', createdAt: ago(30), updatedAt: ago(30) }).run()
    const before = signal((await read('?signals=ai-answers')).body, 'ai-answers')
    // No tracked query on an Advanced project still means set up: the plan carries its queries.
    expect(before).toMatchObject({ state: 'empty', reason: 'No check has finished yet.', scope: 'Advanced measurement plan.' })
    expect(before.readWith).toEqual(expect.arrayContaining(['canonry_measurement_portfolio_summary', 'canonry_measurement_data_quality']))

    const runId = addRun({ createdAt: ago(1), measurementPlanVersionId: 'plan-v2' })
    addSnapshot(runId, 'openai')
    // A scoped Advanced check (one group) is a spot check, not a whole-portfolio check,
    // even when it shares the whole check's start time: its engine is not the check's.
    const spot = addRun({ createdAt: ago(1), measurementPlanVersionId: 'plan-v2', measurementScope: { groups: ['g1'], targets: [], queries: [], resolvedTargets: [] } })
    addSnapshot(spot, 'gemini')
    addRun({ createdAt: ago(0.5), measurementPlanVersionId: 'plan-v2', measurementScope: { groups: ['g1'], targets: [], queries: [], resolvedTargets: [] } })
    expect(signal((await read('?signals=ai-answers')).body, 'ai-answers')).toMatchObject({
      state: 'ready',
      scope: 'Advanced measurement plan; the latest check asked openai.',
      stored: { checks: 1, to: ago(1).slice(0, 10) },
      lastUpdatedAt: ago(1),
    })
  })

  it('marks checks behind once a scheduled check is a day past due, or after 30 days with no schedule', async () => {
    db.insert(queries).values({ id: 'q1', projectId: PROJECT_ID, query: 'best roofer', createdAt: ago(60) }).run()
    addRun({ createdAt: ago(40) })
    const unscheduled = signal((await read()).body, 'ai-answers')
    expect(unscheduled).toMatchObject({ state: 'stale', reason: `No check is scheduled, and the latest is 40 days old (${ago(40).slice(0, 10)}).` })
    expect(unscheduled.nextStep).toContain('canonry_run_trigger')

    // Turned on, but an older version saved a cron the scheduler cannot read, so
    // nothing is coming and the age still counts. A run alone would not repair it.
    addRun({ kind: 'site-audit', createdAt: ago(40) })
    for (const kind of ['answer-visibility', 'site-audit']) {
      db.insert(schedules).values({ id: kind, projectId: PROJECT_ID, kind, cronExpr: '5/15 * * * *', timezone: 'UTC', enabled: true, createdAt: ago(60), updatedAt: ago(60) }).run()
    }
    const broken = (await read()).body
    for (const [id, noun] of [['ai-answers', 'check'], ['agent-readiness', 'scan']] as const) {
      expect(signal(broken, id)).toMatchObject({
        state: 'stale',
        reason: `The enabled schedule cannot run, and the latest ${noun} is 40 days old (${ago(40).slice(0, 10)}).`,
        nextStep: expect.stringMatching(/^Repair the schedule: canonry_doctor with check schedules\.cron\.runnable /),
      })
    }

    // The same check grades a calendar, so one that never runs gets the same step: in an unknown zone, or with a field another version saved.
    const calendar = { everyDays: 1, startDate: '2026-10-01', time: '06:00' }
    for (const stored of [{ recurrence: calendar, timezone: 'Mars/Olympus_Mons' }, { recurrence: { ...calendar, weekday: 1 }, timezone: 'UTC' }]) {
      db.update(schedules).set({ cronExpr: '', ...stored }).run()
      expect(signal((await read()).body, 'ai-answers')).toMatchObject({ reason: expect.stringMatching(/^The enabled schedule cannot run/), nextStep: signal(broken, 'ai-answers').nextStep })
    }

    db.update(schedules).set({ cronExpr: '0 6 * * *', recurrence: null, timezone: 'UTC' }).run()
    const scheduled = signal((await read()).body, 'ai-answers')
    expect(scheduled.state).toBe('stale')
    expect(scheduled.reason).toMatch(/^A scheduled check was due \d{4}-\d{2}-\d{2}, and none has finished since/)
    expect(scheduled.nextStep).toBe(unscheduled.nextStep)

    // Turned on just now, it runs tomorrow, so an old check is not behind yet.
    db.update(schedules).set({ enabledAt: NOW.toISOString() }).run()
    expect(signal((await read()).body, 'ai-answers')).toMatchObject({ state: 'ready', reason: null })
    db.update(schedules).set({ enabledAt: ago(60) }).run()

    addRun({ createdAt: ago(0.25) })
    expect(signal((await read()).body, 'ai-answers')).toMatchObject({ state: 'ready', reason: null })
  })

  it('says how many checks fall in a requested period, and that one check cannot show a change', async () => {
    db.insert(queries).values({ id: 'q1', projectId: PROJECT_ID, query: 'best roofer', createdAt: ago(60) }).run()
    addRun({ createdAt: '2026-11-03T10:00:00.000Z' })
    addRun({ createdAt: '2026-11-17T10:00:00.000Z' })
    addRun({ createdAt: '2026-11-28T10:00:00.000Z' })

    const november = signal((await read('?from=2026-11-01&to=2026-11-30')).body, 'ai-answers')
    expect(november.period).toEqual({ coverage: 'full', checks: 3, note: '3 checks in this period, from 2026-11-03 to 2026-11-28.' })
    const lastWeek = signal((await read('?from=2026-11-22&to=2026-11-29')).body, 'ai-answers')
    expect(lastWeek.period).toEqual({ coverage: 'full', checks: 1, note: 'One check in this period (2026-11-28). A change within the period needs two.' })
    const october = signal((await read('?from=2026-10-01&to=2026-10-31')).body, 'ai-answers')
    expect(october.period).toEqual({ coverage: 'none', checks: 0, note: 'No check in this period. Stored checks run from 2026-11-03 to 2026-11-28.' })
  })

  it('reads a Search Console series to its watermark and names the days a period is missing', async () => {
    db.insert(runs).values({ id: 'gsc-ok', projectId: PROJECT_ID, kind: 'gsc-sync', status: 'completed', trigger: 'scheduled', createdAt: ago(1), finishedAt: ago(1) }).run()
    for (const date of ['2026-10-01', '2026-11-20', '2026-11-24']) {
      db.insert(gscDailyTotals).values({ id: `gsc-${date}`, projectId: PROJECT_ID, date, clicks: 3, impressions: 40, position: '7.1', createdAt: ago(1) }).run()
    }
    // A quiet day advances the watermark past the last stored row.
    db.insert(gscDataWatermarks).values({ projectId: PROJECT_ID, dataThroughDate: '2026-11-26', updatedAt: ago(1) }).run()

    const { body } = await read('?from=2026-09-25&to=2026-11-29&signals=search-console', { googleConnectionStore: connectedGoogle(['gsc']) })
    expect(body.signals).toHaveLength(1)
    expect(signal(body, 'search-console')).toMatchObject({
      state: 'ready',
      stored: { unit: 'day', from: '2026-10-01', to: '2026-11-26', checks: null },
      lastUpdatedAt: ago(1),
      period: { coverage: 'partial', checks: null, note: 'Stored data covers 2026-10-01 to 2026-11-26, so 2026-09-25 to 2026-09-30 and 2026-11-27 to 2026-11-29 are missing.' },
    })
    expect(signal(body, 'search-console').caveats).toContain('Days are Pacific time, as Google reports them.')

    const inside = signal((await read('?from=2026-10-05&to=2026-11-20&signals=search-console', { googleConnectionStore: connectedGoogle(['gsc']) })).body, 'search-console')
    expect(inside.period).toEqual({ coverage: 'full', checks: null, note: 'Stored data covers the whole period (stored: 2026-10-01 to 2026-11-26).' })
  })

  it('reports a failing sync with its error, and keeps a disconnected source\'s old data readable as stale', async () => {
    db.insert(gscDailyTotals).values({ id: 'gsc-1', projectId: PROJECT_ID, date: '2026-11-10', clicks: 3, impressions: 40, position: '7.1', createdAt: ago(20) }).run()
    db.insert(runs).values({ id: 'gsc-ok', projectId: PROJECT_ID, kind: 'gsc-sync', status: 'completed', trigger: 'scheduled', createdAt: ago(19), finishedAt: ago(19) }).run()
    for (const days of [3, 2, 1]) {
      db.insert(runs).values({ id: `gsc-fail-${days}`, projectId: PROJECT_ID, kind: 'gsc-sync', status: 'failed', trigger: 'scheduled', createdAt: ago(days), finishedAt: ago(days), error: 'DNS blocked' }).run()
    }
    const failing = signal((await read('?signals=search-console', { googleConnectionStore: connectedGoogle(['gsc']) })).body, 'search-console')
    expect(failing).toMatchObject({
      state: 'failing',
      reason: 'The last 3 syncs failed, so stored data ends 2026-11-10. Latest error: DNS blocked',
      lastUpdatedAt: ago(19),
    })
    expect(failing.nextStep).toBe('Fix the cause the error names, then: Sync Search Console (canonry_gsc_sync, needs approval).')

    const disconnected = signal((await read('?signals=search-console', { googleConnectionStore: connectedGoogle([]) })).body, 'search-console')
    expect(disconnected).toMatchObject({
      state: 'stale',
      reason: 'Search Console is not connected for this project. Earlier data stays stored; stored data ends 2026-11-10.',
      nextStep: 'Connect Search Console (canonry_gsc_connect).',
    })
  })

  it('grades server-side traffic from its newest stored event and adds the WordPress cache caveat', async () => {
    db.insert(trafficSources).values({ id: 'src-1', projectId: PROJECT_ID, sourceType: 'wordpress', displayName: 'Main site', status: 'connected', lastSyncedAt: ago(9), createdAt: ago(60), updatedAt: ago(9) }).run()
    const addEvent = (tsHour: string) => db.insert(crawlerEventsHourly).values({
      projectId: PROJECT_ID, sourceId: 'src-1', tsHour, botId: 'gptbot', operator: 'openai', verificationStatus: 'verified',
      pathNormalized: '/', status: 200, hits: 4, createdAt: tsHour, updatedAt: tsHour,
    }).run()
    addEvent('2026-11-01T10:00:00.000Z')
    addEvent('2026-11-20T10:00:00.000Z')

    const stale = signal((await read('?signals=server-traffic')).body, 'server-traffic')
    expect(stale).toMatchObject({
      state: 'stale',
      reason: 'The newest stored event is from 2026-11-20, more than 7 days ago.',
      scope: '1 source: Main site (wordpress).',
      stored: { unit: 'day', from: '2026-11-01', to: '2026-11-20' },
      lastUpdatedAt: ago(9),
    })
    expect(stale.caveats).toContain('The WordPress plugin misses page views a full-page cache or CDN serves before WordPress runs.')

    addEvent('2026-11-29T09:00:00.000Z')
    expect(signal((await read('?signals=server-traffic')).body, 'server-traffic')).toMatchObject({ state: 'ready', stored: { to: '2026-11-29' } })
  })

  it('counts stored reviews as Business Profile data even before any daily metric', async () => {
    db.insert(gbpLocations).values({ id: 'loc-1', projectId: PROJECT_ID, accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Shop', selected: true, createdAt: ago(30), updatedAt: ago(30) }).run()
    db.insert(gbpReviews).values({ id: 'rev-1', projectId: PROJECT_ID, locationName: 'locations/1', origin: 'v4', reviewName: 'reviews/1', starRating: 5, updateTime: ago(3), firstSeenAt: ago(3), lastSeenAt: ago(3) }).run()
    db.insert(runs).values({ id: 'gbp-ok', projectId: PROJECT_ID, kind: 'gbp-sync', status: 'completed', trigger: 'scheduled', createdAt: ago(1), finishedAt: ago(1) }).run()
    const profile = signal((await read('?signals=business-profile', { googleConnectionStore: connectedGoogle(['gbp']) })).body, 'business-profile')
    expect(profile).toMatchObject({ state: 'ready', scope: '1 location selected; 1 review stored.', stored: { from: null, to: null } })
  })

  it('counts Business Profile days per selected location, so a gap or a location added later is not full coverage', async () => {
    const store = (locationName: string, from: string, to: string) => db.insert(gbpDailyMetrics).values(calendarDateRange(from, to).flatMap(date =>
      ['WEBSITE_CLICKS', 'CALL_CLICKS'].map(metric => ({ id: `${locationName}-${date}-${metric}`, projectId: PROJECT_ID, locationName, date, metric, value: 0 })))).run()
    const select = (n: number) => db.insert(gbpLocations).values({ id: `loc-${n}`, projectId: PROJECT_ID, accountName: 'accounts/1', locationName: `locations/${n}`, displayName: `Shop ${n}`, selected: true, createdAt: ago(30), updatedAt: ago(30) }).run()
    const covers = async (from: string, to: string) => signal((await read(`?from=${from}&to=${to}&signals=business-profile`, { googleConnectionStore: connectedGoogle(['gbp']) })).body, 'business-profile').period

    // Synced until 10 June, then again from 10 August: nothing in between.
    select(1)
    store('locations/1', '2026-05-12', '2026-06-10')
    store('locations/1', '2026-08-10', '2026-11-28')
    expect(await covers('2026-10-01', '2026-10-31')).toEqual({ coverage: 'full', checks: null, note: 'Stored data covers the whole period (stored: 2026-05-12 to 2026-11-28).' })
    expect(await covers('2026-07-01', '2026-07-31')).toEqual({ coverage: 'none', checks: null, note: 'No day in this period is stored (stored: 2026-05-12 to 2026-11-28, with gaps).' })
    expect(await covers('2026-06-01', '2026-06-30')).toEqual({ coverage: 'partial', checks: null, note: 'Some days in this period are missing for 1 of 1 selected location (stored: 2026-05-12 to 2026-11-28).' })

    // A location selected later starts on 30 October.
    select(2)
    store('locations/2', '2026-10-30', '2026-11-28')
    expect(await covers('2026-10-01', '2026-10-31')).toEqual({ coverage: 'partial', checks: null, note: 'Some days in this period are missing for 1 of 2 selected locations (stored: 2026-05-12 to 2026-11-28).' })
    // No September at all for it; another project's rows and an unselected location change nothing.
    db.insert(projects).values({ id: 'other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example', country: 'US', language: 'en', createdAt: ago(30), updatedAt: ago(30) }).run()
    db.insert(gbpDailyMetrics).values(calendarDateRange('2026-09-01', '2026-09-30').map(date => ({ id: `other-${date}`, projectId: 'other', locationName: 'locations/2', date, metric: 'CALL_CLICKS', value: 1 }))).run()
    db.insert(gbpLocations).values({ id: 'loc-3', projectId: PROJECT_ID, accountName: 'accounts/1', locationName: 'locations/3', displayName: 'Shop 3', selected: false, createdAt: ago(30), updatedAt: ago(30) }).run()
    expect(await covers('2026-09-01', '2026-09-30')).toEqual({ coverage: 'partial', checks: null, note: 'Some days in this period are missing for 1 of 2 selected locations (stored: 2026-05-12 to 2026-11-28).' })
    expect(await covers('2026-11-01', '2026-11-28')).toMatchObject({ coverage: 'full' })
    expect(await covers('2026-11-01', '2026-11-29')).toMatchObject({ coverage: 'partial', note: 'Stored data covers 2026-05-12 to 2026-11-28, so 2026-11-29 is missing.' })
  })

  it('reads sentiment as off, rated, or behind while ratings are still open', async () => {
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({ state: 'not-set-up', reason: 'Sentiment is off for this project.' })

    const definition = createSentimentEvaluationDefinition()
    db.insert(sentimentDefinitions).values({ id: 'def-1', contentHash: 'h', requestedModel: definition.requestedModel, definition, createdAt: ago(10) }).run()
    db.insert(sentimentSettings).values({ projectId: PROJECT_ID, enabled: true, evaluationDefinitionId: 'def-1', configuration: {}, updatedAt: ago(10) }).run()
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({ state: 'empty', reason: 'No check has been rated yet.' })

    const runId = addRun({ createdAt: ago(3) })
    const addWork = (id: string, status: string) => {
      addSnapshot(runId, id)
      return db.insert(sentimentWorkItems).values({
      id, projectId: PROJECT_ID, runId, snapshotId: `snap-${runId}-${id}`, sourceTextHash: 's', subjectHash: 'b', evaluationDefinitionId: 'def-1',
      enablementEpoch: 0, input: {}, edges: [], status, createdAt: ago(3), updatedAt: ago(3),
      }).run()
    }
    addWork('w1', 'completed')
    db.insert(sentimentResults).values({ workItemId: 'w1', projectId: PROJECT_ID, outcome: 'favorable', result: {}, completedAt: ago(3) }).run()
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({ state: 'ready', stored: { checks: 1 }, lastUpdatedAt: ago(3) })

    addWork('w2', 'pending')
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({
      state: 'stale',
      reason: `1 answer is still waiting for a rating; the latest rated check is from ${ago(3).slice(0, 10)}.`,
    })
  })

  it('reads sentiment as behind while the project stays on an earlier evaluator, which rates no new check', async () => {
    const current = createSentimentEvaluationDefinition()
    for (const [id, definition] of [['def-old', { ...current, identityVersion: 'qualified-subject-v3' }], ['def-new', current]] as const) {
      db.insert(sentimentDefinitions).values({ id, contentHash: id, requestedModel: definition.requestedModel, definition, createdAt: ago(10) }).run()
    }
    db.insert(sentimentSettings).values({ projectId: PROJECT_ID, enabled: true, evaluationDefinitionId: 'def-old', configuration: {}, updatedAt: ago(10) }).run()
    const waiting = 'The sentiment evaluator changed, so new checks are not rated until sentiment is turned on again.'
    const nextStep = 'An operator can turn sentiment on (canonry_sentiment_configure).'
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({ state: 'empty', reason: waiting, nextStep })

    const runId = addRun({ createdAt: ago(3) })
    addSnapshot(runId, 'w1')
    db.insert(sentimentWorkItems).values({ id: 'w1', projectId: PROJECT_ID, runId, snapshotId: `snap-${runId}-w1`, sourceTextHash: 's', subjectHash: 'b', evaluationDefinitionId: 'def-old', enablementEpoch: 0, input: {}, edges: [], status: 'completed', createdAt: ago(3), updatedAt: ago(3) }).run()
    db.insert(sentimentResults).values({ workItemId: 'w1', projectId: PROJECT_ID, outcome: 'favorable', result: {}, completedAt: ago(3) }).run()
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({
      state: 'stale', reason: `${waiting} Earlier ratings stay stored; the latest rated check is from ${ago(3).slice(0, 10)}.`, nextStep, stored: { checks: 1 }, lastUpdatedAt: ago(3),
    })

    // Turned on again: the same stored rating is current.
    db.update(sentimentSettings).set({ evaluationDefinitionId: 'def-new' }).run()
    expect(signal((await read('?signals=sentiment')).body, 'sentiment')).toMatchObject({ state: 'ready', reason: null, lastUpdatedAt: ago(3) })
  })

  it('refuses half a period, a reversed period and an unknown signal', async () => {
    const half = await read('?from=2026-11-01')
    expect(half.status).toBe(400)
    expect(half.body.error?.message).toContain('Pass both from and to')
    expect((await read('?from=2026-11-10&to=2026-11-01')).status).toBe(400)
    const unknown = await read('?signals=ai-answers,ad-spend')
    expect(unknown.status).toBe(400)
    expect((await read('?signals=ai-answers,backlinks')).body.signals.map(item => item.signal)).toEqual(['ai-answers', 'backlinks'])
  })

  it('never writes', async () => {
    const before = db.$client.prepare('select count(*) as n from audit_log').get()
    await read('?from=2026-11-01&to=2026-11-29')
    expect(db.$client.prepare('select count(*) as n from audit_log').get()).toEqual(before)
  })
})

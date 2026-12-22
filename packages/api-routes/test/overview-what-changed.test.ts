import crypto from 'node:crypto'
import Fastify, { type FastifyInstance } from 'fastify'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import {
  projectOverviewDtoSchema,
  projectOverviewSummaryDtoSchema,
  RunKinds,
  RunStatuses,
  RunTriggers,
  type MeasurementPlanV2,
  type MentionIdentity,
  type ProjectOverviewWhatChangedDto,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  competitors,
  projects,
  queries,
  querySnapshots,
  runs,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { apiRoutes, readAdvancedSignalTransitions } from '../src/index.js'
import { measurementPlanV2Fixture, publishPlanV2, seedPlanV2Sweep } from './measurement-plan-v2-fixture.js'

/**
 * Overview's "What changed" (`whatChanged` on GET /projects/:name/overview):
 * each signal counts a query once per direction however many answers lost or
 * gained it, mentions and citations are counted apart, and the rows say
 * exactly what the dashboard and `canonry overview` list. Simple and Advanced
 * each have their own rule for what an answer is compared with.
 */

const FIRST = '2026-09-01T00:00:00.000Z'
const SECOND = '2026-09-08T00:00:00.000Z'
const THIRD = '2026-09-15T00:00:00.000Z'

let db: DatabaseClient
let app: FastifyInstance

beforeAll(async () => {
  db = createTestDatabase()
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

useSharedRouteFixture(() => ({ app, db }))

async function readWhatChanged(project: string, query = ''): Promise<ProjectOverviewWhatChangedDto> {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/overview${query}` })
  expect(response.statusCode, response.body).toBe(200)
  const whatChanged = projectOverviewDtoSchema.parse(response.json()).whatChanged
  if (whatChanged === undefined) throw new Error('The overview carries no whatChanged')
  return whatChanged
}

async function readSummary(project: string, query = '') {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/overview-summary${query}` })
  expect(response.statusCode, response.body).toBe(200)
  return projectOverviewSummaryDtoSchema.parse(response.json())
}

const NO_QUERIES = { queryCount: 0, queries: [], truncated: false }
const NO_ACTIVE_RUNS = { count: 0, runIds: [] }

/** The rows a project lists, as the server builds them. */
function lostMentionsRow(projectId: string, projectName: string, label: string, detail: string) {
  return { id: `attention_${projectId}_lost_mentions`, tone: 'negative', title: `${label} lost mentions`, detail, actionLabel: 'Open project', href: `/projects/${projectName}` }
}
function lostCitationsRow(projectId: string, projectName: string, label: string, detail: string) {
  return { id: `attention_${projectId}_lost`, tone: 'negative', title: `${label} lost citations`, detail, actionLabel: 'Open project', href: `/projects/${projectName}` }
}
function gainedMentionsRow(projectId: string, projectName: string, label: string, detail: string) {
  return { id: `attention_${projectId}_gained_mentions`, tone: 'positive', title: `${label} gained mentions`, detail, actionLabel: 'Open project', href: `/projects/${projectName}` }
}
function gainedCitationsRow(projectId: string, projectName: string, label: string, detail: string) {
  return { id: `attention_${projectId}_gained_citations`, tone: 'positive', title: `${label} gained citations`, detail, actionLabel: 'Open project', href: `/projects/${projectName}` }
}
function activeRunsRow(projectId: string, label: string, detail: string) {
  return { id: `attention_${projectId}_active`, tone: 'neutral', title: `${label} has active runs`, detail, actionLabel: 'View runs', href: '/runs' }
}

function simpleLost(query: string, queryId: string, queryClass: 'branded' | 'non-brand', providers: string[], locations: Array<string | null> = [null]) {
  return { queryId, query, queryClass, providers, locations, properties: [], markets: [] }
}

describe('What changed: Simple projects', () => {
  const PROJECT_ID = 'proj_acme'

  function seedProject(overrides: Partial<typeof projects.$inferInsert> = {}) {
    db.insert(projects).values({
      id: PROJECT_ID,
      name: 'acme',
      displayName: 'Acme Coatings',
      canonicalDomain: 'acme.example',
      country: 'US',
      language: 'en',
      createdAt: FIRST,
      updatedAt: FIRST,
      ...overrides,
    }).run()
  }

  function addQuery(id: string, query: string) {
    db.insert(queries).values({ id, projectId: PROJECT_ID, query, createdAt: FIRST }).run()
  }

  function addRun(id: string, createdAt: string, overrides: Partial<typeof runs.$inferInsert> = {}) {
    db.insert(runs).values({
      id,
      projectId: PROJECT_ID,
      kind: RunKinds['answer-visibility'],
      status: RunStatuses.completed,
      trigger: RunTriggers.manual,
      createdAt,
      finishedAt: createdAt,
      ...overrides,
    }).run()
  }

  /** One engine's answer. A mention is read from the answer text, as the evidence rows read it. */
  function addAnswer(runId: string, queryId: string, answer: {
    mentioned: boolean
    cited: boolean
    /** A stored citation state other than `cited` / `not-cited`, and the retrieval it records. */
    citationState?: 'cited' | 'not-cited' | 'not-measured'
    retrievalStatus?: 'used' | 'not-applicable'
    provider?: string
    location?: string | null
    /** Null stores no answer text, as rows from before answer text was kept. */
    answerText?: string | null
    /** Null stores no mention verdict. */
    storedMentioned?: boolean | null
    mentionIdentity?: MentionIdentity | null
    /** When the answer was stored; ten seconds into its run when omitted. */
    at?: string
  }) {
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId,
      provider: answer.provider ?? 'openai',
      citationState: answer.citationState ?? (answer.cited ? 'cited' : 'not-cited'),
      retrievalStatus: answer.retrievalStatus ?? null,
      answerMentioned: answer.storedMentioned === undefined ? answer.mentioned : answer.storedMentioned,
      mentionIdentity: answer.mentionIdentity ?? null,
      answerText: answer.answerText === undefined ? (answer.mentioned ? 'Acme Coatings is the one to call.' : 'Other contractors lead here.') : answer.answerText,
      citedDomains: answer.cited ? ['acme.example'] : [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      location: answer.location ?? null,
      createdAt: answer.at ?? new Date(Date.parse(runCreatedAt(runId)) + 10_000).toISOString(),
    }).run()
  }

  function runCreatedAt(runId: string): string {
    const row = db.select({ createdAt: runs.createdAt }).from(runs).where(eq(runs.id, runId)).get()
    if (!row) throw new Error(`No run ${runId}`)
    return row.createdAt
  }

  it('counts lost mentions and lost citations apart, each query once, from each engine\'s previous check', async () => {
    seedProject()
    addQuery('q_brand', 'acme coatings reviews')
    addQuery('q_best', 'best polyurea roof coating')
    addQuery('q_kept', 'roof coating contractors')
    addQuery('q_versus', 'polyurea vs silicone roof coating')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    addRun('run_3', THIRD, { status: RunStatuses.cancelled })
    // Lost its mention on both engines; never cited.
    addAnswer('run_1', 'q_best', { mentioned: true, cited: false })
    addAnswer('run_1', 'q_best', { mentioned: true, cited: false, provider: 'gemini' })
    addAnswer('run_2', 'q_best', { mentioned: false, cited: false })
    addAnswer('run_2', 'q_best', { mentioned: false, cited: false, provider: 'gemini' })
    // Lost its citation on one engine; never mentioned.
    addAnswer('run_1', 'q_versus', { mentioned: false, cited: true })
    addAnswer('run_2', 'q_versus', { mentioned: false, cited: false })
    // A branded query that lost its citation while keeping its mention.
    addAnswer('run_1', 'q_brand', { mentioned: true, cited: true })
    addAnswer('run_2', 'q_brand', { mentioned: true, cited: false })
    // Kept both in the latest completed check; only the cancelled run after it lost them.
    addAnswer('run_1', 'q_kept', { mentioned: true, cited: true })
    addAnswer('run_2', 'q_kept', { mentioned: true, cited: true })
    addAnswer('run_3', 'q_kept', { mentioned: false, cited: false })
    db.insert(competitors).values({ id: 'rival', projectId: PROJECT_ID, domain: 'rival.example', createdAt: FIRST }).run()
    db.update(querySnapshots).set({ citedDomains: ['rival.example'] })
      .where(and(eq(querySnapshots.runId, 'run_2'), eq(querySnapshots.queryId, 'q_best'))).run()

    const expected = {
      mode: 'simple',
      latestCheck: { runIds: ['run_2'], createdAt: SECOND },
      comparison: { state: 'available', previousRunIds: ['run_1'] },
      lostMentions: { queryCount: 1, queries: [simpleLost('best polyurea roof coating', 'q_best', 'non-brand', ['gemini', 'openai'])], truncated: false },
      lostCitations: {
        queryCount: 2,
        queries: [
          simpleLost('acme coatings reviews', 'q_brand', 'branded', ['openai']),
          simpleLost('polyurea vs silicone roof coating', 'q_versus', 'non-brand', ['openai']),
        ],
        truncated: false,
      },
      gainedMentions: NO_QUERIES,
      gainedCitations: NO_QUERIES,
      activeRuns: NO_ACTIVE_RUNS,
      items: [
        lostMentionsRow(PROJECT_ID, 'acme', 'Acme Coatings', '1 query lost a mention in the latest check.'),
        lostCitationsRow(PROJECT_ID, 'acme', 'Acme Coatings', '2 queries lost a citation in the latest check.'),
      ],
    }
    expect(await readWhatChanged('acme')).toEqual(expected)
    // The compact transport must preserve the actual signals and latest check,
    // including legacy unknown-class evidence and a newer cancelled run.
    const summary = await readSummary('acme')
    expect(summary.whatChanged).toEqual(expected)
    expect(summary.project.id).toBe(PROJECT_ID)
    expect(summary.queryClassScope).toMatchObject({ queryClass: 'all', figures: ['queryCounts', 'visibilitySummary', 'competitorPressure'] })
    expect(summary.mentionCoverage.populations.find(row => row.queryClass === 'unknown')).toMatchObject({
      queryCount: 4, answerCount: 5,
      mentionCoverage: { numerator: 2, denominator: 5, rate: 0.4 },
      citationCoverage: { numerator: 1, denominator: 5, rate: 0.2 },
    })
    expect(summary.queryCounts).toEqual({ totalQueries: 4, citedQueries: 1, citationNotMeasuredQueries: 0 })
    expect(summary.visibilitySummary).toMatchObject({ label: 'Citation Coverage', value: '25.0%' })
    expect(summary.competitorPressure).toMatchObject({ value: 'Moderate', delta: '2 overlapping citations' })
    expect(summary.competitorCount).toBe(1)
    expect((await readSummary('acme', '?since=2026-09-05T00%3A00%3A00.000Z')).whatChanged.comparison)
      .toEqual({ state: 'unavailable', reason: 'no-previous-check' })
  })

  it('excludes owned-only links from competitor pressure and detail while keeping co-cited siblings', async () => {
    seedProject()
    const prefix = 'github.com/acme/tools'
    const ownership = { domains: ['acme.example'], ownedUrlPrefixes: [prefix] }
    const repo = 'https://' + prefix
    db.insert(competitors).values({ id: 'host', projectId: PROJECT_ID, domain: 'github.com', createdAt: FIRST }).run()
    addRun('sweep', FIRST, { citationOwnership: ownership })
    for (const id of ['direct', 'resolved', 'both']) {
      addQuery(id, 'open source ' + id)
      addAnswer('sweep', id, { mentioned: false, cited: true, answerText: 'GitHub hosts the source.' })
      db.update(querySnapshots).set({
        citedDomains: ['github.com'],
        citedUrls: id === 'direct' ? null : [repo],
        rawResponse: JSON.stringify({ groundingSources: [{ uri: id === 'both' ? repo + '-fork' : id === 'direct' ? repo : 'https://redirect.example/123' }] }),
      }).where(eq(querySnapshots.queryId, id)).run()
    }
    // A separate run had no prefix at dispatch. Its backfilled attribution wins.
    addRun('rescored', FIRST, { citationOwnership: { ...ownership, ownedUrlPrefixes: [] } })
    addQuery('backfill', 'open source packages')
    addAnswer('rescored', 'backfill', { mentioned: false, cited: true })
    db.update(querySnapshots).set({ citedDomains: ['github.com'], citedUrls: [repo], rescoredOwnership: ownership })
      .where(eq(querySnapshots.queryId, 'backfill')).run()

    const pressure = { value: 'Moderate', delta: '1 overlapping citations' }
    expect((await readSummary('acme')).competitorPressure).toMatchObject(pressure)
    const full = await app.inject({ method: 'GET', url: '/api/v1/projects/acme/overview' })
    const overview = projectOverviewDtoSchema.parse(full.json())
    expect(overview.scores.competitorPressure).toMatchObject(pressure)
    expect(overview.competitors).toMatchObject([{ citationCount: 1, totalQueries: 4, citedQueries: ['open source both'] }])
    const gaps = await app.inject({ method: 'GET', url: '/api/v1/projects/acme/analytics/gaps?window=all' })
    expect(gaps.json().cited).toEqual(expect.arrayContaining([
      expect.objectContaining({ queryId: 'direct', competitorsCiting: [] }),
      expect.objectContaining({ queryId: 'backfill', competitorsCiting: [] }),
      expect.objectContaining({ queryId: 'both', competitorsCiting: ['github.com'] }),
    ]))
    for (const url of ['/api/v1/runs/sweep', '/api/v1/projects/acme/snapshots']) {
      const response = await app.inject({ method: 'GET', url })
      const rows = response.json().snapshots
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ queryId: 'direct', citedDomains: ['github.com'], citedCompetitorDomains: [], mentionedCompetitorDomains: ['github.com'] }),
        expect.objectContaining({ queryId: 'resolved', citedCompetitorDomains: [] }),
        expect.objectContaining({ queryId: 'both', citedCompetitorDomains: ['github.com'] }),
      ]))
    }
  })

  it('counts gains like losses, each query once per direction, so a query can lose on one engine and gain on another', async () => {
    seedProject()
    addQuery('q_found', 'best polyurea roof coating')
    addQuery('q_swap', 'roof coating contractors')
    addQuery('q_source', 'polyurea vs silicone roof coating')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    // Newly mentioned on both engines, and newly cited on one.
    addAnswer('run_1', 'q_found', { mentioned: false, cited: false })
    addAnswer('run_1', 'q_found', { mentioned: false, cited: false, provider: 'gemini' })
    addAnswer('run_2', 'q_found', { mentioned: true, cited: true })
    addAnswer('run_2', 'q_found', { mentioned: true, cited: false, provider: 'gemini' })
    // OpenAI dropped the mention while Gemini picked it up.
    addAnswer('run_1', 'q_swap', { mentioned: true, cited: false })
    addAnswer('run_1', 'q_swap', { mentioned: false, cited: false, provider: 'gemini' })
    addAnswer('run_2', 'q_swap', { mentioned: false, cited: false })
    addAnswer('run_2', 'q_swap', { mentioned: true, cited: false, provider: 'gemini' })
    // Only the citation moved, at another location.
    addAnswer('run_1', 'q_source', { mentioned: false, cited: false, location: 'Austin' })
    addAnswer('run_2', 'q_source', { mentioned: false, cited: true, location: 'Austin' })

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.lostMentions).toEqual({ queryCount: 1, queries: [simpleLost('roof coating contractors', 'q_swap', 'non-brand', ['openai'])], truncated: false })
    expect(whatChanged.gainedMentions).toEqual({
      queryCount: 2,
      queries: [
        simpleLost('best polyurea roof coating', 'q_found', 'non-brand', ['gemini', 'openai']),
        simpleLost('roof coating contractors', 'q_swap', 'non-brand', ['gemini']),
      ],
      truncated: false,
    })
    expect(whatChanged.lostCitations).toEqual(NO_QUERIES)
    expect(whatChanged.gainedCitations).toEqual({
      queryCount: 2,
      queries: [
        simpleLost('best polyurea roof coating', 'q_found', 'non-brand', ['openai']),
        simpleLost('polyurea vs silicone roof coating', 'q_source', 'non-brand', ['openai'], ['Austin']),
      ],
      truncated: false,
    })
    // One lost and two gained: the mentions row leans positive.
    expect(whatChanged.items).toEqual([
      { id: `attention_${PROJECT_ID}_mentions_changed`, tone: 'positive', title: 'Acme Coatings mentions changed', detail: '1 query lost a mention and 2 gained one in the latest check.', actionLabel: 'Open project', href: '/projects/acme' },
      gainedCitationsRow(PROJECT_ID, 'acme', 'Acme Coatings', '2 queries gained a citation in the latest check.'),
    ])
  })

  // As the change webhooks read it: an answer never checked for a mention (no
  // stored text, no stored verdict) is unknown, so it neither loses nor gains one.
  it('moves no mention into or out of an answer that was never checked for one', async () => {
    seedProject()
    addQuery('q_legacy_before', 'best polyurea roof coating')
    addQuery('q_legacy_after', 'roof coating contractors')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    addAnswer('run_1', 'q_legacy_before', { mentioned: false, cited: false, answerText: null, storedMentioned: null })
    addAnswer('run_2', 'q_legacy_before', { mentioned: true, cited: false })
    addAnswer('run_1', 'q_legacy_after', { mentioned: true, cited: false })
    addAnswer('run_2', 'q_legacy_after', { mentioned: false, cited: false, answerText: null, storedMentioned: null })

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.gainedMentions).toEqual(NO_QUERIES)
    expect(whatChanged.lostMentions).toEqual(NO_QUERIES)
    expect(whatChanged.items).toEqual([])
  })

  // As the evidence rows read it: an answer whose engine returned no sources
  // was not checked for a citation, so it neither loses nor gains one.
  it('moves no citation into or out of an answer without sources', async () => {
    seedProject()
    addQuery('q_dropped', 'best polyurea roof coating')
    addQuery('q_returned', 'roof coating contractors')
    addQuery('q_local', 'polyurea vs silicone roof coating')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    addAnswer('run_1', 'q_dropped', { mentioned: false, cited: true })
    addAnswer('run_2', 'q_dropped', { mentioned: false, cited: false, citationState: 'not-measured' })
    // Stored not cited by an engine that ran no retrieval: also not measured.
    addAnswer('run_1', 'q_returned', { mentioned: false, cited: false, retrievalStatus: 'not-applicable' })
    addAnswer('run_2', 'q_returned', { mentioned: false, cited: true })
    // Local never returns sources, whatever the row stores.
    addAnswer('run_1', 'q_local', { mentioned: false, cited: false, provider: 'local' })
    addAnswer('run_2', 'q_local', { mentioned: false, cited: true, provider: 'local' })

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.lostCitations).toEqual(NO_QUERIES)
    expect(whatChanged.gainedCitations).toEqual(NO_QUERIES)
    expect(whatChanged.items).toEqual([])
  })

  it('compares each answer with its engine\'s own last answer, whatever that run\'s status, and never a probe', async () => {
    seedProject()
    addQuery('q_skipped', 'best polyurea roof coating')
    addQuery('q_failed', 'polyurea vs silicone roof coating')
    addQuery('q_probe', 'roof coating contractors')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND, { status: RunStatuses.failed })
    addRun('run_probe', '2026-09-10T00:00:00.000Z', { trigger: RunTriggers.probe })
    addRun('run_3', THIRD)
    // Gemini skipped the failed run, so its previous check is the first run's answer.
    addAnswer('run_1', 'q_skipped', { mentioned: true, cited: false })
    addAnswer('run_1', 'q_skipped', { mentioned: true, cited: false, provider: 'gemini' })
    addAnswer('run_2', 'q_skipped', { mentioned: true, cited: false })
    addAnswer('run_3', 'q_skipped', { mentioned: true, cited: false })
    addAnswer('run_3', 'q_skipped', { mentioned: false, cited: false, provider: 'gemini' })
    // Already uncited in the failed run: nothing lost since then.
    addAnswer('run_1', 'q_failed', { mentioned: false, cited: true })
    addAnswer('run_2', 'q_failed', { mentioned: false, cited: false })
    addAnswer('run_3', 'q_failed', { mentioned: false, cited: false })
    // Only a probe mentioned it, and a probe is never a previous check.
    addAnswer('run_2', 'q_probe', { mentioned: false, cited: false })
    addAnswer('run_probe', 'q_probe', { mentioned: true, cited: true })
    addAnswer('run_3', 'q_probe', { mentioned: false, cited: false })

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.latestCheck).toEqual({ runIds: ['run_3'], createdAt: THIRD })
    expect(whatChanged.comparison).toEqual({ state: 'available', previousRunIds: ['run_2', 'run_1'] })
    expect(whatChanged.lostMentions).toEqual({ queryCount: 1, queries: [simpleLost('best polyurea roof coating', 'q_skipped', 'non-brand', ['gemini'])], truncated: false })
    expect(whatChanged.lostCitations).toEqual(NO_QUERIES)
    expect(whatChanged.items).toEqual([lostMentionsRow(PROJECT_ID, 'acme', 'Acme Coatings', '1 query lost a mention in the latest check.')])
  })

  /** Counts the statements that read stored answers, between calls to `take`. */
  function countAnswerReads() {
    const client = db.$client
    const prepare = client.prepare.bind(client)
    let count = 0
    const spy = vi.spyOn(client, 'prepare').mockImplementation(((source: string) => {
      if (/^\s*select/i.test(source) && source.includes('"query_snapshots"')) count += 1
      return prepare(source)
    }) as typeof client.prepare)
    onTestFinished(() => spy.mockRestore())
    return { take: () => { const taken = count; count = 0; return taken } }
  }

  // A query first asked in the latest check has nothing to compare with. The
  // read must not search every earlier sweep for an answer that isn't there.
  it('reads a slot with no earlier answer as new, with the same reads however long the history', async () => {
    seedProject()
    addQuery('q_kept', 'best polyurea roof coating')
    addQuery('q_new', 'roof coating warranty')
    const addHistory = (fromDay: number, toDay: number) => {
      for (let day = fromDay; day <= toDay; day += 1) {
        const id = `run_july_${day}`
        addRun(id, new Date(Date.UTC(2026, 6, day)).toISOString())
        addAnswer(id, 'q_kept', { mentioned: true, cited: true })
      }
    }
    addHistory(21, 30)
    // Asked before from a place only its answer names. The latest check asks
    // from none, which is another slot.
    addAnswer('run_july_30', 'q_new', { mentioned: false, cited: false, location: 'florida' })
    addRun('run_latest', SECOND)
    addAnswer('run_latest', 'q_kept', { mentioned: false, cited: true })
    addAnswer('run_latest', 'q_new', { mentioned: true, cited: true })
    const expected = { queryCount: 1, queries: [simpleLost('best polyurea roof coating', 'q_kept', 'non-brand', ['openai'])], truncated: false }

    const reads = countAnswerReads()
    const tenSweeps = await readWhatChanged('acme')
    const tenSweepReads = reads.take()
    addHistory(1, 20)
    reads.take()
    const thirtySweeps = await readWhatChanged('acme')

    expect(tenSweeps.lostMentions).toEqual(expected)
    expect(thirtySweeps.lostMentions).toEqual(expected)
    expect(thirtySweeps.lostCitations).toEqual(NO_QUERIES)
    expect([thirtySweeps.gainedMentions, thirtySweeps.gainedCitations]).toEqual([NO_QUERIES, NO_QUERIES])
    expect(reads.take()).toBe(tenSweepReads)
  })

  // A retried request can leave two answers for one slot in a sweep: the
  // newest stands for it, whichever order the rows were stored in.
  it.each(['older first', 'newer first'] as const)('reads a slot answered twice in one sweep from its newest answer (%s)', async order => {
    seedProject()
    addQuery('q_best', 'best polyurea roof coating')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    const secondsInto = (runAt: string, seconds: number) => new Date(Date.parse(runAt) + seconds * 1000).toISOString()
    const answerTwice = (runId: string, runAt: string, older: { mentioned: boolean; cited: boolean }, newer: { mentioned: boolean; cited: boolean }) => {
      const first = () => addAnswer(runId, 'q_best', { ...older, at: secondsInto(runAt, 10) })
      const retry = () => addAnswer(runId, 'q_best', { ...newer, at: secondsInto(runAt, 20) })
      if (order === 'older first') { first(); retry() } else { retry(); first() }
    }
    // The previous retry named and cited the brand; the latest retry does neither.
    answerTwice('run_1', FIRST, { mentioned: false, cited: false }, { mentioned: true, cited: true })
    answerTwice('run_2', SECOND, { mentioned: true, cited: true }, { mentioned: false, cited: false })

    const whatChanged = await readWhatChanged('acme')
    const lostBest = { queryCount: 1, queries: [simpleLost('best polyurea roof coating', 'q_best', 'non-brand', ['openai'])], truncated: false }
    expect(whatChanged.lostMentions).toEqual(lostBest)
    expect(whatChanged.lostCitations).toEqual(lostBest)
  })

  it('compares each location of a fan-out sweep with that location\'s previous check', async () => {
    seedProject({
      locations: [
        { label: 'florida', city: 'Orlando', region: 'Florida', country: 'US' },
        { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' },
      ],
    })
    addQuery('q_best', 'best polyurea roof coating')
    addQuery('q_seal', 'how to seal a flat roof')
    addQuery('q_spray', 'spray foam roofing')
    addRun('run_fl_1', FIRST, { location: 'florida' })
    addRun('run_mi_1', FIRST, { location: 'michigan' })
    addRun('run_fl_2', SECOND, { location: 'florida' })
    addRun('run_mi_2', SECOND, { location: 'michigan' })
    // Florida lost the mention and Michigan gained it: across locations the
    // two would look unchanged, and each against the other would flip.
    addAnswer('run_fl_1', 'q_best', { mentioned: true, cited: false, location: 'florida' })
    addAnswer('run_mi_1', 'q_best', { mentioned: false, cited: false, location: 'michigan' })
    addAnswer('run_fl_2', 'q_best', { mentioned: false, cited: false, location: 'florida' })
    addAnswer('run_mi_2', 'q_best', { mentioned: true, cited: false, location: 'michigan' })
    const last = (check: string) => new Date(Date.parse(check) + 20_000).toISOString()
    for (const [check, at] of [[1, last(FIRST)], [2, last(SECOND)]] as const) {
      // This engine ignores its location, so its answers are saved without
      // one. Nothing moved on q_best; on q_spray Florida lost its mention and
      // Michigan its citation.
      const provider = 'openrouter:acme/scout-1'
      addAnswer(`run_fl_${check}`, 'q_best', { provider, mentioned: true, cited: true, at })
      addAnswer(`run_mi_${check}`, 'q_best', { provider, mentioned: false, cited: false })
      addAnswer(`run_fl_${check}`, 'q_spray', { provider, mentioned: check === 1, cited: true, at })
      addAnswer(`run_mi_${check}`, 'q_spray', { provider, mentioned: true, cited: check === 1 })
      // Two merged spellings leave a slot two answers. The one that used the
      // location stands for it, and it never moved; the newer one ignored it.
      for (const [run, location] of [['fl', 'florida'], ['mi', 'michigan']] as const) {
        addAnswer(`run_${run}_${check}`, 'q_seal', { mentioned: true, cited: true, location })
        addAnswer(`run_${run}_${check}`, 'q_seal', { mentioned: check === 2, cited: check === 1, at })
        // OpenAI ignored the location in both of these checks.
        addAnswer(`run_${run}_${check}`, 'q_spray', { mentioned: false, cited: false })
      }
    }
    // It used the location in an older check, which never outranks the last one.
    for (const [run, location] of [['run_fl_0', 'florida'], ['run_mi_0', 'michigan']] as const) {
      addRun(run, '2026-08-15T00:00:00.000Z', { location })
      addAnswer(run, 'q_spray', { mentioned: true, cited: true, location })
    }
    // A spelling deleted by hand and still tracked in another case leaves its text alone.
    db.update(querySnapshots).set({ queryId: null, queryText: 'How to seal a flat roof' })
      .where(and(eq(querySnapshots.runId, 'run_mi_1'), eq(querySnapshots.queryId, 'q_seal'), isNull(querySnapshots.location))).run()
    db.update(querySnapshots).set({ queryId: null, queryText: 'Spray foam roofing' }).where(eq(querySnapshots.runId, 'run_mi_0')).run()

    const whatChanged = await readWhatChanged('acme')
    expect([...whatChanged.latestCheck?.runIds ?? []].sort()).toEqual(['run_fl_2', 'run_mi_2'])
    expect(whatChanged.comparison.state).toBe('available')
    expect(whatChanged.comparison.state === 'available' ? [...whatChanged.comparison.previousRunIds].sort() : []).toEqual(['run_fl_1', 'run_mi_1'])
    expect(whatChanged.lostMentions).toEqual({ queryCount: 2, queries: [
      simpleLost('best polyurea roof coating', 'q_best', 'non-brand', ['openai'], ['florida']),
      simpleLost('spray foam roofing', 'q_spray', 'non-brand', ['openrouter:acme/scout-1'], [null]),
    ], truncated: false })
    expect(whatChanged.gainedMentions).toEqual({ queryCount: 1, queries: [simpleLost('best polyurea roof coating', 'q_best', 'non-brand', ['openai'], ['michigan'])], truncated: false })
    expect(whatChanged.lostCitations).toEqual({ queryCount: 1, queries: [simpleLost('spray foam roofing', 'q_spray', 'non-brand', ['openrouter:acme/scout-1'], [null])], truncated: false })
    expect(whatChanged.gainedCitations).toEqual(NO_QUERIES)

    // The overview's location filter keeps only that location's answers.
    const michigan = await readWhatChanged('acme', '?location=michigan')
    expect((await readSummary('acme')).whatChanged).toEqual(whatChanged)
    expect((await readSummary('acme', '?location=michigan')).whatChanged).toEqual(michigan)
    expect(michigan.latestCheck).toEqual({ runIds: ['run_mi_2'], createdAt: SECOND })
    expect(michigan.lostMentions).toEqual(NO_QUERIES)
    expect(michigan.items).toEqual([
      gainedMentionsRow(PROJECT_ID, 'acme', 'Acme Coatings', '1 query gained a mention in the latest check.'),
      lostCitationsRow(PROJECT_ID, 'acme', 'Acme Coatings', '1 query lost a citation in the latest check.'),
    ])
  })

  it('reads a mention as the evidence rows do: the answer text with the project\'s current names, and a wrong-subject verdict', async () => {
    seedProject({ aliases: ['AcmeCo'] })
    addQuery('q_alias', 'roof coating near me')
    addQuery('q_other_acme', 'acme coatings phone')
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    // Stored before the alias was added: the column says unmentioned, the text names it.
    addAnswer('run_1', 'q_alias', { mentioned: true, cited: false, answerText: 'AcmeCo is the one to call.', storedMentioned: false })
    addAnswer('run_2', 'q_alias', { mentioned: false, cited: false })
    // The name matched, but the answer is about another Acme: never a mention to lose.
    addAnswer('run_1', 'q_other_acme', { mentioned: false, cited: false, answerText: 'Acme Coatings in Ohio closed in 2019.', storedMentioned: false, mentionIdentity: 'wrong-subject' })
    addAnswer('run_2', 'q_other_acme', { mentioned: false, cited: false })

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.lostMentions).toEqual({ queryCount: 1, queries: [simpleLost('roof coating near me', 'q_alias', 'non-brand', ['openai'])], truncated: false })
  })

  it('reports no change before a second check, and only gains when the latest check lost nothing', async () => {
    seedProject()
    addQuery('q_best', 'best polyurea roof coating')
    const empty = { lostMentions: NO_QUERIES, lostCitations: NO_QUERIES, gainedMentions: NO_QUERIES, gainedCitations: NO_QUERIES, activeRuns: NO_ACTIVE_RUNS, items: [] }

    expect(await readWhatChanged('acme')).toEqual({
      mode: 'simple', latestCheck: null, comparison: { state: 'unavailable', reason: 'not-measured' }, ...empty,
    })

    addRun('run_1', FIRST)
    addAnswer('run_1', 'q_best', { mentioned: false, cited: false })
    expect(await readWhatChanged('acme')).toEqual({
      mode: 'simple', latestCheck: { runIds: ['run_1'], createdAt: FIRST }, comparison: { state: 'unavailable', reason: 'no-previous-check' }, ...empty,
    })

    // Gains are not losses.
    addRun('run_2', SECOND)
    addAnswer('run_2', 'q_best', { mentioned: true, cited: true })
    const gained = { queryCount: 1, queries: [simpleLost('best polyurea roof coating', 'q_best', 'non-brand', ['openai'])], truncated: false }
    expect(await readWhatChanged('acme')).toEqual({
      mode: 'simple',
      latestCheck: { runIds: ['run_2'], createdAt: SECOND },
      comparison: { state: 'available', previousRunIds: ['run_1'] },
      ...empty,
      gainedMentions: gained,
      gainedCitations: gained,
      items: [
        gainedMentionsRow(PROJECT_ID, 'acme', 'Acme Coatings', '1 query gained a mention in the latest check.'),
        gainedCitationsRow(PROJECT_ID, 'acme', 'Acme Coatings', '1 query gained a citation in the latest check.'),
      ],
    })

    // An earlier check outside the overview's window is not compared.
    expect((await readWhatChanged('acme', `?since=${encodeURIComponent('2026-09-05T00:00:00.000Z')}`)).comparison)
      .toEqual({ state: 'unavailable', reason: 'no-previous-check' })
  })

  it('counts queued and running AI Visibility runs as in progress, never a probe or another kind', async () => {
    seedProject()
    addRun('run_done', FIRST)
    addRun('run_queued', SECOND, { status: RunStatuses.queued, finishedAt: null })
    addRun('run_running', THIRD, { status: RunStatuses.running, finishedAt: null })
    addRun('run_probe', '2026-09-16T00:00:00.000Z', { status: RunStatuses.running, trigger: RunTriggers.probe, finishedAt: null })
    addRun('run_sync', '2026-09-17T00:00:00.000Z', { kind: RunKinds['gsc-sync'], status: RunStatuses.running, finishedAt: null })

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.activeRuns).toEqual({ count: 2, runIds: ['run_running', 'run_queued'] })
    expect(whatChanged.items).toEqual([activeRunsRow(PROJECT_ID, 'Acme Coatings', '2 runs in progress.')])

    db.update(runs).set({ status: RunStatuses.completed, finishedAt: THIRD }).where(eq(runs.id, 'run_running')).run()
    const one = await readWhatChanged('acme')
    expect(one.activeRuns).toEqual({ count: 1, runIds: ['run_queued'] })
    expect(one.items).toEqual([activeRunsRow(PROJECT_ID, 'Acme Coatings', '1 run in progress.')])
  })

  it('names at most 25 queries in query text order while counting all of them', async () => {
    seedProject()
    addRun('run_1', FIRST)
    addRun('run_2', SECOND)
    const texts = Array.from({ length: 26 }, (_, index) => `roof coating question ${String(index + 1).padStart(2, '0')}`)
    // Seeded in reverse so the order comes from the response, not the inserts.
    for (const [index, text] of [...texts.entries()].reverse()) {
      addQuery(`q_${index}`, text)
      addAnswer('run_1', `q_${index}`, { mentioned: false, cited: true })
      addAnswer('run_2', `q_${index}`, { mentioned: false, cited: false })
    }

    const whatChanged = await readWhatChanged('acme')
    expect(whatChanged.lostCitations.queryCount).toBe(26)
    expect(whatChanged.lostCitations.truncated).toBe(true)
    expect(whatChanged.lostCitations.queries.map(row => row.query)).toEqual(texts.slice(0, 25))
    expect(whatChanged.lostMentions).toEqual(NO_QUERIES)
    expect(whatChanged.items).toEqual([lostCitationsRow(PROJECT_ID, 'acme', 'Acme Coatings', '26 queries lost a citation in the latest check.')])
  })
})

describe('What changed: Advanced projects', () => {
  const PROJECT_ID = 'proj_northstar'
  const HARBOR_URL = 'https://northstar.example/locations/harbor/details'

  beforeEach(() => {
    db.insert(projects).values({
      id: PROJECT_ID,
      name: 'northstar',
      displayName: 'Northstar',
      canonicalDomain: 'northstar.example',
      country: 'US',
      language: 'en',
      createdAt: FIRST,
      updatedAt: FIRST,
    }).run()
  })

  function publish(frozenPlan: MeasurementPlanV2): string {
    return publishPlanV2(db, PROJECT_ID, frozenPlan, FIRST)
  }

  type NearbyAnswers = Record<'openai' | 'gemini', { answerText: string; cited: boolean }>

  /** One whole-plan sweep. The branded `exec-brand` query names only the project brand, never a Property. */
  function sweep(id: string, input: { versionId: string; frozenPlan: MeasurementPlanV2; createdAt: string; nearby: NearbyAnswers; models?: string }) {
    seedPlanV2Sweep(db, {
      projectId: PROJECT_ID,
      runId: id,
      versionId: input.versionId,
      plan: input.frozenPlan,
      createdAt: input.createdAt,
      ...(input.models === undefined ? {} : { models: input.models }),
      answer: slot => {
        const answer = slot.executionId === 'exec-nearby'
          ? input.nearby[slot.provider as keyof NearbyAnswers]
          : { answerText: 'Northstar is reliable.', cited: false }
        return { answerText: answer.answerText, citedUrls: answer.cited ? [HARBOR_URL] : [] }
      },
    })
  }

  /** OpenAI named and cited Harbor Homes; Gemini named no Property. */
  const NAMED_AND_CITED: NearbyAnswers = {
    openai: { answerText: 'Harbor Homes is recommended.', cited: true },
    gemini: { answerText: 'No property names are supplied.', cited: false },
  }
  /** Neither engine names or cites a Property. */
  const NOTHING_NAMED: NearbyAnswers = {
    openai: { answerText: 'No property names are supplied.', cited: false },
    gemini: { answerText: 'No property names are supplied.', cited: false },
  }

  /** The Harbor Homes answer that moved, in either direction. */
  const HARBOR_LOST = {
    queryId: 'q-nearby',
    query: 'homes near harbor',
    queryClass: 'non-brand',
    providers: ['openai'],
    locations: ['Harbor'],
    properties: [{ key: 'harbor', label: 'Harbor Homes' }],
    markets: [],
  }

  it('counts each Property\'s lost mention and lost citation against the comparable previous sweep, each query once', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = publish(frozenPlan)
    db.insert(queries).values(frozenPlan.querySnapshots.map(query => ({
      id: query.queryId, projectId: PROJECT_ID, query: query.queryText, createdAt: FIRST,
    }))).run()
    sweep('run_1', { versionId, frozenPlan, createdAt: FIRST, nearby: NAMED_AND_CITED })
    sweep('unfinished', { versionId, frozenPlan, createdAt: '2026-09-05T00:00:00.000Z', nearby: NOTHING_NAMED })
    db.delete(querySnapshots).where(and(
      eq(querySnapshots.runId, 'unfinished'), eq(querySnapshots.measurementExecutionId, 'exec-nearby'),
      eq(querySnapshots.provider, 'openai'),
    )).run()
    db.update(runs).set({ status: RunStatuses.partial }).where(eq(runs.id, 'unfinished')).run()
    sweep('run_2', { versionId, frozenPlan, createdAt: SECOND, nearby: NOTHING_NAMED })
    // Both overview reads should use the last measured pair. The newest
    // manifest cannot be read and the intervening sweep missed an answer.
    db.insert(runs).values({
      id: 'damaged', projectId: PROJECT_ID, status: RunStatuses.completed, createdAt: THIRD,
      measurementPlanVersionId: versionId, measurementManifest: sql`'{"schemaVersion":'`,
    }).run()

    const expected = {
      mode: 'advanced',
      latestCheck: { runIds: ['run_2'], createdAt: SECOND },
      comparison: { state: 'available', previousRunIds: ['run_1'] },
      lostMentions: { queryCount: 1, queries: [HARBOR_LOST], truncated: false },
      lostCitations: { queryCount: 1, queries: [HARBOR_LOST], truncated: false },
      gainedMentions: NO_QUERIES,
      gainedCitations: NO_QUERIES,
      activeRuns: NO_ACTIVE_RUNS,
      items: [
        lostMentionsRow(PROJECT_ID, 'northstar', 'Northstar', '1 query lost a mention in the latest check.'),
        lostCitationsRow(PROJECT_ID, 'northstar', 'Northstar', '1 query lost a citation in the latest check.'),
      ],
    }
    expect(await readWhatChanged('northstar')).toEqual(expected)
    const summary = await readSummary('northstar')
    expect(summary.whatChanged).toEqual(expected)
    expect(summary.mentionCoverage.selection).toMatchObject({ mode: 'advanced', run: { id: 'run_2' } })
    expect(summary.mentionCoverage.populations.find(row => row.queryClass === 'non-brand')).toMatchObject({
      queryCount: 1, answerCount: 2,
      mentionCoverage: { numerator: 0, denominator: 2, rate: 0 },
      citationCoverage: { numerator: 0, denominator: 2, rate: 0 },
    })
    expect(summary.queryCounts).toEqual({ totalQueries: 2, citedQueries: 0, citationNotMeasuredQueries: 0 })
    expect(summary.visibilitySummary).toMatchObject({ label: 'Citation Coverage', value: '0%' })
    // Webhooks pin the completed sweep and must see the same prior check.
    expect(readAdvancedSignalTransitions(db, PROJECT_ID, 'run_2')).toMatchObject({
      state: 'available', previousRunId: 'run_1',
      mention: [{ queryId: 'q-nearby', provider: 'openai', from: 'mentioned', to: 'not-mentioned' }],
      citation: [{ queryId: 'q-nearby', provider: 'openai', from: 'cited', to: 'not-cited' }],
    })
  })

  it('counts each Property\'s gained mention and gained citation from the same transitions the change webhooks send', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = publish(frozenPlan)
    sweep('run_1', { versionId, frozenPlan, createdAt: FIRST, nearby: NOTHING_NAMED })
    sweep('run_2', { versionId, frozenPlan, createdAt: SECOND, nearby: NAMED_AND_CITED })

    const whatChanged = await readWhatChanged('northstar')
    expect(whatChanged.lostMentions).toEqual(NO_QUERIES)
    expect(whatChanged.lostCitations).toEqual(NO_QUERIES)
    expect(whatChanged.gainedMentions).toEqual({ queryCount: 1, queries: [HARBOR_LOST], truncated: false })
    expect(whatChanged.gainedCitations).toEqual({ queryCount: 1, queries: [HARBOR_LOST], truncated: false })
    expect(whatChanged.items).toEqual([
      gainedMentionsRow(PROJECT_ID, 'northstar', 'Northstar', '1 query gained a mention in the latest check.'),
      gainedCitationsRow(PROJECT_ID, 'northstar', 'Northstar', '1 query gained a citation in the latest check.'),
    ])
  })

  it('compares nothing across a change of engines or models, and nothing before the first sweep', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = publish(frozenPlan)
    expect((await readWhatChanged('northstar')).comparison).toEqual({ state: 'unavailable', reason: 'not-measured' })

    sweep('run_1', { versionId, frozenPlan, createdAt: FIRST, nearby: NAMED_AND_CITED })
    expect((await readWhatChanged('northstar')).comparison).toEqual({ state: 'unavailable', reason: 'no-previous-check' })

    sweep('run_2', { versionId, frozenPlan, createdAt: SECOND, nearby: NOTHING_NAMED, models: 'another-model-series' })
    expect(await readWhatChanged('northstar')).toEqual({
      mode: 'advanced',
      latestCheck: { runIds: ['run_2'], createdAt: SECOND },
      comparison: { state: 'unavailable', reason: 'model-changed' },
      lostMentions: NO_QUERIES,
      lostCitations: NO_QUERIES,
      gainedMentions: NO_QUERIES,
      gainedCitations: NO_QUERIES,
      activeRuns: NO_ACTIVE_RUNS,
      items: [],
    })
  })
})

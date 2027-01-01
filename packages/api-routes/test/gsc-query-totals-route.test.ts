import crypto from 'node:crypto'
import Fastify from 'fastify'
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
 projects, runs,
  gscSearchData, gscQueryDailyTotals, gscDailyTotals,
} from '@canonry/canonry-db'
import { AppError, gscQueryPagesDtoSchema, gscQueryTotalsDtoSchema, type GscQueryTotalRow, type GscQueryTotalsDto } from '@canonry/canonry-contracts'
import { googleRoutes } from '../src/google.js'

/**
 * `GET /projects/:name/google/gsc/query-totals` folds the stored per-(date,
 * query) Search Console rows into one row per query for a window. Every figure
 * below is fictional and chosen so the arithmetic is exact.
 */

function buildApp() {
  const db = createTestDatabase()

  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(error.toJSON())
    }
    throw error
  })
  app.register(googleRoutes, {
    getGoogleAuthConfig: () => ({ clientId: 'cid', clientSecret: 'csec' }),
    googleConnectionStore: {
      listConnections: () => [],
      getConnection: () => undefined,
      upsertConnection: (connection) => connection,
      updateConnection: () => undefined,
      deleteConnection: () => false,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })

  return { app, db }
}

const NOW = '2026-08-02T00:00:00.000Z'

describe('googleRoutes: GET /projects/:name/google/gsc/query-totals', () => {
  let context: ReturnType<typeof buildApp>
  let projectId: string
  let otherProjectId: string
  let syncRunId: string
  let otherSyncRunId: string

  function insertProject(id: string, name: string) {
    context.db.insert(projects).values({
      id, name, displayName: name, canonicalDomain: `${name}.example.com`,
      country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
    }).run()
    const runId = crypto.randomUUID()
    context.db.insert(runs).values({
      id: runId, projectId: id, kind: 'gsc-sync', status: 'completed', trigger: 'manual', createdAt: NOW,
    }).run()
    return runId
  }

  beforeAll(async () => {
    context = buildApp()
    await context.app.ready()
    projectId = crypto.randomUUID()
    otherProjectId = crypto.randomUUID()
    syncRunId = insertProject(projectId, 'widgets')
    otherSyncRunId = insertProject(otherProjectId, 'gadgets')
  })

  // The route reads stored rows only. Roll back each scenario's source history.
  beforeEach(() => { context.db.$client.exec('SAVEPOINT fixture') })
  afterEach(() => {
    vi.restoreAllMocks()
    context.db.$client.exec('ROLLBACK TO fixture; RELEASE fixture')
  })
  afterAll(async () => {
    await context.app.close()
    context.db.$client.close()
  })

  /** A row in the accurate un-dimensioned `['date','query']` table. */
  function seedAccurate(
    date: string, query: string, clicks: number, impressions: number, position: string,
    project = projectId,
  ) {
    context.db.insert(gscQueryDailyTotals).values({
      id: crypto.randomUUID(), projectId: project, date, query, clicks, impressions,
      position, syncedAt: NOW, createdAt: NOW,
    }).run()
  }

  /** A row in the legacy page-dimensioned `gsc_search_data` table. */
  function seedPage(
    date: string, query: string, page: string, clicks: number, impressions: number, position: string,
    project = projectId,
  ) {
    context.db.insert(gscSearchData).values({
      id: crypto.randomUUID(), projectId: project,
      syncRunId: project === projectId ? syncRunId : otherSyncRunId,
      date, query, page, country: 'usa', device: 'DESKTOP', clicks, impressions,
      ctr: '0', position, createdAt: NOW,
    }).run()
  }

  function seedPropertyDaily(date: string) {
    context.db.insert(gscDailyTotals).values({
      id: crypto.randomUUID(), projectId, date, clicks: 1, impressions: 1, position: '1', createdAt: NOW,
    }).run()
  }

  async function get(query: string, project = 'widgets') {
    return context.app.inject({
      method: 'GET',
      url: `/projects/${project}/google/gsc/query-totals${query ? `?${query}` : ''}`,
    })
  }

  async function body(query: string): Promise<GscQueryTotalsDto> {
    const res = await get(query)
    expect(res.statusCode).toBe(200)
    return gscQueryTotalsDtoSchema.parse(res.json())
  }

  const JULY = 'startDate=2026-07-01&endDate=2026-07-31'

  it('selects the best source independently for each project, query and date across all two-day histories', async () => {
    // One query per pair. A page day fans out to two URLs. On overlapping days
    // their inflated impressions must disappear, even under a partial backfill.
    const sources = ['none', 'pages', 'daily', 'both'] as const
    for (const first of sources) {
      for (const last of sources) {
        const query = `${first} ${last}`
        if (first === 'daily' || first === 'both') seedAccurate('2026-07-01', query, 3, 100, '10.5')
        if (first === 'pages' || first === 'both') {
          seedPage('2026-07-01', query, 'https://widgets.example.com/a', 1, 50, '10.5')
          seedPage('2026-07-01', query, 'https://widgets.example.com/b', 3, 150, '9.5')
        }
        if (last === 'daily' || last === 'both') seedAccurate('2026-07-31', query, 2, 300, '9.5')
        if (last === 'pages' || last === 'both') {
          seedPage('2026-07-31', query, 'https://widgets.example.com/a', 2, 100, '7.5')
          seedPage('2026-07-31', query, 'https://widgets.example.com/b', 4, 300, '6.5')
        }
      }
    }

    // The absent pair exists only in a different project. A foreign accurate
    // row must neither enter the sum nor suppress this project's page evidence.
    seedAccurate('2026-07-01', 'none none', 90, 900, '1', otherProjectId)
    seedAccurate('2026-07-01', 'daily daily', 90, 900, '1', otherProjectId)
    seedAccurate('2026-07-01', 'pages pages', 90, 900, '1', otherProjectId)
    seedPage('2026-07-02', 'gadget legacy', 'https://gadgets.example.com/a', 9, 90, '1', otherProjectId)
    seedPage('2026-07-01', '', 'https://widgets.example.com/a', 50, 5000, '1')
    seedPage('2026-07-01', 'ghost widget', 'https://widgets.example.com/a', 0, 0, '3')
    seedAccurate('2026-07-01', 'quiet widget', 0, 0, '4')
    seedAccurate('2026-07-02', 'quiet widget', 0, 0, '6')

    // The query history extends beyond July on both sides. The earlier
    // property-only day and foreign query must never set its lower bound.
    seedPropertyDaily('2026-01-05')
    seedAccurate('2026-02-01', 'gadget', 1, 10, '1', otherProjectId)
    seedPage('2026-05-20', 'blue widget', 'https://widgets.example.com/a', 1, 10, '1')
    seedAccurate('2026-06-30', 'blue widget', 100, 1000, '1')
    seedAccurate('2026-07-01', 'blue widget', 1, 10, '1')
    seedAccurate('2026-07-15', 'blue widget', 2, 20, '1')
    seedAccurate('2026-07-31', 'blue widget', 4, 40, '1')
    seedAccurate('2026-08-01', 'blue widget', 100, 1000, '1')
    seedPage('2026-08-01', 'green widget', 'https://widgets.example.com/a', 1, 10, '1')

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const writes = context.db.$client.prepare('SELECT total_changes()').pluck()
    const before = writes.get()
    const data = await body(JULY)
    expect(writes.get()).toBe(before)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(data.window).toMatchObject({
      startDate: '2026-07-01', endDate: '2026-07-31', earliestDataDate: '2026-05-20', latestDataDate: '2026-08-01',
    })

    // 15 nonempty histories plus the zero-impression and three-day controls.
    // Adding page evidence to an accurate day must leave every field unchanged.
    expect(data.totalMatching).toBe(17)
    expect(data.rows).toHaveLength(17)
    const rows = new Map(data.rows.map(row => [row.query, row]))
    function expectTotals(queries: string[], totals: Omit<GscQueryTotalRow, 'query'>) {
      for (const query of queries) expect(rows.get(query), query).toEqual({ query, ...totals })
    }
    expectTotals(['daily daily', 'both daily', 'daily both', 'both both'],
      { clicks: 5, impressions: 400, ctr: 0.0125, position: 9.75, days: 2, source: 'google' })
    expectTotals(['daily pages', 'both pages'],
      { clicks: 9, impressions: 500, ctr: 0.018, position: 7.5, days: 2, source: 'mixed' })
    expectTotals(['pages daily', 'pages both'],
      { clicks: 6, impressions: 500, ctr: 0.012, position: 9.6, days: 2, source: 'mixed' })
    expectTotals(['pages pages'],
      { clicks: 10, impressions: 600, ctr: 1 / 60, position: 7.75, days: 2, source: 'page-summed' })
    expectTotals(['daily none', 'both none'],
      { clicks: 3, impressions: 100, ctr: 0.03, position: 10.5, days: 1, source: 'google' })
    expectTotals(['none daily', 'none both'],
      { clicks: 2, impressions: 300, ctr: 1 / 150, position: 9.5, days: 1, source: 'google' })
    expectTotals(['pages none'],
      { clicks: 4, impressions: 200, ctr: 0.02, position: 9.75, days: 1, source: 'page-summed' })
    expectTotals(['none pages'],
      { clicks: 6, impressions: 400, ctr: 0.015, position: 6.75, days: 1, source: 'page-summed' })
    expectTotals(['quiet widget'],
      { clicks: 0, impressions: 0, ctr: 0, position: 5, days: 2, source: 'google' })
    expectTotals(['blue widget'],
      { clicks: 7, impressions: 70, ctr: 0.1, position: 1, days: 3, source: 'google' })
  })

  it('keeps the legacy-only history floor outside the window and weights zero-click pages inside it', async () => {
    seedPage('2026-06-20', 'blue widget', 'https://widgets.example.com/a', 0, 10, '10.5')
    seedPage('2026-06-20', 'blue widget', 'https://widgets.example.com/b', 0, 30, '9.5')
    seedPage('2026-06-20', '', 'https://widgets.example.com/a', 50, 5000, '1')
    expect(await body(JULY)).toMatchObject({
      rows: [], totalMatching: 0, truncated: false, window: { earliestDataDate: '2026-06-20' },
    })
    const june = await body('startDate=2026-06-01&endDate=2026-06-30')
    expect(june.rows).toEqual([
      { query: 'blue widget', clicks: 0, impressions: 40, ctr: 0, position: 9.75, days: 1, source: 'page-summed' },
    ])
  })

  it('uses an earlier accurate day over a later legacy day and ignores empty dates', async () => {
    seedAccurate('2026-04-02', 'blue widget', 1, 10, '1')
    seedPage('2026-05-20', 'blue widget', 'https://widgets.example.com/a', 1, 10, '1')
    seedPage('', 'blue widget', 'https://widgets.example.com/a', 1, 10, '1')
    expect((await body(JULY)).window.earliestDataDate).toBe('2026-04-02')
  })

  it('reports a null earliestDataDate when no per-query rows are stored', async () => {
    seedPropertyDaily('2026-07-05')
    const data = await body(JULY)
    expect(data.rows).toEqual([])
    expect(data.window.earliestDataDate).toBeNull()
  })

  it('partitions the click and impression ranking without moving tied queries across page boundaries', async () => {
    seedAccurate('2026-07-01', 'delta widget', 0, 50, '5')
    seedAccurate('2026-07-01', 'alpha widget', 5, 100, '5')
    seedAccurate('2026-07-01', 'Gamma widget', 5, 100, '5')
    seedAccurate('2026-07-01', 'beta widget', 5, 300, '5')
    seedAccurate('2026-07-01', 'zeta widget', 9, 10, '5')
    seedAccurate('2026-07-01', 'orange widget', 3, 200, '5')
    seedAccurate('2026-07-01', 'green widget', 2, 100, '5')
    const all = await body(`${JULY}&limit=5000`)
    // The first page ends inside a tie broken by code point, independent of locale.
    expect(all.rows.map(r => r.query)).toEqual([
      'zeta widget', 'beta widget', 'Gamma widget', 'alpha widget', 'orange widget', 'green widget', 'delta widget',
    ])
    const first = await body(`${JULY}&limit=3&offset=0`)
    const middle = await body(`${JULY}&limit=3&offset=3`)
    const last = await body(`${JULY}&limit=3&offset=6`)
    expect([...first.rows, ...middle.rows, ...last.rows]).toEqual(all.rows)
    expect([first, middle, last].map(page => [page.rows.length, page.totalMatching, page.truncated])).toEqual([
      [3, 7, true], [3, 7, true], [1, 7, false],
    ])
    const exactEnd = await body(`${JULY}&limit=4&offset=3`)
    expect(exactEnd).toMatchObject({ totalMatching: 7, truncated: false, rows: [...middle.rows, ...last.rows] })
    const past = await body(`${JULY}&limit=3&offset=10`)
    expect(past).toMatchObject({ totalMatching: 7, truncated: false, rows: [] })
  })

  it('keeps the full accurate-only history count for default, zero and wider-than-int64 page bounds', async () => {
    seedAccurate('2026-06-15', 'blue widget', 1, 10, '1')
    context.db.insert(gscQueryDailyTotals).values(Array.from({ length: 501 }, (_, i) => ({
      id: crypto.randomUUID(), projectId, date: '2026-07-10', query: `widget ${i}`, clicks: 501 - i,
      impressions: 1000, position: '3', syncedAt: NOW, createdAt: NOW,
    }))).run()
    const all = await body(`${JULY}&limit=100000000000000000000`)
    expect(all.rows).toHaveLength(501)
    expect(all).toMatchObject({ totalMatching: 501, truncated: false })
    const defaults = await body(JULY)
    expect(defaults.window.earliestDataDate).toBe('2026-06-15')
    expect(defaults).toMatchObject({ totalMatching: 501, truncated: true })
    expect(defaults.rows).toEqual(all.rows.slice(0, 500))
    expect(await body(`${JULY}&limit=0`)).toMatchObject({ rows: [all.rows[0]], totalMatching: 501, truncated: true })
    expect(await body(`${JULY}&offset=100000000000000000000`)).toMatchObject({ rows: [], totalMatching: 501, truncated: false })
  })

  it('anchors a labelled window on the last published day', async () => {
    seedPropertyDaily('2026-07-31')
    seedAccurate('2026-07-24', 'blue widget', 100, 1000, '1')
    seedAccurate('2026-07-25', 'blue widget', 1, 10, '1')
    seedAccurate('2026-07-31', 'blue widget', 2, 20, '1')
    const data = await body('window=7d')
    // Inclusive seven days ending on the latest data date: 25th through 31st.
    expect(data.window.startDate).toBe('2026-07-25')
    expect(data.window.endDate).toBe('2026-07-31')
    expect(data.rows[0]!.clicks).toBe(3)
    expect(data.rows[0]!.days).toBe(2)
  })

  it('anchors an explicit end date even without a stored reporting date', async () => {
    expect(await body('window=7d&endDate=2026-06-30')).toMatchObject({
      window: { startDate: '2026-06-24', endDate: '2026-06-30', latestDataDate: null }, rows: [],
    })
  })

  describe('the reported window is the range the rows were read from', () => {
    // One click on each of 92 consecutive days. A case may add newer rows
    // inside its own savepoint without changing this calendar for its siblings.
    beforeAll(() => {
      context.db.$client.exec('SAVEPOINT calendar')
      seedPropertyDaily('2026-07-31')
      for (let day = 1; day <= 92; day++) {
        seedAccurate(new Date(Date.UTC(2026, 4, day)).toISOString().slice(0, 10), 'blue widget', 1, 10, '2')
      }
    })
    afterAll(() => { context.db.$client.exec('ROLLBACK TO calendar; RELEASE calendar') })

    it.each([
      ['window=30d', '2026-07-02', '2026-07-31', 30],
      ['', null, '2026-07-31', 92],
      ['startDate=2026-06-01&endDate=2026-06-30', '2026-06-01', '2026-06-30', 30],
      // The July lower bound used to survive in SQL, silently dropping all of June.
      ['window=30d&endDate=2026-06-30', '2026-06-01', '2026-06-30', 30],
      ['window=7d&endDate=2026-08-03', '2026-07-28', '2026-08-03', 4],
      ['window=all&endDate=2026-06-30', null, '2026-06-30', 61],
      ['endDate=2026-05-10', null, '2026-05-10', 10],
      ['window=30d&startDate=2026-06-15', '2026-06-15', '2026-07-31', 47],
      ['window=7d&startDate=2026-05-01&endDate=2026-06-30', '2026-05-01', '2026-06-30', 61],
    ] as const)('reads %s from %s through %s with %i stored days', async (query, startDate, endDate, days) => {
      expect(await body(query)).toMatchObject({
        window: { startDate, endDate, latestDataDate: '2026-07-31' },
        rows: [{ query: 'blue widget', clicks: days, days }],
      })
    })

    it('leaves the upper bound open when the explicit start follows the last published day', async () => {
      seedAccurate('2026-08-05', 'red widget', 1, 10, '2')
      expect(await body('window=30d&startDate=2026-08-01')).toMatchObject({
        window: { startDate: '2026-08-01', endDate: null, latestDataDate: '2026-07-31' },
        rows: [{ query: 'red widget', clicks: 1, days: 1 }],
      })
    })
  })

  it.each([
    ['startDate=2026-02-30&endDate=2026-03-31', '2026-02-30'],
    ['startDate=2026-07-31&endDate=2026-07-01', 'after endDate'],
    ['window=forever', 'Invalid window'],
  ])('rejects %s with a validation error', async (query, message) => {
    const res = await get(query)
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining(message) })
  })

  it('returns 404 for an unknown project', async () => {
    const res = await get(JULY, 'no-such-project')
    expect(res.statusCode).toBe(404)
    expect(res.json().error.code).toBe('NOT_FOUND')
  })

  it('gives one row per query and page, with the position weighted and every filter counted', async () => {
    seedPage('2026-07-01', 'roof repair', 'https://widgets.example.com/repair', 3, 30, '2')
    seedPage('2026-07-02', 'roof repair', 'https://widgets.example.com/repair', 1, 10, '6')
    seedPage('2026-07-02', 'roof repair', 'https://widgets.example.com/blog', 0, 5, '14')
    seedPage('2026-07-02', 'metal roofs', 'https://widgets.example.com/metal_roofs', 4, 8, '9')
    seedPage('2026-08-01', 'roof repair', 'https://widgets.example.com/repair', 9, 9, '1')
    seedPage('2026-07-02', 'roof repair', 'https://gadgets.example.com/', 50, 50, '1', otherProjectId)
    const pairs = async (query: string) => {
      const res = await context.app.inject({ method: 'GET', url: `/projects/widgets/google/gsc/query-pages?${JULY}${query}` })
      expect(res.statusCode).toBe(200)
      return gscQueryPagesDtoSchema.parse(res.json())
    }

    const all = await pairs('')
    // Equal clicks fall to the times shown.
    expect(all.rows).toEqual([
      { query: 'roof repair', page: 'https://widgets.example.com/repair', clicks: 4, impressions: 40, ctr: 0.1, position: 3, days: 2 },
      { query: 'metal roofs', page: 'https://widgets.example.com/metal_roofs', clicks: 4, impressions: 8, ctr: 0.5, position: 9, days: 1 },
      { query: 'roof repair', page: 'https://widgets.example.com/blog', clicks: 0, impressions: 5, ctr: 0, position: 14, days: 1 },
    ])
    expect(all).toMatchObject({ totalMatching: 3, truncated: false, window: { startDate: '2026-07-01', endDate: '2026-07-31' } })

    expect(await pairs('&limit=1&offset=1')).toMatchObject({ rows: [{ query: 'metal roofs' }], totalMatching: 3, truncated: true })
    // An underscore is a letter in the address, not a wildcard.
    expect((await pairs('&page=l_r')).rows.map(row => row.query)).toEqual(['metal roofs'])
    expect((await pairs('&query=repair&position=top-3')).rows.map(row => row.page)).toEqual(['https://widgets.example.com/repair'])
    expect(await pairs('&position=top-10')).toMatchObject({ totalMatching: 2 })
    expect((await pairs('&position=beyond-10')).rows.map(row => row.page)).toEqual(['https://widgets.example.com/blog'])
    const refused = await context.app.inject({ method: 'GET', url: '/projects/widgets/google/gsc/query-pages?position=first' })
    expect(refused.statusCode).toBe(400)
  })
})

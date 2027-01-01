import { eq, sql } from 'drizzle-orm'
import Fastify from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apiKeys, gscDataWatermarks, gscQueryDailyTotals, gscReportBreakdowns, gscSurfaceCoverage, gscSurfaceDailyTotals, projects, runs, storedSearchSites, users,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  calendarDateRange, gscAiPerformanceDtoSchema, gscAiReportTypeSchema, gscReportTypeSchema, gscReportValidationError, type GscAiPerformanceDto,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiRoutes, createUserSession, USER_SESSION_COOKIE_NAME } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'

const now = '2026-12-09T00:00:00Z'
const website = 'sc-domain:example.com'
const key = (id: string) => ({ authorization: `Bearer cnry_saved_${id}` })
let db: DatabaseClient
let viewer: string
const app = Fastify()

type Day = Partial<typeof gscSurfaceDailyTotals.$inferInsert> & { date: string; clicks: number; impressions: number }
type Part = Partial<typeof gscReportBreakdowns.$inferInsert> & { date: string; value: string; clicks: number; impressions: number }
const report = { projectId: 'owner', scope: 'generativeAi', type: 'web' } as const
/** The days as a sync saves them, each read with its pages, countries and devices. One without an impression has no row. */
const saveDays = (...days: Day[]) => {
  for (const day of days) {
    if (day.impressions > 0) db.insert(gscSurfaceDailyTotals).values({ ...report, aggregation: 'byProperty', ...day }).run()
    const { projectId, scope, type, date } = { ...report, ...day }
    const [from, through] = [sql`MIN(${gscSurfaceCoverage.coveredFrom}, ${date})`, sql`MAX(${gscSurfaceCoverage.coveredThrough}, ${date})`]
    db.insert(gscSurfaceCoverage).values({ projectId, scope, type, coveredFrom: date, coveredThrough: date, detailedFrom: date, detailedThrough: date, syncedAt: now })
      .onConflictDoUpdate({
        target: [gscSurfaceCoverage.projectId, gscSurfaceCoverage.scope, gscSurfaceCoverage.type],
        set: { coveredFrom: from, coveredThrough: through, detailedFrom: from, detailedThrough: through },
      }).run()
  }
}
const saveParts = (...parts: Part[]) => db.insert(gscReportBreakdowns).values(parts.map(part => ({ ...report, dimension: 'page' as const, ...part }))).run()

function get(query: Record<string, string> = {}, headers: Record<string, string> = key('reader')) {
  return app.inject({ method: 'GET', url: '/api/v1/projects/owner/google/gsc/ai-performance', query, headers })
}
async function read(query: Record<string, string> = {}): Promise<GscAiPerformanceDto> {
  const response = await get(query)
  expect(response.statusCode, response.body).toBe(200)
  return gscAiPerformanceDtoSchema.strict().parse(response.json())
}

beforeAll(async () => {
  db = createTestDatabase()
  for (const [id, domain] of [['owner', 'example.com'], ['other', 'other.example.com']] as const) {
    db.insert(projects).values({ id, name: id, displayName: id, canonicalDomain: domain, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  }
  db.insert(storedSearchSites).values({ projectId: 'owner', engine: 'google', site: website }).run()
  db.insert(gscDataWatermarks).values({ projectId: 'owner', dataThroughDate: '2026-11-30', syncedThroughDate: '2026-12-02', updatedAt: now }).run()
  for (const [id, projectId] of [['reader', null], ['elsewhere', 'other']] as const) {
    const token = `cnry_saved_${id}`
    db.insert(apiKeys).values({ id, name: id, keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), scopes: ['read'], projectId, createdAt: now }).run()
  }
  db.insert(users).values({ id: 'viewer', name: 'viewer', nameKey: 'viewer', role: 'viewer', passwordHash: 'unused', createdAt: now }).run()
  viewer = `${USER_SESSION_COOKIE_NAME}=${createUserSession(db, 'viewer')}`
  // No connection store and no Google sign-in: a saved report needs neither.
  await app.register(apiRoutes, { db, googleStateSecret: 'test-google-state-secret' })
})
beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('A saved report never asks Google'))
  db.$client.exec('SAVEPOINT fixture')
})
afterEach(() => {
  db.$client.exec('ROLLBACK TO fixture; RELEASE fixture')
  expect(globalThis.fetch).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})
afterAll(async () => {
  try {
    await app.close()
  } finally {
    db?.$client.close()
  }
})

describe('the saved report on Google AI features', () => {
  it('opens for everyone who can read the project, and for nobody else', async () => {
    saveDays({ date: '2026-11-30', clicks: 1, impressions: 20 })
    for (const headers of [key('reader'), { cookie: viewer }, { ...key('reader'), 'x-canonry-stored-only': '1' }]) {
      const response = await get({}, headers)
      expect(response.statusCode, response.body).toBe(200)
      expect(response.headers['x-canonry-access']).toBe('stored')
      expect(response.json()).toMatchObject({ siteUrl: website, dashboard: { totals: { clicks: 1, impressions: 20 } } })
    }
    expect((await get({}, key('elsewhere'))).statusCode).toBe(403)
    expect((await get({}, {})).statusCode).toBe(401)
  })

  it('adds up the saved days and compares them with all traffic of the same search type and days', async () => {
    saveDays(
      { date: '2026-11-28', clicks: 2, impressions: 30 }, { date: '2026-11-29', clicks: 0, impressions: 0 }, { date: '2026-11-30', clicks: 1, impressions: 10 },
      // Google counted the day without AI impressions its own way. A zero is a zero either way.
      { scope: 'overall', date: '2026-11-28', clicks: 10, impressions: 100, position: 2 },
      { scope: 'overall', date: '2026-11-29', clicks: 5, impressions: 50, position: 4, aggregation: 'byPage' },
      { scope: 'overall', date: '2026-11-30', clicks: 5, impressions: 50, position: 8 },
      // None of these belong to it.
      { projectId: 'other', date: '2026-11-30', clicks: 90, impressions: 900 },
      { type: 'discover', date: '2026-11-30', clicks: 90, impressions: 900 },
    )
    const body = await read()
    expect(body).toMatchObject({
      siteUrl: website, scope: 'generativeAi', type: 'web', startDate: '2026-11-28', endDate: '2026-11-30',
      saved: { startDate: '2026-11-28', endDate: '2026-11-30' },
      // Google gives no position for AI features.
      dashboard: {
        totals: { clicks: 3, impressions: 40, ctr: 3 / 40, position: null },
        daily: [
          { date: '2026-11-28', clicks: 2, impressions: 30, ctr: 2 / 30, position: null },
          { date: '2026-11-29', clicks: 0, impressions: 0, ctr: 0, position: null },
          { date: '2026-11-30', clicks: 1, impressions: 10, ctr: 0.1, position: null },
        ],
        // A day's position counts by its impressions: (2 × 100 + 4 × 50 + 8 × 50) / 200.
        overall: { clicks: 20, impressions: 200, ctr: 0.1, position: 4 },
        clickShare: 0.15, impressionShare: 0.2,
      },
    })
    // All traffic on its own is a report too, with nothing to be a part of.
    expect(await read({ scope: 'overall', startDate: '2026-11-29' })).toMatchObject({
      startDate: '2026-11-29', saved: { startDate: '2026-11-28', endDate: '2026-11-30' },
      dashboard: { totals: { clicks: 10, impressions: 100, position: 6 }, overall: { clicks: 10, impressions: 100, position: 6 }, clickShare: null, impressionShare: null },
    })
  })

  it('ends where the pages, countries and devices end, when a sync stopped before the last of them', async () => {
    const dates = calendarDateRange('2026-11-20', '2026-11-30')
    saveDays(...dates.map(date => ({ date, clicks: 1, impressions: 10 })), ...dates.map((date): Day => ({ scope: 'overall', date, clicks: 2, impressions: 20 })))
    db.update(gscSurfaceCoverage).set({ detailedFrom: '2026-11-22', detailedThrough: '2026-11-28' }).where(eq(gscSurfaceCoverage.scope, 'generativeAi')).run()
    expect(await read()).toMatchObject({
      saved: { startDate: '2026-11-22', endDate: '2026-11-28' }, startDate: '2026-11-22', endDate: '2026-11-28',
      // All traffic beside them needs no pages of its own, only the same days.
      dashboard: { totals: { impressions: 70 }, overall: { impressions: 140 }, impressionShare: 0.5 },
    })
  })

  it('gives no share when all traffic lacks a day, was counted another way, or is less than the part', async () => {
    const shares = async () => {
      const { totals, overall, clickShare, impressionShare } = (await read()).dashboard
      expect(totals).toMatchObject({ clicks: 3, impressions: 40 })
      return { overall: overall && overall.impressions, clickShare, impressionShare }
    }
    saveDays({ date: '2026-11-29', clicks: 2, impressions: 30 }, { date: '2026-11-30', clicks: 1, impressions: 10 })
    expect(await shares()).toEqual({ overall: null, clickShare: null, impressionShare: null })
    saveDays({ scope: 'overall', date: '2026-11-29', clicks: 2, impressions: 100, position: 3 })
    expect(await shares()).toEqual({ overall: null, clickShare: null, impressionShare: null })
    saveDays({ scope: 'overall', date: '2026-11-30', clicks: 0, impressions: 100, position: 3, aggregation: 'byPage' })
    expect(await shares()).toEqual({ overall: 200, clickShare: null, impressionShare: null })
    // 7.215.0 did not save how Google counted.
    db.update(gscSurfaceDailyTotals).set({ aggregation: null }).run()
    expect(await shares()).toEqual({ overall: 200, clickShare: null, impressionShare: null })
    db.update(gscSurfaceDailyTotals).set({ aggregation: 'byProperty' }).run()
    expect(await shares()).toEqual({ overall: 200, clickShare: null, impressionShare: 0.2 })
  })

  it('adds up each page, country and device over the days, most clicks first, one page of rows at a time', async () => {
    saveDays({ date: '2026-11-29', clicks: 5, impressions: 90 }, { date: '2026-11-30', clicks: 5, impressions: 60 })
    saveParts(
      { date: '2026-11-29', value: '/a', clicks: 2, impressions: 30 }, { date: '2026-11-30', value: '/a', clicks: 1, impressions: 10 },
      { date: '2026-11-29', value: '/b', clicks: 3, impressions: 40 }, { date: '2026-11-30', value: '/c', clicks: 0, impressions: 50 },
      { date: '2026-11-30', value: '/d', clicks: 0, impressions: 50 },
      // Before the first saved day it belongs to no period, and the rest to another report.
      { date: '2026-11-28', value: '/a', clicks: 7, impressions: 70 },
      { date: '2026-11-30', value: '/a', clicks: 70, impressions: 700, scope: 'overall', position: 2 },
      { date: '2026-11-30', value: '/a', clicks: 70, impressions: 700, type: 'webMultimodal' },
      { date: '2026-11-30', value: '/a', clicks: 70, impressions: 700, projectId: 'other' },
      { date: '2026-11-30', value: 'usa', clicks: 4, impressions: 80, dimension: 'country' },
      { date: '2026-11-30', value: 'MOBILE', clicks: 6, impressions: 60, dimension: 'device' },
    )
    // Pages are what the report opens with.
    const first = await read({ limit: '3' })
    expect(first).toMatchObject({ dimension: 'page', limit: 3, offset: 0, nextOffset: 3, totalRows: 4, rowsFrom: '2026-11-29' })
    // The same clicks and impressions, so the address decides.
    expect(first.rows).toEqual([
      { key: '/a', clicks: 3, impressions: 40, ctr: 0.075, position: null },
      { key: '/b', clicks: 3, impressions: 40, ctr: 0.075, position: null },
      { key: '/c', clicks: 0, impressions: 50, ctr: 0, position: null },
    ])
    const second = await read({ limit: '3', offset: '3' })
    expect(second).toMatchObject({ offset: 3, nextOffset: null, totalRows: 4, rows: [{ key: '/d', impressions: 50 }] })
    expect(second.dashboard).toEqual(first.dashboard)
    expect(await read({ offset: '4' })).toMatchObject({ nextOffset: null, totalRows: 4, rows: [] })

    expect((await read({ startDate: '2026-11-30' })).rows.map(row => [row.key, row.clicks])).toEqual([['/a', 1], ['/c', 0], ['/d', 0]])
    expect((await read({ dimension: 'country' })).rows).toEqual([{ key: 'usa', clicks: 4, impressions: 80, ctr: 0.05, position: null }])
    expect((await read({ dimension: 'device' })).rows).toEqual([{ key: 'MOBILE', clicks: 6, impressions: 60, ctr: 0.1, position: null }])
    // The days and their total are rows too.
    expect(await read({ dimension: 'date', limit: '1', offset: '1' })).toMatchObject({ totalRows: 2, nextOffset: null, rows: [{ key: '2026-11-30', clicks: 5, impressions: 60 }] })
    expect(await read({ dimension: 'total' })).toMatchObject({ totalRows: 1, nextOffset: null, rows: [{ key: null, clicks: 10, impressions: 150 }] })
  })

  it('weights the position of a page by its impressions, and leaves it empty where Google gives none', async () => {
    saveDays({ scope: 'overall', date: '2026-11-29', clicks: 1, impressions: 40, position: 5 }, { scope: 'overall', date: '2026-11-30', clicks: 1, impressions: 20, position: 2 })
    saveParts(
      { scope: 'overall', date: '2026-11-29', value: '/a', clicks: 1, impressions: 30, position: 6 },
      { scope: 'overall', date: '2026-11-30', value: '/a', clicks: 1, impressions: 10, position: 2 },
      { scope: 'overall', date: '2026-11-30', value: '/b', clicks: 0, impressions: 10, position: null },
    )
    expect((await read({ scope: 'overall' })).rows).toEqual([
      { key: '/a', clicks: 2, impressions: 40, ctr: 0.05, position: 5 }, { key: '/b', clicks: 0, impressions: 10, ctr: 0, position: null },
    ])
  })

  it('lists the searches of all web traffic from the day the project began to save them', async () => {
    saveDays(
      { scope: 'overall', date: '2026-11-28', clicks: 9, impressions: 90, position: 3 }, { scope: 'overall', date: '2026-11-29', clicks: 9, impressions: 90, position: 3 },
      { scope: 'overall', date: '2026-11-30', clicks: 9, impressions: 90, position: 3 },
    )
    const queries = { scope: 'overall', dimension: 'query' }
    expect(await read(queries)).toMatchObject({ startDate: '2026-11-28', rows: [], totalRows: 0, rowsFrom: null })
    db.insert(runs).values({ id: 'sync', projectId: 'owner', kind: 'gsc-sync', status: 'completed', trigger: 'manual', createdAt: now }).run()
    for (const [date, query, clicks, impressions, position] of [
      ['2026-11-29', 'sailcloth repair', 2, 40, '3'], ['2026-11-30', 'sailcloth repair', 1, 10, '8'], ['2026-11-30', 'boat covers', 1, 20, '5'],
    ] as const) {
      db.insert(gscQueryDailyTotals).values({ id: `${date} ${query}`, projectId: 'owner', syncRunId: 'sync', date, query, clicks, impressions, position, syncedAt: now, createdAt: now }).run()
    }
    expect(await read({ ...queries, limit: '1' })).toMatchObject({
      startDate: '2026-11-28', rowsFrom: '2026-11-29', totalRows: 2, nextOffset: 1,
      rows: [{ key: 'sailcloth repair', clicks: 3, impressions: 50, ctr: 0.06, position: 4 }],
    })
    expect(await read({ ...queries, startDate: '2026-11-30' })).toMatchObject({ rowsFrom: '2026-11-30', rows: [{ key: 'boat covers', impressions: 20 }, { key: 'sailcloth repair', impressions: 10 }] })
  })

  it('ends a period of days on the last day with search data, as the rest of Search Console does, and the whole report on its own last day', async () => {
    saveDays(...calendarDateRange('2026-05-18', '2026-12-02').map(date => ({ date, clicks: 0, impressions: 1 })))
    const covered = async (query: Record<string, string>) => {
      const { startDate, endDate, saved, dashboard } = await read(query)
      expect(saved).toEqual({ startDate: '2026-05-18', endDate: '2026-12-02' })
      expect(dashboard.daily.length).toBe(dashboard.totals?.impressions ?? 0)
      return [startDate, endDate]
    }
    expect(await covered({})).toEqual(['2026-05-18', '2026-12-02'])
    expect(await covered({ startDate: '2026-11-30' })).toEqual(['2026-11-30', '2026-12-02'])
    expect(await covered({ window: '7d' })).toEqual(['2026-11-24', '2026-11-30'])
    expect(await covered({ window: '90d', endDate: '2026-06-30' })).toEqual(['2026-05-18', '2026-06-30'])
    expect(await covered({ startDate: '2026-06-01', endDate: '2026-06-30' })).toEqual(['2026-06-01', '2026-06-30'])
    // Days that nobody has read are not zeros.
    expect(await covered({ startDate: '2026-12-03', endDate: '2026-12-05' })).toEqual([null, null])
  })

  it('says that nothing was read yet instead of showing zeros', async () => {
    expect(await read({ type: 'discover' })).toEqual({
      siteUrl: website, scope: 'generativeAi', type: 'discover', dimension: 'page', limit: 100, offset: 0, nextOffset: null, totalRows: 0,
      startDate: null, endDate: null, saved: null, rowsFrom: null, rows: [],
      dashboard: { totals: null, daily: [], overall: null, clickShare: null, impressionShare: null },
    })
  })

  it('knows every search type that has AI figures, and no other', () => {
    expect(gscReportTypeSchema.options.filter(type => gscReportValidationError({ scope: 'generativeAi', type, dimension: 'page' }) === null))
      .toEqual(gscReportTypeSchema.options.filter(type => gscAiReportTypeSchema.safeParse(type).success))
  })

  it.each([
    [{ dimension: 'query' }, 'queries'], [{ type: 'discover', dimension: 'device' }, 'device'], [{ type: 'news' }, 'type'],
    [{ startDate: '2026-11-30', endDate: '2026-11-01' }, 'startDate'], [{ endDate: '2026-02-30' }, 'endDate'], [{ window: '28d' }, 'window'], [{ limit: '0' }, 'limit'],
  ])('refuses %j', async (query, named) => {
    const response = await get(query)
    expect(response.statusCode, response.body).toBe(400)
    expect(response.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringMatching(new RegExp(named, 'i')) })
  })
})

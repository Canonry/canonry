import Fastify from 'fastify'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { gscAiPageMonths, gscAiPageReads, gscSurfaceCoverage, gscSurfaceDailyTotals, projects, type DatabaseClient } from '@canonry/canonry-db'
import { calendarDateRange, gscAiPagesDtoSchema, gscSurfacesDtoSchema, type GscSurfacesDto } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiRoutes } from '../src/index.js'
import { gscPerDayChange } from '../src/gsc-surfaces.js'

const now = '2026-12-09T00:00:00Z'
let db: DatabaseClient
const app = Fastify()
const read = (path: string, query: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api/v1/projects/hotel/google/gsc/${path}`, query })

beforeAll(async () => {
  db = createTestDatabase()
  for (const name of ['hotel', 'other']) {
    db.insert(projects).values({ id: name, name, displayName: name, canonicalDomain: `${name}.example.com`, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  }
  const add = (projectId: string, scope: 'generativeAi' | 'overall', type: 'web' | 'image', dates: string[], impressions: number) =>
    db.insert(gscSurfaceDailyTotals).values(dates.map(date => ({ projectId, scope, type, date, clicks: 1, impressions }))).run()
  // Before the range that counts as read: a pause longer than Google keeps.
  add('hotel', 'generativeAi', 'web', ['2026-05-20'], 999)
  add('hotel', 'generativeAi', 'web', calendarDateRange('2026-08-20', '2026-08-31'), 10)
  add('hotel', 'generativeAi', 'web', calendarDateRange('2026-09-01', '2026-09-30'), 20)
  // Half the days of October have none.
  add('hotel', 'generativeAi', 'web', calendarDateRange('2026-10-01', '2026-10-10'), 31)
  add('hotel', 'overall', 'image', ['2026-10-02'], 7)
  add('other', 'generativeAi', 'web', ['2026-09-01'], 5000)
  db.insert(gscSurfaceCoverage).values([
    { projectId: 'hotel', scope: 'generativeAi', type: 'web', coveredFrom: '2026-08-20', coveredThrough: '2026-10-20', syncedAt: now },
    { projectId: 'hotel', scope: 'overall', type: 'image', coveredFrom: '2026-10-01', coveredThrough: '2026-10-03', syncedAt: now },
  ]).run()
  db.insert(gscAiPageReads).values([['2026-07', '01', '31'], ['2026-09', '01', '30'], ['2026-10', '01', '10']].map(([month, from, through]) => (
    { projectId: 'hotel', type: 'web' as const, month: month!, coveredFrom: `${month}-${from}`, coveredThrough: `${month}-${through}`, syncedAt: now }))).run()
  const page = (projectId: string, month: string, path: string, impressions: number) => ({ projectId, type: 'web' as const, month, page: path, clicks: 2, impressions })
  db.insert(gscAiPageMonths).values([
    page('hotel', '2026-09', '/steady', 300), page('hotel', '2026-10', '/steady', 100),
    page('hotel', '2026-09', '/fading', 600), page('hotel', '2026-10', '/fading', 100),
    page('hotel', '2026-09', '/gone', 150),
    page('hotel', '2026-10', '/new', 900),
    page('other', '2026-10', '/other', 9000),
  ]).run()
  await app.register(apiRoutes, { db, skipAuth: true, googleStateSecret: 'test-google-state-secret' })
})
afterAll(async () => {
  await app.close()
  db.$client.close()
})

const surface = (body: GscSurfacesDto, scope: string, type: string) => body.surfaces.find(row => row.scope === scope && row.type === type)!

it('adds saved days up per month, by the days that were read', async () => {
  const response = await read('surfaces')
  expect(response.statusCode, response.body).toBe(200)
  const body = gscSurfacesDtoSchema.parse(response.json())
  const web = surface(body, 'generativeAi', 'web')
  expect(web.totals).toMatchObject({ impressions: 1030, clicks: 52, daysCovered: 62 })
  expect(web.months.map(({ month, impressions, daysCovered, complete, impressionsPerDay, impressionsPerDayChange }) => [month, impressions, daysCovered, complete, impressionsPerDay, impressionsPerDayChange])).toEqual([
    ['2026-08', 120, 12, false, 10, null],
    ['2026-09', 600, 30, true, 20, 1],
    ['2026-10', 310, 20, false, 15.5, -0.225],
  ])
  // Read, unread and never mixed: another report, another project, or a day before the range.
  expect(surface(body, 'overall', 'image').totals).toMatchObject({ impressions: 7, daysCovered: 3 })
  expect(surface(body, 'overall', 'discover')).toMatchObject({ coverage: null, totals: null, months: [], daily: [] })
  expect(body.surfaces.some(row => row.scope === 'overall' && row.type === 'web')).toBe(false)

  const window = surface(gscSurfacesDtoSchema.parse((await read('surfaces', { startDate: '2026-09-29', endDate: '2026-10-01' })).json()), 'generativeAi', 'web')
  expect(window.daily.map(row => row.date)).toEqual(['2026-09-29', '2026-09-30', '2026-10-01'])
  expect(window.months.map(row => [row.daysCovered, row.impressionsPerDayChange])).toEqual([[2, null], [1, null]])
  expect(surface((await read('surfaces', { endDate: '2026-06-01' })).json(), 'generativeAi', 'web')).toMatchObject({ coverage: { from: '2026-08-20' }, totals: null, daily: [] })
  expect((await read('surfaces', { startDate: '2026-10-02', endDate: '2026-10-01' })).statusCode).toBe(400)
})

it('shows each page beside the month before, with the biggest losses first on request', async () => {
  const lost = gscAiPagesDtoSchema.parse((await read('ai-pages', { sort: 'lost' })).json())
  expect(lost).toMatchObject({ type: 'web', months: ['2026-07', '2026-09', '2026-10'], month: { month: '2026-10', daysCovered: 10, complete: false }, previousMonth: { month: '2026-09', complete: true }, total: 4 })
  expect(lost.rows.map(row => [row.page, row.impressions, row.previousImpressions, row.impressionsPerDayChange])).toEqual([
    ['/fading', 100, 600, -0.5], ['/gone', 0, 150, -1], ['/steady', 100, 300, 0], ['/new', 900, 0, null],
  ])
  const page = (await read('ai-pages', { limit: '1', offset: '1' })).json()
  expect(page).toMatchObject({ total: 4, limit: 1, offset: 1, rows: [{ page: '/fading' }] })
  // August was never read, so September has nothing to compare with.
  expect((await read('ai-pages', { month: '2026-09' })).json()).toMatchObject({ previousMonth: null, rows: [{ page: '/fading', previousImpressions: null, impressionsPerDayChange: null }, {}, {}] })
  expect((await read('ai-pages', { month: '2026-08' })).json()).toMatchObject({ month: null, total: 0, rows: [] })
  for (const query of [{ month: '2026-13' }, { sort: 'best' }, { type: 'image' }, { limit: '0' }]) expect((await read('ai-pages', query as Record<string, string>)).statusCode, JSON.stringify(query)).toBe(400)
})

it('compares months only on a week of days and a month with impressions', () => {
  expect(gscPerDayChange({ impressions: 70, daysCovered: 7 }, { impressions: 140, daysCovered: 7 })).toBe(-0.5)
  expect(gscPerDayChange({ impressions: 60, daysCovered: 6 }, { impressions: 140, daysCovered: 7 })).toBeNull()
  expect(gscPerDayChange({ impressions: 70, daysCovered: 7 }, { impressions: 60, daysCovered: 6 })).toBeNull()
  expect(gscPerDayChange({ impressions: 70, daysCovered: 7 }, { impressions: 0, daysCovered: 30 })).toBeNull()
  expect(gscPerDayChange({ impressions: 70, daysCovered: 7 }, undefined)).toBeNull()
})

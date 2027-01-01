import * as google from '@canonry/canonry-integration-google'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import {
  gscAiPageMonths, gscAiPageReads, gscReportBreakdowns, gscSurfaceCoverage, gscSurfaceDailyTotals, projects, runs, type DatabaseClient,
} from '@canonry/canonry-db'
import { calendarDateRange, RunKinds, RunStatuses, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gscAiPageMonthsDue, syncGscSurfaces } from '../src/gsc-surface-sync.js'
import { SyncRunStopped } from '../src/sync-claim.js'

type Request = google.FetchGscReportOptions
type Days = Record<string, [clicks: number, impressions: number]>
const PROPERTY = 'sc-domain:harborline.example.com'
const PAGE = 'https://harborline.example.com/rooms'
const refused = new google.GoogleApiError('Search Console refused the report', 403)

let db: DatabaseClient
let asked: Request[]
/** The requests for pages, countries and devices by day. */
let split: google.FetchGscReportBreakdownOptions[]

beforeEach(() => {
  db = createTestDatabase()
  const createdAt = '2026-08-10T10:00:00Z'
  db.insert(projects).values({ id: 'p1', name: 'harborline', displayName: 'Harborline', canonicalDomain: 'harborline.example.com', country: 'US', language: 'en', createdAt, updatedAt: createdAt }).run()
  db.insert(runs).values({ id: 'r1', projectId: 'p1', kind: RunKinds['gsc-sync'], status: RunStatuses.running, createdAt }).run()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  db.$client.close()
})

/** Google answers every request with the days `has` gives for it. One page, country and device has all of a day. */
function googleHas(has: (request: Pick<Request, 'scope' | 'type' | 'startDate' | 'endDate'> & { dimension: string }) => Days) {
  asked = []
  split = []
  const within = (request: Parameters<typeof has>[0]) => Object.entries(has(request)).filter(([date]) => date >= request.startDate && date <= request.endDate)
  const position = (scope: string) => scope === 'overall' ? 3.5 : undefined
  vi.spyOn(google, 'fetchGscReport').mockImplementation(async (_token, _site, request) => {
    asked.push(request)
    const days = within(request)
    const row = (key: string, clicks: number, impressions: number) => ({ keys: [key], clicks, impressions, ctr: clicks / impressions, position: position(request.scope) })
    const sum = (i: 0 | 1) => days.reduce((total, [, counts]) => total + counts[i], 0)
    return {
      responseAggregationType: 'byProperty',
      rows: request.dimension === 'date' ? days.map(([date, counts]) => row(date, ...counts)) : sum(1) > 0 ? [row(PAGE, sum(0), sum(1))] : undefined,
    }
  })
  vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(async (_token, _site, request) => {
    split.push(request)
    const value = { page: PAGE, country: 'usa', device: 'MOBILE' }[request.dimension]
    return within(request).map(([date, [clicks, impressions]]) => ({ date, value, clicks, impressions, position: position(request.scope) ?? null }))
  })
}

const each = (from: string, through: string, impressions: number): Days =>
  Object.fromEntries(calendarDateRange(from, through).map(date => [date, [1, impressions]]))

/** The same figure for each day in the range Google still keeps and has published, for every report. */
function googleAnswers(day: { impressions: number; oldest?: string; published: string }, fails: (request: { scope: string; type: string; dimension: string }) => boolean = () => false) {
  googleHas((request) => {
    if (fails(request)) throw refused
    return each(day.oldest ?? request.startDate, day.published, day.impressions)
  })
}

/** Each report by its scope and type. One that is left out has no days. */
const googleGives = (reports: Record<string, Days | Error>) => googleHas(({ scope, type }) => {
  const days = reports[`${scope} ${type}`] ?? {}
  if (days instanceof Error) throw days
  return days
})

/** `searchThrough` is the last day Google has search figures for. */
const sync = (today: string, { searchThrough = today as string | null, full = false } = {}) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T20:00:00Z`) })
  const oldestKept = shiftIsoCalendarDate(today, -483)
  return syncGscSurfaces(db, 'p1', 'r1', 'token', PROPERTY, {
    syncStart: full ? oldestKept : shiftIsoCalendarDate(today, -33), oldestKept, today, searchThrough, full,
  })
}
const days = (scope: string, type: string) =>
  db.select().from(gscSurfaceDailyTotals).all().filter(row => row.scope === scope && row.type === type).sort((a, b) => a.date.localeCompare(b.date))
const coverage = (scope: string, type: string) => db.select().from(gscSurfaceCoverage).all().find(row => row.scope === scope && row.type === type)
const askedFrom = (scope: string, type: string, dimension: string) => asked.filter(row => row.scope === scope && row.type === type && row.dimension === dimension).map(row => row.startDate)
/** The stretches of days asked by page, in the order of the requests. */
const askedByPage = (scope: string, type: string) => split.filter(row => row.scope === scope && row.type === type && row.dimension === 'page').map(row => [row.startDate, row.endDate])
const pages = () => db.select().from(gscReportBreakdowns).where(eq(gscReportBreakdowns.dimension, 'page')).orderBy(asc(gscReportBreakdowns.date)).all()
  .map(({ date, value, impressions }) => [date, value, impressions])

describe('syncGscSurfaces', () => {
  test('saves all of the past Google keeps once, then refreshes recent days and unfinished months', async () => {
    googleAnswers({ impressions: 10, published: '2026-08-07' })
    await sync('2026-08-10')
    expect(askedFrom('generativeAi', 'web', 'date')).toEqual(['2026-05-18'])
    expect(askedFrom('overall', 'image', 'date')).toEqual(['2025-04-14'])
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-05-18', coveredThrough: '2026-08-07' })
    expect(coverage('overall', 'image')).toMatchObject({ coveredFrom: '2025-04-14', coveredThrough: '2026-08-07' })
    expect(askedFrom('generativeAi', 'web', 'page')).toEqual(['2026-05-18', '2026-06-01', '2026-07-01', '2026-08-01'])
    expect(db.select().from(gscAiPageMonths).where(eq(gscAiPageMonths.type, 'web')).all().map(row => [row.month, row.page, row.impressions]))
      .toEqual([['2026-05', PAGE, 140], ['2026-06', PAGE, 300], ['2026-07', PAGE, 310], ['2026-08', PAGE, 70]])

    // Google revises recent days, and a quiet tail has no rows but was read.
    googleAnswers({ impressions: 20, published: '2026-08-20' })
    await sync('2026-09-02')
    const web = days('generativeAi', 'web')
    expect(web.map(row => row.date)).toEqual(calendarDateRange('2026-05-18', '2026-08-20'))
    expect(web.find(row => row.date === '2026-07-30')?.impressions).toBe(10)
    expect(web.find(row => row.date === '2026-07-31')?.impressions).toBe(20)
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-05-18', coveredThrough: '2026-08-30' })
    // August is not over for Google yet, and September has no published day.
    expect(asked.filter(row => row.type === 'web' && row.dimension === 'page').map(row => [row.startDate, row.endDate])).toEqual([['2026-08-01', '2026-08-30']])
    expect(db.select().from(gscAiPageMonths).all().filter(row => row.type === 'web' && row.month === '2026-08').map(row => row.impressions)).toEqual([400])
  })

  test('closes the gap after a pause, and starts over when Google no longer keeps the days between', async () => {
    googleAnswers({ impressions: 10, published: '2026-08-07' })
    await sync('2026-08-10')
    googleAnswers({ impressions: 10, published: '2026-12-28' })
    await sync('2026-12-31')
    expect(askedFrom('generativeAi', 'web', 'date')).toEqual(['2026-08-07'])
    expect(days('generativeAi', 'web').map(row => row.date)).toEqual(calendarDateRange('2026-05-18', '2026-12-28'))

    googleAnswers({ impressions: 10, published: '2028-12-28' })
    await sync('2028-12-31')
    const kept = { coveredFrom: '2027-09-05', coveredThrough: '2028-12-28' }
    expect(coverage('generativeAi', 'web')).toMatchObject({ ...kept, detailedFrom: kept.coveredFrom, detailedThrough: kept.coveredThrough })
    // The old days stay stored, outside the range that counts as read.
    expect(days('generativeAi', 'web')[0]?.date).toBe('2026-05-18')
  })

  test('keeps stored days when a report fails or comes back empty, and saves nothing for a stopped run', async () => {
    googleAnswers({ impressions: 10, published: '2026-08-07' })
    await sync('2026-08-10')
    const discover = () => ({ days: days('overall', 'discover'), coverage: coverage('overall', 'discover'), pages: db.select().from(gscAiPageReads).all() })
    const before = discover()
    googleAnswers({ impressions: 50, published: '2026-08-08' }, request => request.dimension === 'page' || (request.scope === 'overall' && request.type === 'discover'))
    expect(await sync('2026-08-11')).toBeGreaterThan(0)
    expect(discover()).toEqual(before)
    expect(days('overall', 'image').at(-1)).toMatchObject({ date: '2026-08-08', impressions: 50 })

    googleHas(request => request.dimension === 'page' ? {} : request.scope === 'overall' && request.type === 'discover' ? {} : each('2026-08-01', '2026-08-08', 50))
    await sync('2026-08-11')
    expect([discover().days, discover().coverage]).toEqual([before.days, before.coverage])

    googleAnswers({ impressions: 1, published: '2026-08-09' }, () => true)
    expect(await sync('2026-08-12')).toBeNull()

    // A throttle would only repeat, and no answer takes minutes to fail. So nothing else is asked.
    for (const failure of [new google.GoogleApiError('Quota exceeded', 429), new Error('Could not reach www.googleapis.com')]) {
      vi.spyOn(google, 'fetchGscReport').mockReset().mockRejectedValue(failure)
      expect(await sync('2026-08-12')).toBeNull()
      expect(google.fetchGscReport).toHaveBeenCalledOnce()
    }

    // Cancelled while Google was answering: its answer is not stored.
    const held = db.select().from(gscSurfaceDailyTotals).all()
    vi.spyOn(google, 'fetchGscReport').mockReset().mockImplementation(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled }).run()
      return { rows: [{ keys: ['2026-08-09'], clicks: 9, impressions: 99, ctr: 0.1 }] }
    })
    await expect(sync('2026-08-12')).rejects.toThrow(SyncRunStopped)
    expect(db.select().from(gscSurfaceDailyTotals).all()).toEqual(held)

    googleAnswers({ impressions: 99, published: '2026-08-09' })
    db.update(runs).set({ status: RunStatuses.cancelled }).run()
    await expect(sync('2026-08-12')).rejects.toThrow(SyncRunStopped)
    expect(asked).toEqual([])
  })

  test('counts a day without an impression only from the first day Google showed the site', async () => {
    // Added on July 20. AI features first showed it on the 25th, and no image ever did.
    const google = (through: string) => googleGives({ 'overall web': each('2026-07-20', through, 100), 'generativeAi web': each('2026-07-25', through, 10) })
    google('2026-08-07')
    await sync('2026-08-10')
    const read = { coveredFrom: '2026-07-20', coveredThrough: '2026-08-07' }
    expect([coverage('overall', 'web'), coverage('generativeAi', 'web'), coverage('overall', 'image')]).toMatchObject([read, read, read])
    expect(days('overall', 'image')).toEqual([])
    expect(db.select().from(gscAiPageReads).all().filter(row => row.type === 'web').map(row => [row.month, row.coveredFrom])).toEqual([['2026-07', '2026-07-20'], ['2026-08', '2026-08-01']])

    // The next sync asks for 33 days again. Those before July 20 stay unknown.
    google('2026-08-12')
    await sync('2026-08-15')
    expect(askedFrom('overall', 'image', 'date')).toEqual(['2026-07-13'])
    expect(coverage('overall', 'image')).toMatchObject({ coveredFrom: '2026-07-20', coveredThrough: '2026-08-12' })

    // Nothing is known of a site that Google never showed.
    db.delete(gscSurfaceDailyTotals).run()
    db.delete(gscSurfaceCoverage).run()
    googleGives({})
    expect(await sync('2026-08-15', { searchThrough: null })).toBe(0)
    expect(db.select().from(gscSurfaceCoverage).all()).toEqual([])
    expect(split).toEqual([])
  })

  test('counts a day Google left out as read once its usual lag has passed and its search figures reach that far', async () => {
    const web = each('2026-03-01', '2026-12-08', 100)
    // Google already has November 27, a day earlier than usual.
    const ai: Days = { '2026-05-20': [0, 5], '2026-11-27': [2, 40] }
    const through = () => coverage('generativeAi', 'web')?.coveredThrough
    googleGives({ 'overall web': web, 'generativeAi web': ai })
    await sync('2026-11-28', { searchThrough: '2026-11-27' })
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-05-18', coveredThrough: '2026-11-27' })
    await sync('2026-12-03', { searchThrough: '2026-12-02' })
    expect(through()).toBe('2026-11-30')
    // Now it is late: its search figures stop at the 2nd, so later AI days may only be late too.
    await sync('2026-12-09', { searchThrough: '2026-12-02' })
    expect(through()).toBe('2026-12-02')
    // A sync that began earlier and ends now takes no day back.
    await sync('2026-12-03', { searchThrough: '2026-12-02' })
    expect(through()).toBe('2026-12-02')
    expect(days('generativeAi', 'web').map(row => [row.date, row.clicks, row.impressions])).toEqual([['2026-05-20', 0, 5], ['2026-11-27', 2, 40]])
  })

  test('saves the pages, countries and devices of the AI figures and of all traffic beside them', async () => {
    const reports = ['web', 'webMultimodal', 'discover'].flatMap(type => [`generativeAi ${type}`, `overall ${type}`])
    googleGives({ ...Object.fromEntries(reports.map((report, i) => [report, { '2026-11-26': [i, 100 + i] } as Days])), 'overall image': { '2026-11-26': [9, 90] } })
    expect(await sync('2026-11-29')).toBe(7)
    expect(days('generativeAi', 'web')).toEqual([{ projectId: 'p1', scope: 'generativeAi', type: 'web', date: '2026-11-26', clicks: 0, impressions: 100, position: null, aggregation: 'byProperty' }])
    expect(days('overall', 'web')).toEqual([{ projectId: 'p1', scope: 'overall', type: 'web', date: '2026-11-26', clicks: 1, impressions: 101, position: 3.5, aggregation: 'byProperty' }])
    // Discover has no devices, and images have no AI figures to compare.
    expect(db.select().from(gscReportBreakdowns).all().map(({ scope, type, dimension, value, date, clicks, position }) => [`${scope} ${type}`, dimension, value, date, clicks, position]).sort())
      .toEqual(reports.flatMap((report, i) => [
        ['country', 'usa'], ...(report.endsWith('discover') ? [] : [['device', 'MOBILE']]), ['page', PAGE],
      ].map(([dimension, value]) => [report, dimension, value, '2026-11-26', i, report.startsWith('overall') ? 3.5 : null])).sort())
    expect(coverage('overall', 'image')).toMatchObject({ coveredThrough: '2026-11-26', detailedFrom: null, detailedThrough: null })

    // Google orders equal rows as it likes, so one can stand on two pages of an answer.
    googleGives({ 'overall web': { '2026-11-26': [3, 30] } })
    vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(async () => ['/a', '/b', '/a'].map(value => ({ date: '2026-11-26', value, clicks: 1, impressions: 10, position: null })))
    await sync('2026-11-29')
    expect(pages().filter(([, value]) => value !== PAGE)).toEqual([['2026-11-26', '/a', 10], ['2026-11-26', '/b', 10]])
  })

  test('reads the parts of a day again only when Google changed the day, or on a full sync', async () => {
    const web = { 'overall web': { '2026-04-01': [1, 10] } as Days }
    const first: Days = { '2026-07-01': [1, 10], '2026-11-25': [2, 20], '2026-11-26': [3, 30] }
    googleGives({ ...web, 'generativeAi web': first })
    await sync('2026-11-29')
    // At most 30 days at once, the newest first, and no request for days without an impression.
    expect(askedByPage('generativeAi', 'web')).toEqual([['2026-10-28', '2026-11-26'], ['2026-06-30', '2026-07-29']])

    const second: Days = { ...first, '2026-11-25': [4, 40], '2026-11-27': [5, 50] }
    googleGives({ ...web, 'generativeAi web': second })
    await sync('2026-11-30')
    expect(askedByPage('generativeAi', 'web')).toEqual([['2026-11-25', '2026-11-27']])
    expect(pages()).toEqual([['2026-07-01', PAGE, 10], ['2026-11-25', PAGE, 40], ['2026-11-26', PAGE, 30], ['2026-11-27', PAGE, 50]])

    googleGives({ ...web, 'generativeAi web': second })
    await sync('2026-11-30')
    expect(split).toEqual([])
    // Google can move clicks to another page and leave the day as it was.
    await sync('2026-11-30', { full: true })
    expect(askedByPage('generativeAi', 'web')).toEqual([['2026-10-29', '2026-11-27'], ['2026-07-01', '2026-07-30']])
    expect(coverage('generativeAi', 'web')).toMatchObject({ detailedFrom: '2026-05-18', detailedThrough: '2026-11-27' })
  })

  test('keeps the newest stretches of a history that breaks off, and the next sync reads the rest', async () => {
    const answers = (published: string) => googleGives({ 'overall web': each('2026-04-01', '2026-04-01', 10), 'generativeAi web': each('2026-05-18', published, 10) })
    answers('2026-11-26')
    const answer = vi.mocked(google.fetchGscReportBreakdown).getMockImplementation()!
    vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(async (...args) => {
      if (args[2].dimension === 'page' && askedByPage('generativeAi', 'web').length === 2) throw refused
      return answer(...args)
    })
    await sync('2026-11-29')
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-05-18', detailedFrom: '2026-09-28', detailedThrough: '2026-11-26' })
    expect(pages().at(0)?.[0]).toBe('2026-09-28')

    answers('2026-11-28')
    await sync('2026-12-01')
    expect(askedByPage('generativeAi', 'web')).toEqual([
      ['2026-11-27', '2026-11-28'], ['2026-08-29', '2026-09-27'], ['2026-07-30', '2026-08-28'], ['2026-06-30', '2026-07-29'], ['2026-05-31', '2026-06-29'], ['2026-05-18', '2026-05-30'],
    ])
    expect(coverage('generativeAi', 'web')).toMatchObject({ detailedFrom: '2026-05-18', detailedThrough: '2026-11-28' })
    expect(pages().map(([date]) => date)).toEqual(calendarDateRange('2026-05-18', '2026-11-28'))
  })

  test('reads the days that 7.215.0 saved again, for how Google counted them and since when it knew the site', async () => {
    // It counted each report from its own first day, here the 25th. The site was added on July 20.
    const report = { projectId: 'p1', scope: 'generativeAi', type: 'web' } as const
    db.insert(gscSurfaceDailyTotals).values(calendarDateRange('2026-07-25', '2026-11-26').map(date => ({ ...report, date, clicks: 1, impressions: 10 }))).run()
    db.insert(gscSurfaceCoverage).values({ ...report, coveredFrom: '2026-07-25', coveredThrough: '2026-11-26', syncedAt: '2026-11-29T20:00:00Z' }).run()
    googleGives({ 'overall web': each('2026-07-20', '2026-11-27', 100), 'generativeAi web': each('2026-07-25', '2026-11-27', 10) })
    await sync('2026-11-30')
    expect(askedFrom('generativeAi', 'web', 'date')).toEqual(['2026-05-18'])
    expect(new Set(days('generativeAi', 'web').map(row => row.aggregation))).toEqual(new Set(['byProperty']))
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-07-20', coveredThrough: '2026-11-27', detailedFrom: '2026-07-20', detailedThrough: '2026-11-27' })
  })

  test('reads a month again until it has settled, never for fewer days than are stored', () => {
    const read = (syncedAt: string, coveredFrom = '2026-08-01') => [{ month: '2026-08', coveredFrom, coveredThrough: '2026-08-31', syncedAt }]
    const due = (...args: Parameters<typeof gscAiPageMonthsDue>) => gscAiPageMonthsDue(...args).map(row => [row.month, row.from, row.through])
    const september = ['2026-09', '2026-09-01', '2026-09-12']
    expect(due(read('2026-09-09T10:00:00Z'), '2026-08-01', '2026-09-12')).toEqual([['2026-08', '2026-08-01', '2026-08-31'], september])
    expect(due(read('2026-09-10T10:00:00Z'), '2026-08-01', '2026-09-12')).toEqual([september])
    expect(due(read('2026-09-09T10:00:00Z'), '2026-08-15', '2026-09-12')).toEqual([september])
  })
})

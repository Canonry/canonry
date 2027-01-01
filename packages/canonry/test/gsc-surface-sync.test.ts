import * as google from '@canonry/canonry-integration-google'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { and, asc, eq, lt, lte } from 'drizzle-orm'
import {
  gscAiPageMonths, gscAiPageReads, gscDailyTotals, gscReportBreakdowns, gscSurfaceCoverage, gscSurfaceDailyTotals, projects, runs, type DatabaseClient,
} from '@canonry/canonry-db'
import { calendarDateRange, GSC_STORED_SURFACES, RunKinds, RunStatuses, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gscAiPageMonthsDue, gscDetailsDue, syncGscSurfaces } from '../src/gsc-surface-sync.js'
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
/** Runs after each answer of Google, before the sync has it. */
let answered: () => void | Promise<void>

beforeEach(() => {
  db = createTestDatabase()
  answered = () => undefined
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
    await answered()
    const row = (key: string, clicks: number, impressions: number) => ({ keys: [key], clicks, impressions, ctr: clicks / impressions, position: position(request.scope) })
    const sum = (i: 0 | 1) => days.reduce((total, [, counts]) => total + counts[i], 0)
    return {
      responseAggregationType: 'byProperty',
      rows: request.dimension === 'date' ? days.map(([date, counts]) => row(date, ...counts)) : sum(1) > 0 ? [row(PAGE, sum(0), sum(1))] : undefined,
    }
  })
  vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(async (_token, _site, request) => {
    request.beforeRequest?.()
    split.push(request)
    await answered()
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

/** From here on Google refuses the requests for pages, countries and devices that `fails` names. */
function refuseParts(fails: (request: google.FetchGscReportBreakdownOptions) => boolean) {
  const answer = vi.mocked(google.fetchGscReportBreakdown).getMockImplementation()!
  vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(async (...args) => {
    if (fails(args[2])) throw refused
    return answer(...args)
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
const pages = (scope = 'generativeAi') => db.select().from(gscReportBreakdowns).orderBy(asc(gscReportBreakdowns.date)).all()
  .filter(row => row.scope === scope && row.dimension === 'page').map(({ date, value, impressions }) => [date, value, impressions])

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

    // Google revises recent days, up to ten before the last one read, and a quiet tail has no rows but was read.
    googleAnswers({ impressions: 20, published: '2026-08-20' })
    await sync('2026-09-02')
    const web = days('generativeAi', 'web')
    expect(web.map(row => row.date)).toEqual(calendarDateRange('2026-05-18', '2026-08-20'))
    expect(web.find(row => row.date === '2026-07-27')?.impressions).toBe(10)
    expect(web.find(row => row.date === '2026-07-28')?.impressions).toBe(20)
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
    // Ten days before the last one, because Google may have corrected those since.
    for (const report of [['generativeAi', 'web'], ['overall', 'image']] as const) expect(askedFrom(...report, 'date')).toEqual(['2026-07-28'])
    expect(days('generativeAi', 'web').map(row => row.date)).toEqual(calendarDateRange('2026-05-18', '2026-12-28'))

    googleAnswers({ impressions: 10, published: '2028-12-28' })
    await sync('2028-12-31')
    const kept = { coveredFrom: '2027-09-05', coveredThrough: '2028-12-28' }
    expect(coverage('generativeAi', 'web')).toMatchObject({ ...kept, detailedFrom: kept.coveredFrom, detailedThrough: kept.coveredThrough })
    // The old days stay stored, outside the range that counts as read.
    expect(days('generativeAi', 'web')[0]?.date).toBe('2026-05-18')
  })

  test('keeps stored days when a report fails or comes back empty', async () => {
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
  })

  test('asks and saves nothing more once its run is cancelled, whichever answer that follows', async () => {
    const stored = () => [gscSurfaceDailyTotals, gscSurfaceCoverage, gscReportBreakdowns, gscAiPageMonths, gscAiPageReads].map(table => db.select().from(table).all())
    db.$client.exec('SAVEPOINT start')
    for (let requests = 0, finished = false; !finished; requests++) {
      let atCancel = stored()
      answered = () => {
        if (asked.length + split.length !== requests) return
        db.update(runs).set({ status: RunStatuses.cancelled }).run()
        atCancel = stored()
      }
      googleAnswers({ impressions: 10, oldest: '2026-07-20', published: '2026-08-07' })
      void answered()
      const outcome: unknown = await sync('2026-08-10').catch((err: unknown) => err)
      finished = asked.length + split.length < requests
      if (!finished) {
        expect(outcome, `cancelled after ${requests} requests`).toBeInstanceOf(SyncRunStopped)
        expect(asked.length + split.length).toBe(requests)
        expect(stored(), `cancelled after ${requests} requests`).toEqual(atCancel)
      }
      db.$client.exec('ROLLBACK TO start')
    }
  })

  test('takes the only days of a report away when Google does', async () => {
    const web = { 'overall web': each('2026-04-01', '2027-02-26', 100) }
    const multimodal = () => [days('generativeAi', 'webMultimodal').length, db.select().from(gscReportBreakdowns).all().filter(row => row.type === 'webMultimodal').length]
    // The day had not settled when it was read, so it can be gone however long the next sync takes to come.
    for (const [next, through] of [['2026-12-31', '2026-12-28'], ['2027-03-01', '2027-02-26']] as const) {
      googleGives({ ...web, 'generativeAi webMultimodal': { '2026-12-27': [0, 1] } })
      await sync('2026-12-29')
      expect(multimodal()).toEqual([1, 3])
      googleGives(web)
      await sync(next)
      expect(multimodal()).toEqual([0, 0])
      expect(coverage('generativeAi', 'webMultimodal')).toMatchObject({ coveredThrough: through, detailedThrough: through })
    }
  })

  test('changes a stored day only together with its pages, countries and devices', async () => {
    const without = (date: string, has: Days): Days => Object.fromEntries(Object.entries(has).filter(([day]) => day !== date))
    const googleHasDays = (has: Days) => googleGives({ 'overall web': has, 'generativeAi web': has })
    const totals = (scope: string) => days(scope, 'web').map(row => [row.date, row.clicks, row.impressions])
    const sorted = (has: Days, from = '2026-04-01') => Object.entries(has).filter(([date]) => date >= from).sort(([a], [b]) => a.localeCompare(b))
    /** Both reports hold the days of `has`, and the parts of the days in `parts`, which the AI figures begin. */
    const expectStored = (has: Days, parts: Days, label: string) => {
      expect(totals('overall'), label).toEqual(sorted(has).map(([date, counts]) => [date, ...counts]))
      expect(totals('generativeAi'), label).toEqual(sorted(has, '2026-05-18').map(([date, counts]) => [date, ...counts]))
      for (const scope of ['overall', 'generativeAi']) expect(pages(scope), label).toEqual(sorted(parts, '2026-05-18').map(([date, [, impressions]]) => [date, PAGE, impressions]))
    }
    const first = without('2026-12-10', { '2026-04-01': [1, 10], '2026-05-18': [1, 50], ...each('2026-11-20', '2026-12-27', 50) })
    googleHasDays(first)
    await sync('2026-12-29')
    expectStored(first, first, 'first sync')
    db.$client.exec('SAVEPOINT first')

    for (const [change, corrected, full] of [
      ['clicks corrected', { ...first, '2026-12-05': [2, 50] }, false],
      ['impressions corrected', { ...first, '2026-12-05': [1, 60] }, false],
      ['two days taken away', without('2026-12-15', without('2026-12-05', first)), false],
      ['a day added before a corrected one', { ...first, '2026-12-10': [1, 50], '2026-12-15': [1, 60] }, false],
      ['the first days corrected, full sync', { ...first, '2026-04-01': [2, 10], '2026-05-18': [2, 50] }, true],
    ] as [string, Days, boolean][]) {
      const now: Days = { ...corrected, '2026-12-28': [1, 50] }
      googleHasDays(now)
      refuseParts(request => request.dimension === 'country')
      await sync('2026-12-30', { full })
      // Only a day without parts has its new total: one from before the AI figures, and the newest.
      expectStored({ ...first, '2026-04-01': now['2026-04-01']!, '2026-12-28': [1, 50] }, first, `${change}, countries refused`)
      expect(coverage('generativeAi', 'web'), change).toMatchObject({ coveredThrough: '2026-12-28', detailedFrom: '2026-05-18', detailedThrough: '2026-12-27' })

      googleHasDays(now)
      await sync('2026-12-30', { full })
      expectStored(now, now, change)
      expect(coverage('generativeAi', 'web'), change).toMatchObject({ detailedFrom: '2026-05-18', detailedThrough: '2026-12-28' })
      db.$client.exec('ROLLBACK TO first')
    }
  })

  test('reads the parts of every day Google refused them for, however long ago', async () => {
    const google = (through: string) => googleGives({ 'overall web': each('2026-07-20', through, 10) })
    google('2026-08-07')
    await sync('2026-08-10')
    for (const [today, through] of [['2026-09-20', '2026-09-17'], ['2026-11-10', '2026-11-07']] as const) {
      google(through)
      refuseParts(() => true)
      await sync(today)
      expect(coverage('overall', 'web')).toMatchObject({ coveredThrough: through, detailedThrough: '2026-08-07' })
    }
    google('2026-11-08')
    await sync('2026-11-11')
    expect(pages('overall').map(([date]) => date)).toEqual(calendarDateRange('2026-07-20', '2026-11-08'))
  })

  test('leaves days it did not ask for to the sync that did', async () => {
    const google = (from: string, through: string) => googleGives({ 'overall web': each(from, through, 10) })
    google('2026-07-20', '2026-12-27')
    await sync('2026-12-29')
    // While the next sync waits for its first answer, another one finds that Google showed the site
    // since June. It saves the totals of those days, and Google refuses it their parts.
    google('2026-07-20', '2026-12-28')
    answered = async () => {
      answered = () => undefined
      db.insert(gscDailyTotals).values({ id: 'june', projectId: 'p1', date: '2026-06-01', clicks: 1, impressions: 10, position: '3', createdAt: '2026-12-30T00:00:00Z' }).run()
      google('2026-06-01', '2026-12-28')
      refuseParts(() => true)
      await sync('2026-12-30')
      google('2026-06-01', '2026-12-28')
    }
    await sync('2026-12-30')
    const all = calendarDateRange('2026-06-01', '2026-12-28')
    expect(days('overall', 'web').map(row => row.date)).toEqual(all)
    await sync('2026-12-30')
    expect(pages('overall').map(([date]) => date)).toEqual(all)
  })

  test('starts its reports later when Google takes the first day of the site away', async () => {
    const starts = () => ['overall', 'generativeAi'].map(scope => coverage(scope, 'web')).map(read => [read?.coveredFrom, read?.detailedFrom])
    const google = (through: string, first: Days = {}) => googleGives({
      'overall web': { ...first, ...each('2026-11-22', through, 100) }, 'generativeAi web': each('2026-11-22', through, 10),
    })
    google('2026-11-25', { '2026-11-20': [0, 1] })
    await sync('2026-11-28')
    expect(starts()).toEqual([['2026-11-20', '2026-11-20'], ['2026-11-20', '2026-11-20']])
    google('2026-11-26')
    await sync('2026-11-29')
    google('2026-11-27')
    await sync('2026-11-30')
    // A share needs every day of the AI figures in all traffic too.
    expect(starts()).toEqual([['2026-11-22', '2026-11-22'], ['2026-11-22', '2026-11-22']])
  })

  test('neither counts nor changes the days of another project', async () => {
    const tables = [gscDailyTotals, gscSurfaceDailyTotals, gscSurfaceCoverage, gscReportBreakdowns, gscAiPageMonths, gscAiPageReads]
    const rowsOf = (projectId: string) => tables.map(table => db.select().from(table).where(eq(table.projectId, projectId)).all())
    const site = (from: string) => googleGives({ 'overall web': each(from, '2026-11-27', 100), 'generativeAi web': each(from, '2026-11-27', 10) })
    // The other site is older.
    db.insert(projects).values({ ...db.select().from(projects).get()!, id: 'p2', name: 'summit', canonicalDomain: 'summit.example.com' }).run()
    site('2026-04-01')
    await sync('2026-11-30')
    for (const table of tables) db.update(table).set({ projectId: 'p2' }).run()
    db.insert(gscDailyTotals).values({ id: 'march', projectId: 'p2', date: '2026-03-01', clicks: 1, impressions: 10, position: '3', createdAt: '2026-11-30T00:00:00Z' }).run()
    const before = rowsOf('p2')

    site('2026-07-20')
    await sync('2026-11-30')
    expect(rowsOf('p2')).toEqual(before)
    const starts = db.select().from(gscSurfaceCoverage).where(eq(gscSurfaceCoverage.projectId, 'p1')).all().map(row => row.coveredFrom)
    expect(starts).toEqual(Array(GSC_STORED_SURFACES.length + 1).fill('2026-07-20'))
  })

  test('goes back for the past of a report that starts later than the site', async () => {
    // Google refuses all web traffic once, and its search figures reach back only a month. It showed an image before any page.
    const google = (through: string) => ({
      'overall web': each('2026-02-01', through, 100), 'overall image': { '2026-01-15': [0, 1] } as Days,
      'overall discover': each('2026-03-01', through, 20), 'generativeAi discover': each('2026-12-01', through, 5),
    })
    db.insert(gscDailyTotals).values(calendarDateRange('2026-11-26', '2026-12-27').map(date => ({ id: date, projectId: 'p1', date, clicks: 1, impressions: 100, position: '3', createdAt: `${date}T00:00:00Z` }))).run()
    googleGives({ ...google('2026-12-27'), 'overall web': refused })
    await sync('2026-12-29')
    expect(coverage('generativeAi', 'discover')).toMatchObject({ coveredFrom: '2026-11-26', detailedFrom: '2026-11-26' })

    const starts = () => GSC_STORED_SURFACES.map(({ scope, type }) => coverage(scope, type)?.coveredFrom)
    const whole = GSC_STORED_SURFACES.map(({ scope }) => scope === 'generativeAi' ? '2026-05-18' : '2026-01-15')
    googleGives(google('2026-12-28'))
    await sync('2026-12-30')
    expect(starts()).toEqual(whole)
    expect(coverage('generativeAi', 'discover')).toMatchObject({ detailedFrom: '2026-05-18', detailedThrough: '2026-12-28' })
    // With nothing missing, a sync asks for its own window.
    const askedDays = () => new Set(asked.filter(row => row.dimension === 'date').map(row => row.startDate))
    googleGives(google('2026-12-29'))
    await sync('2026-12-31')
    expect(askedDays()).toEqual(new Set(['2026-11-28']))

    // v8 previews saved all traffic only since May 18.
    const discover = and(eq(gscSurfaceDailyTotals.scope, 'overall'), lt(gscSurfaceDailyTotals.date, '2026-05-18'))
    db.delete(gscSurfaceDailyTotals).where(discover).run()
    db.update(gscSurfaceCoverage).set({ coveredFrom: '2026-05-18' }).run()
    googleGives(google('2026-12-30'))
    await sync('2027-01-01')
    expect(days('overall', 'discover')[0]?.date).toBe('2026-03-01')
    // Only the newest days lack their pages.
    expect(askedByPage('overall', 'discover')).toEqual([['2026-12-30', '2026-12-30']])
    googleGives(google('2026-12-31'))
    await sync('2027-01-02')
    expect(starts()).toEqual(whole)
  })

  test('counts a day without an impression only from the first day Google showed the site', async () => {
    // Added on July 20. AI features first showed it on the 25th, and no image ever did.
    const google = (through: string) => googleGives({ 'overall web': each('2026-07-20', through, 100), 'generativeAi web': each('2026-07-25', through, 10) })
    google('2026-07-21')
    await sync('2026-07-22')
    expect(coverage('overall', 'web')).toMatchObject({ coveredFrom: '2026-07-20', coveredThrough: '2026-07-21' })
    // Google may yet publish an image for either day.
    expect(coverage('overall', 'image')).toBeUndefined()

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
    expect(pages('overall').filter(([, value]) => value !== PAGE)).toEqual([['2026-11-26', '/a', 10], ['2026-11-26', '/b', 10]])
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
    // The first sync gets the totals alone.
    answers('2026-11-26')
    refuseParts(() => true)
    await sync('2026-11-29')
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-05-18', detailedFrom: null })

    answers('2026-11-26')
    refuseParts(request => request.dimension === 'page' && askedByPage('generativeAi', 'web').length === 2)
    await sync('2026-11-29')
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-05-18', detailedFrom: '2026-09-28', detailedThrough: '2026-11-26' })
    expect(pages().at(0)?.[0]).toBe('2026-09-28')
    expect(days('generativeAi', 'web')[0]?.date).toBe('2026-05-18')

    answers('2026-11-28')
    await sync('2026-12-01')
    expect(askedByPage('generativeAi', 'web')).toEqual([
      ['2026-11-27', '2026-11-28'], ['2026-08-29', '2026-09-27'], ['2026-07-30', '2026-08-28'], ['2026-06-30', '2026-07-29'], ['2026-05-31', '2026-06-29'], ['2026-05-18', '2026-05-30'],
    ])
    expect(coverage('generativeAi', 'web')).toMatchObject({ detailedFrom: '2026-05-18', detailedThrough: '2026-11-28' })
    expect(pages().map(([date]) => date)).toEqual(calendarDateRange('2026-05-18', '2026-11-28'))
  })

  test('reads what 7.215.0 saved again, for how Google counted it and since when Google knew the site', async () => {
    // It counted each report from its own first day, or from a month back when it had none. The site was added on July 20.
    const saved = (scope: 'generativeAi' | 'overall', type: 'web' | 'discover' | 'image', from: string, coveredFrom = from) => {
      const report = { projectId: 'p1', scope, type }
      db.insert(gscSurfaceDailyTotals).values(calendarDateRange(from, '2026-11-26').map(date => ({ ...report, date, clicks: 1, impressions: 10 }))).run()
      db.insert(gscSurfaceCoverage).values({ ...report, coveredFrom, coveredThrough: '2026-11-26', syncedAt: '2026-11-29T20:00:00Z' }).run()
    }
    saved('generativeAi', 'web', '2026-07-25')
    saved('generativeAi', 'discover', '2026-11-20', '2026-07-01')
    saved('overall', 'image', '2026-08-25')
    const month = { projectId: 'p1', month: '2026-07', coveredThrough: '2026-07-31', syncedAt: '2026-11-29T20:00:00Z' }
    db.insert(gscAiPageReads).values([
      { ...month, type: 'web', coveredFrom: '2026-07-25' }, { ...month, type: 'discover', coveredFrom: '2026-07-01' },
      { ...month, type: 'discover', month: '2026-06', coveredFrom: '2026-06-25', coveredThrough: '2026-06-30' },
    ]).run()

    googleGives({
      'overall web': each('2026-07-20', '2026-11-27', 100), 'generativeAi web': each('2026-07-25', '2026-11-27', 10),
      'generativeAi discover': each('2026-11-20', '2026-11-27', 10), 'overall image': each('2026-08-25', '2026-11-27', 10),
    })
    await sync('2026-11-30')
    expect(askedFrom('generativeAi', 'web', 'date')).toEqual(['2026-05-18'])
    expect(new Set(days('generativeAi', 'web').map(row => row.aggregation))).toEqual(new Set(['byProperty']))
    const read = { coveredFrom: '2026-07-20', coveredThrough: '2026-11-27' }
    const detailed = { ...read, detailedFrom: '2026-07-20', detailedThrough: '2026-11-27' }
    expect([coverage('generativeAi', 'web'), coverage('generativeAi', 'discover'), coverage('overall', 'image')]).toMatchObject([detailed, detailed, read])
    const months = db.select().from(gscAiPageReads).where(lte(gscAiPageReads.month, '2026-07')).orderBy(asc(gscAiPageReads.type)).all()
    expect(months.map(row => [row.type, row.coveredFrom])).toEqual([['discover', '2026-07-20'], ['web', '2026-07-20'], ['webMultimodal', '2026-07-20']])
  })

  test('reads pages, countries and devices in an order that leaves no hole wherever a sync stops', () => {
    const day = (offset: number) => shiftIsoCalendarDate('2026-05-18', offset)
    // Days: the first that is wanted, then how long the stored range, its days to come and the changed part are.
    fc.assert(fc.property(fc.nat(90), fc.nat(90), fc.nat(90), fc.option(fc.nat(90)), fc.boolean(), fc.nat(12), (past, length, later, since, full, stop) => {
      const read = { from: day(past), through: day(past + length) }
      const wanted = { from: day(0), through: day(past + length + later) }
      const changed = since === null ? undefined : day(past + Math.min(since, length))
      const due = gscDetailsDue(read, wanted, changed, full)
      const asked = due.flatMap(({ from, through }) => calendarDateRange(from, through))
      expect(due.every(({ from, through }) => calendarDateRange(from, through).length <= 30)).toBe(true)
      // Each day at most once: those that lack their parts, those from the first change on, or all.
      const again = full ? read.from : changed ?? shiftIsoCalendarDate(read.through, 1)
      expect(asked.sort()).toEqual(calendarDateRange(wanted.from, wanted.through).filter(date => date < read.from || date >= again))

      const have = new Set(calendarDateRange(read.from, read.through))
      for (const { from, through } of due.slice(0, stop)) for (const date of calendarDateRange(from, through)) have.add(date)
      const sorted = [...have].sort()
      expect(sorted).toEqual(calendarDateRange(sorted[0]!, sorted.at(-1)!))
    }))
  })

  test('reads a month again until it has settled, never for fewer days than are stored', () => {
    const read = (syncedAt: string, coveredFrom = '2026-08-01') => [{ month: '2026-08', coveredFrom, coveredThrough: '2026-08-31', syncedAt }]
    const due = (...args: Parameters<typeof gscAiPageMonthsDue>) => gscAiPageMonthsDue(...args).map(row => [row.month, row.from, row.through])
    const september = ['2026-09', '2026-09-01', '2026-09-12']
    expect(due(read('2026-09-09T10:00:00Z'), '2026-08-01', '2026-09-12')).toEqual([['2026-08', '2026-08-01', '2026-08-31'], september])
    expect(due(read('2026-09-10T10:00:00Z'), '2026-08-01', '2026-09-12')).toEqual([september])
    expect(due(read('2026-09-09T10:00:00Z'), '2026-08-15', '2026-09-12')).toEqual([september])
    // More of it is known than was read.
    expect(due(read('2026-09-10T10:00:00Z', '2026-08-10'), '2026-08-01', '2026-09-12')).toEqual([['2026-08', '2026-08-01', '2026-08-31'], september])
    // Google showed the site until the 12th, and weeks later again.
    const quiet = [{ ...read('2026-09-10T10:00:00Z')[0]!, coveredThrough: '2026-08-12' }]
    expect(due(quiet, '2026-08-01', '2026-08-12')).toEqual([])
    expect(due(quiet, '2026-08-01', '2026-09-12')).toEqual([['2026-08', '2026-08-01', '2026-08-31'], september])
  })
})

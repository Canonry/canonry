import * as google from '@canonry/canonry-integration-google'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { gscAiPageMonths, gscAiPageReads, gscSurfaceCoverage, gscSurfaceDailyTotals, projects, runs, type DatabaseClient } from '@canonry/canonry-db'
import { calendarDateRange, RunKinds, RunStatuses, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gscAiPageMonthsDue, syncGscSurfaces } from '../src/gsc-surface-sync.js'
import { SyncRunStopped } from '../src/sync-claim.js'

type Request = google.FetchGscReportOptions
const PROPERTY = 'sc-domain:harborline.example.com'
const PAGE = 'https://harborline.example.com/rooms'

let db: DatabaseClient
let asked: Request[]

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

/** One row for each day (or one page) in the range Google still keeps and has published. */
function googleAnswers(day: { impressions: number; oldest?: string; published: string }, fails: (request: Request) => boolean = () => false) {
  asked = []
  vi.spyOn(google, 'fetchGscReport').mockImplementation(async (_token, _site, request) => {
    asked.push(request)
    if (fails(request)) throw new google.GoogleApiError('Search Console refused the report', 400)
    const days = calendarDateRange(request.startDate, request.endDate).filter(date => date >= (day.oldest ?? '') && date <= day.published)
    const counts = { clicks: 1, impressions: day.impressions, ctr: 0.1 }
    if (request.dimension === 'date') return { rows: days.map(date => ({ keys: [date], ...counts })) }
    return { rows: [{ keys: [PAGE], ...counts, impressions: day.impressions * days.length }] }
  })
}

const sync = (today: string, syncStart = shiftIsoCalendarDate(today, -33)) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T20:00:00Z`) })
  return syncGscSurfaces(db, 'p1', 'r1', 'token', PROPERTY, { syncStart, oldestKept: shiftIsoCalendarDate(today, -483), today })
}
const days = (scope: 'generativeAi' | 'overall', type: 'web' | 'discover' | 'image') =>
  db.select().from(gscSurfaceDailyTotals).all().filter(row => row.scope === scope && row.type === type).sort((a, b) => a.date.localeCompare(b.date))
const coverage = (scope: string, type: string) => db.select().from(gscSurfaceCoverage).all().find(row => row.scope === scope && row.type === type)
const askedFrom = (scope: string, type: string, dimension: string) => asked.filter(row => row.scope === scope && row.type === type && row.dimension === dimension).map(row => row.startDate)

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
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2027-09-05', coveredThrough: '2028-12-28' })
    // The old days stay stored, outside the range that counts as read.
    expect(days('generativeAi', 'web')[0]?.date).toBe('2026-05-18')
  })

  test('keeps stored days when a report fails, and saves nothing for a stopped run', async () => {
    googleAnswers({ impressions: 10, published: '2026-08-07' })
    await sync('2026-08-10')
    const before = { days: days('overall', 'discover'), coverage: coverage('overall', 'discover'), pages: db.select().from(gscAiPageReads).all() }
    googleAnswers({ impressions: 50, published: '2026-08-08' }, request => request.dimension === 'page' || (request.scope === 'overall' && request.type === 'discover'))
    expect(await sync('2026-08-11')).toBeGreaterThan(0)
    expect({ days: days('overall', 'discover'), coverage: coverage('overall', 'discover'), pages: db.select().from(gscAiPageReads).all() }).toEqual(before)
    expect(days('overall', 'image').at(-1)).toMatchObject({ date: '2026-08-08', impressions: 50 })

    googleAnswers({ impressions: 1, published: '2026-08-09' }, () => true)
    expect(await sync('2026-08-12')).toBeNull()

    // A throttle would only repeat, so nothing else is asked.
    vi.spyOn(google, 'fetchGscReport').mockReset().mockRejectedValue(new google.GoogleApiError('Quota exceeded', 429))
    expect(await sync('2026-08-12')).toBeNull()
    expect(google.fetchGscReport).toHaveBeenCalledOnce()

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
  test('does not call days before the site was in Search Console days without impressions', async () => {
    googleAnswers({ impressions: 10, oldest: '2026-07-20', published: '2026-08-07' }, () => false)
    await sync('2026-08-10')
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-07-20' })
    expect(db.select().from(gscAiPageReads).all().filter(row => row.type === 'web').map(row => [row.month, row.coveredFrom])).toEqual([['2026-07', '2026-07-20'], ['2026-08', '2026-08-01']])

    // Neither does a later sync, whose window starts before the site did.
    await sync('2026-08-11')
    await sync('2026-08-12', '2025-04-16')
    expect(coverage('generativeAi', 'web')).toMatchObject({ coveredFrom: '2026-07-20' })
    expect(coverage('overall', 'image')).toMatchObject({ coveredFrom: '2026-07-20' })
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

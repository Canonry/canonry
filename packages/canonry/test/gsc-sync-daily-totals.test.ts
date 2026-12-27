import * as google from '@canonry/canonry-integration-google'
import { describe, it, test, expect, beforeEach, onTestFinished, vi } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  runs,
  gscSearchData,
  gscAiDailyTotals,
  gscDailyTotals,
  gscQueryDailyTotals,
  gscDataWatermarks,
} from '@canonry/canonry-db'
import { calendarDateRange, GSC_AI_START_DATE, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import type { CanonryConfig } from '../src/config.js'
import { executeGscSync } from '../src/gsc-sync.js'

// --- mock the integration HTTP clients (no network in unit tests) ---
const fetchSearchAnalyticsMock = vi.fn()
const fetchGscReportMock = vi.fn<typeof google.fetchGscReport>()
const inspectUrlMock = vi.fn()
const refreshAccessTokenMock = vi.fn()

beforeEach(() => {
  vi.spyOn(google, 'fetchSearchAnalytics').mockImplementation(fetchSearchAnalyticsMock)
  vi.spyOn(google, 'fetchGscReport').mockImplementation(fetchGscReportMock)
  vi.spyOn(google, 'inspectUrl').mockImplementation(inspectUrlMock)
  vi.spyOn(google, 'refreshAccessToken').mockImplementation(refreshAccessTokenMock)
  vi.spyOn(google, 'listSitemaps').mockResolvedValue([])
  return () => { vi.restoreAllMocks() }
})

const DOMAIN = 'harborline.example.com'
const PROPERTY = 'sc-domain:harborline.example.com'

/** YYYY-MM-DD for `n` days before now — used so seeded dates land inside the
 * sync window (`daysAgo(lag+1)` .. `daysAgo(lag+days)`, lag=3, days=30). */
function daysAgo(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return d.toISOString().slice(0, 10)
}

/**
 * Today on GSC's PACIFIC reporting calendar — the calendar the sync bounds its
 * fetch by. A UTC "today" names the next day between 00:00 and 08:00 UTC.
 */
function pacificToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
}

function seedProject(db: ReturnType<typeof createClient>) {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj_gsc',
    name: 'harborline',
    displayName: 'Harborline',
    canonicalDomain: DOMAIN,
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
}

function seedRun(db: ReturnType<typeof createClient>, runId: string) {
  db.insert(runs).values({
    id: runId,
    projectId: 'proj_gsc',
    kind: 'gsc-sync',
    status: 'queued',
    trigger: 'manual',
    createdAt: new Date().toISOString(),
  }).run()
}

function testConfig(): CanonryConfig {
  return {
    google: {
      clientId: 'cid',
      clientSecret: 'csec',
      connections: [
        {
          domain: DOMAIN,
          connectionType: 'gsc',
          accessToken: 'tok',
          refreshToken: 'rt',
          // Far-future expiry so the refresh branch (and saveConfigPatch) is skipped.
          tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          propertyId: PROPERTY,
          scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    },
  } as unknown as CanonryConfig
}

beforeEach(() => {
  vi.clearAllMocks()
  fetchGscReportMock.mockResolvedValue({})
  // No URL inspections (keeps the secondary inspection pass a no-op).
  inspectUrlMock.mockResolvedValue({
    inspectionResult: { indexStatusResult: { indexingState: 'INDEXING_ALLOWED' } },
  })
})

describe('executeGscSync — fetch window', () => {
  test('asks Google through today instead of stopping at a hard-coded lag', async () => {
    // The ceiling used to be `today - GSC_DATA_LAG_DAYS`, so the sync never
    // requested the most recent day Google had already published and stored
    // data stayed a day behind the Search Console UI on every run. Google's
    // delay varies, so the only correct ceiling is today: the API returns the
    // days that exist and omits the rest.
    const db = createTestDatabase()
    try {
      seedProject(db)
      seedRun(db, 'run_window')
      fetchSearchAnalyticsMock.mockResolvedValue([])

      await executeGscSync(db, 'run_window', 'proj_gsc', { config: testConfig() })

      // GSC's reporting calendar is Pacific, not UTC.
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date())
      for (const call of fetchSearchAnalyticsMock.mock.calls) {
        expect((call[2] as { endDate: string }).endDate).toBe(today)
      }
      // The lag still pads the START, so a 30-day request still covers 30 days
      // of PUBLISHED data rather than 30 minus the delay.
      const firstCall = fetchSearchAnalyticsMock.mock.calls[0]!
      const start = new Date(Date.parse(`${today}T00:00:00Z`) - 33 * 86_400_000)
        .toISOString().slice(0, 10)
      expect((firstCall[2] as { startDate: string }).startDate).toBe(start)
    } finally {
      db.$client.close()
    }
  })
})

describe('executeGscSync — days since the last sync', () => {
  // The 30th in UTC, still the 29th on Google's Pacific calendar.
  const today = '2026-11-29'
  const dayBefore = (days: number) => shiftIsoCalendarDate(today, -days)
  const tables = [gscSearchData, gscDailyTotals, gscQueryDailyTotals]
  let db: ReturnType<typeof createClient>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T05:00:00Z') })
    return () => {
      db.$client.close()
      vi.useRealTimers()
    }
  })

  /** A project whose stored data ends `days` before today. Its last sync ran `asked` days before today, or yesterday without saying how far it asked. */
  function away(days: number, asked?: number) {
    db = createTestDatabase()
    seedProject(db)
    db.insert(gscDataWatermarks).values({
      projectId: 'proj_gsc', dataThroughDate: dayBefore(days), syncedThroughDate: asked === undefined ? null : dayBefore(asked),
      updatedAt: new Date(Date.now() - (asked ?? 1) * 86_400_000).toISOString(),
    }).run()
  }

  /**
   * One row a day in every report, or in the daily totals alone when Google withholds every query.
   * A report longer than `maxDays` is over the row limit, so it fails whole.
   */
  function googleAnswers(maxDays: number, fails: (report: { dimensions?: string[]; startDate: string; endDate: string }) => boolean = () => false, withheld = false) {
    fetchSearchAnalyticsMock.mockReset().mockImplementation(async (_token: string, _property: string, report: { startDate: string; endDate: string; dimensions?: string[] }) => {
      vi.setSystemTime(Date.now() + 1000)
      const dates = calendarDateRange(report.startDate, report.endDate)
      const endless = fetchSearchAnalyticsMock.mock.calls.length > 100
      if (dates.length > maxDays || fails(report) || endless) throw new Error('Search Console refused the report')
      const row: Record<string, string> = { query: 'harborline', page: `https://${DOMAIN}/`, country: 'usa', device: 'DESKTOP' }
      const keys = report.dimensions ?? ['query', 'page', 'country', 'device', 'date']
      if (withheld && keys.includes('query')) return []
      return dates.map(date => ({ keys: keys.map(key => row[key] ?? date), clicks: 1, impressions: 10, ctr: 0.1, position: 5 }))
    })
  }

  async function sync(id: string, days?: number) {
    seedRun(db, id)
    await executeGscSync(db, id, 'proj_gsc', { config: testConfig(), days })
  }

  /** The day of every stored row, per report. */
  const storedDays = () => tables.map(table => db.select({ date: table.date }).from(table).orderBy(table.date).all().map(row => row.date))

  test('collects every day since the last stored one, in reports no longer than a usual sync', async () => {
    // Days since the last stored one, days asked for, days to collect, the longest report that fits the row limit, and
    // days since the last sync. A quiet site has no rows for days it was asked about, and does not start over for them.
    for (const [since, days, collected, longest, asked] of [
      [3, undefined, 30, 34], [3, -5, 30, 34], [80, undefined, 81, 34], [80, 7, 81, 11], [600, undefined, 480, 34],
      [400, undefined, 30, 34, 1], [120, undefined, 84, 34, 80],
    ] as const) {
      away(since, asked)
      googleAnswers(longest)
      await sync('run_away', days)

      const every = calendarDateRange(dayBefore(collected + 3), today)
      expect(storedDays(), `${since} days away`).toEqual(tables.map(() => every))
      // The month check reads which days one sync covered from this shared timestamp.
      const { updatedAt } = db.select().from(gscDataWatermarks).get()!
      expect(db.selectDistinct({ createdAt: gscDailyTotals.createdAt }).from(gscDailyTotals).all()).toEqual([{ createdAt: updatedAt }])
    }
  })

  test('leaves no hole in the stored days wherever a long sync stops', async () => {
    // A usual sync, and this many days later one that is longer because of the time away, the days asked for, or both.
    for (const [later, days] of [[1, 90], [80, undefined], [80, 200]] as const) {
      for (let answered = 0, complete = false; !complete; answered++) {
        db = createTestDatabase()
        seedProject(db)
        const now = Date.now()
        vi.setSystemTime(now - later * 86_400_000)
        googleAnswers(500)
        await sync('run_usual')
        const usual = db.select().from(gscDataWatermarks).get()!
        vi.setSystemTime(now)
        googleAnswers(500, () => fetchSearchAnalyticsMock.mock.calls.length > answered)
        complete = await sync('run_long', days).then(() => true, () => false)

        const label = `${later} days later, stopped after ${answered} reports`
        const watermark = db.select().from(gscDataWatermarks).get()!
        expect(watermark.dataThroughDate >= usual.dataThroughDate, label).toBe(true)
        for (const stored of storedDays()) {
          expect(stored, label).toEqual(calendarDateRange(stored[0]!, stored.at(-1)!))
          expect(stored.at(-1)! >= watermark.dataThroughDate, label).toBe(true)
        }
        if (complete) expect(watermark).toMatchObject({ dataThroughDate: today, syncedThroughDate: today })
        db.$client.close()
        vi.setSystemTime(now)
      }
    }
    // A first sync that stops before its third report records no day to go on from.
    for (const [answered, withheld] of [[1, false], [2, false], [2, true]] as const) {
      db = createTestDatabase()
      seedProject(db)
      const now = Date.now()
      vi.setSystemTime(now - 45 * 86_400_000)
      googleAnswers(500, report => (report.dimensions?.length ?? 0) >= answered, withheld)
      await expect(sync('run_first')).rejects.toThrow('refused')
      vi.setSystemTime(now)
      googleAnswers(500, undefined, withheld)
      await sync('run_next')
      const every = calendarDateRange(dayBefore(82), today)
      expect(storedDays(), `first sync stopped after ${answered} reports${withheld ? ', queries withheld' : ''}`).toEqual(withheld ? [[], every, []] : [every, every, every])
      vi.setSystemTime(now)
      if (!withheld) db.$client.close()
    }
  })

  test('keeps daily syncs going when a first long sync meets an old month it cannot read', async () => {
    db = createTestDatabase()
    seedProject(db)
    const unreadable = dayBefore(50)
    googleAnswers(500, report => report.startDate <= unreadable && report.endDate >= unreadable)
    await expect(sync('run_first', 90)).rejects.toThrow('refused')
    await sync('run_daily')
    expect(storedDays()).toEqual(tables.map(() => calendarDateRange(dayBefore(33), today)))
  })

  test('goes on from the last day every report has after one of them fails', async () => {
    away(80)
    const start = dayBefore(84)
    const firstReportEnds = dayBefore(2 * 34)
    googleAnswers(500, report => report.dimensions?.length === 2 && report.endDate > firstReportEnds)
    await expect(sync('run_failed')).rejects.toThrow('refused')
    expect(db.select().from(gscDataWatermarks).get()).toMatchObject({ dataThroughDate: firstReportEnds, syncedThroughDate: firstReportEnds })

    vi.setSystemTime(new Date('2026-12-01T05:00:00Z'))
    googleAnswers(500)
    await sync('run_next')
    const every = calendarDateRange(start, '2026-11-30')
    expect(storedDays()).toEqual(tables.map(() => every))
    expect(db.select().from(gscDataWatermarks).get()).toMatchObject({ dataThroughDate: '2026-11-30', syncedThroughDate: '2026-11-30' })
  })

  test('starts a quiet site no earlier after a sync that stopped halfway', async () => {
    // No rows for two weeks, and asked about through nine days ago. The first of two reports is answered.
    away(14, 9)
    const firstReportEnds = dayBefore(11)
    const starts = []
    for (const [id, answeredThrough] of [['run_stopped', firstReportEnds], ['run_next', today]] as const) {
      const asked: string[] = []
      fetchSearchAnalyticsMock.mockReset().mockImplementation(async (_token: string, _property: string, report: { startDate: string; endDate: string }) => {
        asked.push(report.startDate)
        if (report.endDate > answeredThrough) throw new Error('Search Console refused the report')
        return []
      })
      await sync(id, 7).catch(() => undefined)
      starts.push(asked.sort()[0])
      // The doctor check takes the days up to this one for proven quiet, so it is never later than this sync asked.
      expect(db.select().from(gscDataWatermarks).get()).toMatchObject({ dataThroughDate: dayBefore(14), syncedThroughDate: answeredThrough })
    }
    expect(starts).toEqual([dayBefore(16), dayBefore(15)])
  })
})

describe('executeGscSync — Google AI daily totals', () => {
  type Days = Record<string, [clicks: number, impressions: number]>

  function setup() {
    const db = createTestDatabase()
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
      db.$client.close()
    })
    seedProject(db)
    return {
      db,
      /** `searchThrough` is the last day Google has search figures for. */
      async sync(id: string, now: string, searchThrough: string | null, answer: Days | Error) {
        vi.setSystemTime(new Date(now))
        fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, { dimensions, startDate, endDate }: { dimensions?: string[]; startDate: string; endDate: string }) =>
          dimensions?.join() === 'date' && searchThrough !== null && startDate <= searchThrough && searchThrough <= endDate
            ? [{ keys: [searchThrough], clicks: 5, impressions: 100, ctr: 0.05, position: 4 }] : [])
        fetchGscReportMock.mockReset().mockImplementation(async () => {
          if (answer instanceof Error) throw answer
          const rows = Object.entries(answer).map(([date, [clicks, impressions]]) => ({ keys: [date], clicks, impressions, ctr: clicks / impressions }))
          return rows.length > 0 ? { rows } : {}
        })
        seedRun(db, id)
        await executeGscSync(db, id, 'proj_gsc', { config: testConfig(), days: 7 })
        return db.select().from(runs).where(eq(runs.id, id)).get()!
      },
      stored: () => db.select().from(gscAiDailyTotals).where(eq(gscAiDailyTotals.projectId, 'proj_gsc')).orderBy(asc(gscAiDailyTotals.date)).all()
        .map(({ date, clicks, impressions }) => ({ date, clicks, impressions })),
    }
  }

  /** One row for each day of the range, zero unless named. */
  const days = (from: string, through: string, named: Days = {}) =>
    calendarDateRange(from, through).map(date => ({ date, clicks: named[date]?.[0] ?? 0, impressions: named[date]?.[1] ?? 0 }))

  it('keeps every published day since May 18 as Google last gave it, with a zero for each day it left out', async () => {
    const { db, sync, stored } = setup()
    db.insert(projects).values({
      id: 'proj_other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example.com', country: 'US', language: 'en',
      createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
    }).run()
    db.insert(gscAiDailyTotals).values({ id: 'other', projectId: 'proj_other', date: '2026-11-20', clicks: 9, impressions: 90, createdAt: '2026-11-21T00:00:00Z' }).run()

    // The evening of the 28th on Google's Pacific calendar. Google already has the 27th, a day earlier than usual.
    const first = await sync('run_first', '2026-11-29T05:00:00Z', '2026-11-27', { '2026-05-20': [0, 5], '2026-11-27': [2, 40] })
    expect(fetchGscReportMock).toHaveBeenCalledExactlyOnceWith('tok', PROPERTY, {
      startDate: GSC_AI_START_DATE, endDate: '2026-11-28', scope: 'generativeAi', type: 'web', dimension: 'date', limit: 1000, offset: 0,
    })
    expect(stored()).toEqual(days('2026-05-18', '2026-11-27', { '2026-05-20': [0, 5], '2026-11-27': [2, 40] }))
    expect(first.syncSummary).toMatchObject({ generativeAiDays: 194 })

    // Five days later it has corrected the 27th. It gave nothing since: zeros up to its usual three days, unread after them.
    const corrected: Days = { '2026-05-20': [0, 5], '2026-11-27': [3, 44] }
    await sync('run_second', '2026-12-04T05:00:00Z', '2026-12-02', corrected)
    expect(stored()).toEqual(days('2026-05-18', '2026-11-30', corrected))

    // Now Google is late. Its search figures stop at the 2nd, so the AI days after that may only be late too.
    await sync('run_late', '2026-12-10T05:00:00Z', '2026-12-02', corrected)
    const kept = days('2026-05-18', '2026-12-02', corrected)
    expect(stored()).toEqual(kept)

    // Neither a sync that began earlier and ends now, nor a read that fails or comes back empty, takes a day back.
    await sync('run_overtaken', '2026-12-04T05:00:00Z', '2026-12-02', corrected)
    expect(stored()).toEqual(kept)
    for (const [id, answer] of [['run_failed', new Error('Search Console refused the report')], ['run_empty', {}]] as const) {
      expect(await sync(id, '2026-12-11T05:00:00Z', '2026-12-08', answer)).toMatchObject({ status: 'completed', syncSummary: { generativeAiDays: null } })
      expect(stored(), id).toEqual(kept)
    }

    // Google keeps 16 months. The days before them stay as they were stored.
    await sync('run_later', '2027-12-02T05:00:00Z', '2027-11-28', { '2027-11-28': [1, 8] })
    expect(fetchGscReportMock.mock.lastCall?.[2]).toMatchObject({ startDate: '2026-08-08', endDate: '2027-12-01' })
    expect(stored()).toEqual([...kept.filter(day => day.date < '2026-08-08'), ...days('2026-08-08', '2027-11-28', { '2027-11-28': [1, 8] })])
    expect(db.select().from(gscAiDailyTotals).where(eq(gscAiDailyTotals.projectId, 'proj_other')).all()).toMatchObject([{ id: 'other', impressions: 90 }])
  })

  it('stores zeros for a site that Google shows only in search, and nothing for one that it never showed', async () => {
    const { sync, stored } = setup()
    expect(await sync('run_new_site', '2026-11-29T05:00:00Z', null, {})).toMatchObject({ status: 'completed', syncSummary: { generativeAiDays: 0 } })
    expect(stored()).toEqual([])
    await sync('run_in_search', '2026-11-29T05:00:00Z', '2026-11-20', {})
    expect(stored()).toEqual(days('2026-05-18', '2026-11-20'))
  })
})

describe('executeGscSync — data watermark', () => {
  /** Return only property-level (`dimensions: ['date']`) rows for these dates. */
  function respondWithDates(dates: readonly string[]) {
    fetchSearchAnalyticsMock.mockImplementation(
      (_t: string, _p: string, opts: { dimensions?: string[] }) => {
        const dateOnly = Array.isArray(opts.dimensions)
          && opts.dimensions.length === 1 && opts.dimensions[0] === 'date'
        if (!dateOnly) return Promise.resolve([])
        return Promise.resolve(dates.map((d) => ({
          keys: [d], clicks: 1, impressions: 10, ctr: 0.1, position: 5,
        })))
      },
    )
  }

  function watermark(db: ReturnType<typeof createClient>) {
    return db.select().from(gscDataWatermarks)
      .where(eq(gscDataWatermarks.projectId, 'proj_gsc')).get()
  }

  test('records the furthest date the sync observed, and how far it asked', async () => {
    const db = createTestDatabase()
    try {
      seedProject(db)
      seedRun(db, 'run_wm1')
      respondWithDates([daysAgo(9), daysAgo(5), daysAgo(4)])

      await executeGscSync(db, 'run_wm1', 'proj_gsc', { config: testConfig() })

      const row = watermark(db)
      expect(row?.dataThroughDate).toBe(daysAgo(4))
      // We asked through today even though Google stopped at day-4; the gap is
      // what makes "zero traffic" distinguishable from "never requested".
      expect(row?.syncedThroughDate).toBe(pacificToday())
    } finally {
      db.$client.close()
    }
  })

  test('NEVER moves the frontier backward when a later sync sees a quiet tail', async () => {
    // The P1 this table exists for. Search Analytics omits zero-data days, so a
    // quiet stretch makes the observed max walk backward. If the watermark
    // followed it, every anchored window would slide into the past and its
    // totals would move for a reason unrelated to the site.
    const db = createTestDatabase()
    try {
      seedProject(db)

      seedRun(db, 'run_wm2')
      respondWithDates([daysAgo(6), daysAgo(4)])
      await executeGscSync(db, 'run_wm2', 'proj_gsc', { config: testConfig() })
      expect(watermark(db)?.dataThroughDate).toBe(daysAgo(4))

      // Second sync: the property went quiet, so Google returns nothing past
      // day-8. The observed max is now OLDER than the stored frontier.
      seedRun(db, 'run_wm3')
      respondWithDates([daysAgo(8)])
      await executeGscSync(db, 'run_wm3', 'proj_gsc', { config: testConfig() })

      expect(watermark(db)?.dataThroughDate).toBe(daysAgo(4))
    } finally {
      db.$client.close()
    }
  })

  test('advances when real data moves past the stored frontier', async () => {
    // Monotonic means "never backward", not "frozen".
    const db = createTestDatabase()
    try {
      seedProject(db)

      seedRun(db, 'run_wm4')
      respondWithDates([daysAgo(8)])
      await executeGscSync(db, 'run_wm4', 'proj_gsc', { config: testConfig() })
      expect(watermark(db)?.dataThroughDate).toBe(daysAgo(8))

      seedRun(db, 'run_wm5')
      respondWithDates([daysAgo(8), daysAgo(3)])
      await executeGscSync(db, 'run_wm5', 'proj_gsc', { config: testConfig() })
      expect(watermark(db)?.dataThroughDate).toBe(daysAgo(3))
    } finally {
      db.$client.close()
    }
  })
})

describe('executeGscSync — gsc_daily_totals (property total)', () => {
  test('stores property-level daily totals from the dimensions:[date] call', async () => {
    const db = createTestDatabase()
    try {
      seedProject(db)
      seedRun(db, 'run_1')

      const earlyDate = daysAgo(20)
      const lateDate = daysAgo(5)

      // The dimensioned default call returns query×page×date rows that SUM to
      // 46,325 impressions / 720 clicks. The dimensions:['date'] call returns
      // the property total (37,100 / 982). The sync must store the latter in
      // gsc_daily_totals and the former in gsc_search_data.
      fetchSearchAnalyticsMock.mockImplementation(
        (_token: string, _property: string, opts: { dimensions?: string[] }) => {
          const isDateOnly = Array.isArray(opts.dimensions) && opts.dimensions.length === 1 && opts.dimensions[0] === 'date'
          if (isDateOnly) {
            return Promise.resolve([
              { keys: [earlyDate], clicks: 500, impressions: 17_100, ctr: 500 / 17_100, position: 4 },
              { keys: [lateDate], clicks: 482, impressions: 20_000, ctr: 482 / 20_000, position: 6 },
            ])
          }
          // Dimensioned: query, page, country, device, date
          return Promise.resolve([
            { keys: ['harborline brand', 'https://harborline.example.com/a', 'usa', 'DESKTOP', earlyDate], clicks: 400, impressions: 25_000, ctr: 0.016, position: 4 },
            { keys: ['bayport hotel', 'https://harborline.example.com/b', 'usa', 'MOBILE', lateDate], clicks: 320, impressions: 21_325, ctr: 0.015, position: 6 },
          ])
        },
      )

      await executeGscSync(db, 'run_1', 'proj_gsc', { config: testConfig() })

      // The dimensions:['date'] call was made.
      const dateOnlyCall = fetchSearchAnalyticsMock.mock.calls.find(
        (c) => Array.isArray((c[2] as { dimensions?: string[] }).dimensions)
          && (c[2] as { dimensions?: string[] }).dimensions!.length === 1
          && (c[2] as { dimensions?: string[] }).dimensions![0] === 'date',
      )
      expect(dateOnlyCall).toBeDefined()

      // gsc_daily_totals holds the property total (NOT the dimensioned sum).
      const totals = db
        .select()
        .from(gscDailyTotals)
        .where(eq(gscDailyTotals.projectId, 'proj_gsc'))
        .orderBy(asc(gscDailyTotals.date))
        .all()
      expect(totals).toHaveLength(2)
      expect(totals.map((t) => t.date)).toEqual([earlyDate, lateDate])
      expect(totals.reduce((s, t) => s + t.impressions, 0)).toBe(37_100)
      expect(totals.reduce((s, t) => s + t.clicks, 0)).toBe(982)
      expect(totals[0]!.position).toBe('4')
      expect(totals[1]!.position).toBe('6')

      // gsc_search_data still holds the dimensioned rows (sum 46,325 / 720).
      const dimensioned = db.select().from(gscSearchData).where(eq(gscSearchData.projectId, 'proj_gsc')).all()
      expect(dimensioned).toHaveLength(2)
      expect(dimensioned.reduce((s, r) => s + r.impressions, 0)).toBe(46_325)
      expect(dimensioned.reduce((s, r) => s + r.clicks, 0)).toBe(720)

      // Run completed.
      const run = db.select().from(runs).where(eq(runs.id, 'run_1')).get()
      expect(run!.status).toBe('completed')
    } finally {
      db.$client.close()
    }
  })

  test('re-sync replaces daily totals for the window (no duplicates)', async () => {
    const db = createTestDatabase()
    try {
      seedProject(db)

      const theDate = daysAgo(10)
      fetchSearchAnalyticsMock.mockImplementation(
        (_token: string, _property: string, opts: { dimensions?: string[] }) => {
          const isDateOnly = Array.isArray(opts.dimensions) && opts.dimensions[0] === 'date' && opts.dimensions.length === 1
          if (isDateOnly) {
            return Promise.resolve([
              { keys: [theDate], clicks: 10, impressions: 100, ctr: 0.1, position: 3 },
            ])
          }
          return Promise.resolve([])
        },
      )

      seedRun(db, 'run_a')
      await executeGscSync(db, 'run_a', 'proj_gsc', { config: testConfig() })
      seedRun(db, 'run_b')
      await executeGscSync(db, 'run_b', 'proj_gsc', { config: testConfig() })

      const totals = db.select().from(gscDailyTotals).where(eq(gscDailyTotals.projectId, 'proj_gsc')).all()
      // One date in the window → exactly one row after two syncs (replace, not append).
      expect(totals).toHaveLength(1)
      expect(totals[0]!.date).toBe(theDate)
      expect(totals[0]!.clicks).toBe(10)
      expect(totals[0]!.impressions).toBe(100)
    } finally {
      db.$client.close()
    }
  })
})

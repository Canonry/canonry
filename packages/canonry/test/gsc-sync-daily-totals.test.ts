import * as google from '@canonry/canonry-integration-google'
import { describe, it, test, expect, beforeEach, onTestFinished, vi } from 'vitest'
import { and, asc, eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  runs,
  gscSearchData,
  gscReportBreakdowns,
  gscReportDays,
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
const fetchGscReportBreakdownMock = vi.fn<typeof google.fetchGscReportBreakdown>()
const inspectUrlMock = vi.fn()
const refreshAccessTokenMock = vi.fn()

beforeEach(() => {
  vi.spyOn(google, 'fetchSearchAnalytics').mockImplementation(fetchSearchAnalyticsMock)
  vi.spyOn(google, 'fetchGscReport').mockImplementation(fetchGscReportMock)
  vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(fetchGscReportBreakdownMock)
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
  fetchGscReportBreakdownMock.mockResolvedValue([])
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

describe('executeGscSync — Google AI performance', () => {
  type Days = Record<string, [clicks: number, impressions: number]>
  /** What Google answers for each report, by scope and search type. A report left out has no days. */
  type Reports = Record<string, Days | Error>
  const HOME = `https://${DOMAIN}/`
  const refused = new google.GoogleApiError('Search Console refused the report', 403)
  /** What the run says of its reports: the days each covers, null for one that Google did not give. */
  const covered = (run: Pick<typeof runs.$inferSelect, 'syncSummary'>) => run.syncSummary?.type === 'gsc'
    ? Object.fromEntries(run.syncSummary.aiPerformance!.map(({ scope, type, days }) => [`${scope} ${type}`, days])) : undefined

  function setup() {
    const db = createTestDatabase()
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
      db.$client.close()
    })
    seedProject(db)
    const ofReport = (report: string) => {
      const [scope, type] = report.split(' ')
      return and(eq(gscReportDays.projectId, 'proj_gsc'), eq(gscReportDays.scope, scope as 'overall'), eq(gscReportDays.searchType, type as 'web'))
    }
    return {
      db,
      /** `searchThrough` is the last day Google has search figures for. */
      async sync(id: string, now: string, searchThrough: string | null, answers: Reports, full = false) {
        vi.setSystemTime(new Date(now))
        fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, { dimensions, startDate, endDate }: { dimensions?: string[]; startDate: string; endDate: string }) =>
          dimensions?.join() === 'date' && searchThrough !== null && startDate <= searchThrough && searchThrough <= endDate
            ? [{ keys: [searchThrough], clicks: 5, impressions: 100, ctr: 0.05, position: 4 }] : [])
        const answer = ({ scope, type }: { scope: string; type: string }): Days => {
          const days = answers[`${scope} ${type}`] ?? {}
          if (days instanceof Error) throw days
          return days
        }
        fetchGscReportMock.mockReset().mockImplementation(async (_token, _property, report) => {
          const rows = Object.entries(answer(report)).map(([date, [clicks, impressions]]) => ({
            keys: [date], clicks, impressions, ctr: clicks / impressions, ...(report.scope === 'overall' && { position: 3.5 }),
          }))
          return { responseAggregationType: 'byProperty', ...(rows.length > 0 && { rows }) }
        })
        // One page, one country and one device have all of a day.
        fetchGscReportBreakdownMock.mockReset().mockImplementation(async (_token, _property, report) =>
          Object.entries(answer(report)).filter(([date]) => date >= report.startDate && date <= report.endDate).map(([date, [clicks, impressions]]) => ({
            date, value: { page: HOME, country: 'usa', device: 'MOBILE' }[report.dimension], clicks, impressions, position: report.scope === 'overall' ? 3.5 : null,
          })))
        seedRun(db, id)
        await executeGscSync(db, id, 'proj_gsc', { config: testConfig(), days: 7, full })
        return db.select().from(runs).where(eq(runs.id, id)).get()!
      },
      stored: (report = AI) => db.select().from(gscReportDays).where(ofReport(report)).orderBy(asc(gscReportDays.date)).all()
        .map(({ date, clicks, impressions }) => ({ date, clicks, impressions })),
      /** The days each breakdown was asked for, in the order of the requests. */
      asked: (dimension: string, report = AI) => fetchGscReportBreakdownMock.mock.calls
        .filter(([, , opts]) => `${opts.scope} ${opts.type}` === report && opts.dimension === dimension).map(([, , opts]) => [opts.startDate, opts.endDate]),
    }
  }
  const AI = 'generativeAi web'

  /** One row for each day of the range, zero unless named. */
  const days = (from: string, through: string, named: Days = {}) =>
    calendarDateRange(from, through).map(date => ({ date, clicks: named[date]?.[0] ?? 0, impressions: named[date]?.[1] ?? 0 }))

  it('keeps every published day since May 18 as Google last gave it, with a zero for each day it left out', async () => {
    const { db, sync, stored } = setup()
    db.insert(projects).values({
      id: 'proj_other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example.com', country: 'US', language: 'en',
      createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
    }).run()
    db.insert(gscReportDays).values({ projectId: 'proj_other', scope: 'generativeAi', searchType: 'web', date: '2026-11-20', clicks: 9, impressions: 90, createdAt: '2026-11-21T00:00:00Z' }).run()

    // The evening of the 28th on Google's Pacific calendar. Google already has the 27th, a day earlier than usual.
    const first = await sync('run_first', '2026-11-29T05:00:00Z', '2026-11-27', { [AI]: { '2026-05-20': [0, 5], '2026-11-27': [2, 40] } })
    expect(stored()).toEqual(days('2026-05-18', '2026-11-27', { '2026-05-20': [0, 5], '2026-11-27': [2, 40] }))
    expect(covered(first)).toMatchObject({ [AI]: 194 })

    // Five days later it has corrected the 27th. It gave nothing since: zeros up to its usual three days, unread after them.
    const corrected: Days = { '2026-05-20': [0, 5], '2026-11-27': [3, 44] }
    await sync('run_second', '2026-12-04T05:00:00Z', '2026-12-02', { [AI]: corrected })
    expect(stored()).toEqual(days('2026-05-18', '2026-11-30', corrected))

    // Now Google is late. Its search figures stop at the 2nd, so the AI days after that may only be late too.
    await sync('run_late', '2026-12-10T05:00:00Z', '2026-12-02', { [AI]: corrected })
    const kept = days('2026-05-18', '2026-12-02', corrected)
    expect(stored()).toEqual(kept)

    // Neither a sync that began earlier and ends now, nor a read that fails or comes back empty, takes a day back.
    await sync('run_overtaken', '2026-12-04T05:00:00Z', '2026-12-02', { [AI]: corrected })
    expect(stored()).toEqual(kept)
    for (const [id, answer] of [['run_failed', refused], ['run_empty', {}]] as const) {
      const run = await sync(id, '2026-12-11T05:00:00Z', '2026-12-08', { [AI]: answer })
      expect(run.status).toBe('completed')
      expect(covered(run)).toMatchObject({ [AI]: null, 'overall web': 204 })
      expect(stored(), id).toEqual(kept)
    }

    // Google keeps 16 months. The days before them stay as they were stored.
    await sync('run_later', '2027-12-02T05:00:00Z', '2027-11-28', { [AI]: { '2027-11-28': [1, 8] } })
    expect(fetchGscReportMock.mock.lastCall?.[2]).toMatchObject({ startDate: '2026-08-08', endDate: '2027-12-01' })
    expect(stored()).toEqual([...kept.filter(day => day.date < '2026-08-08'), ...days('2026-08-08', '2027-11-28', { '2027-11-28': [1, 8] })])
    expect(db.select().from(gscReportDays).where(eq(gscReportDays.projectId, 'proj_other')).all()).toMatchObject([{ date: '2026-11-20', impressions: 90 }])
  })

  it('stores zeros for a site that Google shows only in search, and nothing for one that it never showed', async () => {
    const { sync, stored } = setup()
    expect(covered(await sync('run_new_site', '2026-11-29T05:00:00Z', null, {}))).toMatchObject({ [AI]: 0, 'overall web': 0 })
    expect(stored()).toEqual([])
    await sync('run_in_search', '2026-11-29T05:00:00Z', '2026-11-20', {})
    expect(stored()).toEqual(days('2026-05-18', '2026-11-20'))
    // A day without an impression has no pages to ask for.
    expect(fetchGscReportBreakdownMock).not.toHaveBeenCalled()
  })

  it('saves the AI figures and all traffic of Web, Multimodal search and Discover, with the parts Google has for each', async () => {
    const { db, sync, stored } = setup()
    const saved = ['web', 'webMultimodal', 'discover'].flatMap(type => [`generativeAi ${type}`, `overall ${type}`])
    // One that Google refuses keeps none of the others back.
    const run = await sync('run_all', '2026-11-29T05:00:00Z', '2026-11-26', Object.fromEntries(saved.map((report, i) =>
      [report, report === 'overall webMultimodal' ? refused : { '2026-11-26': [i, 100 + i] }])))
    expect(run.status).toBe('completed')
    expect(covered(run)).toEqual(Object.fromEntries(saved.map(report => [report, report === 'overall webMultimodal' ? null : 193])))
    // One request reads the total of every day.
    expect(fetchGscReportMock.mock.calls.map(([token, property, report]) => [token, property, report])).toEqual(saved.map(report => ['tok', PROPERTY, {
      startDate: GSC_AI_START_DATE, endDate: '2026-11-28', scope: report.split(' ')[0], type: report.split(' ')[1], dimension: 'date', limit: 1000, offset: 0,
    }]))
    expect(saved.map(report => stored(report).at(-1))).toEqual(saved.map((report, i) =>
      report === 'overall webMultimodal' ? undefined : { date: '2026-11-26', clicks: i, impressions: 100 + i }))
    expect(db.select().from(gscReportDays).where(eq(gscReportDays.date, '2026-11-26')).all().filter(day => day.searchType === 'web')).toEqual([
      { projectId: 'proj_gsc', scope: 'generativeAi', searchType: 'web', date: '2026-11-26', clicks: 0, impressions: 100, position: null, aggregation: 'byProperty', createdAt: expect.any(String) },
      { projectId: 'proj_gsc', scope: 'overall', searchType: 'web', date: '2026-11-26', clicks: 1, impressions: 101, position: 3.5, aggregation: 'byProperty', createdAt: expect.any(String) },
    ])
    // Discover has no devices.
    expect(db.select().from(gscReportBreakdowns).all().map(({ scope, searchType, dimension, value, date, clicks, position }) => [`${scope} ${searchType}`, dimension, value, date, clicks, position]).sort())
      .toEqual(saved.flatMap((report, i) => report === 'overall webMultimodal' ? [] : [
        ['country', 'usa'], ...(report.endsWith('discover') ? [] : [['device', 'MOBILE']]), ['page', HOME],
      ].map(([dimension, value]) => [report, dimension, value, '2026-11-26', i, report.startsWith('overall') ? 3.5 : null])).sort())
  })

  it('reads again only the days that are new or that Google corrected', async () => {
    const { db, sync, asked } = setup()
    const first: Days = { '2026-07-01': [1, 10], '2026-11-25': [2, 20], '2026-11-26': [3, 30] }
    await sync('run_first', '2026-11-29T05:00:00Z', '2026-11-26', { [AI]: first })
    // One request reads at most 30 days, the newest first, and none asks for a stretch without an impression.
    expect(asked('page')).toEqual([['2026-10-28', '2026-11-26'], ['2026-06-30', '2026-07-29']])
    expect(asked('device')).toEqual(asked('page'))

    const pages = () => db.select().from(gscReportBreakdowns).where(eq(gscReportBreakdowns.dimension, 'page')).orderBy(asc(gscReportBreakdowns.date)).all()
      .map(({ date, value, clicks, impressions }) => [date, value, clicks, impressions])
    // The 25th now belongs to another page. Its own figures changed, so it is read again, and July is not.
    const second: Days = { ...first, '2026-11-25': [4, 40], '2026-11-27': [5, 50] }
    const read = fetchGscReportBreakdownMock
    const answers = sync('run_second', '2026-11-30T05:00:00Z', '2026-11-27', { [AI]: second })
    read.mockImplementation(async (_token, _property, { dimension, startDate, endDate }) => Object.entries(second)
      .filter(([date]) => date >= startDate && date <= endDate)
      .map(([date, [clicks, impressions]]) => ({ date, value: dimension === 'page' ? `${HOME}new` : 'usa', clicks, impressions, position: null })))
    await answers
    expect(asked('page')).toEqual([['2026-11-25', '2026-11-27']])
    expect(pages()).toEqual([
      ['2026-07-01', HOME, 1, 10], ['2026-11-25', `${HOME}new`, 4, 40], ['2026-11-26', `${HOME}new`, 3, 30], ['2026-11-27', `${HOME}new`, 5, 50],
    ])

    await sync('run_same', '2026-11-30T06:00:00Z', '2026-11-27', { [AI]: second })
    expect(fetchGscReportBreakdownMock).not.toHaveBeenCalled()

    // A full sync asks for every day again, because Google can move clicks to another page and leave the day's total as it was.
    await sync('run_full', '2026-11-30T07:00:00Z', '2026-11-27', { [AI]: second }, true)
    expect(asked('page')).toEqual([['2026-10-29', '2026-11-27'], ['2026-07-01', '2026-07-30']])
    expect(pages()).toEqual(Object.entries(second).map(([date, [clicks, impressions]]) => [date, HOME, clicks, impressions]))
  })

  it('keeps one of a row that Google repeats, as it can when an answer has several pages', async () => {
    const { db, sync } = setup()
    const answers = sync('run_repeated', '2026-11-29T05:00:00Z', '2026-11-26', { [AI]: { '2026-11-26': [3, 30] } })
    fetchGscReportBreakdownMock.mockImplementation(async () => ['a', 'b', 'a'].map(value => ({ date: '2026-11-26', value, clicks: 1, impressions: 10, position: null })))
    expect(covered(await answers)).toMatchObject({ [AI]: 193 })
    expect(db.select().from(gscReportBreakdowns).where(eq(gscReportBreakdowns.dimension, 'page')).all().map(row => row.value).sort()).toEqual(['a', 'b'])
  })

  it('leaves the other reports to the next sync when Google does not answer at all', async () => {
    const { sync, stored } = setup()
    const silent = new Error('Could not reach www.googleapis.com')
    const day: Days = { '2026-11-26': [1, 10] }
    const run = await sync('run_silent', '2026-11-29T05:00:00Z', '2026-11-26', { [AI]: day, 'overall web': silent, 'generativeAi discover': day })
    // Each would take minutes to fail as well. The search figures of this sync stay.
    expect(run.status).toBe('completed')
    expect(fetchGscReportMock).toHaveBeenCalledTimes(2)
    expect(covered(run)).toEqual({
      [AI]: 193, 'overall web': null, 'generativeAi webMultimodal': null, 'overall webMultimodal': null, 'generativeAi discover': null, 'overall discover': null,
    })
    expect(covered(await sync('run_next', '2026-11-29T06:00:00Z', '2026-11-26', { [AI]: day, 'generativeAi discover': day }))).toMatchObject({ 'overall web': 192, 'generativeAi discover': 193 })
    expect(stored('generativeAi discover').at(-1)).toEqual({ date: '2026-11-26', clicks: 1, impressions: 10 })
  })

  it('keeps the newest stretches of a history that breaks off, and the next sync reads the rest', async () => {
    const { sync, stored, asked } = setup()
    const busy = (through: string): Days => Object.fromEntries(calendarDateRange('2026-05-18', through).map(date => [date, [1, 10]]))
    const refuse = (after: number) => {
      const answer = fetchGscReportBreakdownMock.getMockImplementation()!
      let pages = 0
      fetchGscReportBreakdownMock.mockImplementation(async (...args) => {
        if (args[2].dimension === 'page' && ++pages > after) throw refused
        return answer(...args)
      })
    }
    const broken = sync('run_broken', '2026-11-29T05:00:00Z', '2026-11-26', { [AI]: busy('2026-11-26') })
    refuse(2)
    expect(covered(await broken)).toMatchObject({ [AI]: null, 'overall web': 192 })
    expect(stored()).toEqual(days('2026-09-28', '2026-11-26', busy('2026-11-26')))

    expect(covered(await sync('run_rest', '2026-12-01T05:00:00Z', '2026-11-28', { [AI]: busy('2026-11-28') }))).toMatchObject({ [AI]: 195 })
    expect(stored()).toEqual(days('2026-05-18', '2026-11-28', busy('2026-11-28')))
    expect(asked('page')).toEqual([['2026-11-27', '2026-11-28'], ['2026-08-29', '2026-09-27'], ['2026-07-30', '2026-08-28'], ['2026-06-30', '2026-07-29'], ['2026-05-31', '2026-06-29'], ['2026-05-18', '2026-05-30']])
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

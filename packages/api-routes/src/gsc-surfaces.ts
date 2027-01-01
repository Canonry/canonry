import { and, asc, eq, inArray } from 'drizzle-orm'
import { gscAiPageMonths, gscAiPageReads, gscSurfaceCoverage, gscSurfaceDailyTotals, type DatabaseClient } from '@canonry/canonry-db'
import {
  calendarMonthBounds, GscAiPagesSorts, GSC_STORED_SURFACES, inclusiveDayCount, roundRatio, shiftIsoCalendarDate,
  type GscAiPagesDto, type GscAiPagesSort, type GscAiReportType, type GscSurfaceMonth, type GscSurfacesDto,
} from '@canonry/canonry-contracts'

type Day = GscSurfacesDto['surfaces'][number]['daily'][number]

/** Below a week, one weekend decides the daily average. */
const MIN_DAYS_TO_COMPARE = 7

/** Months compare per day read, because the current month and the first one are partly covered. */
export function gscPerDayChange(
  current: { impressions: number; daysCovered: number },
  previous: { impressions: number; daysCovered: number } | undefined,
): number | null {
  if (!previous || previous.impressions <= 0) return null
  if (current.daysCovered < MIN_DAYS_TO_COMPARE || previous.daysCovered < MIN_DAYS_TO_COMPARE) return null
  return (current.impressions * previous.daysCovered) / (previous.impressions * current.daysCovered) - 1
}

const perDay = (impressions: number, days: number) => Math.round(impressions / days * 100) / 100

function counts(days: readonly Day[]) {
  const clicks = days.reduce((sum, day) => sum + day.clicks, 0)
  const impressions = days.reduce((sum, day) => sum + day.impressions, 0)
  return { clicks, impressions, ctr: impressions > 0 ? roundRatio(clicks / impressions, 'fraction') : 0 }
}

/** One row per calendar month with a day in the covered range `from`..`through`. */
export function gscSurfaceMonths(daily: readonly Day[], from: string, through: string): GscSurfaceMonth[] {
  const months: GscSurfaceMonth[] = []
  for (let start = from; start <= through;) {
    const month = start.slice(0, 7)
    const bounds = calendarMonthBounds(month)
    const first = bounds.since.slice(0, 10)
    const last = bounds.until.slice(0, 10)
    const daysInMonth = inclusiveDayCount(first, last)!
    const daysCovered = inclusiveDayCount(from > first ? from : first, through < last ? through : last)!
    const total = counts(daily.filter(day => day.date.startsWith(month)))
    const change = gscPerDayChange({ ...total, daysCovered }, months.at(-1))
    months.push({
      month, ...total, daysCovered, daysInMonth, complete: daysCovered === daysInMonth,
      impressionsPerDay: perDay(total.impressions, daysCovered),
      impressionsPerDayChange: change === null ? null : roundRatio(change, 'fraction'),
    })
    start = shiftIsoCalendarDate(last, 1)
  }
  return months
}

/** Stored rows only: no call to Google and no writes. */
export function readGscSurfaces(db: DatabaseClient, projectId: string, startDate: string | null, endDate: string | null): GscSurfacesDto {
  const coverage = db.select().from(gscSurfaceCoverage).where(eq(gscSurfaceCoverage.projectId, projectId)).all()
  const rows = db.select().from(gscSurfaceDailyTotals).where(eq(gscSurfaceDailyTotals.projectId, projectId)).orderBy(asc(gscSurfaceDailyTotals.date)).all()
  return {
    window: { startDate, endDate },
    surfaces: GSC_STORED_SURFACES.map(({ scope, type }) => {
      const known = coverage.find(row => row.scope === scope && row.type === type)
      if (!known) return { scope, type, coverage: null, totals: null, months: [], daily: [] }
      const from = startDate && startDate > known.coveredFrom ? startDate : known.coveredFrom
      const through = endDate && endDate < known.coveredThrough ? endDate : known.coveredThrough
      const range = { scope, type, coverage: { from: known.coveredFrom, through: known.coveredThrough, syncedAt: known.syncedAt } }
      if (from > through) return { ...range, totals: null, months: [], daily: [] }
      const daily = rows.filter(row => row.scope === scope && row.type === type && row.date >= from && row.date <= through).map(({ date, clicks, impressions }) => ({
        date, clicks, impressions, ctr: impressions > 0 ? roundRatio(clicks / impressions, 'fraction') : 0,
      }))
      return { ...range, totals: { ...counts(daily), daysCovered: inclusiveDayCount(from, through)! }, months: gscSurfaceMonths(daily, from, through), daily }
    }),
  }
}

const previousMonthOf = (month: string) => shiftIsoCalendarDate(month + '-01', -1).slice(0, 7)

function monthRange(read: typeof gscAiPageReads.$inferSelect | undefined) {
  if (!read) return null
  const bounds = calendarMonthBounds(read.month)
  return {
    month: read.month, from: read.coveredFrom, through: read.coveredThrough,
    daysCovered: inclusiveDayCount(read.coveredFrom, read.coveredThrough)!,
    complete: read.coveredFrom === bounds.since.slice(0, 10) && read.coveredThrough === bounds.until.slice(0, 10),
    syncedAt: read.syncedAt,
  }
}

/** Each page's stored AI figures in a month beside the month before. A page gone from Google's list keeps its row, with zero. */
export function readGscAiPages(db: DatabaseClient, projectId: string, type: GscAiReportType, opts: {
  month?: string; sort: GscAiPagesSort; limit: number; offset: number
}): GscAiPagesDto {
  const reads = db.select().from(gscAiPageReads).where(and(eq(gscAiPageReads.projectId, projectId), eq(gscAiPageReads.type, type)))
    .orderBy(asc(gscAiPageReads.month)).all()
  const wanted = opts.month ?? reads.at(-1)?.month
  const month = monthRange(reads.find(read => read.month === wanted))
  const previousMonth = wanted ? monthRange(reads.find(read => read.month === previousMonthOf(wanted))) : null
  const base = { type, months: reads.map(read => read.month), month, previousMonth, limit: opts.limit, offset: opts.offset }
  if (!month) return { ...base, total: 0, rows: [] }

  const stored = db.select().from(gscAiPageMonths).where(and(
    eq(gscAiPageMonths.projectId, projectId), eq(gscAiPageMonths.type, type),
    inArray(gscAiPageMonths.month, [month.month, ...(previousMonth ? [previousMonth.month] : [])]),
  )).all()
  const pages = new Map<string, { now?: typeof stored[number]; before?: typeof stored[number] }>()
  for (const row of stored) pages.set(row.page, { ...pages.get(row.page), [row.month === month.month ? 'now' : 'before']: row })
  const rows = [...pages].map(([page, { now, before }]) => {
    const impressions = now?.impressions ?? 0
    const earlier = previousMonth && { impressions: before?.impressions ?? 0, daysCovered: previousMonth.daysCovered }
    const change = gscPerDayChange({ impressions, daysCovered: month.daysCovered }, earlier ?? undefined)
    return {
      page, clicks: now?.clicks ?? 0, impressions, impressionsPerDay: perDay(impressions, month.daysCovered),
      previousClicks: earlier && (before?.clicks ?? 0),
      previousImpressions: earlier && earlier.impressions,
      previousImpressionsPerDay: earlier && perDay(earlier.impressions, earlier.daysCovered),
      impressionsPerDayChange: change === null ? null : roundRatio(change, 'fraction'),
    }
  })
  const lostPerDay = (row: typeof rows[number]) => row.impressionsPerDayChange === null ? -Infinity : row.previousImpressionsPerDay! - row.impressionsPerDay
  rows.sort((a, b) => (opts.sort === GscAiPagesSorts.lost && lostPerDay(b) !== lostPerDay(a) ? lostPerDay(b) - lostPerDay(a) : 0)
    || b.impressions - a.impressions || a.page.localeCompare(b.page))
  return { ...base, total: rows.length, rows: rows.slice(opts.offset, opts.offset + opts.limit) }
}

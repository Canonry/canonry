import { and, asc, eq, gte, lte, sql } from 'drizzle-orm'
import {
  GscReportDimensions, gscReportBreakdownSchema, GscReportScopes,
  type GscAiPerformanceDto, type GscAiReportType, type GscReportBreakdown, type GscReportDimension, type GscReportScope,
} from '@canonry/canonry-contracts'
import { gscReportBreakdowns, storedSearchSites, type DatabaseClient } from '@canonry/canonry-db'
import { clickRate, gscAiShare } from './gsc-generative-ai.js'
import {
  readEarliestGscQueryDataDate, readGscQueryTotalsPage, readGscReportCoverage, readGscReportPeriod, type GscReportDay, type GscWindowRange,
} from './gsc-totals.js'

interface GscAiPerformanceQuery {
  scope: GscReportScope
  type: GscAiReportType
  dimension: GscReportDimension
  limit: number
  offset: number
}

interface RowsPage {
  rows: GscAiPerformanceDto['rows']
  totalRows: number
  /** The first day the rows cover. */
  from: string | null
}

function metrics({ clicks, impressions, position }: Pick<GscReportDay, 'clicks' | 'impressions' | 'position'>) {
  return { clicks, impressions, ctr: clickRate(clicks, impressions), position }
}

function sum<T>(items: T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0)
}

/** Several days as one. Google averages position over impressions, so a day counts by how many it had. */
function sumDays(days: GscReportDay[]) {
  const ranked = days.filter(day => day.position !== null)
  const weight = sum(ranked, day => day.impressions)
  return metrics({
    clicks: sum(days, day => day.clicks),
    impressions: sum(days, day => day.impressions),
    position: weight > 0 ? sum(ranked, day => day.position! * day.impressions) / weight : null,
  })
}

/** One page of the pages, countries or devices over the days, most clicks first, like Google's own report. */
export function readGscReportBreakdown(
  db: DatabaseClient, projectId: string, { scope, type, limit, offset }: Omit<GscAiPerformanceQuery, 'dimension'>,
  dimension: GscReportBreakdown, startDate: string, endDate: string,
): RowsPage {
  const table = gscReportBreakdowns
  const matching = and(
    eq(table.projectId, projectId), eq(table.scope, scope), eq(table.type, type),
    eq(table.dimension, dimension), gte(table.date, startDate), lte(table.date, endDate),
  )
  const clicks = sql<number>`SUM(${table.clicks})`
  const impressions = sql<number>`SUM(${table.impressions})`
  const ranked = sql`SUM(CASE WHEN ${table.position} IS NOT NULL THEN ${table.impressions} END)`
  const rows = db.select({
    key: table.value, clicks, impressions,
    position: sql<number | null>`SUM(${table.position} * ${table.impressions}) / NULLIF(${ranked}, 0)`,
  }).from(table).where(matching).groupBy(table.value)
    .orderBy(sql`${clicks} DESC`, sql`${impressions} DESC`, asc(table.value))
    .limit(limit).offset(offset).all()
  const totalRows = db.select({ count: sql<number>`COUNT(DISTINCT ${table.value})` }).from(table).where(matching).get()!.count
  return { rows: rows.map(({ key, ...row }) => ({ key, ...metrics(row) })), totalRows, from: startDate }
}

/** Queries are only in Google's report on all web traffic, which has its own table and can start later. */
function readQueries(
  db: DatabaseClient, projectId: string, { limit, offset }: GscAiPerformanceQuery, startDate: string, endDate: string,
): RowsPage {
  const earliest = readEarliestGscQueryDataDate(db, projectId)
  if (earliest === null || earliest > endDate) return { rows: [], totalRows: 0, from: null }
  const page = readGscQueryTotalsPage(db, projectId, startDate, endDate, limit, offset)
  return {
    rows: page.rows.map(row => ({ key: row.query, ...metrics(row) })),
    totalRows: page.totalMatching,
    from: earliest > startDate ? earliest : startDate,
  }
}

/**
 * The report on Google's AI features as the Search Console syncs saved it, for the days
 * of `range` whose pages, countries and devices they have read too. All traffic of the
 * same search type stands beside the AI figures only when every one of those days was
 * read, so a share never compares two periods.
 */
export function readGscAiPerformance(
  db: DatabaseClient, projectId: string, range: Pick<GscWindowRange, 'startDate' | 'endDate'>, query: GscAiPerformanceQuery,
): GscAiPerformanceDto {
  const { scope, type, dimension, limit, offset } = query
  const ai = scope === GscReportScopes.generativeAi
  const site = db.select().from(storedSearchSites)
    .where(and(eq(storedSearchSites.projectId, projectId), eq(storedSearchSites.engine, 'google'))).get()?.site ?? null
  const { detailedFrom = null, detailedThrough = null } = readGscReportCoverage(db, projectId, query) ?? {}
  const saved = detailedFrom !== null && detailedThrough !== null ? { startDate: detailedFrom, endDate: detailedThrough } : null
  const startDate = saved && [saved.startDate, range.startDate ?? ''].sort()[1]!
  const endDate = saved && [saved.endDate, range.endDate ?? saved.endDate].sort()[0]!
  const answer = { siteUrl: site, saved, scope, type, dimension, limit, offset }
  if (startDate === null || endDate === null || startDate > endDate) {
    return {
      ...answer, startDate: null, endDate: null, rows: [], totalRows: 0, rowsFrom: null, nextOffset: null,
      dashboard: { totals: null, daily: [], overall: null, clickShare: null, impressionShare: null },
    }
  }

  const days = readGscReportPeriod(db, projectId, query, startDate, endDate)
  const daily = days.map(day => ({ date: day.date, ...metrics(day) }))
  const totals = sumDays(days)
  const all = { scope: GscReportScopes.overall, type }
  const read = ai ? readGscReportCoverage(db, projectId, all) : undefined
  const beside = read && read.coveredFrom <= startDate && endDate <= read.coveredThrough ? readGscReportPeriod(db, projectId, all, startDate, endDate) : []
  const overall = ai ? (beside.length > 0 ? sumDays(beside) : null) : totals
  // A day without an impression is zero whichever way Google counts.
  const countedAlike = days.every((day, i) => day.impressions === 0 || (day.aggregation !== null && day.aggregation === beside[i]?.aggregation))

  function readRows(from: string, to: string): RowsPage {
    const split = gscReportBreakdownSchema.safeParse(dimension)
    if (split.success) return readGscReportBreakdown(db, projectId, query, split.data, from, to)
    if (dimension === GscReportDimensions.query) return readQueries(db, projectId, query, from, to)
    const rows = dimension === GscReportDimensions.date
      ? daily.map(({ date, ...day }) => ({ key: date, ...day }))
      : [{ key: null, ...totals }]
    return { rows: rows.slice(offset, offset + limit), totalRows: rows.length, from }
  }
  const { rows, totalRows, from } = readRows(startDate, endDate)
  const next = offset + rows.length
  return {
    ...answer, startDate, endDate, rows, totalRows, rowsFrom: from, nextOffset: rows.length > 0 && next < totalRows ? next : null,
    dashboard: {
      totals, daily, overall,
      clickShare: ai && overall ? gscAiShare(totals.clicks, overall.clicks, countedAlike) : null,
      impressionShare: ai && overall ? gscAiShare(totals.impressions, overall.impressions, countedAlike) : null,
    },
  }
}

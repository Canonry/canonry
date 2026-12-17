import { and, countDistinct, desc, eq, gte, inArray, lte, max, min } from 'drizzle-orm'
import { gbpDailyMetrics, gbpLocations, type DatabaseClient } from '@canonry/canonry-db'
import { shiftIsoCalendarDate, validationError } from '@canonry/canonry-contracts'

/** Days a Business Profile daily read covers when the caller names no span. */
export const GBP_DAILY_METRICS_WINDOW_DAYS = 30
const MAX_WINDOW_DAYS = 3660

export interface GbpDailyMetricsLocations {
  projectId: string
  /** Omit for every location of the project. */
  locationNames?: readonly string[]
}

export interface GbpDailyMetricsScope extends GbpDailyMetricsLocations {
  metric?: string
  days?: number
  /** Last day of the window. Omit to end on the newest stored day in scope. */
  endDate?: string
}

/** Always names the locations, so SQLite seeks to each one instead of walking the project's whole history. */
function inLocations(db: DatabaseClient, { projectId, locationNames }: GbpDailyMetricsLocations) {
  return and(
    eq(gbpDailyMetrics.projectId, projectId),
    inArray(gbpDailyMetrics.locationName, locationNames
      ? [...locationNames]
      : db.select({ name: gbpLocations.locationName }).from(gbpLocations).where(eq(gbpLocations.projectId, projectId))),
  )
}

/** First and newest stored day. Two reads, because SQLite answers only a lone min or max from the index. */
export function readGbpDailySpan(db: DatabaseClient, locations: GbpDailyMetricsLocations): { from: string | null; to: string | null } {
  const rows = inLocations(db, locations)
  return {
    from: db.select({ day: min(gbpDailyMetrics.date) }).from(gbpDailyMetrics).where(rows).get()?.day ?? null,
    to: db.select({ day: max(gbpDailyMetrics.date) }).from(gbpDailyMetrics).where(rows).get()?.day ?? null,
  }
}

/** Stored days per location from one day to another, both included. Locations with none are left out. */
export function countGbpDailyDays(db: DatabaseClient, locations: GbpDailyMetricsLocations, from: string, to: string): number[] {
  return db.select({ days: countDistinct(gbpDailyMetrics.date) }).from(gbpDailyMetrics)
    .where(and(inLocations(db, locations), gte(gbpDailyMetrics.date, from), lte(gbpDailyMetrics.date, to)))
    .groupBy(gbpDailyMetrics.locationName)
    .all()
    .map(row => row.days)
}

/**
 * Stored Business Profile daily rows, newest first, for one window. Syncs keep
 * the days earlier syncs stored, so a read that summed every row would grow
 * with the history. By default the window ends on the newest stored day, so a
 * project that stopped syncing still shows its last numbers.
 */
export function readGbpDailyMetrics(db: DatabaseClient, scope: GbpDailyMetricsScope): (typeof gbpDailyMetrics.$inferSelect)[] {
  const endDate = scope.endDate ?? readGbpDailySpan(db, scope).to
  if (!endDate) return []
  return db.select().from(gbpDailyMetrics)
    .where(and(
      inLocations(db, scope),
      gte(gbpDailyMetrics.date, shiftIsoCalendarDate(endDate, 1 - (scope.days ?? GBP_DAILY_METRICS_WINDOW_DAYS))),
      lte(gbpDailyMetrics.date, endDate),
      scope.metric ? eq(gbpDailyMetrics.metric, scope.metric) : undefined,
    ))
    .orderBy(desc(gbpDailyMetrics.date))
    .all()
}

export function parseGbpMetricsDays(value: string | undefined): number {
  if (value === undefined || value === '') return GBP_DAILY_METRICS_WINDOW_DAYS
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_WINDOW_DAYS) {
    throw validationError(`"days" must be an integer from 1 to ${MAX_WINDOW_DAYS}`)
  }
  return parsed
}

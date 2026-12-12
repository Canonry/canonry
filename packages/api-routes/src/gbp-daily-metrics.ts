import { and, desc, eq, gte, inArray, lte, max } from 'drizzle-orm'
import { gbpDailyMetrics, type DatabaseClient } from '@canonry/canonry-db'
import { shiftIsoCalendarDate, validationError } from '@canonry/canonry-contracts'

/** Days a Business Profile daily read covers when the caller names no span. */
export const GBP_DAILY_METRICS_WINDOW_DAYS = 30
const MAX_WINDOW_DAYS = 3660

export interface GbpDailyMetricsScope {
  projectId: string
  /** Omit for every location with stored rows. */
  locationNames?: readonly string[]
  metric?: string
  days?: number
  /** Last day of the window. Omit to end on the newest stored day in scope. */
  endDate?: string
}

/**
 * Stored Business Profile daily rows, newest first, for one window. Syncs keep
 * the days earlier syncs stored, so a read that summed every row would grow
 * with the history. By default the window ends on the newest stored day, so a
 * project that stopped syncing still shows its last numbers.
 */
export function readGbpDailyMetrics(db: DatabaseClient, scope: GbpDailyMetricsScope): (typeof gbpDailyMetrics.$inferSelect)[] {
  const inScope = and(
    eq(gbpDailyMetrics.projectId, scope.projectId),
    scope.locationNames ? inArray(gbpDailyMetrics.locationName, [...scope.locationNames]) : undefined,
  )
  const endDate = scope.endDate
    ?? db.select({ value: max(gbpDailyMetrics.date) }).from(gbpDailyMetrics).where(inScope).get()?.value
  if (!endDate) return []
  return db.select().from(gbpDailyMetrics)
    .where(and(
      inScope,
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

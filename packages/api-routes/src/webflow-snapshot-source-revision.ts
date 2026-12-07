import { shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { gaAcquisitionDaily, gaLeadEventsDaily, gaSearchLandingWindows, gscDailyTotals, gscSearchData, type DatabaseClient } from '@canonry/canonry-db'
import { and, count, eq, gte, lte, max } from 'drizzle-orm'
import { webflowRevision } from './webflow-evidence.js'

/** Canonry's GSC and GA ingestion replaces rows with new ingest timestamps. */
export function webflowSnapshotSourceRevision(db: DatabaseClient, projectId: string, capturedAt: string) {
  const to = capturedAt.slice(0, 10)
  // Include the adjacent day used by the GSC reporting timezone.
  const from = shiftIsoCalendarDate(to, -90)
  const search = db.select({ rows: count(), latest: max(gscSearchData.createdAt) }).from(gscSearchData)
    .where(and(eq(gscSearchData.projectId, projectId), gte(gscSearchData.date, from), lte(gscSearchData.date, to))).get()
  const property = db.select({ rows: count(), latest: max(gscDailyTotals.createdAt) }).from(gscDailyTotals)
    .where(and(eq(gscDailyTotals.projectId, projectId), gte(gscDailyTotals.date, from), lte(gscDailyTotals.date, to))).get()
  const sessions = db.select({ rows: count(), latest: max(gaAcquisitionDaily.syncedAt) }).from(gaAcquisitionDaily)
    .where(and(eq(gaAcquisitionDaily.projectId, projectId), gte(gaAcquisitionDaily.date, from), lte(gaAcquisitionDaily.date, to))).get()
  const outcomes = db.select({ rows: count(), latest: max(gaLeadEventsDaily.syncedAt) }).from(gaLeadEventsDaily)
    .where(and(eq(gaLeadEventsDaily.projectId, projectId), gte(gaLeadEventsDaily.date, from), lte(gaLeadEventsDaily.date, to))).get()
  const landingWindows = db.select({ rows: count(), latest: max(gaSearchLandingWindows.syncedAt) }).from(gaSearchLandingWindows)
    .where(eq(gaSearchLandingWindows.projectId, projectId)).get()
  return webflowRevision([search, property, sessions, outcomes, landingWindows])
}

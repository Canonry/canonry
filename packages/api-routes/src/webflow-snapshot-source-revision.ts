import { RunKinds, SeoRunStatuses, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import {
  aiReferralEventsHourly, backlinkDomains, backlinkSummaries, crawlerEventsHourly, gaAcquisitionDaily,
  gaLeadEventsDaily, gaSearchLandingWindows, gaSyncCoverage, gscDailyTotals, gscSearchData, runs, seoJobs, type DatabaseClient,
} from '@canonry/canonry-db'
import { and, asc, count, eq, gte, inArray, lte, max, sum } from 'drizzle-orm'
import { notProbeRun } from './helpers.js'
import { webflowRevision } from './webflow-evidence.js'

/** Canonry's GSC and GA ingestion replaces rows with new ingest timestamps. */
export function webflowSnapshotSourceRevision(db: DatabaseClient, projectId: string, capturedAt: string) {
  const to = capturedAt.slice(0, 10)
  // Include the adjacent day used by the GSC reporting timezone.
  const from = shiftIsoCalendarDate(to, -90)
  const search = db.select({ rows: count(), latest: max(gscSearchData.createdAt) }).from(gscSearchData)
    .where(and(eq(gscSearchData.projectId, projectId), gte(gscSearchData.date, from), lte(gscSearchData.date, to))).get()
  // Every part of a long sync writes its daily totals under one timestamp, so the counters say what changed.
  const property = db.select({ rows: count(), latest: max(gscDailyTotals.createdAt),
    clicks: sum(gscDailyTotals.clicks), impressions: sum(gscDailyTotals.impressions) }).from(gscDailyTotals)
    .where(and(eq(gscDailyTotals.projectId, projectId), gte(gscDailyTotals.date, from), lte(gscDailyTotals.date, to))).get()
  const sessions = db.select({ rows: count(), latest: max(gaAcquisitionDaily.syncedAt) }).from(gaAcquisitionDaily)
    .where(and(eq(gaAcquisitionDaily.projectId, projectId), gte(gaAcquisitionDaily.date, from), lte(gaAcquisitionDaily.date, to))).get()
  const outcomes = db.select({ rows: count(), latest: max(gaLeadEventsDaily.syncedAt) }).from(gaLeadEventsDaily)
    .where(and(eq(gaLeadEventsDaily.projectId, projectId), gte(gaLeadEventsDaily.date, from), lte(gaLeadEventsDaily.date, to))).get()
  const landingWindows = db.select({ rows: count(), latest: max(gaSearchLandingWindows.syncedAt) }).from(gaSearchLandingWindows)
    .where(eq(gaSearchLandingWindows.projectId, projectId)).get()
  const coverage = db.select({ rows: count(), latest: max(gaSyncCoverage.syncedAt) }).from(gaSyncCoverage)
    .where(and(eq(gaSyncCoverage.projectId, projectId), gte(gaSyncCoverage.date, from), lte(gaSyncCoverage.date, to))).get()
  // Re-ingestion can update counters without adding rows. Include the counters as well as the watermark.
  const summaries = db.select({ rows: count(), latest: max(backlinkSummaries.queriedAt),
    domains: sum(backlinkSummaries.totalLinkingDomains), hosts: sum(backlinkSummaries.totalHosts) })
    .from(backlinkSummaries).where(eq(backlinkSummaries.projectId, projectId)).get()
  const domains = db.select({ rows: count(), latest: max(backlinkDomains.createdAt), hosts: sum(backlinkDomains.numHosts) })
    .from(backlinkDomains).where(eq(backlinkDomains.projectId, projectId)).get()
  const firstHour = from + 'T00:00:00.000Z'
  // Reconciliation can expose a finished job without moving its completion time.
  const rankings = db.select({ id: seoJobs.id, status: seoJobs.status }).from(seoJobs)
    .innerJoin(runs, and(eq(seoJobs.runId, runs.id), eq(seoJobs.projectId, runs.projectId)))
    .where(and(eq(seoJobs.projectId, projectId), eq(runs.kind, RunKinds['seo-sync']), notProbeRun(),
      inArray(seoJobs.status, [SeoRunStatuses.completed, SeoRunStatuses.partial]),
      gte(seoJobs.finishedAt, firstHour), lte(seoJobs.finishedAt, capturedAt)))
    .orderBy(asc(seoJobs.id)).all()
  const crawlers = db.select({ rows: count(), latest: max(crawlerEventsHourly.updatedAt), hits: sum(crawlerEventsHourly.hits) })
    .from(crawlerEventsHourly).where(and(eq(crawlerEventsHourly.projectId, projectId),
      gte(crawlerEventsHourly.tsHour, firstHour), lte(crawlerEventsHourly.tsHour, capturedAt))).get()
  const referrals = db.select({ rows: count(), latest: max(aiReferralEventsHourly.updatedAt), hits: sum(aiReferralEventsHourly.sessionsOrHits) })
    .from(aiReferralEventsHourly).where(and(eq(aiReferralEventsHourly.projectId, projectId),
      gte(aiReferralEventsHourly.tsHour, firstHour), lte(aiReferralEventsHourly.tsHour, capturedAt))).get()
  return webflowRevision([search, property, sessions, outcomes, landingWindows, coverage, summaries, domains, rankings, crawlers, referrals])
}

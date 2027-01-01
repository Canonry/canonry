import { setTimeout as pause } from 'node:timers/promises'
import { visibleCrawlFilters, webflowCrawlOrder } from '@canonry/canonry-api-routes'
import { and, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import { runs, siteCrawlEdges, siteCrawlGraphEdges, siteCrawlGraphNodes, siteCrawlSnapshots, type DatabaseClient } from '@canonry/canonry-db'

/** Scans per project that keep their links and map. */
const SCANS_WITH_LINKS = 5
/** Finished scans that keep them too, so the newest can always be compared with the one before. */
const COMPLETE_SCANS_WITH_LINKS = 2
const DELETE_BATCH = 500
/** Between batches, so a first cleanup of many scans leaves the server responsive. */
const PAUSE_MS = 20

/**
 * Links are most of what a scan stores, and only recent ones are read. Removes them and
 * the map drawn from them for all but the newest scans. Pages, scores, link counts per
 * page and per scan, and findings of every scan stay, so trends keep their whole history.
 *
 * The scan is marked before its rows go, so a read never counts half of its links.
 */
export async function removeOldCrawlLinks(db: DatabaseClient, projectId: string): Promise<number> {
  const scans = () => db.select({ runId: siteCrawlSnapshots.runId, attemptId: siteCrawlSnapshots.attemptId })
    .from(siteCrawlSnapshots).innerJoin(runs, eq(runs.id, siteCrawlSnapshots.runId))
  const newestFirst = [desc(siteCrawlSnapshots.createdAt), desc(siteCrawlSnapshots.runId)]
  const ofProject = eq(siteCrawlSnapshots.projectId, projectId)
  const visible = visibleCrawlFilters(projectId)
  const kept = [
    // The scan every read opens by default can be older than the newest five.
    ...scans().where(and(...visible)).orderBy(...webflowCrawlOrder()).limit(1).all(),
    ...scans().where(and(...visible)).orderBy(...newestFirst).limit(SCANS_WITH_LINKS).all(),
    ...scans().where(and(...visible, eq(siteCrawlSnapshots.complete, true)))
      .orderBy(...newestFirst).limit(COMPLETE_SCANS_WITH_LINKS).all(),
  ].map(scan => scan.runId)
  const now = new Date().toISOString()
  db.update(siteCrawlSnapshots).set({ linksRemovedAt: now })
    .where(and(ofProject, isNull(siteCrawlSnapshots.linksRemovedAt), notInArray(siteCrawlSnapshots.runId, kept))).run()

  // Every marked scan, not only those marked now: a stop halfway is finished next time.
  const marked = db.select({ runId: siteCrawlSnapshots.runId }).from(siteCrawlSnapshots)
    .where(and(ofProject, sql`${siteCrawlSnapshots.linksRemovedAt} is not null`)).all()
  let removed = 0
  for (const { runId } of marked) {
    // The layout row stays: it holds the scan's link totals.
    for (const table of [siteCrawlGraphEdges, siteCrawlGraphNodes]) {
      db.delete(table).where(and(eq(table.projectId, projectId), eq(table.runId, runId))).run()
    }
    for (;;) {
      const batch = db.select({ id: siteCrawlEdges.id }).from(siteCrawlEdges)
        .where(and(eq(siteCrawlEdges.projectId, projectId), eq(siteCrawlEdges.runId, runId))).limit(DELETE_BATCH)
      const { changes } = db.delete(siteCrawlEdges).where(inArray(siteCrawlEdges.id, batch)).run()
      removed += changes
      if (changes < DELETE_BATCH) break
      // One scan can hold a million links.
      await pause(PAUSE_MS)
    }
  }
  return removed
}

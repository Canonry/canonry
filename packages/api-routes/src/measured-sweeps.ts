import { and, desc, eq, exists, inArray, isNotNull, isNull, lt } from 'drizzle-orm'
import { RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import { groupRunsByCreatedAt, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { notProbeRun, notScopedRun } from './helpers.js'
import { incompleteMeasurementRuns } from './measurement-run-completeness.js'

// Page by timestamp so a fan-out stays together. Only measured sweeps count
// toward the window, even when a full page of plans is missing answers.
export function recentMeasuredSweeps(
  db: DatabaseClient,
  projectId: string,
  { location, limit, includePartial }: { location?: string | null | undefined; limit: number; includePartial: boolean },
) {
  const eligible = and(
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    includePartial ? inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]) : eq(runs.status, RunStatuses.completed),
    notProbeRun(),
    notScopedRun(),
    location === undefined ? undefined : location === null ? isNull(runs.location) : eq(runs.location, location),
    exists(db.select({ id: querySnapshots.id }).from(querySnapshots).where(eq(querySnapshots.runId, runs.id))),
  )
  const selected: Array<Pick<typeof runs.$inferSelect, 'id' | 'createdAt' | 'finishedAt'>> = []
  let remaining = limit
  let before: string | undefined
  while (remaining > 0) {
    const pageSize = before === undefined ? limit : Math.max(16, limit)
    const times = db.selectDistinct({ createdAt: runs.createdAt }).from(runs)
      .where(and(eligible, before === undefined ? undefined : lt(runs.createdAt, before)))
      .orderBy(desc(runs.createdAt)).limit(pageSize)
    const page = db.select({
      id: runs.id, createdAt: runs.createdAt, finishedAt: runs.finishedAt, planned: isNotNull(runs.measurementManifest),
    })
      .from(runs).where(and(eligible, inArray(runs.createdAt, times)))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .all()
    const incomplete = incompleteMeasurementRuns(db, page.filter(run => run.planned).map(run => run.id))
    const groups = groupRunsByCreatedAt(page)
    for (const group of groups) {
      const measured = group.filter(run => !incomplete.has(run.id))
      if (!measured.length) continue
      selected.push(...measured)
      if (--remaining === 0) break
    }
    if (groups.length < pageSize) break
    before = page.at(-1)!.createdAt
  }
  return selected
}

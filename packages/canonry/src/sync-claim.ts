import { RunStatuses, type RunKind } from '@canonry/canonry-contracts'
import { runs, type DatabaseClient } from '@canonry/canonry-db'
import { and, eq, isNull } from 'drizzle-orm'

export function syncRunInState(
  runId: string,
  projectId: string,
  kind: RunKind,
  status: typeof RunStatuses.queued | typeof RunStatuses.running,
) {
  return and(
    eq(runs.id, runId),
    eq(runs.projectId, projectId),
    eq(runs.kind, kind),
    eq(runs.status, status),
    isNull(runs.finishedAt),
    status === RunStatuses.queued ? isNull(runs.startedAt) : undefined,
  )
}

export function claimSyncRun(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  kind: RunKind,
  startedAt = new Date().toISOString(),
): boolean {
  return db.update(runs).set({ status: RunStatuses.running, startedAt })
    .where(syncRunInState(runId, projectId, kind, RunStatuses.queued))
    .run().changes === 1
}

export class SyncRunStopped extends Error {}

/** True while the run is still in the state `running` names: no cancel or other finish has reached it. */
export function isRunningSync(db: Pick<DatabaseClient, 'select'>, running: ReturnType<typeof syncRunInState>): boolean {
  return db.select({ id: runs.id }).from(runs).where(running).get() !== undefined
}

export function requireRunningSync(db: Pick<DatabaseClient, 'select'>, running: ReturnType<typeof syncRunInState>): void {
  if (!isRunningSync(db, running)) throw new SyncRunStopped('Sync run is no longer running')
}

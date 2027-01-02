import { and, eq, isNull } from 'drizzle-orm'
import type { DatabaseClient } from './client.js'
import { scheduledRefreshes } from './schema.js'

/**
 * Move a timer's unfinished refreshes to the version it was just written at.
 * The queue drops a refresh whose timer version has moved on, so a write that
 * keeps the timer running must carry the work the timer already fired.
 */
export function carryScheduledRefreshes(
  tx: Pick<DatabaseClient, 'update'>,
  scheduleId: string,
  fromVersion: string,
  toVersion: string,
): void {
  tx.update(scheduledRefreshes).set({ scheduleVersion: toVersion }).where(and(
    eq(scheduledRefreshes.scheduleId, scheduleId),
    eq(scheduledRefreshes.scheduleVersion, fromVersion),
    isNull(scheduledRefreshes.finishedAt),
  )).run()
}

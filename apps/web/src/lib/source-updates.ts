import {
  formatCalendarDay,
  IntegrationScheduleStates,
  IntegrationStates,
  StatusIntegrations,
  type IntegrationStatusRow,
} from '@canonry/canonry-contracts'
import { formatSweepDay } from './format-helpers.js'

const DAY_MS = 86_400_000

export interface SourceUpdates {
  /**
   * - `waiting`: connected, and nothing was read yet.
   * - `paused`: someone switched its updates off, so there is nothing to fix.
   * - `stopped`: updates failed three times in a row, or none came for days and nobody switched them off.
   */
  state: 'working' | 'waiting' | 'paused' | 'stopped'
  /** The day of the last update, or the last day with data when no update was stored. Never the end of a report's period. */
  last: string | null
}

/**
 * What a connected source's updates are doing, so Overview, Activity, Server traffic and Runs say the
 * same about it. The server also calls a source stale when its newest day of data is old, which a
 * quiet site has after an update an hour ago, so a stale source stopped only when its last update is old too.
 */
export function sourceUpdates(
  row: Pick<IntegrationStatusRow, 'integration' | 'state' | 'schedule' | 'lastSuccessAt' | 'dataThrough'>,
): SourceUpdates {
  const last = row.lastSuccessAt
    ? formatSweepDay(row.lastSuccessAt)
    : row.dataThrough ? formatCalendarDay(row.dataThrough) : null
  if (row.schedule === IntegrationScheduleStates.off) return { state: 'paused', last }
  if (row.state === IntegrationStates.failing) return { state: 'stopped', last }
  if (row.state === IntegrationStates['never-synced']) return { state: 'waiting', last }
  // Logs are read every few minutes and the rest once a day. Logs sent as files have no updates to miss.
  const quietAfter = row.integration === StatusIntegrations.traffic ? DAY_MS : 2 * DAY_MS
  const quiet = row.lastSuccessAt !== null && Date.now() - Date.parse(row.lastSuccessAt) > quietAfter
  return { state: row.state === IntegrationStates.stale && quiet ? 'stopped' : 'working', last }
}

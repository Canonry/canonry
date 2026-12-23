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
   * - `stopped`: updates failed three times in a row, a planned one is more than a day late, or none is planned and the last is days old.
   */
  state: 'working' | 'waiting' | 'paused' | 'stopped'
  /** The day of the last update, or the last day with data when no update was stored. Never the end of a report's period. */
  last: string | null
  /** Whether that is more than a week ago, whatever the reason, so its figures are no longer the current ones. */
  old: boolean
}

/**
 * What a connected source's updates are doing, so Overview, Activity, Server traffic and Runs say the
 * same about it. The server also calls a source stale when its newest day of data is old, which a
 * quiet site has after an update an hour ago, and one that updates weekly has most of the week.
 */
export function sourceUpdates(
  row: Pick<IntegrationStatusRow, 'integration' | 'state' | 'schedule' | 'overdueSince' | 'lastSuccessAt' | 'dataThrough'>,
): SourceUpdates {
  const last = row.lastSuccessAt
    ? formatSweepDay(row.lastSuccessAt)
    : row.dataThrough ? formatCalendarDay(row.dataThrough) : null
  const daysSince = (at: string | null | undefined) => at ? (Date.now() - Date.parse(at)) / DAY_MS : 0
  const as = (state: SourceUpdates['state']): SourceUpdates => ({ state, last, old: daysSince(row.lastSuccessAt ?? row.dataThrough) > 7 })
  if (row.schedule === IntegrationScheduleStates.off) return as('paused')
  if (row.state === IntegrationStates.failing) return as('stopped')
  if (row.state === IntegrationStates['never-synced']) return as('waiting')
  // Logs sent as files have no updates to miss.
  const late = row.schedule === IntegrationScheduleStates.on
    ? daysSince(row.overdueSince) > 1
    : daysSince(row.lastSuccessAt) > (row.integration === StatusIntegrations.traffic ? 1 : 2)
  return as(row.state === IntegrationStates.stale && late ? 'stopped' : 'working')
}

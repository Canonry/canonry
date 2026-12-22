import { formatIsoDateInTimeZone, normalizeIdentityText, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import type { ApiRun } from '../api.js'

const HOUR_MS = 3_600_000
const easternDay = (at: string) => formatIsoDateInTimeZone(at, 'America/New_York')

/**
 * Whether one point stands for both checks: they are on the same Eastern day, or less than 20
 * hours apart. Short of 24, because a daily check can start early, or have started late the day
 * before. At midnight a check that starts a moment early shares its day with the one before it.
 */
function sameDay(earlier: string, later: string): boolean {
  const gap = Date.parse(later) - Date.parse(earlier)
  return gap < 20 * HOUR_MS || (gap < 23 * HOUR_MS && easternDay(earlier) === easternDay(later))
}

/**
 * Checks from oldest to newest as one a day, each with the earlier ones it stands for. Goes back
 * from the newest and measures from the last one kept, never from the next one: otherwise two
 * checks a day join into one that spans the whole history.
 */
export function onePerDay<T extends { createdAt: string }>(checks: readonly T[]): { last: T; others: T[] }[] {
  const days: { last: T; others: T[] }[] = []
  for (const check of [...checks].reverse()) {
    const kept = days[0]
    if (kept && sameDay(check.createdAt, kept.last.createdAt)) kept.others.unshift(check)
    else days.unshift({ last: check, others: [] })
  }
  return days
}

/** Results at each check a chart shows. One compares with the one before only when every check it stands for does. */
export function resultsPerDay<T extends { createdAt: string; comparableToPrevious: boolean }>(points: readonly T[]): T[] {
  return onePerDay(points).map(({ last, others }) => ({
    ...last, comparableToPrevious: last.comparableToPrevious && others.every(point => point.comparableToPrevious),
  }))
}

/**
 * What a chart says under a check the API does not compare with the one before. It gives no reason:
 * the setup can have changed, or one answer is missing. It never compares a check that named no brand.
 */
export function notCompared(point: { mentionCredits: number }): string {
  return point.mentionCredits === 0 ? 'No brand named' : 'Not compared'
}

/** Whether a run asked from this place, matching names as the API's own reads do. */
export function askedFrom(run: ApiRun, place: string): boolean {
  return run.location != null && normalizeIdentityText(run.location) === normalizeIdentityText(place)
}

/**
 * Which finished AI Visibility runs are checks of the whole project, decided
 * as the API's own reads do. A run of chosen queries, or of part of a plan, is
 * a real answer to what it asked, but never the check a page reports or
 * compares with.
 */
export function visibilityChecks(runs: readonly ApiRun[]) {
  /** Oldest first, probes left out. */
  const finished = runs
    .filter(run => run.kind === RunKinds['answer-visibility'] && run.trigger !== RunTriggers.probe
      && (run.status === RunStatuses.completed || run.status === RunStatuses.partial))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const whole = finished.filter(run => run.queries == null && run.measurementScope == null)
  // A check of several locations is one run per location, all started together.
  const times = onePerDay([...new Set(whole.map(run => run.createdAt))].map(createdAt => ({ createdAt })))
    .map(({ last }) => last.createdAt)
  const newestAt = times.at(-1)
  const planned = (run: ApiRun) => run.measurementPlanVersionId != null
  return {
    finished,
    /** The runs whose answers a page shows: the newest check's, or the newest run's until there is a check. */
    shown: newestAt ? whole.filter(run => run.createdAt === newestAt)
      : finished.filter(run => run.createdAt === finished.at(-1)!.createdAt),
    /** Runs of chosen queries since that check, newest first. */
    askedSince: newestAt ? finished.filter(run => run.queries != null && run.createdAt > newestAt).reverse() : [],
    /** Every run that belongs to a check on the chart. */
    checkIds: new Set(whole.filter(run => times.includes(run.createdAt)).map(run => run.id)),
    /** When the first check started, counting an Advanced plan's apart from those before it, as every read does. */
    firstAt: whole.find(run => planned(run) === planned(whole.at(-1)!))?.createdAt ?? null,
    /** When the newest check started, and the one before it. */
    newestAt: newestAt ?? null,
    previousAt: times.at(-2) ?? null,
  }
}

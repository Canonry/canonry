import { formatIsoDateInTimeZone, normalizeIdentityText, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import type { ApiRun } from '../api.js'

const DAY_MS = 86_400_000

/** Two checks less than a day apart, or on one Eastern day, are one check: the later one. */
export function isSameCheck(earlierAt: string, laterAt: string): boolean {
  return Date.parse(laterAt) - Date.parse(earlierAt) < DAY_MS
    || formatIsoDateInTimeZone(earlierAt, 'America/New_York') === formatIsoDateInTimeZone(laterAt, 'America/New_York')
}

/** Checks from oldest to newest, without the ones a later check stands for. */
export function lastOfEachCheck<T extends { createdAt: string }>(checks: readonly T[]): T[] {
  return checks.filter((check, index) => {
    const next = checks[index + 1]
    return !next || !isSameCheck(check.createdAt, next.createdAt)
  })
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
  const times = lastOfEachCheck([...new Set(whole.map(run => run.createdAt))].map(createdAt => ({ createdAt })))
    .map(check => check.createdAt)
  const newestAt = times.at(-1)
  return {
    finished,
    /** The runs whose answers a page shows: the newest check's, or the newest run's until there is a check. */
    shown: newestAt ? whole.filter(run => run.createdAt === newestAt)
      : finished.filter(run => run.createdAt === finished.at(-1)!.createdAt),
    /** Runs of chosen queries since that check, newest first. */
    askedSince: newestAt ? finished.filter(run => run.queries != null && run.createdAt > newestAt).reverse() : [],
    /** Every run that belongs to a check on the chart. */
    checkIds: new Set(whole.filter(run => times.includes(run.createdAt)).map(run => run.id)),
    /** When the check before the newest one started. */
    previousAt: times.at(-2) ?? null,
  }
}

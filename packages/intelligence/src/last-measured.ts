import { oneSnapshotPerKey, sameRunLocation, snapshotKey } from './snapshot-key.js'
import type { RunData, Snapshot } from './types.js'

/** The run with every answer written without a web search read as not measured. */
export function withoutSkippedSearches(run: RunData): RunData {
  if (!run.snapshots.some(snap => snap.searchSkipped)) return run
  return { ...run, snapshots: run.snapshots.map(snap => snap.searchSkipped ? { ...snap, cited: null } : snap) }
}

/**
 * The baseline a sweep is compared with: the previous sweep, where each
 * (query, provider, location) that skipped its search is read from the last
 * sweep that did search it. Comparing with the previous sweep alone loses a
 * change for good when that sweep skipped the search (#1161).
 *
 * `priorRuns` is oldest → newest. Only a skipped search is looked past. A
 * sweep with no row for the pair (a failed call, a provider not run) ends the
 * look-back, as it always has: looking past it would report the loss again
 * that a sibling market or provider already reported during the outage.
 */
export function lastMeasuredBaseline(previousRun: RunData, priorRuns: readonly RunData[]): RunData {
  const earlier = priorRuns.filter(run => run.runId !== previousRun.runId && sameRunLocation(run.location, previousRun.location))
  const snapshots: Snapshot[] = []
  let open = new Set(previousRun.snapshots.map(snapshotKey))
  for (const run of [previousRun, ...earlier.reverse()]) {
    const skipped = new Set<string>()
    for (const snap of oneSnapshotPerKey(run.snapshots)) {
      const key = snapshotKey(snap)
      if (!open.has(key)) continue
      if (snap.searchSkipped) skipped.add(key)
      else snapshots.push({ ...snap, runId: run.runId })
    }
    open = skipped
    if (open.size === 0) break
  }
  return { ...previousRun, snapshots }
}

/**
 * What is known after the sweep: its own answers, and the baseline's for every
 * pair that skipped its search. A loss counted across providers reads this, so
 * a rival still credited to a provider that skipped its search is not lost.
 */
export function lastKnownRun(currentRun: RunData, baseline: RunData): RunData {
  const answers = oneSnapshotPerKey(currentRun.snapshots)
  const skipped = new Set(answers.filter(snap => snap.searchSkipped).map(snapshotKey))
  return {
    ...currentRun,
    snapshots: [
      ...answers.filter(snap => !snap.searchSkipped),
      ...baseline.snapshots.filter(snap => skipped.has(snapshotKey(snap))),
    ],
  }
}

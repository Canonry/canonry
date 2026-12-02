import { RetrievalStatuses } from '@canonry/canonry-contracts'
import { snapshotKey } from './snapshot-key.js'
import type { RunData, Snapshot } from './types.js'

/**
 * Whether a snapshot is an eligible citation observation for transition
 * detection: citation was measured (`cited !== null`) and retrieval was not
 * explicitly skipped (`retrievalStatus !== RetrievalStatuses['not-used']`).
 * Legacy rows with `null`, `undefined`, or `'unknown'` retrieval status stay
 * eligible (#1161).
 */
export function isCitationObservationEligible(
  snap: Pick<Snapshot, 'cited' | 'retrievalStatus'>,
): boolean {
  return snap.cited !== null && snap.retrievalStatus !== RetrievalStatuses['not-used']
}

/**
 * The set of things a run actually OBSERVED about citation, keyed however the
 * caller keys them.
 *
 * A run's snapshots record observations, not truth. A provider call that throws
 * writes no snapshot row at all — that is what `status='partial'`
 * means — so a sweep can be missing whole (query × provider) pairs. **Absence
 * of a row is absence of evidence, never an observation of "not cited".** The
 * same holds for a row whose citation was not measured (`cited === null`, an
 * engine that returns no sources): it observed the answer, not whether it
 * cites anyone, so it is left out here too.
 *
 * Answers written without a web search (`retrievalStatus = 'not-used'`) cite
 * nothing by construction; they are not an observation of citation presence
 * or absence (#1161).
 *
 * Every detector that claims a TRANSITION ("started being cited", "dropped
 * off") must therefore confirm the relevant side observed the thing before
 * claiming it moved. Skipping that check reads a hole in the data as a change
 * in the world: measured against a baseline sweep where one provider errored,
 * it produced 6 false insights for a site where nothing had changed.
 *
 * `detectRegressions` and `detectPersistentGaps` get this right structurally —
 * the first iterates the current run's rows and requires a prior CITED
 * observation, the second breaks a streak on any run missing the query. The
 * detectors that key off "not in the previous set" need this helper.
 */
export function observedKeys<K>(run: RunData, keyOf: (snap: Snapshot) => K): Set<K> {
  const observed = new Set<K>()
  for (const snap of run.snapshots) {
    if (isCitationObservationEligible(snap)) observed.add(keyOf(snap))
  }
  return observed
}

/**
 * Select the last eligible citation observation for each `(query, provider,
 * location)` across chronologically ordered `priorRuns` (oldest → newest),
 * preserving each observation's originating `runId` on the snapshot.
 *
 * Only prior runs matching `currentRun.location` (and excluding
 * `currentRun.runId`) contribute, so sibling locations never cross-pollinate.
 * Returns `null` when no matching prior run exists.
 */
export function selectEligibleBaselineRun(
  currentRun: RunData,
  priorRuns: readonly RunData[],
): RunData | null {
  const currentLocation = currentRun.location ?? null
  let lastMatchingPrior: RunData | null = null
  const latestByKey = new Map<string, Snapshot>()

  for (const run of priorRuns) {
    if (run.runId === currentRun.runId) continue
    if ((run.location ?? null) !== currentLocation) continue
    lastMatchingPrior = run
    for (const snap of run.snapshots) {
      if (!isCitationObservationEligible(snap)) continue
      if (currentLocation !== null && snap.location != null && snap.location !== currentLocation) continue
      latestByKey.set(snapshotKey(snap), {
        ...snap,
        runId: snap.runId ?? run.runId,
      })
    }
  }

  if (!lastMatchingPrior) return null

  return {
    runId: lastMatchingPrior.runId,
    projectId: currentRun.projectId,
    completedAt: lastMatchingPrior.completedAt,
    location: currentLocation,
    snapshots: [...latestByKey.values()],
  }
}

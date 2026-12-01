import type { RunData, Regression } from './types.js'
import { isCitationObservationEligible } from './observation-coverage.js'
import { snapshotKey } from './snapshot-key.js'

export function detectRegressions(currentRun: RunData, previousRun: RunData): Regression[] {
  // Defense-in-depth: comparing two RunDatas with different locations would
  // treat sibling fan-out runs as a temporal sequence. The intelligence
  // service is the authoritative source for "previous run at same location",
  // but the pure detector also bails out if the caller feeds a mismatched
  // pair — better to produce nothing than false transitions.
  if ((currentRun.location ?? null) !== (previousRun.location ?? null)) {
    return []
  }
  const regressions: Regression[] = []

  const previousCited = new Map<string, { citationUrl?: string; runId: string }>()
  for (const snap of previousRun.snapshots) {
    if (!isCitationObservationEligible(snap)) continue
    if (snap.cited === true) {
      previousCited.set(snapshotKey(snap), {
        citationUrl: snap.citationUrl,
        runId: snap.runId ?? previousRun.runId,
      })
    }
  }

  for (const snap of currentRun.snapshots) {
    // A loss needs an eligible measured "not cited" now: unmeasured answers
    // (`cited === null`) and answers written without web search (`not-used`)
    // are not observations of a lost citation (#1161).
    if (!isCitationObservationEligible(snap)) {
      continue
    }

    const key = snapshotKey(snap)
    if (snap.cited === false && previousCited.has(key)) {
      const prev = previousCited.get(key)!
      regressions.push({
        query: snap.query,
        provider: snap.provider,
        previousCitationUrl: prev.citationUrl,
        currentRunId: currentRun.runId,
        previousRunId: prev.runId,
      })
    }
  }

  return regressions
}

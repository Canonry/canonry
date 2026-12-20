import type { RunData, Regression } from './types.js'
import { sameRunLocation, snapshotKey } from './snapshot-key.js'

function lostCitation(previouslyCited: boolean, current: boolean | null): boolean {
  return previouslyCited && current === false
}

export function detectRegressions(currentRun: RunData, previousRun: RunData): Regression[] {
  // Defense-in-depth: comparing two RunDatas with different locations would
  // treat sibling fan-out runs as a temporal sequence. The intelligence
  // service is the authoritative source for "previous run at same location",
  // but the pure detector also bails out if the caller feeds a mismatched
  // pair — better to produce nothing than false transitions.
  if (!sameRunLocation(currentRun.location, previousRun.location)) {
    return []
  }
  const regressions: Regression[] = []

  const previousCited = new Map<string, { citationUrl?: string }>()
  for (const snap of previousRun.snapshots) {
    if (snap.cited === true) {
      previousCited.set(snapshotKey(snap), {
        citationUrl: snap.citationUrl,
      })
    }
  }

  for (const snap of currentRun.snapshots) {
    const key = snapshotKey(snap)
    // A loss needs a measured "not cited" now. An answer whose engine returns
    // no sources (`cited === null`) observed nothing about citation.
    if (lostCitation(previousCited.has(key), snap.cited)) {
      const prev = previousCited.get(key)!
      regressions.push({
        query: snap.query,
        provider: snap.provider,
        previousCitationUrl: prev.citationUrl,
        currentRunId: currentRun.runId,
        previousRunId: previousRun.runId,
      })
    }
  }

  return regressions
}

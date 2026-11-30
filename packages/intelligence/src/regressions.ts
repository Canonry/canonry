import type { RunData, Regression } from './types.js'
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

  const previousCited = new Map<string, { citationUrl?: string }>()
  for (const snap of previousRun.snapshots) {
    if (snap.cited === true) {
      previousCited.set(snapshotKey(snap), {
        citationUrl: snap.citationUrl,
      })
    }
  }

  for (const snap of currentRun.snapshots) {
    // An answer written without a web search (`not-used`) cites nothing by
    // construction, so it must not be counted as a lost citation (#1161).
    if (snap.retrievalStatus === 'not-used') {
      continue
    }

    const key = snapshotKey(snap)
    // A loss needs a measured "not cited" now. An answer whose engine returns
    // no sources (`cited === null`) observed nothing about citation.
    if (snap.cited === false && previousCited.has(key)) {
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

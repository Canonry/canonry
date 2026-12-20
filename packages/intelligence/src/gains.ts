import type { RunData, Gain } from './types.js'
import { gainDetector, sameRunLocation, snapshotKey } from './snapshot-key.js'

export function detectGains(currentRun: RunData, previousRun: RunData): Gain[] {
  // See `regressions.ts` — bail if the caller fed a cross-location pair.
  if (!sameRunLocation(currentRun.location, previousRun.location)) {
    return []
  }
  const gains: Gain[] = []

  const gained = gainDetector(previousRun, snapshotKey)

  for (const snap of currentRun.snapshots) {
    if (gained(snapshotKey(snap), snap.cited)) {
      gains.push({
        query: snap.query,
        provider: snap.provider,
        citationUrl: snap.citationUrl,
        snippet: snap.snippet,
        runId: currentRun.runId,
      })
    }
  }

  return gains
}

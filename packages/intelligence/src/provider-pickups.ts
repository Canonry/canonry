import type { RunData, ProviderPickup } from './types.js'
import { gainDetector } from './snapshot-key.js'

/**
 * A provider-pickup is a (query, provider) pair where:
 *   - The query was **already cited by some other provider** in the previous run
 *   - This specific provider was not citing the query in the previous run
 *   - This specific provider is now citing the query in the current run
 *
 * Excludes (query, provider) pairs that fall under "first-citation" (where
 * no provider was citing the query previously).
 */
export function detectProviderPickups(currentRun: RunData, previousRun: RunData): ProviderPickup[] {
  // "This provider STARTED citing" requires the baseline to have asked this
  // provider this query and been told no. If its call errored there is no row,
  // and no row is not a no. See `observation-coverage.ts`.
  const gained = gainDetector(previousRun, snap => `${snap.query}:${snap.provider}`)
  const previousCitedQueries = new Set<string>()
  for (const snap of previousRun.snapshots) {
    if (snap.cited === true) previousCitedQueries.add(snap.query)
  }

  const result: ProviderPickup[] = []
  const seen = new Set<string>()
  for (const snap of currentRun.snapshots) {
    if (!previousCitedQueries.has(snap.query)) continue
    const key = `${snap.query}:${snap.provider}`
    if (!gained(key, snap.cited)) continue
    if (seen.has(key)) continue
    seen.add(key)
    result.push({
      query: snap.query,
      provider: snap.provider,
      citationUrl: snap.citationUrl,
      runId: currentRun.runId,
    })
  }
  return result
}

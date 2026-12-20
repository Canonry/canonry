import type { RunData, CompetitorChange } from './types.js'
import { queryLocationKey, sameRunLocation } from './snapshot-key.js'
import { observedKeys } from './observation-coverage.js'

interface BuildOptions {
  trackedCompetitors: readonly string[]
}

function buildCompetitorQueryMap(run: RunData, tracked: Set<string>): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>()
  for (const snap of run.snapshots) {
    if (snap.cited === null || !snap.query || !snap.citedCompetitorDomains || snap.citedCompetitorDomains.length === 0) continue
    for (const domain of snap.citedCompetitorDomains) {
      if (!tracked.has(domain)) continue
      const existing = result.get(domain) ?? new Map<string, string>()
      existing.set(queryLocationKey(snap), snap.query)
      result.set(domain, existing)
    }
  }
  return result
}

/**
 * Tracked competitors that started showing up on queries where they did not
 * appear in the previous run. One entry per (query, competitor) pair.
 */
export function detectCompetitorGains(
  currentRun: RunData,
  previousRun: RunData,
  opts: BuildOptions,
): CompetitorChange[] {
  const tracked = new Set(opts.trackedCompetitors)
  if (tracked.size === 0 || !sameRunLocation(currentRun.location, previousRun.location)) return []

  const currentMap = buildCompetitorQueryMap(currentRun, tracked)
  const previousMap = buildCompetitorQueryMap(previousRun, tracked)
  // "Did not appear before" is only knowable for a query the baseline
  // measured. See `observation-coverage.ts`.
  const previousObservedQueries = observedKeys(previousRun, queryLocationKey)

  const result: CompetitorChange[] = []
  for (const competitorDomain of tracked) {
    const currentQs = currentMap.get(competitorDomain)
    if (!currentQs) continue
    // Match a measured market first. The public insight covers all markets,
    // so a switch between them or a second match cannot create a new gain.
    const known = new Set(previousMap.get(competitorDomain)?.values())
    for (const [key, query] of currentQs) {
      if (!previousObservedQueries.has(key)) continue
      if (known.has(query)) continue
      known.add(query)
      result.push({ query, competitorDomain })
    }
  }
  return result
}

/**
 * Tracked competitors that disappeared from queries where they appeared in
 * the previous run. One entry per (query, competitor) pair.
 */
export function detectCompetitorLosses(
  currentRun: RunData,
  previousRun: RunData,
  opts: BuildOptions,
): CompetitorChange[] {
  // A loss is a gain in reverse. The current sweep must have measured the
  // query for a competitor's absence to count.
  return detectCompetitorGains(previousRun, currentRun, opts)
}

import { observedKeys } from './observation-coverage.js'
import type { RunData, Snapshot } from './types.js'

/**
 * Key composition for transition detection. Location is included so two
 * siblings of a multi-location fan-out (e.g. Florida snapshot in the previous
 * run, Michigan snapshot in the current run, same query × provider) do not
 * collapse into a single timeline. JSON null is distinct from every location
 * name and represents both missing and explicitly null locations.
 */
export function snapshotKey(snap: Pick<Snapshot, 'query' | 'provider' | 'location'>): string {
  return JSON.stringify([snap.query, snap.provider, snap.location ?? null])
}

// Provider routes and queries can both contain colons. First citations,
// pickups and causes intentionally group locations within the same pair.
export function queryProviderKey(snap: Pick<Snapshot, 'query' | 'provider'>): string {
  return JSON.stringify([snap.query, snap.provider])
}

export function sameRunLocation(current: string | null | undefined, previous: string | null | undefined): boolean {
  return (current ?? null) === (previous ?? null)
}

// Collect both sets in the same traversal so the keys and measurement gate
// cannot drift. A single citation vetoes a gain even when another engine missed.
export function gainDetector(
  run: RunData,
  keyOf: (snap: Snapshot) => string,
): (key: string, current: boolean | null) => boolean {
  const cited = new Set<string>()
  const observed = observedKeys(run, snap => {
    const key = keyOf(snap)
    if (snap.cited === true) cited.add(key)
    return key
  })
  return (key, current) => gainedCitation(observed.has(key), cited.has(key), current)
}

function gainedCitation(observed: boolean, previouslyCited: boolean, current: boolean | null): boolean {
  return observed && !previouslyCited && current === true
}

/**
 * One answer per `snapshotKey`, as every detector compares one answer per
 * key. Merging two spellings of a tracked query moves both spellings'
 * answers onto the kept one, so a run from before the merge can hold two
 * answers for one key. The key was cited if either answer was, not cited if
 * either was checked, and otherwise not measured; the mention reads the same
 * way; its sources are both answers' sources. Keys keep their first position.
 */
export function oneSnapshotPerKey(snapshots: readonly Snapshot[]): Snapshot[] {
  const byKey = new Map<string, Snapshot>()
  for (const row of snapshots) {
    // A legacy row without a source measurement can still carry stale
    // domains. Never attach them to a measured sibling during a merge.
    const snap = row.cited === null && (row.citedDomains || row.citedCompetitorDomains || row.citationUrl)
      ? { ...row, citedDomains: undefined, citedCompetitorDomains: undefined, citationUrl: undefined }
      : row
    const key = snapshotKey(snap)
    const first = byKey.get(key)
    if (!first) {
      byKey.set(key, snap)
      continue
    }
    byKey.set(key, {
      ...first,
      cited: either(first.cited, snap.cited) ?? null,
      answerMentioned: either(first.answerMentioned, snap.answerMentioned),
      citationUrl: first.citationUrl ?? snap.citationUrl,
      snippet: first.snippet ?? snap.snippet,
      citedCompetitorDomains: union(first.citedCompetitorDomains, snap.citedCompetitorDomains),
      citedDomains: union(first.citedDomains, snap.citedDomains),
    })
  }
  return [...byKey.values()]
}

function either(left: boolean | null | undefined, right: boolean | null | undefined): boolean | null | undefined {
  if (left === true || right === true) return true
  if (left === false || right === false) return false
  return left ?? right
}

function union(left: readonly string[] | undefined, right: readonly string[] | undefined): readonly string[] | undefined {
  if (left === undefined || right === undefined) return left ?? right
  return [...new Set([...left, ...right])]
}

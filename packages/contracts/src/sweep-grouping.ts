/**
 * Pure sweep grouping shared across visibility reporting, AI Visibility, and Runs.
 */

export interface SimpleSweepMember {
  createdAt: string
  location?: string | null
}

/**
 * Group consecutive Simple runs into sweeps. A `--all-locations` sweep consists
 * of sibling runs sharing the exact `createdAt`, each measuring a distinct
 * location. Two runs for the same location (including `null`/`undefined`) at
 * the same instant start separate sweeps.
 */
export function groupSimpleSweeps<T extends SimpleSweepMember>(ordered: readonly T[]): T[][] {
  const sweeps: T[][] = []
  let current: T[] = []
  let locations = new Set<string | null>()
  for (const run of ordered) {
    const location = run.location ?? null
    if (current.length > 0 && (run.createdAt !== current[0]!.createdAt || locations.has(location))) {
      sweeps.push(current)
      current = []
      locations = new Set()
    }
    current.push(run)
    locations.add(location)
  }
  if (current.length > 0) sweeps.push(current)
  return sweeps
}

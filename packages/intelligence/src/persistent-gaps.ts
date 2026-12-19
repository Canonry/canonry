import type { RunData, PersistentGap } from './types.js'

export const PERSISTENT_GAP_THRESHOLD = 3

/**
 * A persistent-gap is a query that has had **no cited provider** for at least
 * `threshold` consecutive runs ending with the most recent run.
 *
 * `runs` is ordered **oldest to newest**. Track each query's last measured
 * run so that gaps in coverage break the streak without rescanning history.
 */
export function detectPersistentGaps(
  runs: RunData[],
  threshold: number = PERSISTENT_GAP_THRESHOLD,
): PersistentGap[] {
  if (runs.length < threshold) return []

  const queries = new Map<string, { lastMeasured: number; streak: number }>()
  for (const [index, run] of runs.entries()) {
    for (const { query, cited } of run.snapshots) {
      if (!query) continue
      // Preserve first-seen order even if only a sourceless engine answered.
      let state = queries.get(query)
      if (!state) {
        state = { lastMeasured: -1, streak: 0 }
        queries.set(query, state)
      }
      if (cited === null) continue

      // Count a run once. Any citation wins, regardless of provider order.
      if (cited === true) state.streak = 0
      else if (state.lastMeasured !== index) {
        state.streak = state.lastMeasured === index - 1 ? state.streak + 1 : 1
      }
      state.lastMeasured = index
    }
  }

  const result: PersistentGap[] = []
  for (const [query, state] of queries) {
    const streak = state.lastMeasured === runs.length - 1 ? state.streak : 0
    if (streak >= threshold) {
      result.push({ query, streak, threshold })
    }
  }
  return result
}

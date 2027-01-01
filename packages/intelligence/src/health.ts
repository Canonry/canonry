import type { RunData, HealthScore, HealthTrend } from './types.js'

interface PairContribution {
  cited: number
  citationNotMeasured: number
  excludedNoRetrieval: number
  mentioned: number
}

function pairContribution(
  cited: boolean | null, mentioned: boolean | null | undefined, searchSkipped: boolean | undefined,
): PairContribution {
  return {
    cited: searchSkipped !== true && cited === true ? 1 : 0,
    citationNotMeasured: searchSkipped !== true && cited === null ? 1 : 0,
    excludedNoRetrieval: searchSkipped === true ? 1 : 0,
    mentioned: searchSkipped !== true && mentioned === true ? 1 : 0,
  }
}

/**
 * Citation and mention health for one run, per (query × provider) pair.
 *
 * A pair answered without a web search counts in the total and in
 * `excludedNoRetrieval`, and enters neither rate. Of the rest, the two signals
 * never share a denominator. Mention is over every pair. Citation is over the
 * pairs whose sources were checked: a pair whose engine returns no sources
 * (`cited === null`) is counted in `citationNotMeasured` and left out of every
 * cited rate. A rate with no eligible pair is null.
 */
export function computeHealth(run: RunData): HealthScore {
  const providerStats = new Map<string, { cited: number; mentioned: number; total: number; citationNotMeasured: number; excludedNoRetrieval: number }>()

  let totalPairs = 0
  let citedPairs = 0
  let citationNotMeasuredPairs = 0
  let excludedNoRetrievalPairs = 0
  let mentionedPairs = 0

  for (const snap of run.snapshots) {
    const pair = pairContribution(snap.cited, snap.answerMentioned, snap.searchSkipped)
    const stats = providerStats.get(snap.provider) ?? { cited: 0, mentioned: 0, total: 0, citationNotMeasured: 0, excludedNoRetrieval: 0 }
    stats.total++
    stats.cited += pair.cited
    stats.citationNotMeasured += pair.citationNotMeasured
    stats.excludedNoRetrieval += pair.excludedNoRetrieval
    stats.mentioned += pair.mentioned
    providerStats.set(snap.provider, stats)
  }

  const providerBreakdown = Object.create(null) as HealthScore['providerBreakdown']
  for (const [provider, stats] of providerStats) {
    totalPairs += stats.total
    citedPairs += stats.cited
    citationNotMeasuredPairs += stats.citationNotMeasured
    excludedNoRetrievalPairs += stats.excludedNoRetrieval
    mentionedPairs += stats.mentioned
    providerBreakdown[provider] = {
      citedRate: rateOver(stats.cited, stats.total - stats.citationNotMeasured - stats.excludedNoRetrieval),
      mentionRate: rateOver(stats.mentioned, stats.total - stats.excludedNoRetrieval),
      cited: stats.cited,
      mentioned: stats.mentioned,
      total: stats.total,
      citationNotMeasured: stats.citationNotMeasured,
      excludedNoRetrieval: stats.excludedNoRetrieval,
    }
  }

  return {
    // No pairs at all stays 0, as before; pairs none of which is eligible is null.
    overallCitedRate: totalPairs === 0 ? 0 : rateOver(citedPairs, totalPairs - citationNotMeasuredPairs - excludedNoRetrievalPairs),
    overallMentionRate: totalPairs === 0 ? 0 : rateOver(mentionedPairs, totalPairs - excludedNoRetrievalPairs),
    totalPairs,
    citedPairs,
    citationNotMeasuredPairs,
    excludedNoRetrievalPairs,
    mentionedPairs,
    // Drizzle inspects the prototype of JSON columns. Spread defines own
    // properties even for provider names like "__proto__".
    providerBreakdown: { ...providerBreakdown },
  }
}

function rateOver(count: number, eligible: number): number | null {
  return eligible > 0 ? count / eligible : null
}

export function computeHealthTrend(runs: RunData[]): HealthTrend {
  if (runs.length === 0) {
    return { current: 0, previous: 0, delta: 0 }
  }

  const current = computeHealth(runs[runs.length - 1]!).overallCitedRate

  if (runs.length === 1) {
    return { current, previous: 0, delta: current }
  }

  const previous = computeHealth(runs[runs.length - 2]!).overallCitedRate

  return {
    current,
    previous,
    // A movement needs a measured rate on both sides.
    delta: current === null || previous === null ? null : current - previous,
  }
}

import { oneSnapshotPerKey, queryProviderKey, snapshotKey } from './snapshot-key.js'
import { detectCitationChanges } from './citation-changes.js'
import { detectPersistentGaps, PERSISTENT_GAP_THRESHOLD } from './persistent-gaps.js'
import { detectCompetitorGains, detectCompetitorLosses } from './competitor-changes.js'
import { computeHealth, computeHealthTrend } from './health.js'
import { analyzeCause } from './causes.js'
import { generateInsights } from './insights.js'
import { lastKnownRun, lastMeasuredBaseline, withoutSkippedSearches } from './last-measured.js'
import type { RunData, AnalysisResult, CauseAnalysis, Regression, Snapshot } from './types.js'

export interface AnalyzeRunsOptions {
  /** Tracked competitor domains for the project. Empty = competitor signals skipped. */
  trackedCompetitors?: readonly string[]
  /**
   * Optional run history (oldest → newest, including the current run).
   * Required for persistent-gap detection. When omitted or shorter than the
   * gap threshold, persistent-gap is skipped. Its runs also supply the last
   * measured answer when `previousRun` skipped the search.
   */
  history?: RunData[]
  /**
   * Runs before `history` (oldest → newest) holding the last measured answer
   * of a pair no run in `history` measured. Read as a baseline only.
   */
  olderRuns?: readonly RunData[]
  /** Override the persistent-gap streak threshold. Default = 3. */
  persistentGapThreshold?: number
}

export function analyzeRuns(
  storedCurrent: RunData,
  storedPrevious: RunData,
  opts: AnalyzeRunsOptions = {},
): AnalysisResult {
  const trackedCompetitors = opts.trackedCompetitors ?? []
  const storedHistory = opts.history ?? []
  const persistentGapThreshold = opts.persistentGapThreshold ?? PERSISTENT_GAP_THRESHOLD

  // Health counts skipped searches itself. Every detector reads them as not
  // measured, and compares each pair with its last measured answer.
  const currentRun = withoutSkippedSearches(storedCurrent)
  const previousRun = withoutSkippedSearches(storedPrevious)
  const history = storedHistory.map(withoutSkippedSearches)
  const priorRuns = [...(opts.olderRuns ?? []).map(withoutSkippedSearches), ...history]
    .filter(run => run.runId !== currentRun.runId)
  const baseline = previousRun.runId === currentRun.runId
    ? currentRun
    : lastMeasuredBaseline(previousRun, priorRuns)

  const { regressions: losses, gains, firstCitations, providerPickups } = detectCitationChanges(currentRun, baseline)
  // A market that skipped its search may still cite the project, so the pair
  // is not lost until that market is measured.
  const skipped = new Set(oneSnapshotPerKey(storedCurrent.snapshots).filter(snap => snap.searchSkipped).map(snapshotKey))
  const unresolved = new Set(baseline.snapshots
    .filter(snap => snap.cited === true && skipped.has(snapshotKey(snap)))
    .map(queryProviderKey))
  const regressions = losses.filter(loss => !unresolved.has(queryProviderKey(loss)))
  const competitorGains = detectCompetitorGains(currentRun, baseline, { trackedCompetitors })
  const competitorLosses = detectCompetitorLosses(lastKnownRun(currentRun, baseline), baseline, { trackedCompetitors })
  const persistentGaps = history.length >= persistentGapThreshold
    ? detectPersistentGaps(history, persistentGapThreshold)
    : []

  const health = computeHealth(storedCurrent)
  const trend = history.length > 0 ? computeHealthTrend(storedHistory) : undefined

  const causes = new Map<string, CauseAnalysis>()
  if (regressions.length > 0) {
    // Collect all sibling answers in source order for each regression.
    // analyzeCause still decides which evidence wins across locations.
    const evidence = new Map<string, { regression: Regression; snapshots: Snapshot[] }>()
    for (const regression of regressions) {
      evidence.set(queryProviderKey(regression), { regression, snapshots: [] })
    }
    for (const snap of currentRun.snapshots) {
      evidence.get(queryProviderKey(snap))?.snapshots.push(snap)
    }
    for (const [key, { regression, snapshots }] of evidence) {
      causes.set(key, analyzeCause(regression, snapshots))
    }
  }

  const insights = generateInsights({
    regressions,
    gains,
    firstCitations,
    providerPickups,
    persistentGaps,
    competitorGains,
    competitorLosses,
    health,
    causes,
  })

  return {
    regressions,
    gains,
    firstCitations,
    providerPickups,
    persistentGaps,
    competitorGains,
    competitorLosses,
    health,
    trend,
    insights,
  }
}

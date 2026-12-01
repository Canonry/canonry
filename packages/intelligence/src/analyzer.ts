import { detectRegressions } from './regressions.js'
import { detectGains } from './gains.js'
import { detectFirstCitations } from './first-citations.js'
import { detectProviderPickups } from './provider-pickups.js'
import { detectPersistentGaps, PERSISTENT_GAP_THRESHOLD } from './persistent-gaps.js'
import { detectCompetitorGains, detectCompetitorLosses } from './competitor-changes.js'
import { computeHealth, computeHealthTrend } from './health.js'
import { analyzeCause } from './causes.js'
import { generateInsights } from './insights.js'
import { selectEligibleBaselineRun } from './observation-coverage.js'
import type { RunData, AnalysisResult, CauseAnalysis } from './types.js'

export interface AnalyzeRunsOptions {
  /** Tracked competitor domains for the project. Empty = competitor signals skipped. */
  trackedCompetitors?: readonly string[]
  /**
   * Optional run history (oldest → newest, including the current run).
   * Required for persistent-gap detection and used to look past skipped
   * searches to each `(query, provider, location)` pair's last eligible
   * observation when `previousRun` is not already a synthesized baseline.
   */
  history?: RunData[]
  /** Override the persistent-gap streak threshold. Default = 3. */
  persistentGapThreshold?: number
}

export function analyzeRuns(
  currentRun: RunData,
  previousRun: RunData,
  opts: AnalyzeRunsOptions = {},
): AnalysisResult {
  const trackedCompetitors = opts.trackedCompetitors ?? []
  const history = opts.history ?? []
  const persistentGapThreshold = opts.persistentGapThreshold ?? PERSISTENT_GAP_THRESHOLD

  const priorHistory = history.filter(run => run.runId !== currentRun.runId)
  const hasPreselectedBaseline = previousRun.snapshots.some(snap => snap.runId !== undefined)
  const baselineRun = previousRun.runId !== currentRun.runId && priorHistory.length > 0 && !hasPreselectedBaseline
    ? (selectEligibleBaselineRun(currentRun, priorHistory) ?? previousRun)
    : previousRun

  const regressions = detectRegressions(currentRun, baselineRun)
  const gains = detectGains(currentRun, baselineRun)
  const firstCitations = detectFirstCitations(currentRun, baselineRun)
  const providerPickups = detectProviderPickups(currentRun, baselineRun)
  const competitorGains = detectCompetitorGains(currentRun, baselineRun, { trackedCompetitors })
  const competitorLosses = detectCompetitorLosses(currentRun, baselineRun, { trackedCompetitors })
  const persistentGaps = history.length >= persistentGapThreshold
    ? detectPersistentGaps(history, persistentGapThreshold)
    : []

  const health = computeHealth(currentRun)
  const trend = history.length > 0 ? computeHealthTrend(history) : undefined

  const causes = new Map<string, CauseAnalysis>()
  for (const reg of regressions) {
    const cause = analyzeCause(reg, currentRun.snapshots)
    causes.set(`${reg.query}:${reg.provider}`, cause)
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

import { eq } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { discoverySessions, runs } from '@canonry/canonry-db'
import {
  OutcomeReasonCodes,
  OutcomeStatuses,
  OutcomeSurfaces,
  OutcomeTriggers,
  RunKinds,
  RunStatuses,
  RunTriggers,
  type DiscoveryCompetitorMapEntry,
  type FeatureCompletedProperties,
  type RunCompletionOrigin,
  type RunKind,
  describeError,
} from '@canonry/canonry-contracts'
import { isScopedRun, measurementRunCompleteness } from '@canonry/canonry-api-routes'
import type { Notifier } from './notifier.js'
import type { IntelligenceService } from './intelligence-service.js'
import type { AnalysisResult, Insight } from '@canonry/canonry-intelligence'
import { createLogger } from './logger.js'
import { outcomeFailure, startOutcomeTimer, trackFeatureCompleted } from './outcome-telemetry.js'

const log = createLogger('RunCoordinator')

type InsightsOutcome = Pick<FeatureCompletedProperties, 'status' | 'reasonCode' | 'errorName' | 'counts' | 'durationBucket'>

/** One `insights.generate` outcome, triggered the way the analyzed run was. */
function reportInsightsGenerated(runTrigger: string | undefined, outcome: InsightsOutcome): void {
  trackFeatureCompleted({
    feature: 'insights',
    operation: 'generate',
    ...(runTrigger === RunTriggers.scheduled
      ? { trigger: OutcomeTriggers.scheduled, surface: OutcomeSurfaces.system }
      : { trigger: OutcomeTriggers.manual }),
    ...outcome,
  })
}

/**
 * Notifies the built-in Aero agent that a run just completed.
 *
 * Implementation lives in `server.ts` and wires through `SessionRegistry`.
 * Invoked after intelligence + notifier have finished so the registry's
 * payload can cite the computed insight count. Returns Promise<void>;
 * failures MUST be handled internally (logged, never thrown) so one
 * subscriber can't starve the others.
 *
 * The `kind`-tagged union lets `server.ts` build a payload that fits the
 * run type: visibility runs cite insight counts; `aeo-discover-probe` runs
 * cite bucket counts, the seed provider, and the discovery session ID so
 * Aero can pull the per-query breakdown without a follow-up tool call.
 */
export type OnAeroEvent = (ctx: AeroEventContext) => Promise<void>

export type AeroEventContext =
  | {
      kind: typeof RunKinds['aeo-discover-probe']
      runId: string
      projectId: string
      sessionId: string
      seedProvider: string | null
      buckets: { cited: number; aspirational: number; 'wasted-surface': number }
      probeCount: number
      topCompetitors: DiscoveryCompetitorMapEntry[]
      status: 'completed' | 'failed'
      error: string | null
    }
  | {
      kind: Exclude<RunKind, typeof RunKinds['aeo-discover-probe']>
      runId: string
      projectId: string
      insightCount: number
      criticalOrHigh: number
    }

interface RunCompletionPolicy {
  probe: boolean
  recordAnswers: boolean
  wakeSentiment: boolean
}

/** Scope and plan completeness further restrict derived work, never evidence. */
function runCompletionPolicy(kind: RunKind, trigger: string | undefined, status: string | undefined): RunCompletionPolicy {
  const probe = trigger === RunTriggers.probe
  const answers = !probe && kind === RunKinds['answer-visibility']
  return {
    probe,
    recordAnswers: answers && (status === RunStatuses.completed || status === RunStatuses.partial),
    wakeSentiment: answers && status === RunStatuses.completed,
  }
}

/**
 * Post-run orchestrator that dispatches to multiple subscribers with
 * failure isolation. One subscriber failing must not starve the others.
 */
export class RunCoordinator {
  /** Host wakeup only; durable completion receipts remain the delivery authority. */
  onSentimentCompleted?: (runId: string, projectId: string) => Promise<void>
  /**
   * Host hook after a non-probe answer-visibility run finishes `completed` or
   * `partial`: the run stored new answers, so answer-derived competitor
   * aliases may have new evidence. The local server schedules a detection pass
   * off the completion path (`createCompetitorAutoAliasRunner`). Failures are
   * logged and never reach the other subscribers.
   */
  onAnswersRecorded?: (runId: string, projectId: string) => void | Promise<void>
  constructor(
    private db: DatabaseClient,
    private notifier: Notifier,
    private intelligenceService: IntelligenceService,
    private onInsightsGenerated?: (runId: string, projectId: string, result: AnalysisResult) => Promise<void>,
    private onAeroEvent?: OnAeroEvent,
  ) {}

  async onRunCompleted(runId: string, projectId: string, opts?: { origin?: RunCompletionOrigin }): Promise<void> {
    const runRow = this.db.select().from(runs).where(eq(runs.id, runId)).get()
    const kind = (runRow?.kind ?? RunKinds['answer-visibility']) as RunKind

    // Probe runs are operator/agent test runs — they write snapshots so the
    // operator can inspect what the provider returned, but they must not
    // displace real data: no intelligence analysis, no notifier webhooks,
    // no Aero wake-up. Skip the entire post-run pipeline. The dashboard +
    // analytics endpoints filter trigger='probe' separately so the snapshots
    // never feed aggregations either.
    const policy = runCompletionPolicy(kind, runRow?.trigger, runRow?.status)
    if (policy.probe) {
      log.info('probe.skip-side-effects', { runId, projectId, kind })
      return
    }

    // Answer evidence, not a conclusion about the run: a partial run or an
    // incomplete plan run still stored real answers, so this runs before the
    // completeness gate below.
    if (policy.recordAnswers && this.onAnswersRecorded) {
      try { await this.onAnswersRecorded(runId, projectId) }
      catch (err) { log.error('answers-recorded.failed', { runId, projectId, error: describeError(err) }) }
    }

    // A spot check (a list of queries, or a slice of a plan) measured a few
    // queries on purpose. Its answers are real, so the evidence hook above
    // ran and `run.completed` still goes out, but nothing is derived from it:
    // insights, a health row, sentiment work or an Aero wake-up would each
    // describe a 2-query check as though it were the project.
    if (kind === RunKinds['answer-visibility'] && runRow && isScopedRun(runRow)) {
      log.info('spot-check.skip-derived', { runId, projectId })
      try {
        await this.notifier.onRunCompleted(runId, projectId)
      } catch (err) {
        log.error('notifier.failed', { runId, error: describeError(err) })
      }
      return
    }

    // A plan run that did not fill every slot its manifest promised has not
    // measured the plan. Deriving insights from it, or waking Aero with it,
    // would state a conclusion about questions nobody answered — the same
    // partial-denominator error the report refuses to make. The operator still
    // gets the notification, carrying the partial status the run really has.
    const completeness = measurementRunCompleteness(this.db, runId)
    if (completeness.planned && !completeness.complete) {
      log.info('measurement.incomplete-skip-derived', {
        runId,
        projectId,
        executed: completeness.executed,
        expected: completeness.expected,
      })
      try {
        await this.notifier.onRunCompleted(runId, projectId)
      } catch (err) {
        log.error('notifier.failed', { runId, error: describeError(err) })
      }
      return
    }

    if (policy.wakeSentiment && this.onSentimentCompleted) {
      try { await this.onSentimentCompleted(runId, projectId) }
      catch { log.error('sentiment.wakeup-failed', { runId, projectId }) }
    }

    let insightCount = 0
    let criticalOrHigh = 0

    // 1. Intelligence — only meaningful for answer-visibility runs that have
    //    query_snapshots to analyse. Discovery and integration-sync runs are
    //    skipped here: discovery writes its own insight directly from the
    //    job handler, and integration syncs don't produce visibility data.
    if (kind === RunKinds['answer-visibility']) {
      const elapsed = startOutcomeTimer()
      let insightsOutcome: InsightsOutcome
      try {
        const result = this.intelligenceService.analyzeAndPersist(runId, projectId)
        // No result: the run is not one analysis reads (failed, or nothing measured).
        insightsOutcome = result
          ? { status: OutcomeStatuses.succeeded, counts: { insights: result.insights.length }, durationBucket: elapsed() }
          : { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA, durationBucket: elapsed() }
        if (result) {
          insightCount = result.insights.length
          criticalOrHigh = result.insights.filter(
            i => i.severity === 'critical' || i.severity === 'high',
          ).length

          if (this.onInsightsGenerated && criticalOrHigh > 0) {
            try {
              await this.onInsightsGenerated(runId, projectId, result)
            } catch (err) {
              log.error('insight-webhook.failed', { runId, error: describeError(err) })
            }
          }
        }
      } catch (err) {
        log.error('intelligence.failed', { runId, error: describeError(err) })
        insightsOutcome = { status: OutcomeStatuses.failed, ...outcomeFailure(err), durationBucket: elapsed() }
      }
      reportInsightsGenerated(runRow?.trigger, insightsOutcome)
    } else if (kind === RunKinds['gbp-sync']) {
      // GBP sync runs produce location-scoped local-AEO insights (lodging gaps,
      // missing direct-booking CTAs, metric/keyword drops). The notifier + Aero
      // steps below pick them up from the DB the same way they do visibility
      // insights — no extra wiring once they're persisted.
      const elapsed = startOutcomeTimer()
      let insightsOutcome: InsightsOutcome
      try {
        const gbpInsights = this.intelligenceService.analyzeAndPersistGbp(runId, projectId)
        insightsOutcome = { status: OutcomeStatuses.succeeded, counts: { insights: gbpInsights.length }, durationBucket: elapsed() }
        insightCount = gbpInsights.length
        criticalOrHigh = gbpInsights.filter(
          i => i.severity === 'critical' || i.severity === 'high',
        ).length

        if (this.onInsightsGenerated && criticalOrHigh > 0) {
          try {
            await this.onInsightsGenerated(runId, projectId, analysisResultFromInsights(gbpInsights))
          } catch (err) {
            log.error('gbp-insight-webhook.failed', { runId, error: describeError(err) })
          }
        }
      } catch (err) {
        log.error('gbp-intelligence.failed', { runId, error: describeError(err) })
        insightsOutcome = { status: OutcomeStatuses.failed, ...outcomeFailure(err), durationBucket: elapsed() }
      }
      reportInsightsGenerated(runRow?.trigger, insightsOutcome)

      // Negative-review and rating-drop webhooks the sync queued. Separate
      // from the insights above so one failing cannot swallow the other.
      try {
        await this.notifier.dispatchReviewAlerts(projectId)
      } catch (err) {
        log.error('review-webhook.failed', { runId, error: describeError(err) })
      }
    }

    // 2. Notifications — may short-circuit if no webhooks configured, catches its own errors
    try {
      // Only a fill names an origin; a sweep keeps its exact call shape.
      await (opts ? this.notifier.onRunCompleted(runId, projectId, opts) : this.notifier.onRunCompleted(runId, projectId))
    } catch (err) {
      log.error('notifier.failed', { runId, error: describeError(err) })
    }
    if (kind === RunKinds['site-audit']) {
      try {
        await this.notifier.onSiteAuditCompleted(runId, projectId)
      } catch (err) {
        log.error('site-health-webhook.failed', { runId, error: describeError(err) })
      }
    }

    // 3. Aero — enqueue + drain so the built-in agent wakes up unprompted.
    if (this.onAeroEvent) {
      try {
        const ctx: AeroEventContext = kind === RunKinds['aeo-discover-probe']
          ? this.buildDiscoveryAeroContext(runId, projectId, runRow?.status === 'failed' ? 'failed' : 'completed', runRow?.error ?? null)
          : {
              kind: kind as Exclude<RunKind, typeof RunKinds['aeo-discover-probe']>,
              runId,
              projectId,
              insightCount,
              criticalOrHigh,
            }
        await this.onAeroEvent(ctx)
      } catch (err) {
        log.error('aero.failed', { runId, error: describeError(err) })
      }
    }
  }

  /**
   * Pull the discovery session that owns this run and project a payload Aero
   * can act on: bucket counts, top competitors, the seed provider, and the
   * session ID it can pass to `canonry_discover_session_get` for the per-query
   * breakdown. Looked up by `runId` (the POST handler populates
   * `discovery_sessions.runId` in the same transaction that creates the run)
   * so two concurrent discovery sessions on the same project don't get
   * cross-wired. Falls back to a zero payload when the session row is missing
   * so the Aero queue is never starved of a follow-up.
   */
  private buildDiscoveryAeroContext(
    runId: string,
    projectId: string,
    status: 'completed' | 'failed',
    error: string | null,
  ): AeroEventContext {
    const session = this.db
      .select()
      .from(discoverySessions)
      .where(eq(discoverySessions.runId, runId))
      .get()

    const competitorMap = session ? session.competitorMap : []

    return {
      kind: RunKinds['aeo-discover-probe'],
      runId,
      projectId,
      sessionId: session?.id ?? '',
      seedProvider: session?.seedProvider ?? null,
      buckets: {
        cited: session?.citedCount ?? 0,
        aspirational: session?.aspirationalCount ?? 0,
        'wasted-surface': session?.wastedCount ?? 0,
      },
      probeCount: session?.probeCount ?? 0,
      topCompetitors: competitorMap.slice(0, 5),
      status,
      error,
    }
  }
}

function analysisResultFromInsights(insights: Insight[]): AnalysisResult {
  return {
    regressions: [],
    gains: [],
    firstCitations: [],
    providerPickups: [],
    persistentGaps: [],
    competitorGains: [],
    competitorLosses: [],
    health: {
      overallCitedRate: 0,
      overallMentionRate: 0,
      totalPairs: 0,
      citedPairs: 0,
      citationNotMeasuredPairs: 0,
      excludedNoRetrievalPairs: 0,
      mentionedPairs: 0,
      providerBreakdown: {},
    },
    insights,
  }
}

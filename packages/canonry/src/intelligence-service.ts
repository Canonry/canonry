import { eq, desc, asc, and, ne, or, inArray, notInArray, gte, lte, isNull, sql, exists } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { competitors, groupRunsByCreatedAt, gscSearchData, healthSnapshots, insights, projects, queries, querySnapshots, runs, gbpLocations, gbpDailyMetrics, gbpKeywordMonthly, gbpPlaceActions, gbpLodgingSnapshots, gbpPlaceDetails, parseJsonColumn } from '@canonry/canonry-db'
import { analyzeRuns, analyzeGbp, classifyRegressionSeverity, compileCompetitiveSignalResolver, isCitationObservationEligible, selectEligibleBaselineRun, snapshotKey, PERSISTENT_GAP_THRESHOLD, GBP_INSIGHT_PROVIDER } from '@canonry/canonry-intelligence'
import type { RunData, Snapshot, AnalysisResult, Insight, GbpLocationSignals, GbpKeywordPoint } from '@canonry/canonry-intelligence'
import { extractPlaceAmenities, type PlaceDetails } from '@canonry/canonry-integration-google-places'
import {
  buildGbpSummary,
  competitorIdentityColumns,
  mergeGscQueryTotalsWithFallback,
  notScopedRun,
  readGscQueryDailyRows,
  readLatestGscDataDate,
} from '@canonry/canonry-api-routes'
import { CitationStates, RetrievalStatuses, RunKinds, RunStatuses, RunTriggers, effectiveDomains, isCitationStateMeasured, readCitationState, type CompetitorIdentityInput } from '@canonry/canonry-contracts'
import crypto from 'node:crypto'
import { createLogger } from './logger.js'
import { pickProjectCitedDomain } from './citation-utils.js'

const RECURRENCE_LOOKBACK_RUNS = 5
/** Number of recent runs to load for persistent-gap detection. Must be >= PERSISTENT_GAP_THRESHOLD. */
export const HISTORY_WINDOW_RUNS = Math.max(PERSISTENT_GAP_THRESHOLD, 5)

const log = createLogger('IntelligenceService')

/**
 * A run's position in its project's chronology. `finishedAt` is set on every
 * terminal run, but the rest of this file reads it as `finishedAt ?? createdAt`
 * — matching that in SQL keeps a row with a null `finishedAt` inside the window
 * instead of silently dropping it (`NULL <= x` is NULL, not true).
 */
const runChronologyKey = sql`coalesce(${runs.finishedAt}, ${runs.createdAt})`

/**
 * What makes a run analyzable by the intelligence engine. Shared by the
 * by-id lookup and the history window so the two CANNOT drift — they did,
 * and the window's missing kind filter is what let a `ga-sync` become some
 * sweep's citation baseline. A new predicate belongs here, not at one call
 * site.
 */
function analyzableRunPredicates(projectId: string) {
  return [
    eq(runs.projectId, projectId),
    // Only this kind writes query_snapshots.
    eq(runs.kind, RunKinds['answer-visibility']),
    or(eq(runs.status, RunStatuses.completed), eq(runs.status, RunStatuses.partial)),
    // Defensive: RunCoordinator already skips probes before analyzeAndPersist
    // is called, but a future call site invoking it directly for a probe must
    // still not pollute the intelligence window.
    ne(runs.trigger, RunTriggers.probe),
    // A spot check measured a few queries on purpose. Analyzed, it writes
    // insights and a health row about its slice; as a baseline it hides every
    // other query's change from the next sweep; as a history entry it adds a
    // run to the streaks of the queries it asked.
    notScopedRun(),
  ]
}

function readStoredGroundingSources(rawResponse: string | null): Array<{ uri: string }> {
  const parsed = parseJsonColumn<Record<string, unknown>>(rawResponse, {})
  const sources = parsed.groundingSources
  if (!Array.isArray(sources)) return []
  return sources.flatMap(source => {
    if (!source || typeof source !== 'object') return []
    const uri = (source as { uri?: unknown }).uri
    return typeof uri === 'string' ? [{ uri }] : []
  })
}

/**
 * The two mutually-exclusive lodging insights (`gbp-lodging-gap` and its
 * evidence-backed `gbp-listing-discrepancy` upgrade) share ONE slot per
 * location, so the discrepancy supersedes the plain gap instead of coexisting.
 * Every other GBP insight type is its own slot.
 */
function gbpInsightSlot(typeOrSlot: string): string {
  return typeOrSlot === 'gbp-lodging-gap' || typeOrSlot === 'gbp-listing-discrepancy'
    ? 'lodging'
    : typeOrSlot
}

/** Stable, run-independent GBP insight id: `${projectId}::gbp::${location}::${slot}`. */
function gbpInsightId(projectId: string, locationName: string, type: string): string {
  return `${projectId}::gbp::${locationName}::${gbpInsightSlot(type)}`
}

/**
 * Decode a GBP insight id into `{ location, slot }`. Location + slot are always
 * the last two `::`-segments, so this also matches the legacy
 * `${runId}::gbp::${location}::${type}` scheme — letting the dedup replace stale
 * rows and preserve dismissals written before this fix shipped.
 */
function parseGbpInsightId(id: string): { location: string; slot: string } | null {
  const parts = id.split('::')
  if (parts.length !== 4 || parts[1] !== 'gbp') return null
  return { location: parts[2]!, slot: gbpInsightSlot(parts[3]!) }
}

/**
 * Severity is a statement about the regression being reported, so its demand
 * signal covers the same recent span the reader is looking at rather than the
 * project's whole history. Anchored on the newest day GSC has published, since
 * Google finalises a day two to three days late.
 */
const SEVERITY_GSC_WINDOW_DAYS = 30

function severityGscWindow(endDate: string): { startDate: string, endDate: string } {
  const end = new Date(`${endDate}T00:00:00Z`)
  end.setUTCDate(end.getUTCDate() - (SEVERITY_GSC_WINDOW_DAYS - 1))
  return { startDate: end.toISOString().slice(0, 10), endDate }
}

export class IntelligenceService {
  constructor(private db: DatabaseClient) {}

  /**
   * Analyze a completed run and persist insights + health snapshot.
   * Idempotent: deletes prior results for the same runId before inserting.
   * Returns the analysis result for the coordinator to inspect (e.g. for webhook dispatch).
   */
  analyzeAndPersist(runId: string, projectId: string): AnalysisResult | null {
    // 1. Resolve the run being analyzed, BY ID, under the same eligibility
    //    predicates the history window uses. It used to be found inside that
    //    window instead, which silently made "is this run analyzable?" depend
    //    on "is it one of the 5 most recent rows?" — two different questions.
    //    A sweep fans out to one run per configured location, so a project
    //    with 6+ locations puts more than HISTORY_WINDOW_RUNS sibling rows
    //    ahead of the arms that finished first, and those arms were refused
    //    outright: no insights AND no health snapshot, so they disappeared
    //    from the dashboard rather than reading as flat.
    const currentRunRecord = this.db
      .select()
      .from(runs)
      .where(and(eq(runs.id, runId), ...analyzableRunPredicates(projectId)))
      .get()

    if (!currentRunRecord) {
      log.info('intelligence.skip', { runId, reason: 'run not eligible for analysis' })
      return null
    }

    const currentLocation = currentRunRecord.location ?? null

    // 2. The run's own history window: the most recent MEASURED sweeps AT ITS
    //    LOCATION, ending at this run.
    //
    //    All three scoping predicates are in the WHERE, not applied to a
    //    LIMITed page, and that placement is the whole point. `HISTORY_WINDOW_RUNS`
    //    rows of any kind, at any location, that measured nothing is not the
    //    same window as `HISTORY_WINDOW_RUNS` real sweeps here:
    //
    //    - KIND. Only answer-visibility runs write query_snapshots. Every
    //      other kind (ga-sync, traffic-sync, site-audit, …) writes none, so
    //      one winning the "previous run" slot hands every detector an empty
    //      baseline — each cited query reads as a brand-new first citation,
    //      each cited pair as a gain, and each real regression silently
    //      disappears because there is no prior citation to lose. It got
    //      WORSE the better an instance was configured: with daily syncs and
    //      weekly sweeps the row before a sweep is almost always a sync.
    //    - LOCATION. This used to be a filter applied to the LIMITed page,
    //      so a fan-out sweep's siblings ate the budget, and the arithmetic
    //      is brutal: at 3 locations a 5-row page holds under 2 sweeps per
    //      location, so the baseline vanished and ALL transition detection
    //      went dead. A post-LIMIT filter reads as though the scoping is
    //      handled, which is exactly why nobody saw it.
    //    - MEASUREMENT. A run with no query_snapshots is not a comparison
    //      point: as a baseline it manufactures false first-citations and
    //      gains (nothing was ever cited), and as a history entry it truncates
    //      every persistent-gap streak, since `detectPersistentGaps` breaks on
    //      any run missing the query. The kind filter already drops sync/audit
    //      runs, but an answer-visibility sweep can still land here having
    //      measured nothing (a completed run with no tracked queries at sweep
    //      time). Dropping those AFTER the LIMIT is the same trap as LOCATION —
    //      enough empty rows push the last real sweep out of the window — so
    //      the `exists(...)` keeps the page to runs that actually wrote rows.
    //
    //    Ordering stays finishedAt-then-createdAt so chronology is defined
    //    even when fan-out siblings share a wall-clock createdAt.
    const recentRuns = this.db
      .select()
      .from(runs)
      .where(
        and(
          ...analyzableRunPredicates(projectId),
          currentLocation === null ? isNull(runs.location) : eq(runs.location, currentLocation),
          // Never look forward. The window is this run's own past, so
          // re-analyzing a historical run compares it against its true
          // predecessor rather than against sweeps that came after it.
          lte(runChronologyKey, currentRunRecord.finishedAt ?? currentRunRecord.createdAt),
          // MEASUREMENT: only runs that actually wrote snapshots — see above.
          // Index seek on idx_snapshots_run, short-circuited on the first row.
          exists(
            this.db
              .select({ one: sql`1` })
              .from(querySnapshots)
              .where(eq(querySnapshots.runId, runs.id)),
          ),
        ),
      )
      .orderBy(desc(runs.finishedAt), desc(runs.createdAt))
      .limit(HISTORY_WINDOW_RUNS)
      .all()

    const trackedCompetitors = this.loadTrackedCompetitors(projectId)
    const trackedCompetitorDomains = trackedCompetitors.map(competitor => competitor.domain)

    // 3. Build RunData for the current run
    const currentRun = this.buildRunData(
      runId,
      projectId,
      currentRunRecord.finishedAt ?? currentRunRecord.createdAt,
      currentRunRecord.location ?? null,
      trackedCompetitors,
    )

    if (currentRun.snapshots.length === 0) {
      log.info('intelligence.skip', { runId, reason: 'no snapshots' })
      return null
    }

    // 4. Build RunData for the history window (oldest → newest, ending at
    //    current). Kind, location, and measurement scoping all happened in SQL
    //    above, so the LIMITed page already IS the window: the N most recent
    //    measured sweeps at this location, current run included.
    const orderedRecent = [...recentRuns].reverse()
    const currentIdx = orderedRecent.findIndex(r => r.id === runId)
    const priorHistory = currentIdx > 0
      ? orderedRecent
        .slice(0, currentIdx)
        .map(r => this.buildRunData(
          r.id,
          projectId,
          r.finishedAt ?? r.createdAt,
          r.location ?? null,
          trackedCompetitors,
        ))
      : []

    const history = currentIdx >= 0 ? [...priorHistory, currentRun] : []

    // 5. Run analysis — skip transition detection on first run (no baseline to compare)
    if (priorHistory.length === 0) {
      const result = analyzeRuns(currentRun, currentRun, { trackedCompetitors: trackedCompetitorDomains, history })
      log.info('intelligence.analyzed', {
        runId,
        regressions: 0,
        gains: 0,
        citedRate: result.health.overallCitedRate,
        insights: 0,
      })
      // Persist only the health snapshot, no transition insights
      this.persistResult(this.emptyAnalysisResult(result), runId, projectId)
      return result
    }

    // Select the last eligible citation observation per (query, provider,
    // location) across prior runs so a skipped search (`not-used`) never hides
    // a subsequent real citation loss or gain (#1161).
    const baselineRun = this.buildEligibleBaselineRun(
      currentRun,
      priorHistory,
      projectId,
      trackedCompetitors,
      orderedRecent.length === HISTORY_WINDOW_RUNS
        ? {
            beforeChronology: orderedRecent[0]!.finishedAt ?? orderedRecent[0]!.createdAt,
            excludeRunIds: orderedRecent.map(r => r.id),
          }
        : undefined,
    )

    const result = analyzeRuns(currentRun, baselineRun, { trackedCompetitors: trackedCompetitorDomains, history })

    log.info('intelligence.analyzed', {
      runId,
      regressions: result.regressions.length,
      gains: result.gains.length,
      firstCitations: result.firstCitations.length,
      providerPickups: result.providerPickups.length,
      persistentGaps: result.persistentGaps.length,
      competitorGains: result.competitorGains.length,
      competitorLosses: result.competitorLosses.length,
      citedRate: result.health.overallCitedRate,
      insights: result.insights.length,
    })

    // 6. Tier severities once, pass tiered insights to persist + return so
    // RunCoordinator / webhook dispatch see the same severities the DB holds.
    const tieredResult = this.tierResult(result, runId, projectId)
    this.persistResult(tieredResult, runId, projectId)

    return tieredResult
  }

  /**
   * Analyze a completed `gbp-sync` run and persist location-scoped GBP insights.
   *
   * Point-in-time (no previous-run comparison): for each SELECTED location it
   * derives signals from the shared GBP summary math (metric week-over-week,
   * Lodging API readable-group state, place-action CTAs) plus the accumulating
   * keyword monthly series (month-over-month keyword drop), then runs the pure
   * `analyzeGbp` analyzer. Persists insights ONLY — no health snapshot, which is
   * an answer-visibility concept. Idempotent per `runId`; dismissals are
   * preserved across re-analysis of the same run by the stable insight id.
   * Returns the persisted insights so the coordinator can count critical/high.
   */
  analyzeAndPersistGbp(runId: string, projectId: string): Insight[] {
    const runRow = this.db
      .select({ createdAt: runs.createdAt, startedAt: runs.startedAt, finishedAt: runs.finishedAt })
      .from(runs)
      .where(eq(runs.id, runId))
      .get()

    if (!runRow) {
      log.info('gbp-intelligence.skip', { runId, reason: 'run not found' })
      this.persistGbpInsights(runId, projectId, [], [])
      return []
    }

    const windowStart = runRow.startedAt ?? runRow.createdAt
    const windowEnd = runRow.finishedAt ?? new Date().toISOString()
    const selected = this.db
      .select()
      .from(gbpLocations)
      .where(and(
        eq(gbpLocations.projectId, projectId),
        eq(gbpLocations.selected, true),
        gte(gbpLocations.syncedAt, windowStart),
        lte(gbpLocations.syncedAt, windowEnd),
      ))
      .all()

    if (selected.length === 0) {
      log.info('gbp-intelligence.skip', { runId, reason: 'no locations synced during run' })
      this.persistGbpInsights(runId, projectId, [], [])
      return []
    }

    const today = new Date().toISOString().slice(0, 10)
    const signals = selected.map((loc) =>
      this.buildGbpLocationSignals(projectId, loc.locationName, loc.displayName, today),
    )
    const drafts = analyzeGbp(signals)

    const now = new Date().toISOString()
    const builtInsights: Insight[] = drafts.map((d) => ({
      // Stable, run-independent id per (project, location, slot) so each sync
      // REPLACES the prior insight for that slot instead of appending a per-run
      // copy. The lodging slot is shared by gbp-lodging-gap and its
      // gbp-listing-discrepancy upgrade, so the latter supersedes the former.
      id: gbpInsightId(projectId, d.locationName, d.type),
      type: d.type,
      severity: d.severity,
      title: d.title,
      query: d.query,
      provider: d.provider,
      recommendation: d.recommendation,
      createdAt: now,
    }))

    this.persistGbpInsights(runId, projectId, builtInsights, signals.map((s) => s.locationName))
    log.info('gbp-intelligence.analyzed', { runId, locations: selected.length, insights: builtInsights.length })
    return builtInsights
  }

  /** Build the per-location signal bundle the GBP analyzer consumes. */
  private buildGbpLocationSignals(
    projectId: string,
    locationName: string,
    displayName: string,
    fallbackDate: string,
  ): GbpLocationSignals {
    const metricRows = this.db
      .select({ metric: gbpDailyMetrics.metric, date: gbpDailyMetrics.date, value: gbpDailyMetrics.value })
      .from(gbpDailyMetrics)
      .where(and(eq(gbpDailyMetrics.projectId, projectId), eq(gbpDailyMetrics.locationName, locationName)))
      .all()
    const placeActionRows = this.db
      .select({ placeActionType: gbpPlaceActions.placeActionType, providerType: gbpPlaceActions.providerType })
      .from(gbpPlaceActions)
      .where(and(eq(gbpPlaceActions.projectId, projectId), eq(gbpPlaceActions.locationName, locationName)))
      .all()
    const lodgingRow = this.db
      .select({ populatedGroupCount: gbpLodgingSnapshots.populatedGroupCount })
      .from(gbpLodgingSnapshots)
      .where(and(eq(gbpLodgingSnapshots.projectId, projectId), eq(gbpLodgingSnapshots.locationName, locationName)))
      .orderBy(desc(gbpLodgingSnapshots.syncedAt))
      .limit(1)
      .get()
    // Owner business description (Business Information v1) — a reliable,
    // owner-readable completeness signal. Missing when empty/whitespace/null.
    const ownerRow = this.db
      .select({ description: gbpLocations.description })
      .from(gbpLocations)
      .where(and(eq(gbpLocations.projectId, projectId), eq(gbpLocations.locationName, locationName)))
      .get()
    const descriptionMissing = !((ownerRow?.description ?? '').trim())
    // Latest Places (New) snapshot → the amenities the public listing asserts,
    // for the GBP-vs-rendered-listing cross-reference (#648). Empty when Places
    // enrichment is off/unconfigured or the location has no snapshot yet.
    const placeRow = this.db
      .select({ attributes: gbpPlaceDetails.attributes })
      .from(gbpPlaceDetails)
      .where(and(eq(gbpPlaceDetails.projectId, projectId), eq(gbpPlaceDetails.locationName, locationName)))
      .orderBy(desc(gbpPlaceDetails.syncedAt))
      .limit(1)
      .get()
    const placesAmenities = placeRow ? extractPlaceAmenities(placeRow.attributes as PlaceDetails) : []

    // buildGbpSummary anchors the recent-vs-prior split to the last COMPLETE
    // day (latest non-zero), so reporting-lag zeros don't fabricate a regression
    // signal — same lag-safe windowing the summary route uses (#658).
    const summary = buildGbpSummary({
      locationName,
      locationCount: 1,
      asOfDate: fallbackDate,
      dailyMetrics: metricRows,
      keywords: [], // keyword coverage is unused here; the trend uses the monthly series below
      placeActions: placeActionRows.map((r) => ({ placeActionType: r.placeActionType, providerType: r.providerType ?? null })),
      lodging: lodgingRow ? [{ locationName, populatedGroupCount: lodgingRow.populatedGroupCount }] : [],
      // The analyzer consumes metric/keyword/place-action/lodging signals, not
      // the profile-completeness scorecard, so it is left empty here.
      locationProfiles: [],
    })

    const trend = this.buildGbpKeywordTrend(projectId, locationName)

    return {
      locationName,
      displayName,
      metricRecent7d: summary.performance.recent7d,
      metricPrior7d: summary.performance.prior7d,
      metricDeltaPct: summary.performance.deltaPct,
      lodgingCapable: summary.lodging.lodgingLocationCount > 0,
      lodgingEmpty: summary.lodging.emptyLodgingCount > 0,
      descriptionMissing,
      placesAmenities,
      placeActionCount: summary.placeActions.total,
      hasDirectMerchantCta: summary.placeActions.hasDirectMerchantCta,
      keywordRecentMonth: trend.recentMonth,
      keywordPriorMonth: trend.priorMonth,
      keywordPoints: trend.points,
    }
  }

  /** Build the month-over-month keyword series for a location from the
   *  accumulating gbp_keyword_monthly table (latest complete month vs prior). */
  private buildGbpKeywordTrend(
    projectId: string,
    locationName: string,
  ): { recentMonth: string | null; priorMonth: string | null; points: GbpKeywordPoint[] } {
    const rows = this.db
      .select({ month: gbpKeywordMonthly.month, keyword: gbpKeywordMonthly.keyword, valueCount: gbpKeywordMonthly.valueCount })
      .from(gbpKeywordMonthly)
      .where(and(eq(gbpKeywordMonthly.projectId, projectId), eq(gbpKeywordMonthly.locationName, locationName)))
      .all()
    if (rows.length === 0) return { recentMonth: null, priorMonth: null, points: [] }

    const months = [...new Set(rows.map((r) => r.month))].sort().reverse()
    const recentMonth = months[0] ?? null
    const priorMonth = months[1] ?? null
    if (!recentMonth || !priorMonth) return { recentMonth, priorMonth: null, points: [] }

    const recentByKeyword = new Map<string, number | null>()
    const priorByKeyword = new Map<string, number | null>()
    for (const r of rows) {
      if (r.month === recentMonth) recentByKeyword.set(r.keyword, r.valueCount)
      else if (r.month === priorMonth) priorByKeyword.set(r.keyword, r.valueCount)
    }
    const points: GbpKeywordPoint[] = []
    for (const [keyword, recent] of recentByKeyword) {
      points.push({ keyword, recent: recent ?? null, prior: priorByKeyword.get(keyword) ?? null })
    }
    return { recentMonth, priorMonth, points }
  }

  /**
   * Persist GBP insights as CURRENT STATE for the locations a sync evaluated.
   * GBP insights are point-in-time profile facts, not run-to-run transitions, so
   * each sync REPLACES the prior insights for the locations it covered — keyed by
   * the run-independent `${projectId}::gbp::${location}::${slot}` id — instead of
   * appending a fresh per-run copy. This collapses run-over-run duplicates,
   * supersedes `gbp-lodging-gap` with `gbp-listing-discrepancy` (shared `lodging`
   * slot), and clears a location's stale insight once its gap is resolved.
   * Dismissals are preserved by (location, slot). Locations NOT covered by this
   * run (e.g. a `--location`-scoped sync) are left untouched.
   */
  private persistGbpInsights(
    runId: string,
    projectId: string,
    gbpInsights: Insight[],
    coveredLocationNames: string[],
  ): void {
    const covered = new Set(coveredLocationNames)

    const existing = this.db
      .select({ id: insights.id, dismissed: insights.dismissed })
      .from(insights)
      .where(and(eq(insights.projectId, projectId), eq(insights.provider, GBP_INSIGHT_PROVIDER)))
      .all()

    // Prior rows for the covered locations are replaced; remember which
    // (location, slot) the operator dismissed so the refreshed row stays dismissed.
    const staleIds: string[] = []
    const dismissedSlots = new Set<string>()
    for (const row of existing) {
      const parsed = parseGbpInsightId(row.id)
      if (!parsed) continue
      if (covered.has(parsed.location)) staleIds.push(row.id)
      if (row.dismissed) dismissedSlots.add(`${parsed.location}::${parsed.slot}`)
    }

    this.db.transaction((tx) => {
      for (const id of staleIds) {
        tx.delete(insights).where(eq(insights.id, id)).run()
      }
      for (const insight of gbpInsights) {
        const parsed = parseGbpInsightId(insight.id)
        const dismissed = parsed ? dismissedSlots.has(`${parsed.location}::${parsed.slot}`) : false
        tx.insert(insights).values({
          id: insight.id,
          projectId,
          runId,
          type: insight.type,
          severity: insight.severity,
          title: insight.title,
          query: insight.query,
          provider: insight.provider,
          recommendation: insight.recommendation ?? null,
          cause: insight.cause ?? null,
          dismissed,
          createdAt: insight.createdAt,
        }).run()
      }
    })

    log.info('gbp-intelligence.persisted', { runId, insights: gbpInsights.length, replaced: staleIds.length })
  }

  /**
   * Analyze a single run given an explicit previous run (or null for first run).
   * Used by backfill where we control the run ordering.
   *
   * `dryRun: true` skips the DB write — `persistResult` is not called and
   * dismissed flags / health rows are untouched. Callers receive the same
   * AnalysisResult they would have, suitable for previewing what a write
   * would have produced.
   */
  analyzeRunWithPrevious(
    runRecord: { id: string; projectId: string; finishedAt: string | null; createdAt: string; location?: string | null },
    previousRunRecord: { id: string; projectId: string; finishedAt: string | null; createdAt: string; location?: string | null } | null,
    historyRecords?: readonly { id: string; projectId: string; finishedAt: string | null; createdAt: string; location?: string | null }[],
    opts?: {
      dryRun?: boolean
      priorRecords?: readonly { id: string; projectId: string; finishedAt: string | null; createdAt: string; location?: string | null }[]
    },
  ): AnalysisResult | null {
    const trackedCompetitors = this.loadTrackedCompetitors(runRecord.projectId)
    const trackedCompetitorDomains = trackedCompetitors.map(competitor => competitor.domain)
    const currentRun = this.buildRunData(
      runRecord.id,
      runRecord.projectId,
      runRecord.finishedAt ?? runRecord.createdAt,
      runRecord.location ?? null,
      trackedCompetitors,
    )

    if (currentRun.snapshots.length === 0) {
      return null
    }

    const history = (historyRecords ?? [])
      .map(r => r.id === runRecord.id
        ? currentRun
        : this.buildRunData(
          r.id,
          r.projectId,
          r.finishedAt ?? r.createdAt,
          r.location ?? null,
          trackedCompetitors,
        ))

    // Skip transition detection on first run (no baseline to compare)
    if (!previousRunRecord) {
      const result = analyzeRuns(currentRun, currentRun, { trackedCompetitors: trackedCompetitorDomains, history })
      const emptyResult = this.emptyAnalysisResult(result)
      if (!opts?.dryRun) this.persistResult(emptyResult, runRecord.id, runRecord.projectId)
      return result
    }

    const priorHistory = history.filter(r => r.runId !== runRecord.id)
    if (!priorHistory.some(r => r.runId === previousRunRecord.id)) {
      priorHistory.push(
        this.buildRunData(
          previousRunRecord.id,
          previousRunRecord.projectId,
          previousRunRecord.finishedAt ?? previousRunRecord.createdAt,
          previousRunRecord.location ?? null,
          trackedCompetitors,
        ),
      )
    }

    const baselineRun = this.buildEligibleBaselineFromPriorRecords(
      currentRun,
      priorHistory,
      runRecord.projectId,
      trackedCompetitors,
      opts?.priorRecords,
    )

    const result = analyzeRuns(currentRun, baselineRun, { trackedCompetitors: trackedCompetitorDomains, history })

    const tieredResult = this.tierResult(result, runRecord.id, runRecord.projectId)
    if (!opts?.dryRun) this.persistResult(tieredResult, runRecord.id, runRecord.projectId)

    return tieredResult
  }

  /**
   * Backfill intelligence for all completed/partial runs of a project.
   * Processes runs in chronological order so each run compares against its predecessor.
   *
   * Scoping options:
   *   - `fromRunId` / `toRunId`: bound the target range by exact run ID.
   *   - `since`: bound the target range by `finishedAt >= <date>`. Accepts
   *     any string that `Date.parse` understands (ISO 8601, `YYYY-MM-DD`,
   *     etc.). Runs before the cutoff are *not* re-processed but stay
   *     available for predecessor lookup, so transition detection at the
   *     boundary stays correct. Composes with `fromRunId` / `toRunId` —
   *     all three filters intersect.
   *   - `dryRun`: compute the analysis without writing. The return value
   *     includes a `delta` describing what would change (rows to delete vs
   *     create per run + aggregate). DB is left untouched.
   */
  backfill(
    projectName: string,
    opts?: { fromRunId?: string; toRunId?: string; since?: string; dryRun?: boolean },
    onProgress?: (info: { runId: string; index: number; total: number; insights: number }) => void,
  ): {
    processed: number
    skipped: number
    totalInsights: number
    dryRun?: boolean
    delta?: {
      wouldDelete: number
      wouldCreate: number
      netChange: number
      perRun: Array<{ runId: string; existingInsights: number; newInsights: number }>
    }
  } {
    const project = this.db
      .select()
      .from(projects)
      .where(eq(projects.name, projectName))
      .get()
    if (!project) {
      throw new Error(`Project "${projectName}" not found`)
    }

    let sinceTimestamp: number | null = null
    if (opts?.since !== undefined) {
      const parsed = Date.parse(opts.since)
      if (Number.isNaN(parsed)) {
        throw new Error(`Invalid --since value "${opts.since}": expected a parseable date (ISO 8601 or YYYY-MM-DD)`)
      }
      sinceTimestamp = parsed
    }

    // Same window contract as `analyzeAndPersist`: answer-visibility runs
    // only, and only those that actually wrote snapshots. A sync or audit run
    // in this chronology becomes some sweep's baseline and replays the exact
    // false first-citations this backfill exists to clear. See step 1 there.
    const allRuns = this.db
      .select()
      .from(runs)
      .where(and(...analyzableRunPredicates(project.id)))
      .orderBy(asc(runs.finishedAt))
      .all()

    // Baselines and history entries are drawn from this narrower list: runs
    // that wrote no snapshots measured nothing and must not anchor a
    // comparison. `allRuns` stays the TARGET chronology so a snapshotless run
    // is still visited and still counted as skipped.
    const measuredRunIds = this.runIdsWithSnapshots(allRuns.map(r => r.id))
    const measuredRuns = allRuns.filter(r => measuredRunIds.has(r.id))

    // Apply --from-run / --to-run range
    let startIdx = 0
    let endIdx = allRuns.length
    if (opts?.fromRunId) {
      const idx = allRuns.findIndex(r => r.id === opts.fromRunId)
      if (idx === -1) throw new Error(`Run "${opts.fromRunId}" not found in project`)
      startIdx = idx
    }
    if (opts?.toRunId) {
      const idx = allRuns.findIndex(r => r.id === opts.toRunId)
      if (idx === -1) throw new Error(`Run "${opts.toRunId}" not found in project`)
      endIdx = idx + 1
    }

    let targetRuns = allRuns.slice(startIdx, endIdx)
    // Apply --since on top of the range slice. We filter target runs only —
    // `allRuns` is intentionally still the full chronology so the predecessor
    // lookup inside the loop can walk back across the cutoff.
    if (sinceTimestamp !== null) {
      targetRuns = targetRuns.filter(r => {
        const ts = r.finishedAt ?? r.createdAt
        const t = Date.parse(ts)
        return !Number.isNaN(t) && t >= sinceTimestamp
      })
    }
    let processed = 0
    let skipped = 0
    let totalInsights = 0
    const isDryRun = opts?.dryRun === true
    const perRunDelta: Array<{ runId: string; existingInsights: number; newInsights: number }> = []
    let wouldDeleteTotal = 0

    // Dry-run delta calc: count the existing insights for every targeted run
    // so we can report "what gets wiped" alongside "what gets written". A
    // real backfill would delete these inside persistResult before re-inserting.
    const existingByRunId = new Map<string, number>()
    if (isDryRun && targetRuns.length > 0) {
      const rows = this.db
        .select({ runId: insights.runId })
        .from(insights)
        .where(inArray(insights.runId, targetRuns.map(r => r.id)))
        .all()
      for (const r of rows) {
        // insights.run_id is nullable in the schema (FK SET NULL post-cascade),
        // but rows whose run_id is null can't have been written by a backfill
        // for any run in targetRuns, so skip them.
        if (r.runId == null) continue
        existingByRunId.set(r.runId, (existingByRunId.get(r.runId) ?? 0) + 1)
      }
    }

    for (let i = 0; i < targetRuns.length; i++) {
      const run = targetRuns[i]!
      // Pick the previous run *at the same location* — backfill of a
      // multi-location project must not compare sibling fan-out arms as if
      // they were a temporal sequence (Michigan→Florida is not a transition).
      // Locationless runs share a chronology (treated as one bucket).
      const runLocation = run.location ?? null
      const sameLocationRuns = measuredRuns.filter(r => (r.location ?? null) === runLocation)
      const sameLocIdx = sameLocationRuns.indexOf(run)
      const previousRun = sameLocIdx > 0 ? sameLocationRuns[sameLocIdx - 1]! : null
      // History window for persistent-gap: last HISTORY_WINDOW_RUNS entries
      // at the same location up to and including this run.
      const historyStart = Math.max(0, sameLocIdx - (HISTORY_WINDOW_RUNS - 1))
      const historyRecords = sameLocationRuns.slice(historyStart, sameLocIdx + 1)
      const olderPriorRecords = sameLocationRuns.slice(0, historyStart)

      const result = this.analyzeRunWithPrevious(run, previousRun, historyRecords, {
        dryRun: isDryRun,
        priorRecords: olderPriorRecords,
      })

      if (result) {
        processed++
        totalInsights += result.insights.length
        if (isDryRun) {
          const existing = existingByRunId.get(run.id) ?? 0
          wouldDeleteTotal += existing
          perRunDelta.push({ runId: run.id, existingInsights: existing, newInsights: result.insights.length })
        }
        onProgress?.({ runId: run.id, index: i + 1, total: targetRuns.length, insights: result.insights.length })
      } else {
        skipped++
        onProgress?.({ runId: run.id, index: i + 1, total: targetRuns.length, insights: 0 })
      }
    }

    if (isDryRun) {
      return {
        processed,
        skipped,
        totalInsights,
        dryRun: true,
        delta: {
          wouldDelete: wouldDeleteTotal,
          wouldCreate: totalInsights,
          netChange: totalInsights - wouldDeleteTotal,
          perRun: perRunDelta,
        },
      }
    }
    return { processed, skipped, totalInsights }
  }

  /**
   * Build the per-(query, provider, location) citation baseline for
   * `currentRun` from `priorHistory`, scanning older analyzable same-location
   * runs only when eligible keys in `currentRun` still lack a prior eligible
   * observation within `HISTORY_WINDOW_RUNS`.
   */
  private buildEligibleBaselineRun(
    currentRun: RunData,
    priorHistory: readonly RunData[],
    projectId: string,
    trackedCompetitors: readonly CompetitorIdentityInput[],
    overflow?: {
      beforeChronology: string
      excludeRunIds: readonly string[]
    },
  ): RunData {
    const historyBaseline = selectEligibleBaselineRun(currentRun, priorHistory)
    const fallbackBaseline = historyBaseline ?? priorHistory[priorHistory.length - 1]!

    if (!overflow) return fallbackBaseline

    const unresolvedKeys = this.unresolvedEligibleKeys(currentRun, fallbackBaseline)
    if (unresolvedKeys.size === 0) return fallbackBaseline

    const currentLocation = currentRun.location ?? null
    const olderCandidates = this.db
      .select({
        id: runs.id,
        projectId: runs.projectId,
        finishedAt: runs.finishedAt,
        createdAt: runs.createdAt,
        location: runs.location,
      })
      .from(runs)
      .where(
        and(
          ...analyzableRunPredicates(projectId),
          currentLocation === null ? isNull(runs.location) : eq(runs.location, currentLocation),
          lte(runChronologyKey, overflow.beforeChronology),
          overflow.excludeRunIds.length > 0
            ? notInArray(runs.id, [...overflow.excludeRunIds])
            : undefined,
          exists(
            this.db
              .select({ one: sql`1` })
              .from(querySnapshots)
              .where(
                and(
                  eq(querySnapshots.runId, runs.id),
                  ne(querySnapshots.citationState, CitationStates['not-measured']),
                  or(
                    isNull(querySnapshots.retrievalStatus),
                    ne(querySnapshots.retrievalStatus, RetrievalStatuses['not-used']),
                  ),
                ),
              ),
          ),
        ),
      )
      .orderBy(desc(runs.finishedAt), desc(runs.createdAt))
      .all()

    if (olderCandidates.length === 0) return fallbackBaseline

    // `olderCandidates` is newest → oldest; reverse so `buildEligibleBaselineFromPriorRecords`
    // can walk newest → oldest from the tail consistently with `backfill`.
    return this.buildEligibleBaselineFromPriorRecords(
      currentRun,
      priorHistory,
      projectId,
      trackedCompetitors,
      [...olderCandidates].reverse(),
    )
  }

  /**
   * Like `buildEligibleBaselineRun`, given already-ordered older same-location
   * run records (oldest → newest) preceding `priorHistory`.
   */
  private buildEligibleBaselineFromPriorRecords(
    currentRun: RunData,
    priorHistory: readonly RunData[],
    projectId: string,
    trackedCompetitors: readonly CompetitorIdentityInput[],
    olderPriorRecords?: readonly { id: string; projectId: string; finishedAt: string | null; createdAt: string; location?: string | null }[],
  ): RunData {
    const historyBaseline = selectEligibleBaselineRun(currentRun, priorHistory)
    const fallbackBaseline = historyBaseline ?? priorHistory[priorHistory.length - 1]!

    if (!olderPriorRecords || olderPriorRecords.length === 0) return fallbackBaseline

    const unresolvedKeys = this.unresolvedEligibleKeys(currentRun, fallbackBaseline)
    if (unresolvedKeys.size === 0) return fallbackBaseline

    const olderRunsNewestFirst: RunData[] = []
    for (let i = olderPriorRecords.length - 1; i >= 0 && unresolvedKeys.size > 0; i--) {
      const candidate = olderPriorRecords[i]!
      const runData = this.buildRunData(
        candidate.id,
        projectId,
        candidate.finishedAt ?? candidate.createdAt,
        candidate.location ?? null,
        trackedCompetitors,
      )
      let matched = false
      for (const snap of runData.snapshots) {
        if (!isCitationObservationEligible(snap)) continue
        const key = snapshotKey(snap)
        if (unresolvedKeys.delete(key)) matched = true
      }
      if (matched) olderRunsNewestFirst.push(runData)
    }

    if (olderRunsNewestFirst.length === 0) return fallbackBaseline

    return selectEligibleBaselineRun(currentRun, [...olderRunsNewestFirst.reverse(), ...priorHistory]) ?? fallbackBaseline
  }

  private unresolvedEligibleKeys(currentRun: RunData, baseline: RunData): Set<string> {
    const resolvedKeys = new Set(baseline.snapshots.map(snapshotKey))
    const unresolvedKeys = new Set<string>()
    for (const snap of currentRun.snapshots) {
      if (!isCitationObservationEligible(snap)) continue
      const key = snapshotKey(snap)
      if (!resolvedKeys.has(key)) unresolvedKeys.add(key)
    }
    return unresolvedKeys
  }

  /**
   * The project's tracked competitors with every name they answer to
   * (curated and auto-detected aliases, minus blocked), so competitive
   * signals match the same identities the dashboard and reports do.
   */
  private loadTrackedCompetitors(projectId: string): CompetitorIdentityInput[] {
    return this.db
      .select(competitorIdentityColumns)
      .from(competitors)
      .where(eq(competitors.projectId, projectId))
      .orderBy(competitors.domain)
      .all()
  }

  /**
   * Which of `runIds` actually wrote query snapshots. One grouped read, so
   * callers can drop the runs that measured nothing before paying to build
   * RunData for them. An empty input returns an empty set without querying.
   */
  private runIdsWithSnapshots(runIds: readonly string[]): Set<string> {
    if (runIds.length === 0) return new Set()
    const rows = this.db
      .select({ runId: querySnapshots.runId })
      .from(querySnapshots)
      .where(inArray(querySnapshots.runId, [...runIds]))
      .groupBy(querySnapshots.runId)
      .all()
    return new Set(rows.map(r => r.runId))
  }

  /**
   * Wipe transition signals from an analysis result while keeping health.
   * Used when there's no baseline (first run) to avoid emitting false transitions.
   */
  private emptyAnalysisResult(result: AnalysisResult): AnalysisResult {
    return {
      ...result,
      insights: [],
      regressions: [],
      gains: [],
      firstCitations: [],
      providerPickups: [],
      persistentGaps: [],
      competitorGains: [],
      competitorLosses: [],
    }
  }

  private persistResult(result: AnalysisResult, runId: string, projectId: string): void {
    const previouslyDismissed = new Set<string>()
    const existingInsights = this.db
      .select({ query: insights.query, provider: insights.provider, type: insights.type, dismissed: insights.dismissed })
      .from(insights)
      .where(eq(insights.runId, runId))
      .all()
    for (const row of existingInsights) {
      if (row.dismissed) {
        previouslyDismissed.add(`${row.query}:${row.provider}:${row.type}`)
      }
    }

    this.db.transaction((tx) => {
      tx.delete(insights).where(eq(insights.runId, runId)).run()
      tx.delete(healthSnapshots).where(eq(healthSnapshots.runId, runId)).run()

      const now = new Date().toISOString()

      for (const insight of result.insights) {
        const wasDismissed = previouslyDismissed.has(`${insight.query}:${insight.provider}:${insight.type}`)
        tx.insert(insights).values({
          id: insight.id,
          projectId,
          runId,
          type: insight.type,
          severity: insight.severity,
          title: insight.title,
          query: insight.query,
          provider: insight.provider,
          recommendation: insight.recommendation ?? null,
          cause: insight.cause ?? null,
          dismissed: wasDismissed,
          createdAt: insight.createdAt,
        }).run()
      }

      tx.insert(healthSnapshots).values({
        id: crypto.randomUUID(),
        projectId,
        runId,
        // NOT NULL column: a run with no pair measured stores 0, and readers
        // return null for it from the breakdown's `citationNotMeasured`.
        overallCitedRate: String(result.health.overallCitedRate ?? 0),
        overallMentionRate: String(result.health.overallMentionRate),
        totalPairs: result.health.totalPairs,
        citedPairs: result.health.citedPairs,
        mentionedPairs: result.health.mentionedPairs,
        providerBreakdown: result.health.providerBreakdown,
        createdAt: now,
      }).run()
    })

    log.info('intelligence.persisted', { runId, insights: result.insights.length })
  }

  /**
   * Per-(date, query) rows folded from the page-keyed table, for days the
   * accurate per-query table has not backfilled. Impressions here are a page
   * fanout sum and therefore an over-count; this exists only so an un-backfilled
   * day reads as "some demand" rather than "none".
   */
  private readGscPageSummedFallback(
    projectId: string,
    window: { startDate: string, endDate: string },
  ): { date: string, query: string, clicks: number, impressions: number, position: number }[] {
    const rows = this.db
      .select({
        date: gscSearchData.date,
        query: gscSearchData.query,
        clicks: gscSearchData.clicks,
        impressions: gscSearchData.impressions,
        position: gscSearchData.position,
      })
      .from(gscSearchData)
      .where(and(
        eq(gscSearchData.projectId, projectId),
        gte(gscSearchData.date, window.startDate),
        lte(gscSearchData.date, window.endDate),
      ))
      .all()
    const byDay = new Map<string, { date: string, query: string, clicks: number, impressions: number, weighted: number }>()
    for (const r of rows) {
      if (!r.query) continue
      const key = `${r.date}\u0000${r.query}`
      const acc = byDay.get(key) ?? { date: r.date, query: r.query, clicks: 0, impressions: 0, weighted: 0 }
      acc.clicks += r.clicks
      acc.impressions += r.impressions
      acc.weighted += (Number(r.position) || 0) * r.impressions
      byDay.set(key, acc)
    }
    return [...byDay.values()].map(a => ({
      date: a.date,
      query: a.query,
      clicks: a.clicks,
      impressions: a.impressions,
      position: a.impressions > 0 ? a.weighted / a.impressions : 0,
    }))
  }

  /**
   * Apply severity tiering to the insights of an AnalysisResult and return a
   * new result. Wraps `applySeverityTiering` so callers (analyzeAndPersist,
   * analyzeRunWithPrevious) can pass the same tiered shape both into the DB
   * write and back to the RunCoordinator / webhook dispatcher.
   */
  private tierResult(result: AnalysisResult, runId: string, projectId: string): AnalysisResult {
    if (result.insights.length === 0) return result
    return { ...result, insights: this.applySeverityTiering(result.insights, runId, projectId) }
  }

  /**
   * Re-classify each regression insight's severity using GSC traffic +
   * recurrence signals via the pure `classifyRegressionSeverity` primitive
   * in @canonry/canonry-intelligence. Non-regression insights are returned
   * untouched.
   */
  private applySeverityTiering(
    rawInsights: Insight[],
    excludeRunId: string,
    projectId: string,
  ): Insight[] {
    const regressions = rawInsights.filter((i) => i.type === 'regression')
    if (regressions.length === 0) return rawInsights

    // GSC impressions per query (case-insensitive), over the severity window.
    // Distinguish "GSC not connected" (no rows at all → undefined per query)
    // from "connected but zero impressions for this query" (0, a real
    // measurement).
    //
    // Read gsc_query_daily_totals, not gsc_search_data. The latter is keyed
    // (date, query, page, country, device), so one SERP impression fans out
    // into a row per ranking page and summing it over-counts; on a live
    // property a single query summed to several times its true impressions
    // (illustrative figures: 120,400 against a true 21,300). It also
    // had no date bound while SeveritySignals.gscImpressions is documented as
    // "over the report window", so lifetime demand was being compared against
    // the fixed 100 and 10 thresholds in classifyRegressionSeverity. Both
    // errors pushed queries UP a tier, never down.
    const gscEnd = readLatestGscDataDate(this.db, projectId)
    const gscWindow = gscEnd ? severityGscWindow(gscEnd) : null
    // The fallback is NOT empty. readLatestGscDataDate anchors on the watermark,
    // the property table or the dimensioned table, none of which is
    // gsc_query_daily_totals, so a project can be "connected" while the accurate
    // table lags the window. Passing [] there would report zero impressions for
    // every query and silently tier every regression DOWN, which is the failure
    // the thresholds are least able to survive. Days the accurate table covers
    // still win; only uncovered days fall back to the page-summed figure, which
    // over-counts but is far closer than zero. Same degradation content-data.ts
    // uses, so the two cannot drift.
    const gscTotals = gscWindow
      ? mergeGscQueryTotalsWithFallback(
          readGscQueryDailyRows(this.db, projectId, gscWindow.startDate, gscWindow.endDate),
          this.readGscPageSummedFallback(projectId, gscWindow),
        )
      : []
    const gscConnected = gscEnd !== null
    const gscImpressionsByQuery = new Map<string, number>()
    for (const row of gscTotals) {
      const key = row.query.toLowerCase()
      gscImpressionsByQuery.set(key, (gscImpressionsByQuery.get(key) ?? 0) + row.impressions)
    }

    // Recurrence count: prior regression rows for the same (query, provider)
    // in the last RECURRENCE_LOOKBACK_RUNS runs, excluding this run's own.
    // Distinguish "no prior runs to compare against" (undefined) from "prior
    // runs exist but never regressed this pair" (0).
    // Walk fan-out groups (one group per distinct `createdAt`) so the
    // recurrence lookback covers N time-points, not N rows — a 2-location
    // `--all-locations` sweep would otherwise consume two slots for the same
    // time-point and halve the effective look-back. Insights still aggregate
    // across all run ids in each kept group. See #480.
    //
    // SQL fetch limit must accommodate up to (LOOKBACK + 1) groups worth of
    // rows. Each group's row count caps at the project's configured location
    // count. Scaling the limit by `max(2, locationCount)` keeps the query
    // bounded while letting 5+ location projects span the full lookback
    // window without short-circuiting.
    const projectRow = this.db
      .select({ locations: projects.locations })
      .from(projects)
      .where(eq(projects.id, projectId))
      .get()
    const locationCount = Math.max(
      1,
      (projectRow?.locations ?? []).length,
    )
    const ROWS_PER_GROUP_BUDGET = Math.max(2, locationCount)
    const recentRunRows = this.db
      .select({ id: runs.id, createdAt: runs.createdAt })
      .from(runs)
      .where(
        and(
          eq(runs.projectId, projectId),
          eq(runs.kind, RunKinds['answer-visibility']),
          or(eq(runs.status, 'completed'), eq(runs.status, 'partial')),
          // Defensive — see top of file. A spot check is not a sweep either.
          ne(runs.trigger, RunTriggers.probe),
          notScopedRun(),
        ),
      )
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit((RECURRENCE_LOOKBACK_RUNS + 1) * ROWS_PER_GROUP_BUDGET)
      .all()
    const recentGroups = groupRunsByCreatedAt(recentRunRows)
    const recentRunIds: string[] = []
    // Track which createdAt each runId belongs to so the regression count
    // below can be deduped to "groups that had this regression" rather
    // than "rows that had this regression." Without this, under fan-out,
    // a single time-point with the same regression at both florida and
    // michigan inflates the recurrence count by 2× per group.
    const recentRunIdToCreatedAt = new Map<string, string>()
    let consumedGroups = 0
    for (const group of recentGroups) {
      // Skip the group containing the current run so we count *prior* sweeps.
      const groupIds = group.map((r) => r.id)
      if (groupIds.includes(excludeRunId)) continue
      for (const r of group) recentRunIdToCreatedAt.set(r.id, r.createdAt)
      recentRunIds.push(...groupIds)
      consumedGroups++
      if (consumedGroups >= RECURRENCE_LOOKBACK_RUNS) break
    }

    const haveHistory = recentRunIds.length > 0
    const priorRegressionsByPair = new Map<string, number>()
    if (haveHistory) {
      const priorRows = this.db
        .select({ query: insights.query, provider: insights.provider, runId: insights.runId })
        .from(insights)
        .where(and(eq(insights.type, 'regression'), inArray(insights.runId, recentRunIds)))
        .all()
      // Dedupe by (query, provider, groupCreatedAt): one regression at florida
      // + one regression at michigan in the same fan-out group counts as a
      // single time-point of regression, not two.
      const regressionGroups = new Map<string, Set<string>>()
      for (const row of priorRows) {
        if (!row.runId) continue
        const key = `${row.query}:${row.provider}`
        const groupKey = recentRunIdToCreatedAt.get(row.runId) ?? row.runId
        let groups = regressionGroups.get(key)
        if (!groups) {
          groups = new Set()
          regressionGroups.set(key, groups)
        }
        groups.add(groupKey)
      }
      for (const [key, groups] of regressionGroups) {
        priorRegressionsByPair.set(key, groups.size)
      }
    }

    return rawInsights.map((insight) => {
      if (insight.type !== 'regression') return insight
      const gscImpressions = gscConnected
        ? gscImpressionsByQuery.get(insight.query.toLowerCase()) ?? 0
        : undefined
      const recurrenceCount = haveHistory
        ? priorRegressionsByPair.get(`${insight.query}:${insight.provider}`) ?? 0
        : undefined
      const severity = classifyRegressionSeverity({
        gscImpressions,
        recurrenceCount,
      })
      return { ...insight, severity }
    })
  }

  private buildRunData(
    runId: string,
    projectId: string,
    completedAt: string,
    location: string | null = null,
    trackedCompetitors: readonly (string | CompetitorIdentityInput)[] = [],
  ): RunData {
    // Project-owned domains, used to label a citation gain/regression with the
    // project's OWN cited URL rather than `citedDomains[0]` (which is often a
    // co-cited competitor). One PK lookup per run in the window.
    const projectDomainRow = this.db
      .select({ canonicalDomain: projects.canonicalDomain, ownedDomains: projects.ownedDomains })
      .from(projects)
      .where(eq(projects.id, projectId))
      .get()
    const projectDomains = projectDomainRow
      ? effectiveDomains({
          canonicalDomain: projectDomainRow.canonicalDomain,
          ownedDomains: projectDomainRow.ownedDomains,
        })
      : []
    const competitiveSignalResolver = compileCompetitiveSignalResolver(trackedCompetitors)

    const rows = this.db
      .select({
        query: queries.query,
        // Denormalized query text persisted by v58 — the fallback when the
        // joined queries.query has been hard-deleted (or the query_id was
        // nulled by the v58 dangling-FK cleanup).
        queryText: querySnapshots.queryText,
        provider: querySnapshots.provider,
        citationState: querySnapshots.citationState,
        retrievalStatus: querySnapshots.retrievalStatus,
        answerMentioned: querySnapshots.answerMentioned,
        citedDomains: querySnapshots.citedDomains,
        rawResponse: querySnapshots.rawResponse,
        snapshotLocation: querySnapshots.location,
      })
      .from(querySnapshots)
      .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
      .where(eq(querySnapshots.runId, runId))
      .all()

    const snapshots: Snapshot[] = []
    let orphanCount = 0
    for (const r of rows) {
      // Recover query identity in priority order: live join → denormalized
      // text. If both are missing this snapshot has no identity to surface,
      // and feeding it to the detectors would produce phantom insights —
      // every orphan in the same run collapses to a single ("", provider,
      // location) detector key, fabricating regressions/gains on a synthetic
      // empty query. Skip it.
      const resolvedQuery = r.query ?? r.queryText ?? null
      if (!resolvedQuery) {
        orphanCount++
        continue
      }

      const domains = r.citedDomains
      const citedCompetitorDomains = competitiveSignalResolver.resolve({
        citedDomains: domains,
        groundingSources: readStoredGroundingSources(r.rawResponse),
      }).citedCompetitorDomains
      const citationState = readCitationState(r)
      snapshots.push({
        query: resolvedQuery,
        provider: r.provider,
        // Tri-state: an answer whose engine returns no sources observed
        // nothing about citation (null), and no detector reads it as a miss.
        cited: isCitationStateMeasured(citationState) ? citationState === CitationStates.cited : null,
        // Independent answer-text signal. Tri-state passes through untouched
        // (true / false / null = "not checked"); computeHealth counts only
        // exact `true`. Never coerce null→false here.
        answerMentioned: r.answerMentioned,
        // The project's OWN cited domain — never a co-cited competitor that
        // happens to sort first in the full citedDomains set.
        citationUrl: pickProjectCitedDomain(domains, projectDomains),
        // Snapshots carry their own location for downstream detectors. In
        // practice every snapshot in a single runId shares the run's
        // location; the per-row column is the same value duplicated, but
        // we read it from the snapshot row so a stale runs.location can't
        // mask snapshot truth.
        location: r.snapshotLocation ?? location ?? null,
        citedCompetitorDomains,
        // citedDomains is the FULL set (tracked competitors + third-party
        // sources). Cause analysis uses it to name the displacing source
        // when no tracked competitor appears in the response.
        citedDomains: domains,
        retrievalStatus: r.retrievalStatus,
      })
    }

    // Surface the silent skip path. Healthy DBs emit zero orphan-skip
    // warnings; a sudden non-zero count is a signal that a write path
    // started accumulating dangling-FK rows again, or that v58-equivalent
    // migration debt exists on the project. Without this log the skip is
    // invisible to operators until a customer notices missing insights.
    if (orphanCount > 0) {
      log.warn('snapshot.orphan-skip', { runId, projectId, orphanCount })
    }

    return { runId, projectId, completedAt, location, snapshots }
  }
}

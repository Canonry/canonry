import { citationPrefixes, competitorCitationDomains, competitorLinkColumns } from './competitor-citations.js'
import { eq, and, desc, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  bingCoverageSnapshots,
  competitors,
  gbpReviews,
  groupRunsByCreatedAt,
  gscCoverageSnapshots,
  gscUrlInspections,
  hydrateProjectSearchSnippets,
  insights,
  parseJsonColumn,
  pickGroupRepresentative,
  queries,
  projects,
  querySnapshots,
  readNegativeReviewMaxStars,
  researchRunQueries,
  researchRuns,
  runs,
  schedules,
  scanProjectSearchCandidates,
  socialMentions,
  type DatabaseClient,
  type ProjectSearchCandidate,
  type ProjectSearchMatch,
} from '@canonry/canonry-db'
import { SentimentService, type SentimentServiceOptions } from './sentiment-service.js'
import { buildMentionShareInputs, projectQueryClassifier } from './mention-share-inputs.js'
import {
  AppError,
  ALL_SEARCH_HIT_KINDS,
  CitationStates,
  DEFAULT_SEARCH_HIT_KINDS,
  isCitationStateMeasured,
  externalCitationEvidence,
  ProjectSearchTargetCitationStates,
  queryClassSchema,
  readCitationState,
  researchRunScopeSchema,
  competitorAutoAliasNames,
  formatPercent,
  PROJECT_OVERVIEW_QUERY_CLASS_SCOPE,
  projectOverviewDtoSchema,
  parseDecimalInteger,
  parseRunError,
  RatioUnits,
  roundRatio,
  RunKinds,
  RunStatuses,
  RunTriggers,
  SearchHitKinds,
  searchHitKindSchema,
  type LocationContext,
  type QueryClass,
  type ResearchRunScope,
  type SearchHitKind,
  type AttentionItemDto,
  type CitationState,
  type MentionIdentity,
  type RunKind,
  type InsightDto,
  type LatestProjectRunDto,
  type MetricTone,
  type ProjectDto,
  type ProjectOverviewCompetitorDto,
  type ProjectOverviewDto,
  type ProjectOverviewSummaryDto,
  type ProjectOverviewProviderScoreDto,
  type ProjectOverviewQueryCountsDto,
  type ProjectOverviewProviderEntryDto,
  type ProjectOverviewScoresDto,
  type ProjectOverviewTransitionsDto,
  type SuggestedQueriesSummaryDto,
  type ProjectSearchHitDto,
  type ProjectSearchResponseDto,
  type ProjectSearchTargetAttributionDto,
  type ProjectSearchTargetCitationState,
  type RunDetailDto,
  type RunHistoryPointDto,
  type ScoreSummaryDto,
  answerProseForMentions,
  extractDomainsFromText,
  normalizeQueryText,
  summarizeObservedQueryCounts,
  validationError,
  type ProviderRouteFamily,
} from '@canonry/canonry-contracts'
import {
  buildCompetitorPressureScore,
  compileCompetitiveSignalResolver,
  buildGapQueryScore,
  buildMentionGapScore,
  buildCitationMovementSummary,
  buildMentionMovementSummary,
  buildMovementComparison,
  buildOverviewCompetitors,
  buildProviderScores,
  buildProviderTrends,
  buildRunHistory,
  buildMentionCoverage,
  buildMentionShare,
  buildSuggestedQueries,
  buildVisibilityScore,
  DEFAULT_RUN_HISTORY_LIMIT,
  providerKey,
  type SuggestedQueryGscRow,
} from '@canonry/canonry-intelligence'
import { isScopedRun, notProbeRun, resolveProject } from './helpers.js'
import { incompleteMeasurementRuns, plannedMeasurementRun } from './measurement-run-completeness.js'
import { compareInsightsForTriage, mapInsightRow, readLatestHealth, readInsightRows } from './intelligence.js'
import { buildOverviewWhatChanged } from './overview-what-changed.js'
import { runAdmissionState } from './run-queue.js'
import { readOverviewVisibility } from './visibility-report.js'
import {
  mergeGscQueryTotalsWithFallback, readGscQueryDailyFallbackRows, readGscQueryDailyRows,
  readLatestGscDataDate, resolveGscWindowDays,
} from './gsc-totals.js'
import { createPlacesReviewFilter } from './google.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import {
  createSnapshotPlanAttributor,
  type SearchAttributionSnapshotRow,
  type SnapshotPlanAttributionResult,
} from './measurement-report-adapter.js'
import { keptSearchHistory } from './search-site-change.js'

const TOP_INSIGHT_LIMIT = 5
const SEARCH_HIT_HARD_LIMIT = 50

// Run kinds that count as upstream-data syncs for the "stale visibility"
// dashboard hint. Allowlist style so future non-sync kinds (e.g. discovery)
// don't silently start triggering the warning. Typed as ReadonlySet<string>
// because `runs.kind` from the DB is plain text — the values are RunKind
// in practice but TypeScript can't prove that from a Drizzle row.
const INTEGRATION_SYNC_KINDS: ReadonlySet<string> = new Set<RunKind>([
  RunKinds['gsc-sync'],
  RunKinds['inspect-sitemap'],
  RunKinds['ga-sync'],
  RunKinds['bing-inspect'],
  RunKinds['bing-inspect-sitemap'],
  RunKinds['bing-sync'],
  RunKinds['backlink-extract'],
  RunKinds['traffic-sync'],
  RunKinds['google-ads-sync'],
  RunKinds['gtm-sync'],
  RunKinds['web-analytics-sync'],
])

const overviewRunColumns = {
  id: runs.id, createdAt: runs.createdAt, kind: runs.kind, status: runs.status,
  trigger: runs.trigger, location: runs.location, queries: runs.queries, measurementScope: runs.measurementScope,
  measurementPlanVersionId: runs.measurementPlanVersionId,
  planned: plannedMeasurementRun,
}

type OverviewRun = Pick<typeof runs.$inferSelect,
  'id' | 'projectId' | 'createdAt' | 'kind' | 'status' | 'trigger' | 'location' | 'startedAt' | 'finishedAt' | 'error' | 'skippedProviders'>

// A fan-out shares a timestamp across locations. Page by timestamp so siblings
// never occupy both sides of a comparison. Only read plan slots as far back
// as the visible history and comparison need.
function overviewMeasurements<T extends Pick<typeof runs.$inferSelect,
  'id' | 'createdAt' | 'kind' | 'status' | 'queries' | 'measurementScope' | 'measurementPlanVersionId'> & { planned: number }>(
  db: DatabaseClient, project: typeof projects.$inferSelect, candidates: readonly T[], mode: 'summary' | 'detail',
  location: string | null, since: string | null,
) {
  const { coverage, advanced } = readOverviewVisibility(db, project, {
    queryClass: 'all',
    limit: 1,
    ...(location ? { location } : {}),
    ...(since ? { from: since } : {}),
  })
  let visible = candidates.filter(run => run.kind === RunKinds['answer-visibility'] && !isScopedRun(run))
  const verified = new Set<string>()
  // The active plan can prefer an older, compatible revision. Anchor the
  // project metrics to the same run as the frozen Property coverage.
  if (advanced?.plan === 'v2') {
    const start = visible.findIndex(run => run.id === advanced.current?.id)
    visible = start < 0 ? [] : visible.slice(start).filter(run => run.measurementPlanVersionId !== null)
    if (advanced.current) verified.add(advanced.current.id)
    if (advanced.previous && 'run' in advanced.previous) verified.add(advanced.previous.run.id)
  }
  const groups = groupRunsByCreatedAt(visible)
  const history: T[] = []
  const sweeps: T[][] = []
  for (let offset = 0; offset < groups.length;) {
    const size = mode === 'summary' && offset === 0 ? 1 : DEFAULT_RUN_HISTORY_LIMIT
    const page = groups.slice(offset, offset + size)
    const ids = page.flat().filter(run => run.planned && !verified.has(run.id)).map(run => run.id)
    const incomplete = incompleteMeasurementRuns(db, ids)
    for (const group of page) {
      const measured = group.filter(run => !incomplete.has(run.id))
      if (mode === 'detail') history.push(...measured.slice(0, DEFAULT_RUN_HISTORY_LIMIT - history.length))
      const completed = measured.filter(run => run.status === RunStatuses.completed || run.status === RunStatuses.partial)
      if (completed.length > 0) sweeps.push(completed)
      if (mode === 'summary' ? sweeps.length > 0 : sweeps.length >= 2 && history.length === DEFAULT_RUN_HISTORY_LIMIT) {
        return { history, sweeps, coverage, advanced }
      }
    }
    offset += size
  }
  return { history, sweeps, coverage, advanced }
}

export async function compositeRoutes(app: FastifyInstance, options: {
  sentiment?: SentimentServiceOptions
  /** Current provider registry membership, for which providers the next sweep would call. */
  getRunnableProviderNames?: () => readonly string[]
  /** Route families of the host's adapters; routed connections never join "all configured". */
  providerRouteFamilies?: readonly ProviderRouteFamily[]
}) {
  const sentiment = options.sentiment ? new SentimentService(app.db, options.sentiment) : null
  // GET /projects/:name/overview — composite read for "how is project X doing?".
  // Bundles project info, latest run, top insights, health, and a transitions
  // summary so agents don't fan out to four list endpoints to answer the
  // common opener.
  app.get<{
    Params: { name: string }
    Querystring: { location?: string; since?: string }
  }>('/projects/:name/overview', async request =>
    overview(resolveProject(app.db, request.params.name), request.query.location, parseSinceFilter(request.query.since)))

  app.get<{
    Params: { name: string }
    Querystring: { location?: string; since?: string }
  }>('/projects/:name/overview-summary', { config: { inlineCompression: true } }, async request =>
    overviewSummary(resolveProject(app.db, request.params.name), request.query.location, parseSinceFilter(request.query.since)))

  // No /projects/:name path here. Restrict the source rows to the verified
  // credential before reading any sibling state, exactly like GET /projects.
  app.get<{ Querystring: { location?: string; since?: string } }>('/project-overviews', async request => {
    const since = parseSinceFilter(request.query.since)
    const scoped = request.apiKey?.projectId
    const rows = app.db.select().from(projects).where(scoped ? eq(projects.id, scoped) : undefined).all()
    return rows.map(project => {
      try {
        return overview(project, request.query.location, since)
      } catch (err) {
        if (!(err instanceof AppError)) request.log.error({ err, projectId: project.id }, 'Project overview failed')
        return {
          project: formatProject(project, readNegativeReviewMaxStars(app.db, project.id)),
          error: err instanceof AppError && err.statusCode < 500
            ? { code: err.code, message: err.message }
            : { code: 'INTERNAL_ERROR', message: 'Project overview unavailable' },
        }
      }
    })
  })

  function overviewSummary(
    project: typeof projects.$inferSelect,
    location: string | undefined,
    sinceIso: string | null,
  ): ProjectOverviewSummaryDto {
    const filterLocation = (location ?? '').trim() || null
    // Portfolio rows need visibility sweeps and active checks, never the much
    // larger integration-sync history the project detail also summarizes.
    const visibilityRuns = app.db.select(overviewRunColumns).from(runs)
      .where(and(eq(runs.projectId, project.id), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun()))
      .orderBy(desc(runs.createdAt), desc(runs.id)).all()
      .filter(run => runMatchesFilters(run, filterLocation, sinceIso))
    const { sweeps, coverage, advanced } = overviewMeasurements(app.db, project, visibilityRuns, 'summary', filterLocation, sinceIso)
    const latestSweep = sweeps[0] ?? []
    const trackedQueries = app.db.select({ id: queries.id, query: queries.query }).from(queries)
      .where(eq(queries.projectId, project.id)).all()
    const queryIdByText = new Map(trackedQueries.map(query => [normalizeQueryText(query.query), query.id]))
    // Only answers with owned paths need URL evidence. Keep answer bodies and
    // provider payloads out of the compact read, even on those projects.
    const latestSnapshots = latestSweep.length === 0 ? [] : app.db.select({
      queryId: querySnapshots.queryId,
      queryText: querySnapshots.queryText,
      provider: querySnapshots.provider,
      answerMentioned: querySnapshots.answerMentioned,
      citationState: querySnapshots.citationState,
      retrievalStatus: querySnapshots.retrievalStatus,
      citedDomains: querySnapshots.citedDomains,
      ...competitorLinkColumns,
    }).from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .innerJoin(projects, eq(runs.projectId, projects.id))
      .where(inArray(querySnapshots.runId, latestSweep.map(run => run.id))).all()
      .flatMap(row => {
        const queryId = row.queryId || (row.queryText?.trim()
          ? queryIdByText.get(normalizeQueryText(row.queryText)) : undefined)
        if (!queryId) return []
        const citedDomains = competitorCitationDomains(row)
        return [{ ...row, queryId, citedDomains, citationState: readCitationState(row) }]
      })
    const competitorRows = app.db.select({ domain: competitors.domain }).from(competitors)
      .where(eq(competitors.projectId, project.id)).all()
    const configuredApiProviders = project.providers.filter(provider => !provider.startsWith('cdp:'))
    const visibility = buildVisibilityScore(latestSnapshots, { configuredApiProviders })
    const { totalQueries, citedQueries, citationNotMeasuredQueries = 0 } = summarizeObservedQueryCounts(latestSnapshots)
    return {
      project: formatProject(project, readNegativeReviewMaxStars(app.db, project.id)),
      mentionCoverage: coverage,
      queryClassScope: {
        queryClass: 'all',
        figures: ['queryCounts', 'visibilitySummary', 'competitorPressure'],
        note: 'These figures pool branded and non-brand queries. The mentionCoverage populations keep each query class separate.',
      },
      competitorPressure: buildCompetitorPressureScore(
        latestSnapshots, competitorRows.map(row => row.domain), competitorRows.length,
      ),
      competitorCount: competitorRows.length,
      providerCoverage: buildMentionCoverage(latestSnapshots, { configuredApiProviders }).providerCoverage,
      visibilitySummary: { label: visibility.label, value: visibility.value, tone: visibility.tone },
      queryCounts: { totalQueries, citedQueries, citationNotMeasuredQueries },
      whatChanged: buildOverviewWhatChanged(app.db, {
        project,
        runs: visibilityRuns,
        latestSweep,
        advanced,
        location: coverage.selection.location,
        since: sinceIso,
      }),
      ...(sentiment ? { sentiment: sentiment.overview(project.id, latestSweep.map(run => run.id), filterLocation ?? undefined) } : {}),
    }
  }

  function overview(project: typeof projects.$inferSelect, location: string | undefined, sinceIso: string | null) {
    const filterLocation = (location ?? '').trim() || null

    // Load all runs once. We need the absolute-latest for `latestRun.run`
    // (any kind), the latest answer-visibility run for snapshot-driven
    // metrics, and a window of recent visibility runs for the sparkline.
    // Filters narrow the run pool — every snapshot-derived metric below
    // operates on the filtered subset.
    const allRunsRaw = app.db
      .select({
        ...overviewRunColumns, projectId: runs.projectId, startedAt: runs.startedAt,
        finishedAt: runs.finishedAt, error: runs.error, skippedProviders: runs.skippedProviders,
      })
      .from(runs)
      .where(and(eq(runs.projectId, project.id), notProbeRun()))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .all()
    const allRuns = allRunsRaw.filter(r => runMatchesFilters(r, filterLocation, sinceIso))
    const totalRuns = allRuns.length

    // Whole-project sweeps only. A spot check (a list of queries, or a slice
    // of a plan) is a real observation of what it asked, but drawing it as a
    // trend point or picking it as the latest/previous sweep would report a
    // 2-query check as the whole basket. It still counts in `latestRun`,
    // `totalRuns`, run status, and What changed's runs in progress.
    const { history: visibilityRuns, sweeps: visRunGroups, coverage, advanced } =
      overviewMeasurements(app.db, project, allRuns, 'detail', filterLocation, sinceIso)
    const latestVisRunGroup = visRunGroups[0] ?? []
    const previousVisRunGroup = visRunGroups[1] ?? []
    // Representative previous run is only needed for the transition's `since`
    // timestamp; all snapshots from the previous group feed the snapshot-derived
    // metrics below. Using `pickGroupRepresentative` rather than `[0]` decouples
    // this from the SQL ordering — if anyone later removes the `desc(runs.id)`
    // tiebreak, the rep is still stable.
    const previousVisibilityRun = pickGroupRepresentative(previousVisRunGroup)
    const latestRunRow = allRuns.at(0)

    // Project-wide, never narrowed by the location or window filters: it says
    // whether the next sweep would be admitted, which no past run can.
    const admissionParams = {
      projectId: project.id,
      now: new Date().toISOString(),
      runnableProviders: options.getRunnableProviderNames?.(),
      routeFamilies: options.providerRouteFamilies,
    }
    const admission = runAdmissionState(app.db, admissionParams)
    const manualAdmission = runAdmissionState(app.db, { ...admissionParams, selection: RunTriggers.manual })
    const latestRun: LatestProjectRunDto = latestRunRow
      ? { totalRuns, run: summarizeRun(latestRunRow), admission, manualAdmission }
      : { totalRuns: 0, run: null, admission, manualAdmission }

    const health = readLatestHealth(app.db, project.id, latestVisRunGroup, filterLocation === null && sinceIso === null)
    const insightRows = readInsightRows(app.db, project.id)
    const topInsights: InsightDto[] = insightRows
      .map(mapInsightRow)
      .sort(compareInsightsForTriage)
      .slice(0, TOP_INSIGHT_LIMIT)

    // Load snapshots for the latest visibility run + previous, then a window
    // of recent visibility runs for the sparkline. One DB hit gathers them
    // all so we don't fan out per-primitive.
    const sparklineRunIds = visibilityRuns.map(r => r.id)
    const snapshotRunIds = new Set<string>(sparklineRunIds)
    for (const run of latestVisRunGroup) snapshotRunIds.add(run.id)
    for (const run of previousVisRunGroup) snapshotRunIds.add(run.id)

    const projectQueries = app.db
      .select({ id: queries.id, query: queries.query })
      .from(queries)
      .where(eq(queries.projectId, project.id))
      .all()
    const queryIdByText = new Map(projectQueries.map(q => [normalizeQueryText(q.query), q.id]))
    const snapshotsByRun = loadSnapshotsByRunIds(app, [...snapshotRunIds], queryIdByText)
    const latestSnapshots = latestVisRunGroup.flatMap(r => snapshotsByRun.get(r.id) ?? [])
    const previousSnapshots = previousVisRunGroup.flatMap(r => snapshotsByRun.get(r.id) ?? [])
    // Current-coverage surfaces (queryCounts, scores, provider rollups,
    // transitions, run-history trends) reflect the LIVE tracked basket only.
    // Archived (deleted-query) snapshots are kept solely for the movement
    // builders below, which intersect baskets and report churn as comparison
    // metadata rather than as signal gains/losses.
    const trackedLatest = latestSnapshots.filter(s => !s.archived)
    const trackedPrevious = previousSnapshots.filter(s => !s.archived)
    const trackedSnapshotsByRun = new Map(
      [...snapshotsByRun].map(([runId, snaps]) => [runId, snaps.filter(s => !s.archived)]),
    )

    const { queryCounts, providers } = summarizeFromSnapshots(trackedLatest)
    const transitions = summarizeTransitionsFromSnapshots(
      trackedLatest,
      trackedPrevious,
      previousVisibilityRun?.createdAt ?? null,
    )

    const competitorRows = app.db
      .select()
      .from(competitors)
      .where(eq(competitors.projectId, project.id))
      .orderBy(competitors.domain)
      .all()
    const queryLookup = { byId: new Map(projectQueries.map(q => [q.id, q.query])) }
    for (const snapshots of snapshotsByRun.values()) {
      for (const snapshot of snapshots) {
        if (snapshot.queryText && !queryLookup.byId.has(snapshot.queryId)) {
          queryLookup.byId.set(snapshot.queryId, snapshot.queryText)
        }
      }
    }

    const configuredApiProviders = project.providers
      .filter(p => !p.startsWith('cdp:'))

    // Branded and non-brand never share a denominator: `buildMentionShare`
    // headlines the non-brand class and keeps branded beside it.
    // The overview reads each stored answer for both current project identity
    // and competitor signals. Keep prose-domain parsing local to this request
    // and share it across those independent readers. Domains come from the
    // answer's prose only: a citation chip in the text is not a mention.
    const answerDomainsByText = new Map<string, readonly string[]>()
    for (const snapshot of trackedLatest) {
      if (snapshot.answerText && !answerDomainsByText.has(snapshot.answerText)) {
        answerDomainsByText.set(snapshot.answerText, extractDomainsFromText(answerProseForMentions(snapshot.answerText)))
      }
    }
    const mentionShareInputs = buildMentionShareInputs({
      project,
      competitors: competitorRows,
      snapshots: trackedLatest,
      queryTextById: queryLookup.byId,
      answerDomainsByText,
    })
    const competitiveSignalResolver = compileCompetitiveSignalResolver(competitorRows)
    const gapSignalSnapshots = trackedLatest.map(snapshot => ({
      ...snapshot,
      ...competitiveSignalResolver.resolve({
        citedDomains: snapshot.citedDomains,
        groundingSources: snapshot.groundingSources,
        answerText: snapshot.answerText,
        answerDomains: snapshot.answerText ? answerDomainsByText.get(snapshot.answerText) : undefined,
      }),
    }))

    const scores: ProjectOverviewScoresDto = {
      mention: buildMentionCoverage(trackedLatest, { configuredApiProviders }),
      visibility: buildVisibilityScore(trackedLatest, { configuredApiProviders }),
      mentionShare: buildMentionShare(
        mentionShareInputs.snapshots,
        {
          competitors: mentionShareInputs.competitors,
          classificationAvailable: mentionShareInputs.classified,
        },
      ),
      gapQueries: buildGapQueryScore(gapSignalSnapshots),
      mentionGaps: buildMentionGapScore(gapSignalSnapshots),
      indexCoverage: buildIndexCoverageScore(app, project.id),
      competitorPressure: buildCompetitorPressureScore(
        trackedLatest,
        competitorRows.map(c => c.domain),
        competitorRows.length,
      ),
      runStatus: buildRunStatusScore(allRuns),
    }

    const citationMovement = buildCitationMovementSummary(latestSnapshots, previousSnapshots, {
      queryLookup: queryLookup.byId,
    })
    const mentionMovement = buildMentionMovementSummary(latestSnapshots, previousSnapshots, {
      queryLookup: queryLookup.byId,
    })
    const movementComparison = buildMovementComparison(latestSnapshots, previousSnapshots, {
      queryLookup: queryLookup.byId,
      previousRunAt: previousVisibilityRun?.createdAt ?? null,
    })
    const providerScoresBase = buildProviderScores(trackedLatest)
    const providerTrends = buildProviderTrends(
      visibilityRuns.map(r => ({ id: r.id, createdAt: r.createdAt })),
      trackedSnapshotsByRun,
      DEFAULT_RUN_HISTORY_LIMIT,
    )
    const providerScores: ProjectOverviewProviderScoreDto[] = providerScoresBase.map(score => {
      const trend = providerTrends.get(providerKey(score.provider, score.model)) ?? []
      // A run whose answers from this engine carried no sources measured
      // nothing; it is left out of the sparkline rather than drawn as 0.
      const rates = trend.flatMap(p => p.rate === null ? [] : [p.rate])
      return rates.length > 1 ? { ...score, trend: rates } : score
    })
    const overviewCompetitors: ProjectOverviewCompetitorDto[] = buildOverviewCompetitors(
      trackedLatest,
      competitorRows.map(c => ({ id: c.id, domain: c.domain, aliases: c.aliases, autoAliasNames: competitorAutoAliasNames(c) })),
      queryLookup,
    )
    const attentionItems = buildAttentionItems(insightRows, allRuns)
    const sparklineRuns = visibilityRuns
      .map(r => ({ id: r.id, createdAt: r.createdAt, status: r.status }))
    const runHistory: RunHistoryPointDto[] = buildRunHistory(sparklineRuns, trackedSnapshotsByRun)
    // Surface the over-time series on each headline score so the portfolio
    // per-project sparkline (and `canonry overview --format json`) can render
    // it. buildRunHistory is ascending (oldest→newest, 0–100), the order/scale
    // the Sparkline expects. The pure score builders have no run history, so
    // the cross-run trends are assembled here at the composite — each tracking
    // its own signal (mention = answer-text, visibility = cited source).
    scores.mention.trend = runHistory.map(p => p.mentionRate)
    // Runs with no answer carrying sources have no citation rate to plot.
    scores.visibility.trend = runHistory.flatMap(p => p.citationRate === null ? [] : [p.citationRate])
    const suggestedQueries: SuggestedQueriesSummaryDto = buildSuggestedQueriesFromGsc(
      app,
      project.id,
      projectQueries.map(q => q.query),
    )

    const whatChanged = buildOverviewWhatChanged(app.db, {
      project,
      runs: allRuns,
      latestSweep: latestVisRunGroup,
      advanced,
      location: coverage.selection.location,
      since: sinceIso,
    })
    // The overview is readable by embedded clients. Keep the schedule itself
    // private and expose only this project's next enabled visibility check.
    const nextRunAt = app.db.select({ nextRunAt: schedules.nextRunAt }).from(schedules)
      .where(and(
        eq(schedules.projectId, project.id),
        eq(schedules.kind, RunKinds['answer-visibility']),
        eq(schedules.enabled, true),
      )).get()?.nextRunAt
    const nextCheck = projectOverviewDtoSchema.shape.nextVisibilityCheckAt.safeParse(nextRunAt)
    const result: ProjectOverviewDto = {
      nextVisibilityCheckAt: nextCheck.success && nextCheck.data && Date.parse(nextCheck.data) > Date.now() ? nextCheck.data : null,
      mentionCoverage: coverage,
      project: formatProject(project, readNegativeReviewMaxStars(app.db, project.id)),
      latestRun,
      health,
      topInsights,
      // The counts, scores, and movement below pool branded and non-brand
      // queries. The label says so; the numbers are unchanged.
      queryClassScope: PROJECT_OVERVIEW_QUERY_CLASS_SCOPE,
      queryCounts,
      providers,
      transitions,
      scores,
      // Keep the legacy citation-only field for API compatibility. New
      // consumers read the explicitly named siblings below.
      movementSummary: citationMovement,
      citationMovement,
      mentionMovement,
      movementComparison,
      competitors: overviewCompetitors,
      providerScores,
      attentionItems,
      whatChanged,
      runHistory,
      suggestedQueries,
      ...(sentiment ? { sentiment: sentiment.overview(project.id, latestVisRunGroup.map(run => run.id), filterLocation ?? undefined) } : {}),
      dateRangeLabel: 'All time',
      contextLabel: `${project.country} / ${project.language.toUpperCase()}`,
    }
    return result
  }

  // GET /projects/:name/search?q=... — FTS5 full-text search across project
  // evidence (snapshots, insights, research, social mentions, GBP reviews),
  // ranked by weighted BM25 relevance so agents can answer "find anything
  // mentioning X" in one call instead of paginating.
  //
  // Compatibility: when `kinds` is omitted, searches only `snapshot` and
  // `insight` so existing clients never receive unfamiliar hit kinds. New
  // clients opt into `research`, `social`, and `review` via `kinds=all` or an
  // explicit comma-separated list.
  app.get<{
    Params: { name: string }
    Querystring: Record<string, unknown>
  }>('/projects/:name/search', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const rawQuery = (singleQueryString(request.query.q, 'q') ?? '').trim()
    if (rawQuery.length < 2) {
      throw validationError('"q" must be at least 2 characters')
    }
    const limit = clampSearchLimit(singleQueryString(request.query.limit, 'limit'))
    const requestedKinds = parseSearchKinds(singleQueryString(request.query.kinds, 'kinds'))
    const targetKey = parseOptionalFilterString(request.query.targetKey, 'targetKey')
    const marketKey = parseOptionalFilterString(request.query.marketKey, 'marketKey')
    const providerFilter = parseOptionalFilterString(request.query.provider, 'provider')?.toLocaleLowerCase('en')
    const queryClassFilter = parseSearchQueryClass(singleQueryString(request.query.queryClass, 'queryClass'))

    const hasActiveV2Plan = queryClassFilter !== undefined
      && activeMeasurementPlan(app.db, project.id)?.plan.schemaVersion === 2
    const textClassifier = queryClassFilter !== undefined ? projectQueryClassifier(project) : null
    if (queryClassFilter !== undefined && !hasActiveV2Plan && !textClassifier) {
      throw validationError(`Query class "${queryClassFilter}" needs a brand name or alias on this project. Add one, or omit queryClass.`)
    }

    // Narrow FTS5 doc kinds to those that can possibly satisfy active scope filters.
    const effectiveKinds = requestedKinds.filter(kind => {
      if (targetKey !== undefined || marketKey !== undefined) {
        return kind === SearchHitKinds.snapshot || kind === SearchHitKinds.research
      }
      if (providerFilter !== undefined || queryClassFilter !== undefined) {
        return kind === SearchHitKinds.snapshot || kind === SearchHitKinds.insight || kind === SearchHitKinds.research
      }
      return true
    })

    if (effectiveKinds.length === 0) {
      const empty: ProjectSearchResponseDto = { query: rawQuery, totalHits: 0, truncated: false, hits: [] }
      return reply.send(empty)
    }

    const filterPlacesReviews = createPlacesReviewFilter(app.db, project.id)
    const attributeSnapshots = createSnapshotPlanAttributor(app.db, project.id)
    const batchSize = Math.max(limit * 2, 50)
    const winners: Array<{
      candidate: ProjectSearchCandidate
      finalize: (snippetMatch: ProjectSearchMatch) => ProjectSearchHitDto | null
    }> = []

    // Single-pass streaming cursor over `project_search_fts`: pushes `provider`
    // and `kinds` into SQL, computes zero snippets on rejected rows, and stops
    // immediately once `limit + 1` eligible hits are collected.
    scanProjectSearchCandidates(
      app.db,
      project.id,
      rawQuery,
      {
        kinds: effectiveKinds,
        provider: providerFilter,
        batchSize,
      },
      (batch) => {
        const snapshotIds = batch.filter(m => m.docKind === SearchHitKinds.snapshot).map(m => m.docId)
        const insightIds = batch.filter(m => m.docKind === SearchHitKinds.insight).map(m => m.docId)
        const researchIds = batch.filter(m => m.docKind === SearchHitKinds.research).map(m => m.docId)
        const socialIds = batch.filter(m => m.docKind === SearchHitKinds.social).map(m => m.docId)
        const reviewIds = batch.filter(m => m.docKind === SearchHitKinds.review).map(m => m.docId)

        // Select ONLY the columns search and plan attribution actually use, and
        // read JSON columns as raw SQL text + `parseJsonColumn` so malformed JSON
        // in unrelated or corrupt snapshot columns never throws HTTP 500.
        const rawSnapshotRows = snapshotIds.length === 0
          ? []
          : app.db
              .select({
                id: querySnapshots.id,
                runId: querySnapshots.runId,
                queryText: querySnapshots.queryText,
                trackedQuery: queries.query,
                provider: querySnapshots.provider,
                model: querySnapshots.model,
                citationState: querySnapshots.citationState,
                retrievalStatus: querySnapshots.retrievalStatus,
                answerText: querySnapshots.answerText,
                citedUrlsRaw: sql<string | null>`${querySnapshots.citedUrls}`,
                captureStatus: querySnapshots.captureStatus,
                rawResponse: sql<string | null>`case when ${querySnapshots.citedUrls} is null and ${querySnapshots.captureStatus} is null then ${querySnapshots.rawResponse} else null end`,
                location: querySnapshots.location,
                measurementExecutionId: querySnapshots.measurementExecutionId,
                requestedContextRaw: sql<string | null>`${querySnapshots.requestedContext}`,
                supportedContextRaw: sql<string | null>`${querySnapshots.supportedContext}`,
                wrongSubjectTargetKeysRaw: sql<string | null>`${querySnapshots.wrongSubjectTargetKeys}`,
                createdAt: querySnapshots.createdAt,
                runTrigger: runs.trigger,
              })
              .from(querySnapshots)
              .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
              .leftJoin(runs, eq(querySnapshots.runId, runs.id))
              .where(inArray(querySnapshots.id, snapshotIds))
              .all()
        const snapshotRows: Array<SearchAttributionSnapshotRow & { trackedQuery: string | null; createdAt: string; probe: boolean }> =
          rawSnapshotRows.map(row => ({
            id: row.id,
            runId: row.runId,
            queryText: row.queryText,
            trackedQuery: row.trackedQuery,
            provider: row.provider,
            model: row.model,
            citationState: row.citationState,
            retrievalStatus: row.retrievalStatus,
            answerText: row.answerText,
            citedUrls: parseStringArrayOrNull(row.citedUrlsRaw),
            captureStatus: row.captureStatus,
            rawResponse: row.rawResponse,
            location: row.location,
            measurementExecutionId: row.measurementExecutionId,
            requestedContext: parseLocationContextOrNull(row.requestedContextRaw),
            supportedContext: parseSupportedContextOrNull(row.supportedContextRaw),
            wrongSubjectTargetKeys: parseStringArrayOrNull(row.wrongSubjectTargetKeysRaw),
            createdAt: row.createdAt,
            probe: row.runTrigger === RunTriggers.probe,
          }))
        const snapshotsById = new Map(snapshotRows.map(row => [row.id, row] as const))
        const planAttributionBySnapshotId: Map<string, SnapshotPlanAttributionResult> = snapshotRows.length === 0
          ? new Map<string, SnapshotPlanAttributionResult>()
          : attributeSnapshots(snapshotRows)

        const insightsById = new Map(
          insightIds.length === 0
            ? []
            : app.db
                .select({
                  id: insights.id,
                  runId: insights.runId,
                  type: insights.type,
                  severity: insights.severity,
                  title: insights.title,
                  query: insights.query,
                  provider: insights.provider,
                  dismissed: insights.dismissed,
                  createdAt: insights.createdAt,
                })
                .from(insights)
                .where(inArray(insights.id, insightIds))
                .all()
                .map(row => [row.id, row] as const),
        )

        const researchById = new Map(
          researchIds.length === 0
            ? []
            : app.db
                .select({
                  id: researchRunQueries.id,
                  researchRunId: researchRunQueries.researchRunId,
                  queryText: researchRunQueries.queryText,
                  queryClass: researchRunQueries.queryClass,
                  provider: researchRuns.provider,
                  scopeRaw: sql<string | null>`${researchRuns.scope}`,
                  resolvedModel: researchRunQueries.resolvedModel,
                  citationState: researchRunQueries.citationState,
                  createdAt: researchRunQueries.createdAt,
                })
                .from(researchRunQueries)
                .innerJoin(researchRuns, eq(researchRunQueries.researchRunId, researchRuns.id))
                .where(inArray(researchRunQueries.id, researchIds))
                .all()
                .map(row => [row.id, { ...row, scope: parseResearchScopeOrNull(row.scopeRaw) }] as const),
        )

        const socialById = new Map(
          socialIds.length === 0
            ? []
            : app.db
                .select({
                  id: socialMentions.id,
                  runId: socialMentions.runId,
                  platform: socialMentions.platform,
                  externalUrl: socialMentions.externalUrl,
                  authorHandle: socialMentions.authorHandle,
                  contentTitle: socialMentions.contentTitle,
                  community: socialMentions.community,
                  postedAt: socialMentions.postedAt,
                  createdAt: socialMentions.createdAt,
                })
                .from(socialMentions)
                .where(inArray(socialMentions.id, socialIds))
                .all()
                .map(row => [row.id, row] as const),
        )

        const reviewRows = reviewIds.length === 0
          ? []
          : filterPlacesReviews(
              app.db
                .select({
                  id: gbpReviews.id,
                  locationName: gbpReviews.locationName,
                  origin: gbpReviews.origin,
                  starRating: gbpReviews.starRating,
                  reviewerName: gbpReviews.reviewerName,
                  createTime: gbpReviews.createTime,
                  updateTime: gbpReviews.updateTime,
                })
                .from(gbpReviews)
                .where(inArray(gbpReviews.id, reviewIds))
                .all(),
            )
        const reviewsById = new Map(reviewRows.map(row => [row.id, row] as const))

        for (const candidate of batch) {
          if (winners.length > limit) return false

          if (candidate.docKind === SearchHitKinds.snapshot) {
            const row = snapshotsById.get(candidate.docId)
            if (!row) continue
            if (providerFilter !== undefined && row.provider.trim().toLocaleLowerCase('en') !== providerFilter) continue
            const queryText = row.queryText?.trim() || row.trackedQuery || ''
            const fallbackCitationState = readCitationState(row)
            const planAttr = planAttributionBySnapshotId.get(row.id)
            // Search finds evidence, so it returns a probe's answer too, and
            // says so: no tracked figure counts it.
            const probeLabel = row.probe ? { probe: true as const } : {}

            if (planAttr?.kind === 'excluded') {
              if (targetKey !== undefined || marketKey !== undefined || queryClassFilter !== undefined) continue
              winners.push({
                candidate,
                finalize: (m) => (m.docKind === SearchHitKinds.snapshot ? {
                  kind: SearchHitKinds.snapshot,
                  id: row.id,
                  runId: row.runId,
                  query: queryText,
                  provider: row.provider,
                  model: row.model,
                  citationState: fallbackCitationState,
                  ...probeLabel,
                  matchedField: m.matchedField,
                  snippet: m.snippet,
                  createdAt: row.createdAt,
                } : null),
              })
              continue
            }

            if (planAttr?.kind === 'attributed') {
              let scopedTargets = planAttr.measurement.targets
              if (targetKey !== undefined) {
                scopedTargets = scopedTargets.filter(target => target.targetKey === targetKey)
              }
              if (marketKey !== undefined) {
                scopedTargets = scopedTargets.filter(target => target.marketKeys.includes(marketKey))
              }
              if (queryClassFilter !== undefined) {
                scopedTargets = scopedTargets.filter(target => target.queryClass === queryClassFilter)
              }
              if ((targetKey !== undefined || marketKey !== undefined || queryClassFilter !== undefined) && scopedTargets.length === 0) {
                continue
              }
              const citationState = resolveAttributedSnapshotCitationState(scopedTargets, fallbackCitationState)
              const measurement = {
                revision: planAttr.measurement.revision,
                executionId: planAttr.measurement.executionId,
                targets: scopedTargets,
              }
              winners.push({
                candidate,
                finalize: (m) => (m.docKind === SearchHitKinds.snapshot ? {
                  kind: SearchHitKinds.snapshot,
                  id: row.id,
                  runId: row.runId,
                  query: queryText,
                  provider: row.provider,
                  model: row.model,
                  citationState,
                  measurement,
                  ...probeLabel,
                  matchedField: m.matchedField,
                  snippet: m.snippet,
                  createdAt: row.createdAt,
                } : null),
              })
              continue
            }

            // Simple / non-plan snapshot.
            if (targetKey !== undefined || marketKey !== undefined) continue
            if (queryClassFilter !== undefined) {
              if (!textClassifier || !queryText || textClassifier(queryText) !== queryClassFilter) continue
            }
            winners.push({
              candidate,
              finalize: (m) => (m.docKind === SearchHitKinds.snapshot ? {
                kind: SearchHitKinds.snapshot,
                id: row.id,
                runId: row.runId,
                query: queryText,
                provider: row.provider,
                model: row.model,
                citationState: fallbackCitationState,
                ...probeLabel,
                matchedField: m.matchedField,
                snippet: m.snippet,
                createdAt: row.createdAt,
              } : null),
            })
          } else if (candidate.docKind === SearchHitKinds.insight) {
            const row = insightsById.get(candidate.docId)
            if (!row) continue
            if (providerFilter !== undefined && row.provider.trim().toLocaleLowerCase('en') !== providerFilter) continue
            if (queryClassFilter !== undefined) {
              if (!textClassifier || !row.query.trim() || textClassifier(row.query) !== queryClassFilter) continue
            }
            winners.push({
              candidate,
              finalize: (m) => (m.docKind === SearchHitKinds.insight ? {
                kind: SearchHitKinds.insight,
                id: row.id,
                runId: row.runId ?? null,
                type: row.type as InsightDto['type'],
                severity: row.severity as InsightDto['severity'],
                title: row.title,
                query: row.query,
                provider: row.provider,
                matchedField: m.matchedField,
                snippet: m.snippet,
                dismissed: row.dismissed,
                createdAt: row.createdAt,
              } : null),
            })
          } else if (candidate.docKind === SearchHitKinds.research) {
            const row = researchById.get(candidate.docId)
            if (!row) continue
            if (providerFilter !== undefined && row.provider.trim().toLocaleLowerCase('en') !== providerFilter) continue
            if (targetKey !== undefined && (row.scope?.kind !== 'property' || row.scope.key !== targetKey)) continue
            if (marketKey !== undefined && (row.scope?.kind !== 'market' || row.scope.key !== marketKey)) continue
            if (queryClassFilter !== undefined) {
              const effectiveClass = row.queryClass ?? (textClassifier && row.queryText.trim() ? textClassifier(row.queryText) : null)
              if (effectiveClass !== queryClassFilter) continue
            }
            winners.push({
              candidate,
              finalize: (m) => (m.docKind === SearchHitKinds.research ? {
                kind: SearchHitKinds.research,
                id: row.id,
                researchRunId: row.researchRunId,
                query: row.queryText,
                provider: row.provider,
                model: row.resolvedModel,
                citationState: row.citationState
                  ? readCitationState({ provider: row.provider, citationState: row.citationState as CitationState })
                  : null,
                matchedField: m.matchedField,
                snippet: m.snippet,
                createdAt: row.createdAt,
              } : null),
            })
          } else if (candidate.docKind === SearchHitKinds.social) {
            const row = socialById.get(candidate.docId)
            if (!row) continue
            winners.push({
              candidate,
              finalize: (m) => (m.docKind === SearchHitKinds.social ? {
                kind: SearchHitKinds.social,
                id: row.id,
                runId: row.runId,
                platform: row.platform,
                externalUrl: row.externalUrl,
                authorHandle: row.authorHandle,
                title: row.contentTitle,
                community: row.community,
                matchedField: m.matchedField,
                snippet: m.snippet,
                postedAt: row.postedAt,
                createdAt: row.createdAt,
              } : null),
            })
          } else {
            const row = reviewsById.get(candidate.docId)
            if (!row) continue
            winners.push({
              candidate,
              finalize: (m) => (m.docKind === SearchHitKinds.review ? {
                kind: SearchHitKinds.review,
                id: row.id,
                locationName: row.locationName,
                origin: row.origin,
                starRating: row.starRating,
                reviewerName: row.reviewerName,
                matchedField: m.matchedField,
                snippet: m.snippet,
                createdAt: row.updateTime,
              } : null),
            })
          }
        }

        return winners.length <= limit
      },
    )

    const truncated = winners.length > limit
    const finalWinners = truncated ? winners.slice(0, limit) : winners
    const snippetsByRowid = hydrateProjectSearchSnippets(
      app.db,
      project.id,
      rawQuery,
      finalWinners.map(w => w.candidate),
    )
    const hits: ProjectSearchHitDto[] = []
    for (const winner of finalWinners) {
      const snippetMatch = snippetsByRowid.get(winner.candidate.docRowid)
      if (!snippetMatch) continue
      const hit = winner.finalize(snippetMatch)
      if (hit) hits.push(hit)
    }

    const response: ProjectSearchResponseDto = {
      query: rawQuery,
      totalHits: hits.length,
      truncated,
      hits,
    }
    return reply.send(response)
  })
}

function parseSinceFilter(raw: string | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = Date.parse(trimmed)
  if (Number.isNaN(parsed)) {
    throw validationError('"since" must be an ISO 8601 datetime')
  }
  return new Date(parsed).toISOString()
}

function runMatchesFilters(
  run: Pick<typeof runs.$inferSelect, 'location' | 'createdAt'>,
  location: string | null,
  sinceIso: string | null,
): boolean {
  if (location !== null && (run.location ?? '') !== location) return false
  if (sinceIso !== null && run.createdAt < sinceIso) return false
  return true
}

function clampSearchLimit(raw: string | undefined): number {
  return Math.max(1, Math.min(parseDecimalInteger(raw) ?? 25, SEARCH_HIT_HARD_LIMIT))
}

function singleQueryString(raw: unknown, name: string): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') {
    throw validationError(`"${name}" must be specified at most once`)
  }
  return raw
}

function parseOptionalFilterString(raw: unknown, name: string): string | undefined {
  const value = singleQueryString(raw, name)
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseSearchQueryClass(raw: string | undefined): QueryClass | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const parsed = queryClassSchema.safeParse(trimmed)
  if (!parsed.success) {
    throw validationError(`Invalid queryClass "${trimmed}". Valid values: ${queryClassSchema.options.join(', ')}`)
  }
  return parsed.data
}

function parseStringArrayOrNull(raw: string | null): string[] | null {
  if (raw === null) return null
  const parsed: unknown = parseJsonColumn(raw, null)
  if (!Array.isArray(parsed)) return null
  return parsed.filter((item): item is string => typeof item === 'string')
}

function parseLocationContextOrNull(raw: string | null): LocationContext | null {
  if (raw === null) return null
  const parsed: unknown = parseJsonColumn(raw, null)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as LocationContext
}

function parseSupportedContextOrNull(raw: string | null): SearchAttributionSnapshotRow['supportedContext'] {
  if (raw === null) return null
  const parsed: unknown = parseJsonColumn(raw, null)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as SearchAttributionSnapshotRow['supportedContext']
}

function parseResearchScopeOrNull(raw: string | null): ResearchRunScope | null {
  if (raw === null) return null
  const parsed = researchRunScopeSchema.safeParse(parseJsonColumn(raw, null))
  return parsed.success ? parsed.data : null
}

function resolveAttributedSnapshotCitationState(
  targets: readonly ProjectSearchTargetAttributionDto[],
  fallback: CitationState,
): ProjectSearchTargetCitationState {
  if (targets.length === 0) return fallback
  if (targets.every(t => t.citationState === ProjectSearchTargetCitationStates['not-measured'])) {
    return ProjectSearchTargetCitationStates['not-measured']
  }
  if (targets.some(t => t.citationState === ProjectSearchTargetCitationStates.cited)) {
    return ProjectSearchTargetCitationStates.cited
  }
  if (targets.some(t => t.citationState === ProjectSearchTargetCitationStates.unchecked)) {
    return ProjectSearchTargetCitationStates.unchecked
  }
  return ProjectSearchTargetCitationStates['not-cited']
}

function parseSearchKinds(raw: string | undefined): readonly SearchHitKind[] {
  if (raw === undefined) return DEFAULT_SEARCH_HIT_KINDS
  const trimmed = raw.trim()
  if (!trimmed) return DEFAULT_SEARCH_HIT_KINDS
  const kinds: SearchHitKind[] = []
  const seen = new Set<SearchHitKind>()
  for (const part of trimmed.split(',')) {
    const token = part.trim()
    if (!token) continue
    if (token === 'all') {
      for (const kind of ALL_SEARCH_HIT_KINDS) {
        if (!seen.has(kind)) {
          seen.add(kind)
          kinds.push(kind)
        }
      }
      continue
    }
    const parsed = searchHitKindSchema.safeParse(token)
    if (!parsed.success) {
      throw validationError(`Invalid search kind "${token}". Valid kinds: ${searchHitKindSchema.options.join(', ')}, all`)
    }
    if (!seen.has(parsed.data)) {
      seen.add(parsed.data)
      kinds.push(parsed.data)
    }
  }
  if (kinds.length === 0) {
    throw validationError(`"kinds" must name at least one valid kind: ${searchHitKindSchema.options.join(', ')}, all`)
  }
  return kinds
}

// Run summary used inside the overview composite. Snapshots are intentionally
// omitted — agents that want them can call canonry_run_get with the returned id.
function summarizeRun(run: OverviewRun): RunDetailDto {
  return {
    id: run.id,
    projectId: run.projectId,
    kind: run.kind as RunDetailDto['kind'],
    status: run.status as RunDetailDto['status'],
    trigger: run.trigger as RunDetailDto['trigger'],
    location: run.location,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    error: parseRunError(run.error),
    ...(run.skippedProviders && Object.keys(run.skippedProviders).length > 0 ? { skippedProviders: run.skippedProviders } : {}),
    createdAt: run.createdAt,
  }
}

// Snapshot fields used across the overview's summarization primitives. Loaded
// once per request and reused — keeping the shape narrow lets the intelligence
// primitives accept it via structural typing.
interface OverviewSnapshot {
  queryId: string
  queryText: string | null
  /** True when this row's query is no longer tracked — its `query_id` was
   *  NULL (ON DELETE SET NULL) and no current query matched its text, so it
   *  carries a synthetic `archived:<text>` id. Archived rows are kept ONLY so
   *  the movement builders can report query-basket drift; they MUST be excluded
   *  from current-coverage rollups, scores, provider counts, and run-history
   *  trends (otherwise a query deleted after its last sweep would inflate every
   *  denominator until the next run re-baselines the basket). */
  archived: boolean
  provider: string
  model: string | null
  citationState: CitationState
  answerMentioned: boolean | null
  /** Sentiment's stored identity verdict; `wrong-subject` keeps a name match from counting. */
  mentionIdentity: MentionIdentity | null
  /** Raw LLM answer text — needed by Mention Share to scan for competitor
   *  brand mentions. Variable size; ~3-5KB per snapshot for an 80-snapshot
   *  run is ~400KB total — manageable to include in the overview payload. */
  answerText: string | null
  groundingSources: Array<{ uri: string }>
  /** Legacy mixed signal retained for raw compatibility; score readers ignore it. */
  competitorOverlap: string[]
  citedDomains: string[]
}

function loadSnapshotsByRunIds(
  app: FastifyInstance,
  runIds: readonly string[],
  queryIdByText: ReadonlyMap<string, string>,
): Map<string, OverviewSnapshot[]> {
  const result = new Map<string, OverviewSnapshot[]>()
  if (runIds.length === 0) return result
  const rows = app.db
    .select({
      runId: querySnapshots.runId,
      queryId: querySnapshots.queryId,
      queryText: querySnapshots.queryText,
      provider: querySnapshots.provider,
      model: querySnapshots.model,
      citationState: querySnapshots.citationState,
      retrievalStatus: querySnapshots.retrievalStatus,
      answerMentioned: querySnapshots.answerMentioned,
      mentionIdentity: querySnapshots.mentionIdentity,
      answerText: querySnapshots.answerText,
      rawResponse: querySnapshots.rawResponse,
      competitorOverlap: querySnapshots.competitorOverlap,
      citedDomains: querySnapshots.citedDomains,
      citedUrls: querySnapshots.citedUrls,
      citationPrefixes,
    })
    .from(querySnapshots)
    .innerJoin(runs, eq(querySnapshots.runId, runs.id))
    .innerJoin(projects, eq(runs.projectId, projects.id))
    .where(inArray(querySnapshots.runId, [...runIds]))
    .all()
  for (const row of rows) {
    const queryText = row.queryText?.trim() || null
    // Resolve the query identity. A live FK wins; otherwise fall back to the
    // currently-tracked query that shares this text (e.g. deleted + re-added
    // under a new id) — that row is still a tracked query. Only when nothing
    // matches do we mint a synthetic `archived:` id and flag the row archived.
    let queryId: string | null
    let archived = false
    if (row.queryId) {
      queryId = row.queryId
    } else if (queryText) {
      const tracked = queryIdByText.get(normalizeQueryText(queryText))
      if (tracked) {
        queryId = tracked
      } else {
        queryId = `archived:${normalizeQueryText(queryText)}`
        archived = true
      }
    } else {
      // Pre-queryText legacy orphans cannot be attributed safely. The repair
      // command can backfill query_text from audit history before this endpoint
      // can include them in comparison metadata.
      queryId = null
    }
    if (!queryId) continue
    const list = result.get(row.runId) ?? []
    list.push({
      queryId,
      queryText,
      archived,
      provider: row.provider,
      model: row.model,
      citationState: readCitationState(row),
      answerMentioned: row.answerMentioned,
      mentionIdentity: row.mentionIdentity,
      answerText: row.answerText,
      ...externalCitationEvidence(row, parseOverviewGroundingSources(row.rawResponse), parseJsonColumn<string[]>(row.citationPrefixes, [])),
      competitorOverlap: row.competitorOverlap,
    })
    result.set(row.runId, list)
  }
  return result
}

function parseOverviewGroundingSources(rawResponse: string | null): Array<{ uri: string }> {
  const parsed = parseJsonColumn<Record<string, unknown>>(rawResponse, {})
  const sources = parsed.groundingSources
  if (!Array.isArray(sources)) return []
  return sources.flatMap(source => {
    if (!source || typeof source !== 'object') return []
    const uri = (source as { uri?: unknown }).uri
    return typeof uri === 'string' ? [{ uri }] : []
  })
}

function summarizeFromSnapshots(
  snapshots: readonly OverviewSnapshot[],
): { queryCounts: ProjectOverviewQueryCountsDto; providers: ProjectOverviewProviderEntryDto[] } {
  const empty = {
    queryCounts: {
      totalQueries: 0,
      citedQueries: 0,
      notCitedQueries: 0,
      citedRate: 0,
      citationNotMeasuredQueries: 0,
      mentionedQueries: 0,
      notMentionedQueries: 0,
      mentionRate: 0,
    } as ProjectOverviewQueryCountsDto,
    providers: [] as ProjectOverviewProviderEntryDto[],
  }
  if (snapshots.length === 0) return empty

  const { totalQueries, citedQueries, mentionedQueries, citationNotMeasuredQueries = 0 } = summarizeObservedQueryCounts(snapshots)
  const perProvider = new Map<string, { cited: number; total: number; citationNotMeasured: number }>()
  for (const snap of snapshots) {
    const cited = snap.citationState === CitationStates.cited
    const bucket = perProvider.get(snap.provider) ?? { cited: 0, total: 0, citationNotMeasured: 0 }
    bucket.total += 1
    if (cited) bucket.cited += 1
    if (!isCitationStateMeasured(snap.citationState)) bucket.citationNotMeasured += 1
    perProvider.set(snap.provider, bucket)
  }

  // A query none of whose answers carries sources is neither cited nor not cited.
  const citationMeasuredQueries = totalQueries - citationNotMeasuredQueries
  const notCitedQueries = citationMeasuredQueries - citedQueries
  const citedRate = citationMeasuredQueries === 0
    ? (totalQueries === 0 ? 0 : null)
    : Number((citedQueries / citationMeasuredQueries).toFixed(4))

  const notMentionedQueries = totalQueries - mentionedQueries
  const mentionRate = totalQueries === 0 ? 0 : Number((mentionedQueries / totalQueries).toFixed(4))

  const providers: ProjectOverviewProviderEntryDto[] = [...perProvider.entries()]
    .map(([provider, { cited, total, citationNotMeasured }]) => ({
      provider,
      cited,
      total,
      citationNotMeasured,
      citedRate: total === citationNotMeasured ? null : Number((cited / (total - citationNotMeasured)).toFixed(4)),
    }))
    .sort((a, b) => a.provider.localeCompare(b.provider))

  return {
    queryCounts: {
      totalQueries,
      citedQueries,
      notCitedQueries,
      citedRate,
      citationNotMeasuredQueries,
      mentionedQueries,
      notMentionedQueries,
      mentionRate,
    },
    providers,
  }
}

function summarizeTransitionsFromSnapshots(
  latest: readonly OverviewSnapshot[],
  previous: readonly OverviewSnapshot[],
  since: string | null,
): ProjectOverviewTransitionsDto {
  if (!since || previous.length === 0) {
    return { since: null, gained: 0, lost: 0, emerging: 0 }
  }
  const buildMap = (snaps: readonly OverviewSnapshot[]): Map<string, boolean> => {
    const m = new Map<string, boolean>()
    for (const s of snaps) {
      // An answer without sources observed nothing about citation, so it can
      // neither gain nor lose one; a query only it answered is absent here.
      if (!isCitationStateMeasured(s.citationState)) continue
      const cited = s.citationState === CitationStates.cited
      if (!m.has(s.queryId) || cited) m.set(s.queryId, cited)
    }
    return m
  }
  const latestMap = buildMap(latest)
  const previousMap = buildMap(previous)

  let gained = 0
  let lost = 0
  let emerging = 0
  for (const [queryId, latestCited] of latestMap) {
    const previousCited = previousMap.get(queryId)
    if (previousCited === undefined) {
      if (latestCited) emerging += 1
      continue
    }
    if (latestCited && !previousCited) gained += 1
    else if (!latestCited && previousCited) lost += 1
  }

  return { since, gained, lost, emerging }
}

/**
 * Aggregate GSC per-query impressions over the last 28 days and hand the
 * top 100 to `buildSuggestedQueries`. The SQL-side cap keeps a long-tail
 * basket (10K+ unique queries is normal for a real GSC property) from
 * loading into the JS helper just to be sliced down to ~10 rows for the
 * UI. Position is impressions-weighted so heavy-hitter snapshots dominate
 * the average — matches what GSC itself reports per query.
 */
function buildSuggestedQueriesFromGsc(
  app: FastifyInstance,
  projectId: string,
  trackedQueries: readonly string[],
): SuggestedQueriesSummaryDto {
  // 28-day window mirrors GSC's default reporting horizon, ANCHORED on the last
  // day Google published rather than on the clock. Google publishes on a delay,
  // so a now-anchored 28 days delivers about 25 — and this surface gates an
  // impression floor, so the missing days do not just shrink a number: a query
  // that clears the floor across the true window can fall under it and be
  // withheld from the basket entirely. Measured on canonry.ai, "new york ai
  // marketing agency" (16 impressions) was suppressed exactly this way.
  const suggestionWindow = resolveGscWindowDays(
    28,
    readLatestGscDataDate(app.db, projectId),
    new Date().toISOString().slice(0, 10),
  )
  const cutoff = suggestionWindow.startDate ?? ''

  // Prefer Google's un-dimensioned per-query rows. This surface both ORDERS by
  // impressions and gates an eligibility floor on them, so the `page` fan-out
  // in `gsc_search_data` does more than inflate a number here: it promotes
  // multi-page-ranking queries over single-page ones and admits queries that
  // are genuinely below the floor. Falls back to the legacy page-summed
  // aggregate for windows the accurate fetch has not covered.
  // Grouped by (date, query), NOT query: the merge decides source per day, so a
  // query whose backfill has only reached the recent days keeps its legacy days
  // instead of having the whole window replaced by the short accurate one.
  // Same upper bound on both sources. The merge picks a source PER DAY, so an
  // asymmetric range would let a dimensioned-only day past the window's end
  // into a basket the other source cannot balance.
  const windowEnd = suggestionWindow.endDate ?? '9999-12-31'
  const merged = mergeGscQueryTotalsWithFallback(
    readGscQueryDailyRows(app.db, projectId, cutoff, windowEnd),
    readGscQueryDailyFallbackRows(app.db, projectId, cutoff, windowEnd),
  )

  const gscRows: SuggestedQueryGscRow[] = merged
    .filter(r => r.impressions > 0)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 100)
    .map(r => ({
      query: r.query,
      impressions: r.impressions,
      clicks: r.clicks,
      avgPosition: r.position,
    }))

  return buildSuggestedQueries(gscRows, { trackedQueries })
}

function buildIndexCoverageScore(app: FastifyInstance, projectId: string): ScoreSummaryDto {
  const tooltip = 'Percentage of inspected URLs currently indexed. Google Search Console is preferred when available, otherwise Bing Webmaster Tools is used.'
  const empty: ScoreSummaryDto = {
    label: 'Index Coverage',
    value: 'No data',
    delta: 'Connect GSC or Bing',
    tone: 'neutral',
    description: 'Connect Google Search Console or Bing Webmaster Tools and inspect your sitemap to populate coverage.',
    tooltip,
    trend: [],
  }

  const gscRow = app.db
    .select()
    .from(gscCoverageSnapshots)
    .where(eq(gscCoverageSnapshots.projectId, projectId))
    .orderBy(desc(gscCoverageSnapshots.date))
    .limit(1)
    .get()
  // Kept history of a disconnected site is not today's coverage.
  const bingRow = keptSearchHistory(app.db, 'bing', projectId) ? undefined : app.db
    .select()
    .from(bingCoverageSnapshots)
    .where(eq(bingCoverageSnapshots.projectId, projectId))
    .orderBy(desc(bingCoverageSnapshots.date))
    .limit(1)
    .get()

  const chosen = pickIndexCoverageRow(gscRow, bingRow)
  if (!chosen) return empty

  const total = chosen.indexed + chosen.notIndexed
  if (total === 0) return empty

  // Bing has no per-URL inspection history, so deindexed only applies to Google.
  const deindexed = chosen.provider === 'Google'
    ? countGoogleDeindexedUrls(app, projectId)
    : 0

  const percentage = (chosen.indexed / total) * 100
  // Newly deindexed URLs are a hard signal — they used to be indexed and now aren't.
  // Surface as negative regardless of headline percentage so the gauge matches the
  // previous client-side behavior. Mirror /google/gsc/coverage's deindexed accounting.
  const tone: MetricTone = deindexed > 0
    ? 'negative'
    : percentage >= 90 ? 'positive'
    : percentage >= 70 ? 'caution'
    : 'negative'
  const notIndexedLabel = chosen.notIndexed === 1 ? 'URL is' : 'URLs are'
  const deindexedLabel = deindexed === 1 ? 'URL' : 'URLs'

  return {
    label: 'Index Coverage',
    value: formatPercent(chosen.indexed / total),
    delta: `${chosen.provider} · ${chosen.indexed} of ${total} indexed`,
    tone,
    description: deindexed > 0
      ? `${deindexed} deindexed ${deindexedLabel} detected in the latest Google Search Console inspection.`
      : `${chosen.notIndexed} ${notIndexedLabel} not indexed in ${chosen.provider === 'Google' ? 'Google Search Console' : 'Bing Webmaster Tools'}.`,
    tooltip,
    trend: [],
    progress: roundRatio(percentage, RatioUnits.percent),
  }
}

/**
 * Walk this project's GSC URL inspection history and count URLs whose latest
 * inspection flipped to non-indexed after a previous indexed reading. Mirrors
 * the deindexed computation in `GET /projects/:name/google/gsc/coverage` so
 * the two surfaces report the same number.
 */
function countGoogleDeindexedUrls(app: FastifyInstance, projectId: string): number {
  const rows = app.db
    .select({
      url: gscUrlInspections.url,
      indexingState: gscUrlInspections.indexingState,
      inspectedAt: gscUrlInspections.inspectedAt,
    })
    .from(gscUrlInspections)
    .where(eq(gscUrlInspections.projectId, projectId))
    .orderBy(desc(gscUrlInspections.inspectedAt))
    .all()

  if (rows.length === 0) return 0

  // Collapse http:// / https:// duplicates per coverage endpoint's logic.
  const canonicalUrl = (url: string) => url.replace(/^http:\/\//, 'https://')
  const historyByUrl = new Map<string, typeof rows>()
  for (const row of rows) {
    const key = canonicalUrl(row.url)
    const list = historyByUrl.get(key)
    if (list) list.push(row)
    else historyByUrl.set(key, [row])
  }

  let deindexed = 0
  for (const history of historyByUrl.values()) {
    if (history.length < 2) continue
    const latest = history[0]!
    const previous = history[1]!
    if (
      previous.indexingState === 'INDEXING_ALLOWED' &&
      latest.indexingState !== 'INDEXING_ALLOWED'
    ) {
      deindexed++
    }
  }
  return deindexed
}

function pickIndexCoverageRow(
  gsc: typeof gscCoverageSnapshots.$inferSelect | undefined,
  bing: typeof bingCoverageSnapshots.$inferSelect | undefined,
): { provider: 'Google' | 'Bing'; indexed: number; notIndexed: number } | null {
  if (gsc && (gsc.indexed + gsc.notIndexed) > 0) {
    return { provider: 'Google', indexed: gsc.indexed, notIndexed: gsc.notIndexed }
  }
  if (bing && (bing.indexed + bing.notIndexed) > 0) {
    return { provider: 'Bing', indexed: bing.indexed, notIndexed: bing.notIndexed }
  }
  if (gsc) return { provider: 'Google', indexed: gsc.indexed, notIndexed: gsc.notIndexed }
  if (bing) return { provider: 'Bing', indexed: bing.indexed, notIndexed: bing.notIndexed }
  return null
}

function buildRunStatusScore(allRuns: readonly OverviewRun[]): ScoreSummaryDto {
  const tooltip = 'Current execution state of visibility sweeps. Shows the status of the most recent run and total run count.'
  if (allRuns.length === 0) {
    return {
      label: 'Run Status',
      value: 'None',
      delta: 'No runs yet',
      tone: 'neutral',
      description: 'Run an AI Visibility check to start tracking.',
      tooltip,
      trend: [],
    }
  }

  const latestVisibility = allRuns.find(r => r.kind === RunKinds['answer-visibility'])
  const latest = latestVisibility ?? allRuns[0]!

  const value = latest.status === RunStatuses.completed ? 'Healthy'
    : latest.status === RunStatuses.running ? 'Running'
    : latest.status === RunStatuses.queued ? 'Queued'
    : latest.status === RunStatuses.partial ? 'Partial'
    : 'Failed'

  const tone: MetricTone = latest.status === RunStatuses.completed ? 'positive'
    : latest.status === RunStatuses.failed ? 'negative'
    : latest.status === RunStatuses.partial ? 'caution'
    : 'neutral'

  const visibilityRunCount = allRuns.filter(r => r.kind === RunKinds['answer-visibility']).length
  const syncRunCount = allRuns.length - visibilityRunCount
  const delta = syncRunCount > 0
    ? `${visibilityRunCount} visibility · ${syncRunCount} sync`
    : `${visibilityRunCount} visibility run${visibilityRunCount === 1 ? '' : 's'}`

  return {
    label: 'Run Status',
    value,
    delta,
    tone,
    description: `Latest run ${value.toLowerCase()}. ${allRuns.length} total run${allRuns.length === 1 ? '' : 's'}.`,
    tooltip,
    trend: [],
  }
}

const ATTENTION_INSIGHT_LIMIT = 5

function buildAttentionItems(
  insightRows: readonly (typeof insights.$inferSelect)[],
  allRuns: readonly OverviewRun[],
): AttentionItemDto[] {
  const items: AttentionItemDto[] = []

  for (const row of insightRows) {
    if (row.severity !== 'critical' && row.severity !== 'high') continue
    if (items.length >= ATTENTION_INSIGHT_LIMIT) break
    items.push({
      id: `insight_${row.id}`,
      tone: row.severity === 'critical' ? 'negative' : 'caution',
      title: row.title,
      detail: row.query ? `On query: ${row.query}` : '',
      actionLabel: row.severity === 'critical' ? 'Critical' : 'High',
      href: `#insight-${row.id}`,
    })
  }

  // Surface a stale-visibility hint when integration syncs ran more recently
  // than the latest visibility sweep — the dashboard's existing rule.
  //
  // INTEGRATION_SYNC_KINDS is an explicit allowlist (not "everything that
  // isn't answer-visibility"): discovery runs (`aeo-discover-*`) and site
  // audits are NOT syncs, so an active discovery session would otherwise
  // spuriously trigger "integration syncs have run since." Keep this list
  // tight to what literally pulls upstream third-party data.
  const sortedRuns = [...allRuns].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const latestVisRun = sortedRuns.find(r => r.kind === RunKinds['answer-visibility'])
  const latestSyncRun = sortedRuns.find(r => INTEGRATION_SYNC_KINDS.has(r.kind))
  if (latestVisRun && latestSyncRun) {
    const visibilityAge = new Date(latestSyncRun.createdAt).getTime() - new Date(latestVisRun.createdAt).getTime()
    const ONE_DAY = 24 * 60 * 60 * 1000
    if (visibilityAge > ONE_DAY) {
      items.push({
        id: 'stale_visibility',
        tone: 'caution',
        title: 'Stale visibility data',
        detail: `Last AI Visibility check was ${latestVisRun.createdAt}; integration syncs have run since.`,
        actionLabel: 'Stale',
        href: '#runs',
      })
    }
  }

  return items
}

function formatProject(row: typeof projects.$inferSelect, negativeReviewMaxStars: number | null): ProjectDto {
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName,
    canonicalDomain: row.canonicalDomain,
    ownedDomains: row.ownedDomains,
    ownedUrlPrefixes: row.ownedUrlPrefixes,
    aliases: row.aliases,
    qualifiedAliases: row.qualifiedAliases,
    country: row.country,
    language: row.language,
    tags: row.tags,
    labels: row.labels,
    providers: row.providers,
    providerModels: row.providerModels,
    providerDispatchModes: row.providerDispatchModes,
    measurement: row.measurement,
    locations: row.locations,
    defaultLocation: row.defaultLocation,
    autoExtractBacklinks: row.autoExtractBacklinks,
    negativeReviewMaxStars,
    siteAuditMaxPages: row.siteAuditMaxPages ?? null,
    siteAuditDomains: row.siteAuditDomains,
    competitorAutoAliases: row.competitorAutoAliases,
    configSource: row.configSource,
    configRevision: row.configRevision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

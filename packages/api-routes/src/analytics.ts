import { competitorCitationDomains, competitorLinkColumns } from './competitor-citations.js'
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { filterTrackedSnapshots, groupRunsByCreatedAt, pickGroupRepresentative, projects, querySnapshots, runs, queries, queryBasketVersions, competitors, domainClassifications, type DatabaseClient } from '@canonry/canonry-db'
import {
  parseDecimalInteger,
  AI_PROVIDER_INFRA_DOMAINS, categorizeSource, categoryLabel, CitationStates, CitedUrlCaptureStatuses, combineCitationStates, findOwnedUrlPrefix,
  isCitationStateMeasured, readCitationState,
  classifySurfaceFromCategory, ownedUrlEvidenceByHost, ownValue, SurfaceClasses, surfaceClassFromCompetitorType, surfaceClassLabel,
  effectiveDomains, emptyGapAnalysis, evaluateModelPointerExposure, normalizeProjectDomain, parseWindow, RunKinds, RunStatuses,
  RunTriggers, windowCutoff, validationError, notFound, compileBrandAliases, hostMatchesAnyDomain, hostMatchesDomain,
  hostOf, matcherMatchesText, normalizeQueryText, queryClassFilterSchema, sourceBreakdownQuerySchema, answerProseForMentions,
  prepareBrandMatchText, LATEST_RUN_ID, parseRunIdFilter, SOURCE_BREAKDOWN_COUNT_UNITS, SOURCE_CATEGORY_TOP_DOMAIN_LIMIT, RatioUnits, roundRatio, isOpenRouterRoute,
} from '@canonry/canonry-contracts'
import type {
  BrandMetricsDto, CitationState, GapAnalysisDto, SourceBreakdownDto,
  TimeBucket, TrendDirection, GapQuery, GapCategory,
  SourceCategory, SourceCategoryAnswerCount, SourceCategoryCount, ProviderMetric, QueryChangeEvent, QueryClass,
  RankedSourceList, SourceRankEntry, SurfaceClass, SurfaceClassCount, ModelEvidenceState,
  ModelExposureWindow, ModelPointerChangeDisclosure, ModelServiceMismatch, ExecutionIdentityChangeEvent,
  WindowChange, WindowRateChange,
} from '@canonry/canonry-contracts'
import { buildMentionShare, type MentionShareCompetitor } from '@canonry/canonry-intelligence'
import { mentionShareCompetitors as mentionShareCompetitorsFor, projectQueryClassifier } from './mention-share-inputs.js'
import { latestSweepRuns, planQueryClassesByRun, pooledRunIds, readCompetitorIdentityChangedAt, readCompetitorSetChangedAt } from './competitor-landscape.js'
import { assertTopicsSupported, EMPTY_TOPIC_MESSAGE, readQueryTopicMembership, readQueryTopicScope, type QueryTopicScope } from './query-topics.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import { compileSnapshotMentionResolver, isScopedRun, notProbeRun, notScopedRun, resolveProject } from './helpers.js'
import { buildModelAttribution, buildServedModelAttribution } from './analytics-model-attribution.js'
import {
  classifyModelEvidence, classifyServedModelEvidence, modelEvidenceMismatched, type ModelEvidenceValue,
} from './model-evidence.js'
import { incompleteMeasurementRuns, measurementRunCompleteness, plannedMeasurementRun } from './measurement-run-completeness.js'
import { competitorIdentityColumns } from './competitor-writes.js'
import { readStoredGroundingSources } from './snapshot-competitor-refresh.js'

// A plan run that did not fill every slot its manifest promised has not
// measured the plan. Folding its rows into a rate or a "latest sweep"
// classification anyway would state a conclusion about questions nobody
// answered — the same partial-denominator error run-coordinator and the
// notifier already refuse to make. A spot check (a list of queries, or a
// slice of a plan) measured part of the basket on purpose, so it is never a
// whole sweep either, planned or not.
export function measuredWhole(
  db: DatabaseClient,
  run: Pick<typeof runs.$inferSelect, 'id' | 'queries' | 'measurementScope'>,
): boolean {
  if (isScopedRun(run)) return false
  const completeness = measurementRunCompleteness(db, run.id)
  return !completeness.planned || completeness.complete
}

export async function analyticsRoutes(app: FastifyInstance) {
  type Filters = {
    window?: string; queryClass?: string; topic?: string; limit?: string; offset?: string
    runId?: string; lastSweeps?: string; includeByQuery?: string
  }
  // A run may occur in all three reports. Read its immutable manifest and
  // current completion state once per request, never across requests.
  function selection(request: { params: { name: string }; query: Filters }) {
    const project = resolveProject(app.db, request.params.name)
    const window = parseWindow(request.query.window)
    const cutoff = windowCutoff(window)
    const cache = new Map<string, boolean>()
    function whole(run: typeof runs.$inferSelect) {
      // These queries already select the manifest. Simple sweeps have no
      // frozen execution slots, so they need no per-run completeness query.
      if (run.measurementPlanVersionId === null && run.measurementManifest === null) return !isScopedRun(run)
      const known = cache.get(run.id)
      if (known !== undefined) return known
      const complete = measuredWhole(app.db, run)
      cache.set(run.id, complete)
      return complete
    }
    // A composite must classify gaps from the same sweeps and cutoff as its
    // metrics and sources. Only standalone sources can request individual runs.
    let selected: (typeof runs.$inferSelect)[] | undefined
    function windowRuns(ids?: string[]) {
      if (!ids && selected) return selected
      const rows = app.db.select().from(runs)
        .where(and(
          eq(runs.projectId, project.id),
          eq(runs.kind, RunKinds['answer-visibility']),
          inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
          notProbeRun(),
          cutoff ? gte(runs.createdAt, cutoff) : undefined,
          ids ? inArray(runs.id, ids) : undefined,
        ))
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .all()
        .filter(whole)
      if (!ids) selected = rows
      return rows
    }
    return { project, filters: request.query, window, cutoff, whole, windowRuns }
  }
  type Selection = ReturnType<typeof selection>
  app.get<{ Params: { name: string }; Querystring: Omit<Filters, 'runId' | 'lastSweeps'> }>(
    '/projects/:name/analytics/report', async request => {
      const { window, queryClass, topic, limit, offset, includeByQuery } = request.query
      const read = selection({ params: request.params, query: { window, queryClass, topic, limit, offset, includeByQuery } })
      return { metrics: metrics(read), gaps: gaps(read), sources: sources(read) }
    },
  )

  // GET /projects/:name/analytics/metrics — citation rate trends.
  // `?queryClass=branded|non-brand` reads one class's answers only, classified
  // from the query text like mention share; omitted (`all`) pools both.
  // `?topic=` narrows every rate, bucket and change to one topic's queries.
  app.get<{
    Params: { name: string }
    Querystring: { window?: string; queryClass?: string; topic?: string }
  }>('/projects/:name/analytics/metrics', async request => metrics(selection(request)))

  function metrics({ project, filters, window, cutoff, windowRuns }: Selection): BrandMetricsDto {
    const classifyQuery = projectQueryClassifier(project)
    const mentionShareScope = classifyQuery ? 'non-brand' as const : 'pooled' as const
    const parsedQueryClass = queryClassFilterSchema.safeParse(filters.queryClass ?? 'all')
    if (!parsedQueryClass.success) {
      throw validationError('"queryClass" must be one of: all, branded, non-brand', { issues: parsedQueryClass.error.issues })
    }
    const queryClass = parsedQueryClass.data
    // A published v2 plan stores each query's class on its assignments, and the
    // class-aware reads count it there. This route classifies text, so it would
    // disagree with them; the visibility report is that project's split trend.
    if (queryClass !== 'all' && activeMeasurementPlan(app.db, project.id)?.plan.schemaVersion === 2) {
      throw validationError(
        `Query class "${queryClass}" on a published measurement plan follows its assignments. Read the split from GET /projects/${project.name}/visibility-report, or omit queryClass for pooled trends.`,
      )
    }
    if (queryClass !== 'all' && !classifyQuery) {
      throw validationError(
        `Query class "${queryClass}" needs a brand name or alias on this project. Add one, or omit queryClass for pooled trends.`,
      )
    }
    // Branded or non-brand only. Every rate below reads this one set, so no
    // figure in the response pools the two classes unless `all` asked for it.
    const inQueryClass = (text: string | null | undefined): boolean =>
      queryClass === 'all' || classifyQuery!(text) === queryClass

    // One topic's current queries (Simple projects only), placed the way
    // visibility-stats places them: by query row, or by text for an answer
    // whose row was replaced. A query that left tracking keeps its recorded
    // topic, so its basket changes and kept answers stay in exactly one topic.
    // It narrows like the class filter, beside it.
    const topicRef = filters.topic
    // An empty `topic` is a caller's mistake, never "no filter".
    if (topicRef !== undefined && topicRef.trim() === '') throw validationError(EMPTY_TOPIC_MESSAGE)
    let topicScope: QueryTopicScope | undefined
    if (topicRef !== undefined) {
      assertTopicsSupported(app.db, project)
      const tracked = app.db
        .select({ id: queries.id, query: queries.query })
        .from(queries)
        .where(eq(queries.projectId, project.id))
        .all()
      topicScope = readQueryTopicScope(app.db, project.id, topicRef, tracked, readQueryTopicMembership(app.db, project.id, tracked))
    }
    const inTopicKey = (key: string): boolean => !topicScope || topicScope.hasKey(key)
    const topic = topicScope ? { topic: topicScope.filter } : {}

    const projectRuns = windowRuns().slice().reverse()

    if (projectRuns.length === 0) {
      return {
        window,
        mentionShareScope,
        queryClass,
        ...topic,
        buckets: [],
        overall: { citationRate: 0, cited: 0, total: 0, citationNotMeasured: 0, citedTotal: 0, mentionRate: 0, mentionedCount: 0 },
        byProvider: {},
        trend: 'stable',
        mentionTrend: 'stable',
        windowChange: { citationRate: null, mentionRate: null, mentionShare: null },
        queryChanges: [],
        basketChanges: [],
        executionIdentityChanges: [],
        referenceBasketRevision: null,
        modelAttribution: {},
        servedModelAttribution: {},
        modelServiceMismatch: {},
        modelPointerChanges: {},
        competitorIdentityChangedAt: readCompetitorIdentityChangedAt(app.db, project.id),
        competitorSetChangedAt: readCompetitorSetChangedAt(app.db, project.id),
      } satisfies BrandMetricsDto
    }

    const runIds = projectRuns.map(r => r.id)

    // Fetch query creation dates for the pre-basket fallback, and text so a
    // snapshot whose `query_id` was nulled by a delete still resolves an identity.
    const projectQueries = app.db
      .select({ id: queries.id, query: queries.query, createdAt: queries.createdAt })
      .from(queries)
      .where(eq(queries.projectId, project.id))
      .all()
    const queryCreatedAt = new Map(projectQueries.map(q => [q.id, q.createdAt]))
    const queryTextById = new Map(projectQueries.map(q => [q.id, q.query]))

    // Recorded query-set versions. The reference basket is the current one:
    // the set the project is measuring now, which is what the trend line has to
    // hold constant to be a trend at all.
    const basketRevisions = app.db
      .select()
      .from(queryBasketVersions)
      .where(eq(queryBasketVersions.projectId, project.id))
      .orderBy(queryBasketVersions.revision)
      .all()
      .map(row => ({
        revision: row.revision,
        createdAt: row.createdAt,
        members: JSON.parse(row.membersJson) as string[],
      }))
    const latestBasket = basketRevisions.at(-1) ?? null
    const referenceBasket = latestBasket ? new Set(latestBasket.members) : undefined

    const loadedSnapshots = app.db
      .select({
        runId: querySnapshots.runId,
        queryId: querySnapshots.queryId,
        queryText: querySnapshots.queryText,
        provider: querySnapshots.provider,
        model: querySnapshots.model,
        servedModel: querySnapshots.servedModel,
        citationState: querySnapshots.citationState,
        retrievalStatus: querySnapshots.retrievalStatus,
        answerMentioned: querySnapshots.answerMentioned,
        mentionIdentity: querySnapshots.mentionIdentity,
        answerText: querySnapshots.answerText,
      })
      .from(querySnapshots)
      .where(inArray(querySnapshots.runId, runIds))
      .all()

    // Both sides of a model change must describe the same query population.
    // Deleting a query nulls query_id. Its old answers rejoin by normalized
    // text only when the current recorded basket contains that query again.
    function snapshotScope({ queryId, queryText }: Pick<typeof querySnapshots.$inferSelect, 'queryId' | 'queryText'>) {
      const trackedText = queryId ? queryTextById.get(queryId) : undefined
      const basketKey = normalizeQueryText(queryText ?? trackedText ?? '') || queryId || ''
      if (queryId === null && (queryText === null || !referenceBasket?.has(basketKey))) return null
      const classification = classifyQuery ? classifyQuery(trackedText ?? queryText) : null
      if (queryClass !== 'all' && classification !== queryClass) return null
      if (topicScope && !(queryId !== null ? topicScope.queryIds.has(queryId) : topicScope.hasKey(basketKey))) return null
      return { queryClass: classification, basketKey }
    }

    // Resolve answerMentioned for each snapshot (handles null/legacy data)
    const mentionResolver = compileSnapshotMentionResolver(project)
    const runCreatedAt = new Map(projectRuns.map(run => [run.id, run.createdAt]))
    const runBasketRevision = new Map(projectRuns.map(run => [run.id, run.queryBasketRevision ?? null]))
    const allSnapshots = loadedSnapshots.flatMap(s => {
      const scope = snapshotScope(s)
      if (!scope) return []
      return [{
        ...s,
        ...scope,
        // Engines with no sources include legacy rows stored as not-cited.
        citationState: readCitationState(s),
        runCreatedAt: runCreatedAt.get(s.runId)!,
        resolvedMentioned: mentionResolver.mentioned(s),
        runBasketRevision: runBasketRevision.get(s.runId) ?? null,
      }]
    })
    const mentionShareCompetitors = mentionShareCompetitorsFor(
      app.db
        .select(competitorIdentityColumns)
        .from(competitors)
        .where(eq(competitors.projectId, project.id))
        .orderBy(competitors.domain)
        .all(),
    )

    // Overall metrics
    const overall = computeProviderMetric(allSnapshots)

    // Per-provider metrics
    const byProvider = Object.create(null) as Record<string, ProviderMetric>
    const providers = new Set(allSnapshots.map(s => s.provider))
    for (const p of providers) {
      byProvider[p] = computeProviderMetric(allSnapshots.filter(s => s.provider === p))
    }

    // Time buckets — size based on actual data span, not the selected window
    const earliest = new Date(projectRuns[0]!.createdAt)
    const latest = new Date(projectRuns[projectRuns.length - 1]!.createdAt)
    const spanDays = Math.max(1, Math.ceil((latest.getTime() - earliest.getTime()) / 86_400_000))
    const bucketSize = bucketSizeForSpan(spanDays)
    const buckets = computeBuckets(
      allSnapshots,
      projectRuns,
      bucketSize,
      queryCreatedAt,
      mentionShareCompetitors,
      referenceBasket,
      classifyQuery !== null,
    )

    // Model observations are evidence, not configuration. To avoid a false
    // "first seen" transition at the start of a bounded window, anchor each
    // in-window provider to its latest pre-cutoff logical sweep. Provider
    // absence remains absent evidence rather than a fabricated unknown state,
    // and an anchor-derived transition is reported with the anchor's own
    // observation time so a consumer dates it to the range between the two
    // sweeps instead of claiming it happened inside the window.
    const anchors = Object.create(null) as Record<string, ModelEvidenceState>
    const anchorObservedAt = Object.create(null) as Record<string, string>
    const anchorUnavailable = new Set<string>()
    // The served series anchors independently: a pre-window sweep can observe a
    // provider while carrying no served id at all (it predates capture), and
    // that is an absent observation, not an anchor.
    const servedAnchors = Object.create(null) as Record<string, ModelEvidenceState>
    const servedAnchorObservedAt = Object.create(null) as Record<string, string>
    const servedAnchorUnavailable = new Set<string>()
    if (cutoff && providers.size > 0) {
      // Narrow to this project's runs FIRST (`idx_runs_project`), then read
      // snapshots by run id (`idx_snapshots_run`). Selecting snapshots by
      // provider instead makes SQLite scan the whole `idx_snapshots_provider_model`
      // partition — every project, all history — plus a temp b-tree sort, which
      // blocks the synchronous driver for hundreds of ms per provider. This
      // shape is index-driven by construction, so it does not depend on the
      // planner having ANALYZE statistics.
      const anchorRunPredicate = and(
        eq(runs.projectId, project.id),
        eq(runs.kind, RunKinds['answer-visibility']),
        inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
        notProbeRun(),
        notScopedRun(),
        lt(runs.createdAt, cutoff),
      )
      // Walk pre-window logical sweeps newest-first and stop as soon as every
      // in-window provider is anchored — normally the first sweep. The bound is
      // a sweep count, not a calendar span, so it scales with the project's own
      // cadence instead of silently dropping a real change on a slow-sweeping
      // project. Reading every pre-cutoff run's snapshots up front would be
      // read amplification: only the newest sweep observing a provider matters.
      const anchorSweepTimes = app.db
        .selectDistinct({ createdAt: runs.createdAt })
        .from(runs)
        .where(anchorRunPredicate)
        .orderBy(desc(runs.createdAt))
        // One past the bound: the extra row only answers "is there more history
        // beyond the bound?", so a project with exactly the bound's worth of
        // sweeps is reported as conclusive rather than as maybe-truncated.
        .limit(ANCHOR_SWEEP_SCAN_LIMIT + 1)
        .all()
        .map(row => row.createdAt)
      const anchorScanTruncated = anchorSweepTimes.length > ANCHOR_SWEEP_SCAN_LIMIT
      if (anchorScanTruncated) anchorSweepTimes.length = ANCHOR_SWEEP_SCAN_LIMIT

      if (anchorSweepTimes.length > 0) {
        const anchorRuns = app.db
          .select({ id: runs.id, createdAt: runs.createdAt, planned: plannedMeasurementRun })
          .from(runs)
          .where(and(anchorRunPredicate, gte(runs.createdAt, anchorSweepTimes[anchorSweepTimes.length - 1]!)))
          .all()
        // Same-timestamp `--all-locations` runs collapse into one logical sweep.
        const runsBySweep = new Map<string, typeof anchorRuns>()
        for (const run of anchorRuns) {
          const group = runsBySweep.get(run.createdAt) ?? []
          group.push(run)
          runsBySweep.set(run.createdAt, group)
        }

        const pending = new Set(providers)
        const servedPending = new Set(providers)
        // The served anchor rides the sweeps the configured search already
        // visits — it never extends the scan. Widening the walk until every
        // provider has a SERVED anchor would make each request read all
        // `ANCHOR_SWEEP_SCAN_LIMIT` sweeps for the whole rollout period, since
        // pre-capture sweeps can never satisfy it. A served anchor the visited
        // sweeps did not supply is reported as unavailable, not invented.
        let visitedSweeps = 0
        for (const observedAt of anchorSweepTimes) {
          if (pending.size === 0) break
          visitedSweeps += 1
          const group = runsBySweep.get(observedAt) ?? []
          // Check frozen slots only for sweeps the search actually visits.
          const incomplete = incompleteMeasurementRuns(app.db, group.filter(run => run.planned).map(run => run.id))
          const runIds = group.filter(run => !incomplete.has(run.id)).map(run => run.id)
          if (!runIds.length) continue

          const modelsByProvider = new Map<string, ModelEvidenceValue[]>()
          const servedByProvider = new Map<string, string[]>()
          for (const snapshot of app.db
            .select({
              queryId: querySnapshots.queryId,
              queryText: querySnapshots.queryText,
              provider: querySnapshots.provider,
              model: querySnapshots.model,
              servedModel: querySnapshots.servedModel,
            })
            .from(querySnapshots)
            .where(inArray(querySnapshots.runId, runIds))
            .all()) {
            if (!snapshotScope(snapshot)) continue
            if (pending.has(snapshot.provider)) {
              const models = modelsByProvider.get(snapshot.provider) ?? []
              models.push(snapshot.model)
              modelsByProvider.set(snapshot.provider, models)
            }
            const servedModel = snapshot.servedModel?.trim()
            if (servedModel && servedPending.has(snapshot.provider)) {
              const servedModels = servedByProvider.get(snapshot.provider) ?? []
              servedModels.push(servedModel)
              servedByProvider.set(snapshot.provider, servedModels)
            }
          }

          for (const [provider, models] of modelsByProvider) {
            anchors[provider] = classifyModelEvidence(models)
            anchorObservedAt[provider] = observedAt
            pending.delete(provider)
          }
          for (const [provider, servedModels] of servedByProvider) {
            servedAnchors[provider] = classifyServedModelEvidence(servedModels)
            servedAnchorObservedAt[provider] = observedAt
            servedPending.delete(provider)
          }
        }

        // Only a bound we actually hit is inconclusive. Exhausting a project's
        // shorter history means the provider truly has no pre-window evidence.
        if (anchorScanTruncated) {
          for (const provider of pending) anchorUnavailable.add(provider)
        }
        // Served history is inconclusive whenever pre-window sweeps remained
        // unread — either the scan bound cut them off, or the configured search
        // stopped early and never looked at them.
        if (anchorScanTruncated || visitedSweeps < anchorSweepTimes.length) {
          for (const provider of servedPending) servedAnchorUnavailable.add(provider)
        }
      }
    }
    const modelAttribution = buildModelAttribution({
      observations: allSnapshots.map(snapshot => ({
        runId: snapshot.runId,
        runCreatedAt: snapshot.runCreatedAt,
        provider: snapshot.provider,
        model: snapshot.model,
      })),
      anchors,
      anchorObservedAt,
      anchorUnavailable,
      bucketStartFor: observedAt => bucketStartDateFor(observedAt, earliest, bucketSize),
    })

    // The served series is built from the SAME sweeps but only from snapshots
    // that carry a served id. Dropping the rest before grouping is what makes
    // the two series independent: a window entirely predating capture produces
    // `{}` here and leaves `modelAttribution` byte-identical to what it was
    // before served capture existed.
    const servedModelAttribution = buildServedModelAttribution({
      observations: allSnapshots.flatMap(snapshot => {
        const servedModel = snapshot.servedModel?.trim()
        if (!servedModel) return []
        return [{
          runId: snapshot.runId,
          runCreatedAt: snapshot.runCreatedAt,
          provider: snapshot.provider,
          model: servedModel,
        }]
      }),
      anchors: servedAnchors,
      anchorObservedAt: servedAnchorObservedAt,
      anchorUnavailable: servedAnchorUnavailable,
      bucketStartFor: observedAt => bucketStartDateFor(observedAt, earliest, bucketSize),
    })

    // A provider can stop reporting served IDs. Compare only the same sweep,
    // since a later configuration may have changed in the meantime.
    const modelServiceMismatch = Object.create(null) as Record<string, ModelServiceMismatch>
    for (const [provider, served] of Object.entries(servedModelAttribution)) {
      const configured = ownValue(modelAttribution, provider)?.latestObservation
      if (!configured || configured.observedAt !== served.latestObservation.observedAt) continue
      if (!modelEvidenceMismatched(configured.state, served.latestObservation.state)) continue
      // An answer service's route records its profile here (`dataforseo:chatgpt`), an app rather than a model.
      if (configured.state.status === 'known' && !isOpenRouterRoute(provider) && provider.endsWith(`:${configured.state.model}`)) continue
      modelServiceMismatch[provider] = {
        observedAt: served.latestObservation.observedAt,
        configured: configured.state,
        served: served.latestObservation.state,
      }
    }

    // Some model ids are not models: the provider re-points them at whatever it
    // is currently serving, and the response echoes the same id back on both
    // sides of the swap. No amount of served-model capture can see that, so the
    // only honest move is to check the sweeps that produced these numbers
    // against a dated record of known changes and disclose the overlap.
    //
    // The period is per-provider and comes from the DATA, not the requested
    // window: it is the span of sweeps that actually contributed, which is the
    // same period `byProvider` is computed over, so the caveat and the number it
    // sits under always describe the same stretch of time.
    //
    // Within that period each model id gets its OWN first/last-seen span, taken
    // from the sweeps that observed it. Crossing "every id seen in the period"
    // with "the period" would caveat a project for a change to an id it had
    // already stopped running, and stay silent for the mirror case — a project
    // is only affected by a change that happened while it was on that id.
    const modelPointerChanges = Object.create(null) as Record<string, ModelPointerChangeDisclosure>
    interface PointerScope { exposures: Map<string, ModelExposureWindow>; start: string; end: string }
    const pointerScopeByProvider = new Map<string, PointerScope>()
    for (const snapshot of allSnapshots) {
      const scope = pointerScopeByProvider.get(snapshot.provider)
        ?? { exposures: new Map<string, ModelExposureWindow>(), start: snapshot.runCreatedAt, end: snapshot.runCreatedAt }
      if (snapshot.runCreatedAt < scope.start) scope.start = snapshot.runCreatedAt
      if (snapshot.runCreatedAt > scope.end) scope.end = snapshot.runCreatedAt
      // Configured AND served: a project can configure a fixed id while the
      // provider serves a moving one, and either side being a moving id exposes
      // the number. Each is timestamped by the sweep that observed it.
      for (const modelId of [snapshot.model?.trim(), snapshot.servedModel?.trim()]) {
        if (!modelId) continue
        const key = modelId.toLowerCase()
        const seen = scope.exposures.get(key)
        if (!seen) {
          scope.exposures.set(key, { modelId, firstSeen: snapshot.runCreatedAt, lastSeen: snapshot.runCreatedAt })
          continue
        }
        if (snapshot.runCreatedAt < seen.firstSeen) seen.firstSeen = snapshot.runCreatedAt
        if (snapshot.runCreatedAt > seen.lastSeen) seen.lastSeen = snapshot.runCreatedAt
      }
      pointerScopeByProvider.set(snapshot.provider, scope)
    }
    for (const [provider, scope] of pointerScopeByProvider) {
      const exposure = evaluateModelPointerExposure({
        exposures: scope.exposures.values(),
        periodStart: scope.start,
        periodEnd: scope.end,
      })
      // A provider on fixed model ids is omitted. The other two states are both
      // carried: "we know of no change" is a different answer from "you are not
      // exposed", and collapsing them is what would let a stale list read as
      // safety on a surface.
      if (exposure.status === 'not-exposed') continue
      modelPointerChanges[provider] = exposure
    }

    // Trends
    const trend = computeTrend(buckets, 'citationRate')
    const mentionTrend = computeTrend(buckets, 'mentionRate')
    const windowChange = computeWindowChange(buckets)

    // Query change annotations
    const queryChanges = computeQueryChanges(
      projectQueries.filter(q => inQueryClass(q.query) && (!topicScope || topicScope.queryIds.has(q.id))),
      cutoff,
    )
    // A real change event, diffed between consecutive recorded revisions rather
    // than inferred from row timestamps. Revision 1 is not a change — it is the
    // first observation of a set that already existed — so the diff starts at 2.
    const basketChanges = basketRevisions
      .slice(1)
      .map((rev, i) => {
        const previous = new Set(basketRevisions[i]!.members)
        const current = new Set(rev.members)
        return {
          revision: rev.revision,
          at: rev.createdAt,
          added: rev.members.filter(m => !previous.has(m) && inQueryClass(m) && inTopicKey(m)),
          removed: basketRevisions[i]!.members.filter(m => !current.has(m) && inQueryClass(m) && inTopicKey(m)),
        }
      })
      // A change that moved only the other class's (or another topic's)
      // queries left this set as it was, so under a filter it is no change.
      .filter(change => (queryClass === 'all' && !topicScope) || change.added.length + change.removed.length > 0)
      // A null cutoff is the all-time window, where every recorded change is in scope.
      .filter(change => !cutoff || change.at >= cutoff)

    // Execution-identity change annotations: the read half of the boundary
    // an engine/model swap promises. `projectRuns` is already ordered oldest
    // first (see the `.sort()` above), so walking it once and comparing each
    // plan-aware run's checksum to the last one seen finds every point the
    // identity actually moved. The first identity observed is not a change —
    // same rule as basket revision 1 — so the comparison starts on the
    // second one. Planless runs carry no identity and are skipped rather
    // than treated as a break: they say nothing about what measured them.
    const executionIdentityChanges: ExecutionIdentityChangeEvent[] = []
    let previousExecutionChecksum: string | null = null
    for (const run of projectRuns) {
      const identity = run.measurementExecutionIdentity
      if (!identity) continue
      if (previousExecutionChecksum !== null && identity.checksum !== previousExecutionChecksum) {
        executionIdentityChanges.push({ at: run.createdAt, identity })
      }
      previousExecutionChecksum = identity.checksum
    }

    return { window, mentionShareScope, queryClass, ...topic, buckets, overall, byProvider, trend, mentionTrend, windowChange, queryChanges, basketChanges, executionIdentityChanges, referenceBasketRevision: latestBasket?.revision ?? null, modelAttribution, servedModelAttribution, modelServiceMismatch, modelPointerChanges, competitorIdentityChangedAt: readCompetitorIdentityChangedAt(app.db, project.id), competitorSetChangedAt: readCompetitorSetChangedAt(app.db, project.id) } satisfies BrandMetricsDto
  }

  // GET /projects/:name/analytics/gaps — brand gap analysis
  app.get<{
    Params: { name: string }
    Querystring: { window?: string }
  }>('/projects/:name/analytics/gaps', async request => gaps(selection(request)))

  function gaps({ project, window, windowRuns: readWindowRuns }: Selection): GapAnalysisDto {
    // Find the latest completed-or-partial fan-out group. Multi-location
    // `--all-locations` sweeps share `createdAt`; the group is the unit and
    // classification reads snapshots across all locations in it. The single
    // `runId` returned in the response is the deterministic representative
    // (id DESC tiebreak) so callers get a stable id. See #480.
    // Only `answer-visibility` runs carry query snapshots — a newer sync run
    // (traffic/gsc/ga/gbp/backlinks/site-audit) would otherwise become "latest"
    // and classify an empty snapshot set.
    const windowRuns = readWindowRuns()
    const latestGroup = groupRunsByCreatedAt(windowRuns)[0] ?? []
    const latestGroupRunIds = latestGroup.map(r => r.id)
    const latestRun = pickGroupRepresentative(latestGroup)
    if (!latestRun) return emptyGapAnalysis(window)

    const windowRunIds = windowRuns.map(r => r.id)
    // Tracked competitors, resolved once, plus one compiled alias matcher each:
    // the alias set is fixed and the answer corpus is not.
    const competitorRows = app.db
      .select(competitorIdentityColumns)
      .from(competitors)
      .where(eq(competitors.projectId, project.id))
      .orderBy(competitors.domain)
      .all()
    const competitorDomains = competitorRows.map(c => c.domain)
    const competitorMatchers = new Map(
      mentionShareCompetitorsFor(competitorRows)
        .map(c => [c.domain, compileBrandAliases([...c.brandTokens])]),
    )
    // Map runId → createdAt so we can key consistency sets by time-point
    // instead of by raw runId. Under `--all-locations` fan-out, a single
    // time-point has N runs (one per location); keying by runId would
    // double-count the same time-point N times for multi-location projects.
    // See #480.
    const runIdToCreatedAt = new Map(windowRuns.map(r => [r.id, r.createdAt]))

    // Consistency: for each query, count how many *time-points* cited/mentioned
    // it, and at how many any answer's sources were checked: a time-point that
    // only an engine without sources answered says nothing about citation.
    const mentionResolver = compileSnapshotMentionResolver(project)
    const consistencyMap = new Map<string, { citedRuns: Set<string>; totalRuns: Set<string>; mentionedRuns: Set<string>; citationMeasuredRuns: Set<string> }>()
    if (windowRunIds.length > 0) {
      const allWindowSnaps = filterTrackedSnapshots(app.db
        .select({
          queryId: querySnapshots.queryId,
          runId: querySnapshots.runId,
          provider: querySnapshots.provider,
          citationState: querySnapshots.citationState,
          retrievalStatus: querySnapshots.retrievalStatus,
          answerMentioned: querySnapshots.answerMentioned,
          mentionIdentity: querySnapshots.mentionIdentity,
          answerText: querySnapshots.answerText,
        })
        .from(querySnapshots)
        .where(inArray(querySnapshots.runId, windowRunIds))
        .all())

      for (const s of allWindowSnaps) {
        const timePoint = runIdToCreatedAt.get(s.runId) ?? s.runId
        let entry = consistencyMap.get(s.queryId)
        if (!entry) {
          entry = { citedRuns: new Set(), totalRuns: new Set(), mentionedRuns: new Set(), citationMeasuredRuns: new Set() }
          consistencyMap.set(s.queryId, entry)
        }
        // A query is "cited at a time-point" if ANY snapshot in any of the
        // fanned-out runs at that timestamp is cited. Same for mentions.
        const citationState = readCitationState(s)
        entry.totalRuns.add(timePoint)
        if (isCitationStateMeasured(citationState)) entry.citationMeasuredRuns.add(timePoint)
        if (citationState === CitationStates.cited) entry.citedRuns.add(timePoint)
        if (mentionResolver.mentioned(s)) entry.mentionedRuns.add(timePoint)
      }
    }

    // Latest-run snapshots (determines classification). Skip orphans
    // (queryId NULL) since byQuery keys must stay non-null.
    const rawSnapshots = filterTrackedSnapshots(app.db
      .select({
        queryId: querySnapshots.queryId,
        query: queries.query,
        provider: querySnapshots.provider,
        citationState: querySnapshots.citationState,
        retrievalStatus: querySnapshots.retrievalStatus,
        answerMentioned: querySnapshots.answerMentioned,
        mentionIdentity: querySnapshots.mentionIdentity,
        answerText: querySnapshots.answerText,
        citedDomains: querySnapshots.citedDomains,
        ...competitorLinkColumns,
      })
      .from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .innerJoin(projects, eq(runs.projectId, projects.id))
      .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
      .where(inArray(querySnapshots.runId, latestGroupRunIds))
      .all())

    // Resolve answer mentions, and read each citation through the shared rule
    const snapshots = rawSnapshots.map(s => ({
      ...s,
      citedDomains: competitorCitationDomains(s),
      citationState: readCitationState(s),
      resolvedMentioned: mentionResolver.mentioned(s),
    }))

    // Group by query
    const byQuery = new Map<string, typeof snapshots>()
    for (const s of snapshots) {
      const key = s.queryId
      const arr = byQuery.get(key)
      if (arr) arr.push(s)
      else byQuery.set(key, [s])
    }

    const cited: GapQuery[] = []
    const gap: GapQuery[] = []
    const uncited: GapQuery[] = []
    const citationNotMeasured: GapQuery[] = []
    const mentionedQueries: GapQuery[] = []
    const mentionGap: GapQuery[] = []
    const notMentioned: GapQuery[] = []

    for (const [queryId, qSnapshots] of byQuery) {
      const query = qSnapshots[0]?.query ?? ''
      const citedProviders = qSnapshots
        .filter(s => s.citationState === CitationStates.cited)
        .map(s => s.provider)
      const mentionedProviders = qSnapshots
        .filter(s => s.resolvedMentioned)
        .map(s => s.provider)
      // TWO SETS, computed from two different signals, because the two lanes
      // below are named for two different signals. `competitor_overlap` is read
      // for neither: that column unions cited domains, grounding sources AND
      // answer-text brand matches, so it is not either one.
      const competitorsCiting = new Set<string>()
      const competitorsMentioned = new Set<string>()
      for (const s of qSnapshots) {
        for (const domain of s.citedDomains) {
          const match = competitorDomains.find(c => hostMatchesDomain(domain, c))
          if (match) competitorsCiting.add(match)
        }
        if (!s.answerText) continue
        // The answer's prose only: a competitor's citation chip is a citation.
        const prose = prepareBrandMatchText(answerProseForMentions(s.answerText))
        for (const competitor of competitorDomains) {
          const matcher = competitorMatchers.get(competitor)
          if (matcher && matcherMatchesText(matcher, prose)) competitorsMentioned.add(competitor)
        }
      }

      const cons = consistencyMap.get(queryId)
      const consistency = {
        citedRuns: cons?.citedRuns.size ?? 0,
        totalRuns: cons?.totalRuns.size ?? 0,
        mentionedRuns: cons?.mentionedRuns.size ?? 0,
        citationNotMeasuredRuns: (cons?.totalRuns.size ?? 0) - (cons?.citationMeasuredRuns.size ?? 0),
        citedTotalRuns: cons?.citationMeasuredRuns.size ?? 0,
      }

      // Citation-based classification. A query none of whose latest answers
      // carries sources was never checked for a citation, so it is neither a
      // gap nor uncited: it gets its own lane.
      let category: GapCategory
      if (combineCitationStates(qSnapshots.map(s => s.citationState)) === CitationStates['not-measured']) {
        category = 'not-measured'
      } else if (citedProviders.length > 0) {
        category = 'cited'
      } else if (competitorsCiting.size > 0) {
        category = 'gap'
      } else {
        category = 'uncited'
      }

      const citationEntry: GapQuery = {
        query, queryId, category,
        providers: citedProviders,
        competitorsCiting: [...competitorsCiting],
        competitorsMentioned: [...competitorsMentioned],
        consistency,
      }

      if (category === 'cited') cited.push(citationEntry)
      else if (category === 'gap') gap.push(citationEntry)
      else if (category === 'not-measured') citationNotMeasured.push(citationEntry)
      else uncited.push(citationEntry)

      // Answer-mention classification. A MENTION gap is "a competitor's brand
      // was named in the prose and yours was not" — it must not be decided by
      // who got cited, which is a different thing an engine can do independently.
      let mentionCategory: GapCategory
      if (mentionedProviders.length > 0) {
        mentionCategory = 'cited'
      } else if (competitorsMentioned.size > 0) {
        mentionCategory = 'gap'
      } else {
        mentionCategory = 'uncited'
      }

      const mentionEntry: GapQuery = {
        query, queryId, category: mentionCategory,
        providers: mentionedProviders,
        competitorsCiting: [...competitorsCiting],
        competitorsMentioned: [...competitorsMentioned],
        consistency,
      }

      if (mentionCategory === 'cited') mentionedQueries.push(mentionEntry)
      else if (mentionCategory === 'gap') mentionGap.push(mentionEntry)
      else notMentioned.push(mentionEntry)
    }

    // Sort: gap by most competitors, cited/uncited alphabetically
    gap.sort((a, b) => b.competitorsCiting.length - a.competitorsCiting.length)
    cited.sort((a, b) => a.query.localeCompare(b.query))
    uncited.sort((a, b) => a.query.localeCompare(b.query))
    citationNotMeasured.sort((a, b) => a.query.localeCompare(b.query))
    mentionGap.sort((a, b) => b.competitorsMentioned.length - a.competitorsMentioned.length)
    mentionedQueries.sort((a, b) => a.query.localeCompare(b.query))
    notMentioned.sort((a, b) => a.query.localeCompare(b.query))

    return { cited, gap, uncited, citationNotMeasured, mentionedQueries, mentionGap, notMentioned, runId: latestRun.id, window } satisfies GapAnalysisDto
  }

  // GET /projects/:name/analytics/sources — source origin breakdown.
  // `?offset=M&limit=N` pages each ranked list after scoring. Neither changes
  // the denominator, category rollups or rank. Omitted = full ranked lists.
  // `?runId=` reads one run (`latest` = the latest sweep), `?lastSweeps=N` the
  // newest N sweeps in the window, `?queryClass=` one query class, and
  // `?includeByQuery=false` drops the large per-query breakdown.
  app.get<{
    Params: { name: string }
    Querystring: { window?: string; limit?: string; offset?: string; runId?: string; queryClass?: string; includeByQuery?: string; lastSweeps?: string }
  }>('/projects/:name/analytics/sources', async request => sources(selection(request)))

  function sources({ project, filters: options, window, cutoff, whole, windowRuns: readWindowRuns }: Selection): SourceBreakdownDto {
    let limit: number | null = null
    if (options.limit !== undefined) {
      const n = parseDecimalInteger(options.limit)
      if (n === null || n <= 0) throw validationError('"limit" must be a positive integer')
      limit = n
    }

    const parsedFilters = sourceBreakdownQuerySchema.safeParse({
      offset: options.offset,
      runId: options.runId,
      queryClass: options.queryClass,
      includeByQuery: options.includeByQuery,
      lastSweeps: options.lastSweeps,
    })
    if (!parsedFilters.success) {
      throw validationError('Invalid source breakdown query', { issues: parsedFilters.error.issues })
    }
    const offset = parsedFilters.data.offset ?? 0
    const lastSweeps = parsedFilters.data.lastSweeps ?? null
    if (lastSweeps !== null && parsedFilters.data.runId !== undefined) {
      throw validationError('"lastSweeps" cannot be combined with "runId": name one run, or the newest sweeps, not both.')
    }
    // `latest` resolves to the sweep the measurement reads display, so a
    // class-scoped read can name the current sweep without knowing its id.
    const latestRequested = parsedFilters.data.runId === LATEST_RUN_ID
    const latestRuns = latestRequested ? latestSweepRuns(app.db, project.id) : null
    const requestedRunIds = latestRequested || parsedFilters.data.runId === undefined ? [] : parseRunIdFilter(parsedFilters.data.runId)
    const queryClass = parsedFilters.data.queryClass ?? 'all'
    const includeByQuery = parsedFilters.data.includeByQuery !== 'false' && parsedFilters.data.includeByQuery !== '0'

    // A class split on a v2 project reads each run's frozen assignment classes,
    // exactly as the competitor landscape does, so both tools count the same
    // non-brand answers. Everything else classifies the query text.
    const splitByClass = queryClass !== 'all'
    const planClassified = splitByClass && activeMeasurementPlan(app.db, project.id)?.plan.schemaVersion === 2
    const classifyQueryText = splitByClass && !planClassified ? projectQueryClassifier(project) : null
    if (splitByClass && !planClassified && !classifyQueryText) {
      throw validationError(
        `Query class "${queryClass}" needs a brand name or alias on this project. Add one, or omit queryClass for a pooled source list.`,
      )
    }
    const filters = {
      runId: parsedFilters.data.runId ?? null,
      queryClass,
      queryClassBasis: !splitByClass ? null : planClassified ? 'measurement-plan' as const : 'query-text' as const,
      includeByQuery,
      lastSweeps,
    }

    // Deterministic classification context — own/competitor membership is read
    // from already-stored project data, so the per-domain surface class costs
    // no LLM calls (see #675 / surface-class.ts).
    const classifyCtx = {
      projectDomains: effectiveDomains(project),
      competitorDomains: app.db
        .select({ domain: competitors.domain })
        .from(competitors)
        .where(eq(competitors.projectId, project.id))
        .orderBy(competitors.domain)
        .all()
        .map(r => r.domain),
    }

    // Stored LLM classifications from discovery (`domain_classifications`, #677)
    // enrich recall for domains the generic allow-list would dump into `other`
    // (niche OTAs, regional media). Keyed by normalized domain; own/competitor
    // still win over a stored row (see classifySurfaceFromCategory precedence).
    // No new LLM calls — this reads what discovery already persisted.
    const storedSurfaceClasses = new Map<string, SurfaceClass>()
    for (const row of app.db
      .select({ domain: domainClassifications.domain, competitorType: domainClassifications.competitorType })
      .from(domainClassifications)
      .where(eq(domainClassifications.projectId, project.id))
      .all()) {
      const mapped = surfaceClassFromCompetitorType(row.competitorType)
      if (mapped) storedSurfaceClasses.set(normalizeProjectDomain(row.domain), mapped)
    }

    for (const requestedRunId of requestedRunIds) {
      // An unknown id and an excluded run both used to read as "no sources".
      // Say which one it is instead.
      const requested = app.db
        .select()
        .from(runs)
        .where(and(
          eq(runs.id, requestedRunId),
          eq(runs.projectId, project.id),
          eq(runs.kind, RunKinds['answer-visibility']),
        ))
        .get()
      if (!requested) throw notFound('Answer-visibility run', requestedRunId)
      if (requested.trigger === RunTriggers.probe) {
        throw validationError(`Run "${requestedRunId}" is a probe run; probes never enter source analytics.`)
      }
      if (requested.status !== RunStatuses.completed && requested.status !== RunStatuses.partial) {
        throw validationError(`Run "${requestedRunId}" is ${requested.status}; only completed or partial runs have source analytics.`)
      }
      if (isScopedRun(requested)) {
        throw validationError(`Run "${requestedRunId}" is a spot check that measured only some queries, so it is excluded from source analytics.`)
      }
      if (!whole(requested)) {
        throw validationError(`Run "${requestedRunId}" did not fill every slot its measurement plan promised, so it is excluded from source analytics.`)
      }
      if (cutoff && requested.createdAt < cutoff) {
        throw validationError(`Run "${requestedRunId}" is older than the ${window} window. Omit window, or widen it, to read this run.`)
      }
    }
    const latestOutsideWindow = latestRuns?.find(run => cutoff && run.createdAt < cutoff)
    if (latestOutsideWindow) {
      throw validationError(
        `The latest AI Visibility check (run "${latestOutsideWindow.id}") is older than the ${window} window. Omit window, or widen it, to read it.`,
      )
    }

    // All sweep runs in window (or the requested ones)
    const runsInWindow = readWindowRuns(latestRuns?.map(run => run.id) ?? (requestedRunIds.length ? requestedRunIds : undefined))
    // A sweep is every run that shares a timestamp: one per location of a
    // multi-location sweep. `lastSweeps` keeps the newest N of them whole.
    const sweepsInWindow = groupRunsByCreatedAt(runsInWindow)
    const pooledSweeps = lastSweeps === null ? sweepsInWindow : sweepsInWindow.slice(0, lastSweeps)
    const windowRuns = pooledSweeps.flat()

    if (windowRuns.length === 0) {
      return {
        ranked: buildRankedList(new Map(), limit, offset, 0, 0, new Map()),
        byProvider: {},
        providersWithoutSources: [],
        providersCitationNotMeasured: [],
        answerTotal: 0,
        citationNotMeasuredAnswers: 0,
        runCount: 0,
        sweepCount: 0,
        pooledAcrossRuns: false,
        unclassifiedAnswers: 0,
        filters,
        runId: '',
        runIds: [],
        countUnits: SOURCE_BREAKDOWN_COUNT_UNITS,
        window, limit, offset, nextOffset: null,
        overall: [],
        ...(includeByQuery ? { byQuery: {} } : {}),
      } satisfies SourceBreakdownDto
    }

    // Pick the deterministic representative of the latest fan-out group as
    // the single `runId` for the response. windowRunIds still includes every
    // run in the window — per-query consistency aggregation operates on the
    // full window so multi-location and single-location callers see the same
    // shape. See #480.
    const latestGroup = pooledSweeps[0] ?? []
    const latestRunId = pickGroupRepresentative(latestGroup)?.id ?? windowRuns[0]!.id
    const windowRunIds = windowRuns.map(r => r.id)

    // The stored source list, not `rawResponse.groundingSources`: every Gemini
    // grounding link is a vertexaisearch redirect that the infra filter drops,
    // so reading the raw links silently removed Gemini from every count. The
    // run writer resolves those redirects into `citedDomains` / `citedUrls`.
    const loadedSnapshots = app.db
      .select({
        runId: querySnapshots.runId,
        queryId: querySnapshots.queryId,
        queryText: querySnapshots.queryText,
        query: queries.query,
        provider: querySnapshots.provider,
        citationState: querySnapshots.citationState,
        retrievalStatus: querySnapshots.retrievalStatus,
        citedDomains: querySnapshots.citedDomains,
        citedUrls: querySnapshots.citedUrls,
        // Only incomplete and legacy captures can need a raw source fallback.
        rawResponse: project.ownedUrlPrefixes.length
          ? sql<string | null>`case when ${querySnapshots.captureStatus} is not ${CitedUrlCaptureStatuses.complete} then ${querySnapshots.rawResponse} end`
          : sql<string | null>`null`,
        measurementExecutionId: querySnapshots.measurementExecutionId,
      })
      .from(querySnapshots)
      .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
      .where(inArray(querySnapshots.runId, windowRunIds))
      .all()

    let unclassifiedAnswers = 0
    let snapshots = loadedSnapshots
    if (splitByClass) {
      const planClasses = planClassified ? planQueryClassesByRun(app.db, project.id, windowRuns) : null
      snapshots = loadedSnapshots.filter(snap => {
        let classes: ReadonlySet<string> | undefined
        if (planClasses) {
          classes = snap.measurementExecutionId
            ? planClasses.get(snap.runId)?.get(snap.measurementExecutionId)
            : undefined
        } else {
          const text = snap.query ?? snap.queryText
          classes = text?.trim() ? new Set([classifyQueryText!(text)]) : undefined
        }
        if (!classes || classes.size === 0) {
          unclassifiedAnswers += 1
          return false
        }
        return classes.has(queryClass)
      })
    }

    // Aggregate sources overall and per-query (legacy category breakdown), plus
    // a flat per-domain aggregation overall and per provider (the #675 ranked /
    // classified / per-provider surface). Probes are already excluded because
    // windowRunIds derives from the probe-filtered run list above. Every count
    // is one credit per (answer, domain): an answer listing three pages of one
    // site cites that site once.
    //
    // An answer whose engine returns no sources (a local model) could cite no
    // domain, so it leaves every count, as an unclassified answer does: kept in,
    // it would shrink every domain's `answerShare` by answers that could never
    // have cited it. It is counted in `citationNotMeasuredAnswers`.
    const overallCounts = new Map<SourceCategory, Map<string, number>>()
    const queryCounts = new Map<string, Map<SourceCategory, Map<string, number>>>()
    const overallDomains = new Map<string, DomainAgg>()
    const providerDomains = new Map<string, Map<string, DomainAgg>>()
    // Answers citing at least one domain of each category: one credit per
    // (answer, category), however many of the category's domains it cites.
    const overallCategoryAnswers = new Map<SourceCategory, number>()
    const providerCategoryAnswers = new Map<string, Map<SourceCategory, number>>()
    const answersByProvider = new Map<string, { total: number; withSources: number }>()
    const providersAnswering = new Set<string>()
    let answersWithSources = 0
    let citationNotMeasuredAnswers = 0

    for (const snap of snapshots) {
      providersAnswering.add(snap.provider)
      if (!isCitationStateMeasured(readCitationState(snap))) {
        citationNotMeasuredAnswers += 1
        continue
      }
      const extraUrls = snap.rawResponse
        ? readStoredGroundingSources(snap.rawResponse).map(g => g.uri).filter(uri => findOwnedUrlPrefix(uri, project.ownedUrlPrefixes))
        : []
      const citedUrls = extraUrls.length ? [...(snap.citedUrls ?? []), ...extraUrls] : snap.citedUrls ?? []
      const domains = sourceDomainsOf({ citedDomains: snap.citedDomains, citedUrls })
      const pageOwnership = ownedUrlEvidenceByHost(citedUrls, project.ownedUrlPrefixes)
      const providerAnswers = answersByProvider.get(snap.provider) ?? { total: 0, withSources: 0 }
      providerAnswers.total += 1
      if (domains.length > 0) {
        providerAnswers.withSources += 1
        answersWithSources += 1
      }
      answersByProvider.set(snap.provider, providerAnswers)

      const queryKey = includeByQuery && domains.length > 0 ? snap.query : null
      let qCounts: Map<SourceCategory, Map<string, number>> | undefined
      if (queryKey) {
        qCounts = queryCounts.get(queryKey)
        if (!qCounts) { qCounts = new Map(); queryCounts.set(queryKey, qCounts) }
      }

      const answerCategories = new Set<SourceCategory>()
      for (const host of domains) {
        const { category, label, domain } = categorizeSource(host)
        const ownedUrl = pageOwnership.get(host)?.owned === true
        answerCategories.add(category)
        const surfaceClass = classifySurfaceFromCategory(
          domain, category, classifyCtx, storedSurfaceClasses.get(normalizeProjectDomain(domain)),
        )

        // Overall (legacy category breakdown)
        bumpCategory(overallCounts, category, domain)
        // Per-query (legacy category breakdown), summed over every answer to
        // the query rather than whichever answer happened to be read last.
        if (qCounts) bumpCategory(qCounts, category, domain)

        // Flat ranked + classified — overall and per provider
        bumpDomain(overallDomains, domain, category, label, surfaceClass, ownedUrl)
        let pm = providerDomains.get(snap.provider)
        if (!pm) { pm = new Map(); providerDomains.set(snap.provider, pm) }
        bumpDomain(pm, domain, category, label, surfaceClass, ownedUrl)
      }
      if (answerCategories.size > 0) {
        let providerCategories = providerCategoryAnswers.get(snap.provider)
        if (!providerCategories) { providerCategories = new Map(); providerCategoryAnswers.set(snap.provider, providerCategories) }
        for (const category of answerCategories) {
          overallCategoryAnswers.set(category, (overallCategoryAnswers.get(category) ?? 0) + 1)
          providerCategories.set(category, (providerCategories.get(category) ?? 0) + 1)
        }
      }
    }

    const answerTotal = snapshots.length - citationNotMeasuredAnswers
    const ranked = buildRankedList(overallDomains, limit, offset, answerTotal, answersWithSources, overallCategoryAnswers)
    const byProvider = Object.create(null) as Record<string, RankedSourceList>
    for (const [provider, domains] of providerDomains) {
      const answers = answersByProvider.get(provider)!
      byProvider[provider] = buildRankedList(
        domains, limit, offset, answers.total, answers.withSources, providerCategoryAnswers.get(provider) ?? new Map(),
      )
    }
    const providersWithoutSources = [...answersByProvider]
      .filter(([, answers]) => answers.withSources === 0)
      .map(([provider]) => provider)
      .sort()
    // Engines none of whose answers in scope was checked for sources.
    const providersCitationNotMeasured = [...providersAnswering]
      .filter(provider => !answersByProvider.has(provider))
      .sort()

    let byQuery: Record<string, SourceCategoryCount[]> | undefined
    if (includeByQuery) {
      byQuery = Object.create(null) as Record<string, SourceCategoryCount[]>
      for (const [query, counts] of queryCounts) byQuery[query] = buildCategoryCounts(counts)
    }

    // Key order is deliberate: the ranked list leads, the large legacy
    // breakdowns trail, so a reader that only sees the start still gets it.
    return {
      ranked,
      byProvider,
      providersWithoutSources,
      providersCitationNotMeasured,
      answerTotal,
      citationNotMeasuredAnswers,
      runCount: windowRuns.length,
      sweepCount: pooledSweeps.length,
      pooledAcrossRuns: windowRuns.length > 1,
      unclassifiedAnswers,
      filters,
      // Compatibility field: the newest sweep's representative, which is the
      // requested run when one was named. A pooled read is scoped by `runIds`.
      runId: latestRunId,
      runIds: pooledRunIds(windowRuns),
      countUnits: SOURCE_BREAKDOWN_COUNT_UNITS,
      window,
      limit,
      offset,
      // Every provider domain occurs in the overall ranking, so this page
      // boundary covers the longest list even when provider lengths differ.
      nextOffset: limit !== null && offset + limit < ranked.domainTotal ? offset + limit : null,
      overall: buildCategoryCounts(overallCounts),
      ...(byQuery ? { byQuery } : {}),
    } satisfies SourceBreakdownDto
  }
}

interface DomainAgg {
  domain: string
  count: number
  category: SourceCategory
  label: string
  surfaceClass: SurfaceClass
  ownedUrlAnswers: number
}

// --- Helpers ---

/**
 * How many pre-window logical sweeps the model-evidence anchor search may walk
 * before giving up on a provider. This bounds reads, not semantics: the search
 * stops at the first sweep observing each provider, so the common case is one
 * sweep. A calendar cap here would be wrong — it would silently delete a real
 * model change from a project that sweeps weekly or paused for a month, which
 * is worst on the shortest windows. A sweep count scales with the project's own
 * cadence, and any provider the bound cuts off is reported via
 * `anchorUnavailable` rather than being dropped without a trace.
 */
const ANCHOR_SWEEP_SCAN_LIMIT = 60

export function isProviderInfraDomain(uri: string): boolean {
  return hostMatchesAnyDomain(uri, AI_PROVIDER_INFRA_DOMAINS)
}

/**
 * The distinct hosts one answer cites, from its stored source list: the
 * resolved `citedDomains` plus the hosts of any captured `citedUrls`. Provider
 * infrastructure (redirect proxies, the engines' own sites) never counts.
 */
function sourceDomainsOf(snapshot: { citedDomains: readonly string[] | null; citedUrls: readonly string[] | null }): string[] {
  const hosts = new Set<string>()
  for (const value of [...(snapshot.citedDomains ?? []), ...(snapshot.citedUrls ?? [])]) {
    if (typeof value !== 'string') continue
    const host = hostOf(value)
    if (!host || isProviderInfraDomain(host)) continue
    hosts.add(host)
  }
  return [...hosts]
}

function bumpCategory(counts: Map<SourceCategory, Map<string, number>>, category: SourceCategory, domain: string): void {
  let domains = counts.get(category)
  if (!domains) { domains = new Map(); counts.set(category, domains) }
  domains.set(domain, (domains.get(domain) ?? 0) + 1)
}

function bucketSizeForSpan(spanDays: number): number {
  // Pick a bucket size based on how many days of data actually exist
  if (spanDays <= 14) return 1   // daily
  if (spanDays <= 60) return 7   // weekly
  if (spanDays <= 180) return 14 // bi-weekly
  return 30                       // monthly
}

interface SnapshotLike {
  /** Null on a rejoined orphan: the query row is gone, `basketKey` carries identity. */
  queryId: string | null
  provider: string
  model: string | null
  /** As read through `readCitationState`. */
  citationState: CitationState
  resolvedMentioned: boolean
  answerText: string | null
  /** Canonical observation time: the parent run's logical sweep timestamp. */
  runCreatedAt: string
  /**
   * Normalized query text — the identity basket membership is tested against.
   * Text rather than `queryId` on purpose: deleting a query nulls the snapshot's
   * `query_id`, and re-adding it mints a new one, so an id comparison loses the
   * history of exactly the queries most likely to move.
   */
  basketKey: string
  /** Query-set version the parent run measured, null when the run was never stamped. */
  runBasketRevision: number | null
  /**
   * Branded / non-brand, or null when the project has no usable brand alias to
   * classify by. The mention-share trend headlines the non-brand class only —
   * a branded query names the project, so pooling it into the same denominator
   * turns a trend in category placement into a trend in how many branded
   * queries happen to be in the basket.
   */
  queryClass: QueryClass | null
}

function computeProviderMetric(snapshots: SnapshotLike[]): ProviderMetric {
  const total = snapshots.length
  const cited = snapshots.filter(s => s.citationState === CitationStates.cited).length
  const citationNotMeasured = snapshots.filter(s => !isCitationStateMeasured(s.citationState)).length
  const mentionedCount = snapshots.filter(s => s.resolvedMentioned).length
  const citedTotal = rateBase('citationRate', total, citationNotMeasured)
  return {
    citationRate: citationRateOf(cited, total, citedTotal),
    cited,
    total,
    citationNotMeasured,
    citedTotal,
    mentionRate: total > 0 ? Math.round((mentionedCount / total) * 10000) / 10000 : 0,
    mentionedCount,
  }
}

/**
 * `cited` over the answers whose sources were checked. Answers whose engine
 * returns no sources are outside the base: with only those the rate is null
 * (not measured), never 0. With no answers at all it stays 0, as before.
 */
function citationRateOf(cited: number, total: number, base: number): number | null {
  if (base > 0) return Math.round((cited / base) * 10000) / 10000
  return total === 0 ? 0 : null
}

/** Mentions count every answer. Only citations exclude answers without checked sources. */
function rateBase(rateKey: 'citationRate' | 'mentionRate', total: number, citationNotMeasured: number): number {
  return rateKey === 'citationRate' ? total - citationNotMeasured : total
}

function computeBuckets(
  snapshots: SnapshotLike[],
  projectRuns: Array<{ createdAt: string }>,
  bucketDays: number,
  queryCreatedAt?: Map<string, string>,
  mentionShareCompetitors: MentionShareCompetitor[] = [],
  /**
   * Normalized membership of the project's CURRENT query basket. When present it
   * replaces the `createdAt < bucketStart` heuristic outright: comparability is a
   * recorded fact rather than a date proxy that mistook a rename for a new query.
   *
   * Note this restates history — a query removed today leaves the comparable line
   * in every past bucket too. That is deliberate. The alternative (each bucket
   * judged against its own revision) keeps old points frozen but makes any two
   * points incomparable across a basket change, which is the failure the chart
   * already had. Holding one set of identities across the series is what makes it
   * a trend, and `basketChanges` keeps the restatement visible rather than silent.
   */
  referenceBasket?: Set<string>,
  classificationAvailable = false,
): TimeBucket[] {
  if (projectRuns.length === 0) return []

  const earliest = new Date(projectRuns[0]!.createdAt)
  const latest = new Date(projectRuns[projectRuns.length - 1]!.createdAt)
  const buckets: TimeBucket[] = []

  // Run `createdAt` is the canonical sweep time. Align its bucket boundaries
  // to UTC midnight (not the server's local midnight) so a near-midnight run
  // never shifts across DST transitions. Snapshot persistence time is not an
  // observation time and must not drive analytics membership.
  let start = new Date(earliest)
  start.setUTCHours(0, 0, 0, 0)

  while (start <= latest) {
    const end = new Date(start)
    end.setUTCDate(end.getUTCDate() + bucketDays)

    const startISO = start.toISOString()
    const endISO = end.toISOString()
    const inBucket = snapshots.filter(s => s.runCreatedAt >= startISO && s.runCreatedAt < endISO)

    // Only emit buckets that contain actual sweep data
    if (inBucket.length > 0) {
      // Hold the query set still, so consecutive points are a comparison rather
      // than two different measurements plotted next to each other.
      let usable = inBucket
      if (referenceBasket) {
        const eligible = inBucket.filter(s => referenceBasket.has(s.basketKey))
        if (eligible.length > 0) usable = eligible
      } else if (queryCreatedAt) {
        // No recorded basket (project has not run since versioning shipped).
        // Fall back to the date heuristic so existing charts keep their shape
        // instead of silently widening the moment this deploys.
        const eligible = inBucket.filter(s => {
          const qCreated = s.queryId ? queryCreatedAt.get(s.queryId) : undefined
          return qCreated !== undefined && qCreated < startISO
        })
        if (eligible.length > 0) usable = eligible
      }

      const metric = computeProviderMetric(usable)
      const queryCount = new Set(usable.map(s => s.basketKey)).size
      // One revision or none. A bucket spanning a basket change has no single
      // set to name, and picking either end would assert something untrue.
      const revisions = new Set(inBucket.map(s => s.runBasketRevision))
      const basketRevision = revisions.size === 1 ? [...revisions][0]! : null
      // Per-provider breakdown over the SAME normalized `usable` set, so the
      // dashboard can plot a line per provider over time. Reusing
      // computeProviderMetric inherits the wire rounding and probe exclusion,
      // so a provider line can never drift from the bucket overall.
      const byProvider = Object.create(null) as Record<string, ProviderMetric>
      const modelEvidenceByProvider = Object.create(null) as TimeBucket['modelEvidenceByProvider']
      for (const provider of new Set(usable.map(s => s.provider))) {
        const providerSnapshots = usable.filter(s => s.provider === provider)
        byProvider[provider] = computeProviderMetric(providerSnapshots)
        modelEvidenceByProvider[provider] = classifyModelEvidence(providerSnapshots.map(s => s.model))
      }
      // The REAL observation times inside this bucket. The boundaries above are
      // an internal grouping key anchored to the window's earliest run — a
      // sweep can sit many days into its bucket, so the boundary is not a date
      // any reader should ever be shown. These two are, and they are emitted
      // as stored: pure UTC, no timezone applied. Localizing (if wanted) is the
      // viewer's job, on the frontend.
      const observedAt = usable.map(s => s.runCreatedAt).sort()
      buckets.push({
        startDate: startISO,
        endDate: endISO,
        dataStartDate: observedAt[0]!,
        dataEndDate: observedAt[observedAt.length - 1]!,
        sweepCount: new Set(observedAt).size,
        citationRate: metric.citationRate,
        cited: metric.cited,
        total: metric.total,
        citationNotMeasured: metric.citationNotMeasured,
        citedTotal: metric.citedTotal,
        queryCount,
        mentionRate: metric.mentionRate,
        mentionedCount: metric.mentionedCount,
        mentionShare: computeMentionShareBucketMetric(usable, mentionShareCompetitors, classificationAvailable),
        byProvider,
        modelEvidenceByProvider,
        basketRevision,
      })
    }

    start = end
  }

  return buckets
}

/** Return the emitted trend bucket key containing an in-window sweep. */
function bucketStartDateFor(observedAt: string, earliest: Date, bucketDays: number): string {
  const firstBucketStart = new Date(earliest)
  firstBucketStart.setUTCHours(0, 0, 0, 0)
  const observationDay = new Date(observedAt)
  observationDay.setUTCHours(0, 0, 0, 0)
  const bucketMilliseconds = bucketDays * 86_400_000
  const offset = Math.max(0, Math.floor((observationDay.getTime() - firstBucketStart.getTime()) / bucketMilliseconds))
  return new Date(firstBucketStart.getTime() + offset * bucketMilliseconds).toISOString()
}

function computeMentionShareBucketMetric(
  snapshots: SnapshotLike[],
  mentionShareCompetitors: readonly MentionShareCompetitor[],
  classificationAvailable: boolean,
): TimeBucket['mentionShare'] {
  // Non-brand only — `buildMentionShare` scopes `breakdown` to the competitive
  // class, so the trend line tracks category placement rather than how many
  // branded queries the basket happened to contain in each bucket.
  const result = buildMentionShare(
    snapshots.map(s => ({
      projectMentioned: s.resolvedMentioned,
      answerText: s.answerText,
      queryClass: s.queryClass,
    })),
    { competitors: mentionShareCompetitors, classificationAvailable },
  )
  const projectMentionSnapshots = result.breakdown.projectMentionSnapshots
  const competitorMentionSnapshots = result.breakdown.competitorMentionSnapshots
  const denominator = projectMentionSnapshots + competitorMentionSnapshots
  return {
    scope: result.scope,
    // A project-only denominator is recognition evidence, not competitive
    // share. Preserve the count but leave the rate undefined without a frame.
    rate: mentionShareCompetitors.length > 0 && denominator > 0
      ? roundRatio(projectMentionSnapshots / denominator, RatioUnits.fraction)
      : null,
    projectMentionSnapshots,
    competitorMentionSnapshots,
  }
}

function computeQueryChanges(
  projectQueries: Array<{ id: string; createdAt: string }>,
  cutoff: string | null,
): QueryChangeEvent[] {
  // Group queries by creation day (YYYY-MM-DD)
  const byDay = new Map<string, number>()
  for (const q of projectQueries) {
    if (cutoff && q.createdAt < cutoff) continue
    const day = q.createdAt.slice(0, 10)
    byDay.set(day, (byDay.get(day) ?? 0) + 1)
  }

  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))

  // First day is the baseline set, not a "change"
  if (days.length <= 1) return []

  return days.slice(1).map(([date, count]) => ({
    date: new Date(date + 'T00:00:00.000Z').toISOString(),
    delta: count,
    label: `+${count} kp`,
  }))
}

/**
 * Pooled rate across buckets: total numerator over total denominator.
 *
 * NOT the mean of the per-bucket rates. A rate is not additive across the
 * buckets that produced it, so averaging them unweighted lets a bucket holding
 * 2 snapshots move the verdict as much as one holding 200 — a single sparse
 * sweep could flip `improving`/`declining` on its own. Pooling the raw counts
 * weights each bucket by the evidence it actually carries.
 *
 * Reads `cited` / `mentionedCount` rather than re-deriving from the rate, so
 * the already-rounded per-bucket rate never compounds into the comparison.
 * Each signal pools over its own base: citation over the answers whose sources
 * were checked, mention over every answer.
 */
export function pooledRate(buckets: TimeBucket[], rateKey: 'citationRate' | 'mentionRate'): number {
  let numerator = 0
  let denominator = 0
  for (const bucket of buckets) {
    numerator += rateKey === 'citationRate' ? bucket.cited : bucket.mentionedCount
    denominator += rateBase(rateKey, bucket.total, bucket.citationNotMeasured)
  }
  return denominator > 0 ? numerator / denominator : 0
}

function windowRateChange(rates: readonly number[]): WindowRateChange | null {
  const first = rates.at(0)
  const latest = rates.at(-1)
  if (rates.length < 2 || first === undefined || latest === undefined) return null
  return { first, latest, delta: roundRatio(latest - first, RatioUnits.fraction) }
}

/**
 * Each overall series' change across the window: the latest bucket's rate
 * minus the first bucket's, the change the dashboard's trend head prints.
 * Mention reads every bucket that measured a snapshot; citation reads the
 * buckets where an answer's sources were checked (a bucket of engines without
 * sources has no citation rate); mention share reads only the buckets whose
 * share is defined. Each is exactly the set of points its line plots. The
 * rates are already at wire precision, so rounding the difference to it
 * removes float error and nothing else.
 */
export function computeWindowChange(buckets: readonly TimeBucket[]): WindowChange {
  const answered = buckets.filter(b => b.total > 0)
  return {
    citationRate: windowRateChange(answered.flatMap(b => b.citationRate === null ? [] : [b.citationRate])),
    mentionRate: windowRateChange(answered.map(b => b.mentionRate)),
    mentionShare: windowRateChange(buckets.flatMap(b => b.mentionShare.rate === null ? [] : [b.mentionShare.rate])),
  }
}

export function computeTrend(buckets: TimeBucket[], rateKey: 'citationRate' | 'mentionRate'): TrendDirection {
  // Only buckets that measured this signal: a bucket whose answers all lack
  // sources says nothing about the citation trend.
  const nonEmpty = buckets.filter(b => rateBase(rateKey, b.total, b.citationNotMeasured) > 0)
  if (nonEmpty.length < 2) return 'stable'

  const mid = Math.floor(nonEmpty.length / 2)
  const firstHalf = nonEmpty.slice(0, mid)
  const secondHalf = nonEmpty.slice(mid)

  const avgFirst = pooledRate(firstHalf, rateKey)
  const avgSecond = pooledRate(secondHalf, rateKey)

  const diff = avgSecond - avgFirst
  // Threshold: 5 percentage points
  if (diff > 0.05) return 'improving'
  if (diff < -0.05) return 'declining'
  return 'stable'
}

function bumpDomain(
  map: Map<string, DomainAgg>,
  domain: string,
  category: SourceCategory,
  label: string,
  surfaceClass: SurfaceClass,
  ownedUrl: boolean,
): void {
  const row = map.get(domain) ?? { domain, count: 0, category, label, surfaceClass, ownedUrlAnswers: 0 }
  row.count += 1
  if (ownedUrl) row.ownedUrlAnswers += 1
  map.set(domain, row)
}

/**
 * Flatten a per-domain aggregation into a ranked, classified list with an
 * explicit long-tail rollup. Sorted desc by count, ties broken by domain asc
 * for determinism. The surface-class roll-up always spans the FULL scope, so a
 * `limit` truncates `entries` but never hides totals:
 *   entries.length + truncatedDomainCount === domainTotal
 *   sum(entries.count) + truncatedCitedSlots === totalCitedSlots
 *   sum(bySurfaceClass.count) === totalCitedSlots
 * `answerTotal` counts every answer in the scope whose sources were checked,
 * including answers that cite nothing, so `answerShare` reads as "share of
 * answers citing this domain". An answer from an engine that returns no sources
 * is not in it: it could not have cited any domain.
 * `categoryAnswers` holds, per category, the answers in the scope that cite at
 * least one of its domains; it feeds `byCategory`, which no `limit` touches.
 */
function buildRankedList(
  domains: Map<string, DomainAgg>,
  limit: number | null,
  offset: number,
  answerTotal: number,
  answersWithSources: number,
  categoryAnswers: ReadonlyMap<SourceCategory, number>,
): RankedSourceList {
  const all = [...domains.values()]
  const totalCitedSlots = all.reduce((sum, d) => sum + d.count, 0)
  const domainTotal = all.length

  all.sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
  const shownEntries = all.slice(offset, limit === null ? undefined : offset + limit)

  // Competition rank over the full list: domains with equal counts share a
  // rank (1, 2, 2, 4), so a rank never orders a tie.
  let rank = 0
  const ranks = all.map((d, i) => (rank = i > 0 && d.count === all[i - 1]!.count ? rank : i + 1))
  const entries: SourceRankEntry[] = shownEntries.map((d, i) => ({
    domain: d.domain,
    rank: ranks[offset + i]!,
    count: d.count,
    percentage: totalCitedSlots > 0 ? roundRatio(d.count / totalCitedSlots, RatioUnits.fraction) : 0,
    answerShare: answerTotal > 0 ? roundRatio(d.count / answerTotal, RatioUnits.fraction) : 0,
    category: d.category,
    label: d.label,
    surfaceClass: d.surfaceClass,
    ...(d.ownedUrlAnswers ? { ownedUrlAnswers: d.ownedUrlAnswers } : {}),
  }))

  const shownSlots = shownEntries.reduce((sum, d) => sum + d.count, 0)

  // Surface-class roll-up over the FULL scope (every domain, not just shown).
  const classAgg = new Map<SurfaceClass, { count: number; domainCount: number }>()
  function addClass(surface: SurfaceClass, count: number) {
    if (count === 0) return
    const entry = classAgg.get(surface) ?? { count: 0, domainCount: 0 }
    entry.count += count
    entry.domainCount += 1
    classAgg.set(surface, entry)
  }
  for (const d of all) {
    // One slot per answer and host, including when the same answer cites
    // both an owned repository and an unrelated repository on the host.
    const owned = d.surfaceClass === SurfaceClasses.own ? 0 : d.ownedUrlAnswers
    addClass(SurfaceClasses.own, owned)
    addClass(d.surfaceClass, d.count - owned)
  }
  const bySurfaceClass: SurfaceClassCount[] = [...classAgg.entries()]
    .map(([surfaceClass, v]) => ({
      surfaceClass,
      label: surfaceClassLabel(surfaceClass),
      count: v.count,
      percentage: totalCitedSlots > 0 ? roundRatio(v.count / totalCitedSlots, RatioUnits.fraction) : 0,
      domainCount: v.domainCount,
    }))
    .sort((a, b) => b.count - a.count || a.surfaceClass.localeCompare(b.surfaceClass))

  // Category mix in answers over the FULL scope. `all` is already ranked, so
  // each category's first domains are its most cited ones.
  const categoryDomains = new Map<SourceCategory, DomainAgg[]>()
  for (const d of all) {
    const list = categoryDomains.get(d.category)
    if (list) list.push(d)
    else categoryDomains.set(d.category, [d])
  }
  const byCategory: SourceCategoryAnswerCount[] = [...categoryAnswers.entries()]
    .map(([category, answers]) => {
      const cited = categoryDomains.get(category) ?? []
      return {
        category,
        label: categoryLabel(category),
        answers,
        answerShare: answerTotal > 0 ? roundRatio(answers / answerTotal, RatioUnits.fraction) : 0,
        domainCount: cited.length,
        topDomains: cited.slice(0, SOURCE_CATEGORY_TOP_DOMAIN_LIMIT).map(d => ({ domain: d.domain, answers: d.count })),
      }
    })
    .sort((a, b) => b.answers - a.answers || a.category.localeCompare(b.category))

  return {
    totalCitedSlots,
    answerTotal,
    answersWithSources,
    domainTotal,
    entries,
    truncatedDomainCount: domainTotal - shownEntries.length,
    truncatedCitedSlots: totalCitedSlots - shownSlots,
    bySurfaceClass,
    byCategory,
  }
}

function buildCategoryCounts(counts: Map<SourceCategory, Map<string, number>>): SourceCategoryCount[] {
  let grandTotal = 0
  for (const domains of counts.values()) {
    for (const count of domains.values()) grandTotal += count
  }

  const result: SourceCategoryCount[] = []
  for (const [category, domains] of counts) {
    let categoryTotal = 0
    const domainEntries: Array<{ domain: string; count: number }> = []
    for (const [domain, count] of domains) {
      categoryTotal += count
      domainEntries.push({ domain, count })
    }
    domainEntries.sort((a, b) => b.count - a.count)

    result.push({
      category,
      label: categoryLabel(category),
      count: categoryTotal,
      percentage: grandTotal > 0 ? Math.round((categoryTotal / grandTotal) * 10000) / 10000 : 0,
      topDomains: domainEntries.slice(0, 5),
    })
  }

  result.sort((a, b) => b.count - a.count)
  return result
}

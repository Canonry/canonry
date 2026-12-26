import { and, asc, count, getTableColumns, desc, eq, gte, inArray, isNull, like, lte, ne, not, notInArray, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { runFills, auditLog, projectNotes, projects, competitors, querySnapshots, runs, queries, parseJsonColumn, researchRuns, researchRunQueries, insights, healthSnapshots } from '@canonry/canonry-db'
import { compileCompetitiveSignalResolver, providerKey } from '@canonry/canonry-intelligence'
import { runFillInProgress,
  auditHistoryQuerySchema,
  formatIsoDateInTimeZone,
  isCalendarDate,
  parseDecimalInteger,
  escapeLikePattern,
  type AuditHistoryQuery,
  CitationStates,
  ProjectSearchTargetCitationStates,
  resultsClearRequestSchema,
  runInProgress,
  type ResultsClearResponse,
  mentionStateFromAnswerMentioned,
  normalizeQueryText,
  notFound,
  readCitationState,
  externalCitationEvidence,
  RunKinds,
  validationError,
  visibilityStateFromAnswerMentioned,
  type CitationState,
  type ComputedTransition,
  type SnapshotDiffRow,
  combineCitationStates,
  ComputedTransitions,
  isCitationStateMeasured,
} from '@canonry/canonry-contracts'
import { isEmbedSurfaceRequest, requireAdminSession, requireScope } from './auth.js'
import { createSnapshotPlanAttributor } from './measurement-report-adapter.js'
import { compileSnapshotMentionResolver, writeAuditLog, notProbeRun, resolveProject } from './helpers.js'
import { redactNotificationDiff } from './notification-redaction.js'
import { competitorIdentityColumns } from './competitor-writes.js'
import { buildQueryAttribution, resolveCurrentQuery } from './visibility-attribution.js'

const historySnapshotColumns = {
  id: querySnapshots.id,
  runId: querySnapshots.runId,
  queryId: querySnapshots.queryId,
  query: queries.query,
  queryText: querySnapshots.queryText,
  provider: querySnapshots.provider,
  model: querySnapshots.model,
  citationState: querySnapshots.citationState,
  retrievalStatus: querySnapshots.retrievalStatus,
  answerMentioned: querySnapshots.answerMentioned,
  mentionIdentity: querySnapshots.mentionIdentity,
  answerText: querySnapshots.answerText,
  measurementExecutionId: querySnapshots.measurementExecutionId,
  requestedContext: querySnapshots.requestedContext,
  supportedContext: querySnapshots.supportedContext,
  wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
  location: querySnapshots.location,
  citedUrls: querySnapshots.citedUrls,
  captureStatus: querySnapshots.captureStatus,
}

type DiffMeasurement = NonNullable<SnapshotDiffRow['measurement']>
interface DiffObservation {
  queryId: string | null
  query: string | null
  citationState: CitationState | null
  mentioned: boolean | null
  measurement?: Omit<DiffMeasurement, 'run1SnapshotId' | 'run2SnapshotId' | 'run1Unchecked' | 'run2Unchecked'>
  snapshotId?: string
  unchecked?: boolean
}

export async function historyRoutes(app: FastifyInstance) {
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/results/clear', async request => {
    requireAdminSession(request)
    requireScope(request, 'runs.write')
    const project = resolveProject(app.db, request.params.name)
    const parsed = resultsClearRequestSchema.safeParse(request.body)
    if (!parsed.success) throw validationError('Invalid history cleanup request', { issues: parsed.error.issues })
    const input = parsed.data
    return app.db.transaction(tx => {
      const active = tx.select({ id: runs.id }).from(runs).where(and(eq(runs.projectId, project.id), eq(runs.kind, RunKinds['answer-visibility']), inArray(runs.status, ['queued', 'running']))).get()
      const activeResearch = tx.select({ id: researchRuns.id }).from(researchRuns).where(and(eq(researchRuns.projectId, project.id), inArray(researchRuns.status, ['queued', 'running']))).get()
      if (active || activeResearch) throw runInProgress(project.name, active ? 'answer-visibility' : 'research', (active ?? activeResearch)!.id)
      // A fill runs against a run that is already `partial`, so the active-run
      // check above does not see it. Clearing under it would delete the run
      // while provider calls it already paid for are still in flight.
      const activeFill = tx.select({ id: runFills.id, runId: runFills.runId }).from(runFills).where(and(eq(runFills.projectId, project.id), inArray(runFills.status, ['queued', 'running']))).get()
      if (activeFill) throw runFillInProgress(activeFill.runId, activeFill.id)
      const selectedRuns = tx.select({ id: runs.id, kind: runs.kind }).from(runs).where(and(eq(runs.projectId, project.id), inArray(runs.id, input.runIds))).all()
      const selectedResearch = tx.select({ id: researchRuns.id }).from(researchRuns).where(and(eq(researchRuns.projectId, project.id), inArray(researchRuns.id, input.researchRunIds))).all()
      if (selectedRuns.length !== input.runIds.length || selectedResearch.length !== input.researchRunIds.length) throw notFound('Selected saved run in project', project.name)
      if (selectedRuns.some(run => run.kind !== RunKinds['answer-visibility'])) throw validationError('Only answer-visibility runs and research batches can be cleared. Agent Readiness audit scans and integration runs are preserved.')
      const result: ResultsClearResponse = {
        dryRun: !input.confirm,
        runIds: input.runIds,
        researchRunIds: input.researchRunIds,
        querySnapshots: tx.select({ value: count() }).from(querySnapshots).where(inArray(querySnapshots.runId, input.runIds)).get()!.value,
        researchQueries: tx.select({ value: count() }).from(researchRunQueries).where(inArray(researchRunQueries.researchRunId, input.researchRunIds)).get()!.value,
        insights: tx.select({ value: count() }).from(insights).where(inArray(insights.runId, input.runIds)).get()!.value,
        healthSnapshots: tx.select({ value: count() }).from(healthSnapshots).where(inArray(healthSnapshots.runId, input.runIds)).get()!.value,
      }
      if (input.confirm) {
        // Foreign keys remove saved answers and derived run evidence atomically.
        // Query definitions, plans, schedules, audit history, and usage remain.
        tx.delete(researchRuns).where(and(eq(researchRuns.projectId, project.id), inArray(researchRuns.id, input.researchRunIds))).run()
        tx.delete(runs).where(and(eq(runs.projectId, project.id), inArray(runs.id, input.runIds))).run()
        writeAuditLog(tx, { projectId: project.id, actor: 'api', action: 'results.cleared', entityType: 'project', entityId: project.id, diff: result })
      }
      return result
    })
  })

  // GET /projects/:name/history — audit log for project
  app.get<{
    Params: { name: string }
    Querystring: HistoryQueryInput
  }>('/projects/:name/history', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const filters = [eq(auditLog.projectId, project.id)]
    if (request.operatorAccess !== true) filters.push(ne(auditLog.entityType, 'telemetry'))
    addAuditHistoryFilters(filters, parseAuditHistoryQuery(request.query))

    const rows = app.db
      .select()
      .from(auditLog)
      .where(and(...filters))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(parseBoundedInt(request.query.limit, 100, 500))
      .offset(parseBoundedInt(request.query.offset, 0, Number.MAX_SAFE_INTEGER))
      .all()

    return reply.send(rows.map(row => formatAuditEntry({ ...row, project: project.name })))
  })

  // GET /projects/:name/history/summary — counts (total, person, automatic, notes)
  // and per-day automatic rollup for a single project.
  app.get<{
    Params: { name: string }
    Querystring: Record<string, unknown>
  }>('/projects/:name/history/summary', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const query = parseHistorySummaryQuery(request.query)
    const timeZone = resolveSummaryTimeZone(query.tz)
    const filters = [eq(auditLog.projectId, project.id)]
    if (request.operatorAccess !== true) filters.push(ne(auditLog.entityType, 'telemetry'))
    addAuditHistoryFilters(filters, query)

    const summary = computeHistorySummary(app.db, filters, timeZone)
    const noteFilters: SQL[] = [eq(projectNotes.projectId, project.id)]
    if (query.since) noteFilters.push(gte(projectNotes.occurredOn, noteBoundaryDate(query.since, timeZone)))
    if (query.until) noteFilters.push(lte(projectNotes.occurredOn, noteBoundaryDate(query.until, timeZone)))
    if (isEmbedSurfaceRequest(request)) noteFilters.push(eq(projectNotes.clientVisible, true))
    const notes = app.db
      .select({ value: count() })
      .from(projectNotes)
      .where(and(...noteFilters))
      .get()?.value ?? 0

    return reply.send({ ...summary, notes })
  })

  // GET /history/summary — workspace counts (total, person, automatic) and
  // per-day automatic rollup. Respects project-scoped keys and operator visibility.
  app.get<{ Querystring: Record<string, unknown> }>('/history/summary', async (request, reply) => {
    const scopedProjectId = request.apiKey?.projectId
    const query = parseHistorySummaryQuery(request.query)
    const timeZone = resolveSummaryTimeZone(query.tz)
    const filters = scopedProjectId ? [eq(auditLog.projectId, scopedProjectId)] : []
    if (request.operatorAccess !== true) filters.push(ne(auditLog.entityType, 'telemetry'))
    addAuditHistoryFilters(filters, query)

    return reply.send(computeHistorySummary(app.db, filters, timeZone))
  })

  // GET /history — audit log. Full-instance keys see every project's entries;
  // a project-scoped key sees ONLY its own project's audit log. This global
  // list is not under the /projects/:name auth gate, so filter explicitly
  // (NULL-project instance-level entries are intentionally hidden from a
  // scoped key).
  app.get<{ Querystring: HistoryQueryInput }>('/history', async (request, reply) => {
    const scopedProjectId = request.apiKey?.projectId
    const filters = scopedProjectId ? [eq(auditLog.projectId, scopedProjectId)] : []
    // Internal telemetry state must not escape through its audit diff.
    if (request.operatorAccess !== true) filters.push(ne(auditLog.entityType, 'telemetry'))
    addAuditHistoryFilters(filters, parseAuditHistoryQuery(request.query))
    const rows = app.db
      .select({ ...getTableColumns(auditLog), project: projects.name })
      .from(auditLog)
      .leftJoin(projects, eq(auditLog.projectId, projects.id))
      .where(filters.length > 0 ? and(...filters) : undefined)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(parseBoundedInt(request.query.limit, 100, 500))
      .offset(parseBoundedInt(request.query.offset, 0, Number.MAX_SAFE_INTEGER))
      .all()

    return reply.send(rows.map(formatAuditEntry))
  })

  // GET /projects/:name/snapshots — query snapshots for project (paginated)
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string; offset?: string; location?: string }
  }>('/projects/:name/snapshots', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const limit = Math.max(0, Math.min(parseDecimalInteger(request.query.limit) ?? 50, 500))
    const offset = Math.max(0, parseDecimalInteger(request.query.offset) ?? 0)

    const locationFilter = request.query.location
    const snapshotWhere = and(
      eq(runs.projectId, project.id),
      notProbeRun(),
      locationFilter === undefined
        ? undefined
        : locationFilter === ''
          ? isNull(querySnapshots.location)
          : eq(querySnapshots.location, locationFilter),
    )

    const totalRow = app.db
      .select({ value: count() })
      .from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .where(snapshotWhere)
      .get()
    const total = totalRow?.value ?? 0

    if (total === 0 || limit === 0 || offset >= total) {
      return reply.send({ snapshots: [], total })
    }

    const competitiveSignalResolver = compileCompetitiveSignalResolver(app.db
      .select(competitorIdentityColumns)
      .from(competitors)
      .where(eq(competitors.projectId, project.id))
      .orderBy(competitors.domain)
      .all())
    const mentionResolver = compileSnapshotMentionResolver(project)

    // Paginate in SQL via the runs join so large projects never materialize
    // full-history rawResponse blobs in memory or hit SQLite's bind limit.
    const paged = app.db
      .select({
        ...historySnapshotColumns,
        versionId: runs.measurementPlanVersionId,
        rescoredOwnership: querySnapshots.rescoredOwnership,
        citationOwnership: runs.citationOwnership,
        citedDomains: querySnapshots.citedDomains,
        sourceCount: querySnapshots.sourceCount,
        resolvedCount: querySnapshots.resolvedCount,
        captureVersion: querySnapshots.captureVersion,
        competitorOverlap: querySnapshots.competitorOverlap,
        recommendedCompetitors: querySnapshots.recommendedCompetitors,
        rawResponse: querySnapshots.rawResponse,
        createdAt: querySnapshots.createdAt,
      })
      .from(querySnapshots)
      .innerJoin(runs, eq(querySnapshots.runId, runs.id))
      .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
      .where(snapshotWhere)
      .orderBy(desc(querySnapshots.createdAt), desc(querySnapshots.id))
      .limit(limit)
      .offset(offset)
      .all()

    const attribution = createSnapshotPlanAttributor(app.db, project.id)(paged)
    return reply.send({
      snapshots: paged.map(s => {
        const result = attribution.get(s.id)
        const rawResponse = parseJsonColumn<Record<string, unknown>>(s.rawResponse, {})
        const rawGroundingSources = Array.isArray(rawResponse.groundingSources)
          ? rawResponse.groundingSources
          : []
        const groundingSources = rawGroundingSources.filter(
          (source): source is { uri: string } =>
            typeof source === 'object'
            && source !== null
            && typeof (source as { uri?: unknown }).uri === 'string',
        )
        const prefixes = (s.rescoredOwnership ?? s.citationOwnership)?.ownedUrlPrefixes ?? project.ownedUrlPrefixes
        const competitiveSignals = competitiveSignalResolver.resolve({
          ...externalCitationEvidence(s, groundingSources, prefixes),
          answerText: s.answerText,
        })
        const answerMentioned = mentionResolver.observe(s)

        return {
          id: s.id,
          runId: s.runId,
          queryId: s.queryId,
          query: s.queryText ?? s.query,
          ...(s.versionId !== null || s.measurementExecutionId !== null
            ? { measurement: result?.kind === 'attributed' ? result.measurement : null }
            : {}),
          provider: s.provider,
          model: s.model,
          citationState: readCitationState(s),
          answerMentioned,
          visibilityState: answerMentioned === null ? null : visibilityStateFromAnswerMentioned(answerMentioned),
          mentionState: answerMentioned === null ? null : mentionStateFromAnswerMentioned(answerMentioned),
          mentionIdentity: s.mentionIdentity ?? null,
          answerText: s.answerText,
          citedDomains: s.citedDomains,
          citedUrls: s.citedUrls,
          captureStatus: s.captureStatus,
          sourceCount: s.sourceCount,
          resolvedCount: s.resolvedCount,
          captureVersion: s.captureVersion,
          ...competitiveSignals,
          // Legacy mixed signal retained for backwards compatibility.
          competitorOverlap: s.competitorOverlap,
          recommendedCompetitors: s.recommendedCompetitors,
          location: s.location,
          createdAt: s.createdAt,
        }
      }),
      total,
    })
  })

  // GET /projects/:name/timeline — per-query citation state over time
  app.get<{ Params: { name: string }; Querystring: { location?: string; limit?: string } }>('/projects/:name/timeline', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    // Get project queries
    const projectQueries = app.db
      .select()
      .from(queries)
      .where(eq(queries.projectId, project.id))
      .all()

    // Get project runs ordered by creation time.
    //
    // Restricted to `answer-visibility` runs — the only kind that writes
    // `query_snapshots` (the sole snapshot writer is the sweep path in
    // `job-runner.executeRun`, and `POST /projects/:name/runs` pins that
    // path's `kind` to the `answer-visibility` literal). Every field this
    // route returns is derived from snapshots, so including other kinds adds
    // nothing to the response — but it does consume the `limit` window.
    // Projects sync traffic every ~30 minutes while sweeps run roughly twice
    // a month, so an unfiltered `limit=20` selects ~10 hours of integration
    // syncs and zero sweeps, and every entry comes back with `runs: []`
    // (issue: "Query evidence" panel stuck on "Awaiting first run").
    // With the filter, `limit` means "the last N sweeps", which is what every
    // caller intends. `visibility-stats` filters on the same run kind, but also
    // narrows to completed/partial runs; this route deliberately does not, so a
    // failed sweep still appears in the timeline.
    const runKindFilter = and(
      eq(runs.projectId, project.id),
      notProbeRun(),
      eq(runs.kind, RunKinds['answer-visibility']),
    )
    const requestedLimit = parseOptionalPositiveInt(request.query.limit, 100)
    const projectRuns = requestedLimit == null
      ? app.db
        .select()
        .from(runs)
        .where(runKindFilter)
        .orderBy(asc(runs.createdAt), asc(runs.id))
        .all()
      : app.db
        .select()
        .from(runs)
        .where(runKindFilter)
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .limit(requestedLimit)
        .all()
        .reverse()

    if (projectRuns.length === 0 || projectQueries.length === 0) {
      return reply.send([])
    }

    const runIds = projectRuns.map(r => r.id)
    const runCreatedAtById = new Map(projectRuns.map(r => [r.id, r.createdAt]))
    const runLocationById = new Map(projectRuns.map(r => [r.id, r.location]))

    // Project only the columns timeline computes from (never load unused
    // rawResponse / answerEvidence / citedUrls / usage blobs) and push the
    // optional location predicate into SQL.
    const timelineLocationFilter = request.query.location
    const rawSnapshots = app.db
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
        location: querySnapshots.location,
        createdAt: querySnapshots.createdAt,
      })
      .from(querySnapshots)
      .where(and(
        inArray(querySnapshots.runId, runIds),
        timelineLocationFilter === undefined
          ? undefined
          : timelineLocationFilter === ''
            ? isNull(querySnapshots.location)
            : eq(querySnapshots.location, timelineLocationFilter),
      ))
      .all()

    const mentionResolver = compileSnapshotMentionResolver(project)
    const allSnapshots = rawSnapshots.map(snapshot => ({
      runId: snapshot.runId,
      queryId: snapshot.queryId,
      queryText: snapshot.queryText,
      provider: snapshot.provider,
      model: snapshot.model,
      citationState: readCitationState(snapshot),
      answerMentioned: mentionResolver.mentioned(snapshot),
      location: snapshot.location,
      createdAt: snapshot.createdAt,
    }))

    // Query attribution fallback ladder. A snapshot's primary link to a
    // query is `query_id` (FK). When the operator runs `query replace` or
    // `query remove`, the FK is `ON DELETE SET NULL` and `query_id` goes
    // to NULL — but `query_text` was denormalized onto the snapshot at
    // insert time (since ~2026-04-08) precisely so the snapshot can still
    // attribute itself to a query of the same text if one exists later.
    // For pre-2026-04-08 snapshots, `query_text` may also be NULL — those
    // are recovered via the audit-log-replay backfill in
    // `cnry repair snapshot-attribution`.
    //
    // `resolveCurrentQuery` attributes a snapshot the way every history
    // read does: by query_id, else by its stored text exactly, else by that
    // text with case ignored when exactly one tracked query has it (a query
    // removed and added back in another case keeps its earlier answers).
    const attribution = buildQueryAttribution(projectQueries)
    function resolveSnapQueryId(snap: typeof allSnapshots[number]): string | null {
      return resolveCurrentQuery(attribution, snap)?.id ?? null
    }

    type ResolvedTimelineSnapshot = typeof allSnapshots[number] & { resolvedQueryId: string }

    // A fill can arrive after later sweeps. Compare runs in the selected
    // window's order, using answer times only within the same sweep.
    const runPosition = new Map(runIds.map((id, index) => [id, index]))
    function bySweep(a: ResolvedTimelineSnapshot, b: ResolvedTimelineSnapshot) {
      return runPosition.get(a.runId)! - runPosition.get(b.runId)! || a.createdAt.localeCompare(b.createdAt)
    }

    // Single pass: deduplicate per (runId, queryId) and pre-index by query,
    // query->provider, and query->model so assembling per-query timelines is
    // O(S) rather than O(Q * S + Q^2 * M).
    const deduped = new Map<string, ResolvedTimelineSnapshot>()
    const runQueryStates = new Map<string, CitationState[]>()
    const rawByQueryProvider = new Map<string, Map<string, ResolvedTimelineSnapshot[]>>()
    const rawByQueryModel = new Map<string, Map<string, ResolvedTimelineSnapshot[]>>()

    for (const snap of allSnapshots) {
      // Skip snapshots that can't be attributed to a current query — they
      // have no query_id and their query_text doesn't match any current
      // query (likely an archived query). The repair command can recover
      // these by populating query_text from the audit log.
      const resolvedQueryId = resolveSnapQueryId(snap)
      if (!resolvedQueryId) continue
      const resolved: ResolvedTimelineSnapshot = { ...snap, resolvedQueryId }

      const runQueryKey = `${resolved.runId}:${resolvedQueryId}`
      const states = runQueryStates.get(runQueryKey)
      if (states) states.push(resolved.citationState)
      else runQueryStates.set(runQueryKey, [resolved.citationState])
      const existing = deduped.get(runQueryKey)
      if (!existing || (!existing.answerMentioned && resolved.answerMentioned)) {
        deduped.set(runQueryKey, resolved)
      }

      let byProvider = rawByQueryProvider.get(resolvedQueryId)
      if (!byProvider) {
        byProvider = new Map()
        rawByQueryProvider.set(resolvedQueryId, byProvider)
      }
      const provList = byProvider.get(resolved.provider)
      if (provList) provList.push(resolved)
      else byProvider.set(resolved.provider, [resolved])

      let byModel = rawByQueryModel.get(resolvedQueryId)
      if (!byModel) {
        byModel = new Map()
        rawByQueryModel.set(resolvedQueryId, byModel)
      }
      const modelKey = providerKey(resolved.provider, resolved.model)
      const modelList = byModel.get(modelKey)
      if (modelList) modelList.push(resolved)
      else byModel.set(modelKey, [resolved])
    }

    const dedupedByQuery = new Map<string, ResolvedTimelineSnapshot[]>()
    for (const [key, snap] of deduped) {
      const combined: ResolvedTimelineSnapshot = {
        ...snap,
        citationState: combineCitationStates(runQueryStates.get(key)!)!,
      }
      const list = dedupedByQuery.get(combined.resolvedQueryId)
      if (list) list.push(combined)
      else dedupedByQuery.set(combined.resolvedQueryId, [combined])
    }

    // Where an answer counts. An answer whose engine ignored the location is
    // saved without one and counts where its run asked from, as in the
    // visibility report of a Simple check. An Advanced run stores no location,
    // so its ignored answers stay unlocated, like those of a run without one.
    function placeOf(snap: ResolvedTimelineSnapshot): string | null {
      return snap.location ?? runLocationById.get(snap.runId) ?? null
    }

    // A run asks a query once per engine and location, but merging two
    // spellings of a query moves both spellings' answers onto the kept one,
    // so a run that asked both holds two answers in one engine's slot. Read
    // them as one answer, as `runs` does (mentioned if either was, cited if
    // either was), so an engine's history never changes inside one run. It
    // names the location if either answer used it.
    function oneAnswerPerRunAndLocation(snaps: readonly ResolvedTimelineSnapshot[]): ResolvedTimelineSnapshot[] {
      const slots = new Map<string, { snap: ResolvedTimelineSnapshot; location: string | null; states: CitationState[] }>()
      for (const snap of snaps) {
        const key = JSON.stringify([snap.runId, placeOf(snap)])
        const slot = slots.get(key)
        if (!slot) {
          slots.set(key, { snap, location: snap.location, states: [snap.citationState] })
          continue
        }
        slot.states.push(snap.citationState)
        slot.location ??= snap.location
        if (!slot.snap.answerMentioned && snap.answerMentioned) slot.snap = snap
      }
      return [...slots.values()]
        .map(({ snap, location, states }) => ({ ...snap, location, citationState: combineCitationStates(states)! }))
        .sort(bySweep)
    }

    function computeTransitions(snaps: readonly ResolvedTimelineSnapshot[], scope: 'query' | 'location') {
      // Query points combine all locations. Engine and model points keep
      // their own history for each place, including the unlocated slot.
      const previous = new Map<string | null, { answerMentioned: boolean; lastMeasured: CitationState | null }>()
      return snaps.map(snap => {
        const runCreatedAt = runCreatedAtById.get(snap.runId)
        const key = scope === 'location' ? placeOf(snap) : null
        const prev = previous.get(key)
        const lastMeasured = prev?.lastMeasured ?? null
        const transition = citationTransition(lastMeasured, snap.citationState)
        previous.set(key, {
          answerMentioned: snap.answerMentioned,
          // An answer without sources can change mentions but cannot reset the citation baseline.
          lastMeasured: isCitationStateMeasured(snap.citationState) ? snap.citationState : lastMeasured,
        })
        let visibilityTransition: string = snap.answerMentioned ? 'visible' : 'not-visible'
        let mentionTransition: string = snap.answerMentioned ? 'mentioned' : 'not-mentioned'

        if (!prev) {
          visibilityTransition = 'new'
          mentionTransition = 'new'
        } else if (prev.answerMentioned !== snap.answerMentioned) {
          mentionTransition = snap.answerMentioned ? 'emerging' : 'lost'
          visibilityTransition = mentionTransition
        }

        return {
          runId: snap.runId,
          createdAt: runCreatedAt ?? snap.createdAt,
          citationState: snap.citationState,
          transition,
          answerMentioned: snap.answerMentioned,
          // Legacy aliases of `mentionState` / `mentionTransition`.
          visibilityState: snap.answerMentioned ? 'visible' : 'not-visible',
          visibilityTransition,
          // Canonical-vocabulary fields — new consumers prefer these.
          mentionState: snap.answerMentioned ? 'mentioned' : 'not-mentioned',
          mentionTransition,
          location: snap.location,
        }
      })
    }

    // Build per-query timeline
    const timeline = projectQueries.map(q => {
      const qSnapshots = (dedupedByQuery.get(q.id) ?? [])
        .sort(bySweep)

      const runEntries = computeTransitions(qSnapshots, 'query')

      // Build per-provider run histories from raw snapshots
      const providerRuns: Record<string, typeof runEntries> = {}
      const byProvider = rawByQueryProvider.get(q.id)
      if (byProvider) {
        for (const [provider, provSnaps] of byProvider) {
          providerRuns[provider] = computeTransitions(oneAnswerPerRunAndLocation(provSnaps), 'location')
        }
      }

      // Keep existing provider:model keys. A literal "unknown" or a colon
      // inside either name can make the label ambiguous. Reserve it for the
      // missing model first, then break ties independently of snapshot order.
      const modelRuns: Record<string, typeof runEntries> = {}
      let modelRunIdentities: Record<string, { provider: string; model: string | null }> | undefined
      const byModel = rawByQueryModel.get(q.id)
      if (byModel) {
        const owners = new Map<string, { key: string; model: string | null }>()
        for (const [key, group] of byModel) {
          const { provider, model } = group[0]!
          const label = `${provider}:${model ?? 'unknown'}`
          const owner = owners.get(label)
          if (!owner || model === null || (owner.model !== null && key < owner.key)) {
            owners.set(label, { key, model })
          }
        }
        for (const [key, modelSnaps] of byModel) {
          const { provider, model } = modelSnaps[0]!
          const label = `${provider}:${model ?? 'unknown'}`
          // Encoded tuples contain no literal colon and cannot mask a legacy key.
          const wireKey = owners.get(label)?.key === key ? label : encodeURIComponent(key)
          if (wireKey !== label || provider.includes(':') || model?.includes(':') || model === 'unknown') {
            modelRunIdentities ??= {}
            modelRunIdentities[wireKey] = { provider, model }
          }
          modelRuns[wireKey] = computeTransitions(oneAnswerPerRunAndLocation(modelSnaps), 'location')
        }
      }

      return {
        query: q.query,
        runs: runEntries,
        providerRuns,
        modelRuns,
        ...(modelRunIdentities && { modelRunIdentities }),
      }
    })

    return reply.send(timeline)
  })

  // GET /projects/:name/snapshots/diff — compare two runs
  app.get<{
    Params: { name: string }
    Querystring: { run1: string; run2: string }
  }>('/projects/:name/snapshots/diff', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const { run1, run2 } = request.query
    if (!run1 || !run2) {
      throw validationError('Both run1 and run2 query params are required')
    }

    const requestedRunIds = [...new Set([run1, run2])]
    const runRows = app.db
      .select({
        id: runs.id, projectId: runs.projectId, versionId: runs.measurementPlanVersionId,
        identity: runs.measurementExecutionIdentity,
      })
      .from(runs)
      .where(and(eq(runs.projectId, project.id), inArray(runs.id, requestedRunIds)))
      .all()
    const runsById = new Map(runRows.map(row => [row.id, row]))
    for (const runId of requestedRunIds) {
      if (!runsById.has(runId)) throw notFound('Run', runId)
    }

    const mentionResolver = compileSnapshotMentionResolver(project)
    const attribute = createSnapshotPlanAttributor(app.db, project.id)
    let currentQueries: ReturnType<typeof buildQueryAttribution> | undefined
    const diffSide = (runId: string) => {
      const run = runsById.get(runId)!
      const rows = app.db
        .select({
          ...historySnapshotColumns,
          // Only historical Advanced answers need the provider blob for URL recovery.
          rawResponse: sql<string | null>`case when ${querySnapshots.measurementExecutionId} is not null
            and ${querySnapshots.citedUrls} is null and ${querySnapshots.captureStatus} is null
            then ${querySnapshots.rawResponse} end`,
        })
        .from(querySnapshots)
        .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
        .where(eq(querySnapshots.runId, runId))
        .all()
      const attribution = attribute(rows)
      const observations = new Map<string, DiffObservation>()
      for (const s of rows) {
        const query = s.queryText ?? s.query
        if (run.versionId !== null || s.measurementExecutionId !== null) {
          const result = attribution.get(s.id)
          const plan = result?.kind === 'attributed' ? result.measurement : undefined
          // An unusable slot stays identifiable without inheriting the project's
          // answer or matching another answer with similarly missing provenance.
          for (const target of plan?.targets.length ? plan.targets : [null]) {
            const measurement = {
              revision: plan?.revision ?? null, executionId: s.measurementExecutionId,
              provider: s.provider, model: s.model, executionChecksum: run.identity?.checksum ?? null,
              targetKey: target?.targetKey ?? null, label: target?.label ?? null,
              queryClass: target?.queryClass ?? null, marketKeys: target?.marketKeys ?? [],
            }
            const key = target && measurement.executionChecksum
              ? JSON.stringify(['plan', run.versionId, measurement.executionChecksum, s.measurementExecutionId,
                  s.provider, s.model, target.targetKey, target.queryClass, target.marketKeys])
              : JSON.stringify(['unpaired', s.id, measurement.targetKey])
            const state = target?.citationState
            observations.set(key, {
              queryId: s.queryId, query, measurement, snapshotId: s.id,
              unchecked: state === ProjectSearchTargetCitationStates.unchecked,
              citationState: state === ProjectSearchTargetCitationStates.unchecked ? null : state ?? null,
              mentioned: target?.mentioned ?? null,
            })
          }
          continue
        }

        // Simple comparisons combine engines per tracked query, independently
        // for each signal. Removing a query clears its FK but preserves its text.
        // Use the timeline's exact/unique normalized match when a query was
        // re-added. Only load the current basket when an orphan needs it.
        let queryId = s.queryId
        if (queryId === null && s.queryText) {
          currentQueries ??= buildQueryAttribution(app.db.select({ id: queries.id, query: queries.query })
            .from(queries).where(eq(queries.projectId, project.id)).all())
          queryId = resolveCurrentQuery(currentQueries, s)?.id ?? null
        }
        const text = queryId === null && query ? normalizeQueryText(query) : ''
        const key = queryId !== null ? `query:${queryId}` : text ? `text:${text}` : `snapshot:${s.id}`
        const existing = observations.get(key)
        const observed = mentionResolver.observe(s)
        observations.set(key, {
          queryId, query: existing?.query ?? query,
          citationState: combineCitationStates([...(existing?.citationState ? [existing.citationState] : []), readCitationState(s)]),
          // Any checked positive wins. A run with no checked answer stays unknown.
          mentioned: existing?.mentioned === true || observed === true ? true : existing?.mentioned ?? observed,
        })
      }
      return observations
    }
    const map1 = diffSide(run1)
    const map2 = run1 === run2 ? map1 : diffSide(run2)
    const crossesPlanBoundary = runsById.get(run1)!.versionId !== runsById.get(run2)!.versionId
    const keys = new Set([...map1.keys(), ...map2.keys()])
    const diff: SnapshotDiffRow[] = [...keys].map(key => {
      const s1 = map1.get(key)
      const s2 = map2.get(key)
      const measurement = s2?.measurement ?? s1?.measurement
      const run1State = s1?.citationState ?? null
      const run2State = s2?.citationState ?? null
      const run1AnswerMentioned = s1?.mentioned ?? null
      const run2AnswerMentioned = s2?.mentioned ?? null
      // A missing or unchecked Property is not a lost citation or mention.
      // Preserve Simple's established added/removed-query flags.
      const simple = !measurement && !crossesPlanBoundary
      return {
        queryId: s2?.queryId ?? s1?.queryId ?? null,
        query: s2?.query ?? s1?.query ?? null,
        ...(measurement ? { measurement: {
          ...measurement,
          run1SnapshotId: s1?.snapshotId ?? null, run2SnapshotId: s2?.snapshotId ?? null,
          run1Unchecked: s1?.unchecked ?? false, run2Unchecked: s2?.unchecked ?? false,
        } } : {}),
        run1State, run2State, run1AnswerMentioned, run2AnswerMentioned,
        run1VisibilityState: run1AnswerMentioned === null ? null : visibilityStateFromAnswerMentioned(run1AnswerMentioned),
        run2VisibilityState: run2AnswerMentioned === null ? null : visibilityStateFromAnswerMentioned(run2AnswerMentioned),
        run1MentionState: run1AnswerMentioned === null ? null : mentionStateFromAnswerMentioned(run1AnswerMentioned),
        run2MentionState: run2AnswerMentioned === null ? null : mentionStateFromAnswerMentioned(run2AnswerMentioned),
        changed: (simple || (run1State !== null && run2State !== null))
          && run1State !== CitationStates['not-measured'] && run2State !== CitationStates['not-measured']
          && run1State !== run2State,
        visibilityChanged: (run1AnswerMentioned !== null || (simple && !s1))
          && (run2AnswerMentioned !== null || (simple && !s2))
          && run1AnswerMentioned !== run2AnswerMentioned,
      }
    })

    return reply.send({ run1, run2, diff })
  })
}

/**
 * One answer's citation transition given the last measured state before it.
 * The first measured answer is `new`; an answer without sources is
 * `not-measured` and leaves the last measured state for the next one.
 */
function citationTransition(lastMeasured: CitationState | null, state: CitationState): ComputedTransition {
  if (!isCitationStateMeasured(state)) return ComputedTransitions['not-measured']
  if (lastMeasured === null) return ComputedTransitions.new
  if (lastMeasured === CitationStates['not-cited'] && state === CitationStates.cited) return ComputedTransitions.emerging
  if (lastMeasured === CitationStates.cited && state === CitationStates['not-cited']) return ComputedTransitions.lost
  return state === CitationStates.cited ? ComputedTransitions.cited : ComputedTransitions['not-cited']
}

function formatAuditEntry(row: {
  project?: string | null
  id: string
  projectId: string | null
  actor: string
  action: string
  entityType: string
  entityId: string | null
  diff: string | null
  userAgent: string | null
  actorSession: string | null
  requestId: string | null
  credentialId: string | null
  createdAt: string
}) {
  return {
    id: row.id,
    projectId: row.projectId,
    project: row.project ?? null,
    actor: row.actor,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    diff: row.diff
      ? row.entityType === 'notification'
        ? redactNotificationDiff(parseJsonColumn<unknown>(row.diff, null))
        : parseJsonColumn<unknown>(row.diff, null)
      : null,
    userAgent: row.userAgent,
    actorSession: row.actorSession,
    requestId: row.requestId,
    credentialId: row.credentialId,
    createdAt: row.createdAt,
  }
}

const AUTOMATIC_AUDIT_ACTORS = ['scheduler', 'system', 'sample-data'] as const
/** A schedule reads the logs every few minutes with an API key, and no such row says so. Only a signed-in person is known to have asked. */
const LOG_READ_AUDIT_ACTIONS = [
  'traffic.cloudflare.queue-synced', 'traffic.cloud-run.synced', 'traffic.vercel.synced', 'traffic.wordpress.synced',
] as const

const actorClassSchema = z.enum(['person', 'automatic', 'all'])
type ActorClass = z.infer<typeof actorClassSchema>

const historyListQuerySchema = auditHistoryQuerySchema.extend({
  actorClass: actorClassSchema.optional().default('all'),
})
type HistoryListQuery = z.infer<typeof historyListQuerySchema>
type HistoryQueryInput = AuditHistoryQuery & { actorClass?: ActorClass }

const historySummaryQuerySchema = auditHistoryQuerySchema.omit({ limit: true, offset: true }).extend({
  tz: z.string().trim().min(1).optional(),
})
type HistorySummaryQuery = z.infer<typeof historySummaryQuerySchema>

/**
 * Strict 0/1 SQLite predicate for timer-driven and seeded audit rows so
 * `NOT (automatic)` never drops rows with NULL or malformed `diff`.
 */
function automaticAuditPredicate(): SQL {
  return or(
    inArray(auditLog.actor, AUTOMATIC_AUDIT_ACTORS),
    and(inArray(auditLog.action, LOG_READ_AUDIT_ACTIONS), not(like(auditLog.actor, 'user:%'))),
    and(
      eq(auditLog.action, 'sentiment.job-admitted'),
      sql`CASE WHEN json_valid(${auditLog.diff}) AND json_extract(${auditLog.diff}, '$.origin') = 'automatic' THEN 1 ELSE 0 END = 1`,
    ),
  )!
}

function parseAuditHistoryQuery(query: unknown): HistoryListQuery {
  const parsed = historyListQuerySchema.safeParse(query)
  if (!parsed.success) throw validationError('Invalid audit history filters', { issues: parsed.error.issues })
  return parsed.data
}

function parseHistorySummaryQuery(query: unknown): HistorySummaryQuery {
  const parsed = historySummaryQuerySchema.safeParse(query)
  if (!parsed.success) throw validationError('Invalid audit history summary filters', { issues: parsed.error.issues })
  return parsed.data
}

function resolveSummaryTimeZone(raw: string | undefined): string {
  const tz = raw ?? 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
  } catch {
    throw validationError(`Invalid IANA time zone "${tz}".`)
  }
  return tz
}

function noteBoundaryDate(raw: string, timeZone: string): string {
  return isCalendarDate(raw) ? raw : formatIsoDateInTimeZone(new Date(raw).toISOString(), timeZone)
}

function computeHistorySummary(db: FastifyInstance['db'], filters: SQL[], timeZone: string) {
  const automaticPredicate = automaticAuditPredicate()
  const whereClause = filters.length > 0 ? and(...filters) : undefined
  const countsRow = db
    .select({
      total: count(),
      automatic: sql<number>`coalesce(sum(case when ${automaticPredicate} then 1 else 0 end), 0)`,
    })
    .from(auditLog)
    .where(whereClause)
    .get()
  const total = countsRow?.total ?? 0
  const automatic = Number(countsRow?.automatic ?? 0)
  const person = total - automatic

  const dayMap = new Map<string, { total: number; kinds: Map<string, number> }>()
  if (automatic > 0) {
    const autoWhere = filters.length > 0 ? and(...filters, automaticPredicate) : automaticPredicate
    const autoRows = db
      .select({ action: auditLog.action, createdAt: auditLog.createdAt })
      .from(auditLog)
      .where(autoWhere)
      .all()
    for (const row of autoRows) {
      const day = formatIsoDateInTimeZone(row.createdAt, timeZone)
      let bucket = dayMap.get(day)
      if (!bucket) {
        bucket = { total: 0, kinds: new Map() }
        dayMap.set(day, bucket)
      }
      bucket.total += 1
      bucket.kinds.set(row.action, (bucket.kinds.get(row.action) ?? 0) + 1)
    }
  }

  const automaticDays = [...dayMap.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, bucket]) => ({
      day,
      total: bucket.total,
      kinds: [...bucket.kinds.entries()]
        .map(([action, countValue]) => ({ action, count: countValue }))
        .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action)),
    }))

  return { total, person, automatic, timeZone, automaticDays }
}

function addAuditHistoryFilters(filters: SQL[], query: Omit<HistoryListQuery, 'limit' | 'offset' | 'actorClass'> & { actorClass?: ActorClass }): void {
  if (query.since) filters.push(gte(auditLog.createdAt, new Date(query.since).toISOString()))
  if (query.until) filters.push(lte(auditLog.createdAt, new Date(query.until).toISOString()))
  if (query.actionPrefix) filters.push(sql`${auditLog.action} LIKE ${escapeLikePattern(query.actionPrefix) + '%'} ESCAPE '\\'`)
  if (query.entityId) filters.push(eq(auditLog.entityId, query.entityId))
  if (query.excludeEntityTypes?.length) filters.push(notInArray(auditLog.entityType, query.excludeEntityTypes))
  if (query.action) filters.push(eq(auditLog.action, query.action))
  // `api` was the historical category for HTTP writes. Keep it useful after
  // attribution gained exact key/user identities, while exact actor lookups
  // (including `api-key:<id>` and `user:<id>`) remain exact.
  if (query.actor === 'api') filters.push(or(
    eq(auditLog.actor, 'api'),
    like(auditLog.actor, 'api-key:%'),
    like(auditLog.actor, 'user:%'),
  )!)
  else if (query.actor) filters.push(eq(auditLog.actor, query.actor))
  if (query.entityType) filters.push(eq(auditLog.entityType, query.entityType))
  if (query.actorClass === 'automatic') filters.push(automaticAuditPredicate())
  else if (query.actorClass === 'person') filters.push(not(automaticAuditPredicate()))
}

function parseBoundedInt(value: string | number | undefined, fallback: number, max: number): number {
  const parsed = typeof value === 'number' ? value : parseDecimalInteger(value)
  if (parsed === null || !Number.isSafeInteger(parsed) || parsed < 0) return fallback
  return Math.min(parsed, max)
}

function parseOptionalPositiveInt(value: string | undefined, max: number): number | undefined {
  if (value === undefined) return undefined
  const parsed = parseDecimalInteger(value)
  if (parsed === null || parsed <= 0) throw validationError('"limit" must be a positive integer')
  return Math.min(parsed, max)
}

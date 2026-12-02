import crypto from 'node:crypto'
import { and, eq, ne, asc, desc, inArray, notInArray, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { runs, querySnapshots, queries, projects, competitors, parseJsonColumn } from '@canonry/canonry-db'
import { compileCompetitiveSignalResolver } from '@canonry/canonry-intelligence'
import type { LocationContext, MeasurementExecutionIdentity, MeasurementRunScope, ProviderAccountStreak, ProviderDispatchMode, RunDashboardProjectionDto, RunDispatchModes, RunListFilterQuery, RunSyncSummary } from '@canonry/canonry-contracts'
import {
  DASHBOARD_READ_CAPABILITY,
  ProviderWorkflows,
  SEO_RUN_SCOPE,
  type ProviderRouteFamily,
  AppError as AppErrorClass,
  type AppError,
  batchDispatchRefusalMessage,
  ProviderDispatchModes,
  providerDispatchModeSchema,
  resolveRunDispatchModes,
  summarizeRunUsage,
  RunStatuses,
  measurementRunScopeIsEmpty,
  RunKinds,
  RunTriggers,
  runKindSchema,
  runListFilterQuerySchema,
  runStatusSchema,
  runTriggerRequestSchema,
  noProvider,
  noQueries,
  unsupportedKind,
  runFillInProgress,
  runFillRefused,
  runFillRequestSchema,
  runInProgress,
  runNotCancellable,
  notFound,
  validationError,
  parseRunError,
  serializeRunError,
  readCitationState,
  retrievedSourceSchema,
  FULL_READ_CAPABILITY,
  type RetrievedSource,
  OVERVIEW_ACTIVITY_DEFAULT_DAYS,
  OVERVIEW_ACTIVITY_EXCLUDED_KINDS,
  overviewActivityRuns,
  type RunKind,
  type RunStatus,
  type RunTrigger,
} from '@canonry/canonry-contracts'
import { z } from 'zod'
import { compileSnapshotMentionResolver, notProbeRun, resolveProject, writeAuditLog } from './helpers.js'
import { assertProjectScope, requireScope, requireAdminSession } from './auth.js'
import { gte, lte } from 'drizzle-orm'
import { activeRevisionProviders, assertMeasurementRunStampable, assertPublishedMeasurementPlanForSweep, hasActiveMeasurementPlan, providerAccountAdmission, providersARunWouldCall, providersFailingError, queueRunIfProjectIdle, resolveRunLocation, resolveRunnableProviderSelection, runAdmissionState, previewManualRun } from './run-queue.js'
import { queueRunFill, readRunCompleteness } from './run-fill.js'
import { readRunProviderBatches } from './provider-batches.js'
import { summarizeRunQueryCounts } from './run-query-counts.js'
import { cancelSeoRefresh } from './seo.js'
import { competitorIdentityColumns } from './competitor-writes.js'
import { assertProviderRouteScope, invalidProviderSelections, providerRouteFamilies } from './provider-models.js'
import type { ProviderAdapterInfo } from './settings.js'

export interface RunRoutesOptions {
  onRunCreated?: (runId: string, projectId: string, providers?: string[], location?: LocationContext | null) => void
  /**
   * Lets a local host interrupt in-process work after the durable status flip.
   * The route remains storage-only when no host has an executor to abort.
   */
  onRunCancelled?: (runId: string, projectId: string) => void
  /** Valid provider names from registered adapters — used to reject unknown providers */
  validProviderNames?: string[]
  /** Adapter descriptions: route families and which workflows each route may run. */
  providerAdapters?: ProviderAdapterInfo[]
  /** Current provider registry membership. When omitted, activation preflight is disabled. */
  getRunnableProviderNames?: () => readonly string[]
  /** Provider → the model this instance has it pointed at, for freezing model identity. */
  getEffectiveProviderModels?: () => Readonly<Record<string, string>>
  /** Fired after a fill commits, so the host can execute it. */
  onRunFillCreated?: (fillId: string, runId: string, projectId: string) => void
  /** Provider → requests allowed per UTC day, so fill admission can refuse what quota would. */
  getProviderDailyLimits?: () => Readonly<Record<string, number>>
  /**
   * Providers this host can dispatch to a provider batch API right now: the
   * adapter has a batch capability AND `providers.<name>.batch.enabled` is
   * true. Omitted means none can, so every run is sync.
   */
  getBatchEligibleProviderNames?: () => readonly string[]
}

export async function runRoutes(app: FastifyInstance, opts: RunRoutesOptions) {
  const routeFamilies = providerRouteFamilies(opts.providerAdapters)
  // POST /projects/:name/runs — trigger a run
  app.post<{
    Params: { name: string }
    Body: { kind?: string; trigger?: string; providers?: string[]; location?: string; allLocations?: boolean; noLocation?: boolean }
  }>('/projects/:name/runs', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const body = parseRunTriggerRequest(request.body ?? {})

    const now = new Date().toISOString()
    const kind = body.kind ?? RunKinds['answer-visibility']
    const trigger = body.trigger ?? RunTriggers.manual
    assertPublishedMeasurementPlanForSweep(app.db, { projectId: project.id, kind, trigger })
    const rawProviders = body.providers
    if (rawProviders?.length) {
      const normalized = rawProviders.map(p => p.trim().toLowerCase()).filter(Boolean)
      const validNames = opts.validProviderNames ?? []
      if (validNames.length) {
        const invalid = invalidProviderSelections(normalized, validNames, opts.providerAdapters, ProviderWorkflows['visibility-sweep'])
        if (invalid.length) {
          throw validationError(`Invalid provider(s): ${invalid.join(', ')}. Must be one of: ${validNames.join(', ')}`, {
            invalidProviders: invalid,
            validProviders: validNames,
          })
        }
      }
      rawProviders.splice(0, rawProviders.length, ...normalized)
    }
    const providers = rawProviders?.length ? rawProviders : undefined
    const revisionProviders = activeRevisionProviders(app.db, project.id)
    assertProviderRouteScope(request, providers ?? [], [...project.providers, ...revisionProviders], routeFamilies)

    // Validate activation state before queuing a normal sweep. Probe runs keep
    // their existing operator-test semantics and are validated by the worker.
    const shouldPreflight = trigger !== RunTriggers.probe
      && opts.getRunnableProviderNames !== undefined
    const trackedRows = (body.queries?.length || shouldPreflight)
      ? app.db
          .select({ query: queries.query })
          .from(queries)
          .where(eq(queries.projectId, project.id))
          .all()
      : []
    // A scope that names nothing is not a request for everything. An agent
    // whose filter came back empty would otherwise buy a full sweep by
    // accident; omitting the field entirely is how you ask for one.
    if (body.measurementScope !== undefined && measurementRunScopeIsEmpty(body.measurementScope)) {
      throw validationError(
        'The measurement scope names nothing to measure. Name at least one group or target, '
        + 'or leave the scope out entirely to run a full AI Visibility check.',
      )
    }

    // A published plan sets the location per execution node, so a per-run
    // location has nothing to apply to. Rejecting says so; accepting would
    // take the flag and ignore it. `--all-locations` also bypasses the queue
    // helper entirely, which would leave a plan project with unstamped runs.
    if (hasActiveMeasurementPlan(app.db, project.id) && (body.location || body.allLocations || body.noLocation)) {
      throw validationError(
        'This project measures a published measurement plan, which sets the location for each question itself. '
        + 'Run it without "location", "allLocations", or "noLocation".',
      )
    }

    // Two different subset mechanisms. A plan-scoped run executes the plan's
    // own execution nodes and never reads the run's query list, so accepting
    // both would silently drop one of them.
    if (body.queries?.length && !measurementRunScopeIsEmpty(body.measurementScope)) {
      throw validationError(
        'A run can be narrowed by queries or by a measurement scope, not both. '
        + 'Drop "queries" to measure a slice of the plan, or drop "measurementScope" to measure specific questions.',
      )
    }

    // Validate that body.queries (if provided) is a subset of the project's
    // tracked queries. Untracked queries can't produce snapshots (no queries
    // row to FK against), so we reject up-front rather than silently dropping.
    let scopedQueries: string[] | null = null
    if (body.queries?.length) {
      const tracked = new Set(trackedRows.map(r => r.query))
      const missing = body.queries.filter(q => !tracked.has(q))
      if (missing.length) {
        throw validationError(`Queries not tracked on project "${project.name}": ${missing.join(', ')}`, {
          missing,
          tracked: [...tracked],
        })
      }
      scopedQueries = body.queries
    }
    const queriesColumn = scopedQueries ?? null

    if (shouldPreflight) {
      // A published plan froze its own questions. Deleting a query from the
      // live library must not retroactively make a published revision
      // unrunnable — and the scheduler never consulted the live library, so
      // without this the two paths disagreed about the same project. A scoped
      // run checks only the execution nodes it will actually dispatch.
      const measuresAPlan = hasActiveMeasurementPlan(app.db, project.id)
      const scopedRevisionProviders = activeRevisionProviders(app.db, project.id, {
        measurementScope: body.measurementScope ?? null,
        queries: scopedQueries,
      })
      const preflightError = answerVisibilityPreflightError({
        projectName: project.name,
        projectProviders: scopedRevisionProviders.length > 0 ? scopedRevisionProviders : project.providers,
        requestedProviders: providers,
        runnableProviderNames: opts.getRunnableProviderNames!(),
        routeFamilies,
        trackedQueryCount: measuresAPlan ? 1 : trackedRows.length,
      })
      if (preflightError) throw preflightError
    }

    const projectLocations = project.locations
    const resolvedLocation = resolveRunLocation(project, body)

    // Handle --all-locations: create one run per configured location.
    //
    // The fan-out is atomic with respect to the (project, kind) idle lock:
    // a single transaction checks for an active run of this kind and, if none
    // exists, inserts the per-location runs. Two concurrent --all-locations
    // calls (manual + scheduled, two CLI shells, etc.) can no longer stack
    // duplicate sweeps on the same project, double-billing provider calls
    // and racing snapshots into the same window.
    if (body.allLocations) {
      if (projectLocations.length === 0) {
        throw validationError('No locations configured for this project')
      }
      // A location fan-out only exists for planless projects (a plan sets the
      // location per question, and is refused above), and planless runs never
      // batch. Refuse here, since this branch bypasses the queue helper.
      if (body.dispatchMode === ProviderDispatchModes.batch) {
        const { ineligible } = resolveRunDispatchModes({
          trigger,
          requestedMode: body.dispatchMode,
          providers: resolveRunnableProviderSelection({
            requestedProviders: providers,
            projectProviders: project.providers,
            runnableProviders: opts.getRunnableProviderNames?.(),
            routeFamilies,
          }).selectedProviders,
          expectedSlots: null,
          scoped: queriesColumn !== null,
          batchEligibleProviders: opts.getBatchEligibleProviderNames?.() ?? null,
        })
        throw validationError(batchDispatchRefusalMessage(ineligible), { ineligible })
      }

      const result = app.db.transaction((tx) => {
        const activeRun = tx
          .select({ id: runs.id })
          .from(runs)
          .where(and(
            eq(runs.projectId, project.id),
            eq(runs.kind, kind),
            or(eq(runs.status, 'queued'), eq(runs.status, 'running')),
          ))
          .get()
        if (activeRun) {
          return { conflict: true as const, activeRunId: activeRun.id }
        }
        // Same admission rule as the queue helper this branch bypasses: one
        // decision for the whole fan-out, so every location skips the same providers.
        const admission = providerAccountAdmission(tx, {
          projectId: project.id,
          trigger,
          force: body.force ?? false,
          now,
          providers: () => {
            const runnable = opts.getRunnableProviderNames?.()
            const roster = resolveRunnableProviderSelection({
              requestedProviders: providers,
              projectProviders: project.providers,
              runnableProviders: runnable,
              routeFamilies,
            }).selectedProviders
            return providersARunWouldCall(roster, runnable, routeFamilies)
          },
        })
        if (admission.refused) return { conflict: false as const, refused: admission.refused }
        const skippedProviders = Object.keys(admission.skipped).length > 0 ? admission.skipped : null

        const inserted: Array<{ runId: string; loc: LocationContext }> = []
        for (const loc of projectLocations) {
          const runId = crypto.randomUUID()
          tx.insert(runs).values({
            id: runId,
            projectId: project.id,
            kind,
            status: 'queued',
            trigger,
            location: loc.label,
            queries: queriesColumn,
            skippedProviders,
            createdAt: now,
          }).run()
          inserted.push({ runId, loc })
        }
        return { conflict: false as const, inserted }
      })

      if (result.conflict) {
        throw runInProgress(project.name, kind, result.activeRunId)
      }
      if (result.refused) throw providersFailingError(project.name, result.refused)

      const results = []
      for (const { runId, loc } of result.inserted) {
        writeAuditLog(app.db, {
          projectId: project.id,
          actor: 'api',
          action: 'run.created',
          entityType: 'run',
          entityId: runId,
        })
        const r = app.db.select().from(runs).where(eq(runs.id, runId)).get()!
        if (opts.onRunCreated) {
          opts.onRunCreated(runId, project.id, providers, loc)
        }
        results.push({ ...formatRun(r), location: loc.label })
      }
      return reply.status(207).send(results)
    }

    const locationLabel = resolvedLocation?.label ?? null
    // `dispatchMode` is TUNING, not identity (api-routes AGENTS.md, "Request
    // parameters"): it changes how the providers are called and what the
    // answers cost, never what is measured, so it stays out of the execution
    // identity and every series. It is frozen on the run row regardless. This
    // route never reuses an in-flight run (a second sweep is a 409), so the
    // parameter can never be dropped onto another request's run. `force` is
    // neither: it decides only whether the run is admitted, and is not stored.
    const queueResult = queueRunIfProjectIdle(app.db, {
      createdAt: now,
      kind,
      projectId: project.id,
      trigger,
      location: locationLabel,
      queries: queriesColumn,
      providers,
      runnableProviders: opts.getRunnableProviderNames?.(),
      routeFamilies,
      providerModels: opts.getEffectiveProviderModels?.(),
      measurementScope: body.measurementScope ?? null,
      dispatchMode: body.dispatchMode ?? null,
      batchEligibleProviders: opts.getBatchEligibleProviderNames?.() ?? null,
      force: body.force ?? false,
    })

    if (queueResult.conflict) throw runInProgress(project.name, kind, queueResult.activeRunId)
    if (queueResult.refused) throw providersFailingError(project.name, queueResult.refused)

    const runId = queueResult.runId

    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: 'run.created',
      entityType: 'run',
      entityId: runId,
    })

    const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()!

    if (opts.onRunCreated) {
      opts.onRunCreated(runId, project.id, providers, resolvedLocation)
    }

    return reply.status(201).send(formatRun(run))
  })

  // GET /projects/:name/runs — list runs for project
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string; since?: string; until?: string; kind?: string; excludeKind?: string; excludeKinds?: string | string[]; status?: string }
  }>('/projects/:name/runs', { config: { readCapability: FULL_READ_CAPABILITY } }, async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const parsedLimit = parseInt(request.query.limit ?? '', 10)
    const limit = Number.isNaN(parsedLimit) || parsedLimit <= 0 ? undefined : parsedLimit

    // Per-URL integration runs (bing-inspect especially) can fill the limit
    // window and push answer-visibility runs out — the same footgun GET /runs
    // guards against. ?kind= scopes the list to the one kind a caller needs;
    // ?excludeKind= and ?excludeKinds= remove noisy kinds before the limit;
    // ?status= scopes to the one status (e.g. `running` for in-flight work).
    const { kind, excludeKind, excludeKinds, status } = parseListFilters(request.query)
    const filters = [eq(runs.projectId, project.id)]
    const since = parseListTimestamp(request.query.since, 'since')
    if (since) filters.push(gte(runs.createdAt, since))
    const until = parseListTimestamp(request.query.until, 'until')
    if (until) filters.push(lte(runs.createdAt, until))
    if (kind) filters.push(eq(runs.kind, kind))
    if (excludeKind) filters.push(ne(runs.kind, excludeKind))
    if (excludeKinds?.length) filters.push(notInArray(runs.kind, excludeKinds))
    if (status) filters.push(eq(runs.status, status))
    const where = and(...filters)

    const rows = limit == null
      ? app.db
        .select()
        .from(runs)
        .where(where)
        .orderBy(asc(runs.createdAt))
        .all()
      : app.db
        .select()
        .from(runs)
        .where(where)
        .orderBy(desc(runs.createdAt))
        .limit(limit)
        .all()
        .reverse()

    return reply.send(rows.map(formatRun))
  })

  // GET /projects/:name/runs/dashboard — dashboard-scoped projection of the
  // runs list (#1556): exactly the fields the project page reads, tagged
  // dashboard.read so a dashboard-only credential can load the page. Same
  // filters, validation errors and ordering as the raw list (the block is
  // deliberately duplicated, as the global /runs list duplicates it too, so
  // the three lists can never drift in filter semantics). Probes are
  // included: the page filters trigger !== 'probe' client-side, exactly as
  // it does on the raw list. Raw runs — tracked-query texts, measurement
  // provenance, skipped providers, sync summaries — stay on the full.read
  // list route.
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string; since?: string; until?: string; kind?: string; excludeKind?: string; excludeKinds?: string | string[]; status?: string }
  }>('/projects/:name/runs/dashboard', { config: { readCapability: DASHBOARD_READ_CAPABILITY } }, async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const parsedLimit = parseInt(request.query.limit ?? '', 10)
    const limit = Number.isNaN(parsedLimit) || parsedLimit <= 0 ? undefined : parsedLimit

    const { kind, excludeKind, excludeKinds, status } = parseListFilters(request.query)
    const filters = [eq(runs.projectId, project.id)]
    const since = parseListTimestamp(request.query.since, 'since')
    if (since) filters.push(gte(runs.createdAt, since))
    const until = parseListTimestamp(request.query.until, 'until')
    if (until) filters.push(lte(runs.createdAt, until))
    if (kind) filters.push(eq(runs.kind, kind))
    if (excludeKind) filters.push(ne(runs.kind, excludeKind))
    if (excludeKinds?.length) filters.push(notInArray(runs.kind, excludeKinds))
    if (status) filters.push(eq(runs.status, status))
    const where = and(...filters)

    const rows = limit == null
      ? app.db
        .select()
        .from(runs)
        .where(where)
        .orderBy(asc(runs.createdAt))
        .all()
      : app.db
        .select()
        .from(runs)
        .where(where)
        .orderBy(desc(runs.createdAt))
        .limit(limit)
        .all()
        .reverse()

    return reply.send(rows.map(formatRunDashboardProjection))
  })

  // GET /projects/:name/runs/latest — latest run plus total run count.
  // Excludes probe runs: this powers the dashboard headline, `canonry status`,
  // `canonry export`, and the MCP `canonry_project_overview` tool, so a probe
  // written after the most recent real sweep must not become the project's
  // public state. Per-run detail endpoints (`GET /runs/:id`) still include
  // probes for operator inspection.
  app.get<{ Params: { name: string } }>('/projects/:name/runs/latest', { config: { readCapability: FULL_READ_CAPABILITY } }, async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const countRow = app.db
      .select({ count: sql<number>`count(*)` })
      .from(runs)
      .where(and(eq(runs.projectId, project.id), notProbeRun()))
      .get()
    const totalRuns = countRow?.count ?? 0

    const latestRun = app.db
      .select()
      .from(runs)
      .where(and(eq(runs.projectId, project.id), notProbeRun()))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit(1)
      .get()

    // Whether the next sweep would be admitted: a project whose sweeps are
    // refused has no newer run to show, so the latest run alone cannot say.
    const admissionParams = {
      projectId: project.id,
      now: new Date().toISOString(),
      runnableProviders: opts.getRunnableProviderNames?.(),
      routeFamilies,
    }
    const admission = runAdmissionState(app.db, admissionParams)
    const manualAdmission = runAdmissionState(app.db, { ...admissionParams, selection: RunTriggers.manual })

    if (!latestRun) {
      return reply.send({ totalRuns: 0, run: null, admission, manualAdmission })
    }

    return reply.send({
      totalRuns,
      run: loadRunDetail(app, latestRun),
      admission,
      manualAdmission,
    })
  })

  // GET /projects/:name/run-admission: the `admission` or `manualAdmission` of `/runs/latest`
  // without the latest run's answers, for the dashboard's notice on every
  // project page. Agents and the CLI read it on `/runs/latest` and the overview.
  app.get<{ Params: { name: string }; Querystring: { selection?: string } }>('/projects/:name/run-admission', { config: { readCapability: DASHBOARD_READ_CAPABILITY } }, async (request, reply) => {
    const selection = request.query.selection ?? RunTriggers.scheduled
    if (selection !== RunTriggers.manual && selection !== RunTriggers.scheduled) {
      throw validationError('"selection" must be one of: manual, scheduled')
    }
    const project = resolveProject(app.db, request.params.name)
    return reply.send(runAdmissionState(app.db, {
      projectId: project.id,
      now: new Date().toISOString(),
      runnableProviders: opts.getRunnableProviderNames?.(),
      routeFamilies,
      selection,
    }))
  })

  // Stored-only preview of exactly POST /projects/:name/runs with its default body.
  app.get<{ Params: { name: string } }>('/projects/:name/run-preview', { config: { readCapability: DASHBOARD_READ_CAPABILITY } }, async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    return reply.send(previewManualRun(app.db, {
      projectId: project.id,
      runnableProviders: opts.getRunnableProviderNames?.(),
      routeFamilies,
      providerModels: opts.getEffectiveProviderModels?.(),
    }))
  })

  // GET /runs — list runs newest-first with sensible defaults
  //
  // Default behavior:
  //   - ORDER BY created_at DESC, id DESC (deterministic tiebreak)
  //   - LIMIT 500
  //   - Excludes probe runs (trigger='probe' — operator/agent test runs
  //     that shouldn't pollute aggregates or the dashboard list)
  //   - Filters to the last 30 days
  //
  // Without these defaults, an instance with thousands of historical runs
  // returns multi-MB JSON on every dashboard mount (the SPA's
  // `useDashboard` hook hits this endpoint to compute "latest run per
  // project"), gating first paint behind a full-table scan + JSON parse.
  //
  // Query params let agents and the CLI override when needed:
  //   ?limit=N         — cap at N rows (default 500, max 5000)
  //   ?since=ISO       — only runs with created_at >= ISO (default 30d ago)
  //   ?includeProbe=1  — include probe runs (rarely needed; operator only)
  //   ?kind=K          — restrict to a single run kind (e.g. 'answer-visibility').
  //                      Critical for the dashboard: integration syncs
  //                      (bing-inspect, gsc-sync, ga-sync) fire on cron and
  //                      can easily fill the 500-row window in <1 hour,
  //                      pushing the answer-visibility runs the dashboard
  //                      actually needs off the response.
  //   ?status=S        — restrict to a single run status (e.g. 'running' to
  //                      find in-flight work, 'failed' to triage).
  //   ?excludeKind=K   — exclude one run kind before the row limit applies.
  //   ?excludeKinds=K — exclude repeated or comma-separated run kinds.
  app.get<{
    Querystring: { limit?: string; since?: string; includeProbe?: string; kind?: string; excludeKind?: string; excludeKinds?: string | string[]; status?: string }
  }>('/runs', { config: { readCapability: FULL_READ_CAPABILITY } }, async (request, reply) => {
    const limit = parseListLimit(request.query.limit, 500, 5000)
    const since = parseListTimestamp(request.query.since, 'since', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
    const includeProbe = request.query.includeProbe === '1' || request.query.includeProbe === 'true'
    const { kind, excludeKind, excludeKinds, status } = parseListFilters(request.query)

    const filters = [gte(runs.createdAt, since)]
    if (!includeProbe) filters.push(notProbeRun())
    if (kind) filters.push(eq(runs.kind, kind))
    if (excludeKind) filters.push(ne(runs.kind, excludeKind))
    if (excludeKinds?.length) filters.push(notInArray(runs.kind, excludeKinds))
    if (status) filters.push(eq(runs.status, status))
    // A project-scoped key sees ONLY its own project's runs (this global list
    // is not under the /projects/:name auth gate, so filter explicitly).
    const scopedProjectId = request.apiKey?.projectId
    if (scopedProjectId) filters.push(eq(runs.projectId, scopedProjectId))

    const rows = app.db
      .select()
      .from(runs)
      .where(and(...filters))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit(limit)
      .all()
    return reply.send(rows.map(formatRun))
  })

  // GET /runs/attention — Overview's Activity: each job's latest run that
  // failed, finished partly, was cancelled, or is still queued or running,
  // across the projects the key can see. The rule is contracts
  // `overviewActivityRuns`, applied to every run of the window, so no
  // newer run elsewhere can push a job's failure out of view. The dashboard,
  // `canonry activity`, `canonry overview --all` and MCP read this response.
  app.get<{ Querystring: { since?: string } }>('/runs/attention', { config: { readCapability: DASHBOARD_READ_CAPABILITY } }, async (request, reply) => {
    const since = parseListTimestamp(request.query.since, 'since', new Date(Date.now() - OVERVIEW_ACTIVITY_DEFAULT_DAYS * 24 * 60 * 60 * 1000).toISOString())
    const filters = [gte(runs.createdAt, since), notProbeRun(), notInArray(runs.kind, [...OVERVIEW_ACTIVITY_EXCLUDED_KINDS])]
    // A project-scoped key sees only its own project's jobs.
    const scopedProjectId = request.apiKey?.projectId
    if (scopedProjectId) filters.push(eq(runs.projectId, scopedProjectId))

    // Job identity and state only: a plan run's manifest can be large, and
    // only the runs picked below are read in full.
    const candidates = app.db.select({
      id: runs.id,
      projectId: runs.projectId,
      kind: runs.kind,
      status: runs.status,
      trigger: runs.trigger,
      createdAt: runs.createdAt,
      location: runs.location,
      sourceId: runs.sourceId,
      queries: runs.queries,
      measurementScope: runs.measurementScope,
    }).from(runs).where(and(...filters)).all()
    const picked = overviewActivityRuns(candidates.map(row => ({
      ...row,
      kind: row.kind as RunKind,
      status: row.status as RunStatus,
      trigger: row.trigger as RunTrigger,
    })))

    const ids = picked.map(run => run.id)
    const rowsById = new Map(ids.length === 0 ? [] : app.db.select().from(runs).where(inArray(runs.id, ids)).all().map(row => [row.id, row]))
    const projectIds = [...new Set(picked.map(run => run.projectId))]
    const projectsById = new Map(projectIds.length === 0 ? [] : app.db
      .select({ id: projects.id, name: projects.name, displayName: projects.displayName })
      .from(projects).where(inArray(projects.id, projectIds)).all()
      .map(project => [project.id, project]))

    const items = picked.flatMap(run => {
      const row = rowsById.get(run.id)
      const project = projectsById.get(run.projectId)
      if (!row || !project) return []
      // Activity names the job and its state; it never needs the frozen manifest.
      const { measurementManifest: _manifest, ...formatted } = formatRun(row)
      return [{ project, run: formatted }]
    })
    // The `RunsAttentionDto` OpenAPI schema (contracts `runsAttentionDtoSchema`).
    return reply.send({ since, items })
  })

  // POST /runs — trigger a run for all projects
  app.post<{
    Body: { kind?: string; providers?: string[]; dispatchMode?: string; force?: boolean }
  }>('/runs', async (request, reply) => {
    // A project-scoped key may only trigger runs for ITS project — restrict the
    // batch to that project so it can never queue runs for a sibling.
    const scopedProjectId = request.apiKey?.projectId
    const allProjects = (scopedProjectId
      ? app.db.select().from(projects).where(eq(projects.id, scopedProjectId))
      : app.db.select().from(projects)).all()
    if (allProjects.length === 0) {
      return reply.status(207).send([])
    }

    const kind = request.body?.kind ?? 'answer-visibility'
    if (kind !== 'answer-visibility') throw unsupportedKind(kind)
    const parsedDispatchMode = providerDispatchModeSchema.optional().safeParse(request.body?.dispatchMode)
    if (!parsedDispatchMode.success) {
      throw validationError(`"dispatchMode" must be one of: ${providerDispatchModeSchema.options.join(', ')}`)
    }
    // Tuning, like the single-project route: frozen per run, never identity.
    const dispatchMode: ProviderDispatchMode | null = parsedDispatchMode.data ?? null
    const batchEligibleProviders = opts.getBatchEligibleProviderNames?.() ?? null
    const force = request.body?.force
    if (force !== undefined && typeof force !== 'boolean') throw validationError('"force" must be a boolean')

    const rawProviders = request.body?.providers
    if (rawProviders?.length) {
      const normalized = rawProviders.map(p => p.trim().toLowerCase()).filter(Boolean)
      const validNames = opts.validProviderNames ?? []
      if (validNames.length) {
        const invalid = invalidProviderSelections(normalized, validNames, opts.providerAdapters, ProviderWorkflows['visibility-sweep'])
        if (invalid.length) {
          throw validationError(`Invalid provider(s): ${invalid.join(', ')}. Must be one of: ${validNames.join(', ')}`, {
            invalidProviders: invalid,
            validProviders: validNames,
          })
        }
      }
      rawProviders.splice(0, rawProviders.length, ...normalized)
    }
    const providers = rawProviders?.length ? rawProviders : undefined

    const now = new Date().toISOString()
    const results = []
    const runnableProviderNames = opts.getRunnableProviderNames?.()

    // Two passes on purpose. This route answers for many projects at once, so
    // one project's problem must never decide the others' fate or hide what
    // was already dispatched: every project is checked first, then the ones
    // that can run are queued, and each project gets its own row in the
    // response — queued with its run id, or refused with the reason.
    const eligible: Array<{
      project: typeof allProjects[number]
      revisionProviders: string[]
      resolvedLocation: LocationContext | undefined
    }> = []

    for (const project of allProjects) {
      const revisionProviders = activeRevisionProviders(app.db, project.id)
      if (runnableProviderNames) {
        const trackedQuery = app.db
          .select({ id: queries.id })
          .from(queries)
          .where(eq(queries.projectId, project.id))
          .limit(1)
          .get()
        const preflightError = answerVisibilityPreflightError({
          projectName: project.name,
          projectProviders: revisionProviders.length > 0 ? revisionProviders : project.providers,
          requestedProviders: providers,
          runnableProviderNames,
          // A project measuring a published plan runs the plan's frozen
          // questions, not today's library — same rule as the single-project
          // route, so the two agree.
          trackedQueryCount: trackedQuery || hasActiveMeasurementPlan(app.db, project.id) ? 1 : 0,
        })
        if (preflightError) {
          results.push({
            projectName: project.name,
            projectId: project.id,
            status: 'error',
            error: preflightError.message,
            errorCode: preflightError.code,
          })
          continue
        }
      }

      // Resolve default location for this project
      const projectLocations = project.locations
      let resolvedLocation: LocationContext | undefined
      if (project.defaultLocation) {
        const loc = projectLocations.find(l => l.label === project.defaultLocation)
        if (!loc) {
          results.push({ projectName: project.name, projectId: project.id, status: 'error', error: `Default location "${project.defaultLocation}" not found` })
          continue
        }
        resolvedLocation = loc
      }

      eligible.push({ project, revisionProviders, resolvedLocation })
    }

    const dispatchable: typeof eligible = []
    for (const entry of eligible) {
      try {
        assertProviderRouteScope(request, providers ?? [], [...entry.project.providers, ...entry.revisionProviders], routeFamilies)
        assertMeasurementRunStampable(app.db, {
          createdAt: now,
          projectId: entry.project.id,
          kind,
          trigger: 'manual',
          location: entry.resolvedLocation?.label ?? null,
          providers,
          runnableProviders: runnableProviderNames,
          routeFamilies,
          providerModels: opts.getEffectiveProviderModels?.(),
          dispatchMode,
          batchEligibleProviders,
          force: force ?? false,
        })
        dispatchable.push(entry)
      } catch (error) {
        if (!(error instanceof AppErrorClass)) throw error
        results.push({
          projectName: entry.project.name,
          projectId: entry.project.id,
          status: 'error',
          error: error.message,
          errorCode: error.code,
        })
      }
    }

    for (const { project, resolvedLocation } of dispatchable) {
      const queueResult = queueRunIfProjectIdle(app.db, {
        createdAt: now,
        kind,
        projectId: project.id,
        trigger: 'manual',
        location: resolvedLocation?.label ?? null,
        // The same list this route dispatches with, so what a run is measured
        // against is what it was actually asked to do.
        providers,
        runnableProviders: runnableProviderNames,
        routeFamilies,
        providerModels: opts.getEffectiveProviderModels?.(),
        dispatchMode,
        batchEligibleProviders,
        force: force ?? false,
      })

      if (queueResult.conflict) {
        results.push({ projectName: project.name, projectId: project.id, status: 'conflict', error: 'run_in_progress' })
        continue
      }
      if (queueResult.refused) {
        const refusal = providersFailingError(project.name, queueResult.refused)
        results.push({ projectName: project.name, projectId: project.id, status: 'error', error: refusal.message, errorCode: refusal.code })
        continue
      }

      const runId = queueResult.runId

      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'run.created',
        entityType: 'run',
        entityId: runId,
      })

      const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()!
      if (opts.onRunCreated) {
        opts.onRunCreated(runId, project.id, providers, resolvedLocation)
      }

      results.push({ ...formatRun(run), projectName: project.name })
    }

    return reply.status(207).send(results)
  })

  // POST /runs/:id/cancel — cancel a queued or running run
  app.post<{ Params: { id: string } }>('/runs/:id/cancel', async (request, reply) => {
    const run = app.db.select().from(runs).where(eq(runs.id, request.params.id)).get()
    if (!run) throw notFound('Run', request.params.id)
    assertProjectScope(request, run.projectId)

    if (run.kind === RunKinds['seo-sync']) {
      requireScope(request, SEO_RUN_SCOPE)
      requireAdminSession(request)
      cancelSeoRefresh(app.db, run.projectId, run.id)
      return reply.send(formatRun(app.db.select().from(runs).where(eq(runs.id, run.id)).get()!))
    }

    const terminalStatuses = new Set(['completed', 'partial', 'failed', 'cancelled'])
    if (terminalStatuses.has(run.status)) throw runNotCancellable(run.id, run.status)

    const now = new Date().toISOString()
    const cancelled = app.db
      .update(runs)
      .set({ status: 'cancelled', finishedAt: now, error: serializeRunError({ message: 'Cancelled by user' }) })
      // The read above is only an early error message. This conditional write
      // is the real state transition: a terminal executor must never be
      // overwritten by a stale cancellation request.
      .where(and(eq(runs.id, run.id), inArray(runs.status, ['queued', 'running'])))
      .run()
    if (cancelled.changes === 0) {
      const current = app.db.select().from(runs).where(eq(runs.id, run.id)).get()
      if (!current) throw notFound('Run', run.id)
      throw runNotCancellable(run.id, current.status)
    }

    writeAuditLog(app.db, {
      projectId: run.projectId,
      actor: 'api',
      action: 'run.cancelled',
      entityType: 'run',
      entityId: run.id,
    })

    // Update durable state first. A host callback may synchronously abort a
    // worker that throws, and its CAS finalization must observe `cancelled`.
    opts.onRunCancelled?.(run.id, run.projectId)

    const updated = app.db.select().from(runs).where(eq(runs.id, run.id)).get()!
    return reply.send(formatRun(updated))
  })

  // POST /runs/:id/fill — record a partial run's missing answers under the same run id
  app.post<{ Params: { id: string }; Body: unknown }>('/runs/:id/fill', async (request, reply) => {
    const run = app.db.select().from(runs).where(eq(runs.id, request.params.id)).get()
    if (!run) throw notFound('Run', request.params.id)
    assertProjectScope(request, run.projectId)
    const parsed = runFillRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) throw validationError(parsed.error.issues.map(issue => issue.message).join('; '))
    const input = {
      providers: parsed.data.providers,
      runnableProviders: opts.getRunnableProviderNames?.() ?? null,
      routeFamilies,
      dailyLimits: opts.getProviderDailyLimits?.() ?? null,
    }

    if (parsed.data.dryRun) {
      return reply.send({ outcome: 'dry-run', completeness: readRunCompleteness(app.db, run, input), fill: null })
    }
    const result = queueRunFill(app.db, run.id, input)
    switch (result.kind) {
      case 'refused':
        throw runFillRefused(result.code, result.message, { runId: run.id })
      case 'fill-in-progress':
        throw runFillInProgress(run.id, result.fillId)
      case 'run-in-progress': {
        const project = app.db.select({ name: projects.name }).from(projects).where(eq(projects.id, run.projectId)).get()
        throw runInProgress(project?.name ?? run.projectId, RunKinds['answer-visibility'], result.activeRunId)
      }
      case 'already-complete':
        return reply.send({ outcome: 'already-complete', completeness: readRunCompleteness(app.db, run, input), fill: null })
      case 'queued': {
        opts.onRunFillCreated?.(result.fill.id, run.id, run.projectId)
        const current = app.db.select().from(runs).where(eq(runs.id, run.id)).get()!
        return reply.status(202).send({ outcome: 'queued', completeness: readRunCompleteness(app.db, current, input), fill: result.fill })
      }
    }
  })

  // GET /runs/:id/completeness — answered vs missing slots, and whether a fill would be admitted
  app.get<{ Params: { id: string } }>('/runs/:id/completeness', { config: { readCapability: FULL_READ_CAPABILITY } }, async (request, reply) => {
    const run = app.db.select().from(runs).where(eq(runs.id, request.params.id)).get()
    if (!run) throw notFound('Run', request.params.id)
    assertProjectScope(request, run.projectId)
    return reply.send(readRunCompleteness(app.db, run, {
      runnableProviders: opts.getRunnableProviderNames?.() ?? null,
      routeFamilies,
      dailyLimits: opts.getProviderDailyLimits?.() ?? null,
    }))
  })

  // GET /runs/:id — get single run with snapshots
  app.get<{ Params: { id: string } }>('/runs/:id', { config: { readCapability: FULL_READ_CAPABILITY } }, async (request, reply) => {
    const run = app.db.select().from(runs).where(eq(runs.id, request.params.id)).get()
    if (!run) throw notFound('Run', request.params.id)
    assertProjectScope(request, run.projectId)
    return reply.send(loadRunDetail(app, run))
  })
}

export function answerVisibilityPreflightError(input: {
  projectName: string
  projectProviders: readonly string[]
  requestedProviders?: readonly string[]
  runnableProviderNames: readonly string[]
  routeFamilies?: readonly ProviderRouteFamily[]
  trackedQueryCount: number
}): AppError | null {
  if (input.trackedQueryCount === 0) {
    return noQueries(input.projectName)
  }

  const selection = resolveRunnableProviderSelection({
    requestedProviders: input.requestedProviders,
    projectProviders: input.projectProviders,
    runnableProviders: input.runnableProviderNames,
    routeFamilies: input.routeFamilies,
  })

  if (selection.runnableProviders.length > 0) return null

  return noProvider(input.projectName, {
    availableProviders: selection.availableProviders,
    selectedProviders: selection.selectedProviders,
    selectionSource: selection.selectionSource,
  })
}

function parseRunTriggerRequest(value: unknown) {
  const result = runTriggerRequestSchema.safeParse(value)
  if (result.success) return result.data
  throw validationError('Invalid run trigger request', {
    issues: result.error.issues.map(issue => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  })
}

/**
 * Parse the `?limit=` query param for `GET /runs`. Defaults + caps protect
 * the unbounded-list footgun: dashboards and agents shouldn't be able to
 * trigger a full table scan by passing `limit=1000000`. Cap and default are
 * tuned for the home-page use case (dashboard wants ~latest 100 per project
 * × 5 projects worst case = ~500 rows).
 */
function parseListLimit(raw: string | undefined, defaultValue: number, max: number): number {
  if (raw === undefined) return defaultValue
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 1 || !Number.isInteger(parsed)) {
    throw validationError('"limit" must be a positive integer')
  }
  return Math.min(parsed, max)
}

/**
 * Allowed values per list filter. Keyed on the schema's fields so adding a
 * filter to `runListFilterQuerySchema` without an entry here is a type error.
 */
const RUN_LIST_FILTER_OPTIONS: Record<keyof RunListFilterQuery, readonly string[]> = {
  kind: runKindSchema.options,
  excludeKind: runKindSchema.options,
  excludeKinds: runKindSchema.options,
  status: runStatusSchema.options,
}

function isRunListFilterField(field: PropertyKey | undefined): field is keyof RunListFilterQuery {
  return typeof field === 'string' && field in RUN_LIST_FILTER_OPTIONS
}

/**
 * Parse the kind, exclusion, and status filters shared by `GET /runs` and
 * `GET /projects/:name/runs`. An absent param applies no filter. An
 * unknown value is a 400 naming the param and its allowed values: a typo that
 * silently returned `[]` would be indistinguishable from "no runs exist", and
 * an ignored param is worse still (`?status=running` used to return completed
 * rows).
 */
function parseListFilters(query: { kind?: string; excludeKind?: string; excludeKinds?: string | string[]; status?: string }): RunListFilterQuery {
  const parsed = runListFilterQuerySchema.safeParse({
    kind: query.kind,
    excludeKind: query.excludeKind,
    excludeKinds: query.excludeKinds,
    status: query.status,
  })
  if (parsed.success) return parsed.data
  const invalid = [...new Set(parsed.error.issues.map(issue => issue.path[0]).filter(isRunListFilterField))]
  const message = invalid.length > 0
    ? invalid.map(field => `"${field}" must be one of: ${RUN_LIST_FILTER_OPTIONS[field].join(', ')}`).join('; ')
    : 'Invalid run list filters'
  throw validationError(message, { invalid: Object.fromEntries(invalid.map(field => [field, query[field]])) })
}

/** Normalize timestamps before comparing the stored UTC ISO strings. */
function parseListTimestamp(raw: string | undefined, field: 'since' | 'until', fallback: string): string
function parseListTimestamp(raw: string | undefined, field: 'since' | 'until'): string | undefined
function parseListTimestamp(raw: string | undefined, field: 'since' | 'until', fallback?: string): string | undefined {
  if (raw === undefined) return fallback
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) {
    throw validationError(`"${field}" must be a valid ISO 8601 timestamp`)
  }
  return date.toISOString()
}

export function formatRun(row: {
  id: string
  projectId: string
  kind: string
  status: string
  trigger: string
  location: string | null
  queries: string[] | null
  startedAt: string | null
  finishedAt: string | null
  error: string | null
  createdAt: string
  measurementPlanVersionId?: string | null
  measurementManifest?: unknown
  measurementScope?: MeasurementRunScope | null
  measurementExecutionIdentity?: MeasurementExecutionIdentity | null
  providerDispatchModes?: RunDispatchModes | null
  skippedProviders?: Record<string, ProviderAccountStreak> | null
  syncSummary?: RunSyncSummary | null
  sourceId?: string | null
}) {
  const measurementManifest = row.measurementManifest !== null
    && typeof row.measurementManifest === 'object'
    && !Array.isArray(row.measurementManifest)
    ? row.measurementManifest as Record<string, unknown>
    : null
  // These fields were added after the original run DTO. Keep legacy responses
  // byte-for-byte compatible until a run actually carries measurement-plan
  // provenance; clients that never opt into plans must not see new null keys.
  const hasMeasurementProvenance = row.measurementPlanVersionId != null || measurementManifest !== null
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind,
    status: row.status,
    trigger: row.trigger,
    location: row.location,
    queries: row.queries ?? null,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: parseRunError(row.error),
    ...(row.sourceId != null ? { sourceId: row.sourceId } : {}),
    ...(hasMeasurementProvenance
      ? {
          measurementPlanVersionId: row.measurementPlanVersionId ?? null,
          measurementManifest,
          measurementScope: row.measurementScope ?? null,
          measurementExecutionIdentity: row.measurementExecutionIdentity ?? null,
          // Only plan runs can batch, so only they carry the frozen modes.
          dispatchModes: row.providerDispatchModes ?? {},
        }
      : {}),
    // Only on a run that skipped a provider, so other runs read as before.
    ...(row.skippedProviders && Object.keys(row.skippedProviders).length > 0 ? { skippedProviders: row.skippedProviders } : {}),
    // Only on a sync that recorded one, so other runs read as before.
    ...(row.syncSummary ? { syncSummary: row.syncSummary } : {}),
    createdAt: row.createdAt,
  }
}

/**
 * Dashboard-scoped projection of a run row: exactly the fields the project
 * page reads, and nothing else. `error` is parsed exactly as `formatRun`
 * parses it, so a failed run's status line reads the same on both surfaces.
 * The three `as` casts are the same widening the web does (`run.kind as
 * RunListItemVm['kind']`): DB rows carry strings, while the DTO carries the
 * enums — enforced at write time (run creation validates kind/status/
 * trigger against these schemas) and by this route's own zod-validated
 * filters, so a stored value outside the enums cannot reach here.
 */
export function formatRunDashboardProjection(row: Parameters<typeof formatRun>[0]): RunDashboardProjectionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind as RunDashboardProjectionDto['kind'],
    status: row.status as RunDashboardProjectionDto['status'],
    trigger: row.trigger as RunDashboardProjectionDto['trigger'],
    location: row.location,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error: parseRunError(row.error),
  }
}

function parseSnapshotRawResponse(raw: string | null): {
  groundingSources: unknown[]
  searchQueries: string[]
  retrievedSources: RetrievedSource[] | null
  model: string | null
} {
  const parsed = parseJsonColumn<Record<string, unknown>>(raw, {})
  const retrieved = z.array(retrievedSourceSchema).safeParse(parsed.retrievedSources)
  return {
    groundingSources: (parsed.groundingSources as unknown[] | undefined) ?? [],
    searchQueries: (parsed.searchQueries as string[] | undefined) ?? [],
    // Absent on engines that do not report retrievals and on older rows.
    retrievedSources: retrieved.success ? retrieved.data : null,
    model: (parsed.model as string | undefined) ?? null,
  }
}

function loadRunDetail(app: FastifyInstance, run: typeof runs.$inferSelect) {
  const project = app.db
    .select({
      displayName: projects.displayName,
      canonicalDomain: projects.canonicalDomain,
      ownedDomains: projects.ownedDomains,
      aliases: projects.aliases,
    })
    .from(projects)
    .where(eq(projects.id, run.projectId))
    .get()
  const competitiveSignalResolver = compileCompetitiveSignalResolver(app.db
    .select(competitorIdentityColumns)
    .from(competitors)
    .where(eq(competitors.projectId, run.projectId))
    .orderBy(competitors.domain)
    .all())

  const snapshots = app.db
    .select({
      id: querySnapshots.id,
      runId: querySnapshots.runId,
      queryId: querySnapshots.queryId,
      query: queries.query,
      provider: querySnapshots.provider,
      model: querySnapshots.model,
      servedModel: querySnapshots.servedModel,
      citationState: querySnapshots.citationState,
      retrievalStatus: querySnapshots.retrievalStatus,
      answerMentioned: querySnapshots.answerMentioned,
      mentionIdentity: querySnapshots.mentionIdentity,
      answerText: querySnapshots.answerText,
      citedDomains: querySnapshots.citedDomains,
      citedUrls: querySnapshots.citedUrls,
      captureStatus: querySnapshots.captureStatus,
      sourceCount: querySnapshots.sourceCount,
      resolvedCount: querySnapshots.resolvedCount,
      captureVersion: querySnapshots.captureVersion,
      competitorOverlap: querySnapshots.competitorOverlap,
      recommendedCompetitors: querySnapshots.recommendedCompetitors,
      location: querySnapshots.location,
      // The honesty pair behind `location`: what a plan-aware run asked for,
      // and whether the provider actually honoured it. Without both, a
      // caller cannot tell "no location was requested" apart from "one was
      // requested and ignored" — `location` alone reads the same either way.
      requestedContext: querySnapshots.requestedContext,
      supportedContext: querySnapshots.supportedContext,
      dispatchMode: querySnapshots.dispatchMode,
      stopReason: querySnapshots.stopReason,
      usage: querySnapshots.usage,
      answerEvidence: querySnapshots.answerEvidence,
      rawResponse: querySnapshots.rawResponse,
      createdAt: querySnapshots.createdAt,
    })
    .from(querySnapshots)
    .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
    .where(eq(querySnapshots.runId, run.id))
    .all()

  const mentionResolver = project ? compileSnapshotMentionResolver(project) : null
  const mappedSnapshots = snapshots.map(s => {
    const rawParsed = parseSnapshotRawResponse(s.rawResponse)
    const signalGroundingSources = rawParsed.groundingSources.filter(
      (source): source is { uri: string } =>
        typeof source === 'object'
        && source !== null
        && typeof (source as { uri?: unknown }).uri === 'string',
    )
    const competitiveSignals = competitiveSignalResolver.resolve({
      citedDomains: s.citedDomains,
      groundingSources: signalGroundingSources,
      answerText: s.answerText,
    })
    const resolvedMention = mentionResolver ? mentionResolver.resolve(s) : null
    const answerMentioned = resolvedMention ? resolvedMention.mentioned : (s.answerMentioned ?? false)
    return {
      id: s.id,
      runId: s.runId,
      queryId: s.queryId,
      query: s.query,
      provider: s.provider,
      citationState: readCitationState(s),
      answerMentioned,
      // Legacy alias of `mentionState`, retained for backwards compatibility.
      visibilityState: resolvedMention
        ? resolvedMention.visibilityState
        : (answerMentioned ? 'visible' : 'not-visible'),
      // Canonical vocabulary for answer-text presence; new consumers prefer this.
      mentionState: resolvedMention
        ? resolvedMention.mentionState
        : (answerMentioned ? 'mentioned' : 'not-mentioned'),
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
      matchedTerms: resolvedMention ? resolvedMention.matchedTerms : [],
      mentionIdentity: s.mentionIdentity ?? null,
      model: s.model ?? rawParsed.model,
      // Column only. `model` may fall back to the stored envelope because both
      // record the same requested value; a served id has no such equivalent —
      // an unrecoverable one stays null rather than echoing configuration.
      servedModel: s.servedModel,
      location: s.location,
      requestedContext: s.requestedContext,
      supportedContext: s.supportedContext,
      dispatchMode: s.dispatchMode,
      stopReason: s.stopReason,
      usage: s.usage,
      groundingSources: rawParsed.groundingSources,
      searchQueries: rawParsed.searchQueries,
      retrievedSources: rawParsed.retrievedSources,
      // Only answer services record evidence; other rows keep their exact shape.
      ...(s.answerEvidence ? { evidence: s.answerEvidence } : {}),
      createdAt: s.createdAt,
    }
  })
  // Each query counts under the class it is listed with, so the split matches
  // the query list (text-classified, or stored by an active Advanced plan).
  const { queryCounts, queryCountsByClass } = summarizeRunQueryCounts(
    app.db,
    project ? { id: run.projectId, ...project } : null,
    mappedSnapshots,
  )
  return {
    ...formatRun(run),
    providerBatches: readRunProviderBatches(app.db, run.id),
    usage: summarizeRunUsage(snapshots),
    snapshots: mappedSnapshots,
    queryCounts,
    queryCountsByClass,
    // Failures so far, for a run still going; a finished run reports them in `error`.
    providerFailures: (run.status === RunStatuses.queued || run.status === RunStatuses.running)
      && run.providerFailures && Object.keys(run.providerFailures).length > 0
      ? run.providerFailures
      : null,
    // Recorded when the sweep starts; absent before then and on older runs.
    ...(run.plannedAnswers !== null ? { plannedAnswers: run.plannedAnswers } : {}),
  }
}

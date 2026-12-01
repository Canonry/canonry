import crypto from 'node:crypto'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { runs, webAnalyticsAiReferrals, webAnalyticsDailyTotals, type DatabaseClient } from '@canonry/canonry-db'
import {
  AppError,
  FeatureNames,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RatioUnits,
  RunKinds,
  RunStatuses,
  WEB_ANALYTICS_DEFAULT_WINDOW,
  WEB_ANALYTICS_OTHER_LANDING_PAGES,
  WEB_ANALYTICS_UNKNOWN_LANDING_PAGE,
  WEB_ANALYTICS_WINDOWS,
  aiReferralEngineLabel,
  breakdownShares,
  classifyOutcomeError,
  describeError,
  integrationNotConnected,
  normalizeUrlPath,
  providerError,
  quotaExceeded,
  resolveDateRange,
  roundRatio,
  runCancelled,
  shareOf,
  shiftIsoCalendarDate,
  inclusiveDayCount,
  windowDays,
  validationError,
  webAnalyticsConnectRequestSchema,
  webAnalyticsSyncRequestSchema,
  type AiReferralEngine,
  type RunTrigger,
  type WebAnalyticsAiReferralsResponse,
  type WebAnalyticsConnectResponse,
  type WebAnalyticsConnectionDto,
  type WebAnalyticsDisconnectResponse,
  type WebAnalyticsProvidersResponse,
  type WebAnalyticsSignal,
  type WebAnalyticsStatusResponse,
  type WebAnalyticsSyncResponse,
  type WebAnalyticsSyncResult,
  type WebAnalyticsSyncSummary,
} from '@canonry/canonry-contracts'
import {
  WEB_ANALYTICS_PROVIDERS,
  WebAnalyticsHttpError,
  fetchWebAnalyticsAiReferrals,
  findWebAnalyticsProvider,
  publicSettings,
  resolveWebAnalyticsConnection,
  resolveWebAnalyticsSyncWindow,
  verifyWebAnalyticsConnection,
  webAnalyticsSourceChanged,
  type WebAnalyticsProviderDefinition,
  type WebAnalyticsTransportOptions,
} from '@canonry/canonry-integration-web-analytics'
import { resolveProject, syncRunTrigger, writeAuditLog, type ScheduledSyncClaim } from './helpers.js'
import { connectionRoute } from './connection-telemetry.js'
import { startRouteOutcome } from './feature-outcome.js'

/**
 * One web analytics provider connected to a project, as the host stores it in
 * config.yaml. Bound to the immutable project id; `projectName` is descriptive
 * only and never used for lookup.
 */
export interface WebAnalyticsStoredConnection {
  projectId: string
  projectName: string
  provider: string
  credentials: Record<string, string>
  settings: Record<string, string>
  /** When the current data source was connected: reset when it changes, kept for a rotated secret. */
  connectedAt: string
  updatedAt: string
}

/** Private credential storage outside SQLite (config.yaml on a local install). */
export interface WebAnalyticsCredentialStore {
  get(projectId: string, provider: string): WebAnalyticsStoredConnection | undefined
  list(projectId: string): WebAnalyticsStoredConnection[]
  upsert(connection: WebAnalyticsStoredConnection): void
  delete(projectId: string, provider: string): boolean
}

export interface WebAnalyticsRoutesOptions {
  webAnalyticsCredentialStore?: WebAnalyticsCredentialStore
  /** The providers this install serves. Defaults to the registry; tests pass their own. */
  webAnalyticsProviders?: readonly WebAnalyticsProviderDefinition[]
  /** HTTP for provider calls, and the retry wait. Defaults to `fetch` and real timers. */
  webAnalyticsTransport?: Pick<WebAnalyticsTransportOptions, 'fetchImpl' | 'sleep' | 'timeoutMs'>
  claimScheduledSync?: ScheduledSyncClaim
  now?: () => Date
}

/** Longest range the stored read lists day by day: ten years. */
const MAX_READ_DAYS = 3_660
const DEFAULT_LANDING_PAGE_LIMIT = 50
const MAX_LANDING_PAGE_LIMIT = 1_000
/** Rows per insert statement, well inside SQLite's bound-parameter limit. */
const INSERT_CHUNK = 200

const isSentinelPage = (page: string) => page === WEB_ANALYTICS_OTHER_LANDING_PAGES || page === WEB_ANALYTICS_UNKNOWN_LANDING_PAGE

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

function calendarDays(startDate: string, endDate: string): string[] {
  const days: string[] = []
  for (let date = startDate; date <= endDate; date = shiftIsoCalendarDate(date, 1)) days.push(date)
  return days
}

/** Zod issues without the values that failed: a connect body carries secrets. */
function issuesWithoutValues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): Array<{ path: string; message: string }> {
  return issues.map(issue => ({ path: issue.path.map(String).join('.'), message: issue.message }))
}

/** Delete one provider's stored counts for a project; returns the rows removed. */
function clearProviderRows(db: Pick<DatabaseClient, 'delete'>, projectId: string, provider: string): number {
  const referrals = db.delete(webAnalyticsAiReferrals)
    .where(and(eq(webAnalyticsAiReferrals.projectId, projectId), eq(webAnalyticsAiReferrals.provider, provider))).run().changes
  const totals = db.delete(webAnalyticsDailyTotals)
    .where(and(eq(webAnalyticsDailyTotals.projectId, projectId), eq(webAnalyticsDailyTotals.provider, provider))).run().changes
  return referrals + totals
}

/**
 * The Canonry error for a provider failure. A refused key is the operator's
 * provider credential failing, never the caller's Canonry session, so it is
 * never a 401.
 */
function providerFailure(provider: WebAnalyticsProviderDefinition, err: unknown, context: string): AppError {
  if (err instanceof AppError) return err
  const name = provider.descriptor.displayName
  if (err instanceof WebAnalyticsHttpError) {
    if (err.status === 429) return quotaExceeded(`${name} (rate limited; retries exhausted)`, { provider: provider.descriptor.id })
    if (err.isAuthFailure) {
      return validationError(
        `${context}: ${name} refused the credentials (HTTP ${err.status}). Check the key pair and the data region, then reconnect with "canonry web-analytics connect".`,
        { reason: 'web-analytics-credentials-refused', provider: provider.descriptor.id, upstreamStatus: err.status },
      )
    }
  }
  return providerError(`${context}: ${describeError(err)}`, { provider: provider.descriptor.id })
}

/**
 * A sync that lost the right to write: its run was cancelled, or a newer sync
 * of the same connection started after it. It stores nothing.
 */
class SyncStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'superseded', readonly supersededBy?: string) {
    super(reason === 'superseded' ? `superseded by run ${supersededBy}` : 'run cancelled')
    this.name = 'SyncStopped'
  }
}

/** Run states that still own, or already wrote, a connection's rows. */
const LIVE_RUN_STATUSES = [RunStatuses.queued, RunStatuses.running, RunStatuses.completed, RunStatuses.partial]

export async function webAnalyticsRoutes(app: FastifyInstance, opts: WebAnalyticsRoutesOptions) {
  const providers = opts.webAnalyticsProviders ?? WEB_ANALYTICS_PROVIDERS
  const now = () => opts.now?.() ?? new Date()
  const transport = (): WebAnalyticsTransportOptions => ({ ...opts.webAnalyticsTransport })

  function requireProvider(id: string): WebAnalyticsProviderDefinition {
    const provider = findWebAnalyticsProvider(id, providers)
    if (!provider) {
      throw validationError(
        `Unknown web analytics provider "${id}". Available: ${providers.map(entry => entry.descriptor.id).join(', ') || 'none'}.`,
        { provider: id, available: providers.map(entry => entry.descriptor.id) },
      )
    }
    return provider
  }

  function requireStore(): WebAnalyticsCredentialStore {
    if (!opts.webAnalyticsCredentialStore) throw validationError('Web analytics credential storage is not configured for this deployment')
    return opts.webAnalyticsCredentialStore
  }

  function lastSync(projectId: string, provider: string): WebAnalyticsConnectionDto['lastSync'] {
    const run = app.db.select({ id: runs.id, status: runs.status, startedAt: runs.startedAt, finishedAt: runs.finishedAt, error: runs.error })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), eq(runs.kind, RunKinds['web-analytics-sync']), eq(runs.sourceId, provider)))
      .orderBy(desc(runs.createdAt))
      .limit(1)
      .get()
    return run ? { runId: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, error: run.error } : null
  }

  function lastCompletedSyncAt(projectId: string, provider: string): string | null {
    return app.db.select({ finishedAt: runs.finishedAt })
      .from(runs)
      .where(and(
        eq(runs.projectId, projectId),
        eq(runs.kind, RunKinds['web-analytics-sync']),
        eq(runs.sourceId, provider),
        eq(runs.status, RunStatuses.completed),
      ))
      .orderBy(desc(runs.finishedAt))
      .limit(1)
      .get()?.finishedAt ?? null
  }

  function connectionDto(stored: WebAnalyticsStoredConnection, provider: WebAnalyticsProviderDefinition | undefined): WebAnalyticsConnectionDto {
    const span = app.db.select({ from: sql<string | null>`MIN(${webAnalyticsDailyTotals.date})`, through: sql<string | null>`MAX(${webAnalyticsDailyTotals.date})` })
      .from(webAnalyticsDailyTotals)
      .where(and(eq(webAnalyticsDailyTotals.projectId, stored.projectId), eq(webAnalyticsDailyTotals.provider, stored.provider)))
      .get()
    return {
      provider: stored.provider,
      displayName: provider?.descriptor.displayName ?? stored.provider,
      countUnit: provider?.descriptor.countUnit ?? 'page_views',
      settings: provider ? publicSettings(provider.descriptor, stored) : {},
      connectedAt: stored.connectedAt,
      updatedAt: stored.updatedAt,
      lastSync: lastSync(stored.projectId, stored.provider),
      dataFrom: span?.from ?? null,
      dataThrough: span?.through ?? null,
    }
  }

  // GET /web-analytics/providers: what each provider takes on connect. No secrets, no project.
  app.get('/web-analytics/providers', async (): Promise<WebAnalyticsProvidersResponse> => ({
    providers: providers.map(provider => provider.descriptor),
  }))

  // POST /projects/:name/web-analytics/connect
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/web-analytics/connect', connectionRoute(app, () => ({ integration: 'web_analytics', action: 'connect' }), async (request, _reply, attempt): Promise<WebAnalyticsConnectResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = webAnalyticsConnectRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('A connect request needs "provider" and a "credentials" object (and an optional "settings" object) of strings.', { issues: issuesWithoutValues(parsed.error.issues) })
    }
    const store = requireStore()
    const provider = requireProvider(parsed.data.provider)
    const connection = resolveWebAnalyticsConnection(provider.descriptor, parsed.data)

    // Prove the credentials before anything is written.
    let verification: WebAnalyticsConnectResponse['verification']
    try {
      verification = await verifyWebAnalyticsConnection(provider, connection, transport())
    } catch (err) {
      attempt.failed(err)
      throw providerFailure(provider, err, `Could not verify the ${provider.descriptor.displayName} connection`)
    }

    const existing = store.get(project.id, provider.descriptor.id)
    if (existing) attempt.update({ action: 'reauth' })
    // A new data source starts with no counts: the stored rows name no source.
    const sourceChanged = !existing || webAnalyticsSourceChanged(provider.descriptor, existing, connection)
    const at = now().toISOString()
    const stored: WebAnalyticsStoredConnection = {
      projectId: project.id,
      projectName: project.name,
      provider: provider.descriptor.id,
      credentials: { ...connection.credentials },
      settings: { ...connection.settings },
      connectedAt: existing && !sourceChanged ? existing.connectedAt : at,
      updatedAt: at,
    }
    store.upsert(stored)
    let clearedRows = 0
    try {
      app.db.transaction((tx) => {
        if (sourceChanged) clearedRows = clearProviderRows(tx, project.id, provider.descriptor.id)
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: existing ? 'web-analytics.reconnected' : 'web-analytics.connected',
          entityType: 'web_analytics_connection',
          entityId: provider.descriptor.id,
        })
      })
    } catch (err) {
      // Put the previous connection back, so stored counts never sit beside credentials for another source.
      if (existing) store.upsert(existing)
      else store.delete(project.id, provider.descriptor.id)
      throw err
    }
    app.log.info({ projectId: project.id, provider: provider.descriptor.id, sourceChanged, clearedRows }, 'web-analytics.connected')
    return { connection: connectionDto(stored, provider), verification, clearedStoredData: clearedRows > 0 }
  }))

  // DELETE /projects/:name/web-analytics/connections/:provider
  app.delete<{ Params: { name: string; provider: string } }>('/projects/:name/web-analytics/connections/:provider', connectionRoute(app, () => ({ integration: 'web_analytics', action: 'disconnect' }), async (request, _reply, attempt): Promise<WebAnalyticsDisconnectResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const providerId = request.params.provider
    const removed = opts.webAnalyticsCredentialStore?.delete(project.id, providerId) ?? false
    let clearedRows = 0
    app.db.transaction((tx) => {
      clearedRows = clearProviderRows(tx, project.id, providerId)
      if (removed || clearedRows > 0) {
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: 'web-analytics.disconnected',
          entityType: 'web_analytics_connection',
          entityId: providerId,
        })
      }
    })
    if (!removed) attempt.cancelled(OutcomeReasonCodes.NOT_CONNECTED)
    return { provider: providerId, disconnected: removed }
  }))

  // GET /projects/:name/web-analytics/status
  app.get<{ Params: { name: string } }>('/projects/:name/web-analytics/status', async (request): Promise<WebAnalyticsStatusResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const stored = opts.webAnalyticsCredentialStore?.list(project.id) ?? []
    return {
      connections: [...stored]
        .sort((a, b) => a.provider.localeCompare(b.provider))
        .map(connection => connectionDto(connection, findWebAnalyticsProvider(connection.provider, providers))),
    }
  })

  async function syncOne(project: { id: string; name: string }, stored: WebAnalyticsStoredConnection, requestedDays: number | undefined, trigger: RunTrigger): Promise<WebAnalyticsSyncResult> {
    const provider = requireProvider(stored.provider)
    const window = resolveWebAnalyticsSyncWindow(provider.descriptor, requestedDays, now())
    const outcome = startRouteOutcome(app, FeatureNames.web_analytics, 'sync')
    const runId = crypto.randomUUID()
    const startedAt = now().toISOString()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['web-analytics-sync'],
      status: RunStatuses.running,
      trigger,
      // The provider this run read, so its runs and last sync are found by provider.
      sourceId: provider.descriptor.id,
      startedAt,
      createdAt: startedAt,
    }).run()

    const runStatus = (db: Pick<DatabaseClient, 'select'>) => db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()?.status
    try {
      // Settings a provider added after this connection was saved read as their defaults.
      const connection = { credentials: stored.credentials, settings: publicSettings(provider.descriptor, stored) }
      const report = await fetchWebAnalyticsAiReferrals(provider, connection, window, {
        ...transport(),
        // A cancelled run makes no further provider request.
        beforeRequest: () => { if (runStatus(app.db) !== RunStatuses.running) throw new SyncStopped('cancelled') },
      })
      // A reconnect to another data source, or a disconnect, while the provider answered.
      const current = opts.webAnalyticsCredentialStore?.get(project.id, provider.descriptor.id)
      if (!current || current.connectedAt !== stored.connectedAt) {
        throw validationError(`The ${provider.descriptor.displayName} connection changed during the sync; run the sync again.`)
      }
      const syncedAt = now().toISOString()
      const aiReferralCount = report.rows.reduce((sum, row) => sum + row.count, 0)
      const summary: WebAnalyticsSyncSummary = {
        type: 'web-analytics',
        provider: provider.descriptor.id,
        days: window.days,
        startDate: window.startDate,
        endDate: window.endDate,
        totalDays: report.dailyTotals.length,
        incompleteDays: report.dailyTotals.filter(day => !day.aiComplete).length,
        droppedDays: report.droppedDays.length,
        aiReferralRows: report.rows.length,
        aiReferralCount,
        requests: report.requests,
        breakdownCapped: report.breakdownCapped,
      }
      app.db.transaction((tx) => {
        // Ownership is decided inside the transaction that replaces the rows:
        // only a run that is still running, and that no newer run of the same
        // connection has followed, may write.
        if (runStatus(tx) !== RunStatuses.running) throw new SyncStopped('cancelled')
        // Insertion order (SQLite's rowid), not the start time: two syncs can start in the same millisecond.
        const newer = tx.select({ id: runs.id }).from(runs).where(and(
          eq(runs.projectId, project.id),
          eq(runs.kind, RunKinds['web-analytics-sync']),
          eq(runs.sourceId, provider.descriptor.id),
          inArray(runs.status, LIVE_RUN_STATUSES),
          sql`${runs}.rowid > (SELECT rowid FROM ${runs} WHERE ${runs.id} = ${runId})`,
        )).limit(1).get()
        if (newer) throw new SyncStopped('superseded', newer.id)
        const inWindow = (table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals) => and(
          eq(table.projectId, project.id),
          eq(table.provider, provider.descriptor.id),
          sql`${table.date} >= ${window.startDate}`,
          sql`${table.date} <= ${window.endDate}`,
        )
        tx.delete(webAnalyticsAiReferrals).where(inWindow(webAnalyticsAiReferrals)).run()
        tx.delete(webAnalyticsDailyTotals).where(inWindow(webAnalyticsDailyTotals)).run()
        for (const chunk of chunks(report.dailyTotals, INSERT_CHUNK)) {
          tx.insert(webAnalyticsDailyTotals).values(chunk.map(day => ({
            id: crypto.randomUUID(),
            projectId: project.id,
            provider: provider.descriptor.id,
            date: day.date,
            count: day.count,
            aiComplete: day.aiComplete,
            syncedAt,
            syncRunId: runId,
          }))).run()
        }
        for (const chunk of chunks(report.rows, INSERT_CHUNK)) {
          tx.insert(webAnalyticsAiReferrals).values(chunk.map(row => ({
            id: crypto.randomUUID(),
            projectId: project.id,
            provider: provider.descriptor.id,
            date: row.date,
            signal: row.signal,
            source: row.source,
            engine: row.engine,
            landingPage: row.landingPage,
            landingPageNormalized: isSentinelPage(row.landingPage) ? null : normalizeUrlPath(row.landingPage),
            count: row.count,
            syncedAt,
            syncRunId: runId,
          }))).run()
        }
        const completed = tx.update(runs).set({ status: RunStatuses.completed, finishedAt: syncedAt, syncSummary: summary })
          .where(and(eq(runs.id, runId), eq(runs.status, RunStatuses.running))).run()
        if (completed.changes !== 1) throw new SyncStopped('cancelled')
      })
      app.log.info({ projectId: project.id, runId, provider: provider.descriptor.id, days: window.days, rows: report.rows.length, droppedRows: report.droppedRows, droppedDays: report.droppedDays, requests: report.requests }, 'web-analytics.sync.complete')
      const counts = { rows: report.rows.length + report.dailyTotals.length }
      outcome.report(report.dailyTotals.length === 0
        ? { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA, counts }
        : { status: OutcomeStatuses.succeeded, counts })
      return {
        provider: provider.descriptor.id,
        runId,
        startDate: window.startDate,
        endDate: window.endDate,
        days: window.days,
        requestedDays: window.requestedDays,
        clamped: window.clamped,
        totalDays: summary.totalDays,
        incompleteDays: summary.incompleteDays,
        droppedDays: summary.droppedDays,
        aiReferralRows: report.rows.length,
        aiReferralCount,
        requests: report.requests,
        breakdownCapped: report.breakdownCapped,
        syncedAt,
      }
    } catch (err) {
      // Only a run still running is finished here: a cancelled run keeps its state.
      const stillRunning = and(eq(runs.id, runId), eq(runs.status, RunStatuses.running))
      if (err instanceof SyncStopped) {
        const superseded = err.reason === 'superseded'
        if (superseded) {
          app.db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: now().toISOString(), error: `Superseded by the newer sync ${err.supersededBy}; this run stored nothing.` })
            .where(stillRunning).run()
        }
        app.log.info({ projectId: project.id, runId, provider: provider.descriptor.id, reason: err.reason }, 'web-analytics.sync.stopped')
        outcome.report({ status: OutcomeStatuses.cancelled, reasonCode: superseded ? OutcomeReasonCodes.OPERATION_IN_PROGRESS : OutcomeReasonCodes.CANCELLED_BY_USER })
        throw runCancelled(runId, superseded
          ? `A newer ${provider.descriptor.displayName} sync of this connection started, so this one stored nothing.`
          : `The ${provider.descriptor.displayName} sync was cancelled, so it stored nothing.`, { reason: err.reason, ...(superseded ? { supersededBy: err.supersededBy } : {}) })
      }
      const error = providerFailure(provider, err, `${provider.descriptor.displayName} sync failed`)
      app.log.warn({ projectId: project.id, runId, provider: provider.descriptor.id, error: error.message }, 'web-analytics.sync.failed')
      app.db.update(runs).set({ status: RunStatuses.failed, error: error.message, finishedAt: now().toISOString() }).where(stillRunning).run()
      outcome.report({ status: OutcomeStatuses.failed, ...classifyOutcomeError(err) })
      throw new AppError(error.code, error.message, error.statusCode, { ...error.details, runId })
    }
  }

  // POST /projects/:name/web-analytics/sync
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/web-analytics/sync', async (request): Promise<WebAnalyticsSyncResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = webAnalyticsSyncRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) throw validationError('A sync request takes an optional "provider" id and an optional whole number of "days".', { issues: issuesWithoutValues(parsed.error.issues) })
    const connections = opts.webAnalyticsCredentialStore?.list(project.id) ?? []
    let targets = [...connections].sort((a, b) => a.provider.localeCompare(b.provider))
    if (parsed.data.provider) {
      requireProvider(parsed.data.provider)
      targets = targets.filter(connection => connection.provider === parsed.data.provider)
      if (targets.length === 0) throw integrationNotConnected(`${parsed.data.provider} is not connected to project "${project.name}". Run "canonry web-analytics connect ${project.name} --provider ${parsed.data.provider}" first.`)
    }
    if (targets.length === 0) throw integrationNotConnected(`No web analytics provider is connected to project "${project.name}". Run "canonry web-analytics connect ${project.name} --provider <id>" first.`)

    // One scheduled claim covers the whole request, so every provider's run records the same trigger.
    const trigger = syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['web-analytics-sync'])
    const syncs: WebAnalyticsSyncResult[] = []
    let failure: AppError | undefined
    for (const stored of targets) {
      try {
        syncs.push(await syncOne(project, stored, parsed.data.days, trigger))
      } catch (err) {
        failure ??= err instanceof AppError ? err : providerError(describeError(err))
      }
    }
    if (failure) {
      throw new AppError(failure.code, failure.message, failure.statusCode, { ...failure.details, completed: syncs.map(sync => sync.provider) })
    }
    return { syncs }
  })

  // GET /projects/:name/web-analytics/ai-referrals
  app.get<{
    Params: { name: string }
    Querystring: { provider?: string; window?: string; startDate?: string; endDate?: string; limit?: string }
  }>('/projects/:name/web-analytics/ai-referrals', async (request): Promise<WebAnalyticsAiReferralsResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const query = request.query

    let providerId = query.provider
    if (!providerId) {
      const connected = new Set((opts.webAnalyticsCredentialStore?.list(project.id) ?? []).map(connection => connection.provider))
      const stored = app.db.selectDistinct({ provider: webAnalyticsDailyTotals.provider }).from(webAnalyticsDailyTotals)
        .where(eq(webAnalyticsDailyTotals.projectId, project.id)).all()
      for (const row of stored) connected.add(row.provider)
      const candidates = [...connected].sort()
      if (candidates.length === 0) {
        throw integrationNotConnected(`No web analytics provider is connected to project "${project.name}". Run "canonry web-analytics connect ${project.name} --provider <id>" first.`)
      }
      if (candidates.length > 1) {
        throw validationError(`Project "${project.name}" has more than one web analytics provider (${candidates.join(', ')}). Pass provider.`, { providers: candidates })
      }
      providerId = candidates[0]!
    }
    const provider = requireProvider(providerId)

    // Checks the window token and both dates; the bounds themselves are set below.
    const range = resolveDateRange({ window: query.window ?? WEB_ANALYTICS_DEFAULT_WINDOW, startDate: query.startDate, endDate: query.endDate }, WEB_ANALYTICS_WINDOWS)
    let limit = DEFAULT_LANDING_PAGE_LIMIT
    if (query.limit !== undefined && query.limit !== '') {
      const parsedLimit = Number(query.limit)
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LANDING_PAGE_LIMIT) {
        throw validationError(`limit must be a whole number from 1 to ${MAX_LANDING_PAGE_LIMIT}.`, { field: 'limit', value: query.limit })
      }
      limit = parsedLimit
    }

    const providerScope = (table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals) => and(
      eq(table.projectId, project.id),
      eq(table.provider, provider.descriptor.id),
    )
    // A rolling window of N days is the N days ending on the last day, today
    // included; `all` starts at the first stored day. The span is checked
    // before any row is read.
    const lastDay = range.endDate ?? now().toISOString().slice(0, 10)
    const windowLength = range.window === 'all' ? null : windowDays(range.window)
    const firstDay = query.startDate
      ? range.startDate
      : windowLength !== null
        ? shiftIsoCalendarDate(lastDay, -(windowLength - 1))
        : app.db.select({ date: sql<string | null>`MIN(${webAnalyticsDailyTotals.date})` })
          .from(webAnalyticsDailyTotals).where(providerScope(webAnalyticsDailyTotals)).get()?.date ?? null
    const span = firstDay !== null && firstDay <= lastDay ? inclusiveDayCount(firstDay, lastDay) ?? 0 : 0
    if (span > MAX_READ_DAYS) throw validationError(`Choose a range of at most ${MAX_READ_DAYS} days.`, { days: span })
    const listed = span > 0 ? calendarDays(firstDay!, lastDay) : []

    const scope = (table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals) => and(
      providerScope(table),
      sql`${table.date} >= ${listed[0] ?? lastDay}`,
      sql`${table.date} <= ${lastDay}`,
    )
    const totals = listed.length === 0 ? [] : app.db.select({ date: webAnalyticsDailyTotals.date, count: webAnalyticsDailyTotals.count, aiComplete: webAnalyticsDailyTotals.aiComplete })
      .from(webAnalyticsDailyTotals).where(scope(webAnalyticsDailyTotals)).all()
    const rows = listed.length === 0 ? [] : app.db.select({
      date: webAnalyticsAiReferrals.date,
      signal: webAnalyticsAiReferrals.signal,
      source: webAnalyticsAiReferrals.source,
      engine: webAnalyticsAiReferrals.engine,
      landingPage: webAnalyticsAiReferrals.landingPage,
      count: webAnalyticsAiReferrals.count,
    }).from(webAnalyticsAiReferrals).where(scope(webAnalyticsAiReferrals)).all()

    const totalByDate = new Map(totals.map(day => [day.date, day.count] as const))
    // A day counts toward every figure only when its AI sources were all counted.
    const completeDates = new Set(totals.filter(day => day.aiComplete).map(day => day.date))

    const aiByDate = new Map<string, number>()
    const engineByDate = new Map<string, Record<string, number>>()
    const engineTotals = new Map<AiReferralEngine, number>()
    const sourceTotals = new Map<string, { signal: WebAnalyticsSignal; source: string; engine: AiReferralEngine; count: number }>()
    const pageTotals = new Map<string, { count: number; engines: Map<AiReferralEngine, number> }>()
    for (const row of rows) {
      // A row on a day without a total, or on a day whose AI sources were not
      // all counted, would mix a lower bound into the figures: never count it.
      if (!completeDates.has(row.date)) continue
      aiByDate.set(row.date, (aiByDate.get(row.date) ?? 0) + row.count)
      const dayEngines = engineByDate.get(row.date) ?? {}
      dayEngines[row.engine] = (dayEngines[row.engine] ?? 0) + row.count
      engineByDate.set(row.date, dayEngines)
      engineTotals.set(row.engine, (engineTotals.get(row.engine) ?? 0) + row.count)
      const sourceKey = JSON.stringify([row.signal, row.source, row.engine])
      const source = sourceTotals.get(sourceKey) ?? { signal: row.signal, source: row.source, engine: row.engine, count: 0 }
      source.count += row.count
      sourceTotals.set(sourceKey, source)
      const page = pageTotals.get(row.landingPage) ?? { count: 0, engines: new Map<AiReferralEngine, number>() }
      page.count += row.count
      page.engines.set(row.engine, (page.engines.get(row.engine) ?? 0) + row.count)
      pageTotals.set(row.landingPage, page)
    }

    const measuredDates = listed.filter(date => completeDates.has(date))
    const incompleteDays = listed.filter(date => totalByDate.has(date) && !completeDates.has(date)).length
    const aiReferrals = measuredDates.reduce((sum, date) => sum + (aiByDate.get(date) ?? 0), 0)
    const siteTotal = measuredDates.length > 0 ? measuredDates.reduce((sum, date) => sum + (totalByDate.get(date) ?? 0), 0) : null
    const aiShare = siteTotal === null ? null : shareOf(aiReferrals, siteTotal)

    const engines = [...engineTotals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const engineShares = breakdownShares(engines.map(([, count]) => count))
    const pages = [...pageTotals.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    const pageShares = breakdownShares(pages.map(([, page]) => page.count))

    return {
      provider: provider.descriptor.id,
      displayName: provider.descriptor.displayName,
      countUnit: provider.descriptor.countUnit,
      range: { startDate: listed[0] ?? null, endDate: lastDay, window: range.window },
      lastSyncedAt: lastCompletedSyncAt(project.id, provider.descriptor.id),
      measuredDays: measuredDates.length,
      incompleteDays,
      totals: {
        aiReferrals,
        siteTotal,
        aiShare: aiShare === null ? null : roundRatio(aiShare, RatioUnits.fraction),
      },
      engines: engines.map(([engine, count], index) => ({
        engine,
        label: aiReferralEngineLabel(engine),
        count,
        share: roundRatio(engineShares[index] ?? 0, RatioUnits.fraction),
      })),
      sources: [...sourceTotals.values()].sort((a, b) => b.count - a.count || a.source.localeCompare(b.source) || a.signal.localeCompare(b.signal)),
      days: listed.map((date) => {
        const measured = totalByDate.has(date)
        const complete = completeDates.has(date)
        return {
          date,
          measured,
          complete,
          aiReferrals: complete ? aiByDate.get(date) ?? 0 : null,
          siteTotal: measured ? totalByDate.get(date) ?? 0 : null,
          byEngine: complete ? engineByDate.get(date) ?? {} : {},
        }
      }),
      landingPages: pages.slice(0, limit).map(([landingPage, page], index) => ({
        landingPage,
        count: page.count,
        share: roundRatio(pageShares[index] ?? 0, RatioUnits.fraction),
        engines: [...page.engines.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([engine, count]) => ({ engine, count })),
      })),
      landingPagesTotal: pages.length,
    }
  })
}

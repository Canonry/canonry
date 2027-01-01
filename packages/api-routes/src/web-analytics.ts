import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { runs, webAnalyticsAiReferrals, webAnalyticsDailyTotals, webAnalyticsSyncRevisions, type DatabaseClient } from '@canonry/canonry-db'
import {
  parseDecimalInteger,
  AppError,
  FeatureNames,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RatioUnits,
  RunKinds,
  RunStatuses,
  RunTriggers,
  WEB_ANALYTICS_DEFAULT_WINDOW,
  WEB_ANALYTICS_OTHER_LANDING_PAGES,
  WEB_ANALYTICS_UNKNOWN_LANDING_PAGE,
  WEB_ANALYTICS_WINDOWS,
  aiReferralEngineLabel,
  breakdownShares,
  classifyOutcomeError,
  conflict,
  describeError,
  integrationNotConnected,
  normalizeUrlPath,
  providerError,
  quotaExceeded,
  resolveDateRange,
  roundRatio,
  runCancelled,
  shareOf,
  calendarDateRange,
  shiftIsoCalendarDate,
  inclusiveDayCount,
  windowDays,
  validationError,
  measurementStableKeySchema,
  resolveMeasurementTarget,
  webAnalyticsConnectRequestSchema,
  webAnalyticsNotConnected,
  webAnalyticsSyncRequestSchema,
  WebAnalyticsAttributions,
  type AiReferralEngine,
  type MeasurementTargetUrlMatcher,
  type RunTrigger,
  type WebAnalyticsAiReferralsResponse,
  type WebAnalyticsAttribution,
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
import { activeMeasurementPlan } from './measurement-overview.js'

/**
 * One web analytics provider connection of a project, as the host stores it
 * in config.yaml. Bound to the immutable project id; `projectName` is
 * descriptive only and never used for lookup. A connection is identified by
 * its provider and `targetKey`: the Property of an Advanced portfolio it is
 * bound to, absent for the project-wide connection.
 */
export interface WebAnalyticsStoredConnection {
  projectId: string
  projectName: string
  provider: string
  targetKey?: string
  credentials: Record<string, string>
  settings: Record<string, string>
  /** Opaque source revision, absent on connections saved before revision tracking. */
  revision?: string
  /** When the current data source was connected: reset when it changes, kept for a rotated secret. */
  connectedAt: string
  updatedAt: string
}

/**
 * Private credential storage outside SQLite (config.yaml on a local install),
 * keyed by project, provider and `targetKey` (undefined: the project-wide
 * connection).
 */
export interface WebAnalyticsCredentialStore {
  get(projectId: string, provider: string, targetKey?: string): WebAnalyticsStoredConnection | undefined
  list(projectId: string, scope?: { provider?: string; targetKey?: string }): WebAnalyticsStoredConnection[]
  /** Whether the project has any connection the server knows of. The other reads throw once the config file is edited or broken under the running server; this one never does. */
  hasConnection(projectId: string): boolean
  /** Both identities of an externally edited source, for duplicate detection and key discovery only. */
  sourceCandidates?(projectId: string): WebAnalyticsStoredConnection[]
  upsert(connection: WebAnalyticsStoredConnection): void
  delete(projectId: string, provider: string, targetKey?: string): boolean
}

export interface WebAnalyticsRoutesOptions {
  webAnalyticsCredentialStore?: WebAnalyticsCredentialStore
  /** The providers this install serves. Defaults to the registry; tests pass their own. */
  webAnalyticsProviders?: readonly WebAnalyticsProviderDefinition[]
  /** HTTP for provider calls, and the retry wait. Defaults to `fetch` and real timers. */
  webAnalyticsTransport?: Pick<WebAnalyticsTransportOptions, 'fetchImpl' | 'sleep' | 'timeoutMs'>
  claimScheduledSync?: ScheduledSyncClaim
  /** Recheck the claimed schedule before a later connection starts. */
  canContinueScheduledSync?: () => boolean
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

/** Zod issues without the values that failed: a connect body carries secrets. */
function issuesWithoutValues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): Array<{ path: string; message: string }> {
  return issues.map(issue => ({ path: issue.path.map(String).join('.'), message: issue.message }))
}

/** The `target_key` a connection's rows carry: its Property, '' for the project-wide connection. */
function rowKey(targetKey: string | undefined): string {
  return targetKey ?? ''
}

/**
 * A connection's sync-run `sourceId` (and audit entity): the provider, and
 * its Property after a colon. Stable keys hold no colon, so it reads back.
 */
function connectionSourceId(provider: string, targetKey: string | undefined): string {
  return targetKey ? `${provider}:${targetKey}` : provider
}

// Keep the random key in config.yaml and only the opaque digest in SQLite.
// A restart loses the in-memory baseline, so bind the revision to the same
// fields that discriminate sources on reconnect, excluding rotating secrets.
function boundRevision(provider: WebAnalyticsProviderDefinition, stored: WebAnalyticsStoredConnection, key: string): string {
  const { descriptor } = provider
  const settings = publicSettings(descriptor, stored)
  const source = [
    stored.projectId, stored.provider, rowKey(stored.targetKey),
    descriptor.credentials.filter(field => field.identifiesSource).map(({ key }) => [key, stored.credentials[key]]).sort(),
    descriptor.settings.filter(field => field.identifiesSource).map(({ key }) => [key, settings[key]]).sort(),
  ]
  return key + '.' + crypto.createHmac('sha256', key).update(JSON.stringify(source)).digest('hex')
}

function matchesSource(provider: WebAnalyticsProviderDefinition, stored: WebAnalyticsStoredConnection): boolean {
  const key = stored.revision?.split('.')[0]
  return !!key && stored.revision === boundRevision(provider, stored, key)
}

function sourceRevision(stored: WebAnalyticsStoredConnection): string {
  return stored.revision?.split('.')[1] ?? ''
}

function runScope(stored: WebAnalyticsStoredConnection) {
  return and(
    eq(runs.projectId, stored.projectId),
    eq(runs.kind, RunKinds['web-analytics-sync']),
    eq(runs.sourceId, connectionSourceId(stored.provider, stored.targetKey)),
    eq(webAnalyticsSyncRevisions.revision, sourceRevision(stored)),
  )
}

/** Rows of one connection: a project, a provider and a Property ('' project-wide). */
function connectionScope(table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals, projectId: string, provider: string, targetKey: string | undefined) {
  return and(eq(table.projectId, projectId), eq(table.provider, provider), eq(table.targetKey, rowKey(targetKey)))
}

/** Delete one connection's stored counts; returns the rows removed. Other Properties' connections keep theirs. */
function clearConnectionRows(db: Pick<DatabaseClient, 'delete'>, projectId: string, provider: string, targetKey: string | undefined): number {
  const referrals = db.delete(webAnalyticsAiReferrals).where(connectionScope(webAnalyticsAiReferrals, projectId, provider, targetKey)).run().changes
  const totals = db.delete(webAnalyticsDailyTotals).where(connectionScope(webAnalyticsDailyTotals, projectId, provider, targetKey)).run().changes
  return referrals + totals
}

/** A measurement-plan Property with the URL matchers that attribute a page to it. */
interface PlanTarget { stableKey: string; urls: MeasurementTargetUrlMatcher[] }

/** The current measurement plan's Properties; none without a plan. */
function planTargets(db: DatabaseClient, projectId: string): PlanTarget[] {
  const active = activeMeasurementPlan(db, projectId)
  if (!active) return []
  return active.plan.schemaVersion === 2
    ? active.plan.targets.map(target => ({ stableKey: target.stableKey, urls: target.urlMatchers }))
    : active.plan.targets.map(target => ({ stableKey: target.stableKey, urls: target.urls }))
}

/** A `targetKey` from a query string: undefined when absent, refused when it is no stable key. */
function queryTargetKey(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  const parsed = measurementStableKeySchema.safeParse(value)
  if (!parsed.success) throw validationError('targetKey must be a Property stable key from the measurement plan.', { field: 'targetKey' })
  return parsed.data
}

function unknownProperty(targetKey: string): AppError {
  return validationError('Select a Property from the current measurement plan.', { reason: 'unknown-target', targetKey })
}

// Pin a Property to the active plan for the duration of a provider call.
// A republish can change what the same stable key represents.
function propertyRevision(db: DatabaseClient, projectId: string, targetKey: string | undefined, expected?: string): string | undefined {
  if (targetKey === undefined) return undefined
  const active = activeMeasurementPlan(db, projectId)
  if (!active?.plan.targets.some(target => target.stableKey === targetKey)) throw unknownProperty(targetKey)
  if (expected !== undefined && active.version.id !== expected) {
    throw validationError('The measurement plan changed. Check the Property and retry.', { reason: 'measurement-plan-changed', targetKey })
  }
  return active.version.id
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
      const remediation = 'Check the key pair and data region before reconnecting. For connection options, run `canonry web-analytics connect --help`.'
      return validationError(
        `${context}: ${name} refused the credentials (HTTP ${err.status}). ${remediation}`,
        { reason: 'web-analytics-credentials-refused', provider: provider.descriptor.id, upstreamStatus: err.status, remediation },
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

  const storeUnavailable = 'Web analytics credential storage is not configured for this deployment'

  function missingConnection(project: { id: string; name: string }, provider?: string, targetKey?: string, targets?: PlanTarget[]) {
    if (targetKey !== undefined && !(targets ?? planTargets(app.db, project.id)).some(target => target.stableKey === targetKey)) {
      const { message, details } = unknownProperty(targetKey)
      return integrationNotConnected(message, { ...details, remediation: message })
    }
    if (!opts.webAnalyticsCredentialStore) {
      const remediation = 'Ask the operator to enable web analytics credential storage.'
      return integrationNotConnected(`${storeUnavailable}. ${remediation}`, {
        reason: 'credential-storage-unavailable', integration: 'web-analytics', remediation,
      })
    }
    return webAnalyticsNotConnected(project.name, provider, targetKey)
  }

  function requireStore(): WebAnalyticsCredentialStore {
    if (!opts.webAnalyticsCredentialStore) throw validationError(storeUnavailable)
    return opts.webAnalyticsCredentialStore
  }

  function checkSource(provider: WebAnalyticsProviderDefinition, stored: WebAnalyticsStoredConnection, writing = false) {
    if (matchesSource(provider, stored)) return
    // An unbound legacy entry can still appear as an empty sibling. It must
    // reconnect before importing or claiming any stored counts.
    if (!writing && !stored.revision?.includes('.') && !app.db.select({ id: webAnalyticsDailyTotals.id })
      .from(webAnalyticsDailyTotals).where(connectionScope(webAnalyticsDailyTotals, stored.projectId, stored.provider, stored.targetKey)).limit(1).get()) return
    throw sourceConflict()
  }

  function sourceConflict() {
    return conflict('The web analytics source changed. Reconnect it before reading or syncing its counts.', {
      reason: 'web-analytics-connection-changed',
    })
  }

  // Restoring an older complete YAML entry also restores a valid binding.
  // Only rows written by that revision may contribute to its range or report.
  function revisionScope(table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals, stored: WebAnalyticsStoredConnection) {
    return and(
      connectionScope(table, stored.projectId, stored.provider, stored.targetKey),
      inArray(table.syncRunId, app.db.select({ id: webAnalyticsSyncRevisions.runId }).from(webAnalyticsSyncRevisions)
        .where(eq(webAnalyticsSyncRevisions.revision, sourceRevision(stored)))),
    )
  }

  function lastSync(stored: WebAnalyticsStoredConnection): WebAnalyticsConnectionDto['lastSync'] {
    const run = app.db.select({ id: runs.id, status: runs.status, startedAt: runs.startedAt, finishedAt: runs.finishedAt, error: runs.error })
      .from(runs)
      .innerJoin(webAnalyticsSyncRevisions, eq(webAnalyticsSyncRevisions.runId, runs.id))
      .where(runScope(stored))
      .orderBy(desc(runs.createdAt), desc(sql`${runs}.rowid`))
      .limit(1)
      .get()
    return run ? { runId: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, error: run.error } : null
  }

  function lastCompletedSync(stored: WebAnalyticsStoredConnection) {
    return app.db.select({ runId: runs.id, finishedAt: runs.finishedAt })
      .from(runs)
      .innerJoin(webAnalyticsSyncRevisions, eq(webAnalyticsSyncRevisions.runId, runs.id))
      .where(and(runScope(stored), eq(runs.status, RunStatuses.completed)))
      .orderBy(desc(runs.finishedAt), desc(sql`${runs}.rowid`))
      .limit(1)
      .get()
  }

  function reviewRevision(stored: WebAnalyticsStoredConnection, sync: WebAnalyticsConnectionDto['lastSync']): string {
    // An older sync can still commit after a newer one fails or is cancelled.
    const completed = sync && sync.status !== RunStatuses.completed ? lastCompletedSync(stored)?.runId : undefined
    const provider = findWebAnalyticsProvider(stored.provider, providers)
    const key = stored.revision?.split('.')[0]
    // An external edit can leave both the old binding and its timestamp intact.
    const binding = provider && key ? boundRevision(provider, stored, key) : undefined
    return crypto.createHash('sha256').update(JSON.stringify([
      stored.projectId, stored.provider, rowKey(stored.targetKey), sourceRevision(stored), binding,
      stored.updatedAt, sync?.runId, sync?.status, completed,
    ])).digest('hex')
  }

  function checkRevision(stored: WebAnalyticsStoredConnection | undefined, expected: string | undefined) {
    if (expected === undefined) return
    const current = stored ? reviewRevision(stored, lastSync(stored)) : 'absent'
    if (expected !== current) {
      throw conflict('The web analytics connection changed. Refresh its status and review it again.', {
        reason: 'web-analytics-connection-changed',
      })
    }
  }

  function connectionDto(stored: WebAnalyticsStoredConnection, provider: WebAnalyticsProviderDefinition | undefined, includeConflicts = false): WebAnalyticsConnectionDto {
    const reconnectRequired = includeConflicts && provider && !matchesSource(provider, stored)
    if (provider && !reconnectRequired) checkSource(provider, stored)
    const sync = lastSync(stored)
    const span = reconnectRequired ? undefined : app.db.select({ from: sql<string | null>`MIN(${webAnalyticsDailyTotals.date})`, through: sql<string | null>`MAX(${webAnalyticsDailyTotals.date})` })
      .from(webAnalyticsDailyTotals)
      .where(revisionScope(webAnalyticsDailyTotals, stored))
      .get()
    return {
      provider: stored.provider,
      revision: reviewRevision(stored, sync),
      targetKey: stored.targetKey ?? null,
      displayName: provider?.descriptor.displayName ?? stored.provider,
      countUnit: provider?.descriptor.countUnit ?? 'page_views',
      settings: provider ? publicSettings(provider.descriptor, stored) : {},
      connectedAt: stored.connectedAt,
      updatedAt: stored.updatedAt,
      ...(reconnectRequired && { reconnectRequired: true }),
      lastSync: reconnectRequired ? null : sync,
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
      throw validationError('A connect request needs "provider" and a "credentials" object (and optional "settings" of strings and a Property "targetKey").', { issues: issuesWithoutValues(parsed.error.issues) })
    }
    const store = requireStore()
    const provider = requireProvider(parsed.data.provider)
    const targetKey = parsed.data.targetKey
    const expected = store.get(project.id, provider.descriptor.id, targetKey)
    checkRevision(expected, parsed.data.expectedRevision)
    const planVersion = propertyRevision(app.db, project.id, targetKey)
    const connection = resolveWebAnalyticsConnection(provider.descriptor, parsed.data)

    // One data source, one connection: the same source under two Properties
    // (or a Property and the project) would count its traffic twice.
    const sourceOf = (stored: WebAnalyticsStoredConnection) => ({ credentials: stored.credentials, settings: publicSettings(provider.descriptor, stored) })
    const requireUniqueSource = () => {
      const candidates = store.sourceCandidates?.(project.id) ?? store.list(project.id)
      const twin = candidates.find(other => other.provider === provider.descriptor.id
        && rowKey(other.targetKey) !== rowKey(targetKey)
        && (provider.sameTraffic?.(sourceOf(other), connection) ?? !webAnalyticsSourceChanged(provider.descriptor, sourceOf(other), connection)))
      if (twin) {
        throw validationError(
          `This ${provider.descriptor.displayName} data source is already connected ${twin.targetKey ? `for Property "${twin.targetKey}"` : 'to the whole project'}. Connect a source once: without a targetKey when it tracks several Properties, whose counts the URL matchers then attribute.`,
          { reason: 'web-analytics-source-already-connected', provider: provider.descriptor.id, targetKey: twin.targetKey ?? null },
        )
      }
    }
    requireUniqueSource()

    // Prove the credentials before anything is written.
    let verification: WebAnalyticsConnectResponse['verification']
    try {
      verification = await verifyWebAnalyticsConnection(provider, connection, transport())
    } catch (err) {
      attempt.failed(err)
      throw providerFailure(provider, err, `Could not verify the ${provider.descriptor.displayName} connection`)
    }

    // Verification yields to other connects. Check again before clearing rows
    // and keep this check and the credential store update synchronous.
    if (resolveProject(app.db, project.name).id !== project.id) {
      throw validationError('The project changed during verification. Check the project and retry.', { reason: 'project-changed' })
    }
    const existing = store.get(project.id, provider.descriptor.id, targetKey)
    checkRevision(existing, parsed.data.expectedRevision)
    if (!isDeepStrictEqual(existing, expected)) {
      throw conflict('The web analytics connection changed during verification. Retry with its current settings.', {
        reason: 'web-analytics-connection-changed',
      })
    }
    propertyRevision(app.db, project.id, targetKey, planVersion)
    requireUniqueSource()
    if (existing) attempt.update({ action: 'reauth' })
    // A new data source starts with no counts: the stored rows name no source.
    const sourceChanged = !existing || !matchesSource(provider, existing) || webAnalyticsSourceChanged(provider.descriptor, sourceOf(existing), connection)
    const at = now().toISOString()
    // Two rotations can share a clock tick and keep the same source binding.
    const previousUpdate = existing && !sourceChanged ? Date.parse(existing.updatedAt) : NaN
    const stored: WebAnalyticsStoredConnection = {
      projectId: project.id,
      projectName: project.name,
      provider: provider.descriptor.id,
      ...(targetKey !== undefined ? { targetKey } : {}),
      credentials: { ...connection.credentials },
      settings: { ...connection.settings },
      connectedAt: existing && !sourceChanged ? existing.connectedAt : at,
      updatedAt: previousUpdate >= Date.parse(at) ? new Date(previousUpdate + 1).toISOString() : at,
    }
    stored.revision = existing && !sourceChanged ? existing.revision : boundRevision(provider, stored, crypto.randomUUID())
    // The old source's counts go before the new credential takes effect. If
    // saving the credential then fails, the old connection stays active with
    // no counts (its next sync refills them), and the new account never sees
    // counts that are not its own. Other connections keep their counts.
    const clearedRows = sourceChanged ? app.db.transaction(tx => clearConnectionRows(tx, project.id, provider.descriptor.id, targetKey)) : 0
    store.upsert(stored)
    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: existing ? 'web-analytics.reconnected' : 'web-analytics.connected',
      entityType: 'web_analytics_connection',
      entityId: connectionSourceId(provider.descriptor.id, targetKey),
    })
    app.log.info({ projectId: project.id, provider: provider.descriptor.id, targetKey: targetKey ?? null, sourceChanged, clearedRows }, 'web-analytics.connected')
    return { connection: connectionDto(stored, provider), verification, clearedStoredData: clearedRows > 0 }
  }))

  // DELETE /projects/:name/web-analytics/connections/:provider
  app.delete<{ Params: { name: string; provider: string }; Querystring: { targetKey?: string; expectedRevision?: string } }>('/projects/:name/web-analytics/connections/:provider', connectionRoute(app, () => ({ integration: 'web_analytics', action: 'disconnect' }), async (request, _reply, attempt): Promise<WebAnalyticsDisconnectResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const providerId = request.params.provider
    const targetKey = queryTargetKey(request.query.targetKey)
    const revision = webAnalyticsConnectRequestSchema.shape.expectedRevision.safeParse(request.query.expectedRevision)
    if (!revision.success) throw validationError('expectedRevision must be a nonempty string.', { field: 'expectedRevision' })
    if (revision.data !== undefined) checkRevision(opts.webAnalyticsCredentialStore?.get(project.id, providerId, targetKey), revision.data)
    const removed = opts.webAnalyticsCredentialStore?.delete(project.id, providerId, targetKey) ?? false
    let clearedRows = 0
    app.db.transaction((tx) => {
      clearedRows = clearConnectionRows(tx, project.id, providerId, targetKey)
      if (removed || clearedRows > 0) {
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: 'web-analytics.disconnected',
          entityType: 'web_analytics_connection',
          entityId: connectionSourceId(providerId, targetKey),
        })
      }
    })
    if (!removed) attempt.cancelled(OutcomeReasonCodes.NOT_CONNECTED)
    return { provider: providerId, targetKey: targetKey ?? null, disconnected: removed }
  }))

  // GET /projects/:name/web-analytics/status
  app.get<{ Params: { name: string }; Querystring: { includeConflicts?: string } }>('/projects/:name/web-analytics/status', async (request): Promise<WebAnalyticsStatusResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const stored = opts.webAnalyticsCredentialStore?.list(project.id) ?? []
    return {
      connections: [...stored]
        .sort((a, b) => a.provider.localeCompare(b.provider) || rowKey(a.targetKey).localeCompare(rowKey(b.targetKey)))
        .map(connection => connectionDto(connection, findWebAnalyticsProvider(connection.provider, providers), request.query.includeConflicts === 'true')),
    }
  })

  async function syncOne(project: { id: string; name: string }, stored: WebAnalyticsStoredConnection, requestedDays: number | undefined, trigger: RunTrigger): Promise<WebAnalyticsSyncResult> {
    const provider = requireProvider(stored.provider)
    checkSource(provider, stored, true)
    const targetKey = stored.targetKey
    const planVersion = propertyRevision(app.db, project.id, targetKey)
    const sourceId = connectionSourceId(provider.descriptor.id, targetKey)
    const window = resolveWebAnalyticsSyncWindow(provider.descriptor, requestedDays, now())
    const outcome = startRouteOutcome(app, FeatureNames.web_analytics, 'sync')
    const runId = crypto.randomUUID()
    const startedAt = now().toISOString()
    app.db.transaction((tx) => {
      tx.insert(runs).values({
        id: runId,
        projectId: project.id,
        kind: RunKinds['web-analytics-sync'],
        status: RunStatuses.running,
        trigger,
        sourceId,
        startedAt,
        createdAt: startedAt,
      }).run()
      tx.insert(webAnalyticsSyncRevisions).values({ runId, revision: sourceRevision(stored) }).run()
    })

    const checkConnection = () => {
      const current = opts.webAnalyticsCredentialStore?.get(project.id, provider.descriptor.id, targetKey)
      if (!current || !matchesSource(provider, current) || current.revision !== stored.revision || current.connectedAt !== stored.connectedAt) {
        throw validationError(`The ${provider.descriptor.displayName} connection changed during the sync; run the sync again.`, {
          reason: 'web-analytics-connection-changed',
        })
      }
    }

    const runStatus = (db: Pick<DatabaseClient, 'select'>) => db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()?.status
    try {
      // Settings a provider added after this connection was saved read as their defaults.
      const connection = { credentials: stored.credentials, settings: publicSettings(provider.descriptor, stored) }
      const report = await fetchWebAnalyticsAiReferrals(provider, connection, window, {
        ...transport(),
        beforeRequest: () => {
          if (runStatus(app.db) !== RunStatuses.running) throw new SyncStopped('cancelled')
          checkConnection()
        },
      })
      checkConnection()
      propertyRevision(app.db, project.id, targetKey, planVersion)
      const syncedAt = now().toISOString()
      const aiReferralCount = report.rows.reduce((sum, row) => sum + row.count, 0)
      const summary: WebAnalyticsSyncSummary = {
        type: 'web-analytics',
        provider: provider.descriptor.id,
        targetKey: targetKey ?? null,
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
        const newer = tx.select({ id: runs.id }).from(runs)
          .innerJoin(webAnalyticsSyncRevisions, eq(webAnalyticsSyncRevisions.runId, runs.id))
          .where(and(
            runScope(stored),
            inArray(runs.status, LIVE_RUN_STATUSES),
            sql`${runs}.rowid > (SELECT rowid FROM ${runs} WHERE ${runs.id} = ${runId})`,
          )).limit(1).get()
        if (newer) throw new SyncStopped('superseded', newer.id)
        // Only this connection's rows: another Property's connection keeps its own.
        const inWindow = (table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals) => and(
          connectionScope(table, project.id, provider.descriptor.id, targetKey),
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
            targetKey: rowKey(targetKey),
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
            targetKey: rowKey(targetKey),
            date: row.date,
            signal: row.signal,
            source: row.source,
            engine: row.engine,
            host: row.host,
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
      app.log.info({ projectId: project.id, runId, provider: provider.descriptor.id, targetKey: targetKey ?? null, days: window.days, rows: report.rows.length, droppedRows: report.droppedRows, droppedDays: report.droppedDays, requests: report.requests }, 'web-analytics.sync.complete')
      const counts = { rows: report.rows.length + report.dailyTotals.length }
      outcome.report(report.dailyTotals.length === 0
        ? { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA, counts }
        : { status: OutcomeStatuses.succeeded, counts })
      return {
        provider: provider.descriptor.id,
        targetKey: targetKey ?? null,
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
        app.log.info({ projectId: project.id, runId, provider: provider.descriptor.id, targetKey: targetKey ?? null, reason: err.reason }, 'web-analytics.sync.stopped')
        outcome.report({ status: OutcomeStatuses.cancelled, reasonCode: superseded ? OutcomeReasonCodes.OPERATION_IN_PROGRESS : OutcomeReasonCodes.CANCELLED_BY_USER })
        throw runCancelled(runId, superseded
          ? `A newer ${provider.descriptor.displayName} sync of this connection started, so this one stored nothing.`
          : `The ${provider.descriptor.displayName} sync was cancelled, so it stored nothing.`, { reason: err.reason, ...(superseded ? { supersededBy: err.supersededBy } : {}) })
      }
      const error = providerFailure(provider, err, `${provider.descriptor.displayName} sync failed`)
      app.log.warn({ projectId: project.id, runId, provider: provider.descriptor.id, targetKey: targetKey ?? null, error: error.message }, 'web-analytics.sync.failed')
      app.db.update(runs).set({ status: RunStatuses.failed, error: error.message, finishedAt: now().toISOString() }).where(stillRunning).run()
      outcome.report({ status: OutcomeStatuses.failed, ...classifyOutcomeError(err) })
      throw new AppError(error.code, error.message, error.statusCode, { ...error.details, runId })
    }
  }

  // POST /projects/:name/web-analytics/sync
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/web-analytics/sync', async (request): Promise<WebAnalyticsSyncResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = webAnalyticsSyncRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) throw validationError('A sync request takes an optional "provider" id, an optional Property "targetKey" and an optional whole number of "days".', { issues: issuesWithoutValues(parsed.error.issues) })
    const { provider: providerId, targetKey } = parsed.data
    const connections = opts.webAnalyticsCredentialStore?.list(project.id, { provider: providerId, targetKey }) ?? []
    let selected = [...connections].sort((a, b) => a.provider.localeCompare(b.provider) || rowKey(a.targetKey).localeCompare(rowKey(b.targetKey)))
    if (providerId) {
      requireProvider(providerId)
      selected = selected.filter(connection => connection.provider === providerId)
    }
    if (targetKey !== undefined) selected = selected.filter(connection => connection.targetKey === targetKey)
    if (selected.length === 0) throw missingConnection(project, providerId, targetKey)

    // One scheduled claim covers the whole request, so every connection's run records the same trigger.
    const trigger = syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['web-analytics-sync'])
    const syncs: WebAnalyticsSyncResult[] = []
    let failure: AppError | undefined
    for (const [index, stored] of selected.entries()) {
      if (index > 0 && trigger === RunTriggers.scheduled && opts.canContinueScheduledSync?.() === false) {
        failure ??= conflict('Scheduled refresh is no longer current')
        break
      }
      try {
        syncs.push(await syncOne(project, stored, parsed.data.days, trigger))
      } catch (err) {
        failure ??= err instanceof AppError ? err : providerError(describeError(err))
      }
    }
    if (failure) {
      throw new AppError(failure.code, failure.message, failure.statusCode, {
        ...failure.details,
        completed: syncs.map(sync => connectionSourceId(sync.provider, sync.targetKey ?? undefined)),
      })
    }
    return { syncs }
  })

  // GET /projects/:name/web-analytics/ai-referrals
  app.get<{
    Params: { name: string }
    Querystring: { provider?: string; targetKey?: string; window?: string; startDate?: string; endDate?: string; limit?: string }
  }>('/projects/:name/web-analytics/ai-referrals', async (request): Promise<WebAnalyticsAiReferralsResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const query = request.query
    const targetKey = queryTargetKey(query.targetKey)

    // Every connection with credentials or stored days, as provider and row key ('' project-wide).
    const known = new Map<string, Set<string>>()
    const addKnown = (provider: string, key: string) => {
      const keys = known.get(provider) ?? new Set<string>()
      keys.add(key)
      known.set(provider, keys)
    }
    const store = opts.webAnalyticsCredentialStore
    const candidates = store?.sourceCandidates?.(project.id) ?? store?.list(project.id) ?? []
    for (const connection of candidates) addKnown(connection.provider, rowKey(connection.targetKey))
    const storedKeys = app.db.selectDistinct({ provider: webAnalyticsDailyTotals.provider, targetKey: webAnalyticsDailyTotals.targetKey })
      .from(webAnalyticsDailyTotals).where(eq(webAnalyticsDailyTotals.projectId, project.id)).all()
    for (const row of storedKeys) addKnown(row.provider, row.targetKey)

    let providerId = query.provider
    if (!providerId) {
      const candidates = [...known.keys()].sort()
      if (candidates.length === 0) throw missingConnection(project, undefined, targetKey)
      if (candidates.length > 1) {
        throw validationError(`Project "${project.name}" has more than one web analytics provider (${candidates.join(', ')}). Pass provider.`, { providers: candidates })
      }
      providerId = candidates[0]!
    }
    const provider = requireProvider(providerId)
    const displayName = provider.descriptor.displayName
    const keys = known.get(provider.descriptor.id) ?? new Set<string>()

    // Which connection's rows answer: the Property's own connection, else the
    // project-wide connection's rows that the plan's URL matchers attribute
    // to the Property. Without targetKey: the project-wide connection, or the
    // only one there is.
    let readKey: string
    let attribution: WebAnalyticsAttribution = WebAnalyticsAttributions.connection
    let targets: PlanTarget[] = []
    if (targetKey !== undefined && keys.has(targetKey)) {
      readKey = targetKey
    } else if (targetKey !== undefined) {
      targets = planTargets(app.db, project.id)
      if (!targets.some(target => target.stableKey === targetKey)) throw unknownProperty(targetKey)
      if (!keys.has('')) throw missingConnection(project, provider.descriptor.id, targetKey, targets)
      readKey = ''
      attribution = WebAnalyticsAttributions['url-matchers']
    } else if (keys.has('') || keys.size === 0) {
      readKey = ''
    } else if (keys.size === 1) {
      readKey = [...keys][0]!
    } else {
      const choices = [...keys].sort()
      throw validationError(`Project "${project.name}" has one ${displayName} connection per Property (${choices.join(', ')}). Pass targetKey.`, { targetKeys: choices })
    }
    const byUrl = attribution === WebAnalyticsAttributions['url-matchers']

    // Checks the window token and both dates; the bounds themselves are set below.
    const range = resolveDateRange({ window: query.window ?? WEB_ANALYTICS_DEFAULT_WINDOW, startDate: query.startDate, endDate: query.endDate }, WEB_ANALYTICS_WINDOWS)
    let limit = DEFAULT_LANDING_PAGE_LIMIT
    if (query.limit !== undefined && query.limit !== '') {
      const parsedLimit = parseDecimalInteger(query.limit)
      if (parsedLimit === null || parsedLimit < 1 || parsedLimit > MAX_LANDING_PAGE_LIMIT) {
        throw validationError(`limit must be a whole number from 1 to ${MAX_LANDING_PAGE_LIMIT}.`, { field: 'limit', value: query.limit })
      }
      limit = parsedLimit
    }

    const stored = store?.get(project.id, provider.descriptor.id, readKey || undefined)
    if (stored) checkSource(provider, stored)
    // Removing or moving YAML entries can orphan days from several accounts.
    // A normal disconnect removes the days too and still reads as empty.
    else if (storedKeys.some(row => row.provider === provider.descriptor.id && row.targetKey === readKey)) throw sourceConflict()
    const readScope = (table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals) =>
      stored ? revisionScope(table, stored) : sql`0`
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
          .from(webAnalyticsDailyTotals).where(readScope(webAnalyticsDailyTotals)).get()?.date ?? null
    const span = firstDay !== null && firstDay <= lastDay ? inclusiveDayCount(firstDay, lastDay) ?? 0 : 0
    if (span > MAX_READ_DAYS) throw validationError(`Choose a range of at most ${MAX_READ_DAYS} days.`, { days: span })
    const listed = firstDay === null ? [] : calendarDateRange(firstDay, lastDay, MAX_READ_DAYS)

    const scope = (table: typeof webAnalyticsAiReferrals | typeof webAnalyticsDailyTotals) => and(
      readScope(table),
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
      host: webAnalyticsAiReferrals.host,
      landingPage: webAnalyticsAiReferrals.landingPage,
      count: webAnalyticsAiReferrals.count,
    }).from(webAnalyticsAiReferrals).where(scope(webAnalyticsAiReferrals)).all()

    const totalByDate = new Map(totals.map(day => [day.date, day.count] as const))
    // A day counts toward every figure only when its AI sources were all counted.
    const completeDates = new Set(totals.filter(day => day.aiComplete).map(day => day.date))

    // With url-matchers, each page resolves once against the plan's Properties.
    const pageOwner = new Map<string, 'property' | 'other' | 'unknown'>()
    const ownerOf = (host: string, landingPage: string): 'property' | 'other' | 'unknown' => {
      if (!host || isSentinelPage(landingPage)) return 'unknown'
      const url = `https://${host}${landingPage}`
      let owner = pageOwner.get(url)
      if (owner === undefined) {
        const match = resolveMeasurementTarget(url, targets)
        owner = match?.status === 'matched'
          ? (match.targetKey === targetKey ? 'property' : 'other')
          : match?.status === 'ambiguous' && match.candidates.some(candidate => candidate.targetKey === targetKey) ? 'unknown' : 'other'
        pageOwner.set(url, owner)
      }
      return owner
    }

    let unattributed = 0
    const aiByDate = new Map<string, number>()
    const engineByDate = new Map<string, Record<string, number>>()
    const engineTotals = new Map<AiReferralEngine, number>()
    const sourceTotals = new Map<string, { signal: WebAnalyticsSignal; source: string; engine: AiReferralEngine; count: number }>()
    const pageTotals = new Map<string, { host: string; landingPage: string; count: number; engines: Map<AiReferralEngine, number> }>()
    for (const row of rows) {
      // A row on a day without a total, or on a day whose AI sources were not
      // all counted, would mix a lower bound into the figures: never count it.
      if (!completeDates.has(row.date)) continue
      if (byUrl) {
        const owner = ownerOf(row.host, row.landingPage)
        if (owner === 'unknown') unattributed += row.count
        if (owner !== 'property') continue
      }
      aiByDate.set(row.date, (aiByDate.get(row.date) ?? 0) + row.count)
      const dayEngines = engineByDate.get(row.date) ?? {}
      dayEngines[row.engine] = (dayEngines[row.engine] ?? 0) + row.count
      engineByDate.set(row.date, dayEngines)
      engineTotals.set(row.engine, (engineTotals.get(row.engine) ?? 0) + row.count)
      const sourceKey = JSON.stringify([row.signal, row.source, row.engine])
      const source = sourceTotals.get(sourceKey) ?? { signal: row.signal, source: row.source, engine: row.engine, count: 0 }
      source.count += row.count
      sourceTotals.set(sourceKey, source)
      // The host is part of the page: one path on two sites is two pages.
      const pageKey = JSON.stringify([row.host, row.landingPage])
      const page = pageTotals.get(pageKey) ?? { host: row.host, landingPage: row.landingPage, count: 0, engines: new Map<AiReferralEngine, number>() }
      page.count += row.count
      page.engines.set(row.engine, (page.engines.get(row.engine) ?? 0) + row.count)
      pageTotals.set(pageKey, page)
    }

    const measuredDates = listed.filter(date => completeDates.has(date))
    const incompleteDays = listed.filter(date => totalByDate.has(date) && !completeDates.has(date)).length
    const aiReferrals = measuredDates.reduce((sum, date) => sum + (aiByDate.get(date) ?? 0), 0)
    // The provider's site total covers every Property, so a URL-attributed read reports none.
    const siteTotal = !byUrl && measuredDates.length > 0 ? measuredDates.reduce((sum, date) => sum + (totalByDate.get(date) ?? 0), 0) : null
    const aiShare = siteTotal === null ? null : shareOf(aiReferrals, siteTotal)

    const engines = [...engineTotals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const engineShares = breakdownShares(engines.map(([, count]) => count))
    const pages = [...pageTotals.values()].sort((a, b) => b.count - a.count || a.landingPage.localeCompare(b.landingPage) || a.host.localeCompare(b.host))
    const pageShares = breakdownShares(pages.map(page => page.count))

    return {
      provider: provider.descriptor.id,
      targetKey: byUrl ? targetKey! : readKey || null,
      attribution,
      unattributedAiReferrals: byUrl ? unattributed : null,
      displayName,
      countUnit: provider.descriptor.countUnit,
      range: { startDate: listed[0] ?? null, endDate: lastDay, window: range.window },
      lastSyncedAt: stored ? lastCompletedSync(stored)?.finishedAt ?? null : null,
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
          siteTotal: measured && !byUrl ? totalByDate.get(date) ?? 0 : null,
          byEngine: complete ? engineByDate.get(date) ?? {} : {},
        }
      }),
      landingPages: pages.slice(0, limit).map((page, index) => ({
        host: page.host || null,
        landingPage: page.landingPage,
        count: page.count,
        share: roundRatio(pageShares[index] ?? 0, RatioUnits.fraction),
        engines: [...page.engines.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([engine, count]) => ({ engine, count })),
      })),
      landingPagesTotal: pages.length,
    }
  })
}

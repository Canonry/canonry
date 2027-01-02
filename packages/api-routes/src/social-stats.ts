import crypto from 'node:crypto'
import { and, asc, count, desc, eq, gte, inArray, lt, lte, max, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { runs, socialPostReadings, socialPosts, type DatabaseClient } from '@canonry/canonry-db'
import {
  AppError,
  FeatureNames,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RunKinds,
  RunStatuses,
  RunTriggers,
  SOCIAL_STATS_FIRST_SYNC_DAYS,
  SOCIAL_STATS_MAX_SYNC_DAYS,
  SOCIAL_STATS_SYNC_DAYS,
  classifyOutcomeError,
  conflict,
  describeError,
  integrationNotConnected,
  providerError,
  quotaExceeded,
  runCancelled,
  shiftIsoCalendarDate,
  shellQuote,
  socialPlatformLabel,
  socialPlatformSchema,
  socialStatsConnectRequestSchema,
  socialStatsPostsQuerySchema,
  socialStatsSyncRequestSchema,
  validationError,
  type RunTrigger,
  type SocialPlatform,
  type SocialPostReading,
  type SocialStatsConnectResponse,
  type SocialStatsConnectionDto,
  type SocialStatsDisconnectResponse,
  type SocialStatsPostsResponse,
  type SocialStatsStatusResponse,
  type SocialStatsSyncResponse,
  type SocialStatsSyncResult,
  type SocialStatsSyncSummary,
} from '@canonry/canonry-contracts'
import {
  SOCIAL_STATS_PROVIDERS,
  SocialStatsError,
  fetchSocialPosts,
  findSocialStatsProvider,
  verifySocialStatsConnection,
  type SocialPost,
  type SocialStatsOptions,
  type SocialStatsProvider,
} from '@canonry/canonry-integration-social-stats'
import { connectionRoute } from './connection-telemetry.js'
import { startRouteOutcome } from './feature-outcome.js'
import { resolveProject, syncRunTrigger, writeAuditLog, type ScheduledSyncClaim } from './helpers.js'
import { activeMeasurementPlan } from './measurement-overview.js'

/** One connected account, as the host stores it in config.yaml. One per project, platform and account id. */
export interface SocialStatsStoredConnection {
  projectId: string
  /** Descriptive only, never used for lookup. */
  projectName: string
  platform: SocialPlatform
  accountId: string
  accountName: string
  /** The Property of an Advanced portfolio the account belongs to. */
  targetKey?: string
  credentials: Record<string, string>
  /** Kept when the same account is connected again with a new key. */
  connectedAt: string
  updatedAt: string
}

/** Private credential storage outside SQLite. A platform whose keys expire saves a renewed one with `upsert`. */
export interface SocialStatsCredentialStore {
  list(projectId: string): SocialStatsStoredConnection[]
  /** Never throws, unlike the other members, which refuse a config file that cannot be read. */
  hasConnection(projectId: string): boolean
  upsert(connection: SocialStatsStoredConnection): void
  delete(projectId: string, platform: SocialPlatform, accountId: string): boolean
}

export interface SocialStatsRoutesOptions {
  socialStatsCredentialStore?: SocialStatsCredentialStore
  /** HTTP for platform calls, and the retry wait. Defaults to `fetch` and real timers. */
  socialStatsTransport?: Pick<SocialStatsOptions, 'fetchImpl' | 'sleep'>
  claimScheduledSync?: ScheduledSyncClaim
  /** Recheck the claimed schedule before a later account starts. */
  canContinueScheduledSync?: () => boolean
  now?: () => Date
}

const DAY_MS = 86_400_000
const METRICS = {
  views: socialPostReadings.views,
  viewers: socialPostReadings.viewers,
  clicks: socialPostReadings.clicks,
  reactions: socialPostReadings.reactions,
  comments: socialPostReadings.comments,
  shares: socialPostReadings.shares,
}

/** Zod issues without the values that failed: a connect body carries secrets. */
function issuesWithoutValues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): Array<{ path: string; message: string }> {
  return issues.map(issue => ({ path: issue.path.map(String).join('.'), message: issue.message }))
}

/** Names the fields that are wrong in the message too, because a terminal prints only that. */
function invalidRequest(message: string, error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): AppError {
  const issues = issuesWithoutValues(error.issues)
  return validationError(`${message} ${issues.map(issue => issue.path ? `${issue.path}: ${issue.message}.` : `${issue.message}.`).join(' ')}`, { issues })
}

/** An account's sync-run `sourceId` and audit entity. */
function accountSourceId(platform: SocialPlatform, accountId: string): string {
  return `${platform}:${accountId}`
}

function accountScope(projectId: string, platform: SocialPlatform, accountId: string) {
  return and(eq(socialPosts.projectId, projectId), eq(socialPosts.platform, platform), eq(socialPosts.accountId, accountId))
}

/**
 * How far back a sync reads. Without a request: a year for an account with no
 * stored post, then 90 days, and further when the newest stored post is older,
 * so posts published while nothing synced are still found.
 */
export function socialStatsSince(now: Date, requestedDays: number | undefined, newestPublishedAt: string | null): string {
  const daysAgo = (days: number) => now.getTime() - days * DAY_MS
  if (requestedDays !== undefined) return new Date(daysAgo(requestedDays)).toISOString()
  if (newestPublishedAt === null) return new Date(daysAgo(SOCIAL_STATS_FIRST_SYNC_DAYS)).toISOString()
  const start = Math.min(daysAgo(SOCIAL_STATS_SYNC_DAYS), Date.parse(newestPublishedAt))
  return new Date(Math.max(start, daysAgo(SOCIAL_STATS_MAX_SYNC_DAYS))).toISOString()
}

/** The Canonry error for a failed read. A refused key is the account's, never the caller's session, so it is never a 401. */
function platformFailure(platform: SocialPlatform, err: unknown, context: string): AppError {
  if (err instanceof AppError) return err
  if (err instanceof SocialStatsError) {
    const upstream = { platform, ...(err.status === undefined ? {} : { upstreamStatus: err.status }) }
    switch (err.kind) {
      case 'reconnect':
      case 'permission': {
        const remediation = err.kind === 'reconnect'
          ? 'Connect the account again with a new key.'
          : 'Give the key the missing permission, then connect the account again.'
        return validationError(`${context}: ${err.message} ${remediation}`, { reason: `social-stats-${err.kind}`, ...upstream, remediation })
      }
      case 'rate-limited':
        return quotaExceeded(`${socialPlatformLabel(platform)} (rate limited)`, upstream)
      case 'unavailable':
      case 'rejected':
        return providerError(`${context}: ${err.message}`, upstream)
    }
  }
  return providerError(`${context}: ${describeError(err)}`, { platform })
}

/** A sync that lost the right to write: its run was cancelled, or its account was disconnected. */
class SyncStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'disconnected') {
    super(reason)
    this.name = 'SyncStopped'
  }
}

/**
 * Store one read of an account's posts: each post, and its totals as the reading
 * of that UTC day. `readAt` is when the read began, so a slow sync never puts its
 * older numbers over those of one that began later. A number the platform left
 * out keeps the one it gave earlier that day. Returns the posts not stored before.
 */
function storePosts(tx: Pick<DatabaseClient, 'select' | 'insert' | 'update'>, account: Pick<SocialStatsStoredConnection, 'projectId' | 'platform' | 'accountId'>, posts: readonly SocialPost[], readAt: string): number {
  let newPosts = 0
  for (const { postId, metrics, ...content } of posts) {
    const key = { projectId: account.projectId, platform: account.platform, accountId: account.accountId, postId }
    const stored = tx.select({ id: socialPosts.id, updatedAt: socialPosts.updatedAt }).from(socialPosts)
      .where(and(accountScope(key.projectId, key.platform, key.accountId), eq(socialPosts.postId, postId))).get()
    const id = stored?.id ?? crypto.randomUUID()
    if (!stored) {
      tx.insert(socialPosts).values({ id, ...key, ...content, createdAt: readAt, updatedAt: readAt }).run()
      newPosts += 1
    } else if (stored.updatedAt <= readAt) {
      tx.update(socialPosts).set({ ...content, updatedAt: readAt }).where(eq(socialPosts.id, id)).run()
    }
    tx.insert(socialPostReadings).values({ socialPostId: id, date: readAt.slice(0, 10), readAt, ...metrics })
      .onConflictDoUpdate({
        target: [socialPostReadings.socialPostId, socialPostReadings.date],
        set: {
          readAt,
          views: sql`COALESCE(excluded.views, ${socialPostReadings.views})`,
          viewers: sql`COALESCE(excluded.viewers, ${socialPostReadings.viewers})`,
          clicks: sql`COALESCE(excluded.clicks, ${socialPostReadings.clicks})`,
          reactions: sql`COALESCE(excluded.reactions, ${socialPostReadings.reactions})`,
          comments: sql`COALESCE(excluded.comments, ${socialPostReadings.comments})`,
          shares: sql`COALESCE(excluded.shares, ${socialPostReadings.shares})`,
        },
        setWhere: lte(socialPostReadings.readAt, readAt),
      })
      .run()
  }
  return newPosts
}

export async function socialStatsRoutes(app: FastifyInstance, opts: SocialStatsRoutesOptions) {
  const now = () => opts.now?.() ?? new Date()
  const transport = (): SocialStatsOptions => ({ ...opts.socialStatsTransport })

  function requireProvider(platform: SocialPlatform): SocialStatsProvider {
    const provider = findSocialStatsProvider(platform)
    if (!provider) {
      const available = SOCIAL_STATS_PROVIDERS.map(entry => entry.platform)
      throw validationError(`Canonry cannot read ${socialPlatformLabel(platform)} posts yet. Available: ${available.join(', ')}.`, { platform, available })
    }
    return provider
  }

  function requireStore(): SocialStatsCredentialStore {
    if (!opts.socialStatsCredentialStore) throw validationError('Social account storage is not configured for this deployment.')
    return opts.socialStatsCredentialStore
  }

  /** Refuses secrets the platform does not take, so a misspelled one is not saved and ignored. */
  function requireCredentials(provider: SocialStatsProvider, credentials: Record<string, string>) {
    const known = provider.credentials.map(field => field.key)
    const unknown = Object.keys(credentials).filter(key => !known.includes(key))
    const missing = provider.credentials.filter(field => field.required && !credentials[field.key]?.trim()).map(field => field.key)
    if (unknown.length > 0 || missing.length > 0) {
      throw validationError(`A ${socialPlatformLabel(provider.platform)} connection takes these credentials: ${provider.credentials.map(field => field.required ? field.key : `${field.key} (optional)`).join(', ')}.`, { missing, unknown })
    }
  }

  function requireProperty(projectId: string, targetKey: string | undefined) {
    if (targetKey === undefined) return
    if (!activeMeasurementPlan(app.db, projectId)?.plan.targets.some(target => target.stableKey === targetKey)) {
      throw validationError('Select a Property from the current measurement plan.', { reason: 'unknown-target', targetKey })
    }
  }

  function notConnected(projectName: string) {
    if (!opts.socialStatsCredentialStore) {
      const remediation = 'Ask the operator to enable social account storage.'
      return integrationNotConnected(`Social account storage is not configured for this deployment. ${remediation}`, {
        reason: 'credential-storage-unavailable', integration: 'social-stats', remediation,
      })
    }
    const remediation = `Run \`canonry social-stats connect ${shellQuote(projectName)} --platform facebook --account-id <id> --credentials-file <path>\`.`
    return integrationNotConnected(`No matching social account is connected to project "${projectName}". ${remediation}`, {
      reason: 'integration-not-connected', integration: 'social-stats', remediation,
    })
  }

  function connectionDto(stored: SocialStatsStoredConnection): SocialStatsConnectionDto {
    const lastSync = app.db.select({ runId: runs.id, status: runs.status, startedAt: runs.startedAt, finishedAt: runs.finishedAt, error: runs.error })
      .from(runs)
      .where(and(eq(runs.projectId, stored.projectId), eq(runs.kind, RunKinds['social-stats-sync']), eq(runs.sourceId, accountSourceId(stored.platform, stored.accountId))))
      .orderBy(desc(runs.createdAt), desc(sql`${runs}.rowid`))
      .limit(1)
      .get()
    const kept = app.db.select({ posts: count(), lastReadAt: max(socialPosts.updatedAt) })
      .from(socialPosts).where(accountScope(stored.projectId, stored.platform, stored.accountId)).get()
    return {
      platform: stored.platform,
      accountId: stored.accountId,
      accountName: stored.accountName,
      targetKey: stored.targetKey ?? null,
      connectedAt: stored.connectedAt,
      updatedAt: stored.updatedAt,
      lastSync: lastSync ?? null,
      lastReadAt: kept?.lastReadAt ?? null,
      posts: kept?.posts ?? 0,
    }
  }

  // POST /projects/:name/social-stats/connect
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/social-stats/connect', connectionRoute(app, () => ({ integration: 'social_stats', action: 'connect' }), async (request, _reply, attempt): Promise<SocialStatsConnectResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = socialStatsConnectRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw invalidRequest('A connect request needs "platform", "accountId" and a "credentials" object (and an optional Property "targetKey").', parsed.error)
    }
    const { platform, accountId, targetKey, credentials } = parsed.data
    const store = requireStore()
    const provider = requireProvider(platform)
    requireCredentials(provider, credentials)
    requireProperty(project.id, targetKey)

    // Prove the credentials before anything is written.
    let accountName: string
    try {
      accountName = (await verifySocialStatsConnection(provider, { accountId, credentials }, transport())).name
    } catch (err) {
      attempt.failed(err)
      throw platformFailure(platform, err, `Could not connect the ${socialPlatformLabel(platform)} account`)
    }
    // The check yields, so the project or its plan can have changed.
    if (resolveProject(app.db, project.name).id !== project.id) {
      throw validationError('The project changed while the account was checked. Check the project and retry.', { reason: 'project-changed' })
    }
    requireProperty(project.id, targetKey)

    const existing = store.list(project.id).find(entry => entry.platform === platform && entry.accountId === accountId)
    if (existing) attempt.update({ action: 'reauth' })
    const at = now().toISOString()
    const stored: SocialStatsStoredConnection = {
      projectId: project.id,
      projectName: project.name,
      platform,
      accountId,
      accountName,
      ...(targetKey === undefined ? {} : { targetKey }),
      credentials,
      connectedAt: existing?.connectedAt ?? at,
      updatedAt: at,
    }
    store.upsert(stored)
    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: existing ? 'social-stats.reconnected' : 'social-stats.connected',
      entityType: 'social_stats_connection',
      entityId: accountSourceId(platform, accountId),
    })
    return { connection: connectionDto(stored) }
  }))

  // DELETE /projects/:name/social-stats/connections/:platform/:accountId
  // Stored posts stay: the platform gives no past numbers back.
  app.delete<{ Params: { name: string; platform: string; accountId: string } }>('/projects/:name/social-stats/connections/:platform/:accountId', connectionRoute(app, () => ({ integration: 'social_stats', action: 'disconnect' }), async (request, _reply, attempt): Promise<SocialStatsDisconnectResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const { accountId } = request.params
    const platform = socialPlatformSchema.safeParse(request.params.platform)
    if (!platform.success) throw validationError('Unknown social platform.', { available: SOCIAL_STATS_PROVIDERS.map(entry => entry.platform) })
    const disconnected = opts.socialStatsCredentialStore?.delete(project.id, platform.data, accountId) ?? false
    if (disconnected) {
      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'social-stats.disconnected',
        entityType: 'social_stats_connection',
        entityId: accountSourceId(platform.data, accountId),
      })
    } else {
      attempt.cancelled(OutcomeReasonCodes.NOT_CONNECTED)
    }
    return { platform: platform.data, accountId, disconnected }
  }))

  // GET /projects/:name/social-stats/status
  app.get<{ Params: { name: string } }>('/projects/:name/social-stats/status', async (request): Promise<SocialStatsStatusResponse> => {
    const project = resolveProject(app.db, request.params.name)
    return { connections: (opts.socialStatsCredentialStore?.list(project.id) ?? []).map(connectionDto) }
  })

  async function syncAccount(stored: SocialStatsStoredConnection, requestedDays: number | undefined, trigger: RunTrigger): Promise<SocialStatsSyncResult> {
    const { projectId, platform, accountId } = stored
    const provider = requireProvider(platform)
    const newest = app.db.select({ publishedAt: max(socialPosts.publishedAt) }).from(socialPosts).where(accountScope(projectId, platform, accountId)).get()
    const since = socialStatsSince(now(), requestedDays, newest?.publishedAt ?? null)
    const outcome = startRouteOutcome(app, FeatureNames.social_stats, 'sync')
    const runId = crypto.randomUUID()
    const startedAt = now().toISOString()
    app.db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['social-stats-sync'],
      status: RunStatuses.running,
      trigger,
      sourceId: accountSourceId(platform, accountId),
      startedAt,
      createdAt: startedAt,
    }).run()
    const stillRunning = and(eq(runs.id, runId), eq(runs.status, RunStatuses.running))
    try {
      const posts = await fetchSocialPosts(provider, { accountId, credentials: stored.credentials }, since, transport())
      // Nothing yields from here to the commit.
      const current = opts.socialStatsCredentialStore?.list(projectId).find(entry => entry.platform === platform && entry.accountId === accountId)
      if (current?.connectedAt !== stored.connectedAt) throw new SyncStopped('disconnected')
      const newPosts = app.db.transaction((tx) => {
        const added = storePosts(tx, stored, posts, startedAt)
        const summary: SocialStatsSyncSummary = { type: 'social-stats', platform, accountId, since, posts: posts.length, newPosts: added }
        const completed = tx.update(runs).set({ status: RunStatuses.completed, finishedAt: now().toISOString(), syncSummary: summary }).where(stillRunning).run()
        // Rolls the posts back too.
        if (completed.changes !== 1) throw new SyncStopped('cancelled')
        return added
      })
      app.log.info({ projectId, runId, platform, posts: posts.length, newPosts }, 'social-stats.sync.complete')
      outcome.report(posts.length === 0
        ? { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA, counts: { rows: 0 } }
        : { status: OutcomeStatuses.succeeded, counts: { rows: posts.length } })
      return { platform, accountId, targetKey: stored.targetKey ?? null, runId, since, posts: posts.length, newPosts, readAt: startedAt }
    } catch (err) {
      const finishedAt = now().toISOString()
      if (err instanceof SyncStopped) {
        const message = err.reason === 'disconnected'
          ? 'The account was disconnected during the sync, so it stored nothing.'
          : 'The sync was cancelled, so it stored nothing.'
        app.db.update(runs).set({ status: RunStatuses.cancelled, finishedAt, error: message }).where(stillRunning).run()
        outcome.report({ status: OutcomeStatuses.cancelled, reasonCode: err.reason === 'disconnected' ? OutcomeReasonCodes.NOT_CONNECTED : OutcomeReasonCodes.CANCELLED_BY_USER })
        throw runCancelled(runId, message, { reason: err.reason })
      }
      const error = platformFailure(platform, err, `${socialPlatformLabel(platform)} sync failed`)
      app.log.warn({ projectId, runId, platform, error: error.message }, 'social-stats.sync.failed')
      app.db.update(runs).set({ status: RunStatuses.failed, finishedAt, error: error.message }).where(stillRunning).run()
      outcome.report({ status: OutcomeStatuses.failed, ...classifyOutcomeError(err) })
      throw new AppError(error.code, error.message, error.statusCode, { ...error.details, runId })
    }
  }

  // POST /projects/:name/social-stats/sync
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/social-stats/sync', async (request): Promise<SocialStatsSyncResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = socialStatsSyncRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw invalidRequest(`A sync request takes an optional "platform", "accountId" and whole number of "days" from 1 to ${SOCIAL_STATS_MAX_SYNC_DAYS}.`, parsed.error)
    }
    const { platform, accountId, days } = parsed.data
    const selected = (opts.socialStatsCredentialStore?.list(project.id) ?? [])
      .filter(entry => (platform === undefined || entry.platform === platform) && (accountId === undefined || entry.accountId === accountId))
    if (selected.length === 0) throw notConnected(project.name)

    // One scheduled claim covers the whole request, so every account's run records the same trigger.
    const trigger = syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['social-stats-sync'])
    const syncs: SocialStatsSyncResult[] = []
    let failure: AppError | undefined
    for (const [index, stored] of selected.entries()) {
      if (index > 0 && trigger === RunTriggers.scheduled && opts.canContinueScheduledSync?.() === false) {
        failure ??= conflict('Scheduled refresh is no longer current')
        break
      }
      try {
        syncs.push(await syncAccount(stored, days, trigger))
      } catch (err) {
        failure ??= err instanceof AppError ? err : providerError(describeError(err))
      }
    }
    if (failure) {
      throw new AppError(failure.code, failure.message, failure.statusCode, {
        ...failure.details,
        completed: syncs.map(sync => accountSourceId(sync.platform, sync.accountId)),
      })
    }
    return { syncs }
  })

  // GET /projects/:name/social-stats/posts
  app.get<{ Params: { name: string }; Querystring: Record<string, string> }>('/projects/:name/social-stats/posts', async (request): Promise<SocialStatsPostsResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = socialStatsPostsQuerySchema.safeParse(request.query)
    if (!parsed.success) throw invalidRequest('Invalid social posts query.', parsed.error)
    const query = parsed.data

    const filters = [eq(socialPosts.projectId, project.id)]
    if (query.platform) filters.push(eq(socialPosts.platform, query.platform))
    if (query.accountId) filters.push(eq(socialPosts.accountId, query.accountId))
    if (query.startDate) filters.push(gte(socialPosts.publishedAt, query.startDate))
    if (query.endDate) filters.push(lt(socialPosts.publishedAt, shiftIsoCalendarDate(query.endDate, 1)))
    if (query.targetKey !== undefined) {
      requireProperty(project.id, query.targetKey)
      const accounts = (opts.socialStatsCredentialStore?.list(project.id) ?? []).filter(entry => entry.targetKey === query.targetKey)
      if (accounts.length === 0) throw notConnected(project.name)
      filters.push(or(...accounts.map(account => accountScope(project.id, account.platform, account.accountId)))!)
    }
    const where = and(...filters)

    const total = app.db.select({ total: count() }).from(socialPosts).where(where).get()?.total ?? 0
    if (total === 0 && !opts.socialStatsCredentialStore?.hasConnection(project.id)) throw notConnected(project.name)
    const latest = { date: socialPostReadings.date, readAt: socialPostReadings.readAt, metrics: METRICS }
    const rows = app.db.select({
      id: socialPosts.id,
      platform: socialPosts.platform,
      accountId: socialPosts.accountId,
      postId: socialPosts.postId,
      publishedAt: socialPosts.publishedAt,
      url: socialPosts.url,
      text: socialPosts.text,
      ...latest,
    })
      .from(socialPosts)
      .innerJoin(socialPostReadings, and(
        eq(socialPostReadings.socialPostId, socialPosts.id),
        eq(socialPostReadings.date, sql`(SELECT MAX(newest.date) FROM social_post_readings newest WHERE newest.social_post_id = ${socialPosts.id})`),
      ))
      .where(where)
      .orderBy(desc(socialPosts.publishedAt), asc(socialPosts.postId))
      .limit(query.limit)
      .all()

    const history = new Map<string, SocialPostReading[]>()
    if (query.history && rows.length > 0) {
      const readings = app.db.select({ id: socialPostReadings.socialPostId, ...latest })
        .from(socialPostReadings)
        .where(inArray(socialPostReadings.socialPostId, rows.map(row => row.id)))
        .orderBy(asc(socialPostReadings.date))
        .all()
      for (const { id, ...reading } of readings) {
        const post = history.get(id)
        if (post) post.push(reading)
        else history.set(id, [reading])
      }
    }
    return {
      posts: rows.map(({ id, date, readAt, metrics, ...post }) => ({
        ...post,
        latest: { date, readAt, metrics },
        ...(query.history ? { readings: history.get(id) ?? [] } : {}),
      })),
      total,
    }
  })
}

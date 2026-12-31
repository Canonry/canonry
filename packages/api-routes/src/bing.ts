import crypto from 'node:crypto'
import { eq, and, desc, ne } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { bingQueryStats, bingUrlInspections, bingCoverageSnapshots, projects, runs } from '@canonry/canonry-db'
import { validationError, integrationNotConnected, notConnectedRefusal, runCancelled, shellQuote, notFound, RunKinds, RunStatuses, RunTriggers, describeError, parseDecimalInteger, percentOf, classifyOutcomeError, FeatureNames, OutcomeReasonCodes, OutcomeStatuses, OutcomeOperationKinds, OutcomePhases, buildOutcomeDiagnostics, type OutcomePhase } from '@canonry/canonry-contracts'
import { AppError, BingApps, bingAuthMethod, bingConnectRequestSchema, bingOwnAccessNeeded, bingProjectSiteUrl, bingSignInOutcome, bingSiteUrlSchema, forbidden, operationInProgress, batchItemErrorCode, batchItemRefusal, batchItemSent, BatchItemErrorCodes, type BatchItemErrorCode } from '@canonry/canonry-contracts'
import { requireInstanceAdministrator } from './auth.js'
import { madeByAnotherProject, ownsConnectionAlone, resolveProject, syncRunTrigger, writeAuditLog } from './helpers.js'
import type { ScheduledSyncClaim } from './helpers.js'
import { connectionRoute } from './connection-telemetry.js'
import { createVerifyCache, isInteractiveCaller, verifyCacheKey } from './connection-verify-cache.js'
import { startRouteOutcome } from './feature-outcome.js'
import {
  BingApiError,
  getSites,
  getUrlInfo,
  getCrawlIssues,
  submitUrl,
  submitUrlBatch,
  getUrlSubmissionQuota,
  isBlockingCrawlIssue,
  parseBingDate,
  BING_SUBMIT_URL_BATCH_LIMIT,
  BING_SUBMIT_URL_DAILY_LIMIT,
  type BingCredential,
  type BingGrant,
} from '@canonry/canonry-integration-bing'
import { bingDataRoutes } from './bing-data.js'
import { bingSignInRoutes, createPendingBingSignIns, type BingSignInHost } from './bing-sign-in.js'
import { changeSearchSite, claimSearchSite } from './search-site-change.js'

function bingLog(level: 'info' | 'warn' | 'error', action: string, ctx?: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), level, module: 'BingRoutes', action, ...ctx }
  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(JSON.stringify(entry) + '\n')
}

/**
 * The code for one URL Bing did not take, and for an inspection Bing refused.
 * A throttle and a failure on Bing's side (InternalError, UnknownError) may
 * pass on a retry whatever status they wore: Bing answers all three with a
 * 400, and `BingApiError` reads the real condition from Bing's own ErrorCode,
 * which the body carries even when its message does not name it.
 */
function bingItemErrorCode(err: unknown): BatchItemErrorCode {
  if (err instanceof BingApiError && (err.isThrottle || err.isServerFault)) return BatchItemErrorCodes.PROVIDER_ERROR
  return batchItemErrorCode(err)
}

/** Whether Bing may have acted on a call that failed: it got the call and did not turn it away first. */
function bingMayHaveActed(gotCall: boolean, isThrottle: boolean, sentByStatus: boolean): boolean {
  return gotCall && !isThrottle && sentByStatus
}

/**
 * Whether a URL Bing did not take may still have been taken (`sent`). A
 * throttle, Bing's 400 ThrottleHost or ThrottleUser or the client's own
 * cooldown, is turned away before Bing acts, so asking again cannot submit
 * the URL twice. `BingApiError` reads the throttle from Bing's ErrorCode even
 * when the message does not name it. An `AppError` is Canonry's own refusal of
 * the sign-in or the connection: Bing never got the URL.
 */
function bingItemSent(err: unknown): boolean {
  const bingError = err instanceof BingApiError ? err : null
  return bingMayHaveActed(bingError?.wasSent ?? !(err instanceof AppError), bingError?.isThrottle ?? false, batchItemSent(err))
}

// GetCrawlIssues cross-check — cache the list of URLs Bing has flagged with a
// blocking crawl issue (robots, HTTP errors, DNS, malware, noindex) per site
// for a short TTL so a bulk refresh of N URLs doesn't trigger N lookups.
const CRAWL_ISSUES_CACHE_TTL_MS = 60_000
const crawlIssuesCache = new Map<string, { blockedUrls: Set<string>; fetchedAt: number }>()

export function __resetBingCrawlIssuesCacheForTest(): void {
  crawlIssuesCache.clear()
}

async function loadBlockingCrawlIssues(
  credential: BingCredential,
  siteUrl: string,
  domain: string,
): Promise<Set<string>> {
  const now = Date.now()
  const cached = crawlIssuesCache.get(domain)
  if (cached && now - cached.fetchedAt < CRAWL_ISSUES_CACHE_TTL_MS) {
    return cached.blockedUrls
  }
  const issues = await getCrawlIssues(credential, siteUrl)
  const blockedUrls = new Set<string>()
  for (const issue of issues) {
    if (issue.Url && isBlockingCrawlIssue(issue.IssueType ?? null)) {
      blockedUrls.add(issue.Url)
    }
  }
  crawlIssuesCache.set(domain, { blockedUrls, fetchedAt: now })
  return blockedUrls
}

export interface BingConnectionRecord {
  domain: string
  /** A connection has this or `oauth`, never both: connecting one way drops the other. */
  apiKey?: string
  oauth?: BingGrant
  siteUrl?: string | null
  /**
   * The project that connected last. `null`/`undefined` on legacy rows written
   * before the column existed. While that project exists on this domain, the
   * connect routes refuse to overwrite the row for another project, and the
   * DELETE route refuses to remove it (`madeByAnotherProject`).
   */
  createdByProjectId?: string | null
  createdAt: string
  updatedAt: string
}

/** The project that a Bing call is made for. Projects with one domain share a connection. */
export interface BingProject {
  id: string
  name: string
  canonicalDomain: string
}

export interface BingConnectionStore {
  getSavedApiKey?: () => string | undefined
  getConnection: (domain: string) => BingConnectionRecord | undefined
  /** What the project's Bing calls are made with. A sign-in renews and saves itself. Absent: the connection's API key. */
  getCredential?: (project: BingProject) => BingCredential | undefined
  upsertConnection: (connection: BingConnectionRecord) => BingConnectionRecord
  updateConnection: (
    domain: string,
    patch: Partial<Omit<BingConnectionRecord, 'domain' | 'createdAt'>>,
  ) => BingConnectionRecord | undefined
  deleteConnection: (domain: string) => boolean
}

export interface BingRoutesOptions {
  claimScheduledSync?: ScheduledSyncClaim
  bingConnectionStore?: BingConnectionStore
  onInspectSitemapRequested?: (
    runId: string,
    projectId: string,
    opts?: { sitemapUrl?: string },
  ) => void
  /** Runs the full Bing data sync (`bing-sync`) for a queued run. */
  onSyncRequested?: (runId: string, projectId: string) => void
  /** Lets people sign in to Bing. Absent: only an API key connects. */
  bingSignIn?: BingSignInHost
  /** Signs the state of a sign-in. Google's sign-ins use the same secret; the state names the provider. */
  oauthStateSecret?: string
  /** Where the API is mounted. Defaults to `/api/v1`. */
  routePrefix?: string
}

export async function bingRoutes(app: FastifyInstance, opts: BingRoutesOptions) {
  // Sites a key listed recently. An API client re-sending the same connect
  // gets them without another call to Bing; the CLI and dashboard always ask.
  const keyChecks = createVerifyCache<Awaited<ReturnType<typeof getSites>>>()
  const pendingSignIns = createPendingBingSignIns()

  function requireSharedConnectionAuthority(
    request: FastifyRequest, project: { id: string; canonicalDomain: string }, connection?: BingConnectionRecord,
  ) {
    if (!ownsConnectionAlone(app.db, project, connection)) requireInstanceAdministrator(request)
  }

  function requireConnectionStore(): BingConnectionStore {
    if (opts.bingConnectionStore) return opts.bingConnectionStore
    throw validationError('Bing connection storage is not configured for this deployment')
  }

  function requireConnection(store: BingConnectionStore, domain: string): BingConnectionRecord {
    const conn = store.getConnection(domain)
    if (!conn) {
      // Keyed by domain, so the project name is not known here.
      throw notConnectedRefusal(integrationNotConnected, 'No Bing connection found for this domain.', 'bing')
    }
    return conn
  }

  /** No site chosen for the connection; keyed by domain, so the project name is not known here. */
  function bingSiteNotSet() {
    const remediation = "Pick the site in the project's Bing section and choose Set Site. From the CLI: `canonry bing sites <project>` lists them, then `canonry bing set-site <project> <url>`."
    return validationError(`No Bing site configured. ${remediation}`, { reason: 'bing-site-not-set', remediation })
  }

  /** What the project's Bing calls are made with. The Bing client refuses an empty one. */
  function requireCredential(project: BingProject): BingCredential {
    const store = requireConnectionStore()
    const { apiKey } = requireConnection(store, project.canonicalDomain)
    return store.getCredential?.(project) ?? apiKey ?? ''
  }

  /** The project's Bing credential and selected site; every route that calls Bing for a site goes through here. */
  function requireSite(project: BingProject): { credential: BingCredential; siteUrl: string } {
    const conn = requireConnection(requireConnectionStore(), project.canonicalDomain)
    if (!conn.siteUrl) throw bingSiteNotSet()
    return { credential: requireCredential(project), siteUrl: conn.siteUrl }
  }

  /** The site of a connection that may also submit to Bing, which Canonry's own read-only app may not. */
  function requireWritableSite(project: BingProject, action: string) {
    const connection = requireConnection(requireConnectionStore(), project.canonicalDomain)
    if (connection.oauth?.app === BingApps.canonry) throw bingOwnAccessNeeded(action, project.name)
    return requireSite(project)
  }

  await bingDataRoutes(app, {
    claimScheduledSync: opts.claimScheduledSync,
    onSyncRequested: opts.onSyncRequested,
    requireCredential,
    requireSite,
    requireWritableSite,
  })

  await bingSignInRoutes(app, {
    host: opts.bingSignIn,
    stateSecret: opts.oauthStateSecret,
    routePrefix: opts.routePrefix,
    pending: pendingSignIns,
    requireConnectionStore,
    requireSharedConnectionAuthority,
    onConnected: (domain) => { crawlIssuesCache.delete(domain) },
  })

  // POST /projects/:name/bing/connect
  app.post<{
    Params: { name: string }
    Body: unknown
  }>('/projects/:name/bing/connect', connectionRoute(app, () => ({ integration: 'bing', action: 'connect' }), async (request, _reply, attempt) => {
    const input = bingConnectRequestSchema.safeParse(request.body)
    if (!input.success) throw validationError('Supply either apiKey or useSavedKey: true.')
    if ('useSavedKey' in input.data) requireInstanceAdministrator(request)
    const store = requireConnectionStore()
    const apiKey = 'apiKey' in input.data ? input.data.apiKey : store.getSavedApiKey?.()
    if (!apiKey) throw validationError('Save a Bing Webmaster Tools API key in Canonry Settings before connecting this project.')

    const project = resolveProject(app.db, request.params.name)

    // Verify the API key by listing sites
    requireSharedConnectionAuthority(request, project, store.getConnection(project.canonicalDomain))
    const keyCheck = verifyCacheKey('bing-key', apiKey)
    let sites = isInteractiveCaller() ? undefined : keyChecks.get(keyCheck)
    if (!sites) {
      try {
        sites = await getSites(apiKey)
        keyChecks.set(keyCheck, sites)
        bingLog('info', 'connect.verify-key', { domain: project.canonicalDomain, siteCount: sites.length })
      } catch (e) {
        const msg = 'useSavedKey' in input.data
          ? 'Check the Bing key saved in Canonry Settings and its access in Bing Webmaster Tools.'
          : describeError(e)
        bingLog('error', 'connect.verify-key-failed', { domain: project.canonicalDomain, error: msg })
        attempt.failed(e)
        throw validationError(`Failed to verify Bing API key: ${msg}`)
      }
    }
    const availableSites = sites.map((s) => ({ url: s.Url, verified: s.IsVerified ?? false }))

    // Verification yields to the provider. Bind the write to the same project
    // and recheck for a sibling that began sharing this connection meanwhile.
    const current = resolveProject(app.db, request.params.name)
    if (current.id !== project.id || current.canonicalDomain !== project.canonicalDomain) {
      throw operationInProgress('The project changed during Bing verification. Retry the connection.')
    }
    const now = new Date().toISOString()
    const existing = store.getConnection(project.canonicalDomain)
    requireSharedConnectionAuthority(request, current, existing)
    if (existing) attempt.update({ action: 'reauth' })

    // Cross-project takeover defense: refuse to overwrite a connection owned
    // by a different project. Rows without an owner are claimable, such as a
    // legacy row or one whose project is gone; the first connect to land on
    // them sets the owner and locks future writes.
    if (madeByAnotherProject(app.db, project, existing)) {
      attempt.failed(undefined, 'ALREADY_CONNECTED')
      throw validationError(
        `This domain already has a Bing connection owned by another project. Disconnect it from that project first before re-connecting from "${project.name}".`,
      )
    }

    // The key is the newer choice, also when it is the stored one: a sign-in that started before it must not replace it.
    pendingSignIns.revoke(project.canonicalDomain, 'bing')

    // A repeat of the stored key changes nothing: no rewrite, no audit entry.
    if (existing?.apiKey === apiKey && existing.createdByProjectId === project.id) {
      return { connected: true, domain: project.canonicalDomain, siteUrl: existing.siteUrl ?? null, availableSites }
    }

    store.upsertConnection({
      domain: project.canonicalDomain,
      apiKey,
      siteUrl: existing?.siteUrl ?? null,
      createdByProjectId: project.id,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })

    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: 'bing.connected',
      entityType: 'bing_connection',
      entityId: project.canonicalDomain,
    })

    return {
      connected: true,
      domain: project.canonicalDomain,
      siteUrl: existing?.siteUrl ?? null,
      availableSites,
    }
  }))

  // DELETE /projects/:name/bing/disconnect
  app.delete<{ Params: { name: string } }>('/projects/:name/bing/disconnect', connectionRoute(app, () => ({ integration: 'bing', action: 'disconnect' }), async (request, reply, attempt) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)

    // Cross-project takeover defense: only the owning project may disconnect,
    // or any project when the row has no owner or its owner is gone.
    const existing = store.getConnection(project.canonicalDomain)
    if (!existing) {
      attempt.failed(undefined, 'NOT_CONNECTED')
      throw notFound('Bing connection', project.canonicalDomain)
    }
    if (madeByAnotherProject(app.db, project, existing)) {
      throw validationError(
        `This Bing connection is owned by a different project. Disconnect from the owning project instead.`,
      )
    }
    requireSharedConnectionAuthority(request, project, existing)
    changeSearchSite(app.db, 'bing', project.canonicalDomain, existing.siteUrl, null, (tx) => {
      if (!store.deleteConnection(project.canonicalDomain)) {
        attempt.failed(undefined, 'NOT_CONNECTED')
        throw notFound('Bing connection', project.canonicalDomain)
      }
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'bing.disconnected',
        entityType: 'bing_connection',
        entityId: project.canonicalDomain,
      })
    })
    crawlIssuesCache.delete(project.canonicalDomain)
    pendingSignIns.revoke(project.canonicalDomain, 'bing')

    return reply.status(204).send()
  }))

  // GET /projects/:name/bing/status
  app.get<{ Params: { name: string } }>('/projects/:name/bing/status', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const conn = store.getConnection(project.canonicalDomain)

    return {
      connected: !!conn,
      domain: project.canonicalDomain,
      siteUrl: conn?.siteUrl ?? null,
      authMethod: bingAuthMethod(Boolean(conn?.apiKey), Boolean(conn?.oauth)),
      bingApp: conn?.oauth ? conn.oauth.app ?? BingApps.own : null,
      createdAt: conn?.createdAt ?? null,
      updatedAt: conn?.updatedAt ?? null,
    }
  })

  // GET /projects/:name/bing/sites
  app.get<{ Params: { name: string } }>('/projects/:name/bing/sites', { config: { paidRead: true } }, async (request) => {
    // A key or a sign-in reaches the whole ACCOUNT, so this lists every
    // verified site in it, not just this project's.
    requireInstanceAdministrator(request)

    requireConnectionStore()
    const project = resolveProject(app.db, request.params.name)
    const sites = await getSites(requireCredential(project))
    return { sites: sites.map((s) => ({ url: s.Url, verified: s.IsVerified ?? false })) }
  })

  // POST /projects/:name/bing/set-site
  app.post<{
    Params: { name: string }
    Body: { siteUrl: string }
  }>('/projects/:name/bing/set-site', connectionRoute(app, () => ({ integration: 'bing', action: 'select' }), async (request, _reply, attempt) => {
    if (!request.principal?.projectId) requireInstanceAdministrator(request)
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    let connection: BingConnectionRecord
    try {
      connection = requireConnection(store, project.canonicalDomain)
    } catch (err) {
      attempt.failed(err, 'NOT_CONNECTED')
      throw err
    }
    if (madeByAnotherProject(app.db, project, connection)) {
      throw validationError('This Bing connection is owned by another project. Select the site from the owning project.')
    }

    const selected = bingSiteUrlSchema.safeParse(request.body?.siteUrl)
    if (!selected.success) throw validationError('siteUrl must be an HTTP or HTTPS site URL.')
    const siteUrl = selected.data
    if (request.principal?.projectId) {
      const projectSite = bingProjectSiteUrl(project.canonicalDomain)
      if (connection.createdByProjectId !== request.principal.projectId || projectSite !== new URL(siteUrl).href) {
        throw forbidden('A project key can select only its own exact Bing site property. An administrator can select another verified site.')
      }
      const shared = app.db.select({ domain: projects.canonicalDomain }).from(projects)
        .where(ne(projects.id, project.id)).all().some(other => bingProjectSiteUrl(other.domain) === projectSite)
      if (shared) {
        throw forbidden('A project key cannot select a Bing property shared with another project.')
      }
    }

    changeSearchSite(app.db, 'bing', project.canonicalDomain, connection.siteUrl, siteUrl, () => {
      // `updatedAt` is the connection's revision: a new one drops the refreshes waiting for it.
      if (connection.siteUrl !== siteUrl) store.updateConnection(project.canonicalDomain, {
        siteUrl,
        updatedAt: new Date().toISOString(),
      })
    })
    crawlIssuesCache.delete(project.canonicalDomain)

    return { siteUrl }
  }))

  // GET /projects/:name/bing/coverage
  app.get<{ Params: { name: string } }>('/projects/:name/bing/coverage', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    requireConnection(store, project.canonicalDomain)

    // Get latest inspection per URL
    const allInspections = app.db
      .select()
      .from(bingUrlInspections)
      .where(eq(bingUrlInspections.projectId, project.id))
      .orderBy(desc(bingUrlInspections.inspectedAt))
      .all()

    // Pick the best inspection per URL: prefer the latest one that has a
    // definitive inIndex value (0 or 1).  If the most recent inspection is
    // inconclusive (inIndex === null — common with Bing API inconsistencies),
    // fall back to the most recent inspection that DID have a definitive answer.
    const latestByUrl = new Map<string, typeof allInspections[number]>()
    const definitiveByUrl = new Map<string, typeof allInspections[number]>()
    for (const row of allInspections) {
      if (!latestByUrl.has(row.url)) {
        latestByUrl.set(row.url, row)
      }
      if (!definitiveByUrl.has(row.url) && row.inIndex != null) {
        definitiveByUrl.set(row.url, row)
      }
    }
    // Merge: use definitive answer when latest is inconclusive
    for (const [url, latest] of latestByUrl) {
      if (latest.inIndex == null) {
        const definitive = definitiveByUrl.get(url)
        if (definitive) {
          // The site's own block is read afresh each time, so the latest reading stands.
          latestByUrl.set(url, { ...definitive, localBlocked: latest.localBlocked, localBlockReason: latest.localBlockReason })
        }
      }
    }

    const indexedUrls: typeof allInspections = []
    const notIndexedUrls: typeof allInspections = []
    const unknownUrls: typeof allInspections = []
    let lastInspectedAt: string | null = null
    let snapshotRunId: string | null = null

    for (const [, row] of latestByUrl) {
      if (row.inIndex === true) {
        indexedUrls.push(row)
      } else if (row.inIndex === false) {
        notIndexedUrls.push(row)
      } else {
        unknownUrls.push(row)
      }
      if (!lastInspectedAt || row.inspectedAt > lastInspectedAt) {
        lastInspectedAt = row.inspectedAt
        snapshotRunId = row.syncRunId ?? null
      }
    }

    const indexed = indexedUrls.length
    const notIndexed = notIndexedUrls.length
    const unknown = unknownUrls.length
    const total = indexed + notIndexed + unknown

    const formatRow = (r: typeof allInspections[number]) => ({
      id: r.id,
      url: r.url,
      httpCode: r.httpCode,
      inIndex: r.inIndex,
      lastCrawledDate: r.lastCrawledDate,
      inIndexDate: r.inIndexDate,
      inspectedAt: r.inspectedAt,
      documentSize: r.documentSize ?? null,
      anchorCount: r.anchorCount ?? null,
      discoveryDate: r.discoveryDate ?? null,
      localBlocked: r.localBlocked,
      localBlockReason: r.localBlockReason,
    })

    // Save a daily coverage snapshot (idempotent per day via upsert)
    if (total > 0) {
      const snapshotDate = new Date().toISOString().split('T')[0]!
      const now = new Date().toISOString()
      app.db.insert(bingCoverageSnapshots).values({
        id: crypto.randomUUID(),
        projectId: project.id,
        syncRunId: snapshotRunId,
        date: snapshotDate,
        indexed,
        notIndexed,
        unknown,
        createdAt: now,
      }).onConflictDoUpdate({
        target: [bingCoverageSnapshots.projectId, bingCoverageSnapshots.date],
        set: { indexed, notIndexed, unknown, createdAt: now, syncRunId: snapshotRunId },
      }).run()
    }

    return {
      summary: {
        total,
        indexed,
        notIndexed,
        unknown,
        percentage: percentOf(indexed, total) ?? 0,
      },
      lastInspectedAt,
      indexed: indexedUrls.map(formatRow),
      notIndexed: notIndexedUrls.map(formatRow),
      unknown: unknownUrls.map(formatRow),
    }
  })

  // GET /projects/:name/bing/coverage/history
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string }
  }>('/projects/:name/bing/coverage/history', async (request) => {
    requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const parsed = parseDecimalInteger(request.query.limit)
    const limit = parsed === null || parsed <= 0 ? 90 : parsed

    const rows = app.db
      .select()
      .from(bingCoverageSnapshots)
      .where(eq(bingCoverageSnapshots.projectId, project.id))
      .orderBy(desc(bingCoverageSnapshots.date))
      .limit(limit)
      .all()

    return rows.map((r) => ({
      date: r.date,
      indexed: r.indexed,
      notIndexed: r.notIndexed,
      unknown: r.unknown,
    }))
  })

  // GET /projects/:name/bing/inspections
  app.get<{
    Params: { name: string }
    Querystring: { url?: string; limit?: string }
  }>('/projects/:name/bing/inspections', async (request) => {
    requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const { url, limit } = request.query

    const whereClause = url
      ? and(eq(bingUrlInspections.projectId, project.id), eq(bingUrlInspections.url, url))
      : eq(bingUrlInspections.projectId, project.id)

    const filtered = app.db
      .select()
      .from(bingUrlInspections)
      .where(whereClause)
      .orderBy(desc(bingUrlInspections.inspectedAt))
      .limit(Math.max(1, Math.min(parseDecimalInteger(limit) || 100, 1000)))
      .all()

    return filtered.map((r) => ({
      id: r.id,
      url: r.url,
      httpCode: r.httpCode,
      inIndex: r.inIndex,
      lastCrawledDate: r.lastCrawledDate,
      inIndexDate: r.inIndexDate,
      inspectedAt: r.inspectedAt,
      documentSize: r.documentSize ?? null,
      anchorCount: r.anchorCount ?? null,
      discoveryDate: r.discoveryDate ?? null,
      localBlocked: r.localBlocked,
      localBlockReason: r.localBlockReason,
    }))
  })

  // POST /projects/:name/bing/inspect-url
  app.post<{
    Params: { name: string }
    Body: { url: string }
  }>('/projects/:name/bing/inspect-url', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const outcome = startRouteOutcome(app, FeatureNames.bing, 'inspect', { operationKind: OutcomeOperationKinds['url-inspection'], projectId: project.id })
    const conn = outcome.guard(OutcomeReasonCodes.NOT_CONNECTED, () => requireConnection(store, project.canonicalDomain))

    if (!conn.siteUrl) {
      throw outcome.refuse(OutcomeReasonCodes.PROPERTY_NOT_FOUND, bingSiteNotSet())
    }

    const { url } = request.body ?? {}
    if (!url) {
      throw validationError('url is required')
    }
    const credential = requireCredential(project)
    claimSearchSite(app.db, 'bing', project, conn.siteUrl)

    const startedAt = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['bing-inspect'],
      status: RunStatuses.running,
      trigger: RunTriggers.manual,
      startedAt,
      createdAt: startedAt,
    }).run()
    const running = and(eq(runs.id, runId), eq(runs.status, RunStatuses.running))

    let phase: OutcomePhase = OutcomePhases['provider-request']
    try {
      const result = await getUrlInfo(credential, conn.siteUrl, url)
      bingLog('info', 'inspect-url.result', {
        domain: project.canonicalDomain,
        url,
        httpStatus: result.HttpStatus ?? result.HttpCode ?? null,
        documentSize: result.DocumentSize ?? null,
        lastCrawledDate: result.LastCrawledDate ?? null,
        discoveryDate: result.DiscoveryDate ?? null,
      })
      const now = new Date().toISOString()
      const id = crypto.randomUUID()
      const httpCode = result.HttpStatus ?? result.HttpCode ?? null

      const lastCrawledDate = parseBingDate(result.LastCrawledDate)
      const inIndexDate = parseBingDate(result.InIndexDate)
      const discoveryDate = parseBingDate(result.DiscoveryDate)

      // Bing's GetUrlInfo (https://learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi.geturlinfo)
      // no longer ships an `InIndex` flag and routinely returns DocumentSize=0
      // for URLs that the Webmaster UI clearly lists as indexed. LastCrawledDate
      // is the only positive signal the current contract exposes — treat a
      // recorded crawl timestamp as "indexed" unless the crawl itself came back
      // with a 4xx/5xx.
      let derivedInIndex: boolean | null = null
      if (result.DocumentSize != null && result.DocumentSize > 0) {
        derivedInIndex = true
      } else if (lastCrawledDate != null) {
        const httpStatus = result.HttpStatus ?? result.HttpCode
        derivedInIndex = httpStatus != null && httpStatus >= 400 ? false : true
      } else if (discoveryDate != null) {
        derivedInIndex = false
      }

      // Cross-reference GetCrawlIssues: if Bing has flagged this URL with a
      // blocking issue (robots, HTTP errors, DNS failures, malware, noindex),
      // downgrade to not-indexed regardless of the crawl timestamp. This is the
      // only public mechanism for catching URLs that were crawled but excluded.
      // Fail open — crawl-issue lookup errors must not poison the primary
      // inspection result.
      if (derivedInIndex === true) {
        try {
          const blockedUrls = await loadBlockingCrawlIssues(credential, conn.siteUrl, project.canonicalDomain)
          if (blockedUrls.has(url)) {
            derivedInIndex = false
          }
        } catch (e) {
          bingLog('warn', 'inspect-url.crawl-issues-lookup-failed', {
            domain: project.canonicalDomain,
            error: describeError(e),
          })
        }
      }

      phase = OutcomePhases.persistence
      app.db.transaction((tx) => {
        // A running check holds its site. After a cancel, another site can be selected before Bing answers.
        const finished = tx.update(runs).set({ status: RunStatuses.completed, finishedAt: now }).where(running).run()
        if (!finished.changes) throw runCancelled(runId, 'The Bing URL check was cancelled, so it stored nothing.', { reason: 'cancelled' })
        tx.insert(bingUrlInspections).values({
          id,
          projectId: project.id,
          url,
          httpCode,
          inIndex: derivedInIndex,
          lastCrawledDate,
          inIndexDate,
          inspectedAt: now,
          syncRunId: runId,
          createdAt: now,
          documentSize: result.DocumentSize ?? null,
          anchorCount: result.AnchorCount ?? null,
          discoveryDate,
        }).run()
      })
      outcome.report({ status: OutcomeStatuses.succeeded, counts: { urls: 1 }, diagnostics: { phase, remainingWork: 0 } })

      return {
        id,
        url,
        httpCode,
        inIndex: derivedInIndex,
        lastCrawledDate,
        inIndexDate,
        inspectedAt: now,
        documentSize: result.DocumentSize ?? null,
        anchorCount: result.AnchorCount ?? null,
        discoveryDate,
      }
    } catch (e) {
      const msg = describeError(e)
      bingLog('error', 'inspect-url.failed', { domain: project.canonicalDomain, url, error: msg })
      app.db.update(runs)
        .set({ status: RunStatuses.failed, error: msg, finishedAt: new Date().toISOString() })
        .where(running)
        .run()
      // Bing reports throttling as a 400 with its own error code.
      const failure = classifyOutcomeError(e)
      const signInOutcome = bingSignInOutcome(e)
      outcome.report({
        status: failure.reasonCode === OutcomeReasonCodes.CANCELLED_BY_USER ? OutcomeStatuses.cancelled : OutcomeStatuses.failed,
        ...failure,
        diagnostics: buildOutcomeDiagnostics(e, { phase, remainingWork: 1 }),
        ...(e instanceof BingApiError && e.isThrottle ? { reasonCode: OutcomeReasonCodes.RATE_LIMITED } : {}),
        ...(signInOutcome ? { reasonCode: signInOutcome } : {}),
      })
      // A Bing failure a retry may fix is refused as PROVIDER_ERROR (502),
      // the code the same failure gets on one URL of request-indexing, so
      // `bing inspect` and `bing refresh` exit 2 for it. Left alone, Bing's
      // 400 read as VALIDATION_ERROR and its 429 as QUOTA_EXCEEDED, both exit 1.
      if (e instanceof BingApiError && bingItemErrorCode(e) === BatchItemErrorCodes.PROVIDER_ERROR) {
        throw batchItemRefusal(BatchItemErrorCodes.PROVIDER_ERROR, msg)
      }
      throw e
    }
  })

  // POST /projects/:name/bing/inspect-sitemap
  app.post<{
    Params: { name: string }
    Body: { sitemapUrl?: string }
  }>('/projects/:name/bing/inspect-sitemap', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    requireSite(project)

    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['bing-inspect-sitemap'],
      status: RunStatuses.queued,
      trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['bing-inspect-sitemap']),
      createdAt: now,
    }).run()

    const { sitemapUrl } = request.body ?? {}
    if (opts.onInspectSitemapRequested) {
      opts.onInspectSitemapRequested(runId, project.id, { sitemapUrl: sitemapUrl ?? undefined })
    } else {
      bingLog('warn', 'inspect-sitemap.no-callback', { domain: project.canonicalDomain, runId })
    }

    const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()
    return run
  })

  // POST /projects/:name/bing/request-indexing
  app.post<{
    Params: { name: string }
    Body: { urls?: string[]; allUnindexed?: boolean }
  }>('/projects/:name/bing/request-indexing', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const conn = requireWritableSite(project, 'submit URLs')

    let urlsToSubmit: string[] = request.body?.urls ?? []

    if (request.body?.allUnindexed) {
      const allInspections = app.db
        .select()
        .from(bingUrlInspections)
        .where(eq(bingUrlInspections.projectId, project.id))
        .orderBy(desc(bingUrlInspections.inspectedAt))
        .all()

      const latestByUrl = new Map<string, typeof allInspections[number]>()
      for (const row of allInspections) {
        if (!latestByUrl.has(row.url)) {
          latestByUrl.set(row.url, row)
        }
      }

      const unindexedUrls: string[] = []
      for (const [url, row] of latestByUrl) {
        if (row.inIndex === false || row.inIndex === null) {
          unindexedUrls.push(url)
        }
      }

      if (unindexedUrls.length === 0) {
        const remediation = `If no URL has been inspected yet, inspect URLs from the project's Bing section first. From the CLI: \`canonry bing inspect ${shellQuote(project.name)} <url>\`.`
        throw validationError(`No unindexed or unknown URLs found. ${remediation}`, { reason: 'no-unindexed-urls', remediation })
      }

      urlsToSubmit = unindexedUrls
    }

    if (urlsToSubmit.length === 0) {
      throw validationError('At least one URL is required (or use allUnindexed: true)')
    }

    if (urlsToSubmit.length > BING_SUBMIT_URL_DAILY_LIMIT) {
      throw validationError(`Cannot submit more than ${BING_SUBMIT_URL_DAILY_LIMIT} URLs per day (got ${urlsToSubmit.length})`)
    }

    const results: Array<{
      url: string
      status: 'success' | 'error'
      submittedAt: string
      error?: string
      code?: BatchItemErrorCode
      /** False when Bing never took the URL: held back here, throttled, or without a sign-in to send it with. */
      sent: boolean
    }> = []

    // Bing's real allowance is per site and usually far below the 10,000 the
    // API documents (100 a day is common). Ask first and submit only what
    // Bing will take, so an over-quota request fails per URL with the reason
    // instead of the whole batch failing on Bing's side. A failed quota read
    // does not block the submission, but Canonry's own refusal does, such as a
    // sign-in that ended: every URL would fail for that one reason.
    let quota: { dailyQuota: number; monthlyQuota: number } | null = null
    try {
      const read = await getUrlSubmissionQuota(conn.credential, conn.siteUrl)
      if (read && typeof read.DailyQuota === 'number' && typeof read.MonthlyQuota === 'number') {
        quota = { dailyQuota: Math.max(0, read.DailyQuota), monthlyQuota: Math.max(0, read.MonthlyQuota) }
      }
    } catch (e) {
      if (e instanceof AppError) throw e
      bingLog('warn', 'index-submit.quota-read-failed', { domain: project.canonicalDomain, error: describeError(e) })
    }
    if (quota) {
      const allowance = Math.min(quota.dailyQuota, quota.monthlyQuota)
      if (urlsToSubmit.length > allowance) {
        const refusedAt = new Date().toISOString()
        const message = `Bing will accept ${allowance} more URL submission(s) for this site today (${quota.dailyQuota} left today, ${quota.monthlyQuota} this month). Submit the rest after the quota resets.`
        // Spent allowance is a provider limit that lifts when the quota
        // resets, not a fault in the URL, so it is coded like a rate limit.
        for (const url of urlsToSubmit.slice(allowance)) {
          results.push({ url, status: 'error', submittedAt: refusedAt, error: message, code: BatchItemErrorCodes.PROVIDER_ERROR, sent: false })
        }
        urlsToSubmit = urlsToSubmit.slice(0, allowance)
        bingLog('warn', 'index-submit.over-quota', { domain: project.canonicalDomain, allowance, refused: results.length })
      }
    }

    bingLog('info', 'index-submit.start', { domain: project.canonicalDomain, siteUrl: conn.siteUrl, urlCount: urlsToSubmit.length, allUnindexed: !!request.body?.allUnindexed })

    // Use batch submission for multiple URLs
    if (urlsToSubmit.length === 0) {
      // Everything was over quota; nothing to send.
    } else if (urlsToSubmit.length > 1) {
      for (let i = 0; i < urlsToSubmit.length; i += BING_SUBMIT_URL_BATCH_LIMIT) {
        const batch = urlsToSubmit.slice(i, i + BING_SUBMIT_URL_BATCH_LIMIT)
        try {
          await submitUrlBatch(conn.credential, conn.siteUrl, batch)
          const now = new Date().toISOString()
          for (const url of batch) {
            results.push({ url, status: 'success', submittedAt: now, sent: true })
          }
          bingLog('info', 'index-submit.batch-ok', { domain: project.canonicalDomain, batchSize: batch.length, urls: batch })
        } catch (e) {
          const msg = describeError(e)
          const code = bingItemErrorCode(e)
          const sent = bingItemSent(e)
          const now = new Date().toISOString()
          for (const url of batch) {
            results.push({ url, status: 'error', submittedAt: now, error: msg, code, sent })
          }
          bingLog('error', 'index-submit.batch-failed', { domain: project.canonicalDomain, batchSize: batch.length, urls: batch, error: msg })
        }
      }
    } else {
      // Single URL submission
      const url = urlsToSubmit[0]!
      try {
        await submitUrl(conn.credential, conn.siteUrl, url)
        results.push({ url, status: 'success', submittedAt: new Date().toISOString(), sent: true })
        bingLog('info', 'index-submit.ok', { domain: project.canonicalDomain, url })
      } catch (e) {
        const msg = describeError(e)
        results.push({ url, status: 'error', submittedAt: new Date().toISOString(), error: msg, code: bingItemErrorCode(e), sent: bingItemSent(e) })
        bingLog('error', 'index-submit.failed', { domain: project.canonicalDomain, url, error: msg })
      }
    }

    const succeeded = results.filter((r) => r.status === 'success').length
    const failed = results.filter((r) => r.status === 'error').length

    bingLog('info', 'index-submit.complete', { domain: project.canonicalDomain, total: results.length, succeeded, failed })

    return {
      summary: { total: results.length, succeeded, failed },
      results,
      quota,
    }
  })

  // GET /projects/:name/bing/performance
  //
  // Bing's weekly query rows, one per query per week, from the `bing-sync`
  // store. It used to call `GetQueryStats` live on every request, which
  // duplicated `/bing/queries` and made every dashboard load a Bing call.
  // The response shape is unchanged; `/bing/queries` is the windowed total.
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string }
  }>('/projects/:name/bing/performance', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = parseDecimalInteger(request.query.limit)
    const limit = parsed !== null && parsed > 0 ? Math.min(parsed, 5000) : 5000
    const rows = app.db
      .select()
      .from(bingQueryStats)
      .where(eq(bingQueryStats.projectId, project.id))
      .orderBy(desc(bingQueryStats.date), desc(bingQueryStats.clicks), bingQueryStats.query)
      .limit(limit)
      .all()
    return rows.map((row) => ({
      query: row.query,
      date: row.date,
      impressions: row.impressions,
      clicks: row.clicks,
      ctr: row.impressions > 0 ? row.clicks / row.impressions : 0,
      averagePosition: row.avgClickPosition ?? row.avgImpressionPosition ?? 0,
    }))
  })
}

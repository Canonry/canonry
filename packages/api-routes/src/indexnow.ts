import crypto from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { indexNowSubmissions, projects } from '@canonry/canonry-db'
import {
  parseDecimalInteger,
  compareText,
  defaultIndexNowKeyFileUrl,
  describeError,
  effectiveDomains,
  hostMatchesAnyDomain,
  indexNowKeyPreview,
  indexNowKeySetRequestSchema,
  indexNowOutcomeTookUrls,
  indexNowSubmissionOutcome,
  indexNowSubmitRequestSchema,
  IndexNowRejectedUrlReasons,
  IndexNowSubmissionSources,
  integrationNotConnected,
  redactIndexNowKey,
  searchSiteUrl,
  shellQuote,
  validationError,
  INDEXNOW_MAX_URLS_PER_CALL,
  INDEXNOW_SUBMIT_BODY_LIMIT,
  INDEXNOW_MAX_URLS_PER_REQUEST,
  type IndexNowHostResultDto,
  type IndexNowKeyFileCheckDto,
  type IndexNowKeyRemoveResponseDto,
  type IndexNowRejectedUrlDto,
  type IndexNowStatusDto,
  type IndexNowSubmissionDto,
  type IndexNowSubmissionRecordDto,
  type IndexNowSubmissionSource,
  type IndexNowSubmissionsResponseDto,
  type IndexNowSubmitResponseDto,
} from '@canonry/canonry-contracts'
import {
  checkIndexNowKeyFile,
  submitIndexNow,
  IndexNowApiError,
  type IndexNowFetch,
  type IndexNowKeyFileResult,
} from '@canonry/canonry-integration-indexnow'
import { createGuardedFetch } from './guarded-fetch.js'
import { auditFromRequest, resolveProject, writeAuditLog } from './helpers.js'
import { fetchSitemapEntries, type SitemapEntry } from './measurement-sitemap-fetch.js'
import { resolveWebhookTarget } from './webhooks.js'

/** A project's IndexNow key, as `canonry serve` keeps it in config.yaml. */
export interface IndexNowKeyRecord {
  projectId: string
  key: string
  /** The key file's URL when it is not at the root of the host. */
  keyLocation: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Where the keys live. Credentials belong in config.yaml (root AGENTS.md,
 * "Authentication Storage"), so the host supplies this; a deployment without
 * it can show the status but not save a key or submit.
 */
export interface IndexNowKeyStore {
  get: (projectId: string) => IndexNowKeyRecord | undefined
  set: (record: IndexNowKeyRecord) => void
  delete: (projectId: string) => boolean
}

export type IndexNowKeyFileChecker = (url: string, key: string) => Promise<IndexNowKeyFileResult>

export interface IndexNowRoutesOptions {
  indexNowKeyStore?: IndexNowKeyStore
  /**
   * Admit a key file or sitemap on loopback, as the webhook policy does: a
   * local install testing against a site it serves itself. Cloud deployments
   * leave it off.
   */
  allowLoopbackWebhooks?: boolean
}

/**
 * Bounds for reading a sitemap to submit: as many URLs as one submission
 * sends, the protocol's 50 MB per file, and a minute for a sitemap index.
 */
const INDEXNOW_SITEMAP_LIMITS = {
  maxUrls: INDEXNOW_MAX_URLS_PER_CALL,
  maxBodyBytes: 50 * 1024 * 1024,
  timeoutMs: 60_000,
} as const

const DEFAULT_SUBMISSIONS_LIMIT = 20
const MAX_SUBMISSIONS_LIMIT = 200

/** Route logs carry the project, hosts and counts. Never the key, never the URLs. */
function indexNowLog(level: 'info' | 'warn' | 'error', action: string, ctx?: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), level, module: 'IndexNowRoutes', action, ...ctx }
  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(JSON.stringify(entry) + '\n')
}

const guardedFetches = new Map<boolean, IndexNowFetch>()

/** The key file is on the operator's site: fetch it the way every operator-supplied URL is fetched. */
function guardedKeyFileFetch(allowLoopback: boolean): IndexNowFetch {
  let guarded = guardedFetches.get(allowLoopback)
  if (!guarded) {
    guarded = createGuardedFetch({ allowLoopback })
    guardedFetches.set(allowLoopback, guarded)
  }
  return guarded
}

/** The live key file check, through the SSRF-guarded fetch. */
export function liveIndexNowKeyFileChecker(allowLoopback: boolean): IndexNowKeyFileChecker {
  return (url, key) => checkIndexNowKeyFile(url, key, { fetchImpl: guardedKeyFileFetch(allowLoopback) })
}

/** The project's own site origin (`https://<host>`), www kept, or null when the domain is not a site. */
export function indexNowProjectOrigin(canonicalDomain: string): string | null {
  const site = searchSiteUrl(canonicalDomain)
  return site ? new URL(site).origin : null
}

/**
 * The key file IndexNow checks for URLs on `origin`: the keyLocation when it
 * is on that host, otherwise the root of the host. A keyLocation on another
 * host cannot cover these URLs (IndexNow answers 422).
 */
export function indexNowKeyFileFor(origin: string, record: Pick<IndexNowKeyRecord, 'key' | 'keyLocation'>): { url: string; keyLocation: string | null } {
  if (record.keyLocation) {
    const location = new URL(record.keyLocation)
    if (location.hostname === new URL(origin).hostname) return { url: location.href, keyLocation: location.href }
  }
  return { url: defaultIndexNowKeyFileUrl(origin, record.key), keyLocation: null }
}

/**
 * The key file a project is configured with, as status and the doctor check
 * report it: the saved keyLocation, or the root of the project's own host.
 * Null when no keyLocation is saved and the project's domain is not a website
 * address.
 */
export function indexNowConfiguredKeyFile(
  canonicalDomain: string,
  record: Pick<IndexNowKeyRecord, 'key' | 'keyLocation'>,
): { host: string; url: string } | null {
  const origin = record.keyLocation ? new URL(record.keyLocation).origin : indexNowProjectOrigin(canonicalDomain)
  if (!origin) return null
  return { host: new URL(origin).hostname, url: indexNowKeyFileFor(origin, record).url }
}

/** Check one key file and describe the result for the wire, with the key shown as its preview. */
export async function checkIndexNowKeyFileForHost(
  host: string,
  url: string,
  key: string,
  check: IndexNowKeyFileChecker,
): Promise<IndexNowKeyFileCheckDto> {
  const shownUrl = redactIndexNowKey(url, key)
  const result = await check(url, key)
  if (result.ok) {
    return { host, url: shownUrl, ok: true, httpStatus: result.httpStatus, problem: null, message: `${shownUrl} serves the key.` }
  }
  return {
    host,
    url: shownUrl,
    ok: false,
    httpStatus: result.httpStatus,
    problem: result.problem,
    message: redactIndexNowKey(result.detail ?? 'The key file check failed.', key),
  }
}

function submissionRecord(row: typeof indexNowSubmissions.$inferSelect): IndexNowSubmissionRecordDto {
  return {
    id: row.id,
    submittedAt: row.submittedAt,
    host: row.host,
    source: row.source,
    sitemapUrl: row.sitemapUrl,
    since: row.since,
    urlCount: row.urlCount,
    httpStatus: row.httpStatus,
    outcome: row.outcome,
    message: row.message,
  }
}

function submissionDto(row: typeof indexNowSubmissions.$inferSelect): IndexNowSubmissionDto {
  return { ...submissionRecord(row), urls: row.urls }
}

/** A URL IndexNow can take: http or https, no credentials, the fragment dropped. Null otherwise. */
function normalizeSubmissionUrl(raw: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  parsed.hash = ''
  return parsed.href
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < values.length; i += size) chunks.push(values.slice(i, i + size))
  return chunks
}

export async function indexNowRoutes(app: FastifyInstance, opts: IndexNowRoutesOptions) {
  const allowLoopback = opts.allowLoopbackWebhooks ?? false
  const checkKeyFile = liveIndexNowKeyFileChecker(allowLoopback)
  // The measurement walk never admits loopback; where the key file may be on
  // loopback, the sitemap beside it may too, under the same webhook policy.
  const readSitemap = (sitemapUrl: string) => fetchSitemapEntries(sitemapUrl, {
    limits: INDEXNOW_SITEMAP_LIMITS,
    ...(allowLoopback ? { resolveTarget: (url: string) => resolveWebhookTarget(url, { allowLoopback: true }) } : {}),
  })

  function requireStore(): IndexNowKeyStore {
    if (opts.indexNowKeyStore) return opts.indexNowKeyStore
    throw validationError('IndexNow key storage is not configured for this deployment.', { reason: 'indexnow-store-unavailable' })
  }

  function requireKey(project: { id: string; name: string }): IndexNowKeyRecord {
    const record = requireStore().get(project.id)
    if (!record) {
      const remediation = `Save the key first: \`canonry indexnow set-key ${shellQuote(project.name)} <key>\`, and serve it at https://<host>/<key>.txt.`
      throw integrationNotConnected(`No IndexNow key is saved for this project. ${remediation}`, { reason: 'indexnow-key-not-set', remediation })
    }
    return record
  }

  function latestSubmission(projectId: string) {
    return app.db.select().from(indexNowSubmissions)
      .where(eq(indexNowSubmissions.projectId, projectId))
      .orderBy(desc(indexNowSubmissions.submittedAt))
      .limit(1)
      .get()
  }

  function statusFor(project: { id: string; canonicalDomain: string }): IndexNowStatusDto {
    const record = opts.indexNowKeyStore?.get(project.id)
    const origin = indexNowProjectOrigin(project.canonicalDomain)
    const keyFile = record ? indexNowConfiguredKeyFile(project.canonicalDomain, record) : null
    const latest = latestSubmission(project.id)
    return {
      configured: record !== undefined,
      keyPreview: record ? indexNowKeyPreview(record.key) : null,
      keyLocation: record?.keyLocation ? redactIndexNowKey(record.keyLocation, record.key) : null,
      host: keyFile?.host ?? (origin ? new URL(origin).hostname : null),
      keyFileUrl: record && keyFile ? redactIndexNowKey(keyFile.url, record.key) : null,
      updatedAt: record?.updatedAt ?? null,
      lastSubmission: latest ? submissionRecord(latest) : null,
    }
  }

  // GET /projects/:name/indexnow
  app.get<{ Params: { name: string } }>('/projects/:name/indexnow', async (request): Promise<IndexNowStatusDto> => {
    const project = resolveProject(app.db, request.params.name)
    return statusFor(project)
  })

  // PUT /projects/:name/indexnow
  app.put<{ Params: { name: string }; Body: unknown }>('/projects/:name/indexnow', async (request): Promise<IndexNowStatusDto> => {
    const input = indexNowKeySetRequestSchema.safeParse(request.body ?? {})
    if (!input.success) {
      throw validationError(input.error.issues[0]?.message ?? 'Send key, and optionally keyLocation.', { reason: 'invalid-indexnow-key' })
    }
    const project = resolveProject(app.db, request.params.name)
    const store = requireStore()
    const { key } = input.data
    let keyLocation: string | null = null
    if (input.data.keyLocation) {
      const parsed = URL.canParse(input.data.keyLocation) ? new URL(input.data.keyLocation) : null
      if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
        throw validationError('keyLocation must be an http or https URL without credentials.', { reason: 'invalid-key-location' })
      }
      if (!hostMatchesAnyDomain(parsed.href, effectiveDomains(project))) {
        throw validationError(`keyLocation must be on one of the project's domains (${effectiveDomains(project).join(', ')}): IndexNow only accepts a key file on the host it covers.`, { reason: 'key-location-off-domain' })
      }
      parsed.hash = ''
      keyLocation = parsed.href
    }

    const now = new Date().toISOString()
    const previous = store.get(project.id)
    store.set({ projectId: project.id, key, keyLocation, createdAt: previous?.createdAt ?? now, updatedAt: now })
    writeAuditLog(app.db, auditFromRequest(request, {
      projectId: project.id,
      actor: 'api',
      action: previous ? 'indexnow.key-updated' : 'indexnow.key-set',
      entityType: 'indexnow',
      entityId: project.id,
      diff: { keyPreview: indexNowKeyPreview(key), keyLocation: keyLocation ? redactIndexNowKey(keyLocation, key) : null },
    }))
    indexNowLog('info', 'key.saved', { project: project.name, replaced: previous !== undefined, customLocation: keyLocation !== null })
    return statusFor(project)
  })

  // DELETE /projects/:name/indexnow
  app.delete<{ Params: { name: string } }>('/projects/:name/indexnow', async (request): Promise<IndexNowKeyRemoveResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const removed = requireStore().delete(project.id)
    if (removed) {
      writeAuditLog(app.db, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'indexnow.key-removed',
        entityType: 'indexnow',
        entityId: project.id,
      }))
    }
    return { removed }
  })

  // GET /projects/:name/indexnow/submissions
  app.get<{ Params: { name: string }; Querystring: { limit?: string } }>('/projects/:name/indexnow/submissions', async (request): Promise<IndexNowSubmissionsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    let limit = DEFAULT_SUBMISSIONS_LIMIT
    if (request.query.limit !== undefined) {
      const parsed = parseDecimalInteger(request.query.limit)
      if (parsed === null || parsed < 1 || parsed > MAX_SUBMISSIONS_LIMIT) {
        throw validationError(`limit must be a whole number from 1 to ${MAX_SUBMISSIONS_LIMIT}.`)
      }
      limit = parsed
    }
    const rows = app.db.select().from(indexNowSubmissions)
      .where(eq(indexNowSubmissions.projectId, project.id))
      .orderBy(desc(indexNowSubmissions.submittedAt))
      .limit(limit)
      .all()
    return { submissions: rows.map(submissionDto) }
  })

  // POST /projects/:name/indexnow/submit
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/indexnow/submit', { bodyLimit: INDEXNOW_SUBMIT_BODY_LIMIT }, async (request): Promise<IndexNowSubmitResponseDto> => {
    const input = indexNowSubmitRequestSchema.safeParse(request.body ?? {})
    if (!input.success) {
      const issue = input.error.issues.at(0)
      throw validationError(issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid IndexNow submission.')
    }
    const body = input.data
    const project = resolveProject(app.db, request.params.name)
    const record = { ...requireKey(project) }
    const dryRun = body.dryRun === true

    const useSitemap = body.sitemap === true || body.sitemapUrl !== undefined || body.since !== undefined
    if (useSitemap && body.urls !== undefined) {
      throw validationError('Name URLs or use the sitemap, not both.', { reason: 'indexnow-two-sources' })
    }
    if (!useSitemap && (body.urls?.length ?? 0) === 0) {
      throw validationError('Name at least one URL, or use the sitemap (sitemap, sitemapUrl or since).', { reason: 'indexnow-no-urls' })
    }
    if (useSitemap && !dryRun && !body.approvalDigest) {
      throw validationError('Preview the sitemap with dryRun, review the URLs and pass its approvalDigest to send.', { reason: 'indexnow-approval-required' })
    }
    if (body.approvalDigest && (!useSitemap || dryRun)) {
      throw validationError('Use approvalDigest only when sending a reviewed sitemap.', { reason: 'indexnow-unexpected-approval' })
    }
    const source: IndexNowSubmissionSource = useSitemap ? IndexNowSubmissionSources.sitemap : IndexNowSubmissionSources.urls

    // 1. The candidate URLs, and how many the changed-since filter left out.
    const rejected: IndexNowRejectedUrlDto[] = []
    let candidates: string[] = []
    let found = 0
    let unchanged = 0
    let withoutLastmod = 0
    let sitemapUrl: string | null = null
    if (useSitemap) {
      const origin = indexNowProjectOrigin(project.canonicalDomain)
      sitemapUrl = body.sitemapUrl ?? (origin ? new URL('/sitemap.xml', origin).href : null)
      if (!sitemapUrl) {
        throw validationError(`The project's domain "${project.canonicalDomain}" is not a website address, so it has no default sitemap. Pass sitemapUrl.`, { reason: 'indexnow-no-sitemap' })
      }
      let entries: SitemapEntry[]
      try {
        entries = (await readSitemap(sitemapUrl)).entries
      } catch (err) {
        throw validationError(`Could not read the sitemap at ${sitemapUrl}: ${describeError(err)}`, { reason: 'sitemap-unreadable', sitemapUrl })
      }
      found = entries.length
      if (body.since === undefined) {
        candidates = entries.map((entry) => entry.url)
      } else {
        const sinceTime = Date.parse(body.since)
        for (const entry of entries) {
          if (entry.lastmod === null) withoutLastmod += 1
          else if (Date.parse(entry.lastmod) < sinceTime) unchanged += 1
          else candidates.push(entry.url)
        }
        if (found > 0 && withoutLastmod === found) {
          throw validationError(`The sitemap at ${sitemapUrl} gives no <lastmod> dates, so since cannot pick the changed pages. Submit the whole sitemap or name the URLs.`, { reason: 'sitemap-without-lastmod', sitemapUrl })
        }
      }
    } else {
      const seen = new Set<string>()
      const seenInvalid = new Set<string>()
      for (const raw of body.urls ?? []) {
        const url = normalizeSubmissionUrl(raw)
        if (url === null) {
          if (seenInvalid.has(raw)) continue
          seenInvalid.add(raw)
          rejected.push({ url: raw, reason: IndexNowRejectedUrlReasons['invalid-url'], message: 'Not an http or https URL without credentials.' })
          continue
        }
        if (seen.has(url)) continue
        seen.add(url)
        candidates.push(url)
      }
      found = seenInvalid.size + seen.size
    }

    // 2. Only the project's own pages: the key proves ownership of its hosts, nobody else's.
    const domains = effectiveDomains(project)
    const custom = record.keyLocation ? new URL(record.keyLocation) : null
    const directory = custom ? new URL('.', custom).pathname : '/'
    const byHost = new Map<string, { origin: string; urls: string[] }>()
    for (const url of candidates) {
      if (!hostMatchesAnyDomain(url, domains)) {
        rejected.push({ url, reason: IndexNowRejectedUrlReasons['not-project-domain'], message: `Not on one of the project's domains (${domains.join(', ')}).` })
        continue
      }
      const parsed = new URL(url)
      // A custom file only proves ownership of its directory and descendants.
      // URL resolves dot segments. Encoded separators can obscure another path.
      if (custom?.hostname === parsed.hostname && directory !== '/'
        && (!parsed.pathname.startsWith(directory) || /%(?:2f|5c|25)/i.test(parsed.pathname))) {
        rejected.push({ url, reason: IndexNowRejectedUrlReasons['outside-key-directory'], message: 'Outside the custom key file directory. Use a key file at the site root to cover other paths.' })
        continue
      }
      const group = byHost.get(parsed.hostname)
      if (group) {
        group.urls.push(url)
        if (parsed.protocol === 'https:') group.origin = `https://${parsed.hostname}`
      } else {
        byHost.set(parsed.hostname, { origin: `${parsed.protocol}//${parsed.hostname}`, urls: [url] })
      }
    }

    // Sitemap entries are canonical and sorted. Bind the digest to what the
    // operator reviewed, including the source, project and key revision.
    const digest = useSitemap ? crypto.createHmac('sha256', record.key).update(JSON.stringify([
      project.id, domains, record.updatedAt, record.keyLocation, sitemapUrl, body.since, [...byHost],
    ])).digest('hex') : undefined
    if (body.approvalDigest && body.approvalDigest !== digest) {
      throw validationError('The sitemap selection or project setup changed. Preview and approve the current URLs again.', { reason: 'indexnow-selection-changed' })
    }

    // 3. Per host: check its key file, then send its URLs in requests of up to 10,000.
    const hosts: IndexNowHostResultDto[] = []
    let sent = 0
    let accepted = 0
    let notSent = 0
    const stillCurrent = () => {
      const current = app.db.select().from(projects).where(eq(projects.name, project.name)).get()
      const saved = requireStore().get(project.id)
      return current?.id === project.id && JSON.stringify(effectiveDomains(current)) === JSON.stringify(domains)
        && saved?.projectId === project.id && saved.key === record.key && saved.keyLocation === record.keyLocation
        && saved.updatedAt === record.updatedAt && saved.createdAt === record.createdAt
    }
    const requireCurrent = () => {
      if (!stillCurrent()) {
        throw validationError(`The project, domains or IndexNow key changed. ${sent} URLs already sent. Check submission history and preview the remaining URLs again.`, {
          reason: 'indexnow-context-changed', sent, accepted,
        })
      }
    }
    for (const host of [...byHost.keys()].sort(compareText)) {
      requireCurrent()
      const group = byHost.get(host)!
      const keyFile = indexNowKeyFileFor(group.origin, record)
      const keyFileCheck = await checkIndexNowKeyFileForHost(host, keyFile.url, record.key, checkKeyFile)
      requireCurrent()
      const result: IndexNowHostResultDto = { host, keyFile: keyFileCheck, urls: group.urls, submissions: [] }
      hosts.push(result)
      if (dryRun || !keyFileCheck.ok) {
        notSent += group.urls.length
        if (!keyFileCheck.ok) indexNowLog('warn', 'submit.key-file-failed', { project: project.name, host, problem: keyFileCheck.problem, httpStatus: keyFileCheck.httpStatus })
        continue
      }
      const batches = chunk(group.urls, INDEXNOW_MAX_URLS_PER_REQUEST)
      for (const [index, batch] of batches.entries()) {
        if (index > 0) requireCurrent()
        const submittedAt = new Date().toISOString()
        let httpStatus: number | null
        let message: string | null = null
        try {
          httpStatus = (await submitIndexNow({ host, key: record.key, keyLocation: keyFile.keyLocation, urlList: batch }, stillCurrent)).status
        } catch (err) {
          httpStatus = err instanceof IndexNowApiError ? err.status : null
          message = redactIndexNowKey(err instanceof IndexNowApiError ? (err.providerMessage ?? err.message) : describeError(err), record.key)
        }
        const outcome = indexNowSubmissionOutcome(httpStatus)
        const row = {
          id: crypto.randomUUID(),
          projectId: project.id,
          submittedAt,
          host,
          source,
          sitemapUrl,
          since: body.since ?? null,
          urlCount: batch.length,
          urls: batch,
          httpStatus,
          outcome,
          message,
        }
        // The project can disappear during the request. Its history cascades
        // on delete and must never follow a reused name to another project.
        if (app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, project.id)).get()) {
          app.db.insert(indexNowSubmissions).values(row).run()
        }
        result.submissions.push(submissionRecord(row))
        sent += batch.length
        if (indexNowOutcomeTookUrls(outcome)) {
          accepted += batch.length
          continue
        }
        // A refusal, a rate limit or a failure would meet the next request
        // the same way: stop sending for this host.
        const remaining = batches.slice(index + 1).reduce((total, rest) => total + rest.length, 0)
        notSent += remaining
        break
      }
      indexNowLog('info', 'submit.host-done', {
        project: project.name,
        host,
        urlCount: group.urls.length,
        statuses: result.submissions.map((submission) => submission.httpStatus),
      })
    }

    return {
      dryRun,
      ...(dryRun && digest && hosts.length && hosts.every(host => host.keyFile.ok) ? { approvalDigest: digest } : {}),
      source,
      sitemapUrl,
      since: body.since ?? null,
      summary: {
        found,
        unchanged,
        withoutLastmod,
        rejected: rejected.length,
        selected: hosts.reduce((total, host) => total + host.urls.length, 0),
        sent,
        accepted,
        notSent,
      },
      rejected,
      hosts,
    }
  })
}

import { isDeepStrictEqual } from 'node:util'
import { eq } from 'drizzle-orm'
import { projects } from '@canonry/canonry-db'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  AppError,
  asRecord,
  batchItemErrorCode,
  bucketDuration,
  conflict,
  decodeWordpressMediaBase64,
  describeError,
  notConnectedRefusal,
  notFound,
  OutcomeReasonCodes,
  OutcomeStatuses,
  providerError,
  providerRateLimited,
  unknownOutcome,
  validateWordpressMediaBytes,
  validationError,
  wordpressCreatePostRequestSchema,
  wordpressEnvSchema,
  wordpressListPostsInputSchema,
  wordpressUpdatePostRequestSchema,
} from '@canonry/canonry-contracts'
import type {
  OutcomeReasonCode,
  WordpressBulkMetaEntryResultDto,
  WordpressEnv,
  WordpressSchemaDeployEntryResultDto,
} from '@canonry/canonry-contracts'
import {
  buildManualLlmsTxtUpdate,
  buildManualSchemaUpdate,
  buildManualStagingPush,
  bulkSetSeoMeta,
  createPage,
  createPost,
  deploySchemaFromProfile,
  diffPageAcrossEnvironments,
  getLlmsTxt,
  getPageDetail,
  getPageSchema,
  getPost,
  getSchemaStatus,
  getSiteStatus,
  getWpStagingAdminUrl,
  listActivePlugins,
  listPages,
  listPosts,
  parseEnv,
  runAudit,
  setSeoMeta,
  updatePageBySlug,
  updatePost,
  uploadMedia,
  verifyWordpressConnection,
  WordpressApiError,
} from '@canonry/canonry-integration-wordpress'
import type { SchemaProfileFile, WordpressClientConnection, WordpressConnectionRecord } from '@canonry/canonry-integration-wordpress'
import { createGuardedFetch, EgressFailedError, EgressRefusedError, type GuardedFetch } from './guarded-fetch.js'
import { failedOutcome, reportFeatureOutcome, withFeatureOutcome, type FeatureOutcome } from './feature-outcome.js'
import { resolveProject, writeAuditLog } from './helpers.js'
import { resolveWebhookTarget } from './webhooks.js'
import { connectionRoute, startConnectionAttempt, webhookTargetRefusalReason, type ConnectionAttempt } from './connection-telemetry.js'

interface IndexingSuccessBody {
  results?: Array<{ status: string }>
}

interface IndexingErrorBody {
  message?: string
  error?: string
}

const WORDPRESS_MEDIA_UPLOAD_BODY_LIMIT = 16 * 1024 * 1024

const wordpressPostEnvironmentSchema = z.strictObject({ env: wordpressEnvSchema.optional() })
const wordpressListPostsQuerySchema = wordpressListPostsInputSchema.extend(wordpressPostEnvironmentSchema.shape)

export interface WordpressConnectionStore {
  getConnection: (projectName: string) => WordpressConnectionRecord | undefined
  upsertConnection: (connection: WordpressConnectionRecord) => WordpressConnectionRecord
  updateConnection: (
    projectName: string,
    patch: Partial<Omit<WordpressConnectionRecord, 'projectName' | 'createdAt'>>,
  ) => WordpressConnectionRecord | undefined
  deleteConnection: (projectName: string) => boolean
}

export interface WordpressRoutesOptions {
  wordpressConnectionStore?: WordpressConnectionStore
  routePrefix?: string
  /**
   * Allow WordPress site URLs that resolve to a loopback address. Mirrors
   * `allowLoopbackWebhooks` on the parent `ApiRoutesOptions` — only enabled on
   * the local single-operator `canonry serve` so an operator can connect a
   * localhost WP dev site. Private/link-local/metadata ranges stay blocked
   * regardless. Off (the cloud default) means loopback is also blocked.
   */
  allowLoopbackWebhooks?: boolean
}

function parseEnvInput(
  value: unknown,
  fieldName = 'env',
): WordpressEnv | undefined {
  const env = parseEnv(value)
  if (!env && value != null) {
    throw validationError(`${fieldName} must be "live" or "staging"`)
  }
  return env
}

function toAppError(error: WordpressApiError): AppError {
  switch (error.code) {
    case 'AUTH_INVALID':
      return new AppError('AUTH_INVALID', error.message, error.statusCode)
    case 'NOT_FOUND':
      return new AppError('NOT_FOUND', error.message, error.statusCode)
    case 'CONFLICT':
      return conflict(error.message)
    case 'UNKNOWN_OUTCOME':
      return unknownOutcome(error.message)
    case 'UNSUPPORTED':
    case 'VALIDATION_ERROR':
      return validationError(error.message)
    case 'UPSTREAM_ERROR':
    default:
      // The site's rate limit carries the shared reason, as Google's and Bing's do.
      return error.statusCode === 429
        ? providerRateLimited(error.message, { statusCode: error.statusCode })
        : providerError(error.message, { statusCode: error.statusCode })
  }
}

/** Why a WordPress connection failed, where the error class says more than the converted AppError. */
function wordpressFailureReason(error: unknown): OutcomeReasonCode | undefined {
  if (error instanceof EgressRefusedError) return 'BLOCKED_UNSAFE_URL'
  if (error instanceof EgressFailedError) return 'NETWORK'
  return undefined
}

/**
 * The refusal an egress guard error stands for, or undefined for any other
 * error. A whole request refused this way and one page of a schema deploy get
 * the same code from here.
 */
function egressRefusal(error: unknown): AppError | undefined {
  // The stored site URL now resolves to a refused address: the same refusal
  // connect gives for such a URL.
  if (error instanceof EgressRefusedError && !error.redirected) return validationError(error.message)
  // The site redirected to a refused address, its name stopped resolving, or
  // it redirected too often: the site or the network failed, not the
  // caller's input, as the traffic routes report it too.
  if (error instanceof EgressRefusedError || error instanceof EgressFailedError) return providerError(error.message)
  return undefined
}

async function withWordpressErrorHandling<T>(handler: () => Promise<T>, attempt?: ConnectionAttempt): Promise<T> {
  try {
    return await handler()
  } catch (error) {
    attempt?.failed(error, wordpressFailureReason(error))
    if (error instanceof WordpressApiError) throw toAppError(error)
    throw egressRefusal(error) ?? error
  }
}

/** Canonry hands back manual steps instead of writing: the site cannot take this write through REST. */
const MANUAL_ASSIST_OUTCOME: FeatureOutcome = { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.UNSUPPORTED }

/** Bulk SEO meta: applied entries, manual-assist entries (no writable meta fields) and entries that errored. */
function metaWriteOutcome(results: WordpressBulkMetaEntryResultDto[]): FeatureOutcome {
  const applied = results.filter(r => r.status === 'applied').length
  const manual = results.filter(r => r.status === 'manual').length
  const errored = results.filter(r => r.status === 'skipped').length
  const counts = { items: applied, skipped: manual, failures: errored }
  if (manual === 0 && errored === 0) return { status: OutcomeStatuses.succeeded, counts }
  const reasonCode = manual > 0 ? OutcomeReasonCodes.UNSUPPORTED : OutcomeReasonCodes.UNKNOWN
  if (applied > 0) return { status: OutcomeStatuses.partial, reasonCode, counts }
  return { status: errored > 0 ? OutcomeStatuses.failed : OutcomeStatuses.skipped, reasonCode, counts }
}

/** Schema deploy: pages deployed, stripped by WordPress (the user lacks unfiltered_html), not found, or failed. */
function schemaDeployOutcome(results: WordpressSchemaDeployEntryResultDto[]): FeatureOutcome {
  const deployed = results.filter(r => r.status === 'deployed').length
  const stripped = results.filter(r => r.status === 'stripped').length
  const missing = results.filter(r => r.status === 'skipped').length
  const failed = results.filter(r => r.status === 'failed').length
  const counts = { items: deployed, skipped: stripped + missing, failures: failed }
  if (deployed === results.length) return { status: OutcomeStatuses.succeeded, counts }
  const reasonCode = stripped > 0
    ? OutcomeReasonCodes.PERMISSION_MISSING
    : failed > 0 ? OutcomeReasonCodes.UNKNOWN : OutcomeReasonCodes.NOT_FOUND
  return { status: deployed > 0 ? OutcomeStatuses.partial : OutcomeStatuses.failed, reasonCode, counts }
}

function parsePostInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw validationError(parsed.error.issues.map(issue => (
      issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message
    )).join('. '))
  }
  return parsed.data
}

function parsePostId(value: string): number {
  const id = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) {
    throw validationError('WordPress post id must be a positive integer')
  }
  return id
}

export async function wordpressRoutes(app: FastifyInstance, opts: WordpressRoutesOptions) {
  const allowLoopback = opts.allowLoopbackWebhooks === true

  function requireStore(): WordpressConnectionStore {
    if (opts.wordpressConnectionStore) return opts.wordpressConnectionStore
    throw validationError('WordPress connection storage is not configured for this deployment')
  }

  // Every request the WordPress client makes goes through this fetch: it
  // checks the address of each request and of every redirect hop and dials
  // only that address. The client attaches Basic-auth credentials, so a stored
  // URL that later resolves to an internal address, or a site that redirects
  // there (`http://169.254.169.254/...`), would otherwise be a
  // credential-bearing SSRF. Checking the URL once at connect is not enough.
  const egressFetch = createGuardedFetch({ allowLoopback })
  const sendPostMutation = createGuardedFetch({ allowLoopback, honorErrorRedirect: true })
  const fetchPostWrite: GuardedFetch = (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    // Preflight and verification use the usual per-hop guard. A mutation must
    // stop on a redirect because WordPress may already have accepted the write.
    const fetchImpl = method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? egressFetch : sendPostMutation
    return fetchImpl(input, init)
  }
  function guarded(connection: WordpressConnectionRecord): WordpressClientConnection {
    return {
      ...connection,
      fetchImpl: egressFetch,
      // A page of a schema deploy the guard refused gets the code the whole
      // request would: a refused stored URL is the caller's to fix (exit 1).
      itemErrorCode: (error) => batchItemErrorCode(egressRefusal(error) ?? error),
    }
  }

  // Refuse such a URL at connect too, with a 400 that names the field, before
  // any credentialed call is attempted. Mirrors the WordPress *traffic*
  // path's `assertWordpressTargetAllowed` guard in `traffic.ts`.
  async function assertWordpressUrlAllowed(rawUrl: string, field: string, attempt?: ConnectionAttempt): Promise<void> {
    const check = await resolveWebhookTarget(rawUrl, { allowLoopback })
    if (!check.ok) {
      attempt?.failed(undefined, webhookTargetRefusalReason(check))
      throw validationError(`${field} ${check.message.replace(/^"url" /, '')}`)
    }
  }

  // A successful edit invalidates other requests even if the same record
  // (or no record) is back by the time verification finishes.
  const connectionRevisions = new Map<string, symbol>()
  function prepareConnection(
    store: WordpressConnectionStore,
    project: { id: string; name: string },
    input: Omit<WordpressConnectionRecord, 'projectName' | 'createdAt' | 'updatedAt'>,
    attempt: ConnectionAttempt,
  ) {
    const revision = connectionRevisions.get(project.name)
    const current = store.getConnection(project.name)
    const existing = current && { ...current }
    if (existing) attempt.update({ action: 'reauth' })

    return async () => {
      const now = new Date().toISOString()
      const next = {
        ...input,
        projectName: project.name,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      }
      await verifyWordpressConnection(guarded(next))
      const latest = app.db.select({ id: projects.id }).from(projects).where(eq(projects.name, project.name)).get()
      if (latest?.id !== project.id || revision !== connectionRevisions.get(project.name)
        || !isDeepStrictEqual(existing, store.getConnection(project.name))) {
        throw conflict('The project or WordPress connection changed. Review the current settings before retrying.', {
          reason: 'wordpress-connection-changed',
          remediation: 'Review the current settings before retrying.',
        })
      }
      const saved = store.upsertConnection(next)
      connectionRevisions.set(project.name, Symbol())
      return guarded(saved)
    }
  }

  function requireConnection(
    store: WordpressConnectionStore,
    projectName: string,
    settle?: (outcome: FeatureOutcome) => void,
  ): WordpressClientConnection {
    const connection = store.getConnection(projectName)
    if (!connection) {
      settle?.({ status: OutcomeStatuses.failed, reasonCode: OutcomeReasonCodes.NOT_CONNECTED })
      throw notConnectedRefusal(validationError, `No WordPress connection found for project "${projectName}".`, 'wordpress', projectName)
    }
    return guarded(connection)
  }

  app.post<{
    Params: { name: string }
    Body: {
      url: string
      stagingUrl?: string
      username: string
      appPassword: string
      defaultEnv?: WordpressEnv
    }
  }>('/projects/:name/wordpress/connect', connectionRoute(app, () => ({ integration: 'wordpress', action: 'connect' }), async (request, _reply, attempt) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()

      const project = resolveProject(app.db, request.params.name)
      const { url, stagingUrl, username, appPassword } = request.body ?? {}
      if (!url || !username || !appPassword) {
        throw validationError('url, username, and appPassword are required')
      }

      const defaultEnv = parseEnvInput(request.body?.defaultEnv, 'defaultEnv')
        ?? (stagingUrl ? 'staging' : 'live')
      if (defaultEnv === 'staging' && !stagingUrl) {
        throw validationError('defaultEnv "staging" requires stagingUrl')
      }

      const connect = prepareConnection(store, project, { url, stagingUrl, username, appPassword, defaultEnv }, attempt)
      // SSRF guard: validate both site URLs resolve to public addresses before
      // any credentialed REST call is issued to them.
      await assertWordpressUrlAllowed(url, 'url', attempt)
      if (stagingUrl) await assertWordpressUrlAllowed(stagingUrl, 'stagingUrl', attempt)

      const connection = await connect()
      const live = await getSiteStatus(connection, 'live')
      const staging = connection.stagingUrl ? await getSiteStatus(connection, 'staging') : null

      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.connected',
        entityType: 'wordpress_connection',
        entityId: project.name,
      })

      return {
        connected: true,
        projectName: project.name,
        defaultEnv: connection.defaultEnv,
        live,
        staging,
        adminUrl: getWpStagingAdminUrl(connection.url),
      }
    }, attempt)
  }))

  app.delete<{ Params: { name: string } }>('/projects/:name/wordpress/disconnect', connectionRoute(app, () => ({ integration: 'wordpress', action: 'disconnect' }), async (request, reply, attempt) => {
    const store = requireStore()

    const project = resolveProject(app.db, request.params.name)
    const deleted = store.deleteConnection(project.name)
    if (!deleted) {
      attempt.failed(undefined, 'NOT_CONNECTED')
      throw notFound('WordPress connection', project.name)
    }
    connectionRevisions.set(project.name, Symbol())

    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: 'wordpress.disconnected',
      entityType: 'wordpress_connection',
      entityId: project.name,
    })

    return reply.status(204).send()
  }))

  app.get<{ Params: { name: string } }>('/projects/:name/wordpress/status', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const stored = opts.wordpressConnectionStore?.getConnection(project.name)
    if (!stored) {
      return {
        connected: false,
        projectName: project.name,
        defaultEnv: 'live',
        live: null,
        staging: null,
        adminUrl: null,
      }
    }

    const connection = guarded(stored)
    const [live, staging] = await Promise.all([
      getSiteStatus(connection, 'live'),
      connection.stagingUrl ? getSiteStatus(connection, 'staging') : null,
    ])
    return {
      connected: true,
      projectName: project.name,
      defaultEnv: connection.defaultEnv,
      live,
      staging,
      adminUrl: getWpStagingAdminUrl(connection.url),
    }
  })

  app.get<{
    Params: { name: string }
    Querystring: { env?: string }
  }>('/projects/:name/wordpress/pages', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const env = parseEnvInput(request.query?.env)
      return {
        env: env ?? connection.defaultEnv,
        pages: await listPages(connection, env),
      }
    })
  })

  app.get<{
    Params: { name: string }
    Querystring: { slug?: string; env?: string }
  }>('/projects/:name/wordpress/page', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const slug = request.query?.slug?.trim()
      if (!slug) {
        throw validationError('slug is required')
      }
      const env = parseEnvInput(request.query?.env)
      return getPageDetail(connection, slug, env)
    })
  })

  app.get<{ Params: { name: string } }>('/projects/:name/wordpress/posts', async (request) => {
    return withWordpressErrorHandling(async () => {
      const { env, ...filters } = parsePostInput(wordpressListPostsQuerySchema, request.query)
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(requireStore(), project.name)
      return listPosts(connection, filters, env)
    })
  })

  app.get<{ Params: { name: string; id: string } }>('/projects/:name/wordpress/posts/:id', async (request) => {
    return withWordpressErrorHandling(async () => {
      const id = parsePostId(request.params.id)
      const { env } = parsePostInput(wordpressPostEnvironmentSchema, request.query)
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(requireStore(), project.name)
      return getPost(connection, id, env)
    })
  })

  app.post<{ Params: { name: string } }>('/projects/:name/wordpress/posts', async (request) => {
    return withWordpressErrorHandling(async () => {
      const { env, ...input } = parsePostInput(wordpressCreatePostRequestSchema, request.body)
      const project = resolveProject(app.db, request.params.name)
      const connection = { ...requireConnection(requireStore(), project.name), fetchImpl: fetchPostWrite }
      const post = await createPost(connection, input, env)
      if (!post.adopted) {
        writeAuditLog(app.db, {
          projectId: project.id,
          actor: 'api',
          action: 'wordpress.post-created',
          entityType: 'wordpress_post',
          entityId: String(post.id),
          diff: { env: post.env },
        })
      }
      return post
    })
  })

  app.patch<{ Params: { name: string; id: string } }>('/projects/:name/wordpress/posts/:id', async (request) => {
    return withWordpressErrorHandling(async () => {
      const id = parsePostId(request.params.id)
      const { env, ...input } = parsePostInput(wordpressUpdatePostRequestSchema, request.body)
      const project = resolveProject(app.db, request.params.name)
      const connection = { ...requireConnection(requireStore(), project.name), fetchImpl: fetchPostWrite }
      const post = await updatePost(connection, id, input, env)
      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.post-updated',
        entityType: 'wordpress_post',
        entityId: String(post.id),
        diff: { env: post.env },
      })
      return post
    })
  })

  const parseFeaturedMediaInput = (value: unknown): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw validationError('featuredMedia must be a non-negative integer')
    }
    return value
  }

  app.post<{
    Params: { name: string }
    Body: unknown
  }>('/projects/:name/wordpress/media', {
    bodyLimit: WORDPRESS_MEDIA_UPLOAD_BODY_LIMIT,
  }, async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'publish' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const body = asRecord(request.body)
      if (!body) {
        throw validationError('Request body must be a JSON object')
      }
      const env = parseEnvInput(body.env)
      const { filename, mimeType, dataBase64, title, altText } = body
      if (typeof filename !== 'string' || !filename) {
        throw validationError('filename is required')
      }
      if (typeof mimeType !== 'string' || !mimeType) {
        throw validationError('mimeType is required')
      }
      if (typeof dataBase64 !== 'string' || !dataBase64) {
        throw validationError('dataBase64 is required')
      }
      if (title !== undefined && typeof title !== 'string') {
        throw validationError('title must be a string')
      }
      if (altText !== undefined && typeof altText !== 'string') {
        throw validationError('altText must be a string')
      }

      const decoded = decodeWordpressMediaBase64(dataBase64)
      if (!decoded.ok) {
        throw validationError(decoded.message)
      }
      const validated = validateWordpressMediaBytes(decoded.bytes, { filename, mimeType })
      if (!validated.ok) {
        throw validationError(validated.message)
      }

      const uploaded = await uploadMedia(connection, {
        filename: validated.filename,
        mimeType: validated.mimeType,
        data: decoded.bytes,
        title,
        altText,
      }, env)

      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.media-uploaded',
        entityType: 'wordpress_media',
        entityId: String(uploaded.id),
      })
      settle({ status: OutcomeStatuses.succeeded, counts: { items: 1, bytes: decoded.bytes.byteLength } })
      return uploaded
    }, wordpressFailureReason))
  })

  app.post<{
    Params: { name: string }
    Body: { title: string; slug: string; content: string; status?: string; featuredMedia?: number; env?: WordpressEnv }
  }>('/projects/:name/wordpress/pages', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'publish' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const { title, slug, content, status } = request.body ?? {}
      const featuredMedia = parseFeaturedMediaInput(request.body?.featuredMedia)
      const env = parseEnvInput(request.body?.env)
      if (!title || !slug || !content) {
        throw validationError('title, slug, and content are required')
      }
      const created = await createPage(connection, { title, slug, content, status, featuredMedia }, env)
      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.page-created',
        entityType: 'wordpress_page',
        entityId: created.slug,
      })
      settle({ status: OutcomeStatuses.succeeded, counts: { items: 1 } })
      return created
    }, wordpressFailureReason))
  })

  app.put<{
    Params: { name: string }
    Body: { currentSlug: string; title?: string; slug?: string; content?: string; status?: string; featuredMedia?: number; env?: WordpressEnv }
  }>('/projects/:name/wordpress/page', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'publish' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const currentSlug = request.body?.currentSlug?.trim()
      if (!currentSlug) {
        throw validationError('currentSlug is required')
      }
      const featuredMedia = parseFeaturedMediaInput(request.body?.featuredMedia)
      const env = parseEnvInput(request.body?.env)
      const updated = await updatePageBySlug(connection, currentSlug, {
        title: request.body?.title,
        slug: request.body?.slug,
        content: request.body?.content,
        status: request.body?.status,
        featuredMedia,
      }, env)
      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.page-updated',
        entityType: 'wordpress_page',
        entityId: currentSlug,
      })
      settle({ status: OutcomeStatuses.succeeded, counts: { items: 1 } })
      return updated
    }, wordpressFailureReason))
  })

  app.post<{
    Params: { name: string }
    Body: { slug: string; title?: string; description?: string; noindex?: boolean; env?: WordpressEnv }
  }>('/projects/:name/wordpress/page/meta', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'meta_write' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const slug = request.body?.slug?.trim()
      if (!slug) {
        throw validationError('slug is required')
      }
      const env = parseEnvInput(request.body?.env)
      const updated = await setSeoMeta(connection, slug, {
        title: request.body?.title,
        description: request.body?.description,
        noindex: request.body?.noindex,
      }, env)
      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.page-meta-updated',
        entityType: 'wordpress_page',
        entityId: slug,
      })
      settle({ status: OutcomeStatuses.succeeded, counts: { items: 1 } })
      return updated
    }, wordpressFailureReason))
  })

  app.post<{
    Params: { name: string }
    Body: {
      entries: Array<{ slug: string; title?: string; description?: string; noindex?: boolean }>
      env?: WordpressEnv
    }
  }>('/projects/:name/wordpress/pages/meta/bulk', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'meta_write' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const entries = request.body?.entries
      if (!Array.isArray(entries) || entries.length === 0) {
        throw validationError('entries array is required and must not be empty')
      }
      for (const entry of entries) {
        if (!entry.slug?.trim()) {
          throw validationError('each entry must have a slug')
        }
      }
      const env = parseEnvInput(request.body?.env)
      const result = await bulkSetSeoMeta(connection, entries, env)
      const applied = result.results.filter((r) => r.status === 'applied')
      if (applied.length > 0) {
        writeAuditLog(app.db, {
          projectId: project.id,
          actor: 'api',
          action: 'wordpress.page-meta-updated',
          entityType: 'wordpress_page',
          entityId: `bulk(${applied.map((r) => r.slug).join(',')})`,
        })
      }
      settle(metaWriteOutcome(result.results))
      return result
    }, wordpressFailureReason))
  })

  app.get<{
    Params: { name: string }
    Querystring: { slug?: string; env?: string }
  }>('/projects/:name/wordpress/schema', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const slug = request.query?.slug?.trim()
      if (!slug) {
        throw validationError('slug is required')
      }
      const env = parseEnvInput(request.query?.env)
      return getPageSchema(connection, slug, env)
    })
  })

  app.post<{
    Params: { name: string }
    Body: { slug: string; type?: string; json: string; env?: WordpressEnv }
  }>('/projects/:name/wordpress/schema/manual', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'schema_deploy' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const slug = request.body?.slug?.trim()
      const json = request.body?.json
      if (!slug || !json) {
        throw validationError('slug and json are required')
      }
      const env = parseEnvInput(request.body?.env)
      const manual = await buildManualSchemaUpdate(connection, slug, { type: request.body?.type, json }, env)
      settle(MANUAL_ASSIST_OUTCOME)
      return manual
    }, wordpressFailureReason))
  })

  app.post<{
    Params: { name: string }
    Body: { profile: SchemaProfileFile; env?: WordpressEnv }
  }>('/projects/:name/wordpress/schema/deploy', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'schema_deploy' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const profile = request.body?.profile
      if (!profile?.business?.name || !profile?.pages || Object.keys(profile.pages).length === 0) {
        throw validationError('profile with business.name and non-empty pages is required')
      }
      const env = parseEnvInput(request.body?.env)
      const deployed = await deploySchemaFromProfile(connection, profile, env)
      settle(schemaDeployOutcome(deployed.results))
      return deployed
    }, wordpressFailureReason))
  })

  app.get<{
    Params: { name: string }
    Querystring: { env?: string }
  }>('/projects/:name/wordpress/schema/status', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const env = parseEnvInput(request.query?.env)
      return getSchemaStatus(connection, env)
    })
  })

  app.get<{
    Params: { name: string }
    Querystring: { env?: string }
  }>('/projects/:name/wordpress/llms-txt', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const env = parseEnvInput(request.query?.env)
      return getLlmsTxt(connection, env)
    })
  })

  app.post<{
    Params: { name: string }
    Body: { content: string; env?: WordpressEnv }
  }>('/projects/:name/wordpress/llms-txt/manual', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'llms_txt' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      const content = request.body?.content
      if (!content) {
        throw validationError('content is required')
      }
      const env = parseEnvInput(request.body?.env)
      const manual = await buildManualLlmsTxtUpdate(connection, content, env)
      settle(MANUAL_ASSIST_OUTCOME)
      return manual
    }, wordpressFailureReason))
  })

  app.get<{
    Params: { name: string }
    Querystring: { env?: string }
  }>('/projects/:name/wordpress/audit', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const env = parseEnvInput(request.query?.env)
      return runAudit(connection, env)
    })
  })

  app.get<{ Params: { name: string }; Querystring: { slug?: string } }>('/projects/:name/wordpress/diff', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)
      const slug = request.query?.slug?.trim()
      if (!slug) {
        throw validationError('slug is required')
      }
      return diffPageAcrossEnvironments(connection, slug)
    })
  })

  app.get<{ Params: { name: string } }>('/projects/:name/wordpress/staging/status', async (request) => {
    return withWordpressErrorHandling(async () => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name)

      const plugins = await listActivePlugins(connection, 'live')
      return {
        stagingConfigured: Boolean(connection.stagingUrl),
        stagingUrl: connection.stagingUrl ?? null,
        wpStagingActive: Boolean(plugins?.some((plugin: string) => plugin.includes('wp-staging'))),
        adminUrl: getWpStagingAdminUrl(connection.url),
      }
    })
  })

  app.post<{ Params: { name: string } }>('/projects/:name/wordpress/staging/push', async (request) => {
    return withWordpressErrorHandling(async () => withFeatureOutcome(app, { feature: 'wordpress', operation: 'publish' }, async (settle) => {
      const store = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = requireConnection(store, project.name, settle)
      if (!connection.stagingUrl) {
        throw validationError('No staging URL configured for this project. Reconnect with --staging-url before using staging push.')
      }
      const manual = await buildManualStagingPush(connection)
      settle(MANUAL_ASSIST_OUTCOME)
      return manual
    }, wordpressFailureReason))
  })

  // POST /projects/:name/wordpress/onboard — compound onboarding command
  app.post<{
    Params: { name: string }
    Body: {
      url: string
      username: string
      appPassword: string
      stagingUrl?: string
      defaultEnv?: WordpressEnv
      profile?: SchemaProfileFile
      skipSchema?: boolean
      skipSubmit?: boolean
    }
  }>('/projects/:name/wordpress/onboard', async (request) => {
    // Onboarding's first step is a connection; the steps after it are not.
    const attempt = startConnectionAttempt(app, { integration: 'wordpress', action: 'connect' })
    return withWordpressErrorHandling(async () => {
    const store = requireStore()

    const project = resolveProject(app.db, request.params.name)
    const { url, username, appPassword, stagingUrl, profile, skipSchema, skipSubmit } = request.body ?? {}

    if (!url || !username || !appPassword) {
      throw validationError('url, username, and appPassword are required')
    }

    const defaultEnv = parseEnvInput(request.body?.defaultEnv, 'defaultEnv')
      ?? (stagingUrl ? 'staging' : 'live')

    if (defaultEnv === 'staging' && !stagingUrl) {
      throw validationError('defaultEnv "staging" requires stagingUrl')
    }

    const connect = prepareConnection(store, project, { url, stagingUrl, username, appPassword, defaultEnv }, attempt)
    // SSRF guard (see /connect): block private/loopback/metadata targets before
    // the connect step issues any credentialed fetch.
    await assertWordpressUrlAllowed(url, 'url', attempt)
    if (stagingUrl) await assertWordpressUrlAllowed(stagingUrl, 'stagingUrl', attempt)

    type StepResult = { name: string; status: 'completed' | 'skipped' | 'failed'; summary?: string; error?: string }
    const steps: StepResult[] = []
    let connection: WordpressClientConnection | null = null
    let pageUrls: string[] = []

    // Step 1: Connect
    try {
      connection = await connect()
      writeAuditLog(app.db, {
        projectId: project.id,
        actor: 'api',
        action: 'wordpress.connected',
        entityType: 'wordpress_connection',
        entityId: project.name,
      })
      steps.push({ name: 'connect', status: 'completed', summary: `Connected to ${url}` })
      attempt.succeeded()
    } catch (err) {
      attempt.failed(err, wordpressFailureReason(err))
      const msg = describeError(err)
      steps.push({ name: 'connect', status: 'failed', error: msg })
      return { projectName: project.name, steps }
    }

    // Step 2: Audit
    let auditIssues: Array<{ slug: string; code: string }> = []
    let auditPages: Array<{ slug: string; title: string }> = []
    try {
      const audit = await runAudit(connection)
      const issueCount = audit.issues?.length ?? 0
      const pageCount = audit.pages?.length ?? 0
      auditIssues = audit.issues
      auditPages = audit.pages

      // Get proper permalink URLs from listPages (handles hierarchical slugs + custom permalinks)
      const pageSummaries = await listPages(connection)
      pageUrls = pageSummaries
        .map((p) => p.link)
        .filter((link): link is string => typeof link === 'string' && link.length > 0)

      steps.push({ name: 'audit', status: 'completed', summary: `${pageCount} pages audited, ${issueCount} issues` })
    } catch (err) {
      const msg = describeError(err)
      steps.push({ name: 'audit', status: 'failed', error: msg })
      return { projectName: project.name, steps }
    }

    // Step 3: Set meta (bulk, for pages missing title/description)
    // Build entries with the page title as a fallback value for missing SEO fields
    const metaStartedAt = Date.now()
    const reportMetaStep = (outcome: FeatureOutcome) => reportFeatureOutcome(app, { feature: 'wordpress', operation: 'meta_write' }, {
      ...outcome, durationBucket: bucketDuration(Date.now() - metaStartedAt),
    })
    try {
      const metaEntries: Array<{ slug: string; title?: string; description?: string }> = []
      for (const issue of auditIssues) {
        if (issue.code === 'missing-meta-description' || issue.code === 'missing-seo-title') {
          const existing = metaEntries.find((e) => e.slug === issue.slug)
          const page = auditPages.find((p) => p.slug === issue.slug)
          if (!existing) {
            metaEntries.push({
              slug: issue.slug,
              title: issue.code === 'missing-seo-title' ? (page?.title ?? issue.slug) : undefined,
              description: issue.code === 'missing-meta-description' ? (page?.title ?? issue.slug) : undefined,
            })
          } else {
            if (issue.code === 'missing-seo-title' && !existing.title) {
              existing.title = page?.title ?? issue.slug
            }
            if (issue.code === 'missing-meta-description' && !existing.description) {
              existing.description = page?.title ?? issue.slug
            }
          }
        }
      }
      if (metaEntries.length === 0) {
        steps.push({ name: 'set-meta', status: 'skipped', summary: 'No pages with missing meta found' })
        reportMetaStep({ status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA })
      } else {
        const result = await bulkSetSeoMeta(connection, metaEntries)
        reportMetaStep(metaWriteOutcome(result.results))
        const applied = result.results.filter((r) => r.status === 'applied').length
        const manual = result.results.filter((r) => r.status === 'manual').length
        const skipped = result.results.filter((r) => r.status === 'skipped').length
        steps.push({
          name: 'set-meta',
          status: 'completed',
          summary: `${applied} applied, ${manual} manual-assist, ${skipped} skipped`,
        })
      }
    } catch (err) {
      const msg = describeError(err)
      steps.push({ name: 'set-meta', status: 'failed', error: msg })
      reportMetaStep(failedOutcome(err, wordpressFailureReason(err)))
      return { projectName: project.name, steps }
    }

    // Step 4: Schema deploy (if profile provided and not skipped)
    if (skipSchema || !profile) {
      steps.push({
        name: 'schema-deploy',
        status: 'skipped',
        summary: skipSchema ? 'Skipped via --skip-schema' : 'No --profile provided',
      })
    } else {
      const schemaStartedAt = Date.now()
      const reportSchemaStep = (outcome: FeatureOutcome) => reportFeatureOutcome(app, { feature: 'wordpress', operation: 'schema_deploy' }, {
        ...outcome, durationBucket: bucketDuration(Date.now() - schemaStartedAt),
      })
      try {
        if (!profile.business?.name || !profile.pages || Object.keys(profile.pages).length === 0) {
          steps.push({ name: 'schema-deploy', status: 'skipped', summary: 'Profile missing business.name or pages' })
          reportSchemaStep({ status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.VALIDATION })
        } else {
          const result = await deploySchemaFromProfile(connection, profile)
          reportSchemaStep(schemaDeployOutcome(result.results))
          const deployed = result.results.filter((r) => r.status === 'deployed').length
          const stripped = result.results.filter((r) => r.status === 'stripped').length
          const skipped = result.results.filter((r) => r.status === 'skipped').length
          steps.push({
            name: 'schema-deploy',
            status: 'completed',
            summary: `${deployed} deployed, ${stripped} stripped (manual-assist), ${skipped} skipped`,
          })
        }
      } catch (err) {
        const msg = describeError(err)
        steps.push({ name: 'schema-deploy', status: 'failed', error: msg })
        reportSchemaStep(failedOutcome(err, wordpressFailureReason(err)))
        return { projectName: project.name, steps }
      }
    }

    // Step 5 & 6: Submit URLs to Google/Bing (via app.inject)
    if (skipSubmit || pageUrls.length === 0) {
      const reason = skipSubmit ? 'Skipped via --skip-submit' : 'No page URLs to submit'
      steps.push({ name: 'google-submit', status: 'skipped', summary: reason })
      steps.push({ name: 'bing-submit', status: 'skipped', summary: reason })
    } else {
      // Step 5: Google submit
      try {
        const authHeader = request.headers.authorization
        const googleRes = await app.inject({
          method: 'POST',
          url: `${opts.routePrefix ?? '/api/v1'}/projects/${encodeURIComponent(project.name)}/google/indexing/request`,
          payload: { urls: pageUrls },
          headers: authHeader ? { authorization: authHeader } : {},
        })
        if (googleRes.statusCode === 200) {
          const body = JSON.parse(googleRes.body) as IndexingSuccessBody
          const succeeded = body.results?.filter((r) => r.status === 'success').length ?? 0
          steps.push({ name: 'google-submit', status: 'completed', summary: `${succeeded}/${pageUrls.length} URLs submitted` })
        } else {
          const body = JSON.parse(googleRes.body) as IndexingErrorBody
          const msg = body.message ?? body.error ?? `HTTP ${googleRes.statusCode}`
          // Treat "not configured" as skipped, not failed
          if (googleRes.statusCode === 400 || googleRes.statusCode === 404) {
            steps.push({ name: 'google-submit', status: 'skipped', summary: msg })
          } else {
            steps.push({ name: 'google-submit', status: 'failed', error: msg })
          }
        }
      } catch (err) {
        const msg = describeError(err)
        steps.push({ name: 'google-submit', status: 'skipped', summary: `Google not available: ${msg}` })
      }

      // Step 6: Bing submit
      try {
        const authHeader = request.headers.authorization
        const bingRes = await app.inject({
          method: 'POST',
          url: `${opts.routePrefix ?? '/api/v1'}/projects/${encodeURIComponent(project.name)}/bing/request-indexing`,
          payload: { urls: pageUrls },
          headers: authHeader ? { authorization: authHeader } : {},
        })
        if (bingRes.statusCode === 200) {
          const body = JSON.parse(bingRes.body) as IndexingSuccessBody
          const succeeded = body.results?.filter((r) => r.status === 'success').length ?? 0
          steps.push({ name: 'bing-submit', status: 'completed', summary: `${succeeded}/${pageUrls.length} URLs submitted` })
        } else {
          const body = JSON.parse(bingRes.body) as IndexingErrorBody
          const msg = body.message ?? body.error ?? `HTTP ${bingRes.statusCode}`
          if (bingRes.statusCode === 400 || bingRes.statusCode === 404) {
            steps.push({ name: 'bing-submit', status: 'skipped', summary: msg })
          } else {
            steps.push({ name: 'bing-submit', status: 'failed', error: msg })
          }
        }
      } catch (err) {
        const msg = describeError(err)
        steps.push({ name: 'bing-submit', status: 'skipped', summary: `Bing not available: ${msg}` })
      }
    }

    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: 'wordpress.onboarded',
      entityType: 'wordpress_connection',
      entityId: project.name,
    })

    return { projectName: project.name, steps }
    }, attempt) // end withWordpressErrorHandling
  })
}

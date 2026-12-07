import {
  forbidden,
  internalError,
  integrationNotConnected,
  normalizeHostname,
  notFound,
  operationInProgress,
  providerAuthError,
  providerError,
  providerRateLimited,
  redactKnownSecrets,
  sameWebflowConnection,
  validationError,
  WEBFLOW_LIVE_READ_SCOPE,
  WEBFLOW_WRITE_SCOPE,
  webflowConnectRequestSchema,
  webflowMetaDtoSchema,
  webflowMetaRequestSchema,
  webflowWriteScopeSchema,
  type WebflowConnectionRecord,
  type WebflowStatusDto,
} from '@canonry/canonry-contracts'
import { createWebflowClient, WebflowApiError, type WebflowSite } from '@canonry/canonry-integration-webflow'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { requireAdminSession, requirePaidReadScope, requireScope } from './auth.js'
import { createGuardedFetch } from './guarded-fetch.js'
import { resolveProject, writeAuditLog } from './helpers.js'
import { webflowDomain } from './webflow-evidence.js'
import { editWebflowPageMetadata } from './webflow-page-meta.js'

export interface WebflowConnectionStore {
  get(projectName: string): WebflowConnectionRecord | undefined
  set(projectName: string, record: WebflowConnectionRecord): void
  remove(projectName: string): boolean
  /** Only update the same credential and keep the newest successful read. */
  markRead(projectName: string, expectedConnection: WebflowConnectionRecord, readAt: string): void
}

interface WebflowRoutesOptions {
  webflowConnectionStore?: WebflowConnectionStore
}

type WebflowCredential = Pick<WebflowConnectionRecord, 'siteId' | 'token'>
type ConnectedStatus = Extract<WebflowStatusDto, { connected: true }>
type Locale = NonNullable<NonNullable<WebflowSite['locales']>['primary']>
type ProjectIdentity = { id: string; name: string }

const fetchWebflow = createGuardedFetch({ honorErrorRedirect: true })

export function createGuardedWebflowClient(connection: WebflowCredential) {
  return createWebflowClient({ ...connection, fetchImpl: fetchWebflow })
}

/** Verify both read scopes before confirming that the connection works. */
export async function probeWebflowConnection(connection: WebflowCredential): Promise<{ site: WebflowSite; collectionCount: number }> {
  const client = createGuardedWebflowClient(connection)
  const site = await client.getSite()
  if (site.id.toLowerCase() !== connection.siteId.toLowerCase()) throw new WebflowApiError('upstream')
  const { total: collectionCount } = await client.listCollections({ cap: 1 })
  return { site, collectionCount }
}

export function webflowProviderError(error: WebflowApiError, siteId: string) {
  const details = { kind: error.kind, upstreamStatus: error.status }
  switch (error.kind) {
    case 'auth': return providerAuthError(error.message, details)
    case 'scope': return forbidden(error.message, details)
    case 'validation': return validationError(error.message, details)
    case 'not_found': return notFound('Webflow resource', siteId)
    case 'rate_limited': return providerRateLimited(error.message, { ...details, retryAfterMs: error.retryAfterMs })
    case 'conflict':
    case 'unknown_outcome':
    case 'upstream':
      return providerError(error.message, details)
  }
}

async function probeForRoute(connection: WebflowCredential) {
  try {
    return await probeWebflowConnection(connection)
  } catch (error) {
    if (!(error instanceof WebflowApiError)) throw internalError('The Webflow connection check failed')
    if (error.kind === 'scope') throw forbidden(error.message, {
      kind: error.kind, upstreamStatus: error.status, requiredReadScopes: ['sites:read', 'cms:read'],
    })
    throw webflowProviderError(error, connection.siteId)
  }
}

export function requireWebflowReadAccess(request: FastifyRequest) {
  requireAdminSession(request)
  requirePaidReadScope(request, [WEBFLOW_LIVE_READ_SCOPE, WEBFLOW_WRITE_SCOPE], 'This API key was not granted access to live Webflow reads.')
}

export function webflowStoreCall<T>(action: () => T): T {
  try {
    return action()
  } catch {
    // Config and storage errors can quote the secret or the source text.
    throw internalError('Could not access the Webflow connection configuration')
  }
}

function connectionFor(store: WebflowConnectionStore | undefined, project: ProjectIdentity) {
  const stored = webflowStoreCall(() => store?.get(project.name))
  return stored?.projectId === project.id ? stored : undefined
}

function connectionChanged() {
  return operationInProgress('The Webflow connection changed during the read. Retry with the current connection.')
}

function statusFor(projectName: string, connection: WebflowConnectionRecord, site: WebflowSite, collectionCount: number): ConnectedStatus {
  const { token } = connection
  const clean = (value?: string | null) => value == null ? null : redactKnownSecrets(value, [token])
  const describeLocale = (locale: Locale) => ({
    id: clean(locale.id), cmsLocaleId: clean(locale.cmsLocaleId),
    displayName: clean(locale.displayName), tag: clean(locale.tag),
    subdirectory: clean(locale.subdirectory), enabled: locale.enabled ?? null,
  })
  const customDomains = (site.customDomains ?? []).flatMap((entry) => {
    const host = entry.url && webflowDomain(entry.url)
    if (!host?.includes('.') || host.includes(token.toLowerCase())) return []
    return [{ id: redactKnownSecrets(entry.id, [token]), host, lastPublished: clean(entry.lastPublished) }]
  })
  const customHosts = [...new Set(customDomains.map((domain) => domain.host))]
  const shortName = clean(site.shortName)
  const stageLabel = shortName && normalizeHostname(shortName)
  const stagingDomain = stageLabel && !stageLabel.includes('.') ? `${stageLabel}.webflow.io` : null
  const candidates = [...new Set(stagingDomain ? [...customHosts, stagingDomain] : customHosts)]
  const lastPublished = clean(site.lastPublished)

  return {
    status: 'connected',
    connected: true,
    projectName,
    siteId: connection.siteId,
    displayName: clean(site.displayName),
    shortName,
    webflowDomain: stagingDomain,
    customDomains,
    locales: { primary: site.locales?.primary ? describeLocale(site.locales.primary) : null, secondary: (site.locales?.secondary ?? []).map(describeLocale) },
    publication: {
      status: lastPublished ? 'reported_published' : site.lastPublished === null ? 'reported_unpublished' : 'unknown',
      lastPublished,
      delivery: 'unverified',
    },
    domainSelection: {
      status: customHosts.length > 1 ? 'ambiguous' : customHosts.length ? 'selection_required' : 'unavailable',
      candidates,
      selectedHost: null,
      reason: customHosts.length
        ? 'Choose a custom domain before running public URL checks. Webflow did not supply a verified primary host.'
        : 'The site reports no custom domain. Public URL checks require an explicit public host.',
    },
    mappedCollection: connection.mappedCollection,
    collectionCount,
    lastReadAt: connection.lastReadAt,
    lastWriteAt: connection.lastWriteAt,
    writeScopes: webflowWriteScopeSchema.options.map((scope) => {
      const lastUsedAt = connection.writeScopeLastUsedAt[scope] ?? null
      return { scope, status: lastUsedAt ? 'verified' : 'unverified', lastUsedAt }
    }),
    reads: [
      { resource: 'site', requiredScope: 'sites:read', status: 'verified' },
      { resource: 'collections', requiredScope: 'cms:read', status: 'verified' },
      { resource: 'pages', requiredScope: 'pages:read', status: 'unverified' },
      { resource: 'assets', requiredScope: 'assets:read', status: 'unverified' },
    ],
    nextRead: { resource: 'collections', requiredScope: 'cms:read' },
  }
}

function disconnected(projectName: string): WebflowStatusDto {
  return { status: 'not_connected', connected: false, projectName }
}

export async function webflowRoutes(app: FastifyInstance, opts: WebflowRoutesOptions) {
  const store = opts.webflowConnectionStore
  const requireStore = () => {
    if (!store) throw validationError('Webflow connection storage is not configured for this deployment')
    return store
  }
  const writeOptions = { config: { writeScope: WEBFLOW_WRITE_SCOPE } }

  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/webflow/connect', { ...writeOptions, bodyLimit: 8192 }, async (request): Promise<WebflowStatusDto> => {
    requireAdminSession(request)
    requireScope(request, WEBFLOW_WRITE_SCOPE)
    const activeStore = requireStore()
    const project = resolveProject(app.db, request.params.name)
    const body = webflowConnectRequestSchema.safeParse(request.body)
    if (!body.success) throw validationError('A valid Webflow site ID and site token are required')
    const siteId = body.data.siteId.toLowerCase()
    const { token } = body.data
    if (token.toLowerCase() === siteId) throw validationError('Supply the site token in the token field')
    const existing = connectionFor(activeStore, project)
    const { site, collectionCount } = await probeForRoute({ siteId, token })
    if (resolveProject(app.db, project.name).id !== project.id
      || !sameWebflowConnection(existing, connectionFor(activeStore, project))) throw connectionChanged()

    const sameCredential = existing?.siteId === siteId && existing.token === token ? existing : undefined
    const now = new Date().toISOString()
    const connection: WebflowConnectionRecord = {
      projectId: project.id,
      siteId,
      token,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastReadAt: now,
      lastWriteAt: sameCredential?.lastWriteAt ?? null,
      mappedCollection: existing?.siteId === siteId ? existing.mappedCollection : null,
      writeScopeLastUsedAt: sameCredential?.writeScopeLastUsedAt ?? {},
    }
    webflowStoreCall(() => activeStore.set(project.name, connection))
    writeAuditLog(app.db, {
      projectId: project.id, actor: 'api', action: 'webflow.connected', entityType: 'webflow_connection', entityId: project.name,
    })

    return statusFor(project.name, connection, site, collectionCount)
  })

  app.get<{ Params: { name: string } }>('/projects/:name/webflow/status', { config: { paidRead: true } }, async (request): Promise<WebflowStatusDto> => {
    requireWebflowReadAccess(request)
    const project = resolveProject(app.db, request.params.name)
    const connection = connectionFor(store, project)
    if (!store || !connection) return disconnected(project.name)

    const { site, collectionCount } = await probeForRoute(connection)
    if (resolveProject(app.db, project.name).id !== project.id) throw connectionChanged()
    const current = connectionFor(store, project)
    if (!current) return disconnected(project.name)
    if (!sameWebflowConnection(connection, current)) throw connectionChanged()

    webflowStoreCall(() => store.markRead(project.name, connection, new Date().toISOString()))
    return statusFor(project.name, connectionFor(store, project) ?? current, site, collectionCount)
  })

  const runningMetaWrites = new Set<string>()
  function registerMetadata(dryRun: boolean) {
    const path = dryRun ? 'page-meta/preview' : 'page-meta'
    app.post<{ Params: { name: string }; Body: unknown }>(`/projects/:name/webflow/${path}`, {
      config: writeOptions.config,
      bodyLimit: 256 * 1024,
    }, async request => {
      requireAdminSession(request)
      requireScope(request, WEBFLOW_WRITE_SCOPE)
      const activeStore = requireStore()
      const project = resolveProject(app.db, request.params.name)
      const connection = connectionFor(activeStore, project)
      if (!connection) throw integrationNotConnected('Connect Webflow before editing this project’s page settings.')
      const result = webflowMetaRequestSchema.safeParse(request.body)
      if (!result.success) throw validationError('Invalid Webflow metadata changes', {
        fields: result.error.issues.map(issue => issue.path.join('.')),
      })
      const assertCurrent = () => {
        if (resolveProject(app.db, project.name).id !== project.id
          || !sameWebflowConnection(connection, connectionFor(activeStore, project))) throw connectionChanged()
      }
      if (!dryRun) {
        if (runningMetaWrites.has(project.id)) throw operationInProgress('A Webflow metadata write is already running for this project.')
        runningMetaWrites.add(project.id)
      }
      try {
        const dto = await editWebflowPageMetadata({
          client: createGuardedWebflowClient(connection), siteId: connection.siteId, token: connection.token, pages: result.data.pages,
          dryRun, assertCurrent,
          onWrite: pageId => {
            assertCurrent()
            const current = connectionFor(activeStore, project)!
            const at = new Date().toISOString()
            webflowStoreCall(() => activeStore.set(project.name, {
              ...current, lastWriteAt: at, writeScopeLastUsedAt: { ...current.writeScopeLastUsedAt, 'pages:write': at },
            }))
            writeAuditLog(app.db, { projectId: project.id, actor: 'api', action: 'webflow.page-meta-updated',
              entityType: 'webflow_page', entityId: pageId })
          },
        })
        if (!dryRun) webflowStoreCall(() => activeStore.markRead(project.name, connection, new Date().toISOString()))
        const encoded = JSON.stringify(dto)
        const redacted = redactKnownSecrets(encoded, [connection.token])
        return redacted === encoded ? dto : webflowMetaDtoSchema.parse(JSON.parse(redacted))
      } catch (error) {
        if (error instanceof WebflowApiError) throw webflowProviderError(error, connection.siteId)
        throw error
      } finally {
        if (!dryRun) runningMetaWrites.delete(project.id)
      }
    })
  }
  registerMetadata(true)
  registerMetadata(false)

  app.delete<{ Params: { name: string } }>('/projects/:name/webflow/disconnect', writeOptions, async (request, reply) => {
    requireAdminSession(request)
    requireScope(request, WEBFLOW_WRITE_SCOPE)
    const activeStore = requireStore()
    const project = resolveProject(app.db, request.params.name)
    if (connectionFor(activeStore, project) && webflowStoreCall(() => activeStore.remove(project.name))) {
      writeAuditLog(app.db, {
        projectId: project.id, actor: 'api', action: 'webflow.disconnected', entityType: 'webflow_connection', entityId: project.name,
      })
    }
    return reply.status(204).send()
  })
}

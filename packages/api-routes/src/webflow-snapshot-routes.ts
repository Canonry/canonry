import {
  integrationNotConnected,
  operationInProgress,
  sameWebflowConnection,
  validationError,
  WEBFLOW_SYNC_SCOPE,
  webflowChangesQuerySchema,
  webflowSeoContextQuerySchema,
  webflowSyncRequestSchema,
} from '@canonry/canonry-contracts'
import { WebflowSnapshotRepository } from '@canonry/canonry-db'
import { WebflowApiError } from '@canonry/canonry-integration-webflow'
import type { FastifyInstance } from 'fastify'
import type { ZodType } from 'zod'
import { requireAdminSession, requirePaidReadScope, requireScope } from './auth.js'
import { resolveProject } from './helpers.js'
import { createWebflowReadService } from './webflow-read-service.js'
import { readWebflowPublicHtml } from './webflow-seo-html.js'
import { captureWebflowSeoProjectSignals, captureWebflowSeoSignals } from './webflow-seo-signals.js'
import { readWebflowChanges, readWebflowSeoContext } from './webflow-snapshot-reads.js'
import { webflowSnapshotSourceRevision } from './webflow-snapshot-source-revision.js'
import { collectWebflowSnapshot, webflowSnapshotDto } from './webflow-sync.js'
import {
  createGuardedWebflowClient,
  webflowProviderError,
  webflowStoreCall,
  type WebflowConnectionStore,
} from './webflow.js'

type QueryParams = Record<string, unknown>

function parse<T>(schema: ZodType<T>, input: unknown): T {
  const data = schema.safeParse(input)
  if (!data.success) throw validationError('Invalid Webflow snapshot options', {
    fields: data.error.issues.map(issue => issue.path.join('.')),
  })
  return data.data
}

function parseQuery<T>(schema: ZodType<T>, query: QueryParams): T {
  const limit = query.limit
  const include = query.include
  const values: unknown[] = include === undefined ? [] : Array.isArray(include) ? include : [include]
  return parse(schema, {
    ...query,
    ...(typeof limit === 'string' && /^\d+$/.test(limit) ? { limit: Number(limit) } : {}),
    ...(include === undefined ? {} : {
      include: values.flatMap(value => typeof value === 'string' ? value.split(',').map(section => section.trim()) : [value]),
    }),
  })
}

export async function webflowSnapshotRoutes(app: FastifyInstance, opts: { webflowConnectionStore?: WebflowConnectionStore }) {
  const repo = new WebflowSnapshotRepository(app.db)
  const store = opts.webflowConnectionStore
  function requireConnection(projectName: string) {
    const project = resolveProject(app.db, projectName)
    const connection = webflowStoreCall(() => store?.get(project.name))
    if (!store || connection?.projectId !== project.id) {
      throw integrationNotConnected('Connect Webflow for this project before reading or collecting snapshots.')
    }
    return {
      project, connection, store, access: { projectId: project.id, siteId: connection.siteId, connectionCreatedAt: connection.createdAt },
    }
  }

  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/webflow/sync',
    { config: { writeScope: WEBFLOW_SYNC_SCOPE }, bodyLimit: 8192 }, async (request) => {
      requireAdminSession(request)
      requireScope(request, WEBFLOW_SYNC_SCOPE)
      requirePaidReadScope(request, [WEBFLOW_SYNC_SCOPE], 'This API key was not granted access to Webflow snapshot collection.')
      const body = parse(webflowSyncRequestSchema, request.body ?? {})
      const { project, connection, access, store: activeStore } = requireConnection(request.params.name)
      const now = new Date().toISOString()
      const claimInput = {
        scope: { ...access, localeId: body.localeId ?? null, host: body.host?.toLowerCase() ?? null },
        full: body.full, resume: body.resume, now,
        analysisRevision: body.resume === undefined ? webflowSnapshotSourceRevision(app.db, project.id, now) : undefined,
      }
      const terminal = repo.terminalResume(claimInput)
      if (terminal) return { snapshot: webflowSnapshotDto(terminal), resume: null, retryAt: null }
      const claim = repo.claim(claimInput)
      const assertCurrentConnection = () => {
        const current = webflowStoreCall(() => activeStore.get(project.name))
        if (resolveProject(app.db, project.name).id !== project.id || !sameWebflowConnection(connection, current)) {
          throw operationInProgress('The Webflow connection changed during collection. Start a sync with the current connection.')
        }
      }

      const read = { successful: false }
      try {
        const dto = await collectWebflowSnapshot({
          repo, claim, token: connection.token, assertCurrentConnection,
          inventory: async query => {
            const client = createGuardedWebflowClient(connection)
            const service = await createWebflowReadService(project, connection.siteId, client, { propagateRateLimit: true })
            const inventory = await service.readInventory(query)
            read.successful = true
            return inventory
          },
          publicRead: async url => readWebflowPublicHtml({ url, allowedHosts: [new URL(url).hostname] }),
          captureAnalysis: (urls, capturedAt, expectedRevision, includeProject) => app.db.transaction(() => {
            const currentRevision = webflowSnapshotSourceRevision(app.db, project.id, capturedAt)
            if (expectedRevision !== currentRevision) return { signals: {}, sourceChanged: true }
            const source = { projectId: project.id, capturedAt }
            return {
              signals: captureWebflowSeoSignals(app.db, { ...source, urls }),
              projectSignals: includeProject ? captureWebflowSeoProjectSignals(app.db, source) : undefined,
              sourceChanged: false,
            }
          }),
        })
        if (read.successful) webflowStoreCall(() => activeStore.markRead(project.name, connection, new Date().toISOString()))
        return dto
      } catch (error) {
        if (error instanceof WebflowApiError) throw webflowProviderError(error, connection.siteId)
        throw error
      }
    })

  app.get<{ Params: { name: string }; Querystring: QueryParams }>('/projects/:name/webflow/seo-context', async (request) => {
    const query = parseQuery(webflowSeoContextQuerySchema, request.query)
    const { project, access } = requireConnection(request.params.name)
    return readWebflowSeoContext(repo, { ...access, localeId: query.localeId ?? null, host: query.host?.toLowerCase() ?? null }, project.name, query)
  })

  app.get<{ Params: { name: string }; Querystring: QueryParams }>('/projects/:name/webflow/changes', async (request) => {
    const query = parseQuery(webflowChangesQuerySchema, request.query)
    const { access } = requireConnection(request.params.name)
    return readWebflowChanges(repo, { ...access, localeId: null, host: null }, query)
  })
}

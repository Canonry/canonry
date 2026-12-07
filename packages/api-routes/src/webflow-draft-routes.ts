import {
  AppError, conflict, integrationNotConnected, operationInProgress, redactKnownSecrets, sameWebflowConnection,
  validationError, WEBFLOW_WRITE_SCOPE, webflowCreateDraftSchema, webflowDraftPreviewQuerySchema,
  webflowSchemaCheckQuerySchema, webflowResourceIdSchema, webflowUpdateDraftSchema, type WebflowConnectionRecord,
} from '@canonry/canonry-contracts'
import { WebflowApiError } from '@canonry/canonry-integration-webflow'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { ZodType } from 'zod'
import { requireAdminSession, requireScope } from './auth.js'
import { resolveProject, writeAuditLog } from './helpers.js'
import { createWebflowDraft, previewWebflowDraft, updateWebflowDraft } from './webflow-drafts.js'
import { createWebflowReadService } from './webflow-read-service.js'
import { readWebflowSchemaCheck } from './webflow-schema-check.js'
import { createGuardedWebflowClient, requireWebflowReadAccess, recordWebflowWriteAcknowledgement, webflowProviderError, webflowStoreCall, type WebflowConnectionStore } from './webflow.js'

function validated<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw validationError('Invalid Webflow draft options.', { fields: parsed.error.issues.map(row => row.path.join('.')) })
  return parsed.data
}

function serializedSafe<T>(value: T, token: string): T {
  const json = JSON.stringify(value)
  const redacted = redactKnownSecrets(json, [token, encodeURIComponent(token)])
  return redacted === json ? value : JSON.parse(redacted) as T
}

export function createWebflowDraftRouteContext(app: FastifyInstance, store: WebflowConnectionStore | undefined, projectName: string) {
  const project = resolveProject(app.db, projectName)
  const connection = webflowStoreCall(() => store?.get(project.name))
  if (!store || connection?.projectId !== project.id) throw integrationNotConnected('Connect Webflow for this project before editing or previewing drafts.')
  const secrets = [connection.token, encodeURIComponent(connection.token)]
  const assertCurrent = () => {
    const latest = webflowStoreCall(() => store.get(project.name))
    if (resolveProject(app.db, project.name).id !== project.id || !sameWebflowConnection(connection, latest)
      || !sameMapping(connection, latest)) {
      throw operationInProgress('The Webflow connection or field mapping changed. Review the current draft before retrying.')
    }
    return latest!
  }
  return {
    db: app.db, project, projectName: project.name, client: createGuardedWebflowClient(connection), connection, assertCurrent,
    reportAcknowledgedWrite(itemId: string, operation: 'create' | 'update') {
      recordWebflowWriteAcknowledgement(app.db, project.id, 'webflow.draft-' + operation + '-acknowledged',
        'webflow_item', redactKnownSecrets(itemId, secrets))
    },
    reportWrite(itemId: string, operation: 'created' | 'updated' | 'published' | 'unpublished') {
      const latest = assertCurrent()
      const now = new Date().toISOString()
      webflowStoreCall(() => store.set(project.name, {
        ...latest, updatedAt: now, lastReadAt: now, lastWriteAt: now,
        writeScopeLastUsedAt: { ...latest.writeScopeLastUsedAt, 'cms:write': now },
      }))
      writeAuditLog(app.db, { projectId: project.id, action: 'webflow.draft-' + operation, actor: 'api',
        entityType: 'webflow_item', entityId: redactKnownSecrets(itemId, secrets),
      })
    },
    reportRead() {
      assertCurrent()
      webflowStoreCall(() => store.markRead(project.name, connection, new Date().toISOString()))
    },
  }
}

export async function webflowDraftRoutes(app: FastifyInstance, opts: { webflowConnectionStore?: WebflowConnectionStore }) {
  const active = (projectName: string) => createWebflowDraftRouteContext(app, opts.webflowConnectionStore, projectName)

  async function withContext<T>(projectName: string, input: unknown, run: (context: ReturnType<typeof active>) => Promise<T>): Promise<T> {
    const context = active(projectName)
    const { token, siteId } = context.connection
    const json = JSON.stringify(input)
    if (redactKnownSecrets(json, [token, encodeURIComponent(token)]) !== json) throw validationError('Draft requests must not contain credentials.')
    try {
      return serializedSafe(await run(context), token)
    } catch (error) {
      if (error instanceof AppError && error.details) {
        throw new AppError(error.code, error.message, error.statusCode, serializedSafe(error.details, token))
      }
      if (error instanceof WebflowApiError) {
        if (error.kind === 'conflict' || error.status === 412) throw conflict('The Webflow item changed or this edit conflicts with the current item.')
        throw webflowProviderError(error, siteId)
      }
      throw error
    }
  }

  const writeOptions = { config: { writeScope: WEBFLOW_WRITE_SCOPE }, bodyLimit: 256 * 1024 }
  const requireWrite = (request: FastifyRequest) => {
    requireAdminSession(request)
    requireScope(request, WEBFLOW_WRITE_SCOPE)
  }
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/webflow/items', writeOptions, async request => {
    requireWrite(request)
    const input = validated(webflowCreateDraftSchema, request.body)
    return withContext(request.params.name, input, context => createWebflowDraft(context, input))
  })
  app.patch<{ Params: { name: string; itemId: string }; Body: unknown }>('/projects/:name/webflow/items/:itemId', writeOptions, async request => {
    requireWrite(request)
    const itemId = validated(webflowResourceIdSchema, request.params.itemId)
    const input = validated(webflowUpdateDraftSchema, request.body)
    return withContext(request.params.name, [itemId, input], context => updateWebflowDraft(context, itemId, input))
  })
  app.get<{ Params: { name: string; itemId: string }; Querystring: unknown }>(
    '/projects/:name/webflow/items/:itemId/schema-check', { config: { paidRead: true } }, async (request, reply) => {
      requireWebflowReadAccess(request)
      const itemId = validated(webflowResourceIdSchema, request.params.itemId)
      const query = validated(webflowSchemaCheckQuerySchema, request.query)
      reply.header('Cache-Control', 'no-store')
      return withContext(request.params.name, [itemId, query], async context => {
        const { connection, client, projectName } = context
        const service = await createWebflowReadService({ id: connection.projectId, name: projectName }, connection.siteId, client)
        const result = await readWebflowSchemaCheck(service, connection.collectionMapping, itemId, query)
        context.reportRead()
        return result
      })
    },
  )
  app.get<{ Params: { name: string; itemId: string }; Querystring: unknown }>(
    '/projects/:name/webflow/items/:itemId/preview', { config: { paidRead: true } }, async (request, reply) => {
      requireWebflowReadAccess(request)
      const itemId = validated(webflowResourceIdSchema, request.params.itemId)
      const query = validated(webflowDraftPreviewQuerySchema, request.query)
      reply.header('Cache-Control', 'no-store')
      return withContext(request.params.name, [itemId, query], async context => {
        const result = await previewWebflowDraft(context, itemId, query)
        context.reportRead()
        return result
      })
    },
  )
}

function sameMapping(left: WebflowConnectionRecord, right: WebflowConnectionRecord | undefined): boolean {
  return right?.mappedCollection === left.mappedCollection
    && JSON.stringify(right.collectionMapping) === JSON.stringify(left.collectionMapping)
}

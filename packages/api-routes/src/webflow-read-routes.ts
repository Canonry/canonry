import {
  integrationNotConnected,
  operationInProgress,
  redactKnownSecrets,
  sameWebflowConnection,
  validationError,
  webflowAssetsDtoSchema,
  webflowAssetsQuerySchema,
  webflowCollectionsDtoSchema,
  webflowCollectionsQuerySchema,
  webflowInventoryDtoSchema,
  webflowSeoPageDtoSchema,
  webflowSeoPageQuerySchema,
  webflowInventoryQuerySchema,
  webflowItemDetailDtoSchema,
  webflowItemDetailQuerySchema,
  webflowItemsDtoSchema,
  webflowItemsQuerySchema,
  webflowPageDetailDtoSchema,
  webflowPageDetailQuerySchema,
  webflowPagesDtoSchema,
  webflowPagesQuerySchema,
  webflowResourceIdSchema,
} from '@canonry/canonry-contracts'
import { WebflowApiError } from '@canonry/canonry-integration-webflow'
import type { FastifyInstance } from 'fastify'
import type { ZodType } from 'zod'
import { readWebflowSeoPage } from './webflow-seo-page.js'
import { resolveProject } from './helpers.js'
import { createWebflowReadService, type WebflowReadService } from './webflow-read-service.js'
import { createGuardedWebflowClient, requireWebflowReadAccess, webflowProviderError, webflowStoreCall, type WebflowConnectionStore } from './webflow.js'

function parseQuery<T>(schema: ZodType<T>, query: Record<string, unknown>): T {
  const limit = query.limit
  const result = schema.safeParse({
    ...query,
    ...(typeof limit === 'string' && /^\d+$/.test(limit) ? { limit: Number(limit) } : {}),
  })
  if (!result.success) throw validationError('Invalid Webflow read options', {
    fields: result.error.issues.map(issue => issue.path.join('.')),
  })
  return result.data
}

export async function webflowReadRoutes(app: FastifyInstance, opts: { webflowConnectionStore?: WebflowConnectionStore }) {
  type ReadParams = { name: string; pageId?: string; itemId?: string }
  function route<Query, Result>(
    suffix: string,
    schema: ZodType<Query>,
    resultSchema: ZodType<Result>,
    read: (service: WebflowReadService, query: Query, params: ReadParams, projectId: string) => Promise<Result>,
  ) {
    app.get<{ Params: ReadParams; Querystring: Record<string, unknown> }>(
      `/projects/:name/webflow/${suffix}`,
      { config: { paidRead: true } },
      async (request) => {
        requireWebflowReadAccess(request)
        const project = resolveProject(app.db, request.params.name)
        const query = parseQuery(schema, request.query)
        const resourceId = request.params.pageId ?? request.params.itemId
        if (resourceId !== undefined && !webflowResourceIdSchema.safeParse(resourceId).success) {
          throw validationError('Use a valid Webflow resource ID.')
        }
        const store = opts.webflowConnectionStore
        const credential = webflowStoreCall(() => store?.get(project.name))
        if (!store || credential?.projectId !== project.id) {
          throw integrationNotConnected('Connect Webflow for this project before reading content.')
        }

        try {
          const service = await createWebflowReadService(project, credential.siteId, createGuardedWebflowClient(credential), { collectionMapping: credential.collectionMapping })
          const result = await read(service, query, request.params, project.id)
          const latest = webflowStoreCall(() => store.get(project.name))
          if (resolveProject(app.db, project.name).id !== project.id || !sameWebflowConnection(credential, latest)) {
            throw operationInProgress('The Webflow connection changed during the read. Retry with the current connection.')
          }
          webflowStoreCall(() => store.markRead(project.name, credential, new Date().toISOString()))
          // User-authored provider fields can contain arbitrary strings. Remove known credential text.
          const encoded = JSON.stringify(result)
          const redacted = redactKnownSecrets(encoded, [credential.token, encodeURIComponent(credential.token)])
          return redacted === encoded ? result : resultSchema.parse(JSON.parse(redacted))
        } catch (error) {
          if (error instanceof WebflowApiError) throw webflowProviderError(error, credential.siteId)
          throw error
        }
      },
    )
  }

  route('pages', webflowPagesQuerySchema, webflowPagesDtoSchema, (service, query) => service.readPages(query))
  route('pages/:pageId', webflowPageDetailQuerySchema, webflowPageDetailDtoSchema, (service, query, params) => service.readPage(params.pageId!, query))
  route('collections', webflowCollectionsQuerySchema, webflowCollectionsDtoSchema, (service, query) => service.readCollections(query))
  route('items', webflowItemsQuerySchema, webflowItemsDtoSchema, (service, query) => service.readItems(query))
  route('items/:itemId', webflowItemDetailQuerySchema, webflowItemDetailDtoSchema, (service, query, params) => service.readItem(params.itemId!, query))
  route('assets', webflowAssetsQuerySchema, webflowAssetsDtoSchema, (service, query) => service.readAssets(query))
  route('seo-page', webflowSeoPageQuerySchema, webflowSeoPageDtoSchema, (service, query, _params, projectId) =>
    readWebflowSeoPage(app.db, projectId, service, query))
  route('inventory', webflowInventoryQuerySchema, webflowInventoryDtoSchema, (service, query) => service.readInventory(query))
}

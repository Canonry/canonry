import {
  normalizeHostname,
  redactKnownSecrets,
  validationError,
  WEBFLOW_PUBLISH_SCOPE,
  webflowPublishItemDtoSchema,
  webflowPublishItemRequestSchema,
  webflowResourceIdSchema,
  webflowUnpublishItemDtoSchema,
  webflowUnpublishItemRequestSchema,
} from '@canonry/canonry-contracts'
import { WebflowApiError, type WebflowItem } from '@canonry/canonry-integration-webflow'
import type { FastifyInstance } from 'fastify'
import type { ZodType } from 'zod'
import { requireAdminSession, requirePaidReadScope, requireScope } from './auth.js'
import { writeAuditLog } from './helpers.js'
import { createWebflowDraftRouteContext } from './webflow-draft-routes.js'
import { getWebflowDraftScope, withWebflowDraftLock } from './webflow-drafts.js'
import { webflowContext, webflowUrl } from './webflow-evidence.js'
import { publishWebflowItem, unpublishWebflowItem } from './webflow-release.js'
import { readWebflowPublicHtml } from './webflow-seo-html.js'
import { webflowProviderError, type WebflowConnectionStore } from './webflow.js'

type ReleaseTarget = Parameters<typeof unpublishWebflowItem>[0]
type ReleaseReceipt = Awaited<ReturnType<typeof publishWebflowItem | typeof unpublishWebflowItem>>

export async function webflowReleaseRoutes(app: FastifyInstance, options: { webflowConnectionStore?: WebflowConnectionStore }) {
  const store = options.webflowConnectionStore
  function register<Request extends { host?: string; localeId?: string }, Receipt extends ReleaseReceipt>(
    action: 'publish' | 'unpublish',
    requestSchema: ZodType<Request>,
    receiptSchema: ZodType<Receipt>,
    execute: (request: Request, target: ReleaseTarget, scope: Awaited<ReturnType<typeof getWebflowDraftScope>>) => Promise<Receipt>,
  ) {
    app.post<{ Params: { name: string; itemId: string }; Body: unknown }>(
      '/projects/:name/webflow/items/:itemId/' + action,
      { config: { writeScope: WEBFLOW_PUBLISH_SCOPE, paidRead: true }, bodyLimit: 4096 },
      async request => {
        requireAdminSession(request)
        requireScope(request, WEBFLOW_PUBLISH_SCOPE)
        requirePaidReadScope(request, [WEBFLOW_PUBLISH_SCOPE], 'This API key was not granted access to Webflow item release.')
        const body = requestSchema.safeParse(request.body ?? {})
        const item = webflowResourceIdSchema.safeParse(request.params.itemId)
        if (!body.success || !item.success) throw validationError('Use a valid Webflow item ID and release options.')

        const context = createWebflowDraftRouteContext(app, store, request.params.name)
        const { project, connection, client } = context
        const secrets = [connection.token, encodeURIComponent(connection.token)]
        const selection = JSON.stringify([item.data, body.data])
        if (redactKnownSecrets(selection, secrets) !== selection) {
          throw validationError('Webflow item release options must not contain credentials.')
        }
        try {
          const scope = await getWebflowDraftScope(client, connection, body.data.localeId)
          return await withWebflowDraftLock(scope.destination, async () => {
            context.assertCurrent()
            const { site } = scope
            const initialContext = webflowContext(site, body.data.localeId, body.data.host)
            const stagingLabel = site.shortName ? normalizeHostname(site.shortName) : null
            const addressContext = initialContext.hostState === 'unavailable' && stagingLabel && !stagingLabel.includes('.')
              ? webflowContext(site, body.data.localeId, stagingLabel + '.webflow.io') : initialContext
            const pages = addressContext.host ? await client.listPages({ localeId: addressContext.secondaryLocaleId }).catch(error => {
              if (error instanceof WebflowApiError && error.kind === 'scope') return null
              throw error
            }) : null
            const templates = pages?.rows.filter(page => page.collectionId === scope.collection.id
              && !page.isBranch && (!addressContext.localeId || page.localeId == null || page.localeId === addressContext.localeId))
            const template = templates?.length === 1 && !pages?.truncated ? templates[0] : undefined

            const result = await execute(body.data, {
              client, collectionId: scope.collection.id, itemId: item.data,
              cmsLocaleId: scope.cmsLocaleId ?? undefined, requestLocale: scope.requestLocale ?? undefined,
              address: (record: WebflowItem) => {
                const url = webflowUrl(addressContext, template, pages?.rows ?? [], record.fieldData.slug).url
                return url && !url.includes(connection.token) && !decodeURIComponent(url).includes(connection.token) ? url : null
              },
              beforeWrite: () => {
                context.assertCurrent()
                writeAuditLog(app.db, {
                  projectId: project.id, actor: 'api', action: 'webflow.item_' + action + '_requested',
                  entityType: 'webflow_item', entityId: item.data,
                })
              },
            }, scope)
            try {
              context.reportRead()
              if ('published' in result) {
                if (result.published && (result.submission === 'accepted' || result.submission === 'unknown')) {
                  context.reportWrite(item.data, 'published')
                }
              } else if (result.unpublished && result.submission !== 'already-absent') {
                context.reportWrite(item.data, 'unpublished')
              }
            } catch {
              request.log.warn('Could not record Webflow item release metadata')
            }
            const serialized = JSON.stringify(result)
            const filtered = redactKnownSecrets(serialized, secrets)
            return filtered === serialized ? result : receiptSchema.parse(JSON.parse(filtered))
          })
        } catch (error) {
          if (error instanceof WebflowApiError) throw webflowProviderError(error, connection.siteId)
          throw error
        }
      },
    )
  }

  register('publish', webflowPublishItemRequestSchema, webflowPublishItemDtoSchema, (query, target, scope) =>
    publishWebflowItem({
      ...target, expectedUpdated: query.expectedUpdated, titleField: scope.mapping.fields.title?.slug ?? 'name',
      bodyField: scope.mapping.fields.body?.slug ?? '', seoTitleField: scope.mapping.fields.seoTitle?.slug,
      readPublic: url => readWebflowPublicHtml({ url, allowedHosts: [new URL(url).hostname] }),
    }))
  register('unpublish', webflowUnpublishItemRequestSchema, webflowUnpublishItemDtoSchema, (_query, target) =>
    unpublishWebflowItem(target))
}

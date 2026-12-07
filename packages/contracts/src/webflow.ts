import { z } from 'zod'

export const webflowSiteIdSchema = z.string().regex(/^[a-f\d]{24}$/i)
const webflowSiteTokenSchema = z.string().min(6).max(2048).regex(/^[\w.~+/-]+=*$/)
export const webflowConnectRequestSchema = z.strictObject({
  siteId: webflowSiteIdSchema,
  token: webflowSiteTokenSchema.meta({ writeOnly: true }),
})
export type WebflowConnectRequest = z.infer<typeof webflowConnectRequestSchema>

export const webflowWriteScopeSchema = z.enum(['cms:write', 'pages:write', 'assets:write'])
export type WebflowWriteScope = z.infer<typeof webflowWriteScopeSchema>

/** The credential and its history live in the host configuration. */
export const webflowConnectionRecordSchema = z.object({
  projectId: z.string().min(1),
  siteId: webflowSiteIdSchema,
  token: webflowSiteTokenSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  lastReadAt: z.iso.datetime().nullable(),
  lastWriteAt: z.iso.datetime().nullable(),
  mappedCollection: z.null(),
  writeScopeLastUsedAt: z.partialRecord(webflowWriteScopeSchema, z.iso.datetime()),
})
export type WebflowConnectionRecord = z.infer<typeof webflowConnectionRecordSchema>

export function sameWebflowConnection(
  left: WebflowConnectionRecord | undefined,
  right: WebflowConnectionRecord | undefined,
): boolean {
  if (!left || !right) return left === right
  return left.projectId === right.projectId && left.siteId === right.siteId
    && left.token === right.token && left.createdAt === right.createdAt
}

const localeSchema = z.object({
  id: z.string().nullable(),
  cmsLocaleId: z.string().nullable(),
  displayName: z.string().nullable(),
  tag: z.string().nullable(),
  subdirectory: z.string().nullable(),
  enabled: z.boolean().nullable(),
})

const readSourceSchema = z.object({
  resource: z.enum(['site', 'collections', 'pages', 'assets']),
  requiredScope: z.enum(['sites:read', 'cms:read', 'pages:read', 'assets:read']),
  status: z.enum(['verified', 'unverified']),
})

export const webflowStatusSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('not_connected'),
    connected: z.literal(false),
    projectName: z.string(),
  }),
  z.object({
    status: z.literal('connected'),
    connected: z.literal(true),
    projectName: z.string(),
    siteId: webflowSiteIdSchema,
    displayName: z.string().nullable(),
    shortName: z.string().nullable(),
    webflowDomain: z.string().nullable(),
    customDomains: z.array(z.object({
      id: z.string(), host: z.string(), lastPublished: z.string().nullable(),
    })),
    locales: z.object({ primary: localeSchema.nullable(), secondary: z.array(localeSchema) }),
    publication: z.object({
      status: z.enum(['reported_published', 'reported_unpublished', 'unknown']),
      lastPublished: z.string().nullable(),
      delivery: z.literal('unverified'),
    }),
    domainSelection: z.object({
      status: z.enum(['unavailable', 'selection_required', 'ambiguous']),
      candidates: z.array(z.string()),
      selectedHost: z.null(),
      reason: z.string(),
    }),
    mappedCollection: z.null(),
    collectionCount: z.number().int().nonnegative(),
    lastReadAt: z.iso.datetime().nullable(),
    lastWriteAt: z.iso.datetime().nullable(),
    writeScopes: z.array(z.object({
      scope: webflowWriteScopeSchema,
      status: z.enum(['unverified', 'verified']),
      lastUsedAt: z.iso.datetime().nullable(),
    })),
    reads: z.array(readSourceSchema),
    nextRead: z.object({
      resource: z.literal('collections'),
      requiredScope: z.literal('cms:read'),
    }),
  }),
])
export type WebflowStatusDto = z.infer<typeof webflowStatusSchema>

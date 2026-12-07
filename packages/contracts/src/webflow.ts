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

const localeSchema = z.object({
  id: z.string().nullable(),
  cmsLocaleId: z.string().nullable(),
  displayName: z.string().nullable(),
  tag: z.string().nullable(),
  subdirectory: z.string().nullable(),
  enabled: z.boolean().nullable(),
})
export const webflowLocalesSchema = z.object({ primary: localeSchema.nullable(), secondary: z.array(localeSchema) })

export const webflowMappingFieldSchema = z.enum([
  'title', 'slug', 'body', 'summary', 'coverImage', 'author', 'publishedDate', 'structuredData', 'reference',
  'seoTitle', 'seoDescription', 'socialImage', 'imageAlt', 'canonicalUrl', 'category', 'tags', 'modifiedDate',
])
export type WebflowMappingField = z.infer<typeof webflowMappingFieldSchema>

export const webflowFieldOverrideSchema = z.strictObject({
  field: webflowMappingFieldSchema,
  slug: z.string().min(1).max(200),
})

export function parseWebflowFieldOverride(value: string): z.infer<typeof webflowFieldOverrideSchema> | undefined {
  const [field, slug, extra] = value.split('=')
  if (extra !== undefined) return undefined
  const parsed = webflowFieldOverrideSchema.safeParse({ field, slug })
  return parsed.success ? parsed.data : undefined
}

export const webflowOnboardOptionsSchema = z.strictObject({
  collection: z.string().min(1).max(200).optional(),
  map: z.array(webflowFieldOverrideSchema).max(webflowMappingFieldSchema.options.length).optional(),
  structuredData: z.boolean().optional(),
})
export type WebflowOnboardOptions = z.infer<typeof webflowOnboardOptionsSchema>

export const webflowOnboardApplyRequestSchema = webflowOnboardOptionsSchema.extend({
  apply: z.literal(true).describe('Explicitly confirm creating the missing Canonry fields and saving the mapping.'),
})
export type WebflowOnboardApplyRequest = z.infer<typeof webflowOnboardApplyRequestSchema>

const webflowFieldIdentitySchema = z.object({
  id: z.string(),
  slug: z.string(),
  type: z.string(),
})
export type WebflowFieldIdentity = z.infer<typeof webflowFieldIdentitySchema>

export const webflowCollectionMappingSchema = z.object({
  collectionId: z.string(),
  fields: z.partialRecord(webflowMappingFieldSchema, webflowFieldIdentitySchema),
})
export type WebflowCollectionMapping = z.infer<typeof webflowCollectionMappingSchema>

const webflowCollectionIdentitySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  singularName: z.string(),
  slug: z.string().nullable(),
})

const webflowCollectionFieldSchema = webflowFieldIdentitySchema.extend({
  slug: z.string().nullable(),
  displayName: z.string(),
  helpText: z.string().nullable(),
  required: z.boolean(),
  editable: z.boolean().nullable(),
  referenceCollectionId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  validations: z.record(z.string(), z.unknown()).nullable(),
})
export type WebflowCollectionField = z.infer<typeof webflowCollectionFieldSchema>

const webflowFieldToCreateSchema = z.object({
  field: z.enum(['reference', 'structuredData']),
  slug: z.string(),
  displayName: z.string(),
  type: z.literal('PlainText'),
  isRequired: z.literal(false),
})
export type WebflowFieldToCreate = z.infer<typeof webflowFieldToCreateSchema>

const webflowFieldMappingSchema = z.object({
  field: webflowMappingFieldSchema,
  status: z.enum(['inferred', 'explicit', 'confirmed', 'ambiguous', 'absent', 'will_create']),
  target: webflowFieldIdentitySchema.nullable(),
  candidates: z.array(webflowFieldIdentitySchema),
})

export const webflowOnboardDtoSchema = z.object({
  projectName: z.string(),
  siteId: webflowSiteIdSchema,
  status: z.enum(['ready', 'blocked', 'designer_required', 'collection_required', 'applied']),
  collection: webflowCollectionIdentitySchema.nullable(),
  collections: z.array(webflowCollectionIdentitySchema),
  fields: z.array(webflowCollectionFieldSchema),
  locales: webflowLocalesSchema,
  templateBinding: z.literal('unverified'),
  mappings: z.array(webflowFieldMappingSchema),
  missingRequired: z.array(webflowMappingFieldSchema),
  fieldsToCreate: z.array(webflowFieldToCreateSchema),
  createdFields: z.array(webflowFieldIdentitySchema.extend({ field: webflowFieldToCreateSchema.shape.field })),
  guidance: z.string().nullable(),
})
export type WebflowOnboardDto = z.infer<typeof webflowOnboardDtoSchema>
/** The credential and its history live in the host configuration. */
export const webflowConnectionRecordSchema = z.object({
  projectId: z.string().min(1),
  siteId: webflowSiteIdSchema,
  token: webflowSiteTokenSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  lastReadAt: z.iso.datetime().nullable(),
  lastWriteAt: z.iso.datetime().nullable(),
  mappedCollection: z.string().nullable(),
  collectionMapping: webflowCollectionMappingSchema.optional(),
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
    locales: webflowLocalesSchema,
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
    mappedCollection: z.string().nullable(),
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

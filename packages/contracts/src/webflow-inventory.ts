import { z } from 'zod'
import { webflowAltStateSchema, webflowImagePlacementSchema } from './webflow-assets.js'

const id = z.string().min(1).max(128)
export const webflowResourceIdSchema = id.regex(/^[\w-]+$/)
const nullableText = z.string().nullable()
const pageQuery = z.strictObject({ cursor: z.string().min(1).max(4096).optional(), limit: z.number().int().min(1).max(100).optional() })
const siteQuery = z.strictObject({ localeId: id.optional(), host: z.string().min(1).max(253).optional() })
const lookup = z.strictObject({
  id: webflowResourceIdSchema.optional(),
  url: z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
    const url = URL.parse(value)
    return !!url && !url.username && !url.password
  }).optional(),
})
const cmsQuery = z.strictObject({ collection: id.optional(), source: z.enum(['staged', 'live', 'both']).optional() })
export const webflowItemStateSchema = z.enum(['draft', 'published', 'changed', 'archived'])
export const webflowInventorySectionSchema = z.enum(['urls', 'pages', 'collections', 'items', 'assets', 'locales'])

export const webflowPagesQuerySchema = pageQuery.extend({ ...siteQuery.shape, ...lookup.shape })
export const webflowPageDetailQuerySchema = pageQuery.extend({ ...siteQuery.shape, include: z.literal('components').optional() })
export const webflowCollectionsQuerySchema = pageQuery.extend({ collection: id.optional() })
export const webflowItemsQuerySchema = pageQuery.extend({
  ...siteQuery.shape, ...lookup.shape, ...cmsQuery.shape,
  state: webflowItemStateSchema.optional(), reference: z.string().min(1).max(2048).optional(),
})
export const webflowItemDetailQuerySchema = siteQuery.extend({ ...cmsQuery.shape, include: z.literal('references').optional() })
export const webflowAssetsQuerySchema = pageQuery.extend({ localeId: id.optional(), id: webflowResourceIdSchema.optional() })
export const webflowInventoryQuerySchema = pageQuery.extend({
  ...siteQuery.shape, ...lookup.shape, collection: id.optional(), section: webflowInventorySectionSchema.optional(),
})

export type WebflowPagesQuery = z.infer<typeof webflowPagesQuerySchema>
export type WebflowPageDetailQuery = z.infer<typeof webflowPageDetailQuerySchema>
export type WebflowCollectionsQuery = z.infer<typeof webflowCollectionsQuerySchema>
export type WebflowItemsQuery = z.infer<typeof webflowItemsQuerySchema>
export type WebflowItemDetailQuery = z.infer<typeof webflowItemDetailQuerySchema>
export type WebflowAssetsQuery = z.infer<typeof webflowAssetsQuerySchema>
export type WebflowInventoryQuery = z.infer<typeof webflowInventoryQuerySchema>

const sourceSchema = z.enum(['staged', 'live'])
const warningSchema = z.object({
  code: z.enum(['missingScope', 'unavailable', 'duplicateReference', 'incompleteSource', 'unmappedReference']),
  resource: z.string(),
  detail: z.string(),
})
export type WebflowReadWarning = z.infer<typeof warningSchema>

const responseBase = z.object({
  projectName: z.string(),
  siteId: id,
  source: z.literal('webflow-data-api'),
  observedAt: z.iso.datetime(),
  localeId: nullableText,
  cmsLocaleId: nullableText,
  host: nullableText,
  hostState: z.enum(['selected', 'ambiguous', 'unavailable']),
  revision: nullableText,
  coverage: z.enum(['complete', 'partial', 'unavailable']),
  warnings: z.array(warningSchema),
})
export type WebflowReadMetadata = z.infer<typeof responseBase>
const pagingShape = {
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
  nextCursor: nullableText,
}
const urlShape = {
  url: nullableText,
  urlState: z.enum(['candidate', 'unresolved', 'unpublished', 'excluded']),
}
const identity = z.object({ id, identity: z.string() })
const metaSchema = z.object({ title: nullableText, description: nullableText })
const pageSchema = identity.extend({
  title: nullableText,
  slug: nullableText,
  parentId: nullableText,
  collectionId: nullableText,
  localeId: nullableText,
  lastUpdated: nullableText,
  draft: z.boolean().nullable(),
  archived: z.boolean().nullable(),
  isBranch: z.boolean().nullable(),
  isCollectionTemplate: z.boolean(),
  shouldPublish: z.boolean().nullable(),
  publishedPath: nullableText,
  publication: z.enum(['reported_published', 'reported_unpublished', 'unknown']),
  seo: metaSchema,
  openGraph: metaSchema,
  ...urlShape,
})
export type WebflowPageRow = z.infer<typeof pageSchema>

const fieldSchema = z.object({
  id: z.string(), type: z.string(), slug: nullableText, displayName: z.string(), required: z.boolean(),
  isEditable: z.boolean().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  validations: z.record(z.string(), z.unknown()).nullable(),
})
const collectionSchema = identity.extend({
  displayName: z.string(), singularName: z.string(), slug: nullableText, lastUpdated: nullableText,
  fields: z.array(fieldSchema).nullable(),
})
export type WebflowCollectionRow = z.infer<typeof collectionSchema>

const itemSchema = identity.extend({
  collectionId: id,
  cmsLocaleId: nullableText,
  source: sourceSchema,
  reference: nullableText,
  name: z.string(),
  slug: z.string(),
  isDraft: z.boolean().nullable(),
  isArchived: z.boolean().nullable(),
  lastUpdated: z.string(),
  lastPublished: nullableText,
  changedSincePublish: z.boolean(),
  ...urlShape,
})
export type WebflowItemRow = z.infer<typeof itemSchema>
const itemDetailSchema = itemSchema.extend({
  fieldData: z.record(z.string(), z.unknown()),
  imagePlacements: z.array(webflowImagePlacementSchema).optional(),
  references: z.array(z.object({
    path: z.array(z.string()), collectionId: id, itemId: id, name: nullableText, slug: nullableText,
    coverage: z.enum(['complete', 'truncated', 'cycle', 'scope', 'unavailable']),
  })),
})
export type WebflowItemDetailRow = z.infer<typeof itemDetailSchema>

const assetSchema = identity.extend({
  fileName: z.string(),
  hostedUrl: z.string(),
  altText: nullableText,
  size: z.number().nullable(),
  uploadedAt: nullableText,
  format: nullableText.optional(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  libraryAltState: webflowAltStateSchema.optional(),
  variants: z.array(z.object({
    hostedUrl: z.string(), format: nullableText, width: z.number().nullable(), height: z.number().nullable(),
  })).optional(),
})
export type WebflowAssetRow = z.infer<typeof assetSchema>

const richTextSchema = z.object({ html: nullableText.optional(), text: nullableText.optional() })
const propertySchema = z.object({
  propertyId: id, type: z.string(), label: z.string(), text: richTextSchema.nullish(),
})
const nodeSchema = z.object({
  id, type: z.string(), nodeType: z.string().optional(), attributes: z.record(z.string(), z.unknown()).nullish(),
  text: richTextSchema.optional(), html: nullableText.optional(),
  image: z.object({ alt: nullableText.optional(), assetId: nullableText.optional() }).optional(),
  componentId: id.optional(), propertyOverrides: z.array(propertySchema).optional(),
  placeholder: nullableText.optional(), choices: z.array(z.object({ value: z.string(), text: z.string() })).optional(),
  value: nullableText.optional(), waitingText: nullableText.optional(),
  headingLevels: z.array(z.number().int().min(1).max(6)).optional(),
})
export type WebflowPageNodeDto = z.infer<typeof nodeSchema>
const componentSchema = z.object({
  instancePath: z.array(id), componentId: id,
  coverage: z.enum(['complete', 'truncated', 'cycle', 'scope', 'unavailable']),
  nodes: z.array(nodeSchema),
  properties: z.array(z.object({
    propertyId: id, default: propertySchema.nullable(), override: propertySchema.nullable(), effective: propertySchema,
  })),
})
const localeSchema = z.object({
  localeId: nullableText, cmsLocaleId: nullableText, tag: nullableText,
  subdirectory: nullableText, enabled: z.boolean().nullable(), primary: z.boolean(),
})
const urlEntrySchema = identity.extend({
  url: z.string(), urlState: z.literal('candidate'), title: nullableText,
  localeId: nullableText, cmsLocaleId: nullableText, kind: z.enum(['page', 'cms']),
  collectionId: nullableText, publication: z.enum(['reported_published', 'live_api']),
  lastPublished: nullableText,
})
export type WebflowInventoryUrlRow = z.infer<typeof urlEntrySchema>

export const webflowPagesDtoSchema = responseBase.extend({ ...pagingShape, rows: z.array(pageSchema) })
export const webflowPageDetailDtoSchema = responseBase.extend({
  ...pagingShape, page: pageSchema,
  domState: z.enum(['available', 'template', 'unavailable']),
  lastUpdated: nullableText, branchId: nullableText,
  nodes: z.array(nodeSchema), components: z.array(componentSchema).nullable(),
})
export const webflowCollectionsDtoSchema = responseBase.extend({ ...pagingShape, rows: z.array(collectionSchema) })
export const webflowItemsDtoSchema = responseBase.extend({ ...pagingShape, rows: z.array(itemSchema) })
export const webflowItemDetailDtoSchema = responseBase.extend({
  collection: collectionSchema,
  staged: itemDetailSchema.nullable(), live: itemDetailSchema.nullable(),
  stagedState: z.enum(['available', 'missing', 'unrequested', 'unavailable']),
  liveState: z.enum(['available', 'missing', 'unrequested', 'unpublished', 'unavailable']),
})
export const webflowAssetsDtoSchema = responseBase.extend({ ...pagingShape, rows: z.array(assetSchema) })
export const webflowInventoryDtoSchema = responseBase.extend({
  ...pagingShape,
  section: webflowInventorySectionSchema,
  rows: z.array(z.union([urlEntrySchema, pageSchema, collectionSchema, itemSchema, assetSchema, localeSchema])),
})

export type WebflowPagesDto = z.infer<typeof webflowPagesDtoSchema>
export type WebflowPageDetailDto = z.infer<typeof webflowPageDetailDtoSchema>
export type WebflowCollectionsDto = z.infer<typeof webflowCollectionsDtoSchema>
export type WebflowItemsDto = z.infer<typeof webflowItemsDtoSchema>
export type WebflowItemDetailDto = z.infer<typeof webflowItemDetailDtoSchema>
export type WebflowAssetsDto = z.infer<typeof webflowAssetsDtoSchema>
export type WebflowInventoryDto = z.infer<typeof webflowInventoryDtoSchema>

import { z } from 'zod'

/** Runtime transport belongs on the client, never in the stored connection. */
export interface WebflowConnection {
  siteId: string
  token: string
  fetchImpl: (input: string | URL, init?: RequestInit) => Promise<Response>
}

const errorMessages = {
  auth: 'Webflow rejected the site token.',
  scope: 'The site token lacks permission for this Webflow operation.',
  not_found: 'The Webflow resource was not found.',
  conflict: 'The operation conflicts with an existing Webflow resource or state.',
  validation: 'Invalid input for the Webflow operation.',
  rate_limited: 'Webflow rate limit exceeded.',
  unknown_outcome: 'Webflow did not confirm the write outcome. Check the resource before trying again.',
  upstream: 'Webflow returned an unexpected response or could not be reached.',
} as const

export type WebflowErrorKind = keyof typeof errorMessages

export class WebflowApiError extends Error {
  constructor(
    readonly kind: WebflowErrorKind,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    // Webflow response text and transport errors can contain the bearer token.
    super(errorMessages[kind])
    this.name = 'WebflowApiError'
  }
}

const id = z.string().min(1)
const nullableString = z.string().nullish()

const localeSchema = z.object({
  id: id.optional(),
  cmsLocaleId: id.optional(),
  enabled: z.boolean().optional(),
  displayName: z.string().optional(),
  displayImageId: nullableString,
  redirect: z.boolean().optional(),
  subdirectory: z.string().optional(),
  tag: z.string().optional(),
})

export const siteSchema = z.object({
  id,
  workspaceId: id.optional(),
  displayName: z.string().optional(),
  shortName: z.string().optional(),
  customDomains: z.array(z.object({ id, url: z.string().optional(), lastPublished: nullableString })).optional(),
  locales: z.object({ primary: localeSchema.nullish(), secondary: z.array(localeSchema).nullish() }).nullish(),
  createdOn: z.string().optional(),
  lastPublished: nullableString,
  lastUpdated: z.string().optional(),
  previewUrl: z.string().optional(),
  timeZone: z.string().optional(),
  parentFolderId: nullableString,
})
export type WebflowSite = z.infer<typeof siteSchema>

const seoSchema = z.object({ title: nullableString, description: nullableString })
const openGraphSchema = seoSchema.extend({
  titleCopied: z.boolean().nullish(),
  descriptionCopied: z.boolean().nullish(),
  imageUrl: nullableString,
  imageAssetId: nullableString,
})

export const pageSchema = z.object({
  id,
  siteId: id.optional(),
  title: z.string().optional(),
  slug: nullableString,
  parentId: nullableString,
  collectionId: nullableString,
  createdOn: z.string().optional(),
  lastUpdated: z.string().optional(),
  archived: z.boolean().optional(),
  draft: z.boolean().optional(),
  shouldPublish: z.boolean().optional(),
  canBranch: z.boolean().optional(),
  isBranch: z.boolean().optional(),
  branchId: nullableString,
  seo: seoSchema.nullish(),
  openGraph: openGraphSchema.nullish(),
  localeId: nullableString,
  publishedPath: nullableString,
})
export type WebflowPage = z.infer<typeof pageSchema>

const pageNodeBaseSchema = z.object({
  id,
  attributes: z.record(z.string(), z.unknown()).nullish(),
})

const pageNodeTextSchema = z.object({ html: nullableString, text: nullableString })
export const componentOverrideSchema = z.object({
  propertyId: id,
  type: z.string(),
  label: z.string(),
  text: pageNodeTextSchema.nullish(),
})

const knownPageNodeSchema = z.discriminatedUnion('type', [
  pageNodeBaseSchema.extend({ type: z.literal('text'), text: pageNodeTextSchema }),
  pageNodeBaseSchema.extend({
    type: z.literal('image'),
    image: z.object({ alt: nullableString, assetId: id.nullish() }),
  }),
  pageNodeBaseSchema.extend({
    type: z.literal('component-instance'),
    componentId: id,
    propertyOverrides: z.array(componentOverrideSchema.extend({ label: z.string().default('') })),
  }),
  pageNodeBaseSchema.extend({ type: z.literal('html-embed'), html: z.string().nullable() }),
  pageNodeBaseSchema.extend({ type: z.literal('text-input'), placeholder: nullableString }),
  pageNodeBaseSchema.extend({
    type: z.literal('select'),
    choices: z.array(z.object({ value: z.string(), text: z.string() })),
  }),
  pageNodeBaseSchema.extend({ type: z.literal('submit-button'), value: nullableString, waitingText: nullableString }),
  pageNodeBaseSchema.extend({ type: z.literal('search-button'), value: nullableString }),
])

const knownPageNodeTypes = new Set<string>(knownPageNodeSchema.options.map((schema) => schema.shape.type.value))
const unknownPageNodeSchema = pageNodeBaseSchema.extend({
  type: z.string().min(1).refine((type) => !knownPageNodeTypes.has(type)),
}).transform(({ type, ...node }) => ({ ...node, type: 'unknown' as const, nodeType: type }))
export type WebflowComponentProperty = z.infer<typeof componentOverrideSchema>
export const pageNodeSchema = z.union([knownPageNodeSchema, unknownPageNodeSchema])
export type WebflowPageContentNode = z.infer<typeof pageNodeSchema>

export interface WebflowPageSettings {
  title?: string
  slug?: string
  seo?: { title?: string; description?: string }
  openGraph?: { title?: string; description?: string; titleCopied?: boolean; descriptionCopied?: boolean }
}

export const collectionSummarySchema = z.object({
  id,
  displayName: z.string(),
  singularName: z.string(),
  slug: z.string().optional(),
  createdOn: z.string().optional(),
  lastUpdated: z.string().optional(),
})
export type WebflowCollectionSummary = z.infer<typeof collectionSummarySchema>

type WebflowBasicFieldType =
  | 'Color' | 'DateTime' | 'Email' | 'File' | 'Image' | 'Link'
  | 'MultiImage' | 'Number' | 'Phone' | 'PlainText' | 'RichText' | 'Switch' | 'VideoLink'

export type WebflowCreateField = {
  displayName: string
  slug?: string
  helpText?: string
  isRequired?: boolean
} & (
  | { type: WebflowBasicFieldType }
  | { type: 'Option'; metadata: { options: Array<{ name: string }> } }
  | { type: 'Reference' | 'MultiReference'; metadata: { collectionId: string } }
)

export const fieldSchema = z.object({
  id: id.optional(),
  type: z.string(),
  displayName: z.string(),
  slug: z.string().optional(),
  helpText: nullableString,
  isRequired: z.boolean().optional(),
  isEditable: z.boolean().optional(),
  validations: z.record(z.string(), z.unknown()).nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
})
export type WebflowField = z.infer<typeof fieldSchema>

export const collectionSchema = collectionSummarySchema.extend({
  fields: z.array(fieldSchema.extend({ id, isRequired: z.boolean() })),
})
export type WebflowCollection = z.infer<typeof collectionSchema>

const fieldDataSchema = z.object({ name: z.string(), slug: z.string() }).catchall(z.unknown())
export const itemSchema = z.object({
  id,
  cmsLocaleId: nullableString,
  isDraft: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  lastPublished: z.string().nullable(),
  lastUpdated: z.string(),
  createdOn: z.string(),
  fieldData: fieldDataSchema,
})
export type WebflowItem = z.infer<typeof itemSchema>

export interface WebflowCreateItem {
  cmsLocaleId?: string
  isDraft?: boolean
  isArchived?: boolean
  fieldData: z.infer<typeof fieldDataSchema>
}

export interface WebflowUpdateItem {
  cmsLocaleId?: string
  isDraft?: boolean
  isArchived?: boolean
  fieldData?: Record<string, unknown>
}

export const publicationSchema = z.object({
  publishedItemIds: z.array(id).default([]),
  errors: z.array(z.string()).optional(),
})
export type WebflowPublication = z.infer<typeof publicationSchema>

const assetVariantSchema = z.object({
  hostedUrl: z.string().optional(),
  originalFileName: z.string().optional(),
  displayName: z.string().optional(),
  format: z.string().optional(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  quality: z.number().nullish(),
  error: nullableString,
})

export const assetSchema = z.object({
  id,
  siteId: id.optional(),
  contentType: z.string().optional(),
  hostedUrl: z.string(),
  originalFileName: z.string(),
  displayName: z.string().optional(),
  size: z.number().optional(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  createdOn: z.string().optional(),
  lastUpdated: z.string().optional(),
  altText: nullableString,
  folderId: nullableString,
  variants: z.array(assetVariantSchema).optional(),
})
export type WebflowAsset = z.infer<typeof assetSchema>

export interface WebflowCreateAsset {
  fileName: string
  fileHash: string
  parentFolder?: string
  size?: number
  width?: number
  height?: number
}

export const assetUploadSchema = z.object({
  id,
  uploadUrl: z.string(),
  uploadDetails: z.record(z.string(), z.string()),
  hostedUrl: z.string().optional(),
  contentType: z.string().optional(),
  parentFolder: nullableString,
  assetUrl: z.string().optional(),
  originalFileName: z.string().optional(),
  createdOn: z.string().optional(),
  lastUpdated: z.string().optional(),
})
/** uploadDetails includes signed form fields. Keep the receipt within the uploader. */
export type WebflowAssetUpload = z.infer<typeof assetUploadSchema>

export interface WebflowListOptions {
  /** First provider row to read. Defaults to zero. */
  offset?: number
  /** Maximum rows to return. Defaults to the client's hard cap of 10,000 rows. */
  cap?: number
}

export interface WebflowList<T> {
  rows: T[]
  total: number
  truncated: boolean
  nextOffset: number | null
}

export interface WebflowListItemsOptions extends WebflowListOptions {
  cmsLocaleId?: string
  slug?: string
  name?: string
  sortBy?: 'createdOn' | 'lastPublished' | 'lastUpdated' | 'name' | 'slug'
  sortOrder?: 'asc' | 'desc'
}

export interface WebflowPageContentOptions extends WebflowListOptions {
  localeId?: string
}

export interface WebflowPageContent extends Omit<WebflowList<WebflowPageContentNode>, 'rows'> {
  pageId: string
  branchId: string | null
  lastUpdated: string | null
  nodes: WebflowPageContentNode[]
}

export const paginationSchema = z.object({
  offset: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
})

export const pageContentSchema = z.object({
  pageId: id,
  branchId: id.nullish(),
  lastUpdated: z.string().min(1).nullish(),
  nodes: z.array(pageNodeSchema),
  pagination: paginationSchema,
})

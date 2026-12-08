import { z } from 'zod'
import { webflowCmsImageAssignmentSchema, webflowImagePlacementSchema } from './webflow-assets.js'
import { webflowResourceIdSchema } from './webflow-inventory.js'

const title = z.string().min(1).max(256).refine(value => value.trim().length > 0)
const slug = z.string().min(1).max(256).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const body = z.strictObject({
  format: z.enum(['markdown', 'html']),
  content: z.string().max(192 * 1024),
})
const locale = z.strictObject({ localeId: webflowResourceIdSchema.optional() })
const fields = z.array(z.strictObject({
  slug, value: z.union([z.string().max(32 * 1024), z.number(), z.boolean(), z.null(), z.array(z.string()).max(100)]),
})).max(32)
const changes = locale.extend({
  title: title.optional(),
  slug: slug.optional(),
  body: body.optional(),
  summary: z.string().max(16_384).optional(),
  publishedDate: z.iso.datetime({ offset: true }).optional(),
  fields: fields.optional(),
  structuredData: z.string().min(1).max(128 * 1024).describe('A self-contained JSON-LD document encoded as JSON text.').optional(),
  images: z.array(webflowCmsImageAssignmentSchema).max(8).optional(),
})

export const webflowCreateDraftSchema = changes.extend({
  reference: z.string().min(1).max(256).regex(/^\S(?:[^\r\n]*\S)?$/u),
  title, slug, body,
})
export type WebflowCreateDraft = z.infer<typeof webflowCreateDraftSchema>

export const webflowUpdateDraftSchema = changes.extend({
  expectedUpdated: z.iso.datetime({ offset: true }),
}).refine(input => input.title !== undefined || input.slug !== undefined || input.body !== undefined
  || input.structuredData !== undefined || input.summary !== undefined || input.publishedDate !== undefined || Boolean(input.fields?.length) || Boolean(input.images?.length),
{ message: 'Supply at least one field to change.' })
export type WebflowUpdateDraft = z.infer<typeof webflowUpdateDraftSchema>

export const webflowDraftPreviewQuerySchema = locale
export type WebflowDraftPreviewQuery = z.infer<typeof webflowDraftPreviewQuerySchema>

const revision = z.object({
  itemId: webflowResourceIdSchema,
  collectionId: webflowResourceIdSchema,
  cmsLocaleId: webflowResourceIdSchema.nullable(),
  lastUpdated: z.iso.datetime({ offset: true }),
})
export const webflowDraftReceiptSchema = revision.extend({
  reference: z.string().nullable(),
  adopted: z.boolean(),
  live: z.literal(false).describe('The write targeted the staged item. It did not publish anything.'),
  applied: z.array(z.string()),
  mismatched: z.array(z.string()),
  imagePlacements: z.array(webflowImagePlacementSchema).optional(),
  warnings: z.array(z.object({ code: z.literal('webp-cover-image'), locator: z.string() })).optional(),
})
export type WebflowDraftReceipt = z.infer<typeof webflowDraftReceiptSchema>

const mappedText = z.object({ field: z.string(), value: z.string() }).nullable()
export const webflowDraftPreviewSchema = revision.extend({
  liveLastUpdated: z.iso.datetime({ offset: true }).nullable(),
  comparison: z.enum(['compared', 'no_live_item', 'unavailable']),
  changedFields: z.array(z.string()).nullable(),
  title: mappedText,
  description: mappedText,
  headings: z.array(z.object({ level: z.number().int().min(1).max(6), text: z.string() })),
  links: z.array(z.object({ url: z.string(), text: z.string() })),
  images: z.array(z.object({ url: z.string(), alt: z.string().nullable() })),
  imagePlacements: z.array(webflowImagePlacementSchema).optional(),
  schemaReferences: z.array(z.string()),
  html: z.string(),
})
export type WebflowDraftPreview = z.infer<typeof webflowDraftPreviewSchema>

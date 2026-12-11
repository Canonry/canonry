import { z } from 'zod'

export const webflowMetaValuesSchema = z.strictObject({
  title: z.string().min(1).max(512).optional(),
  slug: z.string().regex(/^[a-z\d]+(?:-[a-z\d]+)*$/).max(256).optional(),
  seoTitle: z.string().max(2048).optional(),
  description: z.string().max(4096).optional(),
  ogTitle: z.string().max(2048).optional(),
  ogDescription: z.string().max(4096).optional(),
  ogTitleCopied: z.boolean().optional(),
  ogDescriptionCopied: z.boolean().optional(),
})
export const webflowMetaUpdateSchema = webflowMetaValuesSchema.extend({
  page: z.string().min(1).max(256),
  localeId: z.string().min(1).max(128).optional(),
  host: z.string().min(1).max(253).optional(),
  expectedLastUpdated: z.iso.datetime({ offset: true }).optional(),
  body: z.string().max(4000).optional(),
})
export const webflowMetaRequestSchema = z.strictObject({ pages: z.array(webflowMetaUpdateSchema).min(1).max(25) })
export type WebflowMetaRequest = z.infer<typeof webflowMetaRequestSchema>
export type WebflowMetaUpdate = z.infer<typeof webflowMetaUpdateSchema>
const nullable = z.string().nullable()
const field = webflowMetaValuesSchema.keyof()
const configuration = z.object({
  title: nullable, slug: nullable, seoTitle: nullable, description: nullable,
  ogTitle: nullable, ogDescription: nullable, ogTitleCopied: z.boolean().nullable(), ogDescriptionCopied: z.boolean().nullable(),
  ogImageUrl: nullable, ogImageAssetId: nullable, lastUpdated: nullable,
})
export type WebflowMetaConfiguration = z.infer<typeof configuration>
export const webflowMetaResultSchema = z.object({
  page: z.string(),
  pageId: nullable, localeId: nullable, locale: z.enum(['primary', 'secondary']).nullable(),
  status: z.enum(['preview', 'updated', 'unchanged', 'ignored', 'not_found', 'conflict', 'scope', 'refused', 'failed', 'unverified']),
  ignoredFields: z.array(field),
  changedFields: z.array(field),
  mismatchedFields: z.array(z.string()),
  findings: z.array(z.object({
    code: z.enum(['missing-seo-title', 'missing-description', 'duplicate-seo-title', 'duplicate-description']),
    peerPageIds: z.array(z.string()),
  })),
  before: configuration.nullable(), proposed: configuration.nullable(), after: configuration.nullable(),
  publicMetadata: z.object({
    source: z.literal('server-html'), state: z.string(), status: z.number().nullable(), url: nullable, observedAt: z.iso.datetime(),
    declarations: z.array(z.object({ kind: z.string(), name: nullable, value: nullable })),
  }).nullable(),
  publication: z.enum(['not_requested', 'may_require_designer_publish']),
  message: nullable,
})
export const webflowMetaDtoSchema = z.object({ dryRun: z.boolean(), rows: z.array(webflowMetaResultSchema) })
export type WebflowMetaDto = z.infer<typeof webflowMetaDtoSchema>
export type WebflowMetaResult = z.infer<typeof webflowMetaResultSchema>

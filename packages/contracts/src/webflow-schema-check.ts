import { z } from 'zod'
import { webflowResourceIdSchema } from './webflow-inventory.js'
import { webflowPublicHtmlTransportSchema, webflowPublicSchemaBlockSchema } from './webflow-seo-html.js'

export const webflowSchemaCheckQuerySchema = z.strictObject({
  localeId: webflowResourceIdSchema.optional(),
  host: z.string().min(1).max(253).optional(),
})
export type WebflowSchemaCheckQuery = z.infer<typeof webflowSchemaCheckQuerySchema>

export const webflowSchemaCheckDtoSchema = z.object({
  siteId: z.string(), projectName: z.string(), itemId: z.string(), collectionId: z.string(),
  localeId: z.string().nullable(), cmsLocaleId: z.string().nullable(), url: z.string().nullable(),
  observedAt: z.iso.datetime(), field: z.string(), lastPublished: z.string().nullable(),
  lastUpdated: z.string().nullable(),
  transport: webflowPublicHtmlTransportSchema.nullable(),
  staged: webflowPublicSchemaBlockSchema.nullable(), live: webflowPublicSchemaBlockSchema.nullable(),
  blocks: z.array(webflowPublicSchemaBlockSchema),
  publicTypes: z.array(z.string()),
  stagedMatchesLive: z.boolean().nullable(),
  state: z.enum(['unavailable', 'unset', 'missing', 'matched', 'malformed', 'stale', 'conflict']),
  templateEmbedMissing: z.boolean(),
  differences: z.array(z.object({
    field: z.string(), blockId: z.string(), pointer: z.string(), expected: z.string().nullable(), observed: z.string().nullable(),
  })),
})
export type WebflowSchemaCheckDto = z.infer<typeof webflowSchemaCheckDtoSchema>

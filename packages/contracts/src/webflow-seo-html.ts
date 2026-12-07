import { z } from 'zod'

const nullableText = z.string().nullable()
const coverageSchema = z.enum(['complete', 'partial', 'unavailable'])
const locatorSchema = z.object({
  tag: z.string(),
  offset: z.number().int().nonnegative(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
})
const evidence = z.object({
  id: z.string(),
  // HTTP header observations have no location in the HTML source.
  location: locatorSchema.nullable(),
})

export const webflowPublicHtmlTransportSchema = z.object({
  source: z.literal('server-html'),
  state: z.enum(['available', 'unavailable', 'refused', 'non-html', 'truncated', 'busy']),
  coverage: coverageSchema,
  observedAt: z.iso.datetime(),
  requestedUrl: z.string(),
  finalUrl: nullableText,
  status: z.number().int().nullable(),
  retryAfterMs: z.number().int().nonnegative().nullable().optional(),
  contentType: nullableText,
  contentHash: nullableText,
  redirects: z.array(z.object({ from: z.string(), to: z.string(), status: z.number().int() })),
})
export type WebflowPublicHtmlTransport = z.infer<typeof webflowPublicHtmlTransportSchema>

const metadataSchema = evidence.extend({
  kind: z.enum(['language', 'title', 'description', 'canonical', 'hreflang', 'open-graph', 'social', 'robots', 'x-robots-tag']),
  name: nullableText,
  value: nullableText,
  resolvedUrl: nullableText,
})
const headingSchema = evidence.extend({ level: z.number().int().min(1).max(6), text: z.string() })
const textSchema = evidence.extend({ text: z.string() })
const linkSchema = evidence.extend({
  authoredUrl: z.string(), resolvedUrl: nullableText, text: z.string(),
  rel: z.array(z.string()), kind: z.enum(['internal', 'external', 'non-http', 'unresolved']),
})
const imageSchema = evidence.extend({
  authoredSrc: nullableText, resolvedSrc: nullableText, alt: nullableText,
  hasAlt: z.boolean(), width: z.number().int().nonnegative().nullable(), height: z.number().int().nonnegative().nullable(),
})
const jsonLdEntitySchema = z.object({
  pointer: z.string(), entityId: nullableText, types: z.array(z.string()),
  // Absent on historical observations. An incomplete hash map cannot prove a fact was removed.
  observedFactCount: z.number().int().nonnegative().optional(),
  factHashes: z.record(z.string(), z.string()).optional(),
  references: z.array(z.object({ pointer: z.string(), entityId: z.string() })),
})
export const webflowPublicSchemaBlockSchema = evidence.extend({
  state: z.enum(['valid', 'invalid', 'truncated']),
  error: nullableText,
  entities: z.array(jsonLdEntitySchema),
})

export const webflowPublicSeoFindingSchema = z.object({
  code: z.enum([
    'missing-title', 'conflicting-title', 'missing-description', 'conflicting-description',
    'missing-canonical', 'invalid-canonical', 'conflicting-canonical',
    'noindex-conflict', 'missing-h1', 'heading-gap', 'missing-image-alt',
    'missing-structured-data', 'invalid-structured-data',
  ]),
  source: z.literal('server-html'),
  evidenceIds: z.array(z.string()),
})
export type WebflowPublicSeoFinding = z.infer<typeof webflowPublicSeoFindingSchema>

export const webflowPublicHtmlSchema = z.object({
  transport: webflowPublicHtmlTransportSchema,
  metadata: z.array(metadataSchema),
  headings: z.array(headingSchema),
  content: z.array(textSchema),
  links: z.array(linkSchema),
  images: z.array(imageSchema),
  schema: z.array(webflowPublicSchemaBlockSchema),
  findings: z.array(webflowPublicSeoFindingSchema),
})
export type WebflowPublicHtmlDto = z.infer<typeof webflowPublicHtmlSchema>
export type WebflowPublicMetadata = z.infer<typeof metadataSchema>
export type WebflowPublicSchemaEntity = z.infer<typeof jsonLdEntitySchema>
export type WebflowPublicSchemaBlock = z.infer<typeof webflowPublicSchemaBlockSchema>

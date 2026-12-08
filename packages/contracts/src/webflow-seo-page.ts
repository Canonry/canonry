import { z } from 'zod'
import { webflowItemDetailDtoSchema, webflowPageDetailDtoSchema, webflowResourceIdSchema } from './webflow-inventory.js'
import { webflowPublicHtmlSchema } from './webflow-seo-html.js'

export const webflowSeoSectionSchema = z.enum(['content', 'links', 'images', 'metadata', 'schema', 'crawl', 'source', 'public'])
export type WebflowSeoSection = z.infer<typeof webflowSeoSectionSchema>
const nullableText = z.string().nullable()
export const webflowSeoPageQuerySchema = z.strictObject({
  url: z.url({ protocol: /^https$/ }).max(2048).refine(value => {
    const url = URL.parse(value)
    return !!url && !url.port && !url.username && !url.password && !url.search && !url.hash
  }).optional(),
  id: webflowResourceIdSchema.optional(),
  localeId: z.string().min(1).max(128).optional(),
  host: z.string().min(1).max(253).optional(),
  include: z.string().min(1).max(128).refine(value => value.split(',').every(section => webflowSeoSectionSchema.safeParse(section).success)).optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).refine(query => (query.id === undefined) !== (query.url === undefined) && !(query.url && query.host),
  'Supply one Webflow URL or identity. Use host only with an identity.')
export type WebflowSeoPageQuery = z.infer<typeof webflowSeoPageQuerySchema>

const count = z.number().int().nonnegative()
const crawl = z.object({
  source: z.literal('agent-readiness'), runId: z.string(), attemptId: z.string(), observedAt: z.string(),
  coverage: z.enum(['complete', 'partial']), agent: nullableText, url: z.string(), finalUrl: nullableText,
  fetchState: z.string(), httpStatus: z.number().nullable(), discoverySource: z.string(),
  sitemapMetadata: z.record(z.string(), z.unknown()), directives: z.record(z.string(), z.unknown()),
  canonicalUrl: nullableText, indexabilityState: z.string(), indexabilityReasons: z.array(z.string()),
  inboundUniqueEdges: count, inboundOccurrences: count, robotsAccess: z.enum(['blocked', 'fetched', 'unobserved']),
  searchIndexing: z.literal('unobserved'),
})
const source = webflowItemDetailDtoSchema.pick({ staged: true, live: true, stagedState: true, liveState: true }).extend({
  page: webflowPageDetailDtoSchema.nullable(),
  collection: webflowItemDetailDtoSchema.shape.collection.nullable(),
  differences: z.array(z.object({ field: z.string(), stagedEvidenceId: z.string(), liveEvidenceId: z.string() })),
})
export const webflowSeoPageDtoSchema = z.object({
  projectName: z.string(), siteId: z.string(), resourceId: z.string(), identity: z.string(), kind: z.enum(['page', 'cms']),
  localeId: nullableText, cmsLocaleId: nullableText, url: nullableText, observedAt: z.iso.datetime(),
  revision: z.string(), coverage: z.enum(['complete', 'partial', 'unavailable']),
  warnings: webflowPageDetailDtoSchema.shape.warnings,
  editorTitle: nullableText, liveTitle: nullableText, publicTitle: nullableText,
  source: source.nullable(), publicHtml: webflowPublicHtmlSchema.nullable(), crawl: crawl.nullable(),
  findings: webflowPublicHtmlSchema.shape.findings,
  canonicalIssues: z.array(z.object({ code: z.literal('broken-canonical-target'), target: z.string(),
    source: z.literal('agent-readiness'), runId: z.string(), observedAt: z.string(), httpStatus: z.number(), evidenceId: z.string() })),
  sections: z.array(z.object({ section: webflowSeoSectionSchema, total: count, returned: count, truncated: z.boolean() })),
  total: count, returned: count, truncated: z.boolean(), nextCursor: nullableText,
})
export type WebflowSeoPageDto = z.infer<typeof webflowSeoPageDtoSchema>

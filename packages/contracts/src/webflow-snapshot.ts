import { z } from 'zod'
import { runStatusSchema } from './run.js'
import { webflowPublicHtmlSchema } from './webflow-seo-html.js'
import { webflowSeoProjectSignalsSchema, webflowSeoSignalsSchema } from './webflow-seo-signals.js'

const id = z.string().min(1).max(256)
const instant = z.iso.datetime()
const cursor = z.string().min(1).max(4096)
const publicUrl = z.url({ protocol: /^https?$/ })
const paging = {
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(100).optional(),
}
const resultPaging = {
  total: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
  truncated: z.boolean(),
  nextCursor: z.string().nullable(),
}

export const webflowSnapshotFailureSchema = z.enum([
  'provider_rate_limited', 'interrupted', 'source_changed', 'inventory_partial', 'expired', 'storage_limit',
])
export type WebflowSnapshotFailure = z.infer<typeof webflowSnapshotFailureSchema>

export const webflowSyncRequestSchema = z.strictObject({
  localeId: id.optional(),
  host: z.string().min(1).max(253).optional(),
  resume: cursor.optional(),
  full: z.boolean().optional(),
})
export type WebflowSyncRequest = z.infer<typeof webflowSyncRequestSchema>

export const webflowSnapshotSchema = z.object({
  id,
  projectId: id,
  siteId: id,
  localeId: id.nullable(),
  host: z.string().nullable(),
  status: runStatusSchema,
  full: z.boolean(),
  catalogComplete: z.boolean(),
  analysisCoverage: z.enum(['pinned', 'partial']),
  analysisWarning: z.literal('storedSourcesChanged').nullable(),
  startedAt: instant,
  finishedAt: instant.nullable(),
  sourceRevision: z.string().nullable(),
  total: z.number().int().nonnegative().nullable(),
  seen: z.number().int().nonnegative(),
  failure: webflowSnapshotFailureSchema.nullable(),
})
export type WebflowSnapshotDto = z.infer<typeof webflowSnapshotSchema>

export const webflowSnapshotObservationSchema = z.object({
  id,
  identity: id,
  kind: z.enum(['page', 'cms']),
  resourceId: id,
  localeId: id.nullable(),
  cmsLocaleId: id.nullable(),
  collectionId: id.nullable(),
  title: z.string().nullable(),
  authoredUrl: publicUrl,
  resolvedUrl: publicUrl.nullable(),
  canonical: publicUrl.nullable(),
  observedAt: instant,
  sourceRevision: z.string().nullable(),
  contentHash: z.string().nullable(),
  publication: z.enum(['reported_published', 'live_api']),
  coverage: z.enum(['complete', 'partial', 'unavailable']),
  publicEvidence: webflowPublicHtmlSchema.nullable(),
  signals: webflowSeoSignalsSchema.nullable(),
})
export type WebflowSnapshotObservationDto = z.infer<typeof webflowSnapshotObservationSchema>

export const webflowSyncDtoSchema = z.object({
  snapshot: webflowSnapshotSchema,
  resume: z.string().nullable(),
  retryAt: instant.nullable(),
})
export type WebflowSyncDto = z.infer<typeof webflowSyncDtoSchema>

const sectionSchema = z.enum(['inventory', 'content', 'metadata', 'links', 'assets', 'schema', 'queries', 'competitors', 'signals'])
export const webflowSeoContextQuerySchema = z.strictObject({
  snapshot: id.optional(),
  url: publicUrl.optional(),
  localeId: id.optional(),
  collection: id.optional(),
  host: z.string().min(1).max(253).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  include: z.array(sectionSchema).max(sectionSchema.options.length).optional(),
  ...paging,
})
export type WebflowSeoContextQuery = z.infer<typeof webflowSeoContextQuerySchema>

export const webflowSeoContextDtoSchema = z.object({
  snapshot: webflowSnapshotSchema.nullable(),
  latestAttempt: webflowSnapshotSchema.nullable(),
  missing: z.object({ reason: z.string(), command: z.string() }).nullable(),
  rows: z.array(webflowSnapshotObservationSchema.extend({
    duplicates: z.object({
      title: z.array(z.object({ id, url: publicUrl })),
      description: z.array(z.object({ id, url: publicUrl })),
      body: z.array(z.object({ id, url: publicUrl })),
    }).optional(),
  })),
  urlMatch: z.object({ state: z.enum(['exact', 'ambiguous', 'canonical-only', 'missing']), identities: z.array(id) }).nullable(),
  projectSignals: webflowSeoProjectSignalsSchema.nullable(),
  freshness: z.object({ startedAt: instant, finishedAt: instant.nullable() }).nullable(),
  ...resultPaging,
})
export type WebflowSeoContextDto = z.infer<typeof webflowSeoContextDtoSchema>

export const webflowChangesQuerySchema = z.strictObject({
  since: id,
  snapshot: id.optional(),
  ...paging,
})
export type WebflowChangesQuery = z.infer<typeof webflowChangesQuerySchema>

const fieldChange = z.object({
  field: z.enum(['text', 'headings', 'metadata', 'canonicals', 'links', 'images', 'structuredData']),
  oldEvidenceIds: z.array(z.string()),
  newEvidenceIds: z.array(z.string()),
})
export type WebflowSnapshotFieldChange = z.infer<typeof fieldChange>
export const webflowSnapshotChangeSchema = z.object({
  identity: id,
  kind: z.enum(['added', 'removed', 'changed']),
  localeId: id.nullable(),
  oldObservationId: id.nullable(),
  newObservationId: id.nullable(),
  oldUrl: publicUrl.nullable(),
  newUrl: publicUrl.nullable(),
  urlChanged: z.boolean(),
  publicationChanged: z.boolean(),
  fields: z.array(fieldChange),
})
export type WebflowSnapshotChangeDto = z.infer<typeof webflowSnapshotChangeSchema>
export const webflowChangesDtoSchema = z.object({
  since: webflowSnapshotSchema,
  snapshot: webflowSnapshotSchema,
  removalsMeasured: z.boolean(),
  rows: z.array(webflowSnapshotChangeSchema),
  ...resultPaging,
})
export type WebflowChangesDto = z.infer<typeof webflowChangesDtoSchema>

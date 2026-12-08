import { z } from 'zod'
import { webflowResourceIdSchema } from './webflow-inventory.js'
import { webflowPublicHtmlSchema } from './webflow-seo-html.js'

const webflowReleaseOptionsSchema = z.strictObject({
  localeId: webflowResourceIdSchema.optional().describe('Site or CMS locale ID. Uses the primary locale by default.'),
  host: z.string().min(1).max(253).optional().describe('Connected Webflow site hostname for public verification.'),
})

export const webflowPublishItemRequestSchema = webflowReleaseOptionsSchema.extend({
  expectedUpdated: z.iso.datetime({ offset: true }).describe('Last-updated timestamp of the reviewed staged item.'),
})
export type WebflowPublishItemRequest = z.infer<typeof webflowPublishItemRequestSchema>

export const webflowUnpublishItemRequestSchema = webflowReleaseOptionsSchema
export type WebflowUnpublishItemRequest = z.infer<typeof webflowUnpublishItemRequestSchema>

const itemObservation = z.object({
  itemId: webflowResourceIdSchema,
  cmsLocaleId: z.string().nullable(),
  url: z.string().nullable(),
  lastUpdated: z.string(),
  lastPublished: z.string().nullable(),
  observedAt: z.iso.datetime(),
})

const releasePublicSchema = z.object({
  attempts: z.number().int().positive(),
  observedAt: z.iso.datetime(),
  state: webflowPublicHtmlSchema.shape.transport.shape.state,
  status: z.number().int().nullable(),
  finalUrl: z.string().nullable(),
  redirects: webflowPublicHtmlSchema.shape.transport.shape.redirects,
  title: z.string().nullable(),
  titleMatches: z.boolean(),
  bodyMatches: z.boolean().nullable(),
  bodyMarker: z.string().nullable(),
  canonical: z.array(z.string()),
  robots: z.array(z.object({ name: z.string().nullable(), value: z.string() })),
  indexDirective: z.enum(['noindex', 'index', 'unspecified']),
  crawlability: z.literal('unverified'),
  indexing: z.literal('unverified'),
  headings: z.array(z.object({ level: z.number().int(), text: z.string() })),
  schema: z.array(z.object({
    state: z.enum(['valid', 'invalid', 'truncated']),
    types: z.array(z.string()),
  })),
})

const releaseIdentity = z.object({
  collectionId: webflowResourceIdSchema,
  itemId: webflowResourceIdSchema,
  cmsLocaleId: z.string().nullable(),
  requestedAt: z.iso.datetime(),
  observedAt: z.iso.datetime(),
})

export const webflowPublishItemDtoSchema = releaseIdentity.extend({
  submission: z.enum(['accepted', 'rejected', 'unknown', 'already-live']),
  published: z.boolean(),
  served: z.boolean(),
  url: z.string().nullable(),
  previous: itemObservation.nullable(),
  current: itemObservation.nullable(),
  previousUrlState: z.enum(['same-url', 'unresolved']).nullable(),
  public: releasePublicSchema.nullable(),
})
export type WebflowPublishItemDto = z.infer<typeof webflowPublishItemDtoSchema>

export const webflowUnpublishItemDtoSchema = releaseIdentity.extend({
  submission: z.enum(['accepted', 'unknown', 'already-absent']),
  unpublished: z.boolean(),
  previous: itemObservation.nullable(),
  current: itemObservation.nullable(),
  staged: itemObservation.nullable(),
})
export type WebflowUnpublishItemDto = z.infer<typeof webflowUnpublishItemDtoSchema>

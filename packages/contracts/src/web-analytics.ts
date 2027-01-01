import { z } from 'zod'
import { aiReferralEngineSchema } from './ai-referral-engine.js'
import { measurementStableKeySchema } from './measurement-plan.js'
import { fraction } from './ratio-unit.js'

/**
 * Web analytics providers bring a site's own analytics (Amplitude first;
 * Mixpanel, PostHog, Plausible, Heap or Adobe Analytics later) into Canonry as
 * aggregate AI-referral counts, for sites that cannot run GA4.
 *
 * A provider is described entirely by one {@link WebAnalyticsProviderDescriptor}.
 * Storage, sync runs, routes, CLI and MCP read the descriptor, so adding a
 * provider never edits a shared surface (`packages/integration-web-analytics`).
 *
 * Aggregate only, for every provider: counts by day, AI source and landing
 * page, plus each day's site total in the same unit. Never raw events, user or
 * device ids, or user properties.
 *
 * A connection is one provider account for a project. In an Advanced
 * portfolio a connection may be bound to one Property (`targetKey`, the
 * measurement plan's stable key), so each Property keeps its own account and
 * history; a connection without one is project-wide. Pages keep their host,
 * so the same path on two sites never merges.
 */

/** The unit a provider counts in. Fixed per provider id: a provider that counts something else is a different provider. */
export const webAnalyticsCountUnitSchema = z.enum(['page_views', 'sessions', 'visits'])
export type WebAnalyticsCountUnit = z.infer<typeof webAnalyticsCountUnitSchema>
export const WebAnalyticsCountUnits = webAnalyticsCountUnitSchema.enum

/**
 * Which value attributed a count to an AI source.
 *
 * - `referrer`: the referring host the browser sent.
 * - `utm`: a `utm_source` tag on a page view that arrived with no referrer
 *   (an assistant's app opening a tagged link, for example).
 * - `source`: the provider's own merged attribution (referrer or campaign tag),
 *   for a provider that reports only one source dimension.
 */
export const webAnalyticsSignalSchema = z.enum(['referrer', 'utm', 'source'])
export type WebAnalyticsSignal = z.infer<typeof webAnalyticsSignalSchema>
export const WebAnalyticsSignals = webAnalyticsSignalSchema.enum

/**
 * The landing page of counts a provider could not break down by page (a
 * provider's group limit cut the page list short). Counted in every total,
 * listed as its own row, never matched to a real page.
 */
export const WEB_ANALYTICS_OTHER_LANDING_PAGES = '(other)'

/** The landing page of counts whose page the provider did not record. */
export const WEB_ANALYTICS_UNKNOWN_LANDING_PAGE = '(not set)'

/** Rolling windows the stored read accepts. Explicit dates win over the window. */
export const WEB_ANALYTICS_WINDOWS = ['7d', '30d', '90d', '180d', 'all'] as const
export const WEB_ANALYTICS_DEFAULT_WINDOW = '30d'

/** Days a sync refreshes when the request names none. */
export const WEB_ANALYTICS_DEFAULT_SYNC_DAYS = 30

export const webAnalyticsFieldKindSchema = z.enum(['secret', 'choice', 'text'])
export type WebAnalyticsFieldKind = z.infer<typeof webAnalyticsFieldKindSchema>

/** One credential (secret) or setting (not secret) a provider takes on connect. */
export const webAnalyticsFieldSchema = z.object({
  /** Key in the connect request's `credentials` or `settings` map. */
  key: z.string(),
  label: z.string(),
  description: z.string(),
  /** `secret` values are stored in config.yaml and never returned; `choice` takes one of `options`; `text` is free text. */
  kind: webAnalyticsFieldKindSchema,
  required: z.boolean(),
  options: z.array(z.string()).optional(),
  /** Used when the field is omitted. Settings only. */
  default: z.string().optional(),
  /**
   * Whether the value names the data the counts come from (a project key, a
   * region, the event counted). Changing one on reconnect clears that
   * connection's stored counts, which came from the old source; changing any
   * other field (a rotated secret) keeps them. Other connections keep theirs.
   */
  identifiesSource: z.boolean(),
})
export type WebAnalyticsField = z.infer<typeof webAnalyticsFieldSchema>

/** Everything shared surfaces know about a provider. */
export const webAnalyticsProviderDescriptorSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  description: z.string(),
  countUnit: webAnalyticsCountUnitSchema,
  /** The provider's own API documentation the adapter follows. */
  vendorDocsUrl: z.string(),
  /** Canonry's page for this provider, relative to the repository root. */
  docsPath: z.string(),
  credentials: z.array(webAnalyticsFieldSchema),
  settings: z.array(webAnalyticsFieldSchema),
  /** Longest window one sync refreshes; a longer request is clamped. */
  maxSyncDays: z.number().int().positive(),
})
export type WebAnalyticsProviderDescriptor = z.infer<typeof webAnalyticsProviderDescriptorSchema>

export const webAnalyticsProvidersResponseSchema = z.object({
  providers: z.array(webAnalyticsProviderDescriptorSchema),
})
export type WebAnalyticsProvidersResponse = z.infer<typeof webAnalyticsProvidersResponseSchema>

export const webAnalyticsConnectRequestSchema = z.object({
  provider: z.string().min(1),
  /** Revision from status, or "absent" when this scope had no connection. */
  expectedRevision: z.string().min(1).optional(),
  /**
   * Bind the connection to one Property of the current measurement plan (its
   * stable key). Omit it for the project-wide connection.
   */
  targetKey: measurementStableKeySchema.optional(),
  /** Secret fields, by the descriptor's credential keys. */
  credentials: z.record(z.string(), z.string()),
  /** Non-secret fields, by the descriptor's setting keys. Omitted ones take their default. */
  settings: z.record(z.string(), z.string()).optional(),
}).strict()
export type WebAnalyticsConnectRequest = z.infer<typeof webAnalyticsConnectRequestSchema>

export const webAnalyticsSyncRequestSchema = z.object({
  /** Sync one provider. Omit it to sync every connected provider, one run per connection. */
  provider: z.string().min(1).optional(),
  /** Sync only the connection bound to this Property. */
  targetKey: measurementStableKeySchema.optional(),
  /** Days to refresh, ending today. Clamped to the provider's `maxSyncDays`. */
  days: z.number().int().optional(),
}).strict()
export type WebAnalyticsSyncRequest = z.infer<typeof webAnalyticsSyncRequestSchema>

const count = z.number().int().nonnegative()

export const webAnalyticsLastSyncSchema = z.object({
  runId: z.string(),
  status: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
})
export type WebAnalyticsLastSync = z.infer<typeof webAnalyticsLastSyncSchema>

/** One provider connection of a project. Secrets never appear. */
export const webAnalyticsConnectionDtoSchema = z.object({
  provider: z.string(),
  /** Source binding changed. Only review and recovery are available. */
  reconnectRequired: z.boolean().optional(),
  /** Opaque precondition for connect and disconnect. Older hosts omit it. */
  revision: z.string().min(1).optional(),
  /** The Property the connection is bound to; null for the project-wide connection. */
  targetKey: z.string().nullable(),
  displayName: z.string(),
  countUnit: webAnalyticsCountUnitSchema,
  /** Every setting with its effective value (defaults filled in). */
  settings: z.record(z.string(), z.string()),
  /** When the current data source was connected; counts stored before it were cleared. */
  connectedAt: z.string(),
  updatedAt: z.string(),
  /** The provider's latest sync run, or null before the first one. */
  lastSync: webAnalyticsLastSyncSchema.nullable(),
  /** First and last day with a stored daily total, or null when nothing is stored. */
  dataFrom: z.string().nullable(),
  dataThrough: z.string().nullable(),
})
export type WebAnalyticsConnectionDto = z.infer<typeof webAnalyticsConnectionDtoSchema>

export const webAnalyticsStatusResponseSchema = z.object({
  connections: z.array(webAnalyticsConnectionDtoSchema),
})
export type WebAnalyticsStatusResponse = z.infer<typeof webAnalyticsStatusResponseSchema>

export const webAnalyticsVerificationSchema = z.object({
  /** Whether the provider reported the event the sync counts; null when the provider cannot tell. */
  trackedEventSeen: z.boolean().nullable(),
  /** Plain-language findings from the check, such as an event the provider has never received. */
  notes: z.array(z.string()),
})
export type WebAnalyticsVerification = z.infer<typeof webAnalyticsVerificationSchema>

export const webAnalyticsConnectResponseSchema = z.object({
  connection: webAnalyticsConnectionDtoSchema,
  verification: webAnalyticsVerificationSchema,
  /** True when this connect changed the data source and this connection's stored counts were cleared. */
  clearedStoredData: z.boolean(),
})
export type WebAnalyticsConnectResponse = z.infer<typeof webAnalyticsConnectResponseSchema>

export const webAnalyticsDisconnectResponseSchema = z.object({
  provider: z.string(),
  targetKey: z.string().nullable(),
  /** False when nothing was connected (the call is idempotent). */
  disconnected: z.boolean(),
})
export type WebAnalyticsDisconnectResponse = z.infer<typeof webAnalyticsDisconnectResponseSchema>

/** What one connection's sync stored. */
export const webAnalyticsSyncResultSchema = z.object({
  provider: z.string(),
  /** The connection's Property; null for the project-wide connection. */
  targetKey: z.string().nullable(),
  runId: z.string(),
  /** Inclusive dates asked of the provider, in the provider's reporting days. */
  startDate: z.string(),
  endDate: z.string(),
  /** The window refreshed, after clamping. */
  days: count,
  /** The window the request asked for; null when it named none. */
  requestedDays: count.nullable(),
  clamped: z.boolean(),
  /** Days stored with a site total: each is measured, so a complete day without an AI row is a measured zero. */
  totalDays: count,
  /** Stored days with missing or truncated source coverage. */
  incompleteDays: count,
  /** Days left unmeasured because the provider reported more AI referrals than total traffic. */
  droppedDays: count,
  /** AI-referral rows stored (one per day, signal, source and landing page). */
  aiReferralRows: count,
  /** Sum of the AI-referral counts stored, in the provider's `countUnit`. */
  aiReferralCount: count,
  /** Requests made to the provider. */
  requests: count,
  /**
   * True when a provider limit cut a breakdown short. A page list cut short
   * keeps its remainder as the `(other)` landing page; a source list cut short
   * loses its smallest sources.
   */
  breakdownCapped: z.boolean(),
  syncedAt: z.string(),
})
export type WebAnalyticsSyncResult = z.infer<typeof webAnalyticsSyncResultSchema>

export const webAnalyticsSyncResponseSchema = z.object({
  syncs: z.array(webAnalyticsSyncResultSchema),
})
export type WebAnalyticsSyncResponse = z.infer<typeof webAnalyticsSyncResponseSchema>

export const webAnalyticsEngineCountSchema = z.object({
  engine: aiReferralEngineSchema,
  label: z.string(),
  count,
  /** The engine's 0..1 share of the range's AI-referral count; the shares add up to 1. */
  share: fraction(),
})
export type WebAnalyticsEngineCount = z.infer<typeof webAnalyticsEngineCountSchema>

export const webAnalyticsSourceCountSchema = z.object({
  signal: webAnalyticsSignalSchema,
  /** The value as the provider reported it (`chatgpt.com`, `www.perplexity.ai`). */
  source: z.string(),
  engine: aiReferralEngineSchema,
  count,
})
export type WebAnalyticsSourceCount = z.infer<typeof webAnalyticsSourceCountSchema>

export const webAnalyticsDaySchema = z.object({
  date: z.string(),
  /** A sync stored the day's site total. */
  measured: z.boolean(),
  /**
   * Measured, and every AI source was counted, so the AI-referral count is a
   * reading, zero included. Missing or truncated source coverage leaves the
   * AI count unknown.
   */
  complete: z.boolean(),
  /** AI-referral count; null unless the day is complete. */
  aiReferrals: count.nullable(),
  /** The day's site total in the same unit; null on an unmeasured day, and on every day of a `url-matchers` read. */
  siteTotal: count.nullable(),
  /** AI-referral count per engine id on a complete day; only engines with a count appear. */
  byEngine: z.record(z.string(), count),
})
export type WebAnalyticsDay = z.infer<typeof webAnalyticsDaySchema>

export const webAnalyticsLandingPageSchema = z.object({
  /** The page's host; null when the provider reported only a path, and for `(other)` and `(not set)`. */
  host: z.string().nullable(),
  /** The page's path, or `(other)` for counts the provider could not break down by page. */
  landingPage: z.string(),
  count,
  /** The page's 0..1 share of the range's AI-referral count. */
  share: fraction(),
  engines: z.array(z.object({ engine: aiReferralEngineSchema, count })),
})
export type WebAnalyticsLandingPage = z.infer<typeof webAnalyticsLandingPageSchema>

/**
 * How a read tied its counts to `targetKey`.
 *
 * - `connection`: every count is the connection's own: the Property's
 *   connection, or the project-wide one when `targetKey` is null.
 * - `url-matchers`: the project-wide connection's counts whose page the
 *   current measurement plan's URL matchers attribute to the Property. The
 *   provider's site total covers every Property, so no site total or share
 *   is reported.
 */
export const webAnalyticsAttributionSchema = z.enum(['connection', 'url-matchers'])
export type WebAnalyticsAttribution = z.infer<typeof webAnalyticsAttributionSchema>
export const WebAnalyticsAttributions = webAnalyticsAttributionSchema.enum

/**
 * Stored AI-referral counts from one provider connection over one range.
 * Every figure is computed here so the CLI, MCP and any dashboard read the
 * same numbers.
 */
export const webAnalyticsAiReferralsResponseSchema = z.object({
  provider: z.string(),
  /** The Property read; null for the project-wide connection. */
  targetKey: z.string().nullable(),
  attribution: webAnalyticsAttributionSchema,
  /**
   * With `url-matchers`: AI referrals on the complete days that may be the
   * Property's but cannot be attributed to it: the page names no host or is a
   * bucket (`(other)`, `(not set)`), or several Properties' URL matchers tie
   * on it. The Property's count is a lower bound when this is above zero.
   * Null with `connection`.
   */
  unattributedAiReferrals: count.nullable(),
  displayName: z.string(),
  countUnit: webAnalyticsCountUnitSchema,
  range: z.object({
    startDate: z.string().nullable(),
    endDate: z.string().nullable(),
    window: z.string(),
  }),
  lastSyncedAt: z.string().nullable(),
  /** Complete days in `days`: the days every total, engine, source and page below covers. */
  measuredDays: count,
  /** Days excluded from every total because source coverage was missing or truncated. */
  incompleteDays: count,
  totals: z.object({
    /** AI-referral count over the complete days. */
    aiReferrals: count,
    /** Site total over the same days; null when no day is complete, and with `url-matchers`. */
    siteTotal: count.nullable(),
    /** `aiReferrals` as a 0..1 share of `siteTotal`; null when `siteTotal` is. */
    aiShare: fraction().nullable(),
  }),
  /** Engines with a count, largest first. */
  engines: z.array(webAnalyticsEngineCountSchema),
  /** Each reported source value, largest first. */
  sources: z.array(webAnalyticsSourceCountSchema),
  /** Every calendar day of the range, oldest first. */
  days: z.array(webAnalyticsDaySchema),
  /** Landing pages (host and path), largest first, up to `limit`. */
  landingPages: z.array(webAnalyticsLandingPageSchema),
  /** Distinct landing pages in the range before `limit`. */
  landingPagesTotal: count,
})
export type WebAnalyticsAiReferralsResponse = z.infer<typeof webAnalyticsAiReferralsResponseSchema>

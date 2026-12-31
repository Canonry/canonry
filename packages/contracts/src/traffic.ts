import { linearTrendSchema } from './statistics.js'
import { z } from 'zod'
import { credentialTextSchema } from './credential-text.js'
import { runStatusSchema } from './run.js'
import { cloudflareQueueDrainSummarySchema, runSyncSummarySchema } from './run-sync-summary.js'
import { aiReferralTrafficClassSchema } from './traffic-class.js'
import type { TrafficCrawlerSegments, TrafficPathClass } from './traffic-path.js'

/**
 * Per-class breakdown of crawler hits (content / sitemap / robots / asset /
 * other). Read-time segmentation of `crawlerHits` so the headline "content was
 * crawled" number is not inflated by sitemap/robots polling and asset fetches.
 * The five buckets always sum to the total `crawlerHits`. `satisfies` ties the
 * schema to the {@link TrafficCrawlerSegments} helper interface so the two
 * cannot drift.
 */
export const trafficCrawlerSegmentsSchema = z.object({
  content: z.number().int().nonnegative(),
  sitemap: z.number().int().nonnegative(),
  robots: z.number().int().nonnegative(),
  asset: z.number().int().nonnegative(),
  other: z.number().int().nonnegative(),
}) satisfies z.ZodType<TrafficCrawlerSegments>

export const trafficPathClassSchema = z.enum([
  'content',
  'sitemap',
  'robots',
  'asset',
  'other',
]) satisfies z.ZodType<TrafficPathClass>

export const trafficSourceTypeSchema = z.enum([
  'cloud-run',
  'wordpress',
  'cloudflare',
  'vercel',
  'generic-log',
])
export type TrafficSourceType = z.infer<typeof trafficSourceTypeSchema>
export const TrafficSourceTypes = trafficSourceTypeSchema.enum

export const trafficAdapterCapabilitySchema = z.enum([
  'raw-request-events',
  'aggregate-request-metrics',
  'request-url',
  'status-code',
  'user-agent',
  'remote-ip',
  'referer',
  'cursor-pull',
])
export type TrafficAdapterCapability = z.infer<typeof trafficAdapterCapabilitySchema>
export const TrafficAdapterCapabilities = trafficAdapterCapabilitySchema.enum

export const trafficEvidenceKindSchema = z.enum(['raw-request', 'aggregate-bucket'])
export type TrafficEvidenceKind = z.infer<typeof trafficEvidenceKindSchema>
export const TrafficEvidenceKinds = trafficEvidenceKindSchema.enum

export const trafficEventConfidenceSchema = z.enum(['observed', 'provider-aggregated', 'inferred'])
export type TrafficEventConfidence = z.infer<typeof trafficEventConfidenceSchema>
export const TrafficEventConfidences = trafficEventConfidenceSchema.enum

export const trafficProviderResourceSchema = z.object({
  type: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
})
export type TrafficProviderResource = z.infer<typeof trafficProviderResourceSchema>

/** Attested by a trusted edge adapter. Never copy this from visitor headers. */
const webBotAuthEvidenceSchema = z.object({
  agent: z.string().url().max(255),
  keyId: z.string().regex(/^[\w-]{43}$/),
}).strict()

export const WEB_BOT_AUTH_MANIFEST_PREFIX = 'web-bot-auth:'

export const normalizedTrafficRequestSchema = z.object({
  sourceType: trafficSourceTypeSchema,
  evidenceKind: z.literal(TrafficEvidenceKinds['raw-request']),
  confidence: z.literal(TrafficEventConfidences.observed),
  eventId: z.string().min(1),
  observedAt: z.string().min(1),
  method: z.string().nullable(),
  requestUrl: z.string().nullable(),
  host: z.string().nullable(),
  path: z.string().min(1),
  queryString: z.string().nullable(),
  status: z.number().int().nullable(),
  userAgent: z.string().nullable(),
  remoteIp: z.string().nullable(),
  referer: z.string().nullable(),
  latencyMs: z.number().nullable(),
  requestSizeBytes: z.number().int().nullable(),
  responseSizeBytes: z.number().int().nullable(),
  providerResource: trafficProviderResourceSchema,
  providerLabels: z.record(z.string(), z.string()),
  webBotAuth: webBotAuthEvidenceSchema.optional(),
})
export type NormalizedTrafficRequest = z.infer<typeof normalizedTrafficRequestSchema>

export const normalizedTrafficPullPageSchema = z.object({
  events: z.array(normalizedTrafficRequestSchema),
  rawEntryCount: z.number().int().nonnegative(),
  skippedEntryCount: z.number().int().nonnegative(),
  nextPageToken: z.string().optional(),
  filter: z.string(),
})
export type NormalizedTrafficPullPage = z.infer<typeof normalizedTrafficPullPageSchema>

export const trafficSourceStatusSchema = z.enum(['connected', 'paused', 'error', 'archived'])
export type TrafficSourceStatus = z.infer<typeof trafficSourceStatusSchema>
export const TrafficSourceStatuses = trafficSourceStatusSchema.enum

export const trafficSourceAuthModeSchema = z.enum(['oauth', 'service-account'])
export type TrafficSourceAuthMode = z.infer<typeof trafficSourceAuthModeSchema>
export const TrafficSourceAuthModes = trafficSourceAuthModeSchema.enum

// Crawler verification tiers. See `packages/integration-traffic/AGENTS.md`:
// A UA alone stays `claimed_unverified`. A valid Web Bot Auth signature or
// a match on published IP ranges verifies the operator; `unknown_ai_like` is reserved for behavioral
// heuristics.
export const verificationStatusSchema = z.enum(['verified', 'claimed_unverified', 'unknown_ai_like'])
export type VerificationStatus = z.infer<typeof verificationStatusSchema>
export const VerificationStatuses = verificationStatusSchema.enum

/**
 * How far a user-triggered AI agent request's claimed identity holds up.
 * `verified` means a valid Web Bot Auth signature or a published IP match. The
 * other levels come from heuristics over that IP check, the user agent and
 * the requested path. None of them identifies a user or proves a task.
 * `likely_fake` requests are counted separately and never added to AI agent
 * hits.
 */
export const agentTrustSchema = z.enum(['verified', 'likely_real', 'unknown', 'likely_fake'])
export type AgentTrust = z.infer<typeof agentTrustSchema>
export const AgentTrustLevels = agentTrustSchema.enum

/** Evidence behind an agent trust level. Several can apply to one request. */
export const agentTrustReasonSchema = z.enum([
  /** The edge verified a request signed by the operator. */
  'web-bot-auth',
  /** The source IP is in the operator's published list. */
  'ip-in-published-list',
  /**
   * The IP was checked and is not in the operator's published list. Never on
   * its own a sign of a fake: lists lag real addresses, and some rotate.
   */
  'ip-outside-published-list',
  /** The source reported no usable client IP, so nothing was checked. */
  'no-ip',
  /** The operator publishes no IP list for this agent. */
  'no-published-list',
  /** The user agent matches the operator's published full user-agent string. */
  'documented-user-agent',
  /** The operator publishes a full user-agent string and this one differs from it. */
  'unusual-user-agent',
  /** The path asks for secrets, version-control data, admin logins or traverses directories. */
  'scanner-path',
  /** The same client (one IP) asked for scanner paths within a few minutes of this request. */
  'scanner-burst',
])
export type AgentTrustReason = z.infer<typeof agentTrustReasonSchema>
export const AgentTrustReasons = agentTrustReasonSchema.enum

/**
 * What a hosted browser agent's request was (Google-Agent, Claude-Agent, Grok Bot),
 * read from its method, path and query:
 * - `page`: a GET the agent made, opening a page, a document or a download.
 *   The only kind counted as an AI user fetch hit.
 * - `action`: any other method the agent sent, wherever it went: a form post,
 *   a checkout, an API write. Kept in agent journeys, not counted.
 * - `resource`: what its page fetched or sent by itself: files, data and API
 *   reads, prefetches, beacons, and HEAD and OPTIONS requests.
 */
export const browserAgentRequestKindSchema = z.enum(['page', 'action', 'resource'])
export type BrowserAgentRequestKind = z.infer<typeof browserAgentRequestKindSchema>
export const BrowserAgentRequestKinds = browserAgentRequestKindSchema.enum

/**
 * IP-range manifest or Web Bot Auth signing key used when a crawler or AI user-fetch event
 * was classified. Persisting this provenance keeps historical verification
 * results auditable after an operator publishes a newer range list.
 */
export const trafficVerificationManifestSchema = z.object({
  /** IP manifest digest or web-bot-auth:<signer origin>:<JWK thumbprint>. */
  id: z.string().min(1),
  source: z.string().min(1),
  version: z.string().min(1),
})
export type TrafficVerificationManifest = z.infer<typeof trafficVerificationManifestSchema>

export const trafficVerificationManifestUsageSchema = z.object({
  manifestId: z.string().min(1),
  manifest: trafficVerificationManifestSchema.nullable(),
  hits: z.number().int().nonnegative(),
})
export type TrafficVerificationManifestUsage = z.infer<typeof trafficVerificationManifestUsageSchema>

export const cloudRunSourceConfigSchema = z.object({
  gcpProjectId: z.string().min(1),
  serviceName: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  authMode: trafficSourceAuthModeSchema,
})
export type CloudRunSourceConfig = z.infer<typeof cloudRunSourceConfigSchema>

/**
 * Persisted in `traffic_sources.configJson` for `sourceType = 'wordpress'`.
 * Credentials (Application Password) live in `~/.canonry/config.yaml`, never here.
 */
export const wordpressTrafficSourceConfigSchema = z.object({
  baseUrl: z.string().url(),
  username: z.string().min(1),
})
export type WordpressTrafficSourceConfig = z.infer<typeof wordpressTrafficSourceConfigSchema>

export const vercelTrafficEnvironmentSchema = z.enum(['production', 'preview'])
export type VercelTrafficEnvironment = z.infer<typeof vercelTrafficEnvironmentSchema>
export const VercelTrafficEnvironments = vercelTrafficEnvironmentSchema.enum

/**
 * Path prefixes whose detail is never stored (`/checkout`, `/account`). A
 * request below one is kept as `<prefix>/*`, without what its query string held
 * apart from `utm_*`. "/" alone is refused: it would hide the whole site.
 */
export const trafficPrivatePathsSchema = z.array(
  z.string().max(200, 'A private path can hold at most 200 characters')
    .regex(/^(?:\/\.*[^\s?#*%;\\/.][^\s?#*%;\\/]*)+\/?$/, 'A private path must start with "/", name a part of the site, and hold no empty or dot segment, space, escape or "?", "#", "*", ";", "\\"'),
).max(50, 'At most 50 private paths')

/** One spelling per prefix: no trailing slash, no repeats. */
export function normalizePrivatePaths(paths: readonly string[]): string[] {
  return [...new Set(paths.map(path => path.replace(/\/+$/, '')))]
}

/**
 * Persisted in `traffic_sources.configJson` for `sourceType = 'vercel'`.
 * The Vercel API token lives in `~/.canonry/config.yaml`, never here.
 */
export const vercelTrafficSourceConfigSchema = z.object({
  /** Vercel project id (e.g. `prj_...`). */
  projectId: z.string().min(1),
  /** Vercel team or account id: the org that owns the project. */
  teamId: z.string().min(1),
  environment: vercelTrafficEnvironmentSchema,
  /** Prefixes stored without the detail below them. Absent on older rows: none. */
  privatePaths: trafficPrivatePathsSchema.optional(),
})
export type VercelTrafficSourceConfig = z.infer<typeof vercelTrafficSourceConfigSchema>

export const trafficSourceDtoSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  sourceType: trafficSourceTypeSchema,
  displayName: z.string(),
  status: trafficSourceStatusSchema,
  /** On a Worker that pushes, when its newest batch arrived: null until the first one. */
  lastSyncedAt: z.string().nullable(),
  lastCursor: z.string().nullable(),
  lastError: z.string().nullable(),
  /**
   * Newest instant a sync clamped past instead of ingesting, or null when no
   * skip is outstanding. Non-null means this source has a known gap in its
   * history that only a repair with proven source coverage can close — it does
   * not clear when the watermark catches up, because catching up is exactly
   * what the skipping sync did. WordPress generic replace-mode backfill is
   * deliberately unavailable because the retained feed cannot prove coverage.
   */
  skippedThroughAt: z.string().nullable(),
  /** Residual Cloudflare Queue depth reported by the most recent bounded pull. */
  queueBacklogCount: z.number().int().nonnegative().nullable(),
  /** Instant at which `queueBacklogCount` was observed, or null before the first pull. */
  queueBacklogObservedAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type TrafficSourceDto = z.infer<typeof trafficSourceDtoSchema>

export const cloudRunTrafficTargetSchema = z.object({
  gcpProjectId: z.string().min(1),
  serviceName: z.string().min(1).optional(),
  location: z.string().min(1).optional(),
})
export type CloudRunTrafficTarget = z.infer<typeof cloudRunTrafficTargetSchema>

export const cloudRunTrafficSetupSchema = cloudRunTrafficTargetSchema.extend({
  displayName: z.string().min(1).optional(),
  startFromNow: z.boolean().optional().describe('For a new source, collect logs from connection time onward. Existing sources keep their sync position.'),
})
export type CloudRunTrafficSetup = z.infer<typeof cloudRunTrafficSetupSchema>

export const trafficConnectCloudRunRequestSchema = cloudRunTrafficSetupSchema.extend({
  keyJson: z.string().min(1).optional().describe('Omit to reuse this project’s saved service account for the exact GCP project, service and region. Supply a new key only through a secure credential input.'),
})
export type TrafficConnectCloudRunRequest = z.infer<typeof trafficConnectCloudRunRequestSchema>

export const trafficConnectWordpressRequestSchema = z.object({
  baseUrl: z.string().url(),
  username: z.string().min(1),
  /** WordPress Application Password (the same auth used by the content client). Its spaces are allowed; line breaks are not. */
  applicationPassword: credentialTextSchema('WordPress application password', { allowSpaces: true }),
  displayName: z.string().min(1).optional(),
})
export type TrafficConnectWordpressRequest = z.infer<typeof trafficConnectWordpressRequestSchema>

export const trafficConnectVercelRequestSchema = z.object({
  /** Vercel project id (e.g. `prj_...`) — from the Vercel dashboard or `.vercel/project.json`. */
  projectId: z.string().min(1),
  /** Vercel team or account id: the org that owns the project ("orgId" in .vercel/project.json). */
  teamId: z.string().min(1),
  /** Vercel personal access token. Stored in `~/.canonry/config.yaml`, never the DB. One line, no spaces. */
  token: credentialTextSchema('Vercel token'),
  /** Which deployment environment's request logs to pull. Default: `production`. */
  environment: vercelTrafficEnvironmentSchema.optional(),
  displayName: z.string().min(1).optional(),
  /**
   * Path prefixes stored without the detail below them. Omitted on a
   * reconnect: the stored list stays. An empty list clears it.
   */
  privatePaths: trafficPrivatePathsSchema.optional(),
})
export type TrafficConnectVercelRequest = z.infer<typeof trafficConnectVercelRequestSchema>

/**
 * How a Cloudflare edge Worker hands selected request events to Canonry.
 * Direct push and Queue pull share edge capture but use distinct delivery
 * credentials and lifecycle semantics.
 */
export const cloudflareTrafficDeliveryModeSchema = z.enum(['direct-push', 'queue-pull'])
export type CloudflareTrafficDeliveryMode = z.infer<typeof cloudflareTrafficDeliveryModeSchema>
export const CloudflareTrafficDeliveryModes = cloudflareTrafficDeliveryModeSchema.enum

/**
 * Whether a Cloudflare Worker pushes a source's requests to Canonry, so nothing
 * pulls them and no watermark says how far its traffic is complete. A missing
 * mode is the legacy direct-push shape. Queue pull, and any future mode, is a
 * pull source with a watermark like the others.
 */
export function isDirectPushSource(sourceType: string, deliveryMode: string | undefined): boolean {
  return sourceType === TrafficSourceTypes.cloudflare
    && (deliveryMode === undefined || deliveryMode === CloudflareTrafficDeliveryModes['direct-push'])
}

/** Cloudflare Queue names are 1-63 alphanumeric/dash characters with alphanumeric ends. */
export const cloudflareQueueNameSchema = z.string().regex(
  /^(?=.{1,63}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i,
  'Cloudflare Queue name must be 1-63 characters, use only letters, numbers, or dashes, and start and end with a letter or number',
)

/**
 * Persisted in `traffic_sources.configJson` for `sourceType = 'cloudflare'`.
 * The per-source bearer token + HMAC secret never live here — they go to
 * `~/.canonry/config.yaml` under `cloudflareTraffic.connections.<sourceId>`.
 * The DB only carries the sha256 hash of the bearer for verification.
 *
 * Missing `deliveryMode` means `direct-push` so source rows written before the
 * transport discriminator was introduced continue to parse unchanged.
 */
const cloudflareTrafficSourceBaseSchema = z.object({
  schemaVersion: z.literal(1),
  /** Semver of the Worker script bundle that was generated at connect/rotate time. */
  workerVersion: z.string().min(1),
  /** Identifier of the bot/referer keyword set baked into the deployed Worker. */
  expectedBotListVersion: z.string().min(1),
  /** Target Cloudflare zone for the operator-managed Worker route. */
  zoneId: z.string().nullable(),
  /**
   * The generated Worker also forwards people's page views (document loads),
   * so AI visitor journeys see later visits. Absent on older rows: off.
   */
  forwardPageViews: z.boolean().default(false),
})

export const cloudflareDirectPushTrafficSourceConfigSchema = cloudflareTrafficSourceBaseSchema.extend({
  deliveryMode: z.literal(CloudflareTrafficDeliveryModes['direct-push']),
  /** Cloudflare account id used to target the correct account during Wrangler deploy. */
  accountId: z.string().nullable(),
})

export const cloudflareQueuePullTrafficSourceConfigSchema = cloudflareTrafficSourceBaseSchema.extend({
  deliveryMode: z.literal(CloudflareTrafficDeliveryModes['queue-pull']),
  /** Cloudflare account that owns the Queue. */
  accountId: z.string().min(1),
  /** Cloudflare Queue id used by Canonry's pull consumer. */
  queueId: z.string().min(1),
  /** Queue producer binding target written to the generated Wrangler file. */
  queueName: cloudflareQueueNameSchema,
  /** Operator-recorded Queue retention for configuration drift checks. */
  retentionSeconds: z.number().int().min(60).max(1_209_600),
})

function defaultCloudflareDeliveryMode(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  return 'deliveryMode' in record ? value : { ...record, deliveryMode: 'direct-push' }
}

export const cloudflareTrafficSourceConfigSchema = z.preprocess(
  defaultCloudflareDeliveryMode,
  z.discriminatedUnion('deliveryMode', [
    cloudflareDirectPushTrafficSourceConfigSchema,
    cloudflareQueuePullTrafficSourceConfigSchema,
  ]),
)
export type CloudflareTrafficSourceConfig = z.infer<typeof cloudflareTrafficSourceConfigSchema>

/** @deprecated Use `cloudflareTrafficSourceConfigSchema`. */
export const cloudflareWorkerSourceConfigSchema = cloudflareTrafficSourceConfigSchema
/** @deprecated Use `CloudflareTrafficSourceConfig`. */
export type CloudflareWorkerSourceConfig = CloudflareTrafficSourceConfig

const trafficConnectCloudflareBaseRequestSchema = z.object({
  displayName: z.string().min(1).optional(),
  /** Target Cloudflare zone. Canonry does not validate it against Cloudflare. */
  zoneId: z.string().min(1).optional(),
  /**
   * Generate a Worker that also forwards page views, for complete AI visitor
   * journeys. Omitted on a reconnect keeps the source's current setting.
   */
  forwardPageViews: z.boolean().optional(),
})

export const trafficConnectCloudflareDirectPushRequestSchema = trafficConnectCloudflareBaseRequestSchema.extend({
  deliveryMode: z.literal(CloudflareTrafficDeliveryModes['direct-push']),
  /** Cloudflare account id. Set it when Wrangler can access more than one account. */
  accountId: z.string().min(1).optional(),
})

export const trafficConnectCloudflareQueuePullRequestSchema = trafficConnectCloudflareBaseRequestSchema.extend({
  deliveryMode: z.literal(CloudflareTrafficDeliveryModes['queue-pull']),
  accountId: z.string().min(1),
  queueId: z.string().min(1),
  queueName: cloudflareQueueNameSchema,
  retentionSeconds: z.number().int().min(60).max(1_209_600),
  /** Queue pull token; secret-store only, never persisted in configJson or returned. One line, no spaces. */
  apiToken: credentialTextSchema('Cloudflare API token'),
})

export const trafficConnectCloudflareRequestSchema = z.preprocess(
  defaultCloudflareDeliveryMode,
  z.discriminatedUnion('deliveryMode', [
    trafficConnectCloudflareDirectPushRequestSchema,
    trafficConnectCloudflareQueuePullRequestSchema,
  ]),
)
export type TrafficConnectCloudflareRequest = z.infer<typeof trafficConnectCloudflareRequestSchema>

/**
 * Returned by `POST /traffic/connect/cloudflare`. The operator deploys the
 * generated Worker script to their Cloudflare zone. Direct push installs
 * per-source bearer + HMAC Worker bindings; Queue pull keeps its API token in
 * Canonry and emits only a producer binding. No secret is returned in source
 * or Wrangler configuration.
 */
const trafficConnectCloudflareResponseBaseSchema = z.object({
  sourceId: z.string().min(1),
  workerScript: z.string().min(1),
  wranglerToml: z.string().min(1),
  workerVersion: z.string().min(1),
  /** Whether the generated Worker forwards page views. */
  forwardPageViews: z.boolean().default(false),
  instructions: z.string().min(1),
})

export const trafficConnectCloudflareDirectPushResponseSchema = trafficConnectCloudflareResponseBaseSchema.extend({
  deliveryMode: z.literal(CloudflareTrafficDeliveryModes['direct-push']),
  activationRequired: z.boolean().default(false),
})

export const trafficConnectCloudflareQueuePullResponseSchema = trafficConnectCloudflareResponseBaseSchema.extend({
  deliveryMode: z.literal(CloudflareTrafficDeliveryModes['queue-pull']),
  activationRequired: z.boolean().default(false),
  accountId: z.string().min(1),
  queueId: z.string().min(1),
  queueName: cloudflareQueueNameSchema,
  retentionSeconds: z.number().int().min(60).max(1_209_600),
})

export const trafficConnectCloudflareResponseSchema = z.discriminatedUnion('deliveryMode', [
  trafficConnectCloudflareDirectPushResponseSchema,
  trafficConnectCloudflareQueuePullResponseSchema,
])
export type TrafficConnectCloudflareResponse = z.infer<typeof trafficConnectCloudflareResponseSchema>

/**
 * One transport-neutral event observed by a Cloudflare edge Worker. Direct
 * push and the later Queue pull adapter share this exact shape. Every
 * non-mandatory field is nullable — `cf.*` properties depend on the customer's
 * plan tier and are absent on free/Pro plans without Bot Management.
 */
export const cloudflareEdgeEventSchema = z.object({
  /** Cloudflare `cf-ray` request id — globally unique per request. */
  eventId: z.string().min(1),
  observedAt: z.string().datetime(),
  method: z.string().nullable(),
  host: z.string().nullable(),
  path: z.string().min(1),
  queryString: z.string().nullable(),
  status: z.number().int().nullable(),
  userAgent: z.string().nullable(),
  remoteIp: z.string().nullable(),
  referer: z.string().nullable(),
  webBotAuth: webBotAuthEvidenceSchema.optional(),
  cf: z.object({
    verifiedBot: z.boolean().nullable(),
    botScore: z.number().int().nullable(),
    country: z.string().nullable(),
    asn: z.number().int().nullable(),
    asOrganization: z.string().nullable(),
  }).nullable(),
})
export type CloudflareEdgeEvent = z.infer<typeof cloudflareEdgeEventSchema>

/** @deprecated Use `cloudflareEdgeEventSchema`. */
export const cloudflareWorkerEventSchema = cloudflareEdgeEventSchema
/** @deprecated Use `CloudflareEdgeEvent`. */
export type CloudflareWorkerEvent = CloudflareEdgeEvent

/**
 * Transport-neutral batch emitted by the edge Worker. Direct push sends this
 * as the ingest request body; Queue pull stores and later reads the same shape.
 */
export const cloudflareEdgeEventBatchSchema = z.object({
  schemaVersion: z.literal(1),
  workerVersion: z.string().min(1),
  events: z.array(cloudflareEdgeEventSchema).min(1).max(100),
})
export type CloudflareEdgeEventBatch = z.infer<typeof cloudflareEdgeEventBatchSchema>

/** @deprecated Direct push compatibility alias; use `cloudflareEdgeEventBatchSchema`. */
export const cloudflareWorkerIngestRequestSchema = cloudflareEdgeEventBatchSchema
/** @deprecated Use `CloudflareEdgeEventBatch`. */
export type CloudflareWorkerIngestRequest = CloudflareEdgeEventBatch

/**
 * Acknowledgement returned by `POST /traffic/cloudflare/ingest`. `acceptedEvents`
 * is the count that normalized and reached the rollup pipeline.
 * `droppedEvents` includes normalization failures, duplicate durable receipts
 * and requests inside a span an access-log import of the project already read.
 * The `*BucketRows` / `sampleRows` fields report how many hourly-rollup and
 * sample rows the batch touched —
 * diagnostic only; the Worker ignores the body.
 */
export const cloudflareWorkerIngestResponseSchema = z.object({
  acceptedEvents: z.number().int(),
  droppedEvents: z.number().int(),
  workerVersionAck: z.string(),
  crawlerBucketRows: z.number().int(),
  aiUserFetchBucketRows: z.number().int(),
  aiReferralBucketRows: z.number().int(),
  sampleRows: z.number().int(),
  /**
   * Requests from browser agents (Google-Agent, Claude-Agent, Grok Bot) other than page
   * loads: the files, data calls, prefetches and beacons their pages made, and
   * their actions (form posts, checkouts, API writes). No bucket holds them,
   * so the push reports them as a sync does.
   */
  aiUserFetchBrowserNonPageHits: z.number().int().nonnegative(),
})
export type CloudflareWorkerIngestResponse = z.infer<typeof cloudflareWorkerIngestResponseSchema>

export const trafficSyncResponseSchema = z.object({
  sourceId: z.string(),
  runId: z.string(),
  syncedAt: z.string(),
  pulledEvents: z.number().int().nonnegative(),
  /** Self-traffic events (Canonry's own tooling) dropped before rollup. */
  selfTrafficExcluded: z.number().int().nonnegative(),
  crawlerHits: z.number().int().nonnegative(),
  aiUserFetchHits: z.number().int().nonnegative(),
  /** Requests that claimed a user-triggered agent but were judged likely fake; never in `aiUserFetchHits`. */
  aiUserFetchLikelyFakeHits: z.number().int().nonnegative(),
  /**
   * Requests from browser agents (Google-Agent, Claude-Agent, Grok Bot) other than page
   * loads: the files, data calls, prefetches and beacons their pages made, and
   * their actions (form posts, checkouts, API writes). Never in
   * `aiUserFetchHits`. Optional so a newer client reads an older API.
   */
  aiUserFetchBrowserNonPageHits: z.number().int().nonnegative().optional(),
  aiReferralHits: z.number().int().nonnegative(),
  unknownHits: z.number().int().nonnegative(),
  crawlerBucketRows: z.number().int().nonnegative(),
  aiUserFetchBucketRows: z.number().int().nonnegative(),
  aiReferralBucketRows: z.number().int().nonnegative(),
  sampleRows: z.number().int().nonnegative(),
  /**
   * Requests the sync received inside a span an access-log import of the
   * project already read (its first to its last request in their UTC hour,
   * AI evidence or not): left to the import, not counted again and not in
   * `pulledEvents`. Optional so a newer client reads an older API.
   */
  logImportCoveredEvents: z.number().int().nonnegative().optional(),
  /** Residual upstream Queue depth after a bounded sync; present for Queue pull. */
  remainingBacklogCount: z.number().int().nonnegative().optional(),
  /** What the Queue drain did and why it stopped; present for Queue pull. */
  queueDrain: cloudflareQueueDrainSummarySchema.optional(),
  windowStart: z.string(),
  windowEnd: z.string(),
})
export type TrafficSyncResponse = z.infer<typeof trafficSyncResponseSchema>

export const trafficBackfillRequestSchema = z.object({
  /** Lookback window in days. Default: 30; capped server-side at the adapter ceiling. WordPress always requires a retention-aware repair, not this generic replace operation. */
  days: z.number().int().positive().optional(),
})
export type TrafficBackfillRequest = z.infer<typeof trafficBackfillRequestSchema>

/**
 * Operator recovery: advance `lastSyncedAt` to NOW and clear the error state
 * so subsequent scheduled syncs resume from a recent timestamp. Used when an
 * idle source's `lastSyncedAt` has aged past the upstream's retention window
 * (Vercel `request-logs`, Cloud Logging) and every sync now throws a
 * retention error. Skipped history is the explicit trade-off. A WordPress
 * reset also clears its continuation cursor and pending-window marker, then
 * records an unrecovered skip through the reset instant. It starts at the new
 * watermark rather than resuming an old partial drain, which prevents replay;
 * it is not a historical repair. WordPress generic replace-mode backfill is
 * unavailable because the retained feed cannot prove coverage.
 *
 * `advanceToNow` must be `true` — there is no implicit reset. The schema
 * rejects `false` / missing to keep the call sites self-documenting.
 */
export const trafficResetRequestSchema = z.object({
  advanceToNow: z.literal(true),
})
export type TrafficResetRequest = z.infer<typeof trafficResetRequestSchema>

/**
 * `POST /projects/:name/traffic/sources/:id/declare-gap` — record a source's
 * unrecovered skip as data that cannot be recovered, and clear it.
 *
 * `skippedThroughAt` must repeat the source's current marker exactly, so a
 * newer skip recorded after the operator looked is never cleared by accident.
 * Meant for WordPress, whose plugin feed cannot prove a historical repair, and
 * for any source whose provider no longer retains the skipped span.
 */
export const trafficDeclareGapRequestSchema = z.object({
  skippedThroughAt: z.string().min(1),
})
export type TrafficDeclareGapRequest = z.infer<typeof trafficDeclareGapRequestSchema>

/**
 * Access-log layouts an access-log import reads. `combined` is nginx's
 * predefined `combined` format and Apache's Combined Log Format:
 * `host ident user [time] "request" status bytes "referer" "user-agent"`.
 * Fields after the user agent (a forwarded-for address, a request time) are
 * ignored.
 */
export const trafficLogFormatSchema = z.enum(['combined'])
export type TrafficLogFormat = z.infer<typeof trafficLogFormatSchema>
export const TrafficLogFormats = trafficLogFormatSchema.enum

/** Why an access-log line was not read. Such a line is counted and skipped; it never stops an import. */
export const trafficLogLineIssueSchema = z.enum([
  /** Not the format's layout: a field is missing or unquoted (a Common Log Format line has no referer or user agent). */
  'format-mismatch',
  /**
   * The first field is not the client address, which comes after it: Apache's
   * `vhost_combined` (`%v:%p %h …`), nginx `$host $remote_addr …`, or a
   * forwarded-for list logged first. The line has a value in the ident field
   * and two in the user field (`- -`), an address in the ident field after a
   * first field that is not one, or a comma in the first field. Read as
   * `combined`, it would take a vhost or proxy for the client, so no crawler on
   * it could be verified and its visitors would merge.
   */
  'client-address-not-first',
  /** The `[time]` field is not a day, month, year (to 9999 in UTC), time and UTC offset. */
  'invalid-timestamp',
  /**
   * The `[time]` is more than `TRAFFIC_LOG_IMPORT_FUTURE_SKEW_MS` after the
   * import: a server clock that is wrong, not a request already served.
   */
  'future-timestamp',
  /** The request has no method and path: `"-"`, TLS bytes sent to the HTTP port, or a proxy `CONNECT`. */
  'invalid-request-line',
  /** The status is neither a three-digit HTTP status nor `-`. */
  'invalid-status',
  /** Longer than `TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH` characters. */
  'line-too-long',
])
export type TrafficLogLineIssue = z.infer<typeof trafficLogLineIssueSchema>
export const TrafficLogLineIssues = trafficLogLineIssueSchema.enum

/** Most lines one import request carries. */
export const TRAFFIC_LOG_IMPORT_MAX_LINES = 5_000
/** Most characters of log text one import request carries (1 MiB of ASCII). */
export const TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH = 1_048_576
/** A longer line is counted as `line-too-long` and skipped. */
export const TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH = 16_384
/**
 * A request timed more than this after the import is skipped as
 * `future-timestamp`. A day covers any clock a few minutes or hours fast.
 */
export const TRAFFIC_LOG_IMPORT_FUTURE_SKEW_MS = 86_400_000
/** Most skipped lines an import response names by line number. */
export const TRAFFIC_LOG_IMPORT_ISSUE_SAMPLE_LIMIT = 20

/**
 * `POST /projects/:name/traffic/import` — read raw access-log lines. A file
 * longer than one request is sent in parts, with lines that share a
 * timestamp kept in one part so identical lines keep their fingerprints.
 */
export const trafficLogImportRequestSchema = z.object({
  /** Default `combined`. */
  format: trafficLogFormatSchema.optional(),
  /** Raw log lines separated by `\n` (`\r\n` accepted). At most `TRAFFIC_LOG_IMPORT_MAX_LINES` lines. */
  text: z.string().max(TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH),
  /** Line number of the first line in its file, so skipped lines are reported by file line. Default 1. */
  firstLineNumber: z.number().int().positive().max(2_147_483_647).optional(),
})
export type TrafficLogImportRequest = z.infer<typeof trafficLogImportRequestSchema>

export const trafficLogLineIssueCountSchema = z.object({
  reason: trafficLogLineIssueSchema,
  lines: z.number().int().positive(),
})
export type TrafficLogLineIssueCount = z.infer<typeof trafficLogLineIssueCountSchema>

export const trafficLogLineIssueSampleSchema = z.object({
  lineNumber: z.number().int().positive(),
  reason: trafficLogLineIssueSchema,
})
export type TrafficLogLineIssueSample = z.infer<typeof trafficLogLineIssueSampleSchema>

/**
 * What one import request read and stored. Lines add up:
 * `linesRead = linesParsed + linesSkipped` and
 * `linesParsed = selfTrafficExcluded + linesWithoutAiEvidence + linesImported + linesDuplicate + linesCoveredByOtherSource`.
 * Hit counts cover `linesImported` only, and one line can count in more than
 * one kind (a crawler sent from an AI answer page is a crawler hit and an AI
 * referral hit).
 */
export const trafficLogImportResponseSchema = z.object({
  /**
   * The project's `generic-log` traffic source the lines were imported into;
   * null when no line was read and the project has none (no source is created
   * for a request that reads nothing).
   */
  sourceId: z.string().nullable(),
  /** True when this request created that source. */
  sourceCreated: z.boolean(),
  format: trafficLogFormatSchema,
  /** Non-blank lines in the request. */
  linesRead: z.number().int().nonnegative(),
  /** Lines that matched the format. */
  linesParsed: z.number().int().nonnegative(),
  /** Lines counted in `issueCounts` and skipped. */
  linesSkipped: z.number().int().nonnegative(),
  /** Requests from Canonry's own tooling; never stored. */
  selfTrafficExcluded: z.number().int().nonnegative(),
  /**
   * Requests with neither AI nor social evidence (people's browsers, uptime checks, plain HTTP
   * clients); counted in no rollup. The pages a visitor went on to see after
   * arriving from an AI engine are kept in that visitor's journey.
   */
  linesWithoutAiEvidence: z.number().int().nonnegative(),
  /** Requests with AI or social evidence stored by this request. */
  linesImported: z.number().int().nonnegative(),
  /** Requests with AI or social evidence that an earlier import already stored; not counted again. */
  linesDuplicate: z.number().int().nonnegative(),
  /**
   * Requests with AI or social evidence another of the project's traffic sources (not a
   * log import) already counted: in a UTC hour it stored requests in
   * (rollups, journeys, agent journeys or samples), at or before where its
   * counting ends (its `lastSyncedAt`, or the end of a capped WordPress
   * drain's window); for a line in an hour's first second, also the hour
   * before, once that source read past the line. Not
   * stored, so a request a live source and the log both saw is counted once.
   * In turn, another source that later delivers requests inside the span an
   * import read leaves them to the log (`logImportCoveredEvents`).
   */
  linesCoveredByOtherSource: z.number().int().nonnegative(),
  crawlerHits: z.number().int().nonnegative(),
  aiUserFetchHits: z.number().int().nonnegative(),
  /** Requests that claimed a user-triggered agent but were judged likely fake; never in `aiUserFetchHits`. */
  aiUserFetchLikelyFakeHits: z.number().int().nonnegative(),
  /** Browser agents' (Google-Agent, Claude-Agent, Grok Bot) requests other than page loads; never in `aiUserFetchHits`. */
  aiUserFetchBrowserNonPageHits: z.number().int().nonnegative(),
  aiReferralHits: z.number().int().nonnegative(),
  /** Social requests, including redirects and later steps. Omitted when none matched or on older APIs. */
  socialReferralHits: z.number().int().nonnegative().optional(),
  /** Self-identified agents no rule names yet (`canonry traffic unrecognized`). */
  unrecognizedAgentHits: z.number().int().nonnegative(),
  crawlerBucketRows: z.number().int().nonnegative(),
  aiUserFetchBucketRows: z.number().int().nonnegative(),
  aiReferralBucketRows: z.number().int().nonnegative(),
  sampleRows: z.number().int().nonnegative(),
  /** Oldest request time among the parsed lines (UTC ISO 8601); null when none parsed. */
  firstRequestAt: z.string().nullable(),
  /** Newest request time among the parsed lines (UTC ISO 8601); null when none parsed. */
  lastRequestAt: z.string().nullable(),
  /**
   * The source's `lastSyncedAt` after this request: the newest request time
   * any import has read, never later than the import. Hours after it read as
   * not measured, not as zero.
   */
  recordedThrough: z.string().nullable(),
  /** Skipped lines by reason, in reason order; reasons with no line are left out. */
  issueCounts: z.array(trafficLogLineIssueCountSchema),
  /** The first skipped lines, at most `TRAFFIC_LOG_IMPORT_ISSUE_SAMPLE_LIMIT`. */
  issues: z.array(trafficLogLineIssueSampleSchema),
})
export type TrafficLogImportResponse = z.infer<typeof trafficLogImportResponseSchema>

/**
 * Async backfill response — returned as soon as the run row is created and the
 * background pull starts. Poll `GET /runs/:runId` for completion. Concrete
 * counts are not in this response; once the run is `completed`, query
 * `/traffic/sources/:id` and `/traffic/events` for the rebuilt rollup data.
 */
export const trafficBackfillResponseSchema = z.object({
  sourceId: z.string(),
  runId: z.string(),
  status: runStatusSchema,
  windowStart: z.string(),
  windowEnd: z.string(),
  /** Days actually used after server-side clamping (≤ requested). */
  daysRequested: z.number().int().positive(),
  daysApplied: z.number().int().positive(),
})
export type TrafficBackfillResponse = z.infer<typeof trafficBackfillResponseSchema>

export const trafficSourceTotalsSchema = z.object({
  /**
   * Total classified-crawler hits in the window. UNCHANGED contract — still the
   * full count across every path class. Use `crawlerContentHits` for the
   * "content was actually crawled" signal.
   */
  crawlerHits: z.number().int().nonnegative(),
  /** Crawler hits against content/document paths only (= `crawlerSegments.content`). */
  crawlerContentHits: z.number().int().nonnegative(),
  /** Infrastructure crawler hits — sitemap + robots + asset fetches (`crawlerSegments.{sitemap,robots,asset}`). */
  crawlerInfraHits: z.number().int().nonnegative(),
  /** Full per-class crawler-hit breakdown; the five buckets sum to `crawlerHits`. */
  crawlerSegments: trafficCrawlerSegmentsSchema,
  aiUserFetchHits: z.number().int().nonnegative(),
  /**
   * Requests that claim a user-triggered AI agent but are judged likely fake
   * (secret or admin paths, a user agent that differs from the operator's
   * published string). Never
   * included in `aiUserFetchHits`. Zero before agent trust was recorded.
   */
  aiUserFetchLikelyFakeHits: z.number().int().nonnegative(),
  /**
   * Every request carrying AI-origin evidence. UNCHANGED contract — still the
   * full count across every status. Use `aiReferralLandedHits` for the
   * "someone actually arrived" signal.
   */
  aiReferralHits: z.number().int().nonnegative(),
  /**
   * Countable referral SESSIONS: excludes requests answered with a proven
   * Location redirect (301/302/303/307/308) AND static subresource fetches,
   * matching the report's predicate exactly. This is the figure to present as
   * visits, visitors, sessions or arrivals. "Not proven" on the redirect half:
   * a source that never observed a status stores 0, and an unobserved status
   * is not a hop, so those rows count — the benefit-of-the-doubt default.
   * `landed + redirected <= total`; the gap is subresource noise, which is
   * neither a session nor a hop.
   */
  aiReferralLandedHits: z.number().int().nonnegative(),
  /**
   * Referral hits answered with a Location redirect. The visitor got no
   * content here; the destination raises its own row when it carries the same
   * evidence, so counting these as arrivals double-counts one person. A site
   * where this is most of the total is a finding in itself: its AI arrivals
   * all bounce off a redirect.
   */
  aiReferralRedirectedHits: z.number().int().nonnegative(),
  sampleCount: z.number().int().nonnegative(),
})
export type TrafficSourceTotals = z.infer<typeof trafficSourceTotalsSchema>

export const trafficSourceListResponseSchema = z.object({
  sources: z.array(trafficSourceDtoSchema),
})
export type TrafficSourceListResponse = z.infer<typeof trafficSourceListResponseSchema>

export const trafficSourceDetailDtoSchema = trafficSourceDtoSchema.extend({
  totals24h: trafficSourceTotalsSchema,
  latestRun: z
    .object({
      runId: z.string(),
      status: runStatusSchema,
      startedAt: z.string().nullable(),
      finishedAt: z.string().nullable(),
      error: z.string().nullable(),
      /** What the run did and why it stopped, when the sync records one (Queue pull). */
      syncSummary: runSyncSummarySchema.optional(),
    })
    .nullable(),
})
export type TrafficSourceDetailDto = z.infer<typeof trafficSourceDetailDtoSchema>

export const trafficStatusResponseSchema = z.object({
  sources: z.array(trafficSourceDetailDtoSchema),
})
export type TrafficStatusResponse = z.infer<typeof trafficStatusResponseSchema>

export const trafficEventKindSchema = z.enum(['crawler', 'ai-user-fetch', 'ai-referral', 'social-referral'])
export type TrafficEventKind = z.infer<typeof trafficEventKindSchema>
export const TrafficEventKinds = trafficEventKindSchema.enum

/** What the events read's `kind` filter accepts, for error messages. */
export const TRAFFIC_EVENT_KIND_FILTER_HINT = `all, or one or more (comma-separated) of: ${trafficEventKindSchema.options.join(', ')}`

/**
 * Reads the events read's `kind` filter: "all", one kind, or a comma-separated
 * list of kinds (spaces around a member are fine). Returns the kinds asked
 * for, each once, or null when the list is empty or a member is not a kind.
 * The route, the CLI and the MCP tool share it, so none accepts a value
 * another refuses.
 */
export function parseTrafficEventKindFilter(value: string): TrafficEventKind[] | null {
  if (value === 'all') return [...trafficEventKindSchema.options]
  const kinds: TrafficEventKind[] = []
  for (const member of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = trafficEventKindSchema.safeParse(member)
    if (!parsed.success) return null
    if (!kinds.includes(parsed.data)) kinds.push(parsed.data)
  }
  return kinds.length > 0 ? kinds : null
}

/**
 * Fields the events read can total by (`groupBy`). A group is always split by
 * `kind` too, because the three kinds count different things. `agent` is the
 * bot ID on crawler and AI user-fetch rows and the AI product on AI-referral
 * rows; `path` is the fetched path, or the landing path on AI-referral rows.
 * `verification` splits crawler and AI user-fetch rows; referrals carry none.
 */
export const trafficEventGroupFieldSchema = z.enum(['agent', 'operator', 'path', 'status', 'source', 'verification'])
export type TrafficEventGroupField = z.infer<typeof trafficEventGroupFieldSchema>
export const TrafficEventGroupFields = trafficEventGroupFieldSchema.enum

/** What the events read's `groupBy` accepts, for error messages. */
export const TRAFFIC_EVENT_GROUP_BY_HINT = `one or more (comma-separated) of: ${trafficEventGroupFieldSchema.options.join(', ')}`

/**
 * Reads the events read's `groupBy`: a comma-separated list of group fields.
 * Returns each field once, in the order given, or null when the list is empty
 * or a member is not a field. The route, the CLI and the MCP tool share it.
 */
export function parseTrafficEventGroupBy(value: string): TrafficEventGroupField[] | null {
  const fields: TrafficEventGroupField[] = []
  for (const member of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = trafficEventGroupFieldSchema.safeParse(member)
    if (!parsed.success) return null
    if (!fields.includes(parsed.data)) fields.push(parsed.data)
  }
  return fields.length > 0 ? fields : null
}

/** What the events and pages reads' `status` filter accepts, for error messages. */
export const TRAFFIC_EVENT_STATUS_FILTER_HINT = 'one or more (comma-separated) HTTP status codes (integers 0-599, where 0 is unobserved)'

const HTTP_STATUS_TOKEN = /^(?:0|[1-9]\d{0,2})$/

/**
 * Reads a comma-separated list of HTTP status codes (0-599, where 0 means the
 * source did not report a status). Returns each code once, in the order given,
 * or null when the list is empty, has an empty member, or names a value outside
 * 0-599. Routes, CLI and MCP tools share it.
 */
export function parseTrafficEventStatusFilter(value: string): number[] | null {
  const statuses: number[] = []
  const parts = value.split(',').map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => part.length === 0)) return null
  for (const part of parts) {
    if (!HTTP_STATUS_TOKEN.test(part)) return null
    const code = Number(part)
    if (!Number.isInteger(code) || code < 0 || code > 599) return null
    if (!statuses.includes(code)) statuses.push(code)
  }
  return statuses.length > 0 ? statuses : null
}

/** What the events read's `verification` filter accepts, for error messages. */
export const TRAFFIC_EVENT_VERIFICATION_FILTER_HINT = `one or more (comma-separated) of: ${verificationStatusSchema.options.join(', ')}`

/**
 * Reads the events read's `verification` filter: a comma-separated list of
 * verification states. Returns each once, in the order given, or null when the
 * list is empty or a member is not a state. Routes, CLI and MCP tools share it.
 */
export function parseTrafficEventVerificationFilter(value: string): VerificationStatus[] | null {
  const states: VerificationStatus[] = []
  for (const member of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = verificationStatusSchema.safeParse(member)
    if (!parsed.success) return null
    if (!states.includes(parsed.data)) states.push(parsed.data)
  }
  return states.length > 0 ? states : null
}

/** One total from the events read's `groupBy`, over the whole filtered window. */
export const trafficEventGroupSchema = z.object({
  kind: trafficEventKindSchema,
  /** Present when grouped by agent: bot ID, or the AI product on AI-referral rows. */
  agent: z.string().optional(),
  /** Present when grouped by operator: operator/company name, or social platform label on social-referral rows. */
  operator: z.string().optional(),
  /** Present when grouped by path: fetched path, or the landing path on AI-referral rows. */
  path: z.string().optional(),
  /** Present when grouped by status. */
  status: z.number().int().optional(),
  /** Present when grouped by source. */
  sourceId: z.string().optional(),
  /** Present on crawler and AI user-fetch groups when grouped by verification. Referral visits are people, so they carry none. */
  verification: verificationStatusSchema.optional(),
  /** Sum of `hits` over the group's rows, the same count the detail rows carry. */
  hits: z.number().int().nonnegative(),
  /**
   * Countable landed arrivals for `ai-referral` and `social-referral` groups:
   * excludes proven Location redirect hops and static subresource fetches,
   * matching `totals.aiReferralLandedHits` and `totals.socialReferralLandedHits`.
   * Present on referral groups only; `landedHits + redirectedHits <= hits`.
   */
  landedHits: z.number().int().nonnegative().optional(),
  /**
   * Referral hits answered with a Location redirect (hops, not arrivals),
   * matching `totals.aiReferralRedirectedHits` and `totals.socialReferralRedirectedHits`.
   * Present on referral groups only.
   */
  redirectedHits: z.number().int().nonnegative().optional(),
  /** Hourly detail rows in the group. */
  rows: z.number().int().nonnegative(),
  firstHour: z.string(),
  lastHour: z.string(),
})
export type TrafficEventGroup = z.infer<typeof trafficEventGroupSchema>

export const trafficSeriesGranularitySchema = z.enum(['hour', 'day', 'month'])
export type TrafficSeriesGranularity = z.infer<typeof trafficSeriesGranularitySchema>
export const TrafficSeriesGranularities = trafficSeriesGranularitySchema.enum

export const trafficSeriesPointSchema = z.object({
  /**
   * UTC bucket key: an ISO hour for hourly series, `YYYY-MM-DD` for daily
   * series, or `YYYY-MM` for monthly series. The response includes zero-value buckets across the full window.
   */
  bucket: z.string(),
  crawlerHits: z.number().int().nonnegative(),
  aiUserFetchHits: z.number().int().nonnegative(),
  aiReferralHits: z.number().int().nonnegative(),
  /**
   * The part of `aiReferralHits` not answered with a Location redirect — the
   * series to chart under any label that says sessions or visits.
   */
  aiReferralLandedHits: z.number().int().nonnegative(),
  /** All server-observed social referral requests in this bucket (landed + hops + subresources). Optional so newer clients read older APIs. */
  socialReferralHits: z.number().int().nonnegative().optional(),
  /** Countable server-observed social referral landings (excluding redirect hops and static subresources). */
  socialReferralLandedHits: z.number().int().nonnegative().optional(),
  /**
   * The part of `crawlerHits` that is a real content page, excluding robots,
   * sitemaps and assets. `crawlerHits` keeps its full-count contract; this is
   * the series to chart under any label that says "pages crawled", because a
   * sitemap re-fetch is not a page an engine read.
   */
  crawlerContentHits: z.number().int().nonnegative(),
  /**
   * False before `series.coverageStart` or for an empty bucket starting at or
   * after `series.recordedThrough`. Charts should show those as gaps. A bucket
   * with hits at or beyond the watermark stays measured and partial.
   */
  measured: z.boolean(),
})
export type TrafficSeriesPoint = z.infer<typeof trafficSeriesPointSchema>

export const trafficCrawlerEventEntrySchema = z.object({
  kind: z.literal(TrafficEventKinds.crawler),
  sourceId: z.string(),
  tsHour: z.string(),
  botId: z.string(),
  operator: z.string(),
  verificationStatus: z.string(),
  verificationManifests: z.array(trafficVerificationManifestUsageSchema).optional(),
  verificationUnattributedHits: z.number().int().nonnegative().optional(),
  pathNormalized: z.string(),
  /** Coarse class of the fetched path — lets the UI split content crawls from sitemap/robots/asset polling. */
  pathClass: trafficPathClassSchema,
  status: z.number().int(),
  hits: z.number().int().nonnegative(),
})
export type TrafficCrawlerEventEntry = z.infer<typeof trafficCrawlerEventEntrySchema>

// On-demand per-user fetch from an AI surface (e.g. ChatGPT-User clicking a
// citation, Perplexity-User fetching a referenced URL). UA-evidenced like a
// crawler, but with a real user in the loop — kept in its own kind so the
// dashboard / API / CLI don't conflate machine crawl with human-driven fetch.
export const trafficAiUserFetchEventEntrySchema = z.object({
  kind: z.literal(TrafficEventKinds['ai-user-fetch']),
  sourceId: z.string(),
  tsHour: z.string(),
  botId: z.string(),
  operator: z.string(),
  verificationStatus: z.string(),
  verificationManifests: z.array(trafficVerificationManifestUsageSchema).optional(),
  verificationUnattributedHits: z.number().int().nonnegative().optional(),
  pathNormalized: z.string(),
  status: z.number().int(),
  hits: z.number().int().nonnegative(),
})
export type TrafficAiUserFetchEventEntry = z.infer<typeof trafficAiUserFetchEventEntrySchema>

export const trafficAiReferralEventEntrySchema = z.object({
  kind: z.literal(TrafficEventKinds['ai-referral']),
  sourceId: z.string(),
  tsHour: z.string(),
  product: z.string(),
  operator: z.string(),
  sourceDomain: z.string(),
  evidenceType: z.string(),
  landingPathNormalized: z.string(),
  status: z.number().int(),
  /** Total AI-referral sessions in the bucket. `paidHits + organicHits + unknownHits === hits`. */
  hits: z.number().int().nonnegative(),
  /** Sessions carrying paid-attribution UTM evidence (`utm_medium=cpc`, …). */
  paidHits: z.number().int().nonnegative(),
  /** Sessions with no paid-attribution evidence. Not proof the click was unpaid — an untagged ad click is indistinguishable. */
  organicHits: z.number().int().nonnegative(),
  /**
   * Sessions ingested before the classifier shipped. Their UTM tags were never
   * persisted, so they can never be resolved to paid or organic. Never fold
   * these into `organicHits`.
   */
  unknownHits: z.number().int().nonnegative(),
})
export type TrafficAiReferralEventEntry = z.infer<typeof trafficAiReferralEventEntrySchema>

export const trafficSocialReferralEventEntrySchema = z.object({
  kind: z.literal(TrafficEventKinds['social-referral']),
  sourceId: z.string(),
  tsHour: z.string(),
  platform: z.string(),
  operator: z.string(),
  sourceDomain: z.string(),
  evidenceType: z.string(),
  landingPathNormalized: z.string(),
  status: z.number().int(),
  /** All requests with this status, including redirects and later steps. */
  hits: z.number().int().nonnegative(),
  /** Deduplicated arrivals. paidHits + organicHits + unknownHits equals landedHits. */
  landedHits: z.number().int().nonnegative(),
  /** Sessions carrying paid-attribution evidence (paid UTM tags or ad click IDs such as `li_fat_id` / `ttclid`). */
  paidHits: z.number().int().nonnegative(),
  /** Sessions with no paid-attribution evidence (`fbclid`/`twclid` alone stay organic, not paid). */
  organicHits: z.number().int().nonnegative(),
  /** Sessions with unclassified traffic class; never folded into `organicHits`. */
  unknownHits: z.number().int().nonnegative(),
})
export type TrafficSocialReferralEventEntry = z.infer<typeof trafficSocialReferralEventEntrySchema>

export const trafficEventEntrySchema = z.discriminatedUnion('kind', [
  trafficCrawlerEventEntrySchema,
  trafficAiUserFetchEventEntrySchema,
  trafficAiReferralEventEntrySchema,
  trafficSocialReferralEventEntrySchema,
])
export type TrafficEventEntry = z.infer<typeof trafficEventEntrySchema>

export const trafficEventsResponseSchema = z.object({
  windowStart: z.string(),
  windowEnd: z.string(),
  /**
   * Full-window chart data, aggregated independently from the capped detail
   * rows below. This prevents dense windows from silently losing old buckets.
   */
  series: z.object({
    granularity: trafficSeriesGranularitySchema,
    points: z.array(trafficSeriesPointSchema),
    /**
     * Earliest event ever observed for this project, across ALL of its traffic
     * sources, or null when nothing has been recorded. Buckets before it were
     * not measured. Earliest-across-sources is deliberate: the band answers
     * "before this we have nothing", and if any source has data we do not have
     * nothing. The cost is that a source connected much later hides its own
     * early gap, which is the better error than marking real data unmeasured.
     */
    coverageStart: z.string().nullable(),
    /** Earliest selected hour classified for social referrals. Earlier points omit social counts, even in mixed series. */
    socialReferralCoverageStart: z.string().nullable().optional(),
    /**
     * When the selected sources began counting AI-referral arrivals once per
     * visit, or null when none holds hours counted by the older rule. Hours
     * before it also counted a visitor's later pages, assets and API calls as
     * arrivals and read high; stored hourly rows keep no visitor, so they
     * cannot be recounted. Like `coverageStart`, not bound to the window.
     * `trends.aiReferralLandedHits` is fitted only over buckets that begin at
     * or after it. Optional so a newer client reads an older API.
     */
    aiReferralCountingChangedAt: z.string().nullable().optional(),
    /**
     * The end of the last hour, on the selected sources, whose hosted browser
     * agent (Google-Agent, Claude-Agent, Grok Bot) AI user fetches were counted under
     * older rules, or null when none holds such an hour. From it on, those
     * agents count their page loads only. Earlier hours were counted
     * differently and can read high (every file, data call and beacon counted)
     * or low (whole visits judged likely fake); they were not recounted
     * (stored hourly rows keep no method or query). Not bound to the window.
     * `trends.aiUserFetchHits` is fitted only over buckets that begin at or
     * after it. Optional so a newer client reads an older API.
     */
    aiUserFetchCountingChangedAt: z.string().nullable().optional(),
    /**
     * The newest sync watermark among the selected sources. Empty buckets
     * starting at or after it are `measured: false`. A source whose syncs keep failing
     * holds it still, which is how its silent days are told apart from a quiet
     * site. Null when unbounded or unknown: a direct-push Cloudflare source can
     * report at any moment, and a source that never synced has no watermark.
     * Project-wide it reads active sources only (not paused or archived); a
     * `sourceId` view reads that source in any status. A span skipped and not
     * yet backfilled inside the history is not reflected here (the
     * `traffic.source.sync-lag` doctor check reports it). Not window-bound.
     * Optional so a newer client reads an older API.
     */
    recordedThrough: z.string().nullable().optional(),
    /**
     * Measured buckets with incomplete coverage, in bucket order. Includes
     * partial range edges and any measured bucket ending after a selected
     * source's watermark. Trend fits exclude these buckets. Charts should
     * mark them as partial. Optional so a newer client reads an older API.
     */
    partialBuckets: z.array(z.string()).optional(),
    /**
     * Least-squares fit per charted metric, over the densified points.
     *
     * Fitted HERE rather than in a chart component: a regression computed in the
     * UI is invisible to the CLI and to any other consumer, which is the
     * UI/CLI parity rule. `null` for a metric with fewer than two observations,
     * so a caller renders "no trend" instead of a fabricated flat line.
     */
    trends: z.object({
      crawlerContentHits: linearTrendSchema.nullable(),
      aiUserFetchHits: linearTrendSchema.nullable(),
      aiReferralLandedHits: linearTrendSchema.nullable(),
    }),
  }),
  totals: z.object({
    /** Total classified-crawler hits across the window. UNCHANGED contract. */
    crawlerHits: z.number().int().nonnegative(),
    /** Crawler hits against content/document paths only (= `crawlerSegments.content`). */
    crawlerContentHits: z.number().int().nonnegative(),
    /** Infrastructure crawler hits — sitemap + robots + asset fetches. */
    crawlerInfraHits: z.number().int().nonnegative(),
    /** Full per-class crawler-hit breakdown; the five buckets sum to `crawlerHits`. */
    crawlerSegments: trafficCrawlerSegmentsSchema,
    aiUserFetchHits: z.number().int().nonnegative(),
    /**
     * Requests in the window that claimed a user-triggered AI agent but were
     * judged likely fake (secret or admin paths, or a user agent unlike the
     * operator's published string). Read from `ai_user_fetch_likely_fake_hourly`;
     * never included in `aiUserFetchHits`. Omitted when `path`, `pathClass` or
     * `status` filters are active because the rollup stores no path or status
     * column, and optional so a newer client reads an older API.
     */
    aiUserFetchLikelyFakeHits: z.number().int().nonnegative().optional(),
    /**
     * Every AI-referral request in the window, whatever the server answered.
     * NOT a session count: use `aiReferralLandedHits` for anything presented
     * as sessions or visits. The three class buckets sum to the LANDED figure,
     * because a redirect hop's paid tags are not a paid session.
     */
    aiReferralHits: z.number().int().nonnegative(),
    /**
     * Countable referral SESSIONS: no redirect hops, no static subresource
     * fetches — the same predicate the report uses, so windowed totals here
     * and report arrivals cannot disagree.
     */
    aiReferralLandedHits: z.number().int().nonnegative(),
    /** Referral hits answered with a Location redirect — hops, not arrivals. */
    aiReferralRedirectedHits: z.number().int().nonnegative(),
    /** LANDED sessions carrying paid-attribution UTM evidence. */
    aiReferralPaidHits: z.number().int().nonnegative(),
    /** LANDED sessions with no paid-attribution evidence. */
    aiReferralOrganicHits: z.number().int().nonnegative(),
    /** LANDED sessions ingested before the classifier shipped; unresolvable, never organic. */
    aiReferralUnknownHits: z.number().int().nonnegative(),
    /** Every server-observed social-referral request in the window (landed + redirect hops + subresources). */
    socialReferralHits: z.number().int().nonnegative().optional(),
    /** Countable social-referral landings (excludes Location redirect hops and static subresources). */
    socialReferralLandedHits: z.number().int().nonnegative().optional(),
    /** Social-referral hits answered with a Location redirect — hops, not arrivals. */
    socialReferralRedirectedHits: z.number().int().nonnegative().optional(),
    /** LANDED social sessions carrying paid-attribution evidence (paid UTM tags or ad click IDs). */
    socialReferralPaidHits: z.number().int().nonnegative().optional(),
    /** LANDED social sessions with no paid-attribution evidence (not proof the click was unpaid). */
    socialReferralOrganicHits: z.number().int().nonnegative().optional(),
    /** LANDED social sessions with unresolvable traffic class; never folded into organic. */
    socialReferralUnknownHits: z.number().int().nonnegative().optional(),
  }),
  /**
   * The filters every part of this response honors: totals, series, detail
   * rows and groups. Optional so a newer client reads an older API.
   */
  filters: z.object({
    kinds: z.array(trafficEventKindSchema),
    sourceId: z.string().nullable(),
    /** A page and the pages under it (`/faq` matches `/faq/x`, never `/faqs`): fetched path, or landing path on AI-referral rows. */
    path: z.string().nullable(),
    /** Bot ID, or AI product on AI-referral rows. */
    agent: z.string().nullable(),
    /** Path classes kept when `pathClass` was passed (empty for `all`). Omitted when `pathClass` was not passed. */
    pathClasses: z.array(trafficPathClassSchema).optional(),
    /** HTTP status codes kept when `status` was passed. Omitted when `status` was not passed. */
    statuses: z.array(z.number().int().min(0).max(599)).optional(),
    /** Company kept when `operator` was passed. Omitted when it was not. */
    operator: z.string().optional(),
    /** Verification states kept when `verification` was passed. Omitted when it was not. */
    verifications: z.array(verificationStatusSchema).optional(),
  }).optional(),
  eventRows: z.object({
    /** Total detail rows matching every filter, across all pages. */
    total: z.number().int().nonnegative(),
    /** Detail rows included in `events` on this page. */
    returned: z.number().int().nonnegative(),
    /** True when another page follows; read it with `nextCursor`. */
    truncated: z.boolean(),
    /**
     * Pass as `cursor` to read the next page, with the same filters; null on
     * the last page. Rows are newest hour first, in a fixed order, and the
     * cursor keeps the first page's window, so pages never repeat a row and
     * newer hours never shift a page. A row written between pages into an hour
     * the read has already passed (the current hour, or a late delivery) is not
     * returned: end the window at a finished hour for an exact read. Optional
     * so a newer client reads an older API.
     */
    nextCursor: z.string().nullable().optional(),
  }),
  events: z.array(trafficEventEntrySchema),
  /**
   * Present only when `groupBy` was asked for: totals over the whole filtered
   * window, most hits first, capped by `limit`.
   */
  groups: z.object({
    by: z.array(trafficEventGroupFieldSchema),
    /** Groups that match, before `limit`. */
    total: z.number().int().nonnegative(),
    returned: z.number().int().nonnegative(),
    /** True when more groups match than `limit` let through. Narrow the filters or raise `limit` (max 5000). */
    truncated: z.boolean(),
    entries: z.array(trafficEventGroupSchema),
  }).optional(),
})
export type TrafficEventsResponse = z.infer<typeof trafficEventsResponseSchema>


export const trafficSampleKindSchema = z.enum(['crawler', 'ai-user-fetch', 'ai-referral', 'unknown'])
export type TrafficSampleKind = z.infer<typeof trafficSampleKindSchema>
export const TrafficSampleKinds = trafficSampleKindSchema.enum

export const trafficSamplesQuerySchema = z.object({
  kind: z.enum(['crawler', 'ai-user-fetch', 'ai-referral', 'unknown', 'all']).optional(),
  sourceId: z.string().min(1).optional(),
  since: z.union([z.iso.datetime({ offset: true }), z.iso.date()], { error: 'Expected an ISO timestamp or YYYY-MM-DD date' }).optional(),
  until: z.union([z.iso.datetime({ offset: true }), z.iso.date()], { error: 'Expected an ISO timestamp or YYYY-MM-DD date' }).optional(),
  path: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().nonnegative().optional(),
}).strict()
export type TrafficSamplesQuery = z.infer<typeof trafficSamplesQuerySchema>

export const trafficUnrecognizedAgentsQuerySchema = z.object({
  sourceId: z.string().min(1).optional(),
  since: z.union([z.iso.datetime({ offset: true }), z.iso.date()], { error: 'Expected an ISO timestamp or YYYY-MM-DD date' }).optional(),
  until: z.union([z.iso.datetime({ offset: true }), z.iso.date()], { error: 'Expected an ISO timestamp or YYYY-MM-DD date' }).optional(),
  limit: z.number().int().min(1).max(500).optional(),
}).strict()
export type TrafficUnrecognizedAgentsQuery = z.infer<typeof trafficUnrecognizedAgentsQuerySchema>

/** A bot or agent no classifier rule recognizes, named from its user agent. */
export const trafficUnrecognizedAgentSchema = z.object({
  name: z.string(),
  hits: z.number().int().nonnegative(),
  /** Earliest stored hour with a hit for this name, in any window. */
  firstSeenAt: z.string(),
  /** Latest hour with a hit in the window. */
  lastSeenAt: z.string(),
  sampleUserAgent: z.string().nullable(),
  samplePath: z.string().nullable(),
  sourceIds: z.array(z.string()),
})
export type TrafficUnrecognizedAgent = z.infer<typeof trafficUnrecognizedAgentSchema>

export const trafficUnrecognizedAgentsResponseSchema = z.object({
  scope: z.object({ project: z.string(), sourceId: z.string().nullable() }),
  windowStart: z.string(),
  windowEnd: z.string(),
  /** Every name with a hit in the window; `agents` holds the busiest `limit` of them. */
  totalAgents: z.number().int().nonnegative(),
  totalHits: z.number().int().nonnegative(),
  agents: z.array(trafficUnrecognizedAgentSchema),
})
export type TrafficUnrecognizedAgentsResponse = z.infer<typeof trafficUnrecognizedAgentsResponseSchema>

// Stored classifier evidence may come from an install upgraded within the
// retention window. Inner fields may be absent or null; unknown fields are stripped.
const sampleUserFetchSchema = z.object({
  botId: z.string().nullish(),
  operator: z.string().nullish(),
  product: z.string().nullish(),
  verificationStatus: verificationStatusSchema.nullish(),
  verificationManifest: z.object({ id: z.string().nullish(), source: z.string().nullish(), version: z.string().nullish() }).nullish(),
  matchedUserAgent: z.string().nullish(),
  /** User-triggered agents only; absent on samples stored before agent trust. */
  trust: agentTrustSchema.nullish().catch(null),
  trustReasons: z.array(agentTrustReasonSchema).nullish().catch(null),
})
export const trafficSampleClassifierSchema = z.object({
  crawler: sampleUserFetchSchema.extend({ purpose: z.string().nullish() }).nullable().default(null),
  aiUserFetch: sampleUserFetchSchema.extend({
    /** Whether the agent is a hosted browser (Google-Agent, Claude-Agent, Grok Bot); absent on samples stored before browsers were told apart. */
    browser: z.boolean().nullish().catch(null),
    /**
     * A browser agent's request kind, read at ingest from its method, path and
     * query, or from the path alone when the stored-traffic pass relabeled the
     * sample. Unless the sample is likely fake, only a `page` sample was
     * counted as an AI user fetch hit; ingest counted `action` and `resource`
     * requests only in the write's `aiUserFetchBrowserNonPageHits`. Absent for
     * link fetchers and on samples stored before it was recorded.
     */
    requestKind: browserAgentRequestKindSchema.nullish().catch(null),
  }).nullable().default(null),
  aiReferral: z.object({
    operator: z.string().nullish(), product: z.string().nullish(), sourceDomain: z.string().nullish(),
    evidenceType: z.enum(['referer', 'utm', 'referer-utm']).nullish(), trafficClass: aiReferralTrafficClassSchema.nullish(),
  }).nullable().default(null),
})
export type TrafficSampleClassifier = z.infer<typeof trafficSampleClassifierSchema>
export const trafficSampleDtoSchema = z.object({
  id: z.string(), sourceId: z.string(), ts: z.string(), kind: trafficSampleKindSchema,
  pathNormalized: z.string(), status: z.number().int().nullable(), refererHost: z.string().nullable(), userAgent: z.string().nullable(),
  classifier: trafficSampleClassifierSchema,
})
export type TrafficSampleDto = z.infer<typeof trafficSampleDtoSchema>
export const trafficSamplesResponseSchema = z.object({
  scope: z.object({ project: z.string(), sourceId: z.string().nullable(), attribution: z.literal('project-source-only'), unavailableDimensions: z.array(z.enum(['property', 'target', 'market'])) }),
  windowStart: z.string(), windowEnd: z.string(), retentionDays: z.literal(30),
  sampling: z.object({ complete: z.literal(false), perSync: z.literal(100), perBackfill: z.literal(500), perPushHour: z.literal(100) }),
  totalRows: z.number().int().nonnegative(), limit: z.number().int(), offset: z.number().int(), samples: z.array(trafficSampleDtoSchema),
})
export type TrafficSamplesResponse = z.infer<typeof trafficSamplesResponseSchema>

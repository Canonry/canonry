import crypto from 'node:crypto'
import { isIP } from 'node:net'
import { isDeepStrictEqual } from 'node:util'
import {
  countableReferralCondition,
  countableSocialReferralCondition,
  referralLandedCondition,
  socialReferralLandedCondition,
} from './ai-referral-status.js'
import { and, desc, eq, gt, gte, inArray, lt, lte, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify'
import { cloudflareWorkerVersionFor, workerReportsWebBotAuth } from './cloudflare-worker-version.js'
import { isCloudflareDirectPush, trafficRecordedThrough, trafficSourceReceivedAt } from './traffic-recording.js'
import {
  CLOUDFLARE_QUEUE_BATCH_SIZE,
  DEFAULT_CLOUDFLARE_QUEUE_EMPTY_PULL_BACKOFF_MS,
  DEFAULT_CLOUDFLARE_QUEUE_MAX_BATCHES,
  DEFAULT_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS,
  DEFAULT_VERCEL_SYNC_DEADLINE_MS,
  VERCEL_MAX_SYNC_WINDOW_MS,
} from './traffic-limits.js'
import {
  trafficSources,
  crawlerEventsHourly,
  crawlerVerificationManifestsHourly,
  trafficVerificationManifests,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  aiUserFetchVerificationManifestsHourly,
  aiReferralEventsHourly,
  socialReferralEventsHourly,
  rawEventSamples,
  runs,
  schedules,
  trafficEventReceipts,
  unrecognizedAgentEventsHourly,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  aiReferralClassCounts,
  credentialRedactionValues,
  redactKnownSecrets,
  nextScheduleUpdatedAt,
  notFound,
  operationInProgress,
  providerError,
  validationError,
  RunKinds,
  RunStatuses,
  RunTriggers,
  SchedulableRunKinds,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  TrafficSourceAuthModes,
  TrafficEventKinds,
  parseDecimalInteger,
  parseTrafficEventKindFilter,
  TRAFFIC_EVENT_KIND_FILTER_HINT,
  parseTrafficEventGroupBy,
  TRAFFIC_EVENT_GROUP_BY_HINT,
  TrafficEventGroupFields,
  parseTrafficEventStatusFilter,
  parseTrafficEventVerificationFilter,
  TRAFFIC_EVENT_STATUS_FILTER_HINT,
  TRAFFIC_EVENT_VERIFICATION_FILTER_HINT,
  parseTrafficPagesPathClasses,
  TRAFFIC_PAGES_PATH_CLASS_HINT,
  TrafficSeriesGranularities,
  trafficSeriesGranularitySchema,
  CloudflareTrafficDeliveryModes,
  CloudflareQueueDrainStopReasons,
  type CloudflareQueueDrainStopReason,
  type CloudflareQueueDrainSummary,
  type CloudflareTrafficDeliveryMode,
  cloudflareTrafficSourceConfigSchema,
  trafficConnectCloudRunRequestSchema,
  trafficConnectWordpressRequestSchema,
  trafficConnectVercelRequestSchema,
  normalizePrivatePaths,
  trafficPrivatePathsSchema,
  trafficResetRequestSchema,
  trafficDeclareGapRequestSchema,
  trafficLogImportRequestSchema,
  TrafficLogFormats,
  TRAFFIC_LOG_IMPORT_FUTURE_SKEW_MS,
  TRAFFIC_LOG_IMPORT_MAX_LINES,
  TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH,
  formatValidationIssues,
  hostOf,
  classifyTrafficPath,
  linearTrend,
  TrafficPathClasses,
  segmentCrawlerHits,
  socialPlatformLabel,
  sumInfraHits,
  describeError,
  bucketDuration,
  OutcomeReasonCodes,
  OutcomeStatuses,
  connectSteps,
  notConnectedRefusal,
  shellQuote,
  type ConnectableIntegration,
} from '@canonry/canonry-contracts'
import type {
  AuditAction,
  CloudflareWorkerIngestRequest,
  CloudflareWorkerIngestResponse,
  CloudRunTrafficSetup,
  NormalizedTrafficRequest,
  OutcomeReasonCode,
  RunStatus,
  SchedulableRunKind,
  TrafficSourceDto,
  TrafficSourceDetailDto,
  TrafficSourceListResponse,
  TrafficStatusResponse,
  TrafficSyncResponse,
  TrafficBackfillResponse,
  TrafficLogImportResponse,
  TrafficSourceStatus,
  TrafficSourceAuthMode,
  TrafficConnectCloudflareRequest,
  TrafficCrawlerEventEntry,
  TrafficAiUserFetchEventEntry,
  TrafficEventEntry,
  TrafficEventGroup,
  TrafficEventKind,
  TrafficEventsResponse,
  TrafficSeriesGranularity,
  TrafficSeriesPoint,
  SocialPlatform,
} from '@canonry/canonry-contracts'
import {
  listCloudRunTrafficEvents,
  getCloudLoggingAccessToken,
} from '@canonry/canonry-integration-cloud-run'
import type {
  CloudRunTrafficEventsPage,
  ListCloudRunTrafficEventsOptions,
} from '@canonry/canonry-integration-cloud-run'
import { accessLogTextWithinLimits, buildTrafficProbeReport, classifySocialReferral, hasAiTrafficEvidence, isSelfTraffic, maskPrivateTrafficPaths, readAccessLogText } from '@canonry/canonry-integration-traffic'
import {
  listWordpressTrafficEvents,
  WordpressTrafficApiError,
} from '@canonry/canonry-integration-wordpress-traffic'
import type {
  ListWordpressTrafficEventsOptions,
  WordpressTrafficEventsPage,
} from '@canonry/canonry-integration-wordpress-traffic'
import {
  drainVercelTrafficEvents,
  listVercelTrafficEvents,
  VercelLogsApiError,
} from '@canonry/canonry-integration-vercel'
import type {
  ListVercelTrafficEventsOptions,
  VercelTrafficEventsPage,
} from '@canonry/canonry-integration-vercel'
import {
  DEFAULT_BOT_LIST,
  generateWorkerScript,
  generateWranglerToml,
  normalizeCloudflareWorkerEvent,
  verifyRequestSignature,
} from '@canonry/canonry-integration-cloudflare-worker'
import {
  ackCloudflareQueueMessages,
  CLOUDFLARE_QUEUE_MAX_RETENTION_SECONDS,
  CloudflareQueueApiError,
  getCloudflareQueueRetentionSeconds,
  pullCloudflareQueueMessages,
} from '@canonry/canonry-integration-cloudflare-queue'
import type {
  AckCloudflareQueueMessagesOptions,
  CloudflareQueueAckResult,
  CloudflareQueueClientOptions,
  CloudflareQueuePullResult,
  PullCloudflareQueueMessagesOptions,
} from '@canonry/canonry-integration-cloudflare-queue'
import {
  cloudflareWorkerIngestRequestSchema,
  trafficConnectCloudflareRequestSchema,
  authRequired,
} from '@canonry/canonry-contracts'
import { auditFromRequest, resolveProject, syncRunTrigger, writeAuditLog } from './helpers.js'
import { enforceJourneyRetention, recordJourneyBatch } from './journeys.js'
import { saveVerificationManifest } from './verification-manifests.js'
import { recordAgentJourneyBatch } from './agent-journey-capture.js'
import { planScannerBursts, saveScannerBursts } from './agent-scanner-bursts.js'
import {
  aiReferralOlderCountUntil,
  planAiReferralArrivals,
  clearReferralArrivals,
  planSocialReferralArrivals,
  saveAiReferralArrivals,
  saveSocialReferralArrivals,
} from './ai-referral-arrivals.js'
import { aiUserFetchOlderCountAfterBackfill, aiUserFetchOlderCountUntil } from './ai-user-fetch-counting.js'
import { addLikelyFakeAgentHits, clearLikelyFakeAgentHits } from './likely-fake-agent-rollup.js'
import type { ScheduledSyncClaim } from './helpers.js'
import { connectionRoute, routeOutcomeFailure, webhookTargetRefusalReason, type ConnectionAttempt, type ConnectionSubject } from './connection-telemetry.js'
import { createGuardedFetch, EgressFailedError, EgressRefusedError } from './guarded-fetch.js'
import { resolveWebhookTarget } from './webhooks.js'
import { failedOutcome, reportFeatureOutcome, withFeatureOutcome, type FeatureOutcome } from './feature-outcome.js'
import { TRAFFIC_SYNC_CRON } from './schedule-utils.js'
import { currentOutcomeAttribution } from './request-context.js'
import {
  DIRECT_PUSH_RECEIPT_TTL_MS,
  rawEventSampleEventType,
  recordSocialCoverage,
  writeSocialReferralBuckets,
  writeTrafficEventBatch,
  writeUnrecognizedAgentBuckets,
  type TrafficWriteTransaction,
} from './traffic-event-ingest.js'
import {
  enforceGlobalRawEventSampleRetention,
  enforceRawEventSampleRetention,
  RAW_EVENT_SAMPLE_RETENTION_SWEEP_INTERVAL_MS,
  retainedRawEventSampleTimestamp,
} from './raw-event-sample-retention.js'
import { releaseTrafficSyncLease, tryClaimTrafficSyncLease } from './traffic-sync-lease.js'
import {
  claimAccessLogEvents,
  countedByOtherSource,
  otherSourceCoverage,
  withoutRequestsLogImportsCovered,
  type AccessLogClaim,
} from './traffic-log-import.js'
import {
  compareTrafficEventGroups,
  decodeTrafficEventCursor,
  matchesTrafficPathClasses,
  mergeTrafficEventGroups,
  mergeTrafficEventPages,
  optionalQueryString,
  planTrafficEventPathClasses,
  readPathClassFilteredTrafficEventRows,
  readTrafficEventCursorWindow,
  toTrafficEventGroup,
  TRAFFIC_EVENT_TABLES,
  trafficEventCursorPredicate,
  trafficEventFilterPredicates,
  trafficEventGroupColumns,
  trafficEventGroupReferralExpressions,
  trafficEventOrder,
  type RankedTrafficEventRow,
  type TrafficEventFilters,
  type TrafficEventPathClassPlan,
  type TrafficEventTable,
} from './traffic-events-read.js'

export interface CloudRunCredentialRecord {
  projectName: string
  projectId?: string
  gcpProjectId: string
  serviceName?: string
  location?: string
  authMode: TrafficSourceAuthMode
  clientEmail?: string
  privateKey?: string
  refreshToken?: string
  tokenExpiresAt?: string
  scopes?: string[]
  createdAt: string
  updatedAt: string
}

export interface CloudRunCredentialStore {
  getConnection: (projectName: string) => CloudRunCredentialRecord | undefined
  upsertConnection: (record: CloudRunCredentialRecord) => CloudRunCredentialRecord
  deleteConnection: (projectName: string) => boolean
}

/** The connect step for each traffic source type that has one; a generic log source is not connected through Canonry. */
const TRAFFIC_CONNECT_INTEGRATIONS: Readonly<Record<string, ConnectableIntegration>> = {
  [TrafficSourceTypes['cloud-run']]: 'traffic-cloud-run',
  [TrafficSourceTypes.wordpress]: 'traffic-wordpress',
  [TrafficSourceTypes.vercel]: 'traffic-vercel',
  [TrafficSourceTypes.cloudflare]: 'traffic-cloudflare',
}

/** An archived source never syncs again; tracking the site again means connecting it anew. */
function trafficSourceArchived(sourceId: string, sourceType: string, projectName: string) {
  const integration = TRAFFIC_CONNECT_INTEGRATIONS[sourceType]
  const remediation = integration
    ? connectSteps(integration, projectName)
    : "Connect a new source from the project's Server traffic tab."
  return validationError(`Traffic source "${sourceId}" is archived and no longer syncs. ${remediation}`, { reason: 'traffic-source-archived', sourceType, remediation })
}

/** A log source's traffic arrives through `traffic import`; there is no provider to pull from or cursor to move. */
function trafficLogSourceNotPulled(sourceId: string, projectName: string, operation: 'sync' | 'backfill' | 'reset') {
  const remediation = `Import the access log with \`canonry traffic import ${shellQuote(projectName)} --file <path>\`; lines already imported are skipped.`
  return validationError(
    `Traffic source "${sourceId}" holds imported access logs, so there is nothing to ${operation}. ${remediation}`,
    { reason: 'traffic-log-source-not-pulled', sourceType: TrafficSourceTypes['generic-log'], remediation },
  )
}

function sameCloudRunTarget(
  saved: CloudRunCredentialRecord | Record<string, unknown>,
  config: Record<string, unknown>,
): boolean {
  return saved.authMode === config.authMode && saved.gcpProjectId === config.gcpProjectId
    && (saved.serviceName ?? null) === (config.serviceName ?? null)
    && (saved.location ?? null) === (config.location ?? null)
}

function matchesCloudRunTarget(
  credential: CloudRunCredentialRecord | undefined,
  projectName: string,
  config: Record<string, unknown>,
): credential is CloudRunCredentialRecord {
  return credential?.projectName === projectName && sameCloudRunTarget(credential, config)
}

export function hasCloudRunCredentialForSource(
  credential: CloudRunCredentialRecord | undefined,
  projectName: string,
  source: Pick<typeof trafficSources.$inferSelect, 'projectId' | 'configJson'>,
): credential is CloudRunCredentialRecord {
  return matchesCloudRunTarget(credential, projectName, source.configJson)
    && (credential.projectId === undefined || credential.projectId === source.projectId)
}

function hasCloudRunServiceAccount(credential: CloudRunCredentialRecord): boolean {
  return credential.authMode === TrafficSourceAuthModes['service-account']
    && typeof credential.clientEmail === 'string' && credential.clientEmail.trim() !== ''
    && typeof credential.privateKey === 'string' && credential.privateKey.trim() !== ''
}

function cloudRunSetupLinks(projectName: string, setup: CloudRunTrafficSetup, opts: TrafficRoutesOptions) {
  const query = new URLSearchParams({ connectCloudRun: JSON.stringify(setup) })
  const formPath = `/projects/${encodeURIComponent(projectName)}/traffic?${query}`
  const dashboardPath = `${(opts.dashboardPath ?? '/').replace(/\/$/, '')}${formPath}`
  const publicBase = opts.publicUrl ? URL.parse(opts.publicUrl) : null
  if (!publicBase || !['https:', 'http:'].includes(publicBase.protocol) || publicBase.username || publicBase.password) {
    return { dashboardPath }
  }
  const publicPath = publicBase.pathname === '/' ? dashboardPath : publicBase.pathname.replace(/\/$/, '') + formPath
  return { dashboardPath, dashboardUrl: publicBase.origin + publicPath }
}

export interface WordpressTrafficCredentialRecord {
  projectName: string
  baseUrl: string
  username: string
  applicationPassword: string
  createdAt: string
  updatedAt: string
}

export interface WordpressTrafficCredentialStore {
  getConnection: (projectName: string) => WordpressTrafficCredentialRecord | undefined
  upsertConnection: (record: WordpressTrafficCredentialRecord) => WordpressTrafficCredentialRecord
  deleteConnection: (projectName: string) => boolean
}

export interface VercelTrafficCredentialRecord {
  projectName: string
  /** Vercel project id (`prj_...`). */
  projectId: string
  /** Vercel team / owner id (`team_...`). */
  teamId: string
  /** Vercel API token (personal access token). The only secret in this record. */
  token: string
  /** Deployment environment whose request logs are pulled. */
  environment: 'production' | 'preview'
  createdAt: string
  updatedAt: string
}

export interface VercelTrafficCredentialStore {
  getConnection: (projectName: string) => VercelTrafficCredentialRecord | undefined
  upsertConnection: (record: VercelTrafficCredentialRecord) => VercelTrafficCredentialRecord
  deleteConnection: (projectName: string) => boolean
}

interface CloudflareTrafficCredentialBase {
  projectName: string
  /** Discriminator for the credential/auth mechanism used by this source. */
  /** `traffic_sources.id` — pairs the credential row with the DB row. */
  sourceId: string
  /** Present only for direct-push records; optional preserves safe legacy-store inspection. */
  bearerToken?: string
  /** Present only for direct-push records; optional preserves safe legacy-store inspection. */
  hmacSecret?: string
  /** Semver of the Worker script bundle that was generated at connect/rotate time. */
  workerVersion: string
  /** Identifier of the bot/referer keyword set baked into the deployed Worker. */
  expectedBotListVersion: string
  zoneId: string | null
  createdAt: string
  updatedAt: string
}

export interface CloudflareDirectPushTrafficCredentialRecord extends CloudflareTrafficCredentialBase {
  deliveryMode: 'direct-push'
  /** Bearer token authenticating ingest requests. Verified against sha256(bearer) === ingestTokenHash. */
  bearerToken: string
  /** HMAC-SHA256 shared secret. */
  hmacSecret: string
  accountId: string | null
}

export interface CloudflareQueuePullTrafficCredentialRecord extends CloudflareTrafficCredentialBase {
  deliveryMode: 'queue-pull'
  /** Account-scoped Queue read/write token; config store only. */
  apiToken: string
  accountId: string
  queueId: string
  queueName: string
  retentionSeconds: number
}

export type CloudflareTrafficCredentialRecord =
  | CloudflareDirectPushTrafficCredentialRecord
  | CloudflareQueuePullTrafficCredentialRecord

export interface CloudflareTrafficCredentialStore {
  getConnection: (projectName: string) => CloudflareTrafficCredentialRecord | undefined
  /** Used by the ingest endpoint to resolve creds from `X-Canonry-Source-Id`. */
  getConnectionBySourceId: (sourceId: string) => CloudflareTrafficCredentialRecord | undefined
  upsertConnection: (record: CloudflareTrafficCredentialRecord) => CloudflareTrafficCredentialRecord
  deleteConnection: (projectName: string) => boolean
  /** Optional while legacy stores migrate from project-name to source-id keys. */
  deleteConnectionBySourceId?: (sourceId: string) => boolean
}

export interface TrafficSyncedEvent {
  /** 'completed' = transactional rollup write succeeded. 'failed' = pull or auth failed before any rollup writes. */
  status: 'completed' | 'failed'
  /** Stable enum value (e.g. 'cloud-run', 'wp-plugin'). Mirrors `traffic_sources.source_type`. */
  sourceType: string
  /** Source row UUID — opaque, no PII. */
  sourceId: string
  /** Number of normalized events processed (post-dedupe, post-self-traffic-exclusion). 0 for failed syncs. */
  pulledEvents: number
  /** Self-traffic events (Canonry's own tooling) dropped before rollup. 0 for failed syncs. */
  selfTrafficExcluded: number
  /** Crawler hourly bucket inserts/updates. 0 for failed syncs. */
  crawlerHits: number
  /** AI user-fetch hourly bucket inserts/updates (ChatGPT-User, Perplexity-User, …). 0 for failed syncs. */
  aiUserFetchHits: number
  /** AI-referral hourly bucket inserts/updates. 0 for failed syncs. */
  aiReferralHits: number
  /** End-to-end duration including pull, classification, rollup write. */
  durationMs: number
  /** Stable error code on failure. Present only when status === 'failed'. */
  errorCode?: 'NO_CREDENTIAL' | 'PROVIDER_AUTH' | 'PROVIDER_PULL' | 'INTERNAL'
}

/** One authenticated push of traffic events into the server (the Cloudflare Worker's direct push). */
export interface TrafficIngestedEvent {
  /** Stable enum value mirroring `traffic_sources.source_type`. */
  sourceType: string
  status: 'succeeded' | 'failed'
  /** Accepted events after dedupe; 0 when failed. */
  events: number
  crawlerHits: number
  aiReferralHits: number
  aiUserFetchHits: number
  durationMs: number
  /** Why the push was refused; present only when failed. */
  reasonCode?: OutcomeReasonCode
  errorName?: string
}

export interface TrafficRoutesOptions {
  dashboardPath?: string
  publicUrl?: string
  claimScheduledSync?: ScheduledSyncClaim
  /**
   * Install secret for AI visitor journey keys (a keyed hash per visitor). When
   * absent, no journey rows are written; rollups and samples are unchanged.
   */
  journeyKeySecret?: string
  cloudRunCredentialStore?: CloudRunCredentialStore
  /** Override the Cloud Run pull function (for tests). Defaults to `listCloudRunTrafficEvents`. */
  pullCloudRunEvents?: (
    accessToken: string,
    options: ListCloudRunTrafficEventsOptions,
  ) => Promise<CloudRunTrafficEventsPage>
  /** Override the access-token resolver (for tests). Defaults to service-account JWT exchange. */
  resolveCloudRunAccessToken?: (record: CloudRunCredentialRecord) => Promise<string>
  /**
   * Store for WordPress traffic-logger Application Password credentials. When
   * absent, the WordPress connect / sync routes return a configuration error.
   */
  wordpressTrafficCredentialStore?: WordpressTrafficCredentialStore
  /** Override the WordPress traffic pull function (for tests). Defaults to `listWordpressTrafficEvents`. */
  pullWordpressTrafficEvents?: (
    options: ListWordpressTrafficEventsOptions,
  ) => Promise<WordpressTrafficEventsPage>
  /**
   * Store for Vercel traffic API-token credentials. When absent, the Vercel
   * connect / sync routes return a configuration error.
   */
  vercelTrafficCredentialStore?: VercelTrafficCredentialStore
  /** Override the Vercel traffic pull function (for tests). Defaults to `listVercelTrafficEvents`. */
  pullVercelTrafficEvents?: (
    options: ListVercelTrafficEventsOptions,
  ) => Promise<VercelTrafficEventsPage>
  /**
   * Max `request-logs` pages to walk per Vercel sync. Vercel paginates by page
   * number within a fixed time window with no resumable cursor, so a sync must
   * drain the whole window in one pass — if the budget is exhausted with
   * `hasMore` still true, the sync fails rather than advancing the cursor past
   * un-pulled rows.
   */
  defaultVercelMaxPages?: number
  /**
   * Store for Cloudflare Worker traffic per-source bearer + HMAC secrets.
   * When absent, the Cloudflare connect / ingest routes return a
   * configuration error.
   */
  cloudflareTrafficCredentialStore?: CloudflareTrafficCredentialStore
  /** Injectable Queue puller so route tests never call Cloudflare. */
  pullCloudflareQueueMessages?: (
    client: CloudflareQueueClientOptions,
    options?: PullCloudflareQueueMessagesOptions,
  ) => Promise<CloudflareQueuePullResult>
  /** Injectable Queue acknowledger so route tests can pin commit-before-ack ordering. */
  ackCloudflareQueueMessages?: (
    client: CloudflareQueueClientOptions,
    options: AckCloudflareQueueMessagesOptions,
  ) => Promise<CloudflareQueueAckResult>
  /** Injectable live Queue retention read (seconds, or null) so route tests never call Cloudflare. */
  getCloudflareQueueRetentionSeconds?: (client: CloudflareQueueClientOptions) => Promise<number | null>
  /** Safety cap on short-poll pulls per sync invocation, behind the drain deadline. */
  cloudflareQueueMaxBatches?: number
  /** Wall-clock budget for one Queue sync's drain (default 4 minutes). */
  cloudflareQueueSyncDeadlineMs?: number
  /** Waits (ms) after consecutive empty pulls while a full batch or more waits; the drain stops once every wait came back empty. */
  cloudflareQueueEmptyPullBackoffMs?: readonly number[]
  /** Override the canonry ingest URL embedded into generated Worker scripts (for tests). */
  cloudflareTrafficIngestUrl?: string
  /** Per-source direct-push request budget per minute. Invalid auth is budgeted by caller IP. */
  cloudflareIngestRateLimitMax?: number
  /** Early public-endpoint request budget per caller IP, before body parsing. */
  cloudflareIngestIpRateLimitMax?: number
  /** Default lookback window in minutes when a sync is triggered without an explicit `since`. */
  defaultSyncWindowMinutes?: number
  /** Default page size for entries.list pulls. */
  defaultPageSize?: number
  /** Default max pages for entries.list pulls. */
  defaultMaxPages?: number
  /**
   * Default page size for the WordPress traffic puller. WP uses opaque-cursor
   * pagination, so this is a per-page cap rather than a window size.
   */
  defaultWordpressPageSize?: number
  /**
   * Default max pages per WordPress sync invocation. Bounds the fan-out of a
   * single sync so a misconfigured cursor or runaway plugin can't exhaust the
   * route — the next sync resumes from the persisted cursor.
   */
  defaultWordpressMaxPages?: number
  /** Cap on the number of raw_event_samples written per sync. */
  defaultSampleLimit?: number
  /**
   * Wall-clock budget (ms) for a single incremental Vercel sync's adaptive
   * drain. On hit the drain stops and the route commits the partial window +
   * advances `lastSyncedAt` to where it reached, so a dense or slow window can't
   * run unbounded. Defaults to `DEFAULT_VERCEL_SYNC_DEADLINE_MS`; tests pass a
   * tiny value to exercise the deadline path.
   */
  vercelSyncDeadlineMs?: number
  /**
   * How often a running backfill renews the source lease and re-checks the
   * source. Defaults to `TRAFFIC_BACKFILL_LEASE_RENEW_MS`; tests pass a tiny
   * value to exercise a reset during a backfill.
   */
  trafficBackfillLeaseRenewMs?: number
  /** Fire-and-forget hook called after every sync completes (success OR failure). Used by canonry to emit telemetry. */
  onTrafficSynced?: (event: TrafficSyncedEvent) => void
  /** Fire-and-forget hook called after every authenticated ingest push (success OR failure). Used by canonry to emit telemetry. */
  onTrafficIngested?: (event: TrafficIngestedEvent) => void
  /**
   * Register/deregister a project schedule with the live scheduler. Connect
   * uses this to register the `traffic-sync` schedule it auto-creates, so the
   * source starts syncing on cadence without an extra operator step. Same
   * callback the schedule routes fire — wired from `ApiRoutesOptions`.
   */
  onScheduleUpdated?: (action: 'upsert' | 'delete', projectId: string, kind: SchedulableRunKind) => void
  /**
   * Allow WordPress `baseUrl` to resolve to a loopback address. Mirrors
   * `allowLoopbackWebhooks` on the parent `ApiRoutesOptions` — only enabled by
   * the local `canonry serve` so dev users can point at `http://localhost`.
   * Cloud deployments leave this off so an API-key holder cannot coerce the
   * server into fetching its own metadata service or sidecar admin endpoints
   * with the attached Basic-auth credentials.
   */
  allowLoopbackWebhooks?: boolean
}

const DEFAULT_SYNC_WINDOW_MINUTES = 43_200
const DEFAULT_PAGE_SIZE = 1000
const DEFAULT_MAX_PAGES = 5
const DEFAULT_SAMPLE_LIMIT = 100
// WordPress traffic pulls use opaque cursors to page through a bounded time
// window. Caps below match Cloud Run's per-sync budget shape: a moderate page
// size with a bounded fan-out so a misconfigured cursor or runaway plugin
// can't exhaust the route. Adjust via TrafficRoutesOptions.
const DEFAULT_WP_PAGE_SIZE = 500
const DEFAULT_WP_MAX_PAGES = 20
// The plugin's retention is operator-configurable up to 365 days. Start an
// idle or new source at that maximum so a site that retained more than the
// default 90 days never silently advances past data Canonry could still pull.
// A shorter retention simply returns its available tail; an explicit
// `sinceMinutes` still wins.
const DEFAULT_WP_SYNC_WINDOW_MINUTES = 365 * 24 * 60
// Vercel's `request-logs` endpoint paginates by page number within a fixed
// `[startDate, endDate]` window and exposes no resumable page cursor. A
// window holding more than this many pages cannot be pulled in one pass, so
// `drainVercelTrafficEvents` narrows the time window adaptively until each
// slice fits. This is the per-sub-window page budget.
const DEFAULT_VERCEL_MAX_PAGES = 50
// Hard cap on adaptive sub-windows a single Vercel drain may walk before it
// gives up. This bounds provider calls for pathological windows while still
// leaving room for bursty minutes to drain through one-second slices.
const VERCEL_MAX_SUB_WINDOWS = 5_000
// VERCEL_MAX_SYNC_WINDOW_MS caps how far back one incremental sync reaches, and
// DEFAULT_VERCEL_SYNC_DEADLINE_MS bounds the adaptive drain's wall-clock budget
// within that window. Both live in traffic-limits.ts so the doctor sync-lag check
// reads the same numbers this route enforces; a duplicated literal would drift
// and make the health check wrong about when data starts being discarded.
// The deadline is overridable via `vercelSyncDeadlineMs`
// (env: CANONRY_VERCEL_SYNC_DEADLINE_MS).
// Vercel request-logs uses page-number pagination inside a fixed time window.
// Backfill large ranges as independent hour chunks so each chunk gets the full
// adaptive sub-window budget and one dense hour cannot make a multi-day
// recovery window impossible to drain.
const VERCEL_BACKFILL_CHUNK_MS = 60 * 60_000
// Bounded ring buffer of the most-recent normalized event IDs from the last
// sync. Used to dedupe events that fall in the small overlap window between
// `lastSyncedAt` and the new sync's `windowStart`. Sized for the practical
// boundary case (a few seconds of overlap × peak QPS) — well above what a
// realistic Cloud Logging burst produces in that window.
const MAX_TRACKED_EVENT_IDS = 1_000
// Backfill knobs. The 30-day cap matches Cloud Logging `_Default` retention —
// requesting more produces empty results from GCP, so we clamp rather than
// silently waste round-trips. Page budget is generous because backfill is a
// one-shot operation; a busy site with ~30K events/30d still completes in well
// under a minute.
const DEFAULT_BACKFILL_DAYS = 30
const MAX_BACKFILL_DAYS = 90
const BACKFILL_MAX_PAGES = 1_000
const BACKFILL_SAMPLE_LIMIT = 500
const CLOUDFLARE_INGEST_BODY_LIMIT = 256 * 1024
// JSON escaping can grow the text: up to six bytes for a control character
// written as \u00XX. The schema bounds the decoded text itself.
const TRAFFIC_LOG_IMPORT_BODY_LIMIT = 7 * 1024 * 1024
// A Queue message can be redelivered only while Cloudflare retains it. Syncs
// read the Queue's live retention and keep dedupe receipts for that long plus
// a replay margin (see `loadQueueReceiptPolicy` for retention changes).
// Retention is configured outside Canonry and the connect-time value can be
// stale, so when the live read fails receipts fall back to Cloudflare's
// maximum retention plus the margin.
const CLOUDFLARE_QUEUE_RECEIPT_REPLAY_MARGIN_MS = 10 * 60_000
const CLOUDFLARE_QUEUE_RECEIPT_TTL_MS = CLOUDFLARE_QUEUE_MAX_RETENTION_SECONDS * 1_000 + CLOUDFLARE_QUEUE_RECEIPT_REPLAY_MARGIN_MS
const DAY_MS = 24 * 60 * 60_000
// The retention read is an optimization: one quick attempt, no retries, so it
// never eats into the sync lease.
const CLOUDFLARE_QUEUE_RETENTION_READ_TIMEOUT_MS = 10_000
// The Queue client can spend up to 210 seconds on one transient ACK sequence
// (four 30-second requests plus three capped waits). Keep the upstream message
// lease beyond that budget so a second consumer cannot receive the same batch
// while Canonry is still acknowledging its committed receipts.
const CLOUDFLARE_QUEUE_VISIBILITY_TIMEOUT_MS = 5 * 60_000
const CLOUDFLARE_QUEUE_SYNC_LEASE_TTL_MS = 5 * 60_000
// A WordPress page request has a 30-second client timeout. Renew before every
// page and keep the lease comfortably beyond that one-request bound.
const WORDPRESS_SYNC_LEASE_TTL_MS = 5 * 60_000
/**
 * Lease for a Cloud Run or Vercel incremental sync. It outlasts the drain
 * deadline plus the commit; if it ever lapses, the commit's owner check
 * still refuses to write over a backfill that took the source.
 */
const PULL_SYNC_LEASE_TTL_MS = 10 * 60_000
/**
 * A backfill holds the source's sync lease for its whole run, renewing it on
 * a timer, so no incremental sync can commit into the window it replaces.
 */
const TRAFFIC_BACKFILL_LEASE_TTL_MS = 5 * 60_000
const TRAFFIC_BACKFILL_LEASE_RENEW_MS = 60_000
const DEFAULT_CLOUDFLARE_INGEST_RATE_LIMIT_MAX = 6_000
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i

/**
 * A browser agent's requests other than page loads go to no bucket, so every
 * write path reports how many it left out: in its response where it has one,
 * and in the log, the only trace a scheduled sync or a backfill leaves.
 */
function logBrowserAgentNonPageHits(log: FastifyBaseLogger, fields: { sourceId: string, runId: string, hits: number }): void {
  if (fields.hits === 0) return
  log.info(
    { sourceId: fields.sourceId, runId: fields.runId, aiUserFetchBrowserNonPageHits: fields.hits },
    'Browser agent requests other than page loads were not counted as AI user fetches',
  )
}

/**
 * Requests a pull, a backfill or a Queue drain received inside a span an
 * access-log import already read are left to it
 * (`withoutRequestsLogImportsCovered`); say so, since they are missing from
 * `pulledEvents`.
 */
function logLogImportCoveredEvents(log: FastifyBaseLogger, fields: { sourceId: string, runId: string, events: number }): void {
  if (fields.events === 0) return
  log.info(
    { sourceId: fields.sourceId, runId: fields.runId, logImportCoveredEvents: fields.events },
    'Left requests an access-log import already read to the import; excluded from pulledEvents',
  )
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export function hashCloudflareBearerToken(value: string): string {
  return sha256Hex(value)
}

function timingSafeEqualHex(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  if (!SHA256_HEX_PATTERN.test(a) || !SHA256_HEX_PATTERN.test(b)) return false
  const left = Buffer.from(a, 'hex')
  const right = Buffer.from(b, 'hex')
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

interface QueueReceiptPolicy {
  /** Receipt TTL for events received at `receivedAt`. */
  ttlMsAt: (receivedAt: string) => number
}

/**
 * How long a Queue source's dedupe receipts must last, from the live retention
 * read once per sync. Receipts never end before a redelivery is possible,
 * however Cloudflare treats messages queued before a retention change:
 *
 * - Retention went up: live receipts shorter than the new retention are
 *   extended, in case already-queued messages now live longer.
 * - Retention went down: messages queued under the longer retention can be
 *   redelivered until the newest receipt from that period expires, so new
 *   receipts never expire before it. Receipts written by the fallback (the
 *   maximum, because a read failed) set no such floor.
 *
 * A failed or unusable read falls back to the maximum retention.
 */
async function loadQueueReceiptPolicy(
  db: DatabaseClient,
  sourceId: string,
  readRetentionSeconds: () => Promise<number | null>,
  warn: (fields: Record<string, unknown>, message: string) => void,
): Promise<QueueReceiptPolicy> {
  let liveTtlMs: number | null = null
  try {
    const seconds = await readRetentionSeconds()
    if (seconds === null) {
      warn({}, 'Cloudflare reported no usable Queue retention; keeping dedupe receipts for the maximum retention')
    } else {
      liveTtlMs = seconds * 1_000 + CLOUDFLARE_QUEUE_RECEIPT_REPLAY_MARGIN_MS
    }
  } catch (error) {
    // Queue client errors are secret-free; anything else is not repeated.
    warn(
      error instanceof CloudflareQueueApiError ? { status: error.status, error: error.message } : { error: 'unexpected error' },
      'Could not read Cloudflare Queue retention; keeping dedupe receipts for the maximum retention',
    )
  }
  if (liveTtlMs === null) return { ttlMsAt: () => CLOUDFLARE_QUEUE_RECEIPT_TTL_MS }
  const ttlMs = liveTtlMs

  const now = new Date().toISOString()
  const alive = and(eq(trafficEventReceipts.sourceId, sourceId), gt(trafficEventReceipts.expiresAt, now))
  const lifetimeMs = sql<number>`(julianday(${trafficEventReceipts.expiresAt}) - julianday(${trafficEventReceipts.receivedAt})) * ${DAY_MS}`
  const shortest = db.select({ ms: sql<number | null>`min(${lifetimeMs})` }).from(trafficEventReceipts).where(alive).get()?.ms ?? null
  if (shortest !== null && shortest < ttlMs - 1_000) {
    const extended = sql`strftime('%Y-%m-%dT%H:%M:%fZ', julianday(${trafficEventReceipts.receivedAt}) + ${ttlMs / DAY_MS})`
    db.update(trafficEventReceipts).set({ expiresAt: extended })
      .where(and(alive, lt(trafficEventReceipts.expiresAt, extended))).run()
  }
  const floorExpiry = db.select({ at: sql<string | null>`max(${trafficEventReceipts.expiresAt})` }).from(trafficEventReceipts)
    .where(and(alive, sql`${lifetimeMs} < ${CLOUDFLARE_QUEUE_RECEIPT_TTL_MS - 1_000}`)).get()?.at ?? null
  const floorMs = floorExpiry ? Date.parse(floorExpiry) : 0
  return { ttlMsAt: receivedAt => Math.max(ttlMs, floorMs - Date.parse(receivedAt)) }
}

/** Setup lines for a Worker that forwards page views: what it adds and what it costs. */
function cloudflarePageViewInstructions(forwardPageViews: boolean, deliveryMode: CloudflareTrafficDeliveryMode): string[] {
  if (!forwardPageViews) return []
  const lines = [
    'This Worker also forwards page views (document loads and form posts), so AI visitor journeys record later visits.',
    'Each page view becomes one Worker delivery: expect more Worker CPU and Canonry ingest volume on busy sites.',
  ]
  if (deliveryMode === CloudflareTrafficDeliveryModes['queue-pull']) {
    lines.push(
      'Each page view is one Queue message (3 Queue operations). Each sync drains for up to 4 minutes by default; if doctor reports more than 1,000 messages left after syncs, shorten the traffic-sync interval or raise CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS.',
    )
  }
  return lines
}

function parseDirectPushCloudflareSourceConfig(config: unknown) {
  const parsed = cloudflareTrafficSourceConfigSchema.safeParse(config)
  return parsed.success && parsed.data.deliveryMode === CloudflareTrafficDeliveryModes['direct-push']
    ? parsed.data
    : null
}

function parseQueuePullCloudflareSourceConfig(config: unknown) {
  const parsed = cloudflareTrafficSourceConfigSchema.safeParse(config)
  return parsed.success && parsed.data.deliveryMode === CloudflareTrafficDeliveryModes['queue-pull']
    ? parsed.data
    : null
}

function isDirectPushCloudflareDeliveryMode(value: unknown): value is 'direct-push' {
  return value === CloudflareTrafficDeliveryModes['direct-push']
}

interface AuthenticatedCloudflareIngest {
  bearerHash: string
  credential: CloudflareTrafficCredentialRecord
}

/** Authenticate the transport only. Project/source authorization follows separately. */
function authenticateCloudflareIngest(
  request: FastifyRequest,
  store: CloudflareTrafficCredentialStore | undefined,
): AuthenticatedCloudflareIngest | null {
  if (!store) return null
  const authHeader = request.headers.authorization
  const sourceIdHeader = request.headers['x-canonry-source-id']
  const timestampHeader = request.headers['x-canonry-timestamp']
  const signatureHeader = request.headers['x-canonry-signature']

  const bearerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : ''
  const sourceId = typeof sourceIdHeader === 'string' ? sourceIdHeader : ''
  const timestamp = typeof timestampHeader === 'string' ? timestampHeader : ''
  const signature = typeof signatureHeader === 'string' ? signatureHeader : ''
  if (!bearerToken || !sourceId || !timestamp || !signature) return null

  const credential = store.getConnectionBySourceId(sourceId)
  if (!credential || credential.deliveryMode !== 'direct-push') return null
  const bearerHash = sha256Hex(bearerToken)
  if (!timingSafeEqualHex(bearerHash, sha256Hex(credential.bearerToken))) return null
  if (!verifyRequestSignature({
    timestamp,
    signature,
    payload: request.body,
    secret: credential.hmacSecret,
  }).ok) return null

  return { bearerHash, credential }
}

function cloudflareIngestRateLimitKey(
  request: FastifyRequest,
  store: CloudflareTrafficCredentialStore | undefined,
  db: DatabaseClient,
): string {
  const authenticated = authenticateCloudflareIngest(request, store)
  const params = request.params as { name?: unknown }
  if (
    authenticated
    && typeof params.name === 'string'
    && authenticated.credential.projectName === params.name
  ) {
    const source = db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.id, authenticated.credential.sourceId))
      .get()
    if (
      source
      && source.sourceType === TrafficSourceTypes.cloudflare
      && source.status === TrafficSourceStatuses.connected
      && parseDirectPushCloudflareSourceConfig(source.configJson)
      && timingSafeEqualHex(authenticated.bearerHash, source.ingestTokenHash)
    ) {
      return `cloudflare-source:${authenticated.credential.sourceId}`
    }
  }
  return `cloudflare-invalid:${request.ip}`
}

function assertCloudflareIngestUrlIsPublicHttps(value: string): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw validationError('Cloudflare ingest URL must be a valid public HTTPS URL')
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  const octets = ipv4?.slice(1).map(Number)
  const privateIpv4 = octets !== undefined && (
    octets.some((part) => part > 255)
    || octets[0] === 0
    || octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 169 && octets[1] === 254)
    || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31)
    || (octets[0] === 192 && octets[1] === 168)
  )
  const privateIpv6 = hostname.includes(':') && (
    hostname === '::1'
    || hostname.startsWith('fc')
    || hostname.startsWith('fd')
    || hostname.startsWith('fe8')
    || hostname.startsWith('fe9')
    || hostname.startsWith('fea')
    || hostname.startsWith('feb')
  )
  const privateHostname = hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || privateIpv6
    || privateIpv4

  if (
    url.protocol !== 'https:'
    || privateHostname
    || url.username.length > 0
    || url.password.length > 0
    || url.search.length > 0
    || url.hash.length > 0
  ) {
    throw validationError(
      'Cloudflare ingest URL must be a credential-free public HTTPS URL without a query or fragment and reachable from the public Cloudflare edge; configure publicUrl to a public origin',
    )
  }
}

function normalizeDnsHostname(value: string): string | null {
  const normalized = value.trim().toLowerCase().replace(/\.+$/, '')
  if (
    normalized.length === 0
    || normalized.length > 253
    || normalized.includes('*')
    || !normalized.includes('.')
  ) return null
  const valid = normalized.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
  )
  return valid ? normalized : null
}

/** Resolve the exact hostname that the generated `host/*` Worker route owns. */
function resolveCloudflareWorkerRouteHost(value: string): string {
  const trimmed = value.trim()
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  if (hasScheme && !/^https?:\/\//i.test(trimmed)) {
    throw validationError('Project canonicalDomain must use an HTTP or HTTPS URL')
  }

  let url: URL
  try {
    url = new URL(hasScheme ? trimmed : `https://${trimmed}`)
  } catch {
    throw validationError('Project canonicalDomain must resolve to one exact public hostname')
  }

  if (
    url.username.length > 0
    || url.password.length > 0
    || (url.pathname !== '' && url.pathname !== '/')
    || url.search.length > 0
    || url.hash.length > 0
    || url.port.length > 0
  ) {
    throw validationError(
      'Project canonicalDomain must be a bare hostname or root HTTP(S) URL without credentials, a non-default port, path, query, or fragment',
    )
  }

  const hostname = normalizeDnsHostname(url.hostname)
  if (!hostname || isIP(hostname) !== 0) {
    throw validationError('Project canonicalDomain must resolve to one exact public hostname without wildcards')
  }
  return hostname
}

function normalizeCloudflareEventHost(value: string | null): string | null {
  if (!value || /[/:@?#*]/.test(value)) return null
  return normalizeDnsHostname(value)
}

// A Queue pull can span Worker versions. Keep the batch capability on the
// exact event that wins its receipt, even when two batches repeat an ID.
function normalizeWorkerBatches(batches: readonly CloudflareWorkerIngestRequest[]) {
  const events: NormalizedTrafficRequest[] = []
  const webBotAuthReports = new Set<NormalizedTrafficRequest>()
  for (const batch of batches) {
    const supported = workerReportsWebBotAuth(batch.workerVersion)
    for (const event of batch.events) {
      const normalized = normalizeCloudflareWorkerEvent(event)
      if (!normalized) continue
      events.push(normalized)
      if (supported) webBotAuthReports.add(normalized)
    }
  }
  return { events, webBotAuthReports }
}

function assertCloudflareIngestUrlOutsideWorkerRoute(
  ingestUrl: string,
  workerRouteHost: string,
): void {
  const ingestHost = normalizeDnsHostname(new URL(ingestUrl).hostname)
  if (ingestHost && ingestHost === workerRouteHost) {
    throw validationError(
      'Cloudflare ingest URL hostname must be outside the generated Worker route hostname to prevent recursive ingestion',
    )
  }
}

function emptyTrafficSeriesPoint(bucket: string): TrafficSeriesPoint {
  return { bucket, crawlerHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, crawlerContentHits: 0, measured: true }
}

/**
 * Characters of an ISO instant that name its series bucket: `YYYY-MM` for a
 * month, `YYYY-MM-DD` for a day; an hour bucket is `ts_hour` itself.
 */
const SERIES_BUCKET_LENGTH: Record<TrafficSeriesGranularity, number | null> = {
  [TrafficSeriesGranularities.hour]: null,
  [TrafficSeriesGranularities.day]: 10,
  [TrafficSeriesGranularities.month]: 7,
}

function seriesBucketSql(tsHour: SQLiteColumn, granularity: TrafficSeriesGranularity): SQLiteColumn | SQL<string> {
  const length = SERIES_BUCKET_LENGTH[granularity]
  return length === null ? tsHour : sql<string>`substr(${tsHour}, 1, ${sql.raw(String(length))})`
}

/** The bucket an ISO instant falls in, in the same form `seriesBucketSql` returns. */
function seriesBucketOf(iso: string, granularity: TrafficSeriesGranularity): string {
  const length = SERIES_BUCKET_LENGTH[granularity]
  return length === null ? iso.slice(0, 13) : iso.slice(0, length)
}

/** Epoch ms where a bucket starts, and where the next one does. */
function seriesBucketStartMs(bucket: string, granularity: TrafficSeriesGranularity): number {
  if (granularity === TrafficSeriesGranularities.month) return Date.parse(`${bucket}-01T00:00:00.000Z`)
  if (granularity === TrafficSeriesGranularities.day) return Date.parse(`${bucket}T00:00:00.000Z`)
  // An hour bucket is `ts_hour`, a full instant; `seriesBucketOf` gives its first 13 characters.
  return Date.parse(bucket.length === 13 ? `${bucket}:00:00.000Z` : bucket)
}

function nextSeriesBucketStartMs(startMs: number, granularity: TrafficSeriesGranularity): number {
  if (granularity === TrafficSeriesGranularities.month) {
    const start = new Date(startMs)
    return Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)
  }
  return startMs + (granularity === TrafficSeriesGranularities.day ? 86_400_000 : 3_600_000)
}

function completeTrafficSeries(
  windowStart: Date,
  windowEnd: Date,
  granularity: TrafficSeriesGranularity,
  pointsByBucket: ReadonlyMap<string, TrafficSeriesPoint>,
): TrafficSeriesPoint[] {
  const firstBucket = seriesBucketOf(windowStart.toISOString(), granularity)
  const lastBucketStartMs = seriesBucketStartMs(seriesBucketOf(windowEnd.toISOString(), granularity), granularity)
  const points: TrafficSeriesPoint[] = []
  for (
    let ms = seriesBucketStartMs(firstBucket, granularity);
    ms <= lastBucketStartMs;
    ms = nextSeriesBucketStartMs(ms, granularity)
  ) {
    const iso = new Date(ms).toISOString()
    const bucket = granularity === TrafficSeriesGranularities.hour ? iso : seriesBucketOf(iso, granularity)
    points.push(pointsByBucket.get(bucket) ?? emptyTrafficSeriesPoint(bucket))
  }
  return points
}

function trafficSeriesPoint(
  pointsByBucket: Map<string, TrafficSeriesPoint>,
  bucket: string,
): TrafficSeriesPoint {
  const existing = pointsByBucket.get(bucket)
  if (existing) return existing
  const created = emptyTrafficSeriesPoint(bucket)
  pointsByBucket.set(bucket, created)
  return created
}

type VerificationEventKey = Pick<
  TrafficCrawlerEventEntry,
  'sourceId' | 'tsHour' | 'botId' | 'verificationStatus' | 'pathNormalized' | 'status' | 'hits'
>

type VerificationManifestUsage = NonNullable<
  TrafficCrawlerEventEntry['verificationManifests']
>[number]

type VerificationManifestRow = Pick<
  TrafficCrawlerEventEntry,
  'sourceId' | 'tsHour' | 'botId' | 'verificationStatus' | 'pathNormalized' | 'status'
> & VerificationManifestUsage

type VerificationProvenance = {
  verificationManifests: VerificationManifestUsage[]
  verificationUnattributedHits: number
}

function verificationEventKey(row: Omit<VerificationEventKey, 'hits'>): string {
  return JSON.stringify([
    row.sourceId,
    row.tsHour,
    row.botId,
    row.verificationStatus,
    row.pathNormalized,
    row.status,
  ])
}

function verificationSelectedRowsJson(
  projectId: string,
  rows: readonly VerificationEventKey[],
): string {
  return JSON.stringify(rows.map(row => [
    projectId,
    row.sourceId,
    row.tsHour,
    row.botId,
    row.verificationStatus,
    row.pathNormalized,
    row.status,
  ]))
}

/** Rows written before migration 250, or by an older version since, can carry their own copy. */
function withStoredManifest<T extends Pick<VerificationManifestRow, 'manifest'>>({ rowManifest, ...row }: T & { rowManifest: T['manifest'] }) {
  return { ...row, manifest: rowManifest ?? row.manifest }
}

function buildVerificationProvenance(
  events: readonly VerificationEventKey[],
  rows: readonly VerificationManifestRow[],
): Map<string, VerificationProvenance> {
  const manifestsByEvent = new Map<string, VerificationManifestUsage[]>()
  for (const row of rows) {
    const key = verificationEventKey(row)
    const manifests = manifestsByEvent.get(key)
    const usage = { manifestId: row.manifestId, manifest: row.manifest, hits: row.hits }
    if (manifests) manifests.push(usage)
    else manifestsByEvent.set(key, [usage])
  }

  const provenanceByEvent = new Map<string, VerificationProvenance>()
  for (const event of events) {
    const key = verificationEventKey(event)
    const verificationManifests = manifestsByEvent.get(key) ?? []
    verificationManifests.sort((a, b) => a.manifestId.localeCompare(b.manifestId))
    const attributedHits = verificationManifests.reduce((sum, manifest) => sum + manifest.hits, 0)
    provenanceByEvent.set(key, {
      verificationManifests,
      verificationUnattributedHits: Math.max(0, event.hits - attributedHits),
    })
  }
  return provenanceByEvent
}

function crawlerVerificationProvenance(
  db: DatabaseClient,
  projectId: string,
  events: readonly TrafficCrawlerEventEntry[],
): Map<string, VerificationProvenance> {
  if (events.length === 0) return new Map()
  const selectedRows = verificationSelectedRowsJson(projectId, events)
  const rows = db
    .select({
      sourceId: crawlerVerificationManifestsHourly.sourceId,
      tsHour: crawlerVerificationManifestsHourly.tsHour,
      botId: crawlerVerificationManifestsHourly.botId,
      verificationStatus: crawlerVerificationManifestsHourly.verificationStatus,
      pathNormalized: crawlerVerificationManifestsHourly.pathNormalized,
      status: crawlerVerificationManifestsHourly.status,
      manifestId: crawlerVerificationManifestsHourly.manifestId,
      manifest: trafficVerificationManifests.manifestJson,
      rowManifest: crawlerVerificationManifestsHourly.manifestJson,
      hits: crawlerVerificationManifestsHourly.hits,
    })
    .from(crawlerVerificationManifestsHourly)
    .leftJoin(trafficVerificationManifests, eq(trafficVerificationManifests.id, crawlerVerificationManifestsHourly.manifestId))
    .where(sql`(
      ${crawlerVerificationManifestsHourly.projectId},
      ${crawlerVerificationManifestsHourly.sourceId},
      ${crawlerVerificationManifestsHourly.tsHour},
      ${crawlerVerificationManifestsHourly.botId},
      ${crawlerVerificationManifestsHourly.verificationStatus},
      ${crawlerVerificationManifestsHourly.pathNormalized},
      ${crawlerVerificationManifestsHourly.status}
    ) IN (
      SELECT
        json_extract(value, '$[0]'),
        json_extract(value, '$[1]'),
        json_extract(value, '$[2]'),
        json_extract(value, '$[3]'),
        json_extract(value, '$[4]'),
        json_extract(value, '$[5]'),
        json_extract(value, '$[6]')
      FROM json_each(${selectedRows})
    )`)
    .orderBy(crawlerVerificationManifestsHourly.manifestId)
    .all()
  return buildVerificationProvenance(events, rows.map(withStoredManifest))
}

function aiUserFetchVerificationProvenance(
  db: DatabaseClient,
  projectId: string,
  events: readonly TrafficAiUserFetchEventEntry[],
): Map<string, VerificationProvenance> {
  if (events.length === 0) return new Map()
  const selectedRows = verificationSelectedRowsJson(projectId, events)
  const rows = db
    .select({
      sourceId: aiUserFetchVerificationManifestsHourly.sourceId,
      tsHour: aiUserFetchVerificationManifestsHourly.tsHour,
      botId: aiUserFetchVerificationManifestsHourly.botId,
      verificationStatus: aiUserFetchVerificationManifestsHourly.verificationStatus,
      pathNormalized: aiUserFetchVerificationManifestsHourly.pathNormalized,
      status: aiUserFetchVerificationManifestsHourly.status,
      manifestId: aiUserFetchVerificationManifestsHourly.manifestId,
      manifest: trafficVerificationManifests.manifestJson,
      rowManifest: aiUserFetchVerificationManifestsHourly.manifestJson,
      hits: aiUserFetchVerificationManifestsHourly.hits,
    })
    .from(aiUserFetchVerificationManifestsHourly)
    .leftJoin(trafficVerificationManifests, eq(trafficVerificationManifests.id, aiUserFetchVerificationManifestsHourly.manifestId))
    .where(sql`(
      ${aiUserFetchVerificationManifestsHourly.projectId},
      ${aiUserFetchVerificationManifestsHourly.sourceId},
      ${aiUserFetchVerificationManifestsHourly.tsHour},
      ${aiUserFetchVerificationManifestsHourly.botId},
      ${aiUserFetchVerificationManifestsHourly.verificationStatus},
      ${aiUserFetchVerificationManifestsHourly.pathNormalized},
      ${aiUserFetchVerificationManifestsHourly.status}
    ) IN (
      SELECT
        json_extract(value, '$[0]'),
        json_extract(value, '$[1]'),
        json_extract(value, '$[2]'),
        json_extract(value, '$[3]'),
        json_extract(value, '$[4]'),
        json_extract(value, '$[5]'),
        json_extract(value, '$[6]')
      FROM json_each(${selectedRows})
    )`)
    .orderBy(aiUserFetchVerificationManifestsHourly.manifestId)
    .all()
  return buildVerificationProvenance(events, rows.map(withStoredManifest))
}

/**
 * What to redact for a WordPress credential: the password itself (and each
 * word of it) plus the Basic auth value built from it, which a transport
 * error could quote instead.
 */
function wordpressRedactionValues(username: string, applicationPassword: string): string[] {
  return [
    ...credentialRedactionValues(applicationPassword),
    // WordPress accepts the password with or without its group spaces.
    applicationPassword.replace(/\s+/g, ''),
    Buffer.from(`${username.trim()}:${applicationPassword.trim()}`, 'utf8').toString('base64'),
  ]
}

function parseSourceConfig(row: typeof trafficSources.$inferSelect): Record<string, unknown> {
  return row.configJson
}

function rowToDto(row: typeof trafficSources.$inferSelect): TrafficSourceDto {
  return {
    id: row.id,
    projectId: row.projectId,
    sourceType: row.sourceType as TrafficSourceDto['sourceType'],
    displayName: row.displayName,
    status: row.status as TrafficSourceStatus,
    lastSyncedAt: trafficSourceReceivedAt(row),
    lastCursor: row.lastCursor ?? null,
    lastError: row.lastError ?? null,
    skippedThroughAt: row.skippedThroughAt ?? null,
    queueBacklogCount: row.queueBacklogCount ?? null,
    queueBacklogObservedAt: row.queueBacklogObservedAt ?? null,
    archivedAt: row.archivedAt ?? null,
    config: parseSourceConfig(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function defaultResolveAccessToken(record: CloudRunCredentialRecord): Promise<string> {
  if (record.authMode === TrafficSourceAuthModes['service-account']) {
    if (!record.clientEmail || !record.privateKey) {
      throw validationError('Service-account credentials missing client_email or private_key')
    }
    return getCloudLoggingAccessToken(record.clientEmail, record.privateKey)
  }
  throw validationError(
    'OAuth-mode Cloud Run sync is not yet supported in v1. Provide a service-account key file.',
  )
}

/**
 * Per-source-type pull function for a backfill window. Receives the
 * `[windowStart, windowEnd)` bounds and returns a flat list of
 * `NormalizedTrafficRequest` for the entire window. Each adapter handles
 * its own pagination internally (Cloud Run via nextPageToken, WordPress
 * via opaque cursor against `since`/`until` on the plugin endpoint).
 *
 * Returning the events directly keeps the shared rollup-write path source-
 * agnostic and bounds error attribution: anything thrown here surfaces as
 * a "pull failed" run failure with the adapter-specific prefix from the
 * route's closure.
 */
/**
 * Pulls the backfill window. `signal` aborts once the source is reset,
 * reconnected or deactivated, because the commit would be refused; a pull
 * that loops checks it between provider calls.
 */
type BackfillPullFn = (signal: AbortSignal) => Promise<NormalizedTrafficRequest[]>

type TrafficTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]

function hasConnectedTrafficSourceSibling(
  db: DatabaseClient | TrafficTransaction,
  projectId: string,
  sourceId: string,
): boolean {
  return db.select().from(trafficSources)
    .where(eq(trafficSources.projectId, projectId)).all()
    .some(row => row.id !== sourceId && row.status === TrafficSourceStatuses.connected)
}

function isAuthoritativeTrafficSource(
  db: DatabaseClient | TrafficTransaction,
  source: typeof trafficSources.$inferSelect,
): boolean {
  return (source.status === TrafficSourceStatuses.connected
      || source.status === TrafficSourceStatuses.error)
    && !hasConnectedTrafficSourceSibling(db, source.projectId, source.id)
}

/**
 * The other source that records the project's traffic: a connected one, or
 * else one in `error`, which still holds the authority until another source is
 * connected and resumes when a sync succeeds.
 */
function recordingTrafficSourceSibling(
  db: DatabaseClient | TrafficTransaction,
  projectId: string,
  sourceId: string,
): typeof trafficSources.$inferSelect | undefined {
  const siblings = db.select().from(trafficSources)
    .where(eq(trafficSources.projectId, projectId)).all()
    .filter(row => row.id !== sourceId)
  return siblings.find(row => row.status === TrafficSourceStatuses.connected)
    ?? siblings.find(row => row.status === TrafficSourceStatuses.error)
}

function trafficConnectStatus(
  tx: TrafficTransaction,
  projectId: string,
  existingSource: typeof trafficSources.$inferSelect | undefined,
): TrafficSourceStatus {
  return existingSource?.status === TrafficSourceStatuses.paused
    || hasConnectedTrafficSourceSibling(tx, projectId, existingSource?.id ?? '')
    ? TrafficSourceStatuses.paused
    : TrafficSourceStatuses.connected
}

/**
 * The source's private path prefixes. A stored list that does not read stops
 * the caller, before a run starts, rather than storing the detail.
 */
function sourcePrivatePaths(source: typeof trafficSources.$inferSelect): string[] {
  const parsed = trafficPrivatePathsSchema.safeParse(source.configJson.privatePaths ?? [])
  if (!parsed.success) {
    throw validationError('The stored private paths of this Vercel source cannot be read. Reconnect it and name them again.')
  }
  return normalizePrivatePaths(parsed.data)
}

/**
 * A backfill's source is unchanged when the backfill still holds the source
 * lease and the source generation is the one it started from. Holding the
 * lease keeps scheduled syncs from moving the watermark during the pull, so
 * a moved watermark now means an operator reset or a reconnect, never a
 * routine sync.
 */
function isSameBackfillSource(
  current: typeof trafficSources.$inferSelect,
  started: typeof trafficSources.$inferSelect,
  leaseOwner: string,
): boolean {
  return current.syncLeaseOwner === leaseOwner && isSameTrafficSourceGeneration(current, started)
}

function isSameTrafficSourceGeneration(
  current: typeof trafficSources.$inferSelect,
  started: typeof trafficSources.$inferSelect,
): boolean {
  return isDeepStrictEqual(current.configJson, started.configJson)
    && current.updatedAt === started.updatedAt
    && current.lastSyncedAt === started.lastSyncedAt
    && current.lastCursor === started.lastCursor
    && current.wordpressPendingUntil === started.wordpressPendingUntil
}

/**
 * Cursor and watermark state belongs to one WordPress REST endpoint, not to a
 * project in the abstract. Normalize only presentation differences that leave
 * the endpoint unchanged, such as a trailing slash or host casing, so a real
 * cutover starts with a fresh bounded drain.
 */
function wordpressBaseUrlIdentity(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  try {
    const url = new URL(value)
    url.hash = ''
    url.search = ''
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    return url.toString()
  } catch {
    return undefined
  }
}

function bindTrafficSyncSchedule(
  tx: TrafficTransaction,
  projectId: string,
  sourceId: string,
  now: string,
  createIfMissing = true,
): { changed: boolean; created: boolean } {
  const schedule = tx.select().from(schedules).where(and(
    eq(schedules.projectId, projectId),
    eq(schedules.kind, SchedulableRunKinds['traffic-sync']),
  )).get()
  if (schedule) {
    if (schedule.sourceId === sourceId) return { changed: false, created: false }
    tx.update(schedules).set({ sourceId, updatedAt: nextScheduleUpdatedAt(schedule.updatedAt, Date.parse(now)) })
      .where(eq(schedules.id, schedule.id)).run()
    return { changed: true, created: false }
  }
  if (!createIfMissing) return { changed: false, created: false }
  tx.insert(schedules).values({
    id: crypto.randomUUID(),
    projectId,
    kind: SchedulableRunKinds['traffic-sync'],
    cronExpr: TRAFFIC_SYNC_CRON,
    preset: null,
    timezone: 'UTC',
    enabled: true,
    enabledAt: now,
    providers: [],
    sourceId,
    createdAt: now,
    updatedAt: now,
  }).run()
  return { changed: true, created: true }
}

class VercelRetentionClampError extends Error {
  constructor(requestedStartMs: number, effectiveStartMs: number) {
    super(
      `Vercel request-logs retention starts at ${new Date(effectiveStartMs).toISOString()}, `
        + `after requested start ${new Date(requestedStartMs).toISOString()}; refusing to advance `
        + 'because historical traffic would be skipped',
    )
    this.name = 'VercelRetentionClampError'
  }
}

function vercelRetentionClampError(
  requestedStartMs: number,
  effectiveStartMs: number,
): VercelRetentionClampError {
  return new VercelRetentionClampError(requestedStartMs, effectiveStartMs)
}

interface RunBackfillTaskOptions {
  app: FastifyInstance
  runId: string
  /** The source lease the route claimed for this backfill; the task renews and releases it. */
  leaseOwner: string
  /** Lease renewal and source re-check interval. */
  leaseRenewMs: number
  project: { id: string; name: string }
  sourceRow: typeof trafficSources.$inferSelect
  windowStart: Date
  windowEnd: Date
  /**
   * Adapter-supplied window pull. Closure encloses the per-source-type
   * credentials, page-size budget, and pagination. See `BackfillPullFn`.
   */
  pullForBackfill: BackfillPullFn
  /**
   * Prefix for the user-visible failure message when `pullForBackfill`
   * throws. Cloud Run and Vercel use adapter-specific prefixes, keeping the
   * run-failure surface attributable without coupling the task itself to a
   * source type.
   */
  pullErrorPrefix: string
  /** Credential values to take out of a pull failure before it is stored. */
  pullSecrets?: readonly string[]
  /** See `TrafficRoutesOptions.journeyKeySecret`. */
  journeyKeySecret?: string
}

async function runBackfillTask(options: RunBackfillTaskOptions): Promise<void> {
  const { app, sourceRow, leaseOwner } = options
  const stopped = new AbortController()
  const releaseLease = () => {
    try {
      releaseTrafficSyncLease({ db: app.db, sourceId: sourceRow.id, owner: leaseOwner, now: new Date().toISOString() })
    } catch {
      // The lease expires on its own if this cleanup cannot run.
    }
  }
  // Keep the source lease for the whole run, however long the pull takes, so
  // scheduled syncs skip instead of committing into the replaced window. Each
  // renewal first re-checks the source: once a reset, reconnect or
  // deactivation changed it, the commit would be refused, so the backfill
  // stops holding the source and stops pulling instead of blocking syncs.
  const renewLease = setInterval(() => {
    try {
      const latest = app.db.select().from(trafficSources).where(eq(trafficSources.id, sourceRow.id)).get()
      if (!latest || !isAuthoritativeTrafficSource(app.db, latest) || !isSameTrafficSourceGeneration(latest, sourceRow)) {
        clearInterval(renewLease)
        stopped.abort()
        releaseLease()
        return
      }
      tryClaimTrafficSyncLease({
        db: app.db, sourceId: sourceRow.id, owner: leaseOwner,
        now: new Date().toISOString(), ttlMs: TRAFFIC_BACKFILL_LEASE_TTL_MS,
      })
    } catch {
      // A missed renewal is caught at commit: the owner check refuses to write.
    }
  }, options.leaseRenewMs)
  renewLease.unref?.()
  try {
    await runBackfillTaskHoldingLease(options, stopped.signal)
  } finally {
    clearInterval(renewLease)
    releaseLease()
  }
}

async function runBackfillTaskHoldingLease(options: RunBackfillTaskOptions, signal: AbortSignal): Promise<void> {
  const {
    app,
    runId,
    project,
    sourceRow,
    windowStart,
    windowEnd,
    journeyKeySecret,
    pullForBackfill,
    pullErrorPrefix,
    leaseOwner,
  } = options
  const backfillStartedAt = Date.now()
  // Reported after the request that started it, so who asked is read now, before the first await.
  const target = { feature: 'server_traffic', operation: 'backfill', attribution: currentOutcomeAttribution() } as const
  const reportBackfill = (outcome: FeatureOutcome) => reportFeatureOutcome(app, target, {
    ...outcome, durationBucket: bucketDuration(Date.now() - backfillStartedAt),
  })

  const markFailed = (msg: string, preserveSourceState = false) => {
    const failedAt = new Date().toISOString()
    try {
      app.db.transaction((tx) => {
        tx
          .update(runs)
          .set({ status: RunStatuses.failed, error: msg, finishedAt: failedAt })
          .where(eq(runs.id, runId))
          .run()
        const latestSource = tx.select().from(trafficSources)
          .where(eq(trafficSources.id, sourceRow.id)).get()
        if (!preserveSourceState
          && latestSource
          && isAuthoritativeTrafficSource(tx, latestSource)
          && isSameBackfillSource(latestSource, sourceRow, leaseOwner)) {
          tx
            .update(trafficSources)
            .set({ status: TrafficSourceStatuses.error, lastError: msg, updatedAt: failedAt })
            .where(eq(trafficSources.id, sourceRow.id))
            .run()
        }
      })
    } catch {
      // Last-ditch — if even the failure-recording transaction throws, we
      // can't surface it anywhere without crashing the process. The run row
      // will stay 'running' until the next sync overwrites it.
    }
  }

  // The plugin's retained event feed never proves it covers an entire replace
  // window. Do not let a background task delete old rollups and refill only a
  // newer retained tail. A dedicated repair workflow must establish coverage
  // and record any unrecoverable span before it can replace WordPress data.
  if (sourceRow.sourceType === TrafficSourceTypes.wordpress) {
    markFailed(`Generic WordPress replace backfill is unavailable because retained coverage is unproven. Record a span that cannot be recovered with \`canonry traffic declare-gap ${shellQuote(project.name)} --source ${sourceRow.id}\`.`)
    reportBackfill({ status: OutcomeStatuses.failed, reasonCode: OutcomeReasonCodes.UNSUPPORTED })
    return
  }

  let allEvents: NormalizedTrafficRequest[]
  try {
    // Requests a log import already covers stay the import's, so a backfill
    // over imported hours counts them once.
    const delivered = withoutRequestsLogImportsCovered(app.db, project.id, await pullForBackfill(signal))
    allEvents = delivered.kept
    logLogImportCoveredEvents(app.log, { sourceId: sourceRow.id, runId, events: delivered.left })
  } catch (e) {
    if (signal.aborted) {
      // Stopped because the source changed under it; leave the source as the reset or reconnect set it.
      markFailed('Backfill stopped: the traffic source was reset, reconnected or deactivated while it ran', true)
      reportBackfill({ status: OutcomeStatuses.failed, reasonCode: OutcomeReasonCodes.NOT_CONNECTED })
      return
    }
    // A Vercel retention miss is a rejected optional historical recovery, not
    // a problem with the already-connected source. The failed run records the
    // exact range, while the existing source state is left intact so its
    // regular forward sync remains healthy.
    markFailed(
      `${pullErrorPrefix}: ${redactKnownSecrets(describeError(e), options.pullSecrets ?? [])}`,
      e instanceof VercelRetentionClampError,
    )
    reportBackfill(failedOutcome(e, e instanceof VercelRetentionClampError ? OutcomeReasonCodes.NO_DATA : undefined))
    return
  }

  // Empty pull — could be a misconfigured serviceName / WP plugin not
  // serving the window, transient upstream glitch, or a genuinely quiet
  // site. Treat as a no-op: skip the destructive replace below so existing
  // rollup data isn't silently wiped, and just close out the run row.
  if (allEvents.length === 0) {
    const finishedAt = new Date().toISOString()
    let emptyOutcome: FeatureOutcome
    try {
      const completed = app.db.transaction((tx) => {
        const latestSource = tx.select().from(trafficSources)
          .where(eq(trafficSources.id, sourceRow.id)).get()
        const stillAuthoritative = latestSource
          && isAuthoritativeTrafficSource(tx, latestSource)
          && isSameBackfillSource(latestSource, sourceRow, leaseOwner)
        if (stillAuthoritative) {
          enforceRawEventSampleRetention(tx, sourceRow.id, finishedAt)
        }
        tx.update(runs).set(stillAuthoritative
          ? { status: RunStatuses.completed, finishedAt }
          : {
              status: RunStatuses.failed,
              error: 'Traffic source was deactivated or reconfigured during backfill',
              finishedAt,
            })
          .where(eq(runs.id, runId)).run()
        return Boolean(stillAuthoritative)
      })
      emptyOutcome = completed
        ? { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA }
        : { status: OutcomeStatuses.failed, reasonCode: OutcomeReasonCodes.NOT_CONNECTED }
    } catch (e) {
      // swallow — same last-ditch behavior as markFailed
      emptyOutcome = failedOutcome(e)
    }
    reportBackfill(emptyOutcome)
    return
  }

  // Read now, stored with the rollups below. An older window never replaces a newer one.
  const bursts = planScannerBursts(app.db, { projectId: project.id, sourceId: sourceRow.id, events: allEvents, secret: journeyKeySecret })
  const finishedAt = new Date().toISOString()
  const windowStartIso = windowStart.toISOString()
  const windowEndIso = windowEnd.toISOString()

  // Reseed the cross-sync dedup ring with the most-recent IDs from the
  // backfill so subsequent incremental syncs continue to dedupe at the
  // boundary. lastSyncedAt advances to max(current, backfillEnd) — never
  // backwards, so a backfill never undoes incremental progress that ran
  // ahead of it. Self-traffic is dropped at rollup, so its IDs never need
  // cross-sync deduping — keep them out of the bounded ring.
  const newSorted = allEvents
    .filter((e) => !isSelfTraffic(e))
    .sort((a, b) => (a.observedAt < b.observedAt ? 1 : a.observedAt > b.observedAt ? -1 : 0))
    .map((e) => e.eventId)
  const newRingBuffer = newSorted.slice(0, MAX_TRACKED_EVENT_IDS)
  const currentLastSyncedMs = sourceRow.lastSyncedAt
    ? new Date(sourceRow.lastSyncedAt).getTime()
    : Number.NEGATIVE_INFINITY
  // Advance to windowEnd (the pull's upper bound), not finishedAt — see the
  // sync-route comment for why. Backfill never moves the cursor backwards.
  const nextLastSyncedAt = Math.max(currentLastSyncedMs, windowEnd.getTime()) === windowEnd.getTime()
    ? windowEndIso
    : sourceRow.lastSyncedAt!

  try {
    const commitOutcome = app.db.transaction((tx) => {
      const latestSource = tx.select().from(trafficSources)
        .where(eq(trafficSources.id, sourceRow.id)).get()
      if (latestSource?.sourceType === TrafficSourceTypes.wordpress) {
        tx.update(runs).set({
          status: RunStatuses.failed,
          error: 'Generic WordPress replace backfill is unavailable because retained coverage is unproven.',
          finishedAt,
        }).where(eq(runs.id, runId)).run()
        return 'wordpress-backfill-unsupported' as const
      }
      if (!latestSource
        || !isAuthoritativeTrafficSource(tx, latestSource)
        || !isSameBackfillSource(latestSource, sourceRow, leaseOwner)) {
        tx.update(runs).set({
          status: RunStatuses.failed,
          error: 'Traffic source was deactivated or reconfigured during backfill',
          finishedAt,
        }).where(eq(runs.id, runId)).run()
        return 'source-inactive' as const
      }

      clearReferralArrivals(tx, sourceRow.id, windowStartIso, windowEndIso, finishedAt)
      const referralArrivals = planAiReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, events: allEvents, secret: journeyKeySecret })
      const socialArrivals = planSocialReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, events: allEvents, secret: journeyKeySecret })
      const report = buildTrafficProbeReport(allEvents, {
        sampleLimit: BACKFILL_SAMPLE_LIMIT,
        scannerBurstEventIds: bursts.eventIds,
        aiReferralFollowOnEventIds: referralArrivals.followOnEventIds,
        socialReferralFollowOns: socialArrivals.platforms,
      })
      // Self-traffic exclusion is never silent. The backfill response already
      // returned, so the log is the surfacing channel here.
      if (report.totals.selfTrafficExcluded > 0) {
        app.log.info(
          { sourceId: sourceRow.id, selfTrafficExcluded: report.totals.selfTrafficExcluded },
          'Backfill dropped Canonry self-traffic before rollup',
        )
      }

      const rawSampleCutoff = enforceRawEventSampleRetention(
        tx,
        sourceRow.id,
        finishedAt,
      )

      // Replace mode: clear the rollup window first, then ingest fresh.
      // Boundaries are inclusive on both ends; windowStart is hour-floored
      // upstream so the boundary hour gets cleanly deleted and reinserted.
      tx
        .delete(crawlerEventsHourly)
        .where(
          and(
            eq(crawlerEventsHourly.sourceId, sourceRow.id),
            gte(crawlerEventsHourly.tsHour, windowStartIso),
            lte(crawlerEventsHourly.tsHour, windowEndIso),
          ),
        )
        .run()
      tx
        .delete(aiUserFetchEventsHourly)
        .where(
          and(
            eq(aiUserFetchEventsHourly.sourceId, sourceRow.id),
            gte(aiUserFetchEventsHourly.tsHour, windowStartIso),
            lte(aiUserFetchEventsHourly.tsHour, windowEndIso),
          ),
        )
        .run()
      clearLikelyFakeAgentHits(tx, { sourceId: sourceRow.id, windowStart: windowStartIso, windowEnd: windowEndIso })
      tx
        .delete(aiReferralEventsHourly)
        .where(
          and(
            eq(aiReferralEventsHourly.sourceId, sourceRow.id),
            gte(aiReferralEventsHourly.tsHour, windowStartIso),
            lte(aiReferralEventsHourly.tsHour, windowEndIso),
          ),
        )
        .run()
      tx
        .delete(socialReferralEventsHourly)
        .where(
          and(
            eq(socialReferralEventsHourly.sourceId, sourceRow.id),
            gte(socialReferralEventsHourly.tsHour, windowStartIso),
            lte(socialReferralEventsHourly.tsHour, windowEndIso),
          ),
        )
        .run()
      tx
        .delete(rawEventSamples)
        .where(
          and(
            eq(rawEventSamples.sourceId, sourceRow.id),
            gte(rawEventSamples.ts, windowStartIso),
            lte(rawEventSamples.ts, windowEndIso),
          ),
        )
        .run()
      tx
        .delete(unrecognizedAgentEventsHourly)
        .where(
          and(
            eq(unrecognizedAgentEventsHourly.sourceId, sourceRow.id),
            gte(unrecognizedAgentEventsHourly.tsHour, windowStartIso),
            lte(unrecognizedAgentEventsHourly.tsHour, windowEndIso),
          ),
        )
        .run()

      for (const bucket of report.crawlerEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(crawlerEventsHourly)
          .values({
            projectId: project.id,
            sourceId: sourceRow.id,
            tsHour: bucket.tsHour,
            botId: bucket.botId,
            operator: bucket.operator,
            verificationStatus: bucket.verificationStatus,
            pathNormalized: bucket.pathNormalized,
            status,
            hits: bucket.hits,
            sampledUserAgent: bucket.sampledUserAgent,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          })
          .onConflictDoUpdate({
            target: [
              crawlerEventsHourly.projectId,
              crawlerEventsHourly.sourceId,
              crawlerEventsHourly.tsHour,
              crawlerEventsHourly.botId,
              crawlerEventsHourly.verificationStatus,
              crawlerEventsHourly.pathNormalized,
              crawlerEventsHourly.status,
            ],
            set: {
              hits: sql`${crawlerEventsHourly.hits} + ${bucket.hits}`,
              sampledUserAgent: bucket.sampledUserAgent,
              updatedAt: finishedAt,
            },
          })
          .run()
        // Nothing was consulted for this bucket, so there is no provenance to
        // record. A sentinel row would count these hits as ATTRIBUTED and drive
        // verificationUnattributedHits to 0; the ABSENCE of a sidecar row is what
        // makes a read report them as unattributed.
        if (bucket.verificationManifest) {
          saveVerificationManifest(tx, bucket.verificationManifest)
          tx
            .insert(crawlerVerificationManifestsHourly)
            .values({
              projectId: project.id,
              sourceId: sourceRow.id,
              tsHour: bucket.tsHour,
              botId: bucket.botId,
              verificationStatus: bucket.verificationStatus,
              pathNormalized: bucket.pathNormalized,
              status,
              manifestId: bucket.verificationManifest.id,
              hits: bucket.hits,
              createdAt: finishedAt,
              updatedAt: finishedAt,
            })
            .onConflictDoUpdate({
              target: [
                crawlerVerificationManifestsHourly.projectId,
                crawlerVerificationManifestsHourly.sourceId,
                crawlerVerificationManifestsHourly.tsHour,
                crawlerVerificationManifestsHourly.botId,
                crawlerVerificationManifestsHourly.verificationStatus,
                crawlerVerificationManifestsHourly.pathNormalized,
                crawlerVerificationManifestsHourly.status,
                crawlerVerificationManifestsHourly.manifestId,
              ],
              set: {
                hits: sql`${crawlerVerificationManifestsHourly.hits} + ${bucket.hits}`,
                updatedAt: finishedAt,
              },
            })
            .run()
        }
      }

      for (const bucket of report.aiUserFetchEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(aiUserFetchEventsHourly)
          .values({
            projectId: project.id,
            sourceId: sourceRow.id,
            tsHour: bucket.tsHour,
            botId: bucket.botId,
            operator: bucket.operator,
            verificationStatus: bucket.verificationStatus,
            pathNormalized: bucket.pathNormalized,
            status,
            hits: bucket.hits,
            sampledUserAgent: bucket.sampledUserAgent,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          })
          .onConflictDoUpdate({
            target: [
              aiUserFetchEventsHourly.projectId,
              aiUserFetchEventsHourly.sourceId,
              aiUserFetchEventsHourly.tsHour,
              aiUserFetchEventsHourly.botId,
              aiUserFetchEventsHourly.verificationStatus,
              aiUserFetchEventsHourly.pathNormalized,
              aiUserFetchEventsHourly.status,
            ],
            set: {
              hits: sql`${aiUserFetchEventsHourly.hits} + ${bucket.hits}`,
              sampledUserAgent: bucket.sampledUserAgent,
              updatedAt: finishedAt,
            },
          })
          .run()
        // Nothing was consulted for this bucket, so there is no provenance to
        // record. A sentinel row would count these hits as ATTRIBUTED and drive
        // verificationUnattributedHits to 0; the ABSENCE of a sidecar row is what
        // makes a read report them as unattributed.
        if (bucket.verificationManifest) {
          saveVerificationManifest(tx, bucket.verificationManifest)
          tx
            .insert(aiUserFetchVerificationManifestsHourly)
            .values({
              projectId: project.id,
              sourceId: sourceRow.id,
              tsHour: bucket.tsHour,
              botId: bucket.botId,
              verificationStatus: bucket.verificationStatus,
              pathNormalized: bucket.pathNormalized,
              status,
              manifestId: bucket.verificationManifest.id,
              hits: bucket.hits,
              createdAt: finishedAt,
              updatedAt: finishedAt,
            })
            .onConflictDoUpdate({
              target: [
                aiUserFetchVerificationManifestsHourly.projectId,
                aiUserFetchVerificationManifestsHourly.sourceId,
                aiUserFetchVerificationManifestsHourly.tsHour,
                aiUserFetchVerificationManifestsHourly.botId,
                aiUserFetchVerificationManifestsHourly.verificationStatus,
                aiUserFetchVerificationManifestsHourly.pathNormalized,
                aiUserFetchVerificationManifestsHourly.status,
                aiUserFetchVerificationManifestsHourly.manifestId,
              ],
              set: {
                hits: sql`${aiUserFetchVerificationManifestsHourly.hits} + ${bucket.hits}`,
                updatedAt: finishedAt,
              },
            })
            .run()
        }
      }
      addLikelyFakeAgentHits(tx, { projectId: project.id, sourceId: sourceRow.id, buckets: report.aiUserFetchLikelyFakeHourly, now: finishedAt })

      for (const bucket of report.aiReferralEventsHourly) {
        tx
          .insert(aiReferralEventsHourly)
          .values({
            projectId: project.id,
            sourceId: sourceRow.id,
            tsHour: bucket.tsHour,
            product: bucket.product,
            operator: bucket.operator,
            sourceDomain: bucket.sourceDomain,
            evidenceType: bucket.evidenceType,
            landingPathNormalized: bucket.landingPathNormalized,
            status: bucket.status ?? 0,
            sessionsOrHits: bucket.hits,
            paidSessionsOrHits: bucket.paidHits,
            organicSessionsOrHits: bucket.organicHits,
            usersEstimated: null,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          })
          .run()
      }

      recordSocialCoverage(tx, sourceRow.id, allEvents)
      writeSocialReferralBuckets(tx, { projectId: project.id, sourceId: sourceRow.id, buckets: report.socialReferralEventsHourly, now: finishedAt })

      writeUnrecognizedAgentBuckets(tx, { projectId: project.id, sourceId: sourceRow.id, buckets: report.unrecognizedAgentEventsHourly, now: finishedAt })

      for (const sample of report.samples) {
        const sampleTimestamp = retainedRawEventSampleTimestamp(sample.observedAt, rawSampleCutoff)
        if (!sampleTimestamp) continue
        const eventType = rawEventSampleEventType(sample)
        const refererHost = (() => {
          if (!sample.referer) return null
          try {
            return new URL(sample.referer).hostname
          } catch {
            return null
          }
        })()
        tx
          .insert(rawEventSamples)
          .values({
            id: crypto.randomUUID(),
            projectId: project.id,
            sourceId: sourceRow.id,
            ts: sampleTimestamp,
            eventType,
            ipHash: null,
            userAgent: sample.userAgent,
            pathNormalized: sample.pathNormalized,
            status: sample.status,
            refererHost,
            classifierDetailsJson: {
              crawler: sample.crawler,
              aiUserFetch: sample.aiUserFetch,
              aiReferral: sample.aiReferral,
            },
            createdAt: finishedAt,
          })
          .run()
      }

      // AI visitor journeys from the same requests. Idempotent per source event,
      // so a backfill over an already-synced window adds nothing twice.
      recordJourneyBatch(tx, { projectId: project.id, sourceId: sourceRow.id, events: allEvents, secret: journeyKeySecret, now: finishedAt }, {
        onError: () => { app.log.error({ sourceId: sourceRow.id }, 'AI visitor journey write failed during traffic backfill') },
        outerActive: () => app.db.$client.inTransaction,
      })
      saveScannerBursts(tx, { projectId: project.id, sourceId: sourceRow.id, windows: bursts.windows, now: finishedAt })
      saveAiReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, arrivals: referralArrivals.arrivals, now: finishedAt })
      saveSocialReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, arrivals: socialArrivals.arrivals, now: finishedAt })
      recordAgentJourneyBatch(tx, { projectId: project.id, sourceId: sourceRow.id, events: allEvents, secret: journeyKeySecret, now: finishedAt, scannerBurstEventIds: bursts.eventIds }, {
        onError: () => { app.log.error({ sourceId: sourceRow.id }, 'Agent journey capture failed during traffic backfill') },
        outerActive: () => app.db.$client.inTransaction,
      })

      // A backfill that reached back to or past the recorded skip has recovered
      // it, so clear the marker. Cleared only when the window actually covers
      // the span: a shorter backfill leaves it set, which is the point — the
      // source keeps reporting unrecovered loss until someone really recovers it.
      const recordedSkipMs = sourceRow.skippedThroughAt ? Date.parse(sourceRow.skippedThroughAt) : Number.NaN
      const skipRecovered = sourceRow.sourceType !== TrafficSourceTypes.wordpress
        && Number.isFinite(recordedSkipMs)
        && windowStart.getTime() <= recordedSkipMs

      // Replacement rows use the current arrival rule even at old event dates.
      // Reuse v211's write-time test: a journey recount may already have moved
      // the source's cutoff earlier than the original v207 rule change.
      let olderCountUntil = latestSource.aiReferralOlderCountUntil
      if (olderCountUntil !== null) {
        const ruleChange = tx.get<{ appliedAt: string | null } | undefined>(sql`
          SELECT strftime('%Y-%m-%dT%H:%M:%fZ', applied_at) AS appliedAt
          FROM _migrations WHERE version = 207
        `)
        if (ruleChange?.appliedAt) {
          const olderReferral = tx.select({ sourceId: aiReferralEventsHourly.sourceId }).from(aiReferralEventsHourly)
            .where(and(
              eq(aiReferralEventsHourly.sourceId, sourceRow.id),
              lt(aiReferralEventsHourly.createdAt, ruleChange.appliedAt),
            )).limit(1).get()
          if (!olderReferral) olderCountUntil = null
        }
      }
      // Replacement rows count a browser agent's page loads only. Hours before
      // the window keep the count they were made under: the marker moves back
      // to the end of the last browser-agent hour among them, or clears.
      const userFetchOlderCountUntil = aiUserFetchOlderCountAfterBackfill(
        tx,
        { projectId: project.id, sourceId: sourceRow.id },
        latestSource.aiUserFetchOlderCountUntil,
        windowStartIso,
      )

      tx
        .update(trafficSources)
        .set({
          status: TrafficSourceStatuses.connected,
          lastSyncedAt: nextLastSyncedAt,
          lastError: null,
          lastEventIds: newRingBuffer,
          aiReferralOlderCountUntil: olderCountUntil,
          aiUserFetchOlderCountUntil: userFetchOlderCountUntil,
          ...(skipRecovered ? { skippedThroughAt: null } : {}),
          updatedAt: finishedAt,
        })
        .where(eq(trafficSources.id, sourceRow.id))
        .run()

      tx
        .update(runs)
        .set({ status: RunStatuses.completed, finishedAt })
        .where(eq(runs.id, runId))
        .run()
      return report.totals
    })
    reportBackfill(typeof commitOutcome !== 'string'
      ? {
          status: OutcomeStatuses.succeeded,
          counts: {
            events: commitOutcome.normalizedEvents,
            crawlerHits: commitOutcome.crawlerHits,
            aiReferralHits: commitOutcome.aiReferralHits,
            aiUserFetchHits: commitOutcome.aiUserFetchHits,
          },
        }
      : {
          status: OutcomeStatuses.failed,
          reasonCode: commitOutcome === 'source-inactive' ? OutcomeReasonCodes.NOT_CONNECTED : OutcomeReasonCodes.UNSUPPORTED,
        })
    if (commitOutcome === 'source-inactive' || commitOutcome === 'wordpress-backfill-unsupported') return
    // The backfill response already returned, so the log reports what the replaced window left out.
    logBrowserAgentNonPageHits(app.log, { sourceId: sourceRow.id, runId, hits: commitOutcome.aiUserFetchBrowserNonPageHits })
  } catch (e) {
    markFailed(`Backfill rollup write failed: ${describeError(e)}`)
    reportBackfill(failedOutcome(e))
  }
}

const TRAFFIC_SOURCE_INTEGRATIONS: Readonly<Partial<Record<string, ConnectionSubject['integration']>>> = {
  [TrafficSourceTypes.cloudflare]: 'traffic_cloudflare',
  [TrafficSourceTypes['cloud-run']]: 'traffic_cloud_run',
  [TrafficSourceTypes.vercel]: 'traffic_vercel',
  [TrafficSourceTypes.wordpress]: 'traffic_wordpress',
}

export async function trafficRoutes(app: FastifyInstance, opts: TrafficRoutesOptions) {
  const pullEvents = opts.pullCloudRunEvents ?? listCloudRunTrafficEvents
  const resolveAccessToken = opts.resolveCloudRunAccessToken ?? defaultResolveAccessToken
  const pullWordpressEvents = opts.pullWordpressTrafficEvents ?? listWordpressTrafficEvents
  const pullVercelEvents = opts.pullVercelTrafficEvents ?? listVercelTrafficEvents
  const pullQueueMessages = opts.pullCloudflareQueueMessages ?? pullCloudflareQueueMessages
  const ackQueueMessages = opts.ackCloudflareQueueMessages ?? ackCloudflareQueueMessages
  const readQueueRetentionSeconds = opts.getCloudflareQueueRetentionSeconds ?? getCloudflareQueueRetentionSeconds
  const cloudflareQueueMaxBatches = opts.cloudflareQueueMaxBatches ?? DEFAULT_CLOUDFLARE_QUEUE_MAX_BATCHES
  const cloudflareQueueSyncDeadlineMs = opts.cloudflareQueueSyncDeadlineMs ?? DEFAULT_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS
  const cloudflareQueueEmptyPullBackoffMs = opts.cloudflareQueueEmptyPullBackoffMs ?? DEFAULT_CLOUDFLARE_QUEUE_EMPTY_PULL_BACKOFF_MS
  if (!Number.isInteger(cloudflareQueueMaxBatches) || cloudflareQueueMaxBatches < 1 || cloudflareQueueMaxBatches > 1_000) {
    throw new RangeError('cloudflareQueueMaxBatches must be an integer from 1 to 1000')
  }
  if (cloudflareQueueEmptyPullBackoffMs.some(ms => !Number.isFinite(ms) || ms < 0)) {
    throw new RangeError('cloudflareQueueEmptyPullBackoffMs must hold non-negative milliseconds')
  }
  const allowLoopback = opts.allowLoopbackWebhooks === true

  let rawSampleRetentionTimer: ReturnType<typeof setInterval> | undefined
  app.addHook('onReady', async () => {
    const pruneExpiredSamples = (): void => {
      try {
        enforceGlobalRawEventSampleRetention(app.db, new Date().toISOString())
      } catch {
        // Raw samples are optional debug evidence. Keep route startup and live
        // traffic available if maintenance fails, but make the failure visible.
        app.log.error('Raw traffic sample retention sweep failed')
      }
      try {
        enforceJourneyRetention(app.db, new Date().toISOString())
      } catch {
        app.log.error('AI visitor journey retention sweep failed')
      }
    }
    pruneExpiredSamples()
    rawSampleRetentionTimer = setInterval(
      pruneExpiredSamples,
      RAW_EVENT_SAMPLE_RETENTION_SWEEP_INTERVAL_MS,
    )
    rawSampleRetentionTimer.unref()
  })
  app.addHook('onClose', async () => {
    if (rawSampleRetentionTimer) clearInterval(rawSampleRetentionTimer)
  })

  /**
   * SSRF guard for the operator-supplied WordPress `baseUrl`. Every pull-side
   * call into `pullWordpressEvents` attaches Basic-auth credentials, so the
   * host is resolved and private / link-local / metadata addresses refused
   * before any pull, as a 400 that names the URL. Loopback is opt-in via
   * `allowLoopbackWebhooks` to preserve the local dev experience without ever
   * shipping that capability to cloud. Re-checked on every sync, not just at
   * connect, so a public name that later resolves to private space is refused.
   */
  async function assertWordpressTargetAllowed(baseUrl: string, attempt?: ConnectionAttempt): Promise<void> {
    const check = await resolveWebhookTarget(baseUrl, { allowLoopback })
    if (!check.ok) {
      attempt?.failed(undefined, webhookTargetRefusalReason(check))
      throw validationError(`WordPress baseUrl rejected: ${check.message}`)
    }
  }
  // Every pull goes through this fetch, which checks each request and each
  // redirect hop again and dials only the address it checked. The check above
  // alone would leave the window between it and the request open to DNS
  // rebinding, and a redirect (to an IP literal, which skips any pinned
  // lookup, or to a name) never passes through it.
  const wordpressTrafficFetch = createGuardedFetch({ allowLoopback })
  const vercelMaxPages = opts.defaultVercelMaxPages ?? DEFAULT_VERCEL_MAX_PAGES
  const vercelSyncDeadlineMs = opts.vercelSyncDeadlineMs ?? DEFAULT_VERCEL_SYNC_DEADLINE_MS
  const syncWindowMinutes = opts.defaultSyncWindowMinutes ?? DEFAULT_SYNC_WINDOW_MINUTES
  const pageSize = opts.defaultPageSize ?? DEFAULT_PAGE_SIZE
  const maxPages = opts.defaultMaxPages ?? DEFAULT_MAX_PAGES
  const sampleLimit = opts.defaultSampleLimit ?? DEFAULT_SAMPLE_LIMIT
  // This limiter has its own child store. It does not share Fastify's
  // request-level `rateLimitRan` marker with the public onRequest IP budget.
  const checkCloudflareSourceRateLimit = app.createRateLimit({
    max: opts.cloudflareIngestRateLimitMax ?? DEFAULT_CLOUDFLARE_INGEST_RATE_LIMIT_MAX,
    timeWindow: '1 minute',
    keyGenerator: request =>
      cloudflareIngestRateLimitKey(request, opts.cloudflareTrafficCredentialStore, app.db),
  })

  function requireCloudRunSourceCredential(source: typeof trafficSources.$inferSelect, projectName: string) {
    if (!opts.cloudRunCredentialStore) {
      throw validationError('Cloud Run credential storage is not configured for this deployment')
    }
    const credential = opts.cloudRunCredentialStore.getConnection(projectName)
    if (!hasCloudRunCredentialForSource(credential, projectName, source)) {
      throw validationError('Cloud Run credential is not configured for this source')
    }
    return credential
  }

  function validateTrafficSourceCredential(
    source: typeof trafficSources.$inferSelect,
    projectName: string,
  ): { usesPullSchedule: boolean } {
    if (source.sourceType === TrafficSourceTypes.cloudflare) {
      const config = cloudflareTrafficSourceConfigSchema.safeParse(source.configJson)
      if (!config.success) throw validationError('Cloudflare source configuration is invalid')
      const credential = opts.cloudflareTrafficCredentialStore?.getConnectionBySourceId(source.id)
      if (config.data.deliveryMode === CloudflareTrafficDeliveryModes['queue-pull']) {
        if (!credential || credential.deliveryMode !== 'queue-pull'
          || credential.projectName !== projectName
          || typeof credential.apiToken !== 'string' || credential.apiToken.trim().length === 0
          || credential.accountId !== config.data.accountId
          || credential.queueId !== config.data.queueId
          || credential.queueName !== config.data.queueName
          || credential.retentionSeconds !== config.data.retentionSeconds) {
          throw validationError('Cloudflare Queue credential is not configured for this source')
        }
        return { usesPullSchedule: true }
      }
      if (!credential || credential.deliveryMode !== 'direct-push'
        || credential.projectName !== projectName
        || !credential.bearerToken || !credential.hmacSecret
        || !source.ingestTokenHash
        || !timingSafeEqualHex(sha256Hex(credential.bearerToken), source.ingestTokenHash)) {
        throw validationError('Cloudflare direct-push credential is not configured for this source')
      }
      return { usesPullSchedule: false }
    }
    if (source.sourceType === TrafficSourceTypes['cloud-run']) {
      if (!hasCloudRunServiceAccount(requireCloudRunSourceCredential(source, projectName))) {
        throw validationError('Cloud Run credential is not configured for this source')
      }
      return { usesPullSchedule: true }
    }
    if (source.sourceType === TrafficSourceTypes.wordpress) {
      const credential = opts.wordpressTrafficCredentialStore?.getConnection(projectName)
      if (!credential
        || typeof credential.applicationPassword !== 'string' || !credential.applicationPassword.trim()
        || credential.baseUrl !== source.configJson.baseUrl
        || credential.username !== source.configJson.username) {
        throw validationError('WordPress traffic credential is not configured for this source')
      }
      return { usesPullSchedule: true }
    }
    if (source.sourceType === TrafficSourceTypes.vercel) {
      const credential = opts.vercelTrafficCredentialStore?.getConnection(projectName)
      if (!credential
        || typeof credential.token !== 'string' || !credential.token.trim()
        || credential.projectId !== source.configJson.projectId
        || credential.teamId !== source.configJson.teamId
        || credential.environment !== source.configJson.environment) {
        throw validationError('Vercel traffic credential is not configured for this source')
      }
      return { usesPullSchedule: true }
    }
    // Log imports hold no credential and nothing is pulled on a schedule.
    if (source.sourceType === TrafficSourceTypes['generic-log']) return { usesPullSchedule: false }
    throw validationError(`Traffic source type "${source.sourceType}" cannot be activated`)
  }

  // POST /projects/:name/traffic/connect/cloud-run
  app.post<{
    Params: { name: string }
  }>('/projects/:name/traffic/connect/cloud-run', connectionRoute(app, () => ({ integration: 'traffic_cloud_run', action: 'connect' }), async (request, _reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)
    const parsedBody = trafficConnectCloudRunRequestSchema.safeParse(request.body)
    if (!parsedBody.success) {
      throw validationError(parsedBody.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
    }
    const { gcpProjectId, serviceName, location, displayName, keyJson, startFromNow } = parsedBody.data
    const store = opts.cloudRunCredentialStore
    if (!store) {
      throw validationError('Cloud Run credential storage is not configured for this deployment')
    }
    const now = new Date().toISOString()
    const existing = store.getConnection(project.name)
    const config: Record<string, unknown> = {
      gcpProjectId,
      serviceName: serviceName ?? null,
      location: location ?? null,
      authMode: TrafficSourceAuthModes['service-account'],
    }
    let uploadedCredential: CloudRunCredentialRecord | undefined
    if (keyJson !== undefined) {
      let parsed: { client_email?: unknown; private_key?: unknown } | null
      try {
        parsed = JSON.parse(keyJson) as typeof parsed
      } catch {
        throw validationError('Invalid JSON in keyJson')
      }
      if (typeof parsed?.client_email !== 'string' || !parsed.client_email.trim()
        || typeof parsed.private_key !== 'string' || !parsed.private_key.trim()) {
        throw validationError('Service-account JSON must contain client_email and private_key')
      }
      uploadedCredential = {
        projectName: project.name,
        projectId: project.id,
        gcpProjectId,
        serviceName: serviceName ?? undefined,
        location: location ?? undefined,
        authMode: TrafficSourceAuthModes['service-account'],
        clientEmail: parsed.client_email,
        privateKey: parsed.private_key,
        createdAt: now,
        updatedAt: now,
      }
    }
    const fallbackName = displayName ?? `Cloud Run · ${gcpProjectId}${serviceName ? ` / ${serviceName}` : ''}`

    const { sourceRow, scheduleChanged } = app.db.transaction((tx) => {
      // Authority selection must share the same immediate transaction as the
      // write. A concurrent adapter connect that commits first is visible here
      // and this source is staged instead of creating a second authority.
      const activeSource = tx.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .find(row => row.sourceType === TrafficSourceTypes['cloud-run']
          && row.status !== TrafficSourceStatuses.archived)
      // A legacy config entry has only a reusable project name. Its matching
      // source row proves ownership before this request creates or edits one.
      const matchesExistingSource = activeSource && hasCloudRunCredentialForSource(existing, project.name, activeSource)
      const sameOwner = existing?.projectId === project.id || matchesExistingSource
      let credentialToSave = uploadedCredential
      if (credentialToSave && matchesCloudRunTarget(existing, project.name, config) && sameOwner) {
        attempt.update({ action: 'reauth' })
        credentialToSave = { ...credentialToSave, createdAt: existing.createdAt }
      } else if (!credentialToSave) {
        if (!matchesCloudRunTarget(existing, project.name, config) || !hasCloudRunServiceAccount(existing)
          || !sameOwner) {
          const setup = { gcpProjectId, serviceName, location, displayName, startFromNow }
          throw validationError(
            'Open the Cloud Run setup form in your Canonry dashboard to upload a service-account key for this target.',
            { reason: 'cloud-run-credential-required', ...cloudRunSetupLinks(project.name, setup, opts) },
          )
        }
        if (existing.projectId === undefined) {
          credentialToSave = { ...existing, projectId: project.id, updatedAt: now }
        }
      }
      const sameSource = activeSource && sameCloudRunTarget(activeSource.configJson, config) ? activeSource : undefined
      const sourceId = sameSource?.id ?? crypto.randomUUID()
      if (!uploadedCredential && sameSource && matchesExistingSource) {
        // A keyless retry confirms the existing source. Its sync generation and
        // error survive, including when the operator changes only its label.
        if (displayName !== undefined && displayName !== sameSource.displayName) {
          tx.update(trafficSources).set({ displayName }).where(eq(trafficSources.id, sourceId)).run()
          writeAuditLog(tx, {
            projectId: project.id, actor: 'api', action: 'traffic.cloud-run.renamed',
            entityType: 'traffic_source', entityId: sourceId,
          })
        }
        if (credentialToSave) store.upsertConnection(credentialToSave)
        return { sourceRow: { ...sameSource, displayName: displayName ?? sameSource.displayName }, scheduleChanged: false }
      }
      const sourceStatus = trafficConnectStatus(tx, project.id, activeSource)
      if (sameSource ? sameSource.configJson.startFromNow === true : startFromNow) {
        // The initial lower bound is the source's creation time. lastSyncedAt
        // stays empty until logs have actually been pulled.
        config.startFromNow = true
      }
      if (sameSource) {
        tx.update(trafficSources).set({
          displayName: displayName ?? sameSource.displayName,
          status: sourceStatus,
          lastError: null,
          configJson: config,
          updatedAt: now,
        }).where(eq(trafficSources.id, sourceId)).run()
      } else {
        // Prior events, deduplication IDs and sync progress belong to the old log target.
        if (activeSource) {
          tx.update(trafficSources).set({ status: TrafficSourceStatuses.archived, archivedAt: now, updatedAt: now })
            .where(eq(trafficSources.id, activeSource.id)).run()
        }
        tx.insert(trafficSources).values({
          id: sourceId,
          projectId: project.id,
          sourceType: TrafficSourceTypes['cloud-run'],
          displayName: fallbackName,
          status: sourceStatus,
          lastSyncedAt: null,
          lastCursor: null,
          lastError: null,
          archivedAt: null,
          configJson: config,
          createdAt: now,
          updatedAt: now,
        }).run()
      }
      const scheduleBinding = sourceStatus === TrafficSourceStatuses.connected
        ? bindTrafficSyncSchedule(tx, project.id, sourceId, now, false)
        : { changed: false, created: false }
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'traffic.cloud-run.connected',
        entityType: 'traffic_source',
        entityId: sourceId,
      })
      if (credentialToSave) store.upsertConnection(credentialToSave)
      return {
        sourceRow: tx.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!,
        scheduleChanged: scheduleBinding.changed,
      }
    }, { behavior: 'immediate' })
    if (scheduleChanged) {
      opts.onScheduleUpdated?.('upsert', project.id, SchedulableRunKinds['traffic-sync'])
    }

    return rowToDto(sourceRow)
  }))

  // POST /projects/:name/traffic/connect/wordpress
  //
  // Probes the WordPress traffic-logger plugin endpoint with the supplied
  // Application Password (single-page, limit=1) before persisting — a probe
  // failure surfaces as `providerError()` so the caller sees a meaningful
  // diagnostic up front instead of discovering it at the first sync.
  app.post<{
    Params: { name: string }
    Body: {
      baseUrl?: string
      username?: string
      applicationPassword?: string
      displayName?: string
    }
  }>('/projects/:name/traffic/connect/wordpress', connectionRoute(app, () => ({ integration: 'traffic_wordpress', action: 'connect' }), async (request, _reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)
    if (!opts.wordpressTrafficCredentialStore) {
      throw validationError('WordPress traffic credential storage is not configured for this deployment')
    }
    const credentialStore = opts.wordpressTrafficCredentialStore

    const parsed = trafficConnectWordpressRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
    }
    const { baseUrl, username, applicationPassword, displayName } = parsed.data

    // SSRF guard: the probe attaches Basic-auth creds, so refuse any baseUrl
    // that resolves to a private / loopback / link-local address before the
    // fetch goes out. Without this check an API-key holder can target the
    // host's metadata service (169.254.169.254, metadata.google.internal),
    // RFC1918 ranges, or sidecar admin endpoints — and the error body
    // bubbles back through providerError below. The probe itself goes through
    // the guarded fetch, so DNS rebinding and redirects are checked as well.
    await assertWordpressTargetAllowed(baseUrl, attempt)
    // Probe the plugin endpoint up-front so the caller learns about a bad
    // URL / wrong credential before we touch any persistent state.
    try {
      await pullWordpressEvents({
        baseUrl,
        username,
        applicationPassword,
        pageSize: 1,
        maxPages: 1,
        fetchImpl: wordpressTrafficFetch,
      })
    } catch (e) {
      attempt.failed(e, e instanceof EgressRefusedError ? 'BLOCKED_UNSAFE_URL' : e instanceof EgressFailedError ? 'NETWORK' : undefined)
      // The password travels as Basic auth; neither it nor the encoded header
      // value may come back in the message.
      const secrets = wordpressRedactionValues(username, applicationPassword)
      if (e instanceof WordpressTrafficApiError) {
        throw providerError(redactKnownSecrets(
          `WordPress traffic probe failed (HTTP ${e.status}): ${e.message}${e.body ? ` — ${e.body}` : ''}`,
          secrets,
        ))
      }
      // The name answered differently for the probe than for the check above.
      if (e instanceof EgressRefusedError && !e.redirected) throw validationError(`WordPress baseUrl rejected: ${e.message}`)
      const msg = redactKnownSecrets(describeError(e), secrets)
      throw providerError(`WordPress traffic probe failed: ${msg}`)
    }

    const now = new Date().toISOString()
    const existing = credentialStore.getConnection(project.name)
    if (existing) attempt.update({ action: 'reauth' })
    credentialStore.upsertConnection({
      projectName: project.name,
      baseUrl,
      username,
      applicationPassword,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })

    // Only non-secret config goes on the row — the Application Password lives
    // in ~/.canonry/config.yaml via the credential store.
    const config: Record<string, unknown> = { baseUrl, username }
    const fallbackName = displayName ?? `WordPress · ${new URL(baseUrl).host}`

    const { sourceRow, scheduleChanged } = app.db.transaction((tx) => {
      const activeSource = tx.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .find(row => row.sourceType === TrafficSourceTypes.wordpress
          && row.status !== TrafficSourceStatuses.archived)
      // A cursor and the accumulated rollups belong to one endpoint. An
      // in-place baseUrl change would make the new site's additive sync merge
      // into the old site's history under the same sourceId. Archive the old
      // lineage and create a fresh source instead. Credential rotation on the
      // same endpoint still preserves its progress.
      const endpointChanged = activeSource !== undefined
        && wordpressBaseUrlIdentity(activeSource.configJson.baseUrl)
          !== wordpressBaseUrlIdentity(baseUrl)
      const sourceId = endpointChanged ? crypto.randomUUID() : (activeSource?.id ?? crypto.randomUUID())
      const sourceStatus = trafficConnectStatus(tx, project.id, activeSource)
      if (activeSource && !endpointChanged) {
        tx.update(trafficSources).set({
          displayName: fallbackName,
          status: sourceStatus,
          lastError: null,
          configJson: config,
          updatedAt: now,
        }).where(eq(trafficSources.id, sourceId)).run()
      } else {
        if (activeSource) {
          tx.update(trafficSources).set({
            status: TrafficSourceStatuses.archived,
            archivedAt: now,
            updatedAt: now,
          }).where(eq(trafficSources.id, activeSource.id)).run()
        }
        tx.insert(trafficSources).values({
          id: sourceId,
          projectId: project.id,
          sourceType: TrafficSourceTypes.wordpress,
          displayName: fallbackName,
          status: sourceStatus,
          lastSyncedAt: null,
          lastCursor: null,
          lastError: null,
          archivedAt: null,
          configJson: config,
          createdAt: now,
          updatedAt: now,
        }).run()
      }
      const scheduleBinding = sourceStatus === TrafficSourceStatuses.connected
        ? bindTrafficSyncSchedule(tx, project.id, sourceId, now, false)
        : { changed: false, created: false }
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'traffic.wordpress.connected',
        entityType: 'traffic_source',
        entityId: sourceId,
      })
      return {
        sourceRow: tx.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!,
        scheduleChanged: scheduleBinding.changed,
      }
    }, { behavior: 'immediate' })
    if (scheduleChanged) {
      opts.onScheduleUpdated?.('upsert', project.id, SchedulableRunKinds['traffic-sync'])
    }

    return rowToDto(sourceRow)
  }))

  // POST /projects/:name/traffic/connect/vercel
  //
  // Probes Vercel's internal `request-logs` endpoint with the supplied API
  // token (single page, tiny recent window) before persisting — a probe
  // failure surfaces as `providerError()` so the caller sees a bad token /
  // wrong project or team id up front instead of at the first sync.
  app.post<{
    Params: { name: string }
    Body: {
      projectId?: string
      teamId?: string
      token?: string
      environment?: string
      displayName?: string
      privatePaths?: string[]
    }
  }>('/projects/:name/traffic/connect/vercel', connectionRoute(app, () => ({ integration: 'traffic_vercel', action: 'connect' }), async (request, _reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)
    if (!opts.vercelTrafficCredentialStore) {
      throw validationError('Vercel traffic credential storage is not configured for this deployment')
    }
    const credentialStore = opts.vercelTrafficCredentialStore

    const parsed = trafficConnectVercelRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
    }
    const { projectId, teamId, token, displayName } = parsed.data
    const environment = parsed.data.environment ?? 'production'
    // A reconnect that keeps the stored private paths needs a list that reads:
    // find out before the new token is saved.
    if (!parsed.data.privatePaths) {
      const stored = app.db.select().from(trafficSources).where(eq(trafficSources.projectId, project.id)).all()
        .find(row => row.sourceType === TrafficSourceTypes.vercel && row.status !== TrafficSourceStatuses.archived)
      if (stored) sourcePrivatePaths(stored)
    }

    // Probe the request-logs endpoint up-front so the caller learns about a
    // bad token / wrong project or team id before we touch persistent state.
    // A 60-minute window keeps the probe cheap; we only need an HTTP 2xx.
    const probeEnd = Date.now()
    try {
      await pullVercelEvents({
        token,
        projectId,
        teamId,
        environment,
        startDate: probeEnd - 60 * 60_000,
        endDate: probeEnd,
        maxPages: 1,
      })
    } catch (e) {
      attempt.failed(e)
      // An adapter error can quote the request it failed on. The token is in
      // hand here, so take it out of anything shown back to the caller.
      const secrets = credentialRedactionValues(token)
      if (e instanceof VercelLogsApiError) {
        throw providerError(redactKnownSecrets(
          `Vercel traffic probe failed (HTTP ${e.status}): ${e.message}${e.body ? ` — ${e.body}` : ''}`,
          secrets,
        ))
      }
      const msg = redactKnownSecrets(describeError(e), secrets)
      throw providerError(`Vercel traffic probe failed: ${msg}`)
    }

    const now = new Date().toISOString()
    const existing = credentialStore.getConnection(project.name)
    if (existing) attempt.update({ action: 'reauth' })
    credentialStore.upsertConnection({
      projectName: project.name,
      projectId,
      teamId,
      token,
      environment,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })

    // Only non-secret config goes on the row — the API token lives in
    // ~/.canonry/config.yaml via the credential store.
    const fallbackName = displayName ?? `Vercel · ${projectId}`

    // Source upsert + the auto-created traffic-sync schedule are one atomic
    // write — a source must never be left connected without the schedule that
    // keeps it syncing (that's the trap this fixes).
    const { sourceRow, scheduleChanged } = app.db.transaction((tx) => {
      const activeSource = tx.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .find(row => row.sourceType === TrafficSourceTypes.vercel
          && row.status !== TrafficSourceStatuses.archived)
      const sourceStatus = trafficConnectStatus(tx, project.id, activeSource)
      // A reconnect that does not name the private paths (a new token, say)
      // keeps the stored ones: dropping them would start storing what they hide.
      const privatePaths = parsed.data.privatePaths
        ? normalizePrivatePaths(parsed.data.privatePaths)
        : activeSource ? sourcePrivatePaths(activeSource) : []
      const config: Record<string, unknown> = {
        projectId, teamId, environment, ...(privatePaths.length > 0 ? { privatePaths } : {}),
      }
      let row: typeof trafficSources.$inferSelect
      if (activeSource) {
        tx
          .update(trafficSources)
          .set({
            displayName: fallbackName,
            status: sourceStatus,
            lastError: null,
            configJson: config,
            updatedAt: now,
          })
          .where(eq(trafficSources.id, activeSource.id))
          .run()
        row = tx
          .select()
          .from(trafficSources)
          .where(eq(trafficSources.id, activeSource.id))
          .get()!
      } else {
        const newId = crypto.randomUUID()
        tx
          .insert(trafficSources)
          .values({
            id: newId,
            projectId: project.id,
            sourceType: TrafficSourceTypes.vercel,
            displayName: fallbackName,
            status: sourceStatus,
            // Seed lastSyncedAt to NOW so the first sync uses a tight window.
            // Leaving this null would make the first sync fall back to
            // DEFAULT_SYNC_WINDOW_MINUTES (30 days) — which exceeds Vercel's
            // request-logs retention (~14 days), causing the first sync to
            // throw a retention error and leaving the source permanently
            // stuck before it ever drained an event. New users opt into
            // historical recovery via the explicit `traffic backfill` command;
            // they do not silently inherit a 30-day pull on connect.
            lastSyncedAt: now,
            lastCursor: null,
            lastError: null,
            archivedAt: null,
            configJson: config,
            createdAt: now,
            updatedAt: now,
          })
          .run()
        row = tx
          .select()
          .from(trafficSources)
          .where(eq(trafficSources.id, newId))
          .get()!
      }

      // Auto-create the traffic-sync schedule so the source actually keeps
      // syncing. Seeding lastSyncedAt=NOW above keeps only the FIRST window
      // tight; the watermark stays tight only if something advances it on
      // cadence, and nothing does without a schedule. An unscheduled source's
      // watermark drifts, and the next sync pulls an unbounded window that
      // wedges — the half of the first-sync trap (#634) that connect left open.
      // Idempotent for the same source. If an old pull source left a stale
      // binding, repoint it without changing the operator's enabled choice.
      const scheduleBinding = sourceStatus === TrafficSourceStatuses.connected
        ? bindTrafficSyncSchedule(tx, project.id, row.id, now)
        : { changed: false, created: false }

      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'traffic.vercel.connected',
        entityType: 'traffic_source',
        entityId: row.id,
      })
      if (scheduleBinding.created) {
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: 'schedule.created',
          entityType: 'schedule',
          diff: {
            kind: SchedulableRunKinds['traffic-sync'],
            cronExpr: TRAFFIC_SYNC_CRON,
            sourceId: row.id,
          },
        })
      }

      return { sourceRow: row, scheduleChanged: scheduleBinding.changed }
    }, { behavior: 'immediate' })

    // Refresh the live scheduler after creating a schedule or rebinding a
    // stale one. A reconnect already bound to this source remains a no-op.
    if (scheduleChanged) {
      opts.onScheduleUpdated?.('upsert', project.id, SchedulableRunKinds['traffic-sync'])
    }

    return rowToDto(sourceRow)
  }))

  // POST /projects/:name/traffic/connect/cloudflare
  //
  // Cloudflare adapter. Direct push issues per-source Worker secrets; Queue
  // pull stores its API token only in Canonry. Generated artifacts are secret
  // free in both modes and a matching-mode reconnect reuses the source row.
  app.post<{
    Params: { name: string }
    Body: TrafficConnectCloudflareRequest
  }>('/projects/:name/traffic/connect/cloudflare', connectionRoute(app, () => ({ integration: 'traffic_cloudflare', action: 'connect' }), async (request, _reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)
    if (!opts.cloudflareTrafficCredentialStore) {
      throw validationError('Cloudflare traffic credential storage is not configured for this deployment')
    }
    const credentialStore = opts.cloudflareTrafficCredentialStore

    const parsed = trafficConnectCloudflareRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
    }
    if (parsed.data.deliveryMode === CloudflareTrafficDeliveryModes['queue-pull']) {
      const { displayName, zoneId, accountId, queueId, queueName, retentionSeconds, apiToken } = parsed.data
      const workerRouteHost = resolveCloudflareWorkerRouteHost(project.canonicalDomain)
      const now = new Date().toISOString()
      const cloudflareSources = app.db.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .filter(row => row.sourceType === TrafficSourceTypes.cloudflare && row.status !== TrafficSourceStatuses.archived)
      const sameModeSource = cloudflareSources.find(row => parseQueuePullCloudflareSourceConfig(row.configJson))
      if (sameModeSource) attempt.update({ action: 'reauth' })
      const sourceId = sameModeSource?.id ?? crypto.randomUUID()
      const previousCredential = credentialStore.getConnectionBySourceId(sourceId)
      // Omitted on a reconnect keeps the source's current setting.
      const forwardPageViews = parsed.data.forwardPageViews
        ?? (sameModeSource ? parseQueuePullCloudflareSourceConfig(sameModeSource.configJson)?.forwardPageViews : undefined)
        ?? false
      const workerVersion = cloudflareWorkerVersionFor({ forwardPageViews })
      const workerScript = generateWorkerScript({
        deliveryMode: 'queue-pull', workerVersion, botList: DEFAULT_BOT_LIST, forwardPageViews,
      })
      const wranglerToml = generateWranglerToml({
        deliveryMode: 'queue-pull', sourceId, hostname: workerRouteHost, workerVersion,
        queueName, zoneId: zoneId ?? null, accountId,
      })
      const config = {
        schemaVersion: 1 as const,
        deliveryMode: 'queue-pull' as const,
        workerVersion,
        expectedBotListVersion: DEFAULT_BOT_LIST.version,
        zoneId: zoneId ?? null,
        forwardPageViews,
        accountId,
        queueId,
        queueName,
        retentionSeconds,
      }
      const nextCredential: CloudflareQueuePullTrafficCredentialRecord = {
        projectName: project.name, sourceId, deliveryMode: 'queue-pull', apiToken, accountId, queueId,
        queueName, retentionSeconds, workerVersion, expectedBotListVersion: DEFAULT_BOT_LIST.version,
        zoneId: zoneId ?? null, createdAt: previousCredential?.createdAt ?? now, updatedAt: now,
      }
      credentialStore.upsertConnection(nextCredential)
      let sourceRow: typeof trafficSources.$inferSelect
      let scheduleChanged = false
      try {
        const result = app.db.transaction((tx) => {
          const currentSameModeSource = tx.select().from(trafficSources)
            .where(eq(trafficSources.projectId, project.id)).all()
            .find(row => row.sourceType === TrafficSourceTypes.cloudflare
              && row.status !== TrafficSourceStatuses.archived
              && parseQueuePullCloudflareSourceConfig(row.configJson) !== null)
          if ((currentSameModeSource?.id ?? null) !== (sameModeSource?.id ?? null)) {
            throw operationInProgress('Cloudflare Queue source changed during connect; retry')
          }
          const status = trafficConnectStatus(tx, project.id, currentSameModeSource)
          if (currentSameModeSource) {
            const queueConfigChanged = !isDeepStrictEqual(currentSameModeSource.configJson, config)
            const queueReplaced = currentSameModeSource.configJson.accountId !== accountId
              || currentSameModeSource.configJson.queueId !== queueId
            tx.update(trafficSources).set({
              displayName: displayName ?? currentSameModeSource.displayName,
              status,
              lastError: null,
              configJson: config,
              ingestTokenHash: null,
              ...(queueReplaced ? { lastWorkerVersion: null, webBotAuthCoverageStartedAt: null } : {}),
              ...(queueConfigChanged ? {
                queueBacklogCount: null,
                queueBacklogObservedAt: null,
              } : {}),
              updatedAt: now,
            }).where(eq(trafficSources.id, sourceId)).run()
          } else {
            tx.insert(trafficSources).values({
              id: sourceId, projectId: project.id, sourceType: TrafficSourceTypes.cloudflare,
              displayName: displayName ?? `Cloudflare Queue · ${queueName}`,
              status, lastSyncedAt: null, lastCursor: null, lastError: null, archivedAt: null,
              configJson: config, ingestTokenHash: null, createdAt: now, updatedAt: now,
            }).run()
          }
          const changed = status === TrafficSourceStatuses.connected
            ? bindTrafficSyncSchedule(tx, project.id, sourceId, now).changed
            : false
          return {
            row: tx.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!,
            scheduleChanged: changed,
          }
        }, { behavior: 'immediate' })
        sourceRow = result.row
        scheduleChanged = result.scheduleChanged
      } catch (error) {
        if (previousCredential) credentialStore.upsertConnection(previousCredential)
        else credentialStore.deleteConnectionBySourceId?.(sourceId)
        throw error
      }
      writeAuditLog(app.db, {
        projectId: project.id, actor: 'api', action: 'traffic.cloudflare.queue-connected',
        entityType: 'traffic_source', entityId: sourceId,
      })
      if (scheduleChanged) {
        opts.onScheduleUpdated?.('upsert', project.id, SchedulableRunKinds['traffic-sync'])
      }
      return {
        sourceId, deliveryMode: 'queue-pull' as const,
        activationRequired: sourceRow.status !== TrafficSourceStatuses.connected,
        accountId, queueId, queueName, retentionSeconds, workerScript, wranglerToml, workerVersion, forwardPageViews,
        instructions: [
          'Deploy this Worker to your Cloudflare zone:',
          '  1. Save worker.js and wrangler.toml; neither file contains Queue credentials',
          `  2. Enable the Queue HTTP pull consumer: wrangler queues consumer http add ${queueName}`,
          `  3. Attach ${workerRouteHost}/* in the Cloudflare Dashboard with Fail open`,
          `  4. Canonry pulls Queue ${queueName}; activate this source after the route is live.`,
          ...cloudflarePageViewInstructions(forwardPageViews, CloudflareTrafficDeliveryModes['queue-pull']),
          `Source id: ${sourceRow.id}`,
        ].join('\n'),
      }
    }
    if (!opts.cloudflareTrafficIngestUrl) {
      throw validationError('Cloudflare ingest URL is not configured for this deployment')
    }
    const { deliveryMode, displayName, zoneId, accountId } = parsed.data
    const workerRouteHost = resolveCloudflareWorkerRouteHost(project.canonicalDomain)

    const now = new Date().toISOString()

    const activeSource = app.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.projectId, project.id))
      .all()
      .find((row) => row.sourceType === TrafficSourceTypes.cloudflare
        && row.status !== TrafficSourceStatuses.archived
        && parseDirectPushCloudflareSourceConfig(row.configJson) !== null)

    if (activeSource) attempt.update({ action: 'reauth' })
    const sourceId = activeSource?.id ?? crypto.randomUUID()
    const parsedActiveConfig = activeSource
      ? parseDirectPushCloudflareSourceConfig(activeSource.configJson)
      : null
    if (activeSource && !parsedActiveConfig) {
      throw validationError('Existing Cloudflare source is not configured for direct-push delivery')
    }
    const previousCredential = activeSource
      ? credentialStore.getConnectionBySourceId(activeSource.id)
      : undefined
    if (previousCredential && previousCredential.deliveryMode !== 'direct-push') {
      throw validationError(
        `Cloudflare credential delivery mode "${previousCredential.deliveryMode}" does not match "${deliveryMode}"`,
      )
    }
    const reusableCredential = previousCredential?.sourceId === sourceId
      ? previousCredential
      : undefined
    const previousZoneId = reusableCredential?.zoneId
      ?? parsedActiveConfig?.zoneId
      ?? null
    const previousAccountId = reusableCredential?.accountId
      ?? parsedActiveConfig?.accountId
      ?? null
    const effectiveZoneId = zoneId ?? previousZoneId
    const effectiveAccountId = accountId ?? previousAccountId
    // Omitted on a reconnect keeps the source's current setting.
    const forwardPageViews = parsed.data.forwardPageViews ?? parsedActiveConfig?.forwardPageViews ?? false
    const bearerToken = reusableCredential?.bearerToken
      ?? `cnry_cfw_${crypto.randomBytes(32).toString('hex')}`
    const hmacSecret = reusableCredential?.hmacSecret
      ?? crypto.randomBytes(32).toString('hex')
    const ingestTokenHash = sha256Hex(bearerToken)
    const ingestUrl = opts.cloudflareTrafficIngestUrl.replace('{name}', encodeURIComponent(project.name))
    assertCloudflareIngestUrlIsPublicHttps(ingestUrl)
    assertCloudflareIngestUrlOutsideWorkerRoute(ingestUrl, workerRouteHost)

    const workerVersion = cloudflareWorkerVersionFor({ forwardPageViews })
    const workerScript = generateWorkerScript({
      deliveryMode,
      workerVersion,
      botList: DEFAULT_BOT_LIST,
      forwardPageViews,
    })
    const wranglerToml = generateWranglerToml({
      deliveryMode,
      sourceId,
      hostname: workerRouteHost,
      ingestUrl,
      workerVersion,
      zoneId: effectiveZoneId,
      accountId: effectiveAccountId,
    })

    const config: Record<string, unknown> = {
      schemaVersion: 1,
      deliveryMode,
      workerVersion,
      expectedBotListVersion: DEFAULT_BOT_LIST.version,
      zoneId: effectiveZoneId,
      accountId: effectiveAccountId,
      forwardPageViews,
    }
    const fallbackName = displayName
      ?? activeSource?.displayName
      ?? `Cloudflare · ${effectiveZoneId ?? sourceId.slice(0, 8)}`

    credentialStore.upsertConnection({
      projectName: project.name,
      deliveryMode,
      sourceId,
      bearerToken,
      hmacSecret,
      workerVersion,
      expectedBotListVersion: DEFAULT_BOT_LIST.version,
      zoneId: effectiveZoneId,
      accountId: effectiveAccountId,
      createdAt: previousCredential?.createdAt ?? activeSource?.createdAt ?? now,
      updatedAt: now,
    })

    let sourceRow: typeof trafficSources.$inferSelect
    let scheduleRemoved = false
    try {
      const result = app.db.transaction((tx) => {
        const currentActiveSource = tx.select().from(trafficSources)
          .where(eq(trafficSources.projectId, project.id)).all()
          .find(row => row.sourceType === TrafficSourceTypes.cloudflare
            && row.status !== TrafficSourceStatuses.archived
            && parseDirectPushCloudflareSourceConfig(row.configJson) !== null)
        if ((currentActiveSource?.id ?? null) !== (activeSource?.id ?? null)) {
          throw operationInProgress('Cloudflare direct-push source changed during connect; retry')
        }
        const sourceStatus = trafficConnectStatus(tx, project.id, currentActiveSource)
        let row: typeof trafficSources.$inferSelect
        if (currentActiveSource) {
          tx
            .update(trafficSources)
            .set({
              displayName: fallbackName,
              status: sourceStatus,
              lastError: null,
              configJson: config,
              ingestTokenHash,
              updatedAt: now,
            })
            .where(eq(trafficSources.id, currentActiveSource.id))
            .run()
          row = tx
            .select()
            .from(trafficSources)
            .where(eq(trafficSources.id, currentActiveSource.id))
            .get()!
        } else {
          tx
            .insert(trafficSources)
            .values({
              id: sourceId,
              projectId: project.id,
              sourceType: TrafficSourceTypes.cloudflare,
              displayName: fallbackName,
              status: sourceStatus,
              // Seed `lastSyncedAt` to NOW so the `traffic.source.recent-data`
              // doctor check has a non-null baseline. Successful ingest advances
              // it as the receiver's last-activity timestamp.
              lastSyncedAt: now,
              lastCursor: null,
              lastError: null,
              archivedAt: null,
              configJson: config,
              ingestTokenHash,
              createdAt: now,
              updatedAt: now,
            })
            .run()
          row = tx
            .select()
            .from(trafficSources)
            .where(eq(trafficSources.id, sourceId))
            .get()!
        }

        // Direct push is the active authority only when it is connected. A
        // traffic-sync schedule can only drive pull adapters, so remove any
        // stale schedule in the same transaction as this authority change.
        let removed = false
        if (row.status === TrafficSourceStatuses.connected) {
          const schedule = tx
            .select()
            .from(schedules)
            .where(and(
              eq(schedules.projectId, project.id),
              eq(schedules.kind, SchedulableRunKinds['traffic-sync']),
            ))
            .get()
          if (schedule) {
            tx.delete(schedules).where(eq(schedules.id, schedule.id)).run()
            removed = true
          }
        }
        return { row, scheduleRemoved: removed }
      }, { behavior: 'immediate' })
      sourceRow = result.row
      scheduleRemoved = result.scheduleRemoved
    } catch (err) {
      try {
        if (previousCredential) {
          credentialStore.upsertConnection(previousCredential)
        } else {
          credentialStore.deleteConnectionBySourceId?.(sourceId)
        }
      } catch {
        // Preserve the original DB failure; rollback failure only affects the
        // operator's next reconnect attempt.
      }
      throw err
    }

    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: 'traffic.cloudflare.connected',
      entityType: 'traffic_source',
      entityId: sourceRow.id,
    })
    if (scheduleRemoved) {
      opts.onScheduleUpdated?.('delete', project.id, SchedulableRunKinds['traffic-sync'])
    }

    const routeInstruction = effectiveZoneId
      ? `  4. Deploy with \`wrangler deploy\`; wrangler.toml records zone ${effectiveZoneId} but does not claim a route`
      : '  4. Deploy with `wrangler deploy`; wrangler.toml intentionally does not claim a route'
    const instructions = [
      'Deploy this Worker to your Cloudflare zone:',
      '  1. Save worker.js and wrangler.toml; neither file contains credentials',
      '  2. Install the required bearer and HMAC Worker secret bindings locally; never paste their values into source or chat',
      `  3. Inspect existing Cloudflare Worker routes first; confirm the generated \`${workerRouteHost}/*\` catch-all will not replace or collide with another Worker`,
      routeInstruction,
      `  5. In the Cloudflare Dashboard route form, select \`${workerRouteHost}/*\` and this Worker`,
      '  6. Set Request limit failure mode to Fail open, then save the route; Wrangler cannot set this toggle',
      '  7. Keep the Canonry ingest hostname outside this Worker route to avoid recursion',
      ...cloudflarePageViewInstructions(forwardPageViews, CloudflareTrafficDeliveryModes['direct-push']),
      '',
      `Source id: ${sourceRow.id}`,
      'After deploy, check `canonry doctor --project ' + shellQuote(project.name) + '` to confirm events are arriving.',
    ].join('\n')

    return {
      sourceId: sourceRow.id,
      deliveryMode,
      activationRequired: sourceRow.status !== TrafficSourceStatuses.connected,
      workerScript,
      wranglerToml,
      workerVersion,
      forwardPageViews,
      instructions,
    }
  }))

  // POST /projects/:name/traffic/sources/:id/activate
  //
  // Delivery adapters coexist as staged sources. Activation is the sole
  // cutover point: validate the local credential, pause all project siblings,
  // connect this source, and hand the one project traffic-sync schedule to a
  // pull adapter (or remove it for direct push) atomically.
  app.post<{
    Params: { name: string; id: string }
  }>('/projects/:name/traffic/sources/:id/activate', connectionRoute(app, (request) => {
    // Activation picks which source is the project's traffic authority.
    const source = app.db.select({ sourceType: trafficSources.sourceType }).from(trafficSources)
      .where(eq(trafficSources.id, request.params.id)).get()
    const integration = source ? TRAFFIC_SOURCE_INTEGRATIONS[source.sourceType] : undefined
    return integration ? { integration, action: 'select' } : undefined
  }, async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const now = new Date().toISOString()
    const result = app.db.transaction((tx) => {
      const target = tx.select().from(trafficSources).where(eq(trafficSources.id, request.params.id)).get()
      if (!target || target.projectId !== project.id || target.status === TrafficSourceStatuses.archived) {
        throw notFound('Traffic source', request.params.id)
      }
      const { usesPullSchedule } = validateTrafficSourceCredential(target, project.name)

      const siblings = tx.select().from(trafficSources).where(eq(trafficSources.projectId, project.id)).all()
      for (const sibling of siblings) {
        if (sibling.id === target.id || sibling.status === TrafficSourceStatuses.archived) continue
        tx.update(trafficSources).set({
          status: TrafficSourceStatuses.paused, webBotAuthCoverageStartedAt: null, updatedAt: now,
        }).where(eq(trafficSources.id, sibling.id)).run()
      }
      tx.update(trafficSources).set({
        status: TrafficSourceStatuses.connected, lastError: null, archivedAt: null, updatedAt: now,
      }).where(eq(trafficSources.id, target.id)).run()

      let scheduleAction: 'upsert' | 'delete' | null = null
      if (usesPullSchedule) {
        bindTrafficSyncSchedule(tx, project.id, target.id, now)
        scheduleAction = 'upsert'
      } else {
        const schedule = tx.select().from(schedules).where(and(
          eq(schedules.projectId, project.id), eq(schedules.kind, SchedulableRunKinds['traffic-sync']),
        )).get()
        if (schedule) {
          tx.delete(schedules).where(eq(schedules.id, schedule.id)).run()
          scheduleAction = 'delete'
        }
      }
      const source = tx.select().from(trafficSources).where(eq(trafficSources.id, target.id)).get()!
      writeAuditLog(tx, {
        projectId: project.id, actor: 'api', action: 'traffic.source.activated',
        entityType: 'traffic_source', entityId: target.id,
      })
      return { source, scheduleAction }
    })
    if (result.scheduleAction) {
      opts.onScheduleUpdated?.(result.scheduleAction, project.id, SchedulableRunKinds['traffic-sync'])
    }
    return rowToDto(result.source)
  }))

  // POST /projects/:name/traffic/cloudflare/ingest
  //
  // Push-receive endpoint. Verifies the per-source bearer + HMAC signature,
  // normalizes each event into `NormalizedTrafficRequest`, runs the shared
  // classifier + rollup pipeline, and updates `last_worker_version`.
  //
  // The handler reads `X-Canonry-Source-Id` to resolve
  // the credential row, then verifies bearer hash + HMAC. Any failure
  // returns a single 401 — never disambiguate which leg failed to a caller
  // (defends against credential-leg enumeration).
  app.post<{
    Params: { name: string }
    Body: unknown
  }>('/projects/:name/traffic/cloudflare/ingest', {
    bodyLimit: CLOUDFLARE_INGEST_BODY_LIMIT,
    preHandler: async (request, reply) => {
      const key = cloudflareIngestRateLimitKey(
        request,
        opts.cloudflareTrafficCredentialStore,
        app.db,
      )
      // The onRequest budget below already meters unauthenticated callers by
      // IP. Keep this independent second budget per authenticated source.
      if (key.startsWith('cloudflare-invalid:')) return

      const result = await checkCloudflareSourceRateLimit(request)
      if (result.isAllowed || !result.isExceeded) return
      reply.header('retry-after', result.ttlInSeconds)
      return reply.status(429).send({
        statusCode: 429,
        error: 'Too Many Requests',
        message: `Rate limit exceeded, retry in ${result.ttlInSeconds} second(s)`,
      })
    },
    config: {
      skipInstanceAuth: true,
      rateLimit: {
        hook: 'onRequest',
        max: opts.cloudflareIngestIpRateLimitMax ?? DEFAULT_CLOUDFLARE_INGEST_RATE_LIMIT_MAX,
        timeWindow: '1 minute',
        groupId: 'cloudflare-direct-push-ip',
        keyGenerator: request => `cloudflare-ingest-ip:${request.ip}`,
      },
    },
  }, async (request, reply) => {
    const ingestStartedMs = Date.now()
    // Telemetry only after authentication: an unauthenticated caller never reaches it.
    const reportIngest = (outcome: Pick<TrafficIngestedEvent, 'events' | 'crawlerHits' | 'aiReferralHits' | 'aiUserFetchHits'> | { failure: unknown; reasonCode?: OutcomeReasonCode }) => {
      try {
        opts.onTrafficIngested?.('failure' in outcome
          ? {
              sourceType: TrafficSourceTypes.cloudflare, status: 'failed', events: 0, crawlerHits: 0, aiReferralHits: 0,
              aiUserFetchHits: 0, durationMs: Date.now() - ingestStartedMs,
              ...routeOutcomeFailure(outcome.failure, outcome.reasonCode),
            }
          : { sourceType: TrafficSourceTypes.cloudflare, status: 'succeeded', ...outcome, durationMs: Date.now() - ingestStartedMs })
      } catch {
        // Telemetry never fails an ingest.
      }
    }
    // Authenticate the transport before resolving the path's project. Invalid
    // source, bearer, timestamp, signature, mode, and path all share one 401.
    const authenticated = authenticateCloudflareIngest(
      request,
      opts.cloudflareTrafficCredentialStore,
    )
    if (
      !authenticated
      || authenticated.credential.projectName !== request.params.name
      || !isDirectPushCloudflareDeliveryMode(authenticated.credential.deliveryMode)
    ) {
      throw authRequired()
    }
    const { bearerHash, credential } = authenticated
    const sourceId = credential.sourceId

    const sourceRow = app.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.id, sourceId))
      .get()
    if (
      !sourceRow
      || sourceRow.sourceType !== TrafficSourceTypes.cloudflare
      || sourceRow.status !== TrafficSourceStatuses.connected
      || !parseDirectPushCloudflareSourceConfig(sourceRow.configJson)
      || !timingSafeEqualHex(bearerHash, sourceRow.ingestTokenHash)
    ) {
      throw authRequired()
    }

    // Only authenticated callers can reach project resolution or payload
    // validation, so an arbitrary path cannot enumerate project names.
    const project = resolveProject(app.db, request.params.name)
    if (sourceRow.projectId !== project.id) throw authRequired()

    const parsed = cloudflareWorkerIngestRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      reportIngest({ failure: undefined, reasonCode: 'VALIDATION' })
      throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
    }
    const { workerVersion, events } = parsed.data

    const canonicalHost = resolveCloudflareWorkerRouteHost(project.canonicalDomain)
    const wrongHostIndex = events.findIndex(event =>
      normalizeCloudflareEventHost(event.host) !== canonicalHost,
    )
    if (wrongHostIndex !== -1) {
      reportIngest({ failure: undefined, reasonCode: 'VALIDATION' })
      throw validationError(
        `Cloudflare event at index ${wrongHostIndex} does not belong to project domain "${project.canonicalDomain}"`,
      )
    }

    const delivery = normalizeWorkerBatches([parsed.data])
    const normalizationDrops = events.length - delivery.events.length

    const receivedAt = new Date().toISOString()
    let writeResult: ReturnType<typeof writeTrafficEventBatch>
    try {
      writeResult = writeTrafficEventBatch({
        journeyKeySecret: opts.journeyKeySecret,
        onJourneyError: () => { app.log.error({ sourceId }, 'AI visitor journey write failed during traffic ingest') },
        db: app.db,
        projectId: project.id,
        sourceId,
        ...delivery,
        receivedAt,
        progressRequiresClaim: true,
        receiptTtlMs: DIRECT_PUSH_RECEIPT_TTL_MS,
        sampleLimit,
        validateSource: (latestRow) => {
          if (
            !latestRow
            || latestRow.projectId !== project.id
            || latestRow.sourceType !== TrafficSourceTypes.cloudflare
            || latestRow.status !== TrafficSourceStatuses.connected
            || !parseDirectPushCloudflareSourceConfig(latestRow.configJson)
            || !timingSafeEqualHex(bearerHash, latestRow.ingestTokenHash)
          ) {
            throw authRequired()
          }
        },
        sourceUpdate: {
          lastWorkerVersion: workerVersion,
          lastSyncedAt: receivedAt,
          lastError: null,
          updatedAt: receivedAt,
        },
      })
    } catch (err) {
      reportIngest({ failure: err })
      throw err
    }
    reportIngest({
      events: writeResult.acceptedEvents,
      crawlerHits: writeResult.crawlerHits,
      aiReferralHits: writeResult.aiReferralHits,
      aiUserFetchHits: writeResult.aiUserFetchHits,
    })

    const response: CloudflareWorkerIngestResponse = {
      acceptedEvents: writeResult.acceptedEvents,
      droppedEvents: normalizationDrops + writeResult.duplicateEvents + writeResult.logImportCoveredEvents,
      workerVersionAck: workerVersion,
      crawlerBucketRows: writeResult.crawlerBucketRows,
      aiUserFetchBucketRows: writeResult.aiUserFetchBucketRows,
      aiReferralBucketRows: writeResult.aiReferralBucketRows,
      sampleRows: writeResult.sampleRows,
      aiUserFetchBrowserNonPageHits: writeResult.aiUserFetchBrowserNonPageHits,
    }
    return reply.status(200).send(response)
  })

  // POST /projects/:name/traffic/import
  //
  // Reads raw access-log lines (nginx `combined`, Apache Combined Log Format)
  // into the project's `generic-log` source, created on the first import. Every
  // parsed line goes through the shared classifier and IP verification; lines
  // with AI or social evidence go through the same batch writer as a Cloudflare push.
  // Each line's fingerprint is claimed in the project's import ledger in that
  // write transaction, so importing a file again, or an overlapping rotated
  // file, never counts a request twice. Lines that cannot be read are counted
  // by reason and skipped.
  app.post<{
    Params: { name: string }
    Body: unknown
  }>('/projects/:name/traffic/import', { bodyLimit: TRAFFIC_LOG_IMPORT_BODY_LIMIT }, async (request) => withFeatureOutcome(app, { feature: 'server_traffic', operation: 'import' }, async (settle) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = trafficLogImportRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(formatValidationIssues(parsed.error.issues))
    }
    const { text, firstLineNumber } = parsed.data
    const format = parsed.data.format ?? TrafficLogFormats.combined
    if (!accessLogTextWithinLimits(text)) {
      throw validationError(
        `One import request carries at most ${TRAFFIC_LOG_IMPORT_MAX_LINES} lines and ${TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH} characters. \`canonry traffic import ${shellQuote(project.name)} --file <path>\` splits a file into requests that fit.`,
        { reason: 'traffic-log-import-too-large', maxLines: TRAFFIC_LOG_IMPORT_MAX_LINES, maxTextLength: TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH },
      )
    }
    const host = hostOf(project.canonicalDomain)
    if (!host) {
      throw validationError(
        `Project canonicalDomain "${project.canonicalDomain}" has no hostname to read request paths against.`,
        { reason: 'project-domain-has-no-host', canonicalDomain: project.canonicalDomain },
      )
    }

    const receivedAt = new Date().toISOString()
    const read = readAccessLogText(text, { format, host, firstLineNumber, notAfterMs: Date.parse(receivedAt) + TRAFFIC_LOG_IMPORT_FUTURE_SKEW_MS })
    const candidates: NormalizedTrafficRequest[] = []
    const withoutAiEvidence: NormalizedTrafficRequest[] = []
    let selfTrafficExcluded = 0
    for (const event of read.events) {
      if (isSelfTraffic(event)) selfTrafficExcluded += 1
      else if (hasAiTrafficEvidence(event) || classifySocialReferral(event)) candidates.push(event)
      else withoutAiEvidence.push(event)
    }
    const linesWithoutAiEvidence = withoutAiEvidence.length

    const logSourceOf = (db: TrafficWriteTransaction | DatabaseClient) => db.select().from(trafficSources)
      .where(and(eq(trafficSources.projectId, project.id), eq(trafficSources.sourceType, TrafficSourceTypes['generic-log'])))
      .all()
      .filter(row => row.status !== TrafficSourceStatuses.archived)
      .sort((a, b) => Number(b.status === TrafficSourceStatuses.connected) - Number(a.status === TrafficSourceStatuses.connected)
        || b.createdAt.localeCompare(a.createdAt))[0]
    const summary = (sourceId: string | null, sourceCreated: boolean, recordedThrough: string | null, counts?: {
      claim: AccessLogClaim
      write: ReturnType<typeof writeTrafficEventBatch>
    }): TrafficLogImportResponse => ({
      sourceId,
      sourceCreated,
      format,
      linesRead: read.linesRead,
      linesParsed: read.linesParsed,
      linesSkipped: read.linesSkipped,
      selfTrafficExcluded,
      linesWithoutAiEvidence,
      linesImported: counts?.write.acceptedEvents ?? 0,
      linesDuplicate: counts?.claim.duplicates ?? 0,
      linesCoveredByOtherSource: counts?.claim.coveredByOtherSource ?? 0,
      crawlerHits: counts?.write.crawlerHits ?? 0,
      aiUserFetchHits: counts?.write.aiUserFetchHits ?? 0,
      aiUserFetchLikelyFakeHits: counts?.write.aiUserFetchLikelyFakeHits ?? 0,
      aiUserFetchBrowserNonPageHits: counts?.write.aiUserFetchBrowserNonPageHits ?? 0,
      aiReferralHits: counts?.write.aiReferralHits ?? 0,
      ...(counts?.write.socialReferralHits ? { socialReferralHits: counts.write.socialReferralHits } : {}),
      unrecognizedAgentHits: counts?.write.unknownHits ?? 0,
      crawlerBucketRows: counts?.write.crawlerBucketRows ?? 0,
      aiUserFetchBucketRows: counts?.write.aiUserFetchBucketRows ?? 0,
      aiReferralBucketRows: counts?.write.aiReferralBucketRows ?? 0,
      sampleRows: counts?.write.sampleRows ?? 0,
      firstRequestAt: read.firstRequestAt,
      lastRequestAt: read.lastRequestAt,
      recordedThrough,
      issueCounts: read.issueCounts,
      issues: read.issues,
    })
    // Nothing read, nothing to record: no source is created or changed.
    if (read.linesParsed === 0) {
      const existing = logSourceOf(app.db)
      settle({ status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA })
      return summary(existing?.id ?? null, false, existing?.lastSyncedAt ?? null)
    }

    // The newest request the logs have covered, never later than now; an older
    // file never moves it back. Read against the source row inside the write
    // transaction, so an import another process commits meanwhile is kept.
    const newestRequestAt = read.lastRequestAt === null || Date.parse(read.lastRequestAt) < Date.parse(receivedAt) ? read.lastRequestAt : receivedAt
    const recorded = { through: null as string | null }
    const recordThrough = (current: typeof trafficSources.$inferSelect | undefined) => {
      const stored = current?.lastSyncedAt ?? null
      recorded.through = stored === null || (newestRequestAt !== null && Date.parse(newestRequestAt) > Date.parse(stored)) ? newestRequestAt : stored
      return { lastSyncedAt: recorded.through, lastError: null, updatedAt: receivedAt }
    }
    // One immediate transaction holds the write lock from choosing the source
    // to the last write, so no other source can start recording meanwhile,
    // and a source it creates exists only if the write commits (or, staged,
    // for the operator to activate).
    type Written = { staged: false, source: typeof trafficSources.$inferSelect, sourceCreated: boolean, claim: AccessLogClaim, write: ReturnType<typeof writeTrafficEventBatch> }
    type Staged = { staged: true, source: typeof trafficSources.$inferSelect, recording: ReturnType<typeof recordingTrafficSourceSibling> }
    const outcome = app.db.transaction((tx): Written | Staged => {
      let source = logSourceOf(tx)
      let sourceCreated = false
      if (!source) {
        const id = crypto.randomUUID()
        tx.insert(trafficSources).values({
          id,
          projectId: project.id,
          sourceType: TrafficSourceTypes['generic-log'],
          displayName: 'Access log import',
          // Never take over from a source that records the project's traffic,
          // including one whose last sync failed.
          status: recordingTrafficSourceSibling(tx, project.id, id)
            ? TrafficSourceStatuses.paused
            : TrafficSourceStatuses.connected,
          lastSyncedAt: null,
          lastCursor: null,
          lastError: null,
          archivedAt: null,
          configJson: {},
          createdAt: receivedAt,
          updatedAt: receivedAt,
        }).run()
        source = tx.select().from(trafficSources).where(eq(trafficSources.id, id)).get()!
        // Like every connect, recorded whether the source starts connected or staged.
        writeAuditLog(tx, auditFromRequest(request, {
          projectId: project.id,
          actor: 'api',
          action: 'traffic.generic-log.connected',
          entityType: 'traffic_source',
          entityId: id,
          diff: { status: source.status },
        }))
        sourceCreated = true
      }
      if (!isAuthoritativeTrafficSource(tx, source)) {
        return { staged: true, source, recording: recordingTrafficSourceSibling(tx, project.id, source.id) }
      }
      const coverage = otherSourceCoverage(tx, project.id, read.events)
      let claim: AccessLogClaim = { claimed: [], duplicates: 0, coveredByOtherSource: 0 }
      const write = writeTrafficEventBatch({
        // Also keys the claimed lines' journeys, scanner bursts and referral
        // arrivals, as for a push, so later parts and sources see them.
        journeyKeySecret: opts.journeyKeySecret,
        onJourneyError: () => { app.log.error({ sourceId: source.id }, 'AI visitor journey write failed during access-log import') },
        db: app.db,
        projectId: project.id,
        sourceId: source.id,
        events: candidates,
        receivedAt,
        // Unused: the import ledger, not expiring receipts, claims these lines.
        receiptTtlMs: 0,
        sampleLimit,
        claimEvents: (claimTx, events) => {
          claim = claimAccessLogEvents(claimTx, { projectId: project.id, events, read: read.events, coverage, now: receivedAt })
          return claim.claimed
        },
        visitorStateAt: newestRequestAt ?? receivedAt,
        // Authority was settled above, inside this transaction, which holds the write lock.
        validateSource: () => {},
        sourceUpdate: recordThrough,
      })
      // The writer journeyed the lines it claimed. A visitor's other requests
      // (the pages they went on to see after arriving from an AI engine) join
      // their journey too, as a live source records them, unless another
      // source holds that hour. A line imported again is stored once.
      const unmatched = withoutAiEvidence.filter(event => !countedByOtherSource(coverage, event.observedAt))
      recordSocialCoverage(tx, source.id, unmatched)
      recordJourneyBatch(tx, {
        projectId: project.id,
        sourceId: source.id,
        events: unmatched,
        secret: opts.journeyKeySecret,
        now: receivedAt,
      }, {
        onError: () => { app.log.error({ sourceId: source.id }, 'AI visitor journey write failed during access-log import') },
        outerActive: () => app.db.$client.inTransaction,
      })
      return { staged: false, source, sourceCreated, claim, write }
    }, { behavior: 'immediate' })
    if (outcome.staged) {
      const { source, recording } = outcome
      const activate = `canonry traffic activate ${shellQuote(project.name)} --source ${source.id}`
      const why = recording
        ? `"${recording.id}" (${recording.sourceType}) records the project's traffic${recording.status === TrafficSourceStatuses.error ? ', though its last sync failed' : ''}, and only one source records a project's traffic`
        : 'it is paused'
      settle({ status: OutcomeStatuses.failed, reasonCode: OutcomeReasonCodes.NOT_CONNECTED })
      throw validationError(
        `Access-log source "${source.id}" is staged: ${why}. To import logs instead, run \`${activate}\`, then import again.`,
        { reason: 'traffic-log-source-staged', sourceId: source.id, recordingSourceId: recording?.id ?? null, remediation: activate },
      )
    }
    settle({
      status: OutcomeStatuses.succeeded,
      counts: {
        events: outcome.write.acceptedEvents,
        crawlerHits: outcome.write.crawlerHits,
        aiReferralHits: outcome.write.aiReferralHits,
        aiUserFetchHits: outcome.write.aiUserFetchHits,
      },
    })
    return summary(outcome.source.id, outcome.sourceCreated, recorded.through, { claim: outcome.claim, write: outcome.write })
  }))

  // POST /projects/:name/traffic/sources/:id/sync
  //
  // Source-type-agnostic shell. The handler resolves the source row, sets up
  // the run row and shared error path, then dispatches to one of two
  // per-source adapters that each return `{ events, nextCursor? }`. Cloud Run
  // uses a clamped time window; WordPress pages through an opaque cursor.
  // Everything from dedupe through rollup transaction to telemetry/audit log
  // is shared.
  app.post<{
    Params: { name: string; id: string }
    Body: { sinceMinutes?: number }
  }>('/projects/:name/traffic/sources/:id/sync', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const initialSourceRow = app.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.id, request.params.id))
      .get()
    if (!initialSourceRow || initialSourceRow.projectId !== project.id) {
      throw notFound('Traffic source', request.params.id)
    }
    if (initialSourceRow.sourceType === TrafficSourceTypes['generic-log']) {
      throw trafficLogSourceNotPulled(initialSourceRow.id, project.name, 'sync')
    }
    let sourceRow: typeof trafficSources.$inferSelect = initialSourceRow
    const queueConfig = sourceRow.sourceType === TrafficSourceTypes.cloudflare
      ? parseQueuePullCloudflareSourceConfig(sourceRow.configJson)
      : null
    if (queueConfig) {
      if (sourceRow.status !== TrafficSourceStatuses.connected) {
        throw validationError('Cloudflare Queue source must be active before it can sync')
      }
      const credential = opts.cloudflareTrafficCredentialStore?.getConnectionBySourceId(sourceRow.id)
      if (!credential || credential.deliveryMode !== 'queue-pull'
        || credential.projectName !== project.name
        || typeof credential.apiToken !== 'string' || credential.apiToken.trim().length === 0
        || credential.accountId !== queueConfig.accountId
        || credential.queueId !== queueConfig.queueId
        || credential.queueName !== queueConfig.queueName
        || credential.retentionSeconds !== queueConfig.retentionSeconds) {
        throw validationError('Cloudflare Queue credential is not configured for this source')
      }
      const queueClient: CloudflareQueueClientOptions = {
        accountId: credential.accountId, queueId: credential.queueId, apiToken: credential.apiToken,
      }
      const now = new Date().toISOString()
      const leaseOwner = crypto.randomUUID()
      if (!tryClaimTrafficSyncLease({
        db: app.db, sourceId: sourceRow.id, owner: leaseOwner, now, ttlMs: CLOUDFLARE_QUEUE_SYNC_LEASE_TTL_MS,
      })) {
        throw operationInProgress('Cloudflare Queue source sync is already in progress', { sourceId: sourceRow.id })
      }
      const runId = crypto.randomUUID()
      const startedAt = new Date().toISOString()
      const startedMs = Date.now()
      let acceptedEvents = 0
      let selfTrafficExcluded = 0
      let crawlerHits = 0
      let aiUserFetchHits = 0
      let aiUserFetchLikelyFakeHits = 0
      let aiUserFetchBrowserNonPageHits = 0
      let aiReferralHits = 0
      let unknownHits = 0
      let crawlerBucketRows = 0
      let aiUserFetchBucketRows = 0
      let aiReferralBucketRows = 0
      let sampleRows = 0
      let committedAt = startedAt
      let remainingBacklogCount = 0
      // Batches committed and acknowledged; a later failure keeps them.
      let completedBatches = 0
      // What the drain did, recorded on the run so the stop reason can be read later.
      let pulls = 0
      let emptyPulls = 0
      let messagesPulled = 0
      let messagesAcknowledged = 0
      let poisonMessages = 0
      let skippedUnleasedMessages = 0
      let duplicateEvents = 0
      let logImportCoveredEvents = 0
      let backlogAtFirstPull: number | null = null
      let backlogAtLastPull: number | null = null
      const drainSummary = (stopReason: CloudflareQueueDrainStopReason): CloudflareQueueDrainSummary => ({
        type: 'cloudflare-queue', queueId: queueConfig.queueId, stopReason, pulls, emptyPulls, messagesPulled, messagesAcknowledged,
        poisonMessages, skippedUnleasedMessages, acceptedEvents, duplicateEvents, logImportCoveredEvents,
        backlogAtFirstPull, backlogAtLastPull, elapsedMs: Date.now() - startedMs,
      })
      const finishSync = (
        status: (typeof RunStatuses)['completed' | 'partial'],
        error: string | null,
        stopReason: CloudflareQueueDrainStopReason,
      ): TrafficSyncResponse => {
        const queueDrain = drainSummary(stopReason)
        app.db.update(runs).set({ status, finishedAt: committedAt, syncSummary: queueDrain, ...(error ? { error } : {}) })
          .where(eq(runs.id, runId)).run()
        writeAuditLog(app.db, {
          projectId: project.id, actor: 'api', action: 'traffic.cloudflare.queue-synced',
          entityType: 'traffic_source', entityId: sourceRow.id,
        })
        logBrowserAgentNonPageHits(request.log, { sourceId: sourceRow.id, runId, hits: aiUserFetchBrowserNonPageHits })
        logLogImportCoveredEvents(request.log, { sourceId: sourceRow.id, runId, events: logImportCoveredEvents })
        try {
          opts.onTrafficSynced?.({
            status: 'completed', sourceType: sourceRow.sourceType, sourceId: sourceRow.id,
            pulledEvents: acceptedEvents, selfTrafficExcluded,
            crawlerHits, aiUserFetchHits, aiReferralHits,
            durationMs: Date.now() - startedMs,
          })
        } catch { /* telemetry never blocks Queue acknowledgement */ }
        return {
          sourceId: sourceRow.id, runId, syncedAt: committedAt, pulledEvents: acceptedEvents,
          selfTrafficExcluded, crawlerHits, aiUserFetchHits, aiUserFetchLikelyFakeHits, aiUserFetchBrowserNonPageHits, aiReferralHits, unknownHits,
          crawlerBucketRows, aiUserFetchBucketRows, aiReferralBucketRows, sampleRows,
          remainingBacklogCount,
          queueDrain,
          logImportCoveredEvents,
          windowStart: startedAt, windowEnd: committedAt,
        }
      }
      try {
        app.db.insert(runs).values({
          id: runId, projectId: project.id, kind: RunKinds['traffic-sync'], status: RunStatuses.running,
          trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['traffic-sync'], sourceRow.id), sourceId: sourceRow.id, startedAt, createdAt: startedAt,
        }).run()
        const canonicalHost = resolveCloudflareWorkerRouteHost(project.canonicalDomain)
        const drainDeadlineMs = startedMs + cloudflareQueueSyncDeadlineMs
        let consecutiveEmptyPulls = 0
        let stopReason: CloudflareQueueDrainStopReason | null = null
        // Receipt lifetimes matter only once a batch carries events, so the
        // retention read waits for that and runs at most once per sync.
        let receiptPolicy: Promise<QueueReceiptPolicy> | null = null
        const resolveReceiptPolicy = () => receiptPolicy ??= loadQueueReceiptPolicy(
          app.db,
          sourceRow.id,
          () => readQueueRetentionSeconds({ ...queueClient, maxRetries: 0, timeoutMs: CLOUDFLARE_QUEUE_RETENTION_READ_TIMEOUT_MS }),
          (fields, message) => request.log.warn({ sourceId: sourceRow.id, ...fields }, message),
        )
        // Drain while Cloudflare reports a backlog, until the deadline; the
        // pull cap is only a safety net behind it.
        for (let batch = 0; batch < cloudflareQueueMaxBatches && (batch === 0 || Date.now() < drainDeadlineMs); batch += 1) {
          if (!tryClaimTrafficSyncLease({
            db: app.db, sourceId: sourceRow.id, owner: leaseOwner, now: new Date().toISOString(),
            ttlMs: CLOUDFLARE_QUEUE_SYNC_LEASE_TTL_MS,
          })) throw new Error('Queue sync lease was lost')
          const pulled = await pullQueueMessages(queueClient, {
            batchSize: CLOUDFLARE_QUEUE_BATCH_SIZE,
            visibilityTimeoutMs: CLOUDFLARE_QUEUE_VISIBILITY_TIMEOUT_MS,
          })
          remainingBacklogCount = pulled.messageBacklogCount
          pulls += 1
          if (pulled.messages.length === 0) emptyPulls += 1
          messagesPulled += pulled.messages.length
          skippedUnleasedMessages += pulled.skippedUnleasedMessageCount
          backlogAtFirstPull ??= pulled.messageBacklogCount
          backlogAtLastPull = pulled.messageBacklogCount
          if (pulled.skippedUnleasedMessageCount > 0) {
            request.log.warn({
              sourceId: sourceRow.id,
              skippedUnleasedMessageCount: pulled.skippedUnleasedMessageCount,
            }, 'Skipped unacknowledgeable Cloudflare Queue messages; they remain eligible for redelivery')
          }
          const validLeases: string[] = []
          const poisonLeases: string[] = []
          const batches: CloudflareWorkerIngestRequest[] = []
          for (const message of pulled.messages) {
            if (message.contentType === 'poison') {
              poisonLeases.push(message.leaseId)
              request.log.warn({ sourceId: sourceRow.id, messageId: message.id, reason: message.reason },
                'Dropping malformed Cloudflare Queue message')
              continue
            }
            // The generated Worker is a JSON producer. Do not infer JSON from
            // a text body: an alternate producer must opt into the same wire
            // contract explicitly, otherwise ACK/drop the leased poison once.
            if (message.contentType !== 'json') {
              poisonLeases.push(message.leaseId)
              request.log.warn({
                sourceId: sourceRow.id,
                messageId: message.id,
                contentType: message.contentType,
                reason: 'unsupported-content-type',
              }, 'Dropping Cloudflare Queue message with an unsupported content type')
              continue
            }
            const parsedBatch = cloudflareWorkerIngestRequestSchema.safeParse(message.body)
            if (!parsedBatch.success) {
              poisonLeases.push(message.leaseId)
              request.log.warn({ sourceId: sourceRow.id, messageId: message.id },
                'Dropping Cloudflare Queue message with an invalid Canonry batch')
              continue
            }
            if (parsedBatch.data.events.some(event => normalizeCloudflareEventHost(event.host) !== canonicalHost)) {
              poisonLeases.push(message.leaseId)
              request.log.warn({ sourceId: sourceRow.id, messageId: message.id },
                'Dropping Cloudflare Queue message for another host')
              continue
            }
            batches.push(parsedBatch.data)
            validLeases.push(message.leaseId)
          }
          poisonMessages += poisonLeases.length
          const delivery = normalizeWorkerBatches(batches)
          const workerVersion = batches.at(-1)?.workerVersion
          const policy = delivery.events.length > 0 ? await resolveReceiptPolicy() : null
          committedAt = new Date().toISOString()
          const writeResult = writeTrafficEventBatch({
            journeyKeySecret: opts.journeyKeySecret,
            onJourneyError: () => { app.log.error({ sourceId: sourceRow.id }, 'AI visitor journey write failed during queue drain') },
            db: app.db, projectId: project.id, sourceId: sourceRow.id, ...delivery,
            receivedAt: committedAt,
            receiptTtlMs: policy ? policy.ttlMsAt(committedAt) : CLOUDFLARE_QUEUE_RECEIPT_TTL_MS,
            sampleLimit,
            validateSource: latest => {
              if (!latest || latest.projectId !== project.id
                || latest.status !== TrafficSourceStatuses.connected
                || latest.syncLeaseOwner !== leaseOwner
                || !isDeepStrictEqual(latest.configJson, sourceRow.configJson)) {
                throw validationError('Cloudflare Queue source is no longer active')
              }
            },
            sourceUpdate: {
              status: TrafficSourceStatuses.connected, lastSyncedAt: committedAt, lastError: null,
              queueBacklogCount: remainingBacklogCount, queueBacklogObservedAt: committedAt,
              ...(workerVersion ? { lastWorkerVersion: workerVersion } : {}), updatedAt: committedAt,
            },
          })
          // Ack this <=100-message lease batch only after its receipt+rollup commit.
          if (validLeases.length > 0 || poisonLeases.length > 0) {
            // A Queue ACK may retry transient 429/5xx responses. Renew right
            // before it starts so the source lease covers the entire ACK
            // attempt rather than only the preceding pull/commit work.
            if (!tryClaimTrafficSyncLease({
              db: app.db, sourceId: sourceRow.id, owner: leaseOwner,
              now: new Date().toISOString(), ttlMs: CLOUDFLARE_QUEUE_SYNC_LEASE_TTL_MS,
            })) throw new Error('Queue sync lease was lost before acknowledgement')
            const latestSource = app.db.select().from(trafficSources)
              .where(eq(trafficSources.id, sourceRow.id)).get()
            if (!latestSource
              || latestSource.projectId !== project.id
              || latestSource.status !== TrafficSourceStatuses.connected
              || latestSource.syncLeaseOwner !== leaseOwner
              || !isDeepStrictEqual(latestSource.configJson, sourceRow.configJson)) {
              throw validationError('Cloudflare Queue source was reconfigured before acknowledgement')
            }
            const ackResult = await ackQueueMessages(queueClient, { acks: [...validLeases, ...poisonLeases] })
            messagesAcknowledged += validLeases.length + poisonLeases.length
            if (ackResult.warningCount > 0) {
              request.log.warn({
                sourceId: sourceRow.id,
                warningCount: ackResult.warningCount,
              }, 'Cloudflare Queue acknowledgement completed with warnings')
            }
          }
          acceptedEvents += writeResult.acceptedEvents
          duplicateEvents += writeResult.duplicateEvents
          logImportCoveredEvents += writeResult.logImportCoveredEvents
          selfTrafficExcluded += writeResult.selfTrafficExcluded
          crawlerHits += writeResult.crawlerHits
          aiUserFetchHits += writeResult.aiUserFetchHits
          aiUserFetchLikelyFakeHits += writeResult.aiUserFetchLikelyFakeHits
          aiUserFetchBrowserNonPageHits += writeResult.aiUserFetchBrowserNonPageHits
          aiReferralHits += writeResult.aiReferralHits
          unknownHits += writeResult.unknownHits
          crawlerBucketRows += writeResult.crawlerBucketRows
          aiUserFetchBucketRows += writeResult.aiUserFetchBucketRows
          aiReferralBucketRows += writeResult.aiReferralBucketRows
          sampleRows += writeResult.sampleRows
          completedBatches += 1
          // A short-poll pull can return a partial batch while a large backlog
          // waits, so a partial batch does not end the drain.
          if (remainingBacklogCount === 0) {
            stopReason = CloudflareQueueDrainStopReasons['backlog-empty']
            break
          }
          if (pulled.messages.length === 0) {
            // Only unacknowledgeable entries and fewer than a full batch:
            // nothing else is waiting to be leased.
            if (pulled.skippedUnleasedMessageCount > 0 && pulled.skippedUnleasedMessageCount < CLOUDFLARE_QUEUE_BATCH_SIZE) {
              stopReason = CloudflareQueueDrainStopReasons['unleased-only']
              break
            }
            consecutiveEmptyPulls = pulled.skippedUnleasedMessageCount === 0 ? consecutiveEmptyPulls + 1 : 0
            if (consecutiveEmptyPulls > 0) {
              // Cloudflare answers a pull empty now and then while messages
              // wait. With a full batch or more waiting, wait a little longer
              // after each empty pull and stop only when every wait came back
              // empty. Less than a full batch is mostly what arrived during
              // the drain: one quick retry, then the next sync takes it, so
              // the drain never chases a trickle of new messages.
              const waits = remainingBacklogCount >= CLOUDFLARE_QUEUE_BATCH_SIZE ? cloudflareQueueEmptyPullBackoffMs : [0]
              if (consecutiveEmptyPulls > waits.length) {
                stopReason = CloudflareQueueDrainStopReasons['empty-pulls']
                break
              }
              const waitMs = waits[consecutiveEmptyPulls - 1]!
              if (waitMs > 0) {
                if (waitMs >= drainDeadlineMs - Date.now()) {
                  stopReason = CloudflareQueueDrainStopReasons.deadline
                  break
                }
                await new Promise(resolve => setTimeout(resolve, waitMs))
              }
            }
          } else {
            consecutiveEmptyPulls = 0
          }
        }
        // The loop ran out: every pass completed, so either the pull cap or the deadline ended it.
        stopReason ??= completedBatches >= cloudflareQueueMaxBatches
          ? CloudflareQueueDrainStopReasons['batch-cap']
          : CloudflareQueueDrainStopReasons.deadline
        return finishSync(RunStatuses.completed, null, stopReason)
      } catch (error) {
        const failedAt = new Date().toISOString()
        const safeError = error instanceof CloudflareQueueApiError
          ? error.message
          : 'Cloudflare Queue sync failed; retry the active source.'
        if (completedBatches > 0) {
          // Earlier batches were committed and acknowledged. Keep them: the
          // run is partial, and the next sync continues from the Queue.
          request.log.warn({ sourceId: sourceRow.id, completedBatches, error: safeError },
            'Cloudflare Queue sync stopped after saving some batches')
          return finishSync(RunStatuses.partial, safeError, CloudflareQueueDrainStopReasons.error)
        }
        try {
          opts.onTrafficSynced?.({
            status: 'failed', sourceType: sourceRow.sourceType, sourceId: sourceRow.id,
            pulledEvents: 0, selfTrafficExcluded: 0, crawlerHits: 0, aiUserFetchHits: 0, aiReferralHits: 0,
            durationMs: Date.now() - startedMs,
            // A 401/403 is the stored API token; any other Queue API answer is the pull.
            errorCode: error instanceof CloudflareQueueApiError
              ? (error.status === 401 || error.status === 403 ? 'PROVIDER_AUTH' : 'PROVIDER_PULL')
              : 'INTERNAL',
          })
        } catch { /* telemetry never blocks the failure path */ }
        app.db.transaction((tx) => {
          tx.update(runs).set({
            status: RunStatuses.failed, error: safeError, finishedAt: failedAt,
            syncSummary: drainSummary(CloudflareQueueDrainStopReasons.error),
          }).where(eq(runs.id, runId)).run()
          const latestSource = tx.select().from(trafficSources)
            .where(eq(trafficSources.id, sourceRow.id)).get()
          if (latestSource
            && latestSource.status === TrafficSourceStatuses.connected
            && latestSource.syncLeaseOwner === leaseOwner
            && isDeepStrictEqual(latestSource.configJson, sourceRow.configJson)) {
            tx.update(trafficSources).set({ lastError: safeError, updatedAt: failedAt })
              .where(and(
                eq(trafficSources.id, sourceRow.id),
                eq(trafficSources.status, TrafficSourceStatuses.connected),
                eq(trafficSources.syncLeaseOwner, leaseOwner),
              )).run()
          }
        })
        throw providerError(safeError)
      } finally {
        releaseTrafficSyncLease({
          db: app.db, sourceId: sourceRow.id, owner: leaseOwner, now: new Date().toISOString(),
        })
      }
    }
    if (
      sourceRow.sourceType !== TrafficSourceTypes['cloud-run']
      && sourceRow.sourceType !== TrafficSourceTypes.wordpress
      && sourceRow.sourceType !== TrafficSourceTypes.vercel
    ) {
      throw validationError(
        `Sync for source type "${sourceRow.sourceType}" is not implemented yet — only cloud-run, wordpress, and vercel are supported in v1.`,
      )
    }
    const hasConnectedSibling = sourceRow.status === TrafficSourceStatuses.error
      && app.db.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .some(row => row.id !== sourceRow.id && row.status === TrafficSourceStatuses.connected)
    if (
      sourceRow.status === TrafficSourceStatuses.paused
      || sourceRow.status === TrafficSourceStatuses.archived
      || hasConnectedSibling
    ) {
      throw validationError('Traffic source must be active before it can sync')
    }

    // Every pull sync claims the source lease before inserting the run or
    // reserving a window, so a loser performs no provider I/O and cannot
    // poison the winner's source generation on failure. WordPress needs it
    // because its continuation state is durable; Cloud Run and Vercel need it
    // so a scheduled tick waits out a running backfill, which holds the same
    // lease, instead of committing into the window the backfill replaces.
    const cloudRunCredential = sourceRow.sourceType === TrafficSourceTypes['cloud-run']
      ? requireCloudRunSourceCredential(sourceRow, project.name) : undefined
    const privatePaths = sourceRow.sourceType === TrafficSourceTypes.vercel ? sourcePrivatePaths(sourceRow) : []
    const isWordpressSource = sourceRow.sourceType === TrafficSourceTypes.wordpress
    const syncLeaseOwner = crypto.randomUUID()
    if (!tryClaimTrafficSyncLease({
      db: app.db,
      sourceId: sourceRow.id,
      owner: syncLeaseOwner,
      now: new Date().toISOString(),
      ttlMs: isWordpressSource ? WORDPRESS_SYNC_LEASE_TTL_MS : PULL_SYNC_LEASE_TTL_MS,
    })) {
      throw operationInProgress(
        isWordpressSource
          ? 'WordPress source sync is already in progress'
          : 'A sync or backfill is already running for this traffic source',
        { sourceId: sourceRow.id },
      )
    }

    try {
    // A new pull uses the sync-start instant as its exclusive upper bound. A
    // resumed WordPress continuation replaces `windowEnd` with its persisted
    // boundary so every retry pages through one finite interval exactly.
    const syncWindowEnd = new Date()
    let windowEnd = syncWindowEnd
    const startedAt = syncWindowEnd.toISOString()
    const syncStartedAtMs = syncWindowEnd.getTime()
    const runId = crypto.randomUUID()
    app.db
      .insert(runs)
      .values({
        id: runId,
        projectId: project.id,
        kind: RunKinds['traffic-sync'],
        status: RunStatuses.running,
        trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['traffic-sync'], sourceRow.id),
        sourceId: sourceRow.id,
        startedAt,
        createdAt: startedAt,
      })
      .run()

    const markFailed = (msg: string, errorCode: TrafficSyncedEvent['errorCode']) => {
      const failedAt = new Date().toISOString()
      app.db.transaction((tx) => {
        tx
          .update(runs)
          .set({ status: RunStatuses.failed, error: msg, finishedAt: failedAt })
          .where(eq(runs.id, runId))
          .run()
        const latestSource = tx.select().from(trafficSources)
          .where(eq(trafficSources.id, sourceRow.id)).get()
        // A cutover may have paused or reconfigured this source while the
        // provider call was in flight. Preserve that newer lifecycle state.
        if (latestSource?.status === TrafficSourceStatuses.connected
          && isSameTrafficSourceGeneration(latestSource, sourceRow)
          && latestSource.syncLeaseOwner === syncLeaseOwner) {
          tx
            .update(trafficSources)
            .set({ status: TrafficSourceStatuses.error, lastError: msg, updatedAt: failedAt })
            .where(eq(trafficSources.id, sourceRow.id))
            .run()
        }
      })
      // Fire-and-forget: never let a telemetry hook take down the sync.
      try {
        opts.onTrafficSynced?.({
          status: 'failed',
          sourceType: sourceRow.sourceType,
          sourceId: sourceRow.id,
          pulledEvents: 0,
          selfTrafficExcluded: 0,
          crawlerHits: 0,
          aiUserFetchHits: 0,
          aiReferralHits: 0,
          durationMs: Date.now() - syncStartedAtMs,
          errorCode,
        })
      } catch {
        // swallow — never block on telemetry
      }
    }

    const renewWordpressLease = () => {
      if (!isWordpressSource) return
      if (!tryClaimTrafficSyncLease({
        db: app.db,
        sourceId: sourceRow.id,
        owner: syncLeaseOwner,
        now: new Date().toISOString(),
        ttlMs: WORDPRESS_SYNC_LEASE_TTL_MS,
      })) {
        throw new Error('WordPress sync lease was lost')
      }
    }

    // Per-source dispatch: each branch validates its own credential store and
    // pulls events. windowStart and windowEnd bound both Cloud Run and
    // WordPress pulls; WordPress additionally uses an opaque cursor to resume
    // a partial drain inside that interval. nextCursor is only set by WP.
    let windowStart: Date
    let allEvents: NormalizedTrafficRequest[]
    let nextCursor: string | undefined
    let auditAction: AuditAction
    // The instant `lastSyncedAt` advances to on success. Defaults to windowEnd
    // (the pull's upper bound); the Vercel branch lowers it to the partial
    // boundary when an adaptive drain stops at its deadline mid-window.
    let effectiveWindowEnd = windowEnd

    if (cloudRunCredential) {
      auditAction = 'traffic.cloud-run.synced'
      const { gcpProjectId, serviceName, location } = cloudRunCredential

      const requestedMinutes = request.body?.sinceMinutes
      const windowMinutes = Number.isFinite(requestedMinutes) && requestedMinutes && requestedMinutes > 0
        ? Math.floor(requestedMinutes)
        : syncWindowMinutes

      // Never pull before the last committed window or a new source's
      // explicitly selected collection start.
      const requestedStartMs = windowEnd.getTime() - windowMinutes * 60_000
      const lowerBound = sourceRow.lastSyncedAt ?? (sourceRow.configJson.startFromNow === true ? sourceRow.createdAt : null)
      const lowerBoundMs = lowerBound
        ? new Date(lowerBound).getTime()
        : Number.NEGATIVE_INFINITY
      windowStart = new Date(
        Math.min(windowEnd.getTime(), Math.max(requestedStartMs, lowerBoundMs)),
      )

      let accessToken: string
      try {
        accessToken = await resolveAccessToken(cloudRunCredential)
      } catch (e) {
        const msg = describeError(e)
        markFailed(msg, 'PROVIDER_AUTH')
        throw providerError(`Failed to resolve Cloud Run access token: ${msg}`)
      }

      // The adapter's bounded history scan starts with the newest logs.
      // A source with a collection start uses the incremental pull strategy.
      const isFirstSync = !lowerBound
      try {
        const page = await pullEvents(accessToken, {
          gcpProjectId,
          serviceName,
          location,
          startTime: windowStart.toISOString(),
          endTime: windowEnd.toISOString(),
          pageSize,
          maxPages,
          firstSync: isFirstSync,
          requestUrlSubstrings: [project.canonicalDomain],
        })
        allEvents = page.events
      } catch (e) {
        const msg = describeError(e)
        markFailed(msg, 'PROVIDER_PULL')
        throw providerError(`Cloud Run pull failed: ${msg}`)
      }
    } else if (sourceRow.sourceType === TrafficSourceTypes.wordpress) {
      // WordPress traffic-logger adapter. Every pull is a reserved half-open
      // window, with an opaque cursor only for pagination inside it. Keep its
      // lower and upper bounds fixed while a page cap leaves a cursor behind;
      // otherwise the next cursor+window query could skip or chase events.
      auditAction = 'traffic.wordpress.synced'
      const credentialStore = opts.wordpressTrafficCredentialStore
      if (!credentialStore) {
        throw validationError('WordPress traffic credential storage is not configured for this deployment')
      }
      const credential = credentialStore.getConnection(project.name)
      if (!credential) {
        // Audit log + markFailed would over-rotate the source row; this is a
        // user-config error before any pull happens, so the global handler's
        // validationError envelope is the right surface.
        app.db
          .delete(runs)
          .where(eq(runs.id, runId))
          .run()
        throw notConnectedRefusal(validationError, `No WordPress credential found for project "${project.name}".`, 'traffic-wordpress', project.name)
      }

      // A cursor written by the old unbounded sync has no recorded upper
      // boundary, so its already-advanced `lastSyncedAt` is not a valid
      // lower bound. Refuse that ambiguous legacy state rather than silently
      // skipping its undrained middle or replaying it without a window.
      if (sourceRow.lastCursor && !sourceRow.wordpressPendingUntil) {
        const message = 'WordPress source has a legacy continuation cursor without a bounded pending window. Reset it explicitly before resuming sync.'
        markFailed(message, 'INTERNAL')
        throw validationError(message)
      }

      if (sourceRow.wordpressPendingUntil) {
        // Resume a previously reserved finite window exactly. This also
        // covers a transient failure before its first page committed: there
        // is no cursor yet, but reusing the same bounds prevents a retry from
        // sliding the intended coverage forward.
        const pendingStartMs = sourceRow.lastSyncedAt
          ? Date.parse(sourceRow.lastSyncedAt)
          : Number.NaN
        const pendingEndMs = Date.parse(sourceRow.wordpressPendingUntil)
        if (!Number.isFinite(pendingStartMs)
          || !Number.isFinite(pendingEndMs)
          || pendingStartMs >= pendingEndMs
          || pendingEndMs > syncWindowEnd.getTime()) {
          const message = 'WordPress source has an invalid pending sync window. Reset it explicitly before resuming sync.'
          markFailed(message, 'INTERNAL')
          throw validationError(message)
        }
        windowStart = new Date(pendingStartMs)
        windowEnd = new Date(pendingEndMs)
        effectiveWindowEnd = windowEnd
      } else {
        const requestedMinutes = request.body?.sinceMinutes
        const hasExplicitWindow = Number.isFinite(requestedMinutes)
          && requestedMinutes !== undefined
          && requestedMinutes > 0
        const windowMinutes = hasExplicitWindow
          ? Math.floor(requestedMinutes)
          : DEFAULT_WP_SYNC_WINDOW_MINUTES
        const requestedStartMs = syncWindowEnd.getTime() - windowMinutes * 60_000
        const lastSyncedMs = sourceRow.lastSyncedAt
          ? new Date(sourceRow.lastSyncedAt).getTime()
          : Number.NEGATIVE_INFINITY
        windowStart = new Date(
          Math.min(syncWindowEnd.getTime(), Math.max(requestedStartMs, lastSyncedMs)),
        )
        const windowStartIso = windowStart.toISOString()
        const windowEndIso = windowEnd.toISOString()

        // Reserve the complete window before the provider call. A retry after
        // an upstream failure therefore uses identical bounds, and a capped
        // drain persists a cursor whose lower and upper limits are both known.
        const reservedAt = new Date().toISOString()
        // Take SQLite's write reservation before the generation read. A
        // deferred transaction lets two API processes both read the old row,
        // then makes the loser fail with SQLITE_BUSY_SNAPSHOT instead of
        // returning the ordinary stale-generation retry response.
        const reservedSource = app.db.transaction((tx) => {
          const latestSource = tx.select().from(trafficSources)
            .where(eq(trafficSources.id, sourceRow.id)).get()
          if (!latestSource
            || !isAuthoritativeTrafficSource(tx, latestSource)
            || !isSameTrafficSourceGeneration(latestSource, sourceRow)
            || latestSource.syncLeaseOwner !== syncLeaseOwner
            || latestSource.lastCursor
            || latestSource.wordpressPendingUntil) return undefined
          tx.update(trafficSources)
            .set({
              lastSyncedAt: windowStartIso,
              wordpressPendingUntil: windowEndIso,
              updatedAt: reservedAt,
            })
            .where(eq(trafficSources.id, sourceRow.id))
            .run()
          return tx.select().from(trafficSources)
            .where(eq(trafficSources.id, sourceRow.id)).get()
        }, { behavior: 'immediate' })
        if (!reservedSource) {
          const message = 'Traffic source changed while reserving the WordPress sync window; retry the sync.'
          markFailed(message, 'INTERNAL')
          throw validationError(message)
        }
        sourceRow = reservedSource
      }
      const windowStartIso = windowStart.toISOString()
      const windowEndIso = windowEnd.toISOString()

      const wpPageSize = opts.defaultWordpressPageSize ?? DEFAULT_WP_PAGE_SIZE
      const wpMaxPages = opts.defaultWordpressMaxPages ?? DEFAULT_WP_MAX_PAGES

      // Re-validate the persisted baseUrl on every sync, so a host that now
      // resolves to a private address fails the sync before any pull. Each
      // per-page fetch below goes through the guarded fetch, which checks the
      // address again and dials only that address, so DNS rebinding between
      // pages, or a redirect, can't carry Basic-auth creds to a metadata or
      // RFC1918 host.
      try {
        renewWordpressLease()
        await assertWordpressTargetAllowed(credential.baseUrl)
      } catch (e) {
        const msg = describeError(e)
        markFailed(msg, 'PROVIDER_PULL')
        throw e
      }

      const collected: NormalizedTrafficRequest[] = []
      let cursor: string | undefined = sourceRow.lastCursor ?? undefined
      try {
        for (let page = 0; page < wpMaxPages; page += 1) {
          renewWordpressLease()
          const pageResult = await pullWordpressEvents({
            baseUrl: credential.baseUrl,
            username: credential.username,
            applicationPassword: credential.applicationPassword,
            cursor,
            pageSize: wpPageSize,
            maxPages: 1,
            since: windowStartIso,
            until: windowEndIso,
            fetchImpl: wordpressTrafficFetch,
          })
          collected.push(...pageResult.events)
          const previousCursor = cursor
          cursor = pageResult.nextCursor
          // A terminal plugin page has `has_more=false` and no cursor. Clear
          // any stale value defensively so the next sync starts at the bounded
          // watermark instead of replaying a historical cursor.
          if (!pageResult.hasMore) {
            cursor = undefined
            break
          }
          // A continuation is useful only with a new cursor. Fail before the
          // rollup transaction if the endpoint claims more events but cannot
          // provide one, because advancing the watermark would lose them.
          if (!cursor || cursor === previousCursor) {
            throw new Error('WordPress traffic endpoint returned has_more without a new continuation cursor')
          }
        }
        allEvents = collected
        nextCursor = cursor
      } catch (e) {
        // Stored as the run's and the source's error, which health alerts quote.
        const msg = redactKnownSecrets(describeError(e), wordpressRedactionValues(credential.username, credential.applicationPassword))
        markFailed(msg, 'PROVIDER_PULL')
        // The stored URL now resolves to a refused address: the same 400 the
        // check above gives. A refused redirect is the site's failure.
        if (e instanceof EgressRefusedError && !e.redirected) throw validationError(`WordPress baseUrl rejected: ${msg}`)
        throw providerError(`WordPress pull failed: ${msg}`)
      }
    } else {
      // Vercel `request-logs` adapter. Pulls the full `[windowStart,
      // windowEnd]` time window. Vercel paginates by page number with no
      // resumable cursor, so a dense window is drained in adaptive time
      // sub-windows: `drainVercelTrafficEvents` narrows the span until each
      // slice fits the per-sub-window page budget, deduping by eventId. If
      // Vercel can only serve a retained tail, the sync fails before commit so
      // `lastSyncedAt` never advances across missing history.
      auditAction = 'traffic.vercel.synced'
      const credentialStore = opts.vercelTrafficCredentialStore
      if (!credentialStore) {
        app.db.delete(runs).where(eq(runs.id, runId)).run()
        throw validationError('Vercel traffic credential storage is not configured for this deployment')
      }
      const credential = credentialStore.getConnection(project.name)
      if (!credential) {
        // User-config error before any pull happens — the global handler's
        // validationError envelope is the right surface. Drop the run row so
        // it doesn't linger as 'running'.
        app.db.delete(runs).where(eq(runs.id, runId)).run()
        throw notConnectedRefusal(validationError, `No Vercel credential found for project "${project.name}".`, 'traffic-vercel', project.name)
      }

      const config = parseSourceConfig(sourceRow)
      const vercelProjectId = (config.projectId as string | undefined) ?? credential.projectId
      const vercelTeamId = (config.teamId as string | undefined) ?? credential.teamId
      const vercelEnvironment = (config.environment as 'production' | 'preview' | undefined)
        ?? credential.environment

      const requestedMinutes = request.body?.sinceMinutes
      const windowMinutes = Number.isFinite(requestedMinutes) && requestedMinutes && requestedMinutes > 0
        ? Math.floor(requestedMinutes)
        : syncWindowMinutes

      // Clamp windowStart forward to lastSyncedAt so back-to-back syncs don't
      // re-pull the previous window and double-count via the `hits + ?` upsert.
      const requestedStartMs = windowEnd.getTime() - windowMinutes * 60_000
      const lastSyncedMs = sourceRow.lastSyncedAt
        ? new Date(sourceRow.lastSyncedAt).getTime()
        : Number.NEGATIVE_INFINITY
      const clampedStartMs = Math.min(windowEnd.getTime(), Math.max(requestedStartMs, lastSyncedMs))
      // Cap how far back one sync reaches. A watermark that drifted past the cap
      // (source idle while its schedule was paused/missing) would otherwise make
      // the adaptive drain grind through days of sub-windows in a single sync.
      // Skipping the pre-cap span is surfaced, not silent — a backfill recovers it.
      const cappedStartMs = Math.max(clampedStartMs, windowEnd.getTime() - VERCEL_MAX_SYNC_WINDOW_MS)
      if (cappedStartMs > clampedStartMs) {
        // Persist the skip. The warning alone is not enough: once the sync
        // commits, the watermark advances and current lag looks normal again,
        // so a check that reads only lag would call this source healthy a cycle
        // later while a hole in its history stays unrecovered. Keep the NEWEST
        // skipped instant so repeated skips do not understate the gap.
        const previousSkip = sourceRow.skippedThroughAt ? Date.parse(sourceRow.skippedThroughAt) : Number.NaN
        const skippedThrough = Number.isFinite(previousSkip)
          ? new Date(Math.max(previousSkip, cappedStartMs))
          : new Date(cappedStartMs)
        app.db
          .update(trafficSources)
          .set({ skippedThroughAt: skippedThrough.toISOString() })
          .where(eq(trafficSources.id, sourceRow.id))
          .run()
        request.log.warn(
          {
            sourceId: sourceRow.id,
            requestedStart: new Date(clampedStartMs).toISOString(),
            cappedStart: new Date(cappedStartMs).toISOString(),
          },
          'Vercel sync window exceeded the max single-sync span; clamped the start forward '
            + '(older traffic skipped — run a backfill to recover it)',
        )
      }
      windowStart = new Date(cappedStartMs)

      try {
        const drained = await drainVercelTrafficEvents({
          pull: pullVercelEvents,
          token: credential.token,
          projectId: vercelProjectId,
          teamId: vercelTeamId,
          environment: vercelEnvironment,
          startDate: windowStart.getTime(),
          endDate: windowEnd.getTime(),
          pagesPerSubWindow: vercelMaxPages,
          maxSubWindows: VERCEL_MAX_SUB_WINDOWS,
          // Bound the drain's wall-clock so a dense/slow window can't run for
          // many minutes. On hit the drain stops and reports how far it got.
          deadlineMs: syncStartedAtMs + vercelSyncDeadlineMs,
        })
        if (drained.retentionClamped) {
          throw vercelRetentionClampError(windowStart.getTime(), drained.effectiveStartMs)
        }
        if (drained.deadlineReached) {
          if (drained.drainedThroughMs <= windowStart.getTime()) {
            // No sub-window completed before the budget elapsed — request-logs is
            // slow or unavailable. Fail (the catch marks the run failed) rather
            // than committing an empty 'completed' window or orphaning a 'running'
            // run; the schedule retries next tick.
            throw new Error(
              `sync exceeded its ${vercelSyncDeadlineMs}ms drain budget without `
                + 'completing any sub-window (request-logs slow or unavailable)',
            )
          }
          // Partial progress: commit what drained and advance `lastSyncedAt` only
          // to there, so the next sync resumes from the boundary instead of
          // re-pulling. The additive rollup makes a partial window safe.
          effectiveWindowEnd = new Date(drained.drainedThroughMs)
          request.log.warn(
            {
              sourceId: sourceRow.id,
              drainedThrough: effectiveWindowEnd.toISOString(),
              requestedEnd: windowEnd.toISOString(),
              subWindows: drained.subWindowCount,
            },
            'Vercel drain hit its time budget; committing the partial window and advancing to it '
              + '— next sync resumes from here',
          )
        }
        if (drained.truncatedSliceCount > 0) {
          // A one-second slice exceeded the page budget and could not be sliced
          // thinner. The drain ingested a sample and advanced rather than
          // wedging the source. Surface it (never silent); the incremental sync
          // is additive so losing the tail of one pathological second is safe.
          request.log.warn(
            {
              sourceId: sourceRow.id,
              truncatedSlices: drained.truncatedSliceCount,
              sliceStarts: drained.truncatedSliceStartsMs.map((ms) => new Date(ms).toISOString()),
            },
            'Vercel drain truncated dense one-second slice(s); ingested a sample and advanced past them',
          )
        }
        if (drained.deadlineSkippedSliceCount > 0) {
          // The drain hit its wall-clock budget while still narrowing a dense or
          // slow slice at the window head and could not drain a single sub-window.
          // Rather than freeze the cursor (which wedges the source — every retry
          // re-hits the same head), it skipped past the head to guarantee forward
          // progress. The skipped span was dropped undrained; surface it (never
          // silent). The additive rollup keeps the rest of the window safe.
          request.log.warn(
            {
              sourceId: sourceRow.id,
              skippedSlices: drained.deadlineSkippedSliceCount,
              sliceStarts: drained.deadlineSkippedSliceStartsMs.map((ms) => new Date(ms).toISOString()),
            },
            'Vercel drain could not narrow a dense/slow head slice within its budget; skipped past it to guarantee progress',
          )
        }
        allEvents = maskPrivateTrafficPaths(drained.events, privatePaths)
      } catch (e) {
        // Stored as the run's and the source's error, which health alerts quote.
        const msg = redactKnownSecrets(describeError(e), credentialRedactionValues(credential.token))
        // A 401/403 is the credential's problem, not the pull's: the token was
        // rejected, or lacks access to this team, project or plan's request
        // logs. Either way every sync fails until the token or its scope
        // changes, like a Cloud Run credential that will not resolve.
        const credentialRefused = e instanceof VercelLogsApiError && (e.status === 401 || e.status === 403)
        markFailed(msg, credentialRefused ? 'PROVIDER_AUTH' : 'PROVIDER_PULL')
        throw providerError(`Vercel pull failed: ${msg}`)
      }
    }

    let crawlerBucketRows = 0
    let aiUserFetchBucketRows = 0
    let aiReferralBucketRows = 0
    let sampleRows = 0
    // These get assigned inside the transaction (after we re-read the row to
    // beat the read-then-write race on concurrent syncs) and read after the
    // transaction commits for the response + telemetry payload.
    let finishedAt = new Date().toISOString()
    let pulledEventsCount = 0
    let logImportCoveredCount = 0
    let selfTrafficExcludedCount = 0
    let crawlerHitsCount = 0
    let aiUserFetchHitsCount = 0
    let aiUserFetchLikelyFakeHitsCount = 0
    let aiUserFetchBrowserNonPageHitsCount = 0
    let aiReferralHitsCount = 0
    let unknownHitsCount = 0

    try {
      renewWordpressLease()
    } catch (e) {
      const msg = describeError(e)
      markFailed(msg, 'INTERNAL')
      throw providerError(`WordPress sync failed: ${msg}`)
    }

    // Serialize the generation check with its writes across API processes.
    // This matches the reservation above: the loser re-reads the first
    // committer's cursor/window state and cleanly aborts its own run.
    const commitOutcome = app.db.transaction((tx) => {
      // Re-read sourceRow inside the txn so a concurrent sync that committed
      // first is visible — otherwise both syncs would dedupe against the same
      // stale lastEventIds and the second commit would clobber the first
      // sync's ring buffer.
      const latestRow = tx
        .select()
        .from(trafficSources)
        .where(eq(trafficSources.id, sourceRow.id))
        .get()
      const latestHasConnectedSibling = tx.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .some(row => row.id !== sourceRow.id && row.status === TrafficSourceStatuses.connected)
      if (!latestRow
        || (latestRow.status !== TrafficSourceStatuses.connected && latestRow.status !== TrafficSourceStatuses.error)
        || latestHasConnectedSibling
        || latestRow.syncLeaseOwner !== syncLeaseOwner
        || !isSameTrafficSourceGeneration(latestRow, sourceRow)) {
        const abortedAt = new Date().toISOString()
        tx.update(runs).set({
          status: RunStatuses.failed,
          error: 'Traffic source was deactivated or reconfigured during sync',
          finishedAt: abortedAt,
        }).where(eq(runs.id, runId)).run()
        return 'source-inactive' as const
      }

      // Cross-sync dedupe: drop events whose normalized eventId was already
      // observed in the previous successful sync. The lastSyncedAt clamp
      // narrows the fetch window, but events with timestamp == lastSyncedAt
      // (boundary second) can still appear in two consecutive pulls.
      const previousIds = latestRow.lastEventIds ?? []
      const seenEventIds = new Set(previousIds)
      const dedupedEvents = seenEventIds.size === 0
        ? allEvents
        : allEvents.filter(e => !seenEventIds.has(e.eventId))

      // Build the next sync's seen-set: new event IDs (newest-first) PREPENDED
      // to the previous seen IDs, deduplicated, capped at MAX_TRACKED_EVENT_IDS.
      // We must retain the previous IDs because Cloud Logging can re-return
      // the same boundary event on more than one subsequent sync; replacing
      // would let it re-enter on the third sync.
      // Self-traffic is always dropped at rollup, so its IDs never need
      // cross-sync deduping — keep them out of the bounded ring so they can't
      // evict real boundary-event IDs.
      const newSorted = dedupedEvents
        .filter(e => !isSelfTraffic(e))
        .sort((a, b) => (a.observedAt < b.observedAt ? 1 : a.observedAt > b.observedAt ? -1 : 0))
        .map(e => e.eventId)
      const merged: string[] = []
      const mergedSet = new Set<string>()
      for (const id of [...newSorted, ...previousIds]) {
        if (mergedSet.has(id)) continue
        mergedSet.add(id)
        merged.push(id)
        if (merged.length >= MAX_TRACKED_EVENT_IDS) break
      }
      const nextEventIds = merged
      // Requests a log import already covers stay the import's, so a sync from
      // an older watermark counts them once.
      const delivered = withoutRequestsLogImportsCovered(tx, project.id, dedupedEvents)
      const countedEvents = delivered.kept
      logImportCoveredCount = delivered.left

      finishedAt = new Date().toISOString()
      const bursts = planScannerBursts(tx, { projectId: project.id, sourceId: sourceRow.id, events: countedEvents, secret: opts.journeyKeySecret })
      saveScannerBursts(tx, { projectId: project.id, sourceId: sourceRow.id, windows: bursts.windows, now: finishedAt })
      const referralArrivals = planAiReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, events: countedEvents, secret: opts.journeyKeySecret })
      saveAiReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, arrivals: referralArrivals.arrivals, now: finishedAt })
      const socialArrivals = planSocialReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, events: countedEvents, secret: opts.journeyKeySecret })
      saveSocialReferralArrivals(tx, { projectId: project.id, sourceId: sourceRow.id, arrivals: socialArrivals.arrivals, now: finishedAt })
      const report = buildTrafficProbeReport(countedEvents, {
        sampleLimit,
        scannerBurstEventIds: bursts.eventIds,
        aiReferralFollowOnEventIds: referralArrivals.followOnEventIds,
        socialReferralFollowOns: socialArrivals.platforms,
      })
      const rawSampleCutoff = enforceRawEventSampleRetention(
        tx,
        sourceRow.id,
        finishedAt,
      )
      pulledEventsCount = report.totals.normalizedEvents
      selfTrafficExcludedCount = report.totals.selfTrafficExcluded
      crawlerHitsCount = report.totals.crawlerHits
      aiUserFetchHitsCount = report.totals.aiUserFetchHits
      aiUserFetchLikelyFakeHitsCount = report.totals.aiUserFetchLikelyFakeHits
      aiUserFetchBrowserNonPageHitsCount = report.totals.aiUserFetchBrowserNonPageHits
      aiReferralHitsCount = report.totals.aiReferralHits
      unknownHitsCount = report.totals.unknownHits

      // Upsert crawler hourly buckets — composite PK lets us accumulate `hits`.
      for (const bucket of report.crawlerEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(crawlerEventsHourly)
          .values({
            projectId: project.id,
            sourceId: sourceRow.id,
            tsHour: bucket.tsHour,
            botId: bucket.botId,
            operator: bucket.operator,
            verificationStatus: bucket.verificationStatus,
            pathNormalized: bucket.pathNormalized,
            status,
            hits: bucket.hits,
            sampledUserAgent: bucket.sampledUserAgent,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          })
          .onConflictDoUpdate({
            target: [
              crawlerEventsHourly.projectId,
              crawlerEventsHourly.sourceId,
              crawlerEventsHourly.tsHour,
              crawlerEventsHourly.botId,
              crawlerEventsHourly.verificationStatus,
              crawlerEventsHourly.pathNormalized,
              crawlerEventsHourly.status,
            ],
            set: {
              hits: sql`${crawlerEventsHourly.hits} + ${bucket.hits}`,
              sampledUserAgent: bucket.sampledUserAgent,
              updatedAt: finishedAt,
            },
          })
          .run()
        // Nothing was consulted for this bucket, so there is no provenance to
        // record. A sentinel row would count these hits as ATTRIBUTED and drive
        // verificationUnattributedHits to 0; the ABSENCE of a sidecar row is what
        // makes a read report them as unattributed.
        if (bucket.verificationManifest) {
          saveVerificationManifest(tx, bucket.verificationManifest)
          tx
            .insert(crawlerVerificationManifestsHourly)
            .values({
              projectId: project.id,
              sourceId: sourceRow.id,
              tsHour: bucket.tsHour,
              botId: bucket.botId,
              verificationStatus: bucket.verificationStatus,
              pathNormalized: bucket.pathNormalized,
              status,
              manifestId: bucket.verificationManifest.id,
              hits: bucket.hits,
              createdAt: finishedAt,
              updatedAt: finishedAt,
            })
            .onConflictDoUpdate({
              target: [
                crawlerVerificationManifestsHourly.projectId,
                crawlerVerificationManifestsHourly.sourceId,
                crawlerVerificationManifestsHourly.tsHour,
                crawlerVerificationManifestsHourly.botId,
                crawlerVerificationManifestsHourly.verificationStatus,
                crawlerVerificationManifestsHourly.pathNormalized,
                crawlerVerificationManifestsHourly.status,
                crawlerVerificationManifestsHourly.manifestId,
              ],
              set: {
                hits: sql`${crawlerVerificationManifestsHourly.hits} + ${bucket.hits}`,
                updatedAt: finishedAt,
              },
            })
            .run()
        }
        crawlerBucketRows += 1
      }

      for (const bucket of report.aiUserFetchEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(aiUserFetchEventsHourly)
          .values({
            projectId: project.id,
            sourceId: sourceRow.id,
            tsHour: bucket.tsHour,
            botId: bucket.botId,
            operator: bucket.operator,
            verificationStatus: bucket.verificationStatus,
            pathNormalized: bucket.pathNormalized,
            status,
            hits: bucket.hits,
            sampledUserAgent: bucket.sampledUserAgent,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          })
          .onConflictDoUpdate({
            target: [
              aiUserFetchEventsHourly.projectId,
              aiUserFetchEventsHourly.sourceId,
              aiUserFetchEventsHourly.tsHour,
              aiUserFetchEventsHourly.botId,
              aiUserFetchEventsHourly.verificationStatus,
              aiUserFetchEventsHourly.pathNormalized,
              aiUserFetchEventsHourly.status,
            ],
            set: {
              hits: sql`${aiUserFetchEventsHourly.hits} + ${bucket.hits}`,
              sampledUserAgent: bucket.sampledUserAgent,
              updatedAt: finishedAt,
            },
          })
          .run()
        // Nothing was consulted for this bucket, so there is no provenance to
        // record. A sentinel row would count these hits as ATTRIBUTED and drive
        // verificationUnattributedHits to 0; the ABSENCE of a sidecar row is what
        // makes a read report them as unattributed.
        if (bucket.verificationManifest) {
          saveVerificationManifest(tx, bucket.verificationManifest)
          tx
            .insert(aiUserFetchVerificationManifestsHourly)
            .values({
              projectId: project.id,
              sourceId: sourceRow.id,
              tsHour: bucket.tsHour,
              botId: bucket.botId,
              verificationStatus: bucket.verificationStatus,
              pathNormalized: bucket.pathNormalized,
              status,
              manifestId: bucket.verificationManifest.id,
              hits: bucket.hits,
              createdAt: finishedAt,
              updatedAt: finishedAt,
            })
            .onConflictDoUpdate({
              target: [
                aiUserFetchVerificationManifestsHourly.projectId,
                aiUserFetchVerificationManifestsHourly.sourceId,
                aiUserFetchVerificationManifestsHourly.tsHour,
                aiUserFetchVerificationManifestsHourly.botId,
                aiUserFetchVerificationManifestsHourly.verificationStatus,
                aiUserFetchVerificationManifestsHourly.pathNormalized,
                aiUserFetchVerificationManifestsHourly.status,
                aiUserFetchVerificationManifestsHourly.manifestId,
              ],
              set: {
                hits: sql`${aiUserFetchVerificationManifestsHourly.hits} + ${bucket.hits}`,
                updatedAt: finishedAt,
              },
            })
            .run()
        }
        aiUserFetchBucketRows += 1
      }
      addLikelyFakeAgentHits(tx, { projectId: project.id, sourceId: sourceRow.id, buckets: report.aiUserFetchLikelyFakeHourly, now: finishedAt })

      for (const bucket of report.aiReferralEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(aiReferralEventsHourly)
          .values({
            projectId: project.id,
            sourceId: sourceRow.id,
            tsHour: bucket.tsHour,
            product: bucket.product,
            operator: bucket.operator,
            sourceDomain: bucket.sourceDomain,
            evidenceType: bucket.evidenceType,
            landingPathNormalized: bucket.landingPathNormalized,
            status,
            sessionsOrHits: bucket.hits,
            paidSessionsOrHits: bucket.paidHits,
            organicSessionsOrHits: bucket.organicHits,
            usersEstimated: null,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          })
          .onConflictDoUpdate({
            target: [
              aiReferralEventsHourly.projectId,
              aiReferralEventsHourly.sourceId,
              aiReferralEventsHourly.tsHour,
              aiReferralEventsHourly.product,
              aiReferralEventsHourly.sourceDomain,
              aiReferralEventsHourly.evidenceType,
              aiReferralEventsHourly.landingPathNormalized,
              aiReferralEventsHourly.status,
            ],
            // All three counters accumulate. The class splits the measure, so a
            // colliding bucket adds its paid and organic arrivals to the ones
            // already there rather than overwriting a single label.
            set: {
              sessionsOrHits: sql`${aiReferralEventsHourly.sessionsOrHits} + ${bucket.hits}`,
              paidSessionsOrHits: sql`${aiReferralEventsHourly.paidSessionsOrHits} + ${bucket.paidHits}`,
              organicSessionsOrHits: sql`${aiReferralEventsHourly.organicSessionsOrHits} + ${bucket.organicHits}`,
              updatedAt: finishedAt,
            },
          })
          .run()
        aiReferralBucketRows += 1
      }

      recordSocialCoverage(tx, sourceRow.id, countedEvents)
      writeSocialReferralBuckets(tx, { projectId: project.id, sourceId: sourceRow.id, buckets: report.socialReferralEventsHourly, now: finishedAt })

      writeUnrecognizedAgentBuckets(tx, { projectId: project.id, sourceId: sourceRow.id, buckets: report.unrecognizedAgentEventsHourly, now: finishedAt })

      for (const sample of report.samples) {
        const sampleTimestamp = retainedRawEventSampleTimestamp(sample.observedAt, rawSampleCutoff)
        if (!sampleTimestamp) continue
        const eventType = rawEventSampleEventType(sample)
        const refererHost = (() => {
          if (!sample.referer) return null
          try {
            return new URL(sample.referer).hostname
          } catch {
            return null
          }
        })()
        tx
          .insert(rawEventSamples)
          .values({
            id: crypto.randomUUID(),
            projectId: project.id,
            sourceId: sourceRow.id,
            ts: sampleTimestamp,
            eventType,
            ipHash: null,
            userAgent: sample.userAgent,
            pathNormalized: sample.pathNormalized,
            status: sample.status,
            refererHost,
            classifierDetailsJson: {
              crawler: sample.crawler,
              aiUserFetch: sample.aiUserFetch,
              aiReferral: sample.aiReferral,
            },
            createdAt: finishedAt,
          })
          .run()
        sampleRows += 1
      }

      // AI visitor journeys from the same deduplicated requests, in the same transaction.
      recordJourneyBatch(tx, { projectId: project.id, sourceId: sourceRow.id, events: countedEvents, secret: opts.journeyKeySecret, now: finishedAt }, {
        onError: () => { app.log.error({ sourceId: sourceRow.id }, 'AI visitor journey write failed during traffic sync') },
        outerActive: () => app.db.$client.inTransaction,
      })
      recordAgentJourneyBatch(tx, { projectId: project.id, sourceId: sourceRow.id, events: countedEvents, secret: opts.journeyKeySecret, now: finishedAt, scannerBurstEventIds: bursts.eventIds }, {
        onError: () => { app.log.error({ sourceId: sourceRow.id }, 'Agent journey capture failed during traffic sync') },
        outerActive: () => app.db.$client.inTransaction,
      })

      // For WP we persist a continuation cursor and its fixed upper boundary
      // inside the same transaction as rollups. A terminal page clears both;
      // a capped drain retains the lower watermark below until its cursor is
      // exhausted. Cloud Run does not use either field (drizzle omits
      // undefined fields from the SET clause).
      const nextWatermark = sourceRow.sourceType === TrafficSourceTypes.wordpress && nextCursor
        ? windowStart
        : effectiveWindowEnd
      const sourceUpdate: Partial<typeof trafficSources.$inferInsert> = {
        status: TrafficSourceStatuses.connected,
        // Advance to nextWatermark, not finishedAt — events arriving at the
        // source between the window end and finishedAt aren't in this pull's
        // range. If we stored finishedAt, the next sync's clamp would skip past
        // them and they'd be lost. A capped WordPress drain retains its lower
        // bound; full pulls use effectiveWindowEnd, including a partial Vercel
        // boundary, so the next sync resumes exactly where this one left off.
        //
        // Never move the watermark BACKWARD. A sync already in flight when the
        // cursor is advanced out from under it (an operator reset, or a backfill
        // committing a later window) would otherwise commit its own older
        // window end and undo that advance — the source silently resumes from
        // the past and re-walks ground that was deliberately skipped. Backfill
        // has always guarded this; the incremental path did not, so a reset only
        // stuck if you first disabled the schedule and drained the in-flight run.
        lastSyncedAt: new Date(
          Math.max(
            latestRow.lastSyncedAt ? new Date(latestRow.lastSyncedAt).getTime() : Number.NEGATIVE_INFINITY,
            nextWatermark.getTime(),
          ),
        ).toISOString(),
        lastError: null,
        lastEventIds: nextEventIds,
        updatedAt: finishedAt,
      }
      if (sourceRow.sourceType === TrafficSourceTypes.wordpress) {
        sourceUpdate.lastCursor = nextCursor ?? null
        sourceUpdate.wordpressPendingUntil = nextCursor ? windowEnd.toISOString() : null
      }
      tx
        .update(trafficSources)
        .set(sourceUpdate)
        .where(eq(trafficSources.id, sourceRow.id))
        .run()

      tx
        .update(runs)
        .set({ status: RunStatuses.completed, finishedAt })
        .where(eq(runs.id, runId))
        .run()
      return 'committed' as const
    }, { behavior: 'immediate' })

    if (commitOutcome === 'source-inactive') {
      throw validationError('Traffic source is no longer active; discarded the in-flight sync')
    }

    writeAuditLog(app.db, {
      projectId: project.id,
      actor: 'api',
      action: auditAction,
      entityType: 'traffic_source',
      entityId: sourceRow.id,
    })

    // Self-traffic exclusion is never silent: if Canonry's own tooling crawled
    // the site during this window, surface how many events we dropped so the
    // (post-exclusion) `pulledEvents` count is explainable.
    if (selfTrafficExcludedCount > 0) {
      request.log.info(
        { sourceId: sourceRow.id, selfTrafficExcluded: selfTrafficExcludedCount },
        'Dropped Canonry self-traffic before rollup; excluded from pulledEvents',
      )
    }
    logBrowserAgentNonPageHits(request.log, { sourceId: sourceRow.id, runId, hits: aiUserFetchBrowserNonPageHitsCount })
    logLogImportCoveredEvents(request.log, { sourceId: sourceRow.id, runId, events: logImportCoveredCount })

    // Fire-and-forget telemetry. Never let a hook block the response.
    try {
      opts.onTrafficSynced?.({
        status: 'completed',
        sourceType: sourceRow.sourceType,
        sourceId: sourceRow.id,
        pulledEvents: pulledEventsCount,
        selfTrafficExcluded: selfTrafficExcludedCount,
        crawlerHits: crawlerHitsCount,
        aiUserFetchHits: aiUserFetchHitsCount,
        aiReferralHits: aiReferralHitsCount,
        durationMs: Date.now() - syncStartedAtMs,
      })
    } catch {
      // swallow — never block on telemetry
    }

    const response: TrafficSyncResponse = {
      sourceId: sourceRow.id,
      runId,
      syncedAt: finishedAt,
      pulledEvents: pulledEventsCount,
      selfTrafficExcluded: selfTrafficExcludedCount,
      crawlerHits: crawlerHitsCount,
      aiUserFetchHits: aiUserFetchHitsCount,
      aiUserFetchLikelyFakeHits: aiUserFetchLikelyFakeHitsCount,
      aiUserFetchBrowserNonPageHits: aiUserFetchBrowserNonPageHitsCount,
      aiReferralHits: aiReferralHitsCount,
      unknownHits: unknownHitsCount,
      crawlerBucketRows,
      aiUserFetchBucketRows,
      aiReferralBucketRows,
      sampleRows,
      logImportCoveredEvents: logImportCoveredCount,
      windowStart: windowStart.toISOString(),
      // The window actually synced: equals windowEnd on a full sync, or the
      // partial boundary when a Vercel drain stopped at its deadline.
      windowEnd: effectiveWindowEnd.toISOString(),
    }
    return response
    } finally {
      try {
        releaseTrafficSyncLease({
          db: app.db,
          sourceId: sourceRow.id,
          owner: syncLeaseOwner,
          now: new Date().toISOString(),
        })
      } catch (error) {
        // A released response must not turn into a 500 just because an
        // ephemeral lease cleanup raced a DB shutdown. The expiry remains
        // the safe recovery path if this write could not complete.
        request.log.warn({ sourceId: sourceRow.id, error: describeError(error) }, 'Failed to release traffic sync lease')
      }
    }
  })

  // POST /projects/:name/traffic/sources/:id/backfill
  //
  // One-shot reclassification of historical Cloud Run logs. Returns
  // immediately with `runId`; the caller polls `GET /runs/:id` for status.
  // On success: rebuilds the hourly rollup buckets for the requested window
  // by deleting then re-inserting them inside one transaction (replace
  // semantics — additive would double-count, since the cross-sync ring
  // buffer can only hold MAX_TRACKED_EVENT_IDS IDs). Sample buffer for the
  // window is also replaced so it stays consistent with the rollups.
  app.post<{
    Params: { name: string; id: string }
    Body: { days?: number }
  }>('/projects/:name/traffic/sources/:id/backfill', async (request) => withFeatureOutcome(app, { feature: 'server_traffic', operation: 'backfill' }, async (recordOutcome) => {
    const project = resolveProject(app.db, request.params.name)
    const sourceRow = app.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.id, request.params.id))
      .get()
    if (!sourceRow || sourceRow.projectId !== project.id) {
      throw notFound('Traffic source', request.params.id)
    }
    if (sourceRow.sourceType === TrafficSourceTypes['generic-log']) {
      throw trafficLogSourceNotPulled(sourceRow.id, project.name, 'backfill')
    }
    if (
      sourceRow.sourceType !== TrafficSourceTypes['cloud-run']
      && sourceRow.sourceType !== TrafficSourceTypes.wordpress
      && sourceRow.sourceType !== TrafficSourceTypes.vercel
    ) {
      throw validationError(
        `Backfill for source type "${sourceRow.sourceType}" is not implemented yet — generic replace backfill supports only cloud-run and vercel; a WordPress gap is recorded with \`canonry traffic declare-gap <project> --source <id>\`.`,
      )
    }
    if (!isAuthoritativeTrafficSource(app.db, sourceRow)) {
      throw validationError('Traffic source must be active before it can backfill')
    }
    if (sourceRow.sourceType === TrafficSourceTypes.wordpress) {
      throw validationError(
        `Generic WordPress replace backfill is unavailable because retained coverage is unproven. Record a span that cannot be recovered with \`canonry traffic declare-gap ${shellQuote(project.name)} --source ${sourceRow.id}\`.`,
      )
    }

    const requestedDays = request.body?.days ?? DEFAULT_BACKFILL_DAYS
    if (!Number.isInteger(requestedDays) || requestedDays <= 0) {
      throw validationError('"days" must be a positive integer')
    }
    const appliedDays = Math.min(requestedDays, MAX_BACKFILL_DAYS)

    const windowEnd = new Date()
    const requestedWindowStartMs = windowEnd.getTime() - appliedDays * 86_400_000
    // Backfill rollups are hourly, so replace the full lower-bound bucket.
    // Rounding forward would silently omit up to 59 minutes while still
    // reporting the requested number of days. A retention-limited adapter must
    // reject the full-bucket pull instead; the failed run preserves both the
    // existing rollups and the connected source state.
    const windowStart = new Date(requestedWindowStartMs)
    windowStart.setUTCMinutes(0, 0, 0)

    // Build the per-source-type window pull closure. Credential and config
    // validation happens up-front (synchronously throws validationError on
    // miss) so the run row never gets created for an obviously-misconfigured
    // request. The closure itself does all I/O lazily — invoked by
    // runBackfillTask after the run row is in place.
    let pullForBackfill: BackfillPullFn
    let pullErrorPrefix: string
    let pullSecrets: string[] = []

    if (sourceRow.sourceType === TrafficSourceTypes['cloud-run']) {
      const credential = requireCloudRunSourceCredential(sourceRow, project.name)
      const { gcpProjectId, serviceName, location } = credential

      pullErrorPrefix = 'Cloud Run pull failed'
      pullForBackfill = async () => {
        const accessToken = await resolveAccessToken(credential)
        const page = await pullEvents(accessToken, {
          gcpProjectId,
          serviceName,
          location,
          startTime: windowStart.toISOString(),
          endTime: windowEnd.toISOString(),
          pageSize: DEFAULT_PAGE_SIZE,
          maxPages: BACKFILL_MAX_PAGES,
          // Backfill is intentionally `firstSync: false`. We don't want desc
          // ordering — the in-memory rollup builder handles any order, and the
          // ring-buffer reseed at the end takes the most-recent IDs from the
          // dedupedEvents anyway.
          firstSync: false,
          orderBy: 'timestamp asc',
          requestUrlSubstrings: [project.canonicalDomain],
        })
        return page.events
      }
    } else {
      // Vercel `request-logs` window backfill. Pulls the fixed
      // `[windowStart, windowEnd]` window in hour chunks with a large page
      // budget. Backfill is replace mode — runBackfillTask deletes the
      // window's rollup buckets before re-ingesting — so a truncated pull
      // would wipe existing data and leave only a partial set. If Vercel
      // cannot serve any chunk fully, fail loudly before the replace
      // transaction instead of losing rows.
      const credentialStore = opts.vercelTrafficCredentialStore
      if (!credentialStore) {
        throw validationError('Vercel traffic credential storage is not configured for this deployment')
      }
      const credential = credentialStore.getConnection(project.name)
      if (!credential) {
        throw notConnectedRefusal(validationError, `No Vercel credential found for project "${project.name}".`, 'traffic-vercel', project.name)
      }

      const config = parseSourceConfig(sourceRow)
      const vercelProjectId = (config.projectId as string | undefined) ?? credential.projectId
      const vercelTeamId = (config.teamId as string | undefined) ?? credential.teamId
      const vercelEnvironment = (config.environment as 'production' | 'preview' | undefined)
        ?? credential.environment

      const privatePaths = sourcePrivatePaths(sourceRow)

      pullErrorPrefix = 'Vercel pull failed'
      pullSecrets = credentialRedactionValues(credential.token)
      pullForBackfill = async (signal) => {
        const collected: NormalizedTrafficRequest[] = []
        const seenEventIds = new Set<string>()
        const backfillEndMs = windowEnd.getTime()
        for (
          let chunkStartMs = windowStart.getTime();
          chunkStartMs < backfillEndMs;
          chunkStartMs += VERCEL_BACKFILL_CHUNK_MS
        ) {
          // The source changed under the backfill: stop calling Vercel.
          signal.throwIfAborted()
          const chunkEndMs = Math.min(chunkStartMs + VERCEL_BACKFILL_CHUNK_MS, backfillEndMs)
          // Backfill is replace mode — a truncated sample would overwrite a
          // full prior rollup with a partial one. `abortOnTruncation` makes the
          // drain throw on the first irreducible one-second slice (the
          // incremental sync path samples-and-advances instead, since it is
          // additive, not destructive). Operator can re-run a narrower window.
          const drained = await drainVercelTrafficEvents({
            pull: pullVercelEvents,
            token: credential.token,
            projectId: vercelProjectId,
            teamId: vercelTeamId,
            environment: vercelEnvironment,
            startDate: chunkStartMs,
            endDate: chunkEndMs,
            pagesPerSubWindow: BACKFILL_MAX_PAGES,
            maxSubWindows: VERCEL_MAX_SUB_WINDOWS,
            abortOnTruncation: true,
          })
          if (drained.retentionClamped) {
            throw vercelRetentionClampError(chunkStartMs, drained.effectiveStartMs)
          }
          for (const event of maskPrivateTrafficPaths(drained.events, privatePaths)) {
            if (seenEventIds.has(event.eventId)) continue
            seenEventIds.add(event.eventId)
            collected.push(event)
          }
        }
        return collected
      }
    }

    const startedAt = windowEnd.toISOString()
    const runId = crypto.randomUUID()
    // The backfill holds the source lease until it finishes. A sync that is
    // running now holds it, so the caller retries once that sync ends.
    const leaseOwner = crypto.randomUUID()
    if (!tryClaimTrafficSyncLease({
      db: app.db, sourceId: sourceRow.id, owner: leaseOwner,
      now: new Date().toISOString(), ttlMs: TRAFFIC_BACKFILL_LEASE_TTL_MS,
    })) {
      throw operationInProgress('A sync or backfill is already running for this traffic source; retry when it finishes', { sourceId: sourceRow.id })
    }
    try {
      app.db.transaction((tx) => {
        const latestSource = tx.select().from(trafficSources)
          .where(eq(trafficSources.id, sourceRow.id)).get()
        if (!latestSource
          || !isAuthoritativeTrafficSource(tx, latestSource)
          || !isSameTrafficSourceGeneration(latestSource, sourceRow)) {
          throw validationError('Traffic source must remain active and unchanged before it can backfill')
        }
        tx.insert(runs).values({
          id: runId,
          projectId: project.id,
          kind: RunKinds['traffic-sync'],
          status: RunStatuses.running,
          trigger: RunTriggers.backfill,
          sourceId: sourceRow.id,
          startedAt,
          createdAt: startedAt,
        }).run()
      })
    } catch (error) {
      releaseTrafficSyncLease({ db: app.db, sourceId: sourceRow.id, owner: leaseOwner, now: new Date().toISOString() })
      throw error
    }

    // Fire-and-forget. The route returns immediately; the run row carries
    // status until the background task finishes. Errors inside the task are
    // recorded on the run row + traffic_sources.last_error — never thrown
    // back to this scope (the response has already been sent).
    void runBackfillTask({
      app,
      runId,
      leaseOwner,
      leaseRenewMs: opts.trafficBackfillLeaseRenewMs ?? TRAFFIC_BACKFILL_LEASE_RENEW_MS,
      project,
      sourceRow,
      journeyKeySecret: opts.journeyKeySecret,
      windowStart,
      windowEnd,
      pullForBackfill,
      pullErrorPrefix,
      pullSecrets,
    }).catch(() => {
      // runBackfillTask handles its own error recording. The catch here
      // exists only so an unhandled rejection cannot crash the process if
      // an internal bug bypasses the task's own try/catch.
    })
    // The background task reports the backfill's outcome when it finishes.
    recordOutcome(null)

    const response: TrafficBackfillResponse = {
      sourceId: sourceRow.id,
      runId,
      status: RunStatuses.running,
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      daysRequested: requestedDays,
      daysApplied: appliedDays,
    }
    return response
  }))

  function buildSourceDetail(
    projectId: string,
    row: typeof trafficSources.$inferSelect,
    since: string,
  ): TrafficSourceDetailDto {
    // Group by path so crawler hits can be segmented into content vs
    // infrastructure (sitemap/robots/asset) at read time — the classification
    // lives in `classifyTrafficPath`, never reimplemented in SQL. The number of
    // distinct normalized paths per source/window is small, so this GROUP BY is
    // cheap. The per-class buckets sum back to the original `crawlerHits` total,
    // which is preserved unchanged.
    const crawlerPathRows = app.db
      .select({
        pathNormalized: crawlerEventsHourly.pathNormalized,
        hits: sql<number>`COALESCE(SUM(${crawlerEventsHourly.hits}), 0)`,
      })
      .from(crawlerEventsHourly)
      .where(
        and(
          eq(crawlerEventsHourly.sourceId, row.id),
          gte(crawlerEventsHourly.tsHour, since),
        ),
      )
      .groupBy(crawlerEventsHourly.pathNormalized)
      .all()
    const crawlerSegments = segmentCrawlerHits(
      crawlerPathRows.map((r) => ({ pathNormalized: r.pathNormalized, hits: Number(r.hits) })),
    )
    const crawlerTotal =
      crawlerSegments.content
      + crawlerSegments.sitemap
      + crawlerSegments.robots
      + crawlerSegments.asset
      + crawlerSegments.other

    const aiUserFetchTotals = app.db
      .select({ total: sql<number>`COALESCE(SUM(${aiUserFetchEventsHourly.hits}), 0)` })
      .from(aiUserFetchEventsHourly)
      .where(
        and(
          eq(aiUserFetchEventsHourly.sourceId, row.id),
          gte(aiUserFetchEventsHourly.tsHour, since),
        ),
      )
      .get()

    const likelyFakeTotals = app.db
      .select({ total: sql<number>`COALESCE(SUM(${aiUserFetchLikelyFakeHourly.hits}), 0)` })
      .from(aiUserFetchLikelyFakeHourly)
      .where(
        and(
          eq(aiUserFetchLikelyFakeHourly.sourceId, row.id),
          gte(aiUserFetchLikelyFakeHourly.tsHour, since),
        ),
      )
      .get()

    // `aiReferralHits` keeps its full-count contract. `landed` is what a
    // surface may call sessions: the COUNTABLE rows (no redirect hops, no
    // static subresource fetches) — the same predicate the report and
    // organic-evidence use, so no two surfaces can disagree about a session.
    // `redirected` stays status-based, derived from a status-only sum so a
    // subresource 200 is neither a session nor mislabelled a hop.
    const aiTotals = app.db
      .select({
        total: sql<number>`COALESCE(SUM(${aiReferralEventsHourly.sessionsOrHits}), 0)`,
        nonhop: sql<number>`COALESCE(SUM(CASE WHEN ${referralLandedCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
        landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
      })
      .from(aiReferralEventsHourly)
      .where(
        and(
          eq(aiReferralEventsHourly.sourceId, row.id),
          gte(aiReferralEventsHourly.tsHour, since),
        ),
      )
      .get()

    const sampleTotals = app.db
      .select({ total: sql<number>`COUNT(*)` })
      .from(rawEventSamples)
      .where(
        and(
          eq(rawEventSamples.sourceId, row.id),
          gte(rawEventSamples.ts, since),
        ),
      )
      .get()

    const latestRun = app.db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.projectId, projectId),
          eq(runs.kind, RunKinds['traffic-sync']),
          eq(runs.sourceId, row.id),
        ),
      )
      .orderBy(desc(runs.startedAt))
      .limit(1)
      .get()

    return {
      ...rowToDto(row),
      totals24h: {
        crawlerHits: crawlerTotal,
        crawlerContentHits: crawlerSegments.content,
        crawlerInfraHits: sumInfraHits(crawlerSegments),
        crawlerSegments,
        aiUserFetchHits: Number(aiUserFetchTotals?.total ?? 0),
        aiUserFetchLikelyFakeHits: Number(likelyFakeTotals?.total ?? 0),
        aiReferralHits: Number(aiTotals?.total ?? 0),
        aiReferralLandedHits: Number(aiTotals?.landed ?? 0),
        aiReferralRedirectedHits: Number(aiTotals?.total ?? 0) - Number(aiTotals?.nonhop ?? 0),
        sampleCount: Number(sampleTotals?.total ?? 0),
      },
      latestRun: latestRun
        ? {
            runId: latestRun.id,
            status: latestRun.status as RunStatus,
            startedAt: latestRun.startedAt,
            finishedAt: latestRun.finishedAt ?? null,
            error: latestRun.error ?? null,
            ...(latestRun.syncSummary ? { syncSummary: latestRun.syncSummary } : {}),
          }
        : null,
    }
  }

  // POST /projects/:name/traffic/sources/:id/reset
  //
  // Operator recovery: advance `lastSyncedAt` to NOW, set `status` back to
  // `connected`, and clear the prior `last_error`. WordPress also clears its
  // continuation cursor and pending-window marker in the same transaction, so
  // the next sync starts at the reset watermark rather than combining it with
  // an old drain. Any pre-existing rollup history stays in place. A WordPress
  // reset records an unrecovered skip through the reset instant. Generic
  // WordPress replace-mode backfill is unavailable because plugin retention
  // cannot prove coverage for a safe historical repair.
  app.post<{
    Params: { name: string; id: string }
    Body: { advanceToNow?: unknown }
  }>('/projects/:name/traffic/sources/:id/reset', async (request) => withFeatureOutcome(app, { feature: 'server_traffic', operation: 'reset' }, async () => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = trafficResetRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(
        '`advanceToNow` must be `true`. There is no implicit reset.',
      )
    }

    const now = new Date().toISOString()
    let updatedRow!: typeof trafficSources.$inferSelect
    app.db.transaction((tx) => {
      const sourceRow = tx
        .select()
        .from(trafficSources)
        .where(and(eq(trafficSources.projectId, project.id), eq(trafficSources.id, request.params.id)))
        .get()
      if (!sourceRow) {
        throw notFound('traffic source', request.params.id)
      }
      // Moving a log source's watermark to now would read every hour since its
      // newest imported request as measured.
      if (sourceRow.sourceType === TrafficSourceTypes['generic-log']) {
        throw trafficLogSourceNotPulled(sourceRow.id, project.name, 'reset')
      }
      // Reset is cursor recovery for the current authority, never a cutover.
      // Keep every lifecycle check in this transaction so activation cannot
      // race a stale pre-read and leave two connected sources.
      if (sourceRow.status === TrafficSourceStatuses.archived) {
        throw trafficSourceArchived(sourceRow.id, sourceRow.sourceType, project.name)
      }
      if (sourceRow.status === TrafficSourceStatuses.paused) {
        throw validationError(
          `Traffic source "${sourceRow.id}" is staged. Activate it explicitly instead of resetting it.`,
        )
      }
      const hasConnectedSibling = tx.select().from(trafficSources)
        .where(eq(trafficSources.projectId, project.id)).all()
        .some(row => row.id !== sourceRow.id && row.status === TrafficSourceStatuses.connected)
      if (hasConnectedSibling) {
        throw validationError(
          `Traffic source "${sourceRow.id}" is not authoritative. Activate it explicitly instead of resetting it.`,
        )
      }
      validateTrafficSourceCredential(sourceRow, project.name)
      // Nothing pulls a Worker that pushes: its time is its newest request, not a cursor.
      if (isCloudflareDirectPush(sourceRow)) {
        throw validationError(
          `Traffic source "${sourceRow.id}" gets its requests from a Cloudflare Worker that pushes them, so there is nothing to reset.`,
          { reason: 'traffic-source-pushed', sourceType: sourceRow.sourceType },
        )
      }
      tx.update(trafficSources)
        .set({
          lastSyncedAt: now,
          ...(sourceRow.sourceType === TrafficSourceTypes.wordpress
            ? {
                lastCursor: null,
                wordpressPendingUntil: null,
                skippedThroughAt: now,
              }
            : {}),
          status: TrafficSourceStatuses.connected,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(trafficSources.id, sourceRow.id))
        .run()
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'traffic.source.reset',
        entityType: 'traffic_source',
        entityId: sourceRow.id,
      }))
      updatedRow = tx
        .select()
        .from(trafficSources)
        .where(eq(trafficSources.id, sourceRow.id))
        .get()!
    })
    return buildSourceDetail(project.id, updatedRow, new Date(Date.now() - 24 * 60 * 60_000).toISOString())
  }))

  // POST /projects/:name/traffic/sources/:id/declare-gap
  //
  // Records the source's unrecovered skip as lost for good and clears the
  // marker, so `traffic.sync-lag.unrecovered-skip` stops failing. WordPress
  // needs this because its plugin feed cannot prove a historical repair, and
  // any source can need it once its provider no longer retains the span. The
  // rollups are untouched; the audit entry keeps the span on record.
  app.post<{
    Params: { name: string; id: string }
    Body: unknown
  }>('/projects/:name/traffic/sources/:id/declare-gap', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = trafficDeclareGapRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError('`skippedThroughAt` must repeat the source\'s recorded skip.')
    }

    let updatedRow!: typeof trafficSources.$inferSelect
    app.db.transaction((tx) => {
      const sourceRow = tx
        .select()
        .from(trafficSources)
        .where(and(eq(trafficSources.projectId, project.id), eq(trafficSources.id, request.params.id)))
        .get()
      if (!sourceRow) {
        throw notFound('traffic source', request.params.id)
      }
      if (!sourceRow.skippedThroughAt) {
        throw validationError(`Traffic source "${sourceRow.id}" has no unrecovered gap to declare.`)
      }
      // The marker moves forward when a later skip happens. Declaring the one
      // the operator saw must not clear a newer one they have not seen.
      if (sourceRow.skippedThroughAt !== parsed.data.skippedThroughAt) {
        throw validationError(
          `Traffic source "${sourceRow.id}" now records a gap through ${sourceRow.skippedThroughAt}, not ${parsed.data.skippedThroughAt}. Look at it again before declaring it.`,
        )
      }
      const now = new Date().toISOString()
      tx.update(trafficSources)
        .set({ skippedThroughAt: null, updatedAt: now })
        .where(eq(trafficSources.id, sourceRow.id))
        .run()
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'traffic.source.gap-declared',
        entityType: 'traffic_source',
        entityId: sourceRow.id,
        diff: { skippedThroughAt: sourceRow.skippedThroughAt, sourceType: sourceRow.sourceType },
      }))
      updatedRow = tx
        .select()
        .from(trafficSources)
        .where(eq(trafficSources.id, sourceRow.id))
        .get()!
    })
    return buildSourceDetail(project.id, updatedRow, new Date(Date.now() - 24 * 60 * 60_000).toISOString())
  })

  // GET /projects/:name/traffic/sources
  app.get<{ Params: { name: string } }>('/projects/:name/traffic/sources', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const rows = app.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.projectId, project.id))
      .orderBy(desc(trafficSources.createdAt))
      .all()
    const sources: TrafficSourceDto[] = rows
      .filter((row) => row.status !== TrafficSourceStatuses.archived)
      .map(rowToDto)
    const response: TrafficSourceListResponse = { sources }
    return response
  })

  // GET /projects/:name/traffic/status
  app.get<{ Params: { name: string } }>('/projects/:name/traffic/status', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const rows = app.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.projectId, project.id))
      .orderBy(desc(trafficSources.createdAt))
      .all()
    const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
    const sources: TrafficSourceDetailDto[] = rows
      .filter((row) => row.status !== TrafficSourceStatuses.archived)
      .map((row) => buildSourceDetail(project.id, row, since))
    const response: TrafficStatusResponse = { sources }
    return response
  })

  // GET /projects/:name/traffic/sources/:id
  app.get<{ Params: { name: string; id: string } }>(
    '/projects/:name/traffic/sources/:id',
    async (request) => {
      const project = resolveProject(app.db, request.params.name)
      const row = app.db
        .select()
        .from(trafficSources)
        .where(eq(trafficSources.id, request.params.id))
        .get()
      if (!row || row.projectId !== project.id) {
        throw notFound('Traffic source', request.params.id)
      }

      const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString()
      return buildSourceDetail(project.id, row, since)
    },
  )

  // GET /projects/:name/traffic/events
  app.get<{
    Params: { name: string }
    Querystring: {
      since?: string; until?: string; kind?: string; limit?: string; sourceId?: string; granularity?: string; sinceMinutes?: string
      path?: string; agent?: string; pathClass?: string; status?: string; operator?: string; verification?: string; cursor?: string; groupBy?: string
    }
  }>('/projects/:name/traffic/events', async (request) => {
    const project = resolveProject(app.db, request.params.name)

    const now = new Date()
    const defaultSince = new Date(now.getTime() - 24 * 60 * 60_000)

    // `sinceMinutes` is the SYNC body parameter. Passed here it was silently
    // ignored and the window fell back to 24 hours, so a caller asking for 90
    // days got a correct-looking answer for the wrong range. A wrong number
    // returned confidently is worse than an error, so name the right parameter.
    if (request.query?.sinceMinutes !== undefined) {
      throw validationError(
        '"sinceMinutes" is not a query parameter on this route. Use "since" (and optionally "until") with an ISO-8601 timestamp.',
      )
    }

    const sinceParam = request.query?.since
    const untilParam = request.query?.until
    // A later page keeps the first page's window. Without that, a default
    // window that ends "now" moves between pages and a cursor would skip or
    // repeat rows. An explicit bound that disagrees with the cursor is refused.
    const cursorParam = optionalQueryString(request.query?.cursor, 'cursor')
    const cursorWindow = cursorParam === null ? null : readTrafficEventCursorWindow(cursorParam)
    const since = cursorWindow ? new Date(cursorWindow.since) : sinceParam ? new Date(sinceParam) : defaultSince
    const until = cursorWindow ? new Date(cursorWindow.until) : untilParam ? new Date(untilParam) : now
    if (Number.isNaN(since.getTime())) {
      throw validationError('"since" must be an ISO-8601 timestamp')
    }
    if (Number.isNaN(until.getTime())) {
      throw validationError('"until" must be an ISO-8601 timestamp')
    }
    if (since.getTime() > until.getTime()) {
      throw validationError('"since" must be ≤ "until"')
    }
    if (cursorWindow) {
      const sameBound = (param: string | undefined, bound: string) =>
        param === undefined || (!Number.isNaN(new Date(param).getTime()) && new Date(param).toISOString() === bound)
      if (!sameBound(sinceParam, cursorWindow.since) || !sameBound(untilParam, cursorWindow.until)) {
        throw validationError('"cursor" keeps the first page\'s window. Leave "since" and "until" out, or repeat the first page\'s values.')
      }
    }

    // One kind, "all", or a comma-separated list. A list lets a caller ask for
    // exactly the series it shows: with the crawler hidden, "all" under the row
    // cap returns almost only crawler rows and the AI rows never load.
    const kindParam: unknown = request.query?.kind
    const kindList = kindParam === undefined
      ? parseTrafficEventKindFilter('all')
      // A repeated `kind` arrives as an array; only the comma form is accepted.
      : typeof kindParam === 'string' ? parseTrafficEventKindFilter(kindParam) : null
    if (!kindList) {
      throw validationError(`"kind" must be ${TRAFFIC_EVENT_KIND_FILTER_HINT}`)
    }
    const kinds = new Set<TrafficEventKind>(kindList)

    // Path (a page and the pages under it, case counting), agent (bot ID, or the
    // AI product on AI-referral rows), pathClass and status. Every part of the
    // response honors them: totals, series, rows and groups describe the same slice.
    const pathFilter = optionalQueryString(request.query?.path, 'path')
    const agentFilter = optionalQueryString(request.query?.agent, 'agent')
    const pathClassParam = optionalQueryString(request.query?.pathClass, 'pathClass')
    const pathClasses = pathClassParam === null ? [] : parseTrafficPagesPathClasses(pathClassParam)
    if (pathClasses === null) {
      throw validationError(`"pathClass" must be ${TRAFFIC_PAGES_PATH_CLASS_HINT}`)
    }
    const statusParam = optionalQueryString(request.query?.status, 'status')
    const statusFilter = statusParam === null ? null : parseTrafficEventStatusFilter(statusParam)
    if (statusParam !== null && !statusFilter) {
      throw validationError(`"status" must be ${TRAFFIC_EVENT_STATUS_FILTER_HINT}`)
    }
    const operatorFilter = optionalQueryString(request.query?.operator, 'operator')
    const verificationParam = optionalQueryString(request.query?.verification, 'verification')
    const verificationFilter = verificationParam === null ? null : parseTrafficEventVerificationFilter(verificationParam)
    if (verificationParam !== null && !verificationFilter) {
      throw validationError(`"verification" must be ${TRAFFIC_EVENT_VERIFICATION_FILTER_HINT}`)
    }
    const groupByParam = optionalQueryString(request.query?.groupBy, 'groupBy')
    const groupBy = groupByParam === null ? null : parseTrafficEventGroupBy(groupByParam)
    if (groupByParam !== null && !groupBy) {
      throw validationError(`"groupBy" must be ${TRAFFIC_EVENT_GROUP_BY_HINT}`)
    }

    const limitParam = request.query?.limit
    const requestedLimit = limitParam ? parseDecimalInteger(limitParam) : 500
    if (requestedLimit === null || requestedLimit <= 0) {
      throw validationError('"limit" must be a positive integer')
    }
    const limit = Math.min(requestedLimit, 5000)

    const granularityParam = request.query?.granularity
    let granularity: TrafficSeriesGranularity = TrafficSeriesGranularities.hour
    if (granularityParam !== undefined) {
      const parsed = trafficSeriesGranularitySchema.safeParse(granularityParam)
      if (parsed.success) {
        granularity = parsed.data
      } else {
        throw validationError(
          `"granularity" must be one of: ${trafficSeriesGranularitySchema.options.join(', ')}`,
        )
      }
    }

    // Guarded like the other filters: a repeated sourceId arrives as an array.
    const sourceIdParam = optionalQueryString(request.query?.sourceId, 'sourceId') ?? undefined
    const sinceIso = since.toISOString()
    const untilIso = until.toISOString()
    const readFilters: TrafficEventFilters = {
      kinds: kindList,
      sourceId: sourceIdParam || null,
      path: pathFilter,
      agent: agentFilter,
      ...(pathClasses.length > 0 ? { pathClasses } : {}),
      ...(statusFilter ? { statuses: statusFilter } : {}),
      ...(operatorFilter !== null ? { operator: operatorFilter } : {}),
      ...(verificationFilter ? { verifications: verificationFilter } : {}),
    }
    const responseFilters = {
      kinds: kindList,
      sourceId: sourceIdParam || null,
      path: pathFilter,
      agent: agentFilter,
      ...(pathClassParam !== null ? { pathClasses } : {}),
      ...(statusFilter ? { statuses: statusFilter } : {}),
      ...(operatorFilter !== null ? { operator: operatorFilter } : {}),
      ...(verificationFilter ? { verifications: verificationFilter } : {}),
    }
    const cursor = cursorParam === null ? null : decodeTrafficEventCursor(cursorParam, readFilters, sinceIso, untilIso)
    const planForTable = (table: TrafficEventTable, baseWhere: SQL | undefined): TrafficEventPathClassPlan => {
      if (pathClasses.length === 0) return { kind: 'all' }
      const distinct = app.db
        .select({ path: table.path })
        .from(table.table)
        .where(baseWhere)
        .groupBy(table.path)
        .all()
      return planTrafficEventPathClasses(distinct.map((row) => String(row.path)), table.path, pathClasses)
    }
    const pageRows = <T extends { tsHour: string }>(table: TrafficEventTable, where: SQL | undefined, read: (where: SQL | undefined, order: SQL[], take: number) => T[]): RankedTrafficEventRow<T>[] =>
      read(cursor ? and(where, trafficEventCursorPredicate(table, cursor)) : where, trafficEventOrder(table), limit + 1)
        .map((row) => ({
          rank: table.rank,
          tsHour: row.tsHour,
          keys: table.keyFields.map((field) => (row as unknown as Record<string, string | number>)[field]!),
          row,
        }))
    const pageRowsWithPlan = <T extends { tsHour: string }>(
      table: TrafficEventTable,
      baseWhere: SQL | undefined,
      pathPlan: TrafficEventPathClassPlan,
      getPath: (row: T) => string,
      read: (where: SQL | undefined, order: SQL[], take: number) => T[],
    ): RankedTrafficEventRow<T>[] => {
      if (pathPlan.kind === 'none') return []
      if (pathPlan.kind === 'js') {
        return readPathClassFilteredTrafficEventRows(table, baseWhere, cursor, sinceIso, untilIso, limit + 1, pathClasses, getPath, read)
      }
      return pageRows(table, pathPlan.kind === 'sql' ? and(baseWhere, pathPlan.predicate) : baseWhere, read)
    }
    const rankedPages: RankedTrafficEventRow<TrafficEventEntry>[][] = []
    const groupEntries: TrafficEventGroup[] = []
    const collectGroups = (table: TrafficEventTable, baseWhere: SQL | undefined, pathPlan: TrafficEventPathClassPlan) => {
      if (!groupBy || pathPlan.kind === 'none') return
      const columns = trafficEventGroupColumns(table, groupBy)
      const referralExprs = trafficEventGroupReferralExpressions(table)
      const needsPathMerge = pathPlan.kind === 'js'
      const needsOperatorMerge = table.kind === TrafficEventKinds['social-referral'] && groupBy.includes(TrafficEventGroupFields.operator)
      const includesPath = groupBy.includes(TrafficEventGroupFields.path)
      const selectColumns: Record<string, SQLiteColumn> = needsPathMerge && !includesPath
        ? { ...columns, path: table.path }
        : columns
      const where = pathPlan.kind === 'sql' ? and(baseWhere, pathPlan.predicate) : baseWhere
      const rows = app.db
        .select({
          ...selectColumns,
          hits: sql<number>`COALESCE(SUM(${table.hits}), 0)`,
          ...referralExprs,
          rows: sql<number>`COUNT(*)`,
          firstHour: sql<string>`MIN(${table.tsHour})`,
          lastHour: sql<string>`MAX(${table.tsHour})`,
        })
        .from(table.table)
        .where(where)
        .groupBy(...Object.values(selectColumns))
        .all() as unknown as Parameters<typeof toTrafficEventGroup>[1][]
      const entries: TrafficEventGroup[] = []
      for (const row of rows) {
        if (needsPathMerge && !matchesTrafficPathClasses(row.path ?? '', pathClasses)) continue
        if (needsPathMerge && !includesPath) {
          const groupRow = { ...row }
          delete groupRow.path
          entries.push(toTrafficEventGroup(table.kind, groupRow))
        } else {
          entries.push(toTrafficEventGroup(table.kind, row))
        }
      }
      groupEntries.push(...(needsPathMerge || needsOperatorMerge ? mergeTrafficEventGroups(entries, groupBy) : entries))
    }

    let crawlerTotal = 0
    let crawlerSegments = { content: 0, sitemap: 0, robots: 0, asset: 0, other: 0 }
    let aiUserFetchTotal = 0
    let aiReferralCounts = aiReferralClassCounts(0, 0, 0)
    let aiReferralTotalHits = 0
    let aiReferralNonHopHits = 0
    let aiReferralLandedHits = 0
    let socialReferralCounts = aiReferralClassCounts(0, 0, 0)
    let socialReferralTotalHits = 0
    let socialReferralNonHopHits = 0
    let socialReferralLandedHits = 0
    let socialReferralSeriesRows: Array<{ bucket: string; hits: number; landed: number }> = []
    let totalEventRows = 0
    const seriesByBucket = new Map<string, TrafficSeriesPoint>()

    if (kinds.has(TrafficEventKinds.crawler)) {
      const crawlerFilters = [
        eq(crawlerEventsHourly.projectId, project.id),
        gte(crawlerEventsHourly.tsHour, sinceIso),
        lte(crawlerEventsHourly.tsHour, untilIso),
      ]
      if (sourceIdParam) crawlerFilters.push(eq(crawlerEventsHourly.sourceId, sourceIdParam))
      crawlerFilters.push(...trafficEventFilterPredicates(TRAFFIC_EVENT_TABLES.crawler, readFilters))
      const crawlerWhere = and(...crawlerFilters)

      // Segment the FULL window by path class (not just the limit-truncated row
      // slice below) so the totals reflect every hit. Buckets sum to the
      // existing `crawlerHits` total, which stays unchanged. Search engines
      // remain counted in `crawlerContentHits` (not_to_build #10).
      const rawPathTotals = app.db
        .select({
          pathNormalized: crawlerEventsHourly.pathNormalized,
          hits: sql<number>`COALESCE(SUM(${crawlerEventsHourly.hits}), 0)`,
          rows: sql<number>`COUNT(*)`,
        })
        .from(crawlerEventsHourly)
        .where(crawlerWhere)
        .groupBy(crawlerEventsHourly.pathNormalized)
        .all()
      const crawlerPathPlan = planTrafficEventPathClasses(
        rawPathTotals.map((r) => r.pathNormalized),
        crawlerEventsHourly.pathNormalized,
        pathClasses,
      )
      const pathTotals = pathClasses.length === 0
        ? rawPathTotals
        : rawPathTotals.filter((r) => matchesTrafficPathClasses(r.pathNormalized, pathClasses))
      const crawlerEffectiveWhere = crawlerPathPlan.kind === 'sql'
        ? and(crawlerWhere, crawlerPathPlan.predicate)
        : crawlerWhere
      collectGroups(TRAFFIC_EVENT_TABLES.crawler, crawlerWhere, crawlerPathPlan)
      crawlerSegments = segmentCrawlerHits(
        pathTotals.map((r) => ({ pathNormalized: r.pathNormalized, hits: Number(r.hits) })),
      )
      crawlerTotal =
        crawlerSegments.content
        + crawlerSegments.sitemap
        + crawlerSegments.robots
        + crawlerSegments.asset
        + crawlerSegments.other
      totalEventRows += pathTotals.reduce((sum, row) => sum + Number(row.rows), 0)

      if (crawlerPathPlan.kind !== 'none') {
        const crawlerSeriesBucket = seriesBucketSql(crawlerEventsHourly.tsHour, granularity)
        // Content-vs-infrastructure is decided per PATH, but grouping the series by
        // (bucket, path) materializes one row per path per bucket, which on a large
        // site is millions of rows for a 90-day window. Instead: read the DISTINCT
        // paths once (the bound the totals query already lives with), classify them
        // in JS, then aggregate per bucket with the non-content set pushed into SQL.
        // Rows returned are now (distinct paths + buckets), never their product.
        // `pathTotals` above already grouped this exact table by this exact
        // column under this exact predicate. Re-running it doubled the grouped
        // scan and re-classified every path a second time.
        const distinctPaths = pathTotals.map((r) => ({ pathNormalized: r.pathNormalized }))
        // Push whichever side is SMALLER into the IN list, so a site that is mostly
        // assets costs the same as one that is mostly pages.
        const contentPaths: string[] = []
        const infraPaths: string[] = []
        for (const { pathNormalized } of distinctPaths) {
          if (classifyTrafficPath(pathNormalized) === TrafficPathClasses.content) contentPaths.push(pathNormalized)
          else infraPaths.push(pathNormalized)
        }
        const useContentList = contentPaths.length <= infraPaths.length
        const listed = useContentList ? contentPaths : infraPaths
        // `inArray` binds one parameter per element and better-sqlite3 compiles
        // with SQLITE_MAX_VARIABLE_NUMBER = 32766, so an unbounded list makes the
        // whole route throw on exactly the high-cardinality sites this rewrite
        // exists to serve. Past the cap, fall back to classifying the grouped
        // rows in JS: more rows returned, but a correct answer instead of a 500.
        const IN_LIST_CAP = 20_000
        const listFitsInSql = crawlerPathPlan.kind !== 'js' && listed.length <= IN_LIST_CAP
        const contentExpr = listed.length === 0
          // An empty list means one side is empty: either every path is content, or none is.
          ? (useContentList ? sql`0` : sql`${crawlerEventsHourly.hits}`)
          : useContentList
            ? sql`CASE WHEN ${inArray(crawlerEventsHourly.pathNormalized, listed)} THEN ${crawlerEventsHourly.hits} ELSE 0 END`
            : sql`CASE WHEN ${inArray(crawlerEventsHourly.pathNormalized, listed)} THEN 0 ELSE ${crawlerEventsHourly.hits} END`

        if (listFitsInSql) {
          const crawlerSeries = app.db
            .select({
              bucket: crawlerSeriesBucket,
              hits: sql<number>`COALESCE(SUM(${crawlerEventsHourly.hits}), 0)`,
              content: sql<number>`COALESCE(SUM(${contentExpr}), 0)`,
            })
            .from(crawlerEventsHourly)
            .where(crawlerEffectiveWhere)
            .groupBy(crawlerSeriesBucket)
            .all()
          for (const row of crawlerSeries) {
            const point = trafficSeriesPoint(seriesByBucket, String(row.bucket))
            point.crawlerHits = Number(row.hits)
            point.crawlerContentHits = Number(row.content)
          }
        } else {
          const contentSet = new Set(useContentList ? contentPaths : infraPaths)
          const grouped = app.db
            .select({
              bucket: crawlerSeriesBucket,
              pathNormalized: crawlerEventsHourly.pathNormalized,
              hits: sql<number>`COALESCE(SUM(${crawlerEventsHourly.hits}), 0)`,
            })
            .from(crawlerEventsHourly)
            .where(crawlerEffectiveWhere)
            .groupBy(crawlerSeriesBucket, crawlerEventsHourly.pathNormalized)
            .all()
          for (const row of grouped) {
            if (!matchesTrafficPathClasses(row.pathNormalized, pathClasses)) continue
            const point = trafficSeriesPoint(seriesByBucket, String(row.bucket))
            const hits = Number(row.hits)
            point.crawlerHits += hits
            const inList = contentSet.has(row.pathNormalized)
            if (useContentList ? inList : !inList) point.crawlerContentHits += hits
          }
        }

        const crawlerPage = pageRowsWithPlan(
          TRAFFIC_EVENT_TABLES.crawler,
          crawlerWhere,
          crawlerPathPlan,
          (r: typeof crawlerEventsHourly.$inferSelect) => r.pathNormalized,
          (where, order, take) => app.db.select().from(crawlerEventsHourly).where(where).orderBy(...order).limit(take).all(),
        )
        rankedPages.push(crawlerPage.map(({ row: r, ...ranked }) => ({
          ...ranked,
          row: {
            kind: TrafficEventKinds.crawler,
            sourceId: r.sourceId,
            tsHour: r.tsHour,
            botId: r.botId,
            operator: r.operator,
            verificationStatus: r.verificationStatus,
            verificationManifests: [],
            verificationUnattributedHits: r.hits,
            pathNormalized: r.pathNormalized,
            pathClass: classifyTrafficPath(r.pathNormalized),
            status: r.status,
            hits: r.hits,
          },
        })))
      }
    }

    if (kinds.has(TrafficEventKinds['ai-user-fetch'])) {
      const userFetchFilters = [
        eq(aiUserFetchEventsHourly.projectId, project.id),
        gte(aiUserFetchEventsHourly.tsHour, sinceIso),
        lte(aiUserFetchEventsHourly.tsHour, untilIso),
      ]
      if (sourceIdParam) userFetchFilters.push(eq(aiUserFetchEventsHourly.sourceId, sourceIdParam))
      userFetchFilters.push(...trafficEventFilterPredicates(TRAFFIC_EVENT_TABLES['ai-user-fetch'], readFilters))
      const userFetchWhere = and(...userFetchFilters)
      const userFetchPathPlan = planForTable(TRAFFIC_EVENT_TABLES['ai-user-fetch'], userFetchWhere)
      const userFetchEffectiveWhere = userFetchPathPlan.kind === 'sql'
        ? and(userFetchWhere, userFetchPathPlan.predicate)
        : userFetchWhere
      collectGroups(TRAFFIC_EVENT_TABLES['ai-user-fetch'], userFetchWhere, userFetchPathPlan)

      if (userFetchPathPlan.kind !== 'none') {
        if (userFetchPathPlan.kind === 'js') {
          const rows = app.db
            .select({
              pathNormalized: aiUserFetchEventsHourly.pathNormalized,
              total: sql<number>`COALESCE(SUM(${aiUserFetchEventsHourly.hits}), 0)`,
              rows: sql<number>`COUNT(*)`,
            })
            .from(aiUserFetchEventsHourly)
            .where(userFetchWhere)
            .groupBy(aiUserFetchEventsHourly.pathNormalized)
            .all()
          for (const row of rows) {
            if (!matchesTrafficPathClasses(row.pathNormalized, pathClasses)) continue
            aiUserFetchTotal += Number(row.total)
            totalEventRows += Number(row.rows)
          }
        } else {
          const total = app.db
            .select({
              total: sql<number>`COALESCE(SUM(${aiUserFetchEventsHourly.hits}), 0)`,
              rows: sql<number>`COUNT(*)`,
            })
            .from(aiUserFetchEventsHourly)
            .where(userFetchEffectiveWhere)
            .get()
          aiUserFetchTotal = Number(total?.total ?? 0)
          totalEventRows += Number(total?.rows ?? 0)
        }

        const userFetchSeriesBucket = seriesBucketSql(aiUserFetchEventsHourly.tsHour, granularity)
        if (userFetchPathPlan.kind === 'js') {
          const userFetchSeries = app.db
            .select({
              bucket: userFetchSeriesBucket,
              pathNormalized: aiUserFetchEventsHourly.pathNormalized,
              hits: sql<number>`COALESCE(SUM(${aiUserFetchEventsHourly.hits}), 0)`,
            })
            .from(aiUserFetchEventsHourly)
            .where(userFetchWhere)
            .groupBy(userFetchSeriesBucket, aiUserFetchEventsHourly.pathNormalized)
            .all()
          for (const row of userFetchSeries) {
            if (!matchesTrafficPathClasses(row.pathNormalized, pathClasses)) continue
            trafficSeriesPoint(seriesByBucket, row.bucket).aiUserFetchHits += Number(row.hits)
          }
        } else {
          const userFetchSeries = app.db
            .select({
              bucket: userFetchSeriesBucket,
              hits: sql<number>`COALESCE(SUM(${aiUserFetchEventsHourly.hits}), 0)`,
            })
            .from(aiUserFetchEventsHourly)
            .where(userFetchEffectiveWhere)
            .groupBy(userFetchSeriesBucket)
            .all()
          for (const row of userFetchSeries) {
            trafficSeriesPoint(seriesByBucket, row.bucket).aiUserFetchHits = Number(row.hits)
          }
        }

        const userFetchPage = pageRowsWithPlan(
          TRAFFIC_EVENT_TABLES['ai-user-fetch'],
          userFetchWhere,
          userFetchPathPlan,
          (r: typeof aiUserFetchEventsHourly.$inferSelect) => r.pathNormalized,
          (where, order, take) => app.db.select().from(aiUserFetchEventsHourly).where(where).orderBy(...order).limit(take).all(),
        )
        rankedPages.push(userFetchPage.map(({ row: r, ...ranked }) => ({
          ...ranked,
          row: {
            kind: TrafficEventKinds['ai-user-fetch'],
            sourceId: r.sourceId,
            tsHour: r.tsHour,
            botId: r.botId,
            operator: r.operator,
            verificationStatus: r.verificationStatus,
            verificationManifests: [],
            verificationUnattributedHits: r.hits,
            pathNormalized: r.pathNormalized,
            status: r.status,
            hits: r.hits,
          },
        })))
      }
    }

    if (kinds.has(TrafficEventKinds['ai-referral'])) {
      const aiFilters = [
        eq(aiReferralEventsHourly.projectId, project.id),
        gte(aiReferralEventsHourly.tsHour, sinceIso),
        lte(aiReferralEventsHourly.tsHour, untilIso),
      ]
      if (sourceIdParam) aiFilters.push(eq(aiReferralEventsHourly.sourceId, sourceIdParam))
      aiFilters.push(...trafficEventFilterPredicates(TRAFFIC_EVENT_TABLES['ai-referral'], readFilters))
      const aiWhere = and(...aiFilters)
      const aiPathPlan = planForTable(TRAFFIC_EVENT_TABLES['ai-referral'], aiWhere)
      const aiEffectiveWhere = aiPathPlan.kind === 'sql' ? and(aiWhere, aiPathPlan.predicate) : aiWhere
      collectGroups(TRAFFIC_EVENT_TABLES['ai-referral'], aiWhere, aiPathPlan)

      if (aiPathPlan.kind !== 'none') {
        // The paid/organic/unknown classes are computed over LANDED hits only: a
        // redirect hop's paid tags are not a paid session, and every other
        // surface's class split already excludes hops. `aiReferralHits` keeps its
        // full-count contract; `landed`/`redirected` say how it divides.
        if (aiPathPlan.kind === 'js') {
          const rows = app.db
            .select({
              landingPathNormalized: aiReferralEventsHourly.landingPathNormalized,
              total: sql<number>`COALESCE(SUM(${aiReferralEventsHourly.sessionsOrHits}), 0)`,
              nonhop: sql<number>`COALESCE(SUM(CASE WHEN ${referralLandedCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
              paid: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.paidSessionsOrHits} ELSE 0 END), 0)`,
              organic: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.organicSessionsOrHits} ELSE 0 END), 0)`,
              rows: sql<number>`COUNT(*)`,
            })
            .from(aiReferralEventsHourly)
            .where(aiWhere)
            .groupBy(aiReferralEventsHourly.landingPathNormalized)
            .all()
          let aiPaid = 0
          let aiOrganic = 0
          for (const row of rows) {
            if (!matchesTrafficPathClasses(row.landingPathNormalized, pathClasses)) continue
            aiReferralTotalHits += Number(row.total)
            aiReferralNonHopHits += Number(row.nonhop)
            aiReferralLandedHits += Number(row.landed)
            aiPaid += Number(row.paid)
            aiOrganic += Number(row.organic)
            totalEventRows += Number(row.rows)
          }
          aiReferralCounts = aiReferralClassCounts(aiReferralLandedHits, aiPaid, aiOrganic)
        } else {
          const total = app.db
            .select({
              total: sql<number>`COALESCE(SUM(${aiReferralEventsHourly.sessionsOrHits}), 0)`,
              nonhop: sql<number>`COALESCE(SUM(CASE WHEN ${referralLandedCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
              paid: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.paidSessionsOrHits} ELSE 0 END), 0)`,
              organic: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.organicSessionsOrHits} ELSE 0 END), 0)`,
              rows: sql<number>`COUNT(*)`,
            })
            .from(aiReferralEventsHourly)
            .where(aiEffectiveWhere)
            .get()
          aiReferralTotalHits = Number(total?.total ?? 0)
          aiReferralNonHopHits = Number(total?.nonhop ?? 0)
          aiReferralLandedHits = Number(total?.landed ?? 0)
          aiReferralCounts = aiReferralClassCounts(
            aiReferralLandedHits,
            Number(total?.paid ?? 0),
            Number(total?.organic ?? 0),
          )
          totalEventRows += Number(total?.rows ?? 0)
        }

        const referralSeriesBucket = seriesBucketSql(aiReferralEventsHourly.tsHour, granularity)
        if (aiPathPlan.kind === 'js') {
          const referralSeries = app.db
            .select({
              bucket: referralSeriesBucket,
              landingPathNormalized: aiReferralEventsHourly.landingPathNormalized,
              hits: sql<number>`COALESCE(SUM(${aiReferralEventsHourly.sessionsOrHits}), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
            })
            .from(aiReferralEventsHourly)
            .where(aiWhere)
            .groupBy(referralSeriesBucket, aiReferralEventsHourly.landingPathNormalized)
            .all()
          for (const row of referralSeries) {
            if (!matchesTrafficPathClasses(row.landingPathNormalized, pathClasses)) continue
            const point = trafficSeriesPoint(seriesByBucket, row.bucket)
            point.aiReferralHits += Number(row.hits)
            point.aiReferralLandedHits += Number(row.landed)
          }
        } else {
          const referralSeries = app.db
            .select({
              bucket: referralSeriesBucket,
              hits: sql<number>`COALESCE(SUM(${aiReferralEventsHourly.sessionsOrHits}), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableReferralCondition()} THEN ${aiReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
            })
            .from(aiReferralEventsHourly)
            .where(aiEffectiveWhere)
            .groupBy(referralSeriesBucket)
            .all()
          for (const row of referralSeries) {
            const point = trafficSeriesPoint(seriesByBucket, row.bucket)
            point.aiReferralHits = Number(row.hits)
            point.aiReferralLandedHits = Number(row.landed)
          }
        }

        const referralPage = pageRowsWithPlan(
          TRAFFIC_EVENT_TABLES['ai-referral'],
          aiWhere,
          aiPathPlan,
          (r: typeof aiReferralEventsHourly.$inferSelect) => r.landingPathNormalized,
          (where, order, take) => app.db.select().from(aiReferralEventsHourly).where(where).orderBy(...order).limit(take).all(),
        )
        rankedPages.push(referralPage.map(({ row: r, ...ranked }) => {
          const counts = aiReferralClassCounts(r.sessionsOrHits, r.paidSessionsOrHits, r.organicSessionsOrHits)
          return {
            ...ranked,
            row: {
              kind: TrafficEventKinds['ai-referral'],
              sourceId: r.sourceId,
              tsHour: r.tsHour,
              product: r.product,
              operator: r.operator,
              sourceDomain: r.sourceDomain,
              evidenceType: r.evidenceType,
              landingPathNormalized: r.landingPathNormalized,
              status: r.status,
              hits: counts.total,
              paidHits: counts.paid,
              organicHits: counts.organic,
              unknownHits: counts.unknown,
            },
          }
        }))
      }
    }

    if (kinds.has(TrafficEventKinds['social-referral'])) {
      const socialFilters = [
        eq(socialReferralEventsHourly.projectId, project.id),
        gte(socialReferralEventsHourly.tsHour, sinceIso),
        lte(socialReferralEventsHourly.tsHour, untilIso),
      ]
      if (sourceIdParam) socialFilters.push(eq(socialReferralEventsHourly.sourceId, sourceIdParam))
      socialFilters.push(...trafficEventFilterPredicates(TRAFFIC_EVENT_TABLES['social-referral'], readFilters))
      const socialWhere = and(...socialFilters)
      const socialPathPlan = planForTable(TRAFFIC_EVENT_TABLES['social-referral'], socialWhere)
      const socialEffectiveWhere = socialPathPlan.kind === 'sql' ? and(socialWhere, socialPathPlan.predicate) : socialWhere
      collectGroups(TRAFFIC_EVENT_TABLES['social-referral'], socialWhere, socialPathPlan)

      if (socialPathPlan.kind !== 'none') {
        if (socialPathPlan.kind === 'js') {
          const rows = app.db
            .select({
              landingPathNormalized: socialReferralEventsHourly.landingPathNormalized,
              total: sql<number>`COALESCE(SUM(${socialReferralEventsHourly.rawHits}), 0)`,
              nonhop: sql<number>`COALESCE(SUM(CASE WHEN ${socialReferralLandedCondition()} THEN ${socialReferralEventsHourly.rawHits} ELSE 0 END), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
              paid: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.paidSessionsOrHits} ELSE 0 END), 0)`,
              organic: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.organicSessionsOrHits} ELSE 0 END), 0)`,
              rows: sql<number>`COUNT(*)`,
            })
            .from(socialReferralEventsHourly)
            .where(socialWhere)
            .groupBy(socialReferralEventsHourly.landingPathNormalized)
            .all()
          let socialPaid = 0
          let socialOrganic = 0
          for (const row of rows) {
            if (!matchesTrafficPathClasses(row.landingPathNormalized, pathClasses)) continue
            socialReferralTotalHits += Number(row.total)
            socialReferralNonHopHits += Number(row.nonhop)
            socialReferralLandedHits += Number(row.landed)
            socialPaid += Number(row.paid)
            socialOrganic += Number(row.organic)
            totalEventRows += Number(row.rows)
          }
          socialReferralCounts = aiReferralClassCounts(socialReferralLandedHits, socialPaid, socialOrganic)
        } else {
          const total = app.db
            .select({
              total: sql<number>`COALESCE(SUM(${socialReferralEventsHourly.rawHits}), 0)`,
              nonhop: sql<number>`COALESCE(SUM(CASE WHEN ${socialReferralLandedCondition()} THEN ${socialReferralEventsHourly.rawHits} ELSE 0 END), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
              paid: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.paidSessionsOrHits} ELSE 0 END), 0)`,
              organic: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.organicSessionsOrHits} ELSE 0 END), 0)`,
              rows: sql<number>`COUNT(*)`,
            })
            .from(socialReferralEventsHourly)
            .where(socialEffectiveWhere)
            .get()
          socialReferralTotalHits = Number(total?.total ?? 0)
          socialReferralNonHopHits = Number(total?.nonhop ?? 0)
          socialReferralLandedHits = Number(total?.landed ?? 0)
          socialReferralCounts = aiReferralClassCounts(
            socialReferralLandedHits,
            Number(total?.paid ?? 0),
            Number(total?.organic ?? 0),
          )
          totalEventRows += Number(total?.rows ?? 0)
        }

        const socialSeriesBucket = seriesBucketSql(socialReferralEventsHourly.tsHour, granularity)
        if (socialPathPlan.kind === 'js') {
          const rows = app.db
            .select({
              bucket: socialSeriesBucket,
              landingPathNormalized: socialReferralEventsHourly.landingPathNormalized,
              hits: sql<number>`COALESCE(SUM(${socialReferralEventsHourly.rawHits}), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
            })
            .from(socialReferralEventsHourly)
            .where(socialWhere)
            .groupBy(socialSeriesBucket, socialReferralEventsHourly.landingPathNormalized)
            .all()
          const byBucket = new Map<string, { bucket: string; hits: number; landed: number }>()
          for (const row of rows) {
            if (!matchesTrafficPathClasses(row.landingPathNormalized, pathClasses)) continue
            const bucket = String(row.bucket)
            const entry = byBucket.get(bucket) ?? { bucket, hits: 0, landed: 0 }
            entry.hits += Number(row.hits)
            entry.landed += Number(row.landed)
            byBucket.set(bucket, entry)
          }
          socialReferralSeriesRows = [...byBucket.values()]
        } else {
          socialReferralSeriesRows = app.db
            .select({
              bucket: socialSeriesBucket,
              hits: sql<number>`COALESCE(SUM(${socialReferralEventsHourly.rawHits}), 0)`,
              landed: sql<number>`COALESCE(SUM(CASE WHEN ${countableSocialReferralCondition()} THEN ${socialReferralEventsHourly.sessionsOrHits} ELSE 0 END), 0)`,
            })
            .from(socialReferralEventsHourly)
            .where(socialEffectiveWhere)
            .groupBy(socialSeriesBucket)
            .all()
            .map((row) => ({ bucket: String(row.bucket), hits: Number(row.hits), landed: Number(row.landed) }))
        }

        const socialPage = pageRowsWithPlan(
          TRAFFIC_EVENT_TABLES['social-referral'],
          socialWhere,
          socialPathPlan,
          (r: typeof socialReferralEventsHourly.$inferSelect) => r.landingPathNormalized,
          (where, order, take) => app.db.select().from(socialReferralEventsHourly).where(where).orderBy(...order).limit(take).all(),
        )
        rankedPages.push(socialPage.map(({ row: r, ...ranked }) => {
          const counts = aiReferralClassCounts(r.sessionsOrHits, r.paidSessionsOrHits, r.organicSessionsOrHits)
          return {
            ...ranked,
            row: {
              kind: TrafficEventKinds['social-referral'],
              sourceId: r.sourceId,
              tsHour: r.tsHour,
              platform: r.platform,
              operator: socialPlatformLabel(r.platform as SocialPlatform),
              sourceDomain: r.sourceDomain,
              evidenceType: r.evidenceType,
              landingPathNormalized: r.landingPathNormalized,
              status: r.status,
              hits: r.rawHits,
              landedHits: counts.total,
              paidHits: counts.paid,
              organicHits: counts.organic,
              unknownHits: counts.unknown,
            },
          }
        }))
      }
    }

    // `ai_user_fetch_likely_fake_hourly` stores no path or status column, so
    // omit the count whenever `path`, `pathClass` or `status` narrows the read.
    const canComputeLikelyFake = pathFilter === null && pathClasses.length === 0 && statusFilter === null
    let aiUserFetchLikelyFakeTotal: number | undefined
    if (canComputeLikelyFake) {
      if (kinds.has(TrafficEventKinds['ai-user-fetch'])) {
        const fakeFilters = [
          eq(aiUserFetchLikelyFakeHourly.projectId, project.id),
          gte(aiUserFetchLikelyFakeHourly.tsHour, sinceIso),
          lte(aiUserFetchLikelyFakeHourly.tsHour, untilIso),
        ]
        if (sourceIdParam) fakeFilters.push(eq(aiUserFetchLikelyFakeHourly.sourceId, sourceIdParam))
        if (agentFilter !== null) fakeFilters.push(eq(aiUserFetchLikelyFakeHourly.botId, agentFilter))
        aiUserFetchLikelyFakeTotal = Number(
          app.db
            .select({ total: sql<number>`COALESCE(SUM(${aiUserFetchLikelyFakeHourly.hits}), 0)` })
            .from(aiUserFetchLikelyFakeHourly)
            .where(and(...fakeFilters))
            .get()?.total ?? 0,
        )
      } else {
        aiUserFetchLikelyFakeTotal = 0
      }
    }

    // Newest hour first, then crawler, AI user-fetch, AI-referral, then each
    // table's keys: a fixed order, so a cursor never repeats or skips a row.
    const { page: rankedPage, nextCursor } = mergeTrafficEventPages(rankedPages, limit, readFilters, sinceIso, untilIso)
    const trimmed: TrafficEventEntry[] = rankedPage.map((ranked) => ranked.row)
    groupEntries.sort(compareTrafficEventGroups)
    const trimmedCrawlerEvents = trimmed.filter(
      (event): event is TrafficCrawlerEventEntry => event.kind === TrafficEventKinds.crawler,
    )
    const trimmedAiUserFetchEvents = trimmed.filter(
      (event): event is TrafficAiUserFetchEventEntry => event.kind === TrafficEventKinds['ai-user-fetch'],
    )
    const crawlerProvenance = crawlerVerificationProvenance(app.db, project.id, trimmedCrawlerEvents)
    const aiUserFetchProvenance = aiUserFetchVerificationProvenance(app.db, project.id, trimmedAiUserFetchEvents)
    const eventsWithProvenance: TrafficEventEntry[] = trimmed.map((event) => {
      if (event.kind === TrafficEventKinds.crawler) {
        const provenance = crawlerProvenance.get(verificationEventKey(event))
        return provenance ? { ...event, ...provenance } : event
      }
      if (event.kind === TrafficEventKinds['ai-user-fetch']) {
        const provenance = aiUserFetchProvenance.get(verificationEventKey(event))
        return provenance ? { ...event, ...provenance } : event
      }
      return event
    })

    const coverageScope = (col: SQLiteColumn, srcCol: SQLiteColumn) =>
      sourceIdParam ? and(eq(col, project.id), eq(srcCol, sourceIdParam))! : eq(col, project.id)
    const socialSelected = kinds.has(TrafficEventKinds['social-referral'])
    const socialOnly = socialSelected && kinds.size === 1
    const firstSocialHit = app.db.select({ v: sql<string | null>`MIN(${socialReferralEventsHourly.tsHour})` })
      .from(socialReferralEventsHourly)
      .where(coverageScope(socialReferralEventsHourly.projectId, socialReferralEventsHourly.sourceId)).get()?.v
    const firstClassified = socialSelected ? app.db.select({ v: sql<string | null>`MIN(${trafficSources.socialReferralCoverageStart})` })
      .from(trafficSources).where(coverageScope(trafficSources.projectId, trafficSources.id)).get()?.v : null
    const socialStart = [firstClassified, firstSocialHit].filter((v): v is string => !!v).sort()[0] ?? null
    const socialKey = socialStart && seriesBucketOf(socialStart, granularity)
    const recorded = trafficRecordedThrough(app.db, project.id, sourceIdParam)
    const includeSocialFields = socialSelected && (socialReferralSeriesRows.length > 0
      || (kindParam && kindParam !== 'all' && socialStart && socialStart <= untilIso
        && (recorded.anyThroughMs === null || since.getTime() < recorded.anyThroughMs)))
    for (const row of socialReferralSeriesRows) {
      const point = trafficSeriesPoint(seriesByBucket, row.bucket)
      point.socialReferralHits = row.hits
      point.socialReferralLandedHits = row.landed
    }

    const response: TrafficEventsResponse = {
      windowStart: sinceIso,
      windowEnd: untilIso,
      series: (() => {
        const points = completeTrafficSeries(since, until, granularity, seriesByBucket)
        // Earliest observation for the SELECTION being charted. Scoped to the
        // request's sourceId, because a per-source view that inherits another
        // source's coverage marks pre-connection buckets measured and then fits
        // a confident slope through zeros that were never recorded.
        // Still not window-bound: when recording began does not change with the
        // range being viewed.
        const firsts = [
          app.db.select({ v: sql<string>`MIN(${crawlerEventsHourly.tsHour})` })
            .from(crawlerEventsHourly)
            .where(coverageScope(crawlerEventsHourly.projectId, crawlerEventsHourly.sourceId)).get()?.v,
          app.db.select({ v: sql<string>`MIN(${aiUserFetchEventsHourly.tsHour})` })
            .from(aiUserFetchEventsHourly)
            .where(coverageScope(aiUserFetchEventsHourly.projectId, aiUserFetchEventsHourly.sourceId)).get()?.v,
          app.db.select({ v: sql<string>`MIN(${aiReferralEventsHourly.tsHour})` })
            .from(aiReferralEventsHourly)
            .where(coverageScope(aiReferralEventsHourly.projectId, aiReferralEventsHourly.sourceId)).get()?.v,
          firstSocialHit,
          firstClassified,
        ].filter((v): v is string => typeof v === 'string' && v.length > 0)
        // Referral hours counted by the older arrival rule can read high and cannot
        // be recounted. Same selection scope as coverage, and likewise not
        // window-bound.
        const referralCountingChangedAt = aiReferralOlderCountUntil(app.db, { projectId: project.id, sourceId: sourceIdParam })
        const referralCountingChangedMs = referralCountingChangedAt === null ? null : Date.parse(referralCountingChangedAt)
        // User-fetch hours whose browser-agent requests were counted under
        // older rules can read high or low, and were not recounted.
        const userFetchCountingChangedAt = aiUserFetchOlderCountUntil(app.db, { projectId: project.id, sourceId: sourceIdParam })
        const userFetchCountingChangedMs = userFetchCountingChangedAt === null ? null : Date.parse(userFetchCountingChangedAt)
        const coverageStart = socialOnly ? socialStart : firsts.sort()[0] ?? null
        // A DAY bucket is `YYYY-MM-DD` (`substr(ts_hour, 1, 10)`) and needs a time
        // appended; an HOUR bucket IS `ts_hour`, ALREADY a full ISO instant
        // (`2026-05-14T23:00:00.000Z`). Appending to the hour form produced
        // `...000Z:00:00.000Z`, which parses to NaN, so the `Number.isFinite`
        // guard below always failed and the partial-hour exclusion was dead code
        // on the hourly series: flat traffic read mid-hour reported a decline.
        const bucketStartMs = (bucket: string): number => seriesBucketStartMs(bucket, granularity)
        // The newest bucket is partial whenever `until` lands inside it rather
        // than on its boundary, which is the default case (`until` = now).
        const lastBucket = points.length ? points[points.length - 1]!.bucket : null
        const lastBucketStartMs = lastBucket === null ? null : bucketStartMs(lastBucket)
        const trailingBucketIsPartial = lastBucketStartMs !== null
          && Number.isFinite(lastBucketStartMs)
          && until.getTime() < nextSeriesBucketStartMs(lastBucketStartMs, granularity)
        // A bucket before coverage reads 0 because nothing was recording, not
        // because nothing happened. Compare on the bucket's own granularity so
        // the day coverage began is measured, not half-measured.
        const coverageKey = coverageStart === null ? null : seriesBucketOf(coverageStart, granularity)
        for (const pt of points) {
          pt.measured = coverageKey === null ? false : seriesBucketOf(pt.bucket, granularity) >= coverageKey
        }
        // A stalled sync leaves empty buckets unmeasured. Hits at the
        // watermark or retained from a previous source still count, but
        // every measured bucket ending past the oldest watermark is partial.
        const stoppedBuckets = new Set<string>()
        for (const pt of points) {
          if (!pt.measured) continue
          const startMs = bucketStartMs(pt.bucket)
          const hasHits = pt.crawlerHits > 0 || pt.aiUserFetchHits > 0 || pt.aiReferralHits > 0 || (pt.socialReferralHits ?? 0) > 0
          if (!hasHits && recorded.anyThroughMs !== null && startMs >= recorded.anyThroughMs) {
            pt.measured = false
          } else if (recorded.allThroughMs !== null && nextSeriesBucketStartMs(startMs, granularity) > recorded.allThroughMs) {
            stoppedBuckets.add(pt.bucket)
          }
        }
        if (includeSocialFields && socialKey) {
          for (const pt of points) {
            if (!pt.measured || seriesBucketOf(pt.bucket, granularity) < socialKey) continue
            pt.socialReferralHits ??= 0
            pt.socialReferralLandedHits ??= 0
          }
        }
        // The FIRST measured bucket is itself partial whenever recording or the
        // requested range began INSIDE it rather than on its boundary.
        // `measured` compares at bucket granularity, so that first bucket
        // reads as fully measured while holding only the tail of one. Left in,
        // a site flat at 10 hits/hour whose source connected at 14:00 contributes
        // a 100-hit first day against 240-hit neighbours, and the fit returns a
        // confident CLIMB for traffic that never changed. The trailing-edge error
        // mirrored, and the trailing guard alone left it in place.
        const firstMeasuredIdx = points.findIndex((pt) => pt.measured)
        const coverageStartMs = coverageStart === null ? null : Date.parse(coverageStart)
        const leadingBucketIsPartial = firstMeasuredIdx >= 0
          && coverageStartMs !== null
          && Number.isFinite(coverageStartMs)
          // Strict: recording and range starting on the boundary leave a WHOLE bucket.
          && Math.max(coverageStartMs, since.getTime()) > bucketStartMs(points[firstMeasuredIdx]!.bucket)
        // Fitted server-side so the CLI and every other consumer get the same
        // line the chart draws (the UI/CLI parity rule). Points are densified,
        // so a quiet day is a real 0 in the fit rather than a gap.
        return {
          granularity,
          points,
          coverageStart,
          ...(socialSelected ? { socialReferralCoverageStart: socialStart } : {}),
          aiReferralCountingChangedAt: referralCountingChangedAt,
          aiUserFetchCountingChangedAt: userFetchCountingChangedAt,
          recordedThrough: recorded.anyThroughMs === null ? null : new Date(recorded.anyThroughMs).toISOString(),
          // The buckets the fits leave out as partial, in bucket order, named for
          // a chart to draw as partial. An unmeasured bucket is never partial.
          partialBuckets: points.filter((pt, i) => pt.measured && (
            (i === firstMeasuredIdx && leadingBucketIsPartial)
            || stoppedBuckets.has(pt.bucket)
            || (i === points.length - 1 && trailingBucketIsPartial)
          )).map((pt) => pt.bucket),
          // Two edges are excluded from the fit, both for the same reason: a
          // bucket that is not a full reading must not be treated as one.
          //
          // Leading: unmeasured buckets predate recording (or follow every
          // source's last sync), so they are the ABSENCE of a reading, not a
          // reading of zero. Buckets a source stopped reporting inside or before
          // go too, for the same reason. The first MEASURED
          // bucket goes too when recording or the range began inside it, since
          // a fraction of a bucket read as a whole slopes the fit up out of nothing.
          //
          // Trailing: `until` defaults to now, so the newest bucket holds only
          // the elapsed fraction of the current period. A site flat at 500/day
          // read at 02:00 UTC gives [...500, 500, 40] and the fit returns a
          // confident decline for a site that is not declining. Same class of
          // error as the leading edge, and the one the leading guard alone
          // would have left in place.
          //
          // The referral fit also drops every bucket that begins before the
          // arrival rule changed, the bucket it changed inside included: those
          // hours were counted by an older rule that can read high, and a line
          // across the change slopes down for traffic that held steady. The
          // user-fetch fit does the same at the browser-agent counting change.
          //
          // linearTrend skips nulls while surviving points keep their true
          // index, so dropping an edge does not compress the x-axis.
          trends: (() => {
            const usable = (pt: TrafficSeriesPoint, i: number) =>
              pt.measured
              && !(i === firstMeasuredIdx && leadingBucketIsPartial)
              && !stoppedBuckets.has(pt.bucket)
              && !(i === points.length - 1 && trailingBucketIsPartial)
            const countedByCurrentRule = (pt: TrafficSeriesPoint) =>
              referralCountingChangedMs === null || bucketStartMs(pt.bucket) >= referralCountingChangedMs
            const countedByPageLoads = (pt: TrafficSeriesPoint) =>
              userFetchCountingChangedMs === null || bucketStartMs(pt.bucket) >= userFetchCountingChangedMs
            const series = (pick: (pt: TrafficSeriesPoint) => number, include: (pt: TrafficSeriesPoint) => boolean = () => true) =>
              linearTrend(points.map((pt, i) => (usable(pt, i) && include(pt) ? pick(pt) : null)))
            return {
              crawlerContentHits: series((pt) => pt.crawlerContentHits),
              aiUserFetchHits: series((pt) => pt.aiUserFetchHits, countedByPageLoads),
              aiReferralLandedHits: series((pt) => pt.aiReferralLandedHits, countedByCurrentRule),
            }
          })(),
        }
      })(),
      totals: {
        crawlerHits: crawlerTotal,
        crawlerContentHits: crawlerSegments.content,
        crawlerInfraHits: sumInfraHits(crawlerSegments),
        crawlerSegments,
        aiUserFetchHits: aiUserFetchTotal,
        ...(aiUserFetchLikelyFakeTotal !== undefined ? { aiUserFetchLikelyFakeHits: aiUserFetchLikelyFakeTotal } : {}),
        aiReferralHits: aiReferralTotalHits,
        aiReferralLandedHits,
        aiReferralRedirectedHits: aiReferralTotalHits - aiReferralNonHopHits,
        aiReferralPaidHits: aiReferralCounts.paid,
        aiReferralOrganicHits: aiReferralCounts.organic,
        aiReferralUnknownHits: aiReferralCounts.unknown,
        ...(includeSocialFields
          ? {
              socialReferralHits: socialReferralTotalHits,
              socialReferralLandedHits,
              socialReferralRedirectedHits: socialReferralTotalHits - socialReferralNonHopHits,
              socialReferralPaidHits: socialReferralCounts.paid,
              socialReferralOrganicHits: socialReferralCounts.organic,
              socialReferralUnknownHits: socialReferralCounts.unknown,
            }
          : {}),
      },
      filters: responseFilters,
      eventRows: {
        total: totalEventRows,
        returned: trimmed.length,
        truncated: nextCursor !== null,
        nextCursor,
      },
      events: eventsWithProvenance,
      ...(groupBy
        ? {
            groups: {
              by: groupBy,
              total: groupEntries.length,
              returned: Math.min(groupEntries.length, limit),
              truncated: groupEntries.length > limit,
              entries: groupEntries.slice(0, limit),
            },
          }
        : {}),
    }
    return response
  })
}

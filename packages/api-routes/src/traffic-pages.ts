import { isDeepStrictEqual } from 'node:util'
import type { FastifyInstance } from 'fastify'
import { and, desc, eq, gte, inArray, lt, lte, notInArray, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import {
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  crawlerEventsHourly,
  measurementPlanVersions,
  runs,
  trafficSources,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  aiReferralClassCounts,
  aiReferralEngineLabel,
  aiReferralEngineSchema,
  ANSWER_ENGINE_IDENTITIES,
  citedUrlHost,
  CloudflareQueueDrainStopReasons,
  cloudflareQueueDrainSummarySchema,
  classifyTrafficPath,
  compareText,
  effectiveDomains,
  hostMatchesAnyDomain,
  hostMatchesDomain,
  hostOf,
  LOCATION_REDIRECT_STATUSES,
  MEASUREMENT_PLAN_V2_SCHEMA_VERSION,
  notFound,
  isIsoInstant,
  parseInclusiveEndMs,
  parseStoredMeasurementPlanAnyVersion,
  parseTrafficPagesPathClasses,
  QueryClasses,
  RunKinds,
  shellQuote,
  TRAFFIC_PAGES_DEFAULT_LIMIT,
  TRAFFIC_PAGES_DEFAULT_WINDOW_DAYS,
  TRAFFIC_PAGES_MAX_LIMIT,
  TRAFFIC_PAGES_PATH_CLASS_HINT,
  TrafficPagesDimensions,
  TrafficPagesQueryClassBases,
  TrafficPagesScopeModes,
  TrafficPagesSorts,
  trafficPagesSortSchema,
  CloudflareTrafficDeliveryModes,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  validationError,
  VerificationStatuses,
  WebBotAuthCoverages,
  type WebBotAuthCoverage,
  type CloudflareQueueDrainSummary,
  type TrafficPageEntry,
  type TrafficPagesClassCounts,
  type TrafficPagesQueryClassBasis,
  type TrafficPagesResponse,
  type TrafficPagesSort,
} from '@canonry/canonry-contracts'
import {
  BROWSER_AGENT_BOT_IDS,
  normalizeTrafficPathPattern,
  operatorTrafficKinds,
  SEARCH_ENGINE_CRAWLER_BOT_IDS,
  trafficPagePath,
  type OperatorTrafficKinds,
} from '@canonry/canonry-integration-traffic'
import { aiReferralOlderCountUntil } from './ai-referral-arrivals.js'
import { countableReferralCondition, referralLandedCondition } from './ai-referral-status.js'
import { aiUserFetchOlderCountUntil } from './ai-user-fetch-counting.js'
import { workerReportsWebBotAuth } from './cloudflare-worker-version.js'
import {
  cursorDigest,
  decodePageCursor,
  encodePageCursor,
  optionalQueryString,
  parsePageLimit,
  refuseUnknownQueryParams,
  scanCitedPages,
  type CitedPagesScan,
} from './cited-pages-scan.js'
import { resolveProject } from './helpers.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import { CLOUDFLARE_QUEUE_RESIDUAL_WARN_COUNT } from './traffic-limits.js'
import { isCloudflareDirectPush, trafficRecordedThrough, trafficSourcePullWatermark } from './traffic-recording.js'

const KNOWN_PARAMS = new Set(['since', 'until', 'sourceId', 'domain', 'path', 'pathClass', 'sort', 'engine', 'limit', 'cursor'])
const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const REDIRECT_STATUSES = [...LOCATION_REDIRECT_STATUSES]
const CURSOR_REFUSED = '"cursor" is not a cursor from this read. Pass the nextCursor of the previous page unchanged.'

interface ClassTally {
  nonBrand: number
  branded: number
  unclassified: number
}

/** The traffic figures of a page or of the window, counted: 0 where nothing was read. */
interface TrafficCounts {
  aiCrawlerHits: number
  aiCrawlerVerifiedHits: number
  searchEngineCrawlerHits: number
  aiUserFetchHits: number
  aiReferralArrivals: number
  aiReferralOrganicArrivals: number
  aiReferralPaidArrivals: number
  aiReferralUnknownArrivals: number
  redirectHops: { aiCrawler: number; searchEngineCrawler: number; aiUserFetch: number; aiReferral: number }
}

interface PageAggregate extends TrafficCounts {
  path: string
  cited: ClassTally
  citedHosts: Set<string>
}

/** The traffic figures as published, each null when `engine` leaves it unmeasured. */
type TrafficFigures = Pick<TrafficPageEntry,
  'aiCrawlerHits' | 'aiCrawlerVerifiedHits' | 'searchEngineCrawlerHits' | 'aiUserFetchHits' | 'aiReferralArrivals'
  | 'aiReferralOrganicArrivals' | 'aiReferralPaidArrivals' | 'aiReferralUnknownArrivals' | 'redirectHops'>

/** Without `engine` every figure is measured. */
const EVERY_KIND: OperatorTrafficKinds = { aiCrawler: true, searchEngineCrawler: true, aiUserFetch: true, aiReferral: true, browserAgent: true }

// A delayed or archived hit establishes its own count. Only coverage can
// establish zero, independently for each page, total and redirect count.
function measured(covered: boolean, value: number): number | null {
  return covered || value > 0 ? value : null
}

function publishedFigures(counts: TrafficCounts, kinds: OperatorTrafficKinds): TrafficFigures {
  return {
    aiCrawlerHits: measured(kinds.aiCrawler, counts.aiCrawlerHits),
    aiCrawlerVerifiedHits: measured(kinds.aiCrawler, counts.aiCrawlerVerifiedHits),
    searchEngineCrawlerHits: measured(kinds.searchEngineCrawler, counts.searchEngineCrawlerHits),
    aiUserFetchHits: measured(kinds.aiUserFetch, counts.aiUserFetchHits),
    aiReferralArrivals: measured(kinds.aiReferral, counts.aiReferralArrivals),
    aiReferralOrganicArrivals: measured(kinds.aiReferral, counts.aiReferralOrganicArrivals),
    aiReferralPaidArrivals: measured(kinds.aiReferral, counts.aiReferralPaidArrivals),
    aiReferralUnknownArrivals: measured(kinds.aiReferral, counts.aiReferralUnknownArrivals),
    redirectHops: {
      aiCrawler: measured(kinds.aiCrawler, counts.redirectHops.aiCrawler),
      searchEngineCrawler: measured(kinds.searchEngineCrawler, counts.redirectHops.searchEngineCrawler),
      aiUserFetch: measured(kinds.aiUserFetch, counts.redirectHops.aiUserFetch),
      aiReferral: measured(kinds.aiReferral, counts.redirectHops.aiReferral),
    },
  }
}

/**
 * The page key of a stored traffic path. Stored paths are already patterns
 * (`:id` segments, no query) but may keep a trailing slash, so `/pricing/`
 * and `/pricing` are one page here, as they are for a cited link. A stored
 * value that is not a path, such as `(path not recorded)` on hours counted
 * before their bot was recognized, is kept as it is: it names no page, so
 * it is its own row and never joins a cited link.
 */
function storedPageKey(stored: string): string {
  if (!stored.startsWith('/')) return stored
  return trafficPagePath(normalizeTrafficPathPattern(stored)) ?? '/'
}

/**
 * A page and the pages under it: `/faq` holds `/faq` and `/faq/x`, never
 * `/faqs`, and `/` holds every path but no unrecorded one. The same rule as
 * the traffic events read's `path`.
 */
function pageWithin(key: string, page: string): boolean {
  if (page === '/') return key.startsWith('/')
  return key === page || key.startsWith(`${page}/`)
}

/**
 * A paging cursor that carries its window, so a later page reads the first
 * page's window even when `until` was left to mean "now". The window is part
 * of the checked basis, so a cursor whose window was edited is refused. It
 * also carries the evidence fingerprint of the first page (`evidenceOf`).
 */
function encodeTrafficPagesCursor(since: string, until: string, basis: unknown, offset: number, evidence: string): string {
  return Buffer.from(JSON.stringify({ v: 1, w: [since, until], e: evidence, c: encodePageCursor(basis, offset) })).toString('base64url')
}

function readTrafficPagesCursor(raw: string): { since: string; until: string; evidence: string; inner: string } {
  let body: unknown
  try {
    body = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    throw validationError(CURSOR_REFUSED)
  }
  const value = body as { v?: unknown; w?: unknown; e?: unknown; c?: unknown } | null
  if (value === null || typeof value !== 'object' || value.v !== 1 || typeof value.c !== 'string' || typeof value.e !== 'string' || !Array.isArray(value.w)) {
    throw validationError(CURSOR_REFUSED)
  }
  const [since, until] = value.w as unknown[]
  if (value.w.length !== 2 || typeof since !== 'string' || typeof until !== 'string'
    || Number.isNaN(Date.parse(since)) || Number.isNaN(Date.parse(until))) {
    throw validationError(CURSOR_REFUSED)
  }
  return { since, until, evidence: value.e, inner: value.c }
}

/**
 * What the rows stand on: every matching row in order, with its figures, the
 * sweeps read and how their answers were classed. Sources keep adding hits to
 * stored hours (the hour that holds `until` above all), sweeps finish after
 * they start, and a project can lose or gain its brand names, so a later page
 * can find other rows in the same window, or rows classed another way. Its
 * offsets would then skip or repeat rows, so the cursor carries this and a
 * page that differs is refused. A sync time alone changes nothing here.
 */
function evidenceOf(pages: PageAggregate[], scan: CitedPagesScan, basis: TrafficPagesQueryClassBasis, signatureCoverage: WebBotAuthCoverage | undefined): string {
  return cursorDigest([
    pages.map((page) => [
      page.path, page.aiCrawlerHits, page.aiCrawlerVerifiedHits, page.searchEngineCrawlerHits, page.aiUserFetchHits,
      page.aiReferralArrivals, page.aiReferralOrganicArrivals, page.aiReferralPaidArrivals, page.aiReferralUnknownArrivals,
      page.redirectHops, page.cited, [...page.citedHosts].sort(compareText),
    ]),
    scan.latestRun?.id ?? null, scan.runCount, scan.sweepsWithPages, scan.classTotals ?? null,
    scan.answersPagesNotCaptured, scan.answersPagesIncomplete, basis,
    // Keep prior cursors intact unless signature coverage changes the figures.
    ...(signatureCoverage ? [signatureCoverage] : []),
  ])
}

/**
 * The sites each run counted as the project's own, for the runs of a
 * published plan: the plan froze them (`identities.projectBrand.ownedHosts`,
 * a v1 plan's `effectiveOwnedHosts`), as the plan's reports read them, so a
 * later change to the project's domains moves none of its citations. A run of
 * no plan is not in the map: it reads the project's domains as they are now.
 */
function frozenOwnSitesByRun(db: DatabaseClient, projectId: string, scanRuns: CitedPagesScan['runs']): Map<string, readonly string[]> {
  const versionIds = [...new Set(scanRuns.flatMap((run) => (run.measurementPlanVersionId ? [run.measurementPlanVersionId] : [])))]
  const versions = versionIds.length === 0
    ? []
    : db.select({ id: measurementPlanVersions.id, canonicalJson: measurementPlanVersions.canonicalJson })
      .from(measurementPlanVersions)
      .where(and(eq(measurementPlanVersions.projectId, projectId), inArray(measurementPlanVersions.id, versionIds)))
      .all()
  const sitesByVersion = new Map(versions.map((version) => {
    const plan = parseStoredMeasurementPlanAnyVersion(version.canonicalJson)
    return [version.id, plan.schemaVersion === MEASUREMENT_PLAN_V2_SCHEMA_VERSION ? plan.identities.projectBrand.ownedHosts : plan.effectiveOwnedHosts]
  }))
  const byRun = new Map<string, readonly string[]>()
  for (const run of scanRuns) {
    const frozen = run.measurementPlanVersionId ? sitesByVersion.get(run.measurementPlanVersionId) : undefined
    if (frozen) byRun.set(run.id, frozen)
  }
  return byRun
}

/**
 * A traffic row of one operator. Stored operators keep the rules' spelling,
 * but the demo seed writes them lower case; operator names are ASCII, which
 * SQLite's lower() folds.
 */
const ofOperatorNamed = (column: SQLiteColumn, operator: string): SQL => sql`lower(${column}) = ${operator.toLowerCase()}`

/**
 * Under one engine, when its operator's referral and browser-agent hours began
 * being counted the current way. A source's markers
 * (`ai_referral_older_count_until`, `ai_user_fetch_older_count_until`) cover
 * every operator's rows at once, so another operator's hours counted the older
 * way say nothing of this one's figures. For each selected source with a
 * marker, the end of the operator's last hour before it (its referrals; its
 * hosted browser agents' fetches, counted or judged likely fake), never after
 * the marker; the latest over the sources, or null when none holds such an
 * hour. Archived sources count, as for the project-wide notes.
 */
function operatorCountingChangedAt(
  db: DatabaseClient,
  scope: { projectId: string; sourceId: string | null; operator: string },
): { aiReferral: string | null; aiUserFetch: string | null } {
  const sources = db.select({
    id: trafficSources.id,
    referralUntil: trafficSources.aiReferralOlderCountUntil,
    userFetchUntil: trafficSources.aiUserFetchOlderCountUntil,
  }).from(trafficSources).where(scope.sourceId !== null
    ? and(eq(trafficSources.projectId, scope.projectId), eq(trafficSources.id, scope.sourceId))
    : eq(trafficSources.projectId, scope.projectId)).all()
  const lastReferralHour = (sourceId: string, until: string) => db.select({ tsHour: aiReferralEventsHourly.tsHour })
    .from(aiReferralEventsHourly)
    .where(and(
      eq(aiReferralEventsHourly.projectId, scope.projectId), eq(aiReferralEventsHourly.sourceId, sourceId),
      lt(aiReferralEventsHourly.tsHour, until), ofOperatorNamed(aiReferralEventsHourly.operator, scope.operator),
    ))
    .orderBy(desc(aiReferralEventsHourly.tsHour)).limit(1).get()?.tsHour ?? null
  const browserAgents = [...BROWSER_AGENT_BOT_IDS]
  const lastBrowserAgentHour = (sourceId: string, until: string) => {
    const counted = db.select({ tsHour: aiUserFetchEventsHourly.tsHour })
      .from(aiUserFetchEventsHourly)
      .where(and(
        eq(aiUserFetchEventsHourly.projectId, scope.projectId), eq(aiUserFetchEventsHourly.sourceId, sourceId),
        lt(aiUserFetchEventsHourly.tsHour, until), inArray(aiUserFetchEventsHourly.botId, browserAgents),
        ofOperatorNamed(aiUserFetchEventsHourly.operator, scope.operator),
      ))
      .orderBy(desc(aiUserFetchEventsHourly.tsHour)).limit(1).get()?.tsHour ?? null
    const likelyFake = db.select({ tsHour: aiUserFetchLikelyFakeHourly.tsHour })
      .from(aiUserFetchLikelyFakeHourly)
      .where(and(
        eq(aiUserFetchLikelyFakeHourly.projectId, scope.projectId), eq(aiUserFetchLikelyFakeHourly.sourceId, sourceId),
        lt(aiUserFetchLikelyFakeHourly.tsHour, until), inArray(aiUserFetchLikelyFakeHourly.botId, browserAgents),
        ofOperatorNamed(aiUserFetchLikelyFakeHourly.operator, scope.operator),
      ))
      .orderBy(desc(aiUserFetchLikelyFakeHourly.tsHour)).limit(1).get()?.tsHour ?? null
    return counted === null || (likelyFake !== null && Date.parse(likelyFake) > Date.parse(counted)) ? likelyFake : counted
  }
  const latestEnd = (markerOf: (source: (typeof sources)[number]) => string | null, lastHour: (sourceId: string, until: string) => string | null) => {
    let latestMs: number | null = null
    for (const source of sources) {
      const until = markerOf(source)
      const tsHour = until === null ? null : lastHour(source.id, until)
      if (until === null || tsHour === null) continue
      const endMs = Math.min(Date.parse(tsHour) + HOUR_MS, Date.parse(until))
      if (latestMs === null || endMs > latestMs) latestMs = endMs
    }
    return latestMs === null ? null : new Date(latestMs).toISOString()
  }
  return {
    aiReferral: latestEnd((source) => source.referralUntil, lastReferralHour),
    aiUserFetch: latestEnd((source) => source.userFetchUntil, lastBrowserAgentHour),
  }
}

/** Archived and paused sources may still have rows in the requested window. */
function selectedSources(db: DatabaseClient, projectId: string, sourceId: string | null) {
  return db.select({
    id: trafficSources.id,
    sourceType: trafficSources.sourceType,
    status: trafficSources.status,
    configJson: trafficSources.configJson,
    lastSyncedAt: trafficSources.lastSyncedAt,
    lastWorkerVersion: trafficSources.lastWorkerVersion,
    webBotAuthCoverageStartedAt: trafficSources.webBotAuthCoverageStartedAt,
    createdAt: trafficSources.createdAt,
    queueBacklogCount: trafficSources.queueBacklogCount,
    queueBacklogObservedAt: trafficSources.queueBacklogObservedAt,
  }).from(trafficSources).where(sourceId !== null
    ? and(eq(trafficSources.projectId, projectId), eq(trafficSources.id, sourceId))
    : eq(trafficSources.projectId, projectId)).all()
}
type SelectedSource = ReturnType<typeof selectedSources>[number]

function signedWorkerCoverage(connected: boolean, supported: boolean, firstReport: number | null, synced: number, through: number, since: number, until: number, settled: number): WebBotAuthCoverage {
  if (!connected || !supported || firstReport === null || !(firstReport < until && synced >= since)) return 'unmeasured'
  return firstReport <= since && through >= settled ? 'full' : 'partial'
}

function bestSignatureCoverage(full: boolean, partial: boolean): WebBotAuthCoverage {
  return full ? 'full' : partial ? 'partial' : 'unmeasured'
}

// A late first report on one source cannot supply the missing end of
// another. Keep the strongest bounds observed on a single Worker.
// Today is still filling, so delivery only has to reach 00:00 UTC today.
function signatureCoverageOf(workers: SelectedSource[], queueUnread: ReadonlyMap<string, number>, since: number, until: number, nowMs: number): WebBotAuthCoverage {
  const settled = Math.max(since, Math.min(until, Math.floor(nowMs / DAY_MS) * DAY_MS))
  const states = new Set(workers.map(source => {
    const synced = syncedMsOf(source)
    return signedWorkerCoverage(
      source.status === TrafficSourceStatuses.connected,
      workerReportsWebBotAuth(source.lastWorkerVersion),
      source.webBotAuthCoverageStartedAt === null ? null : Date.parse(source.webBotAuthCoverageStartedAt),
      synced, queueUnread.get(source.id) ?? synced, since, until, settled,
    )
  }))
  return bestSignatureCoverage(states.has(WebBotAuthCoverages.full), states.has(WebBotAuthCoverages.partial))
}

const syncedMsOf = (source: SelectedSource) => {
  const pulledAt = trafficSourcePullWatermark(source)
  return pulledAt ? Date.parse(pulledAt) : Number.NaN
}

/**
 * Where each selected source that pulls its events and has never synced
 * should have begun reading. It has read nothing since, so the window can miss
 * its traffic from there: from the hour it was connected when it collects
 * only from then on (`startFromNow`), and from any hour otherwise, since its
 * first sync can reach back into history (negative infinity).
 * `trafficRecordedThrough` leaves these out: they have no watermark to read.
 */
function neverSyncedReadFrom(sources: readonly SelectedSource[]): number[] {
  return sources
    .filter((source) => !isCloudflareDirectPush(source) && !Number.isFinite(syncedMsOf(source)))
    .map((source) => {
      const connectedMs = Date.parse(source.createdAt)
      return source.configJson.startFromNow === true && Number.isFinite(connectedMs) ? connectedMs : Number.NEGATIVE_INFINITY
    })
}

/**
 * How long before a pull of a Cloudflare Worker's queue a request it leaves
 * behind can have been made, once every request queued before that pull was
 * taken. The Worker queues a request only once the site has answered it, and
 * a sync that keeps up leaves behind the requests that arrived while it
 * drained (15 minutes at the longest), so its next pull can bring requests
 * made that long before the last one.
 */
const QUEUE_PULL_LATE_MS = 30 * 60_000

/** A sync runs well under this, so the one that made a pull began no earlier. */
const QUEUE_SYNC_LOOKBACK_MS = HOUR_MS

/**
 * Whether a queue sync that left requests waiting took every one waiting when
 * it began, so those it left arrived while it ran: it kept pulling until its
 * deadline, pull cap or empty pulls, and pulled at least as many as Cloudflare
 * reported at its first pull. A sync that took fewer, met only entries without
 * a lease, or failed can leave requests of any age behind.
 */
function queueSyncKeptUp(drain: CloudflareQueueDrainSummary): boolean {
  switch (drain.stopReason) {
    case CloudflareQueueDrainStopReasons['backlog-empty']:
      return true
    case CloudflareQueueDrainStopReasons.deadline:
    case CloudflareQueueDrainStopReasons['batch-cap']:
    case CloudflareQueueDrainStopReasons['empty-pulls']:
      return drain.backlogAtFirstPull !== null && drain.messagesPulled >= drain.backlogAtFirstPull
    case CloudflareQueueDrainStopReasons['unleased-only']:
    case CloudflareQueueDrainStopReasons.error:
      return false
  }
}

/**
 * Since when a source that pulls a Cloudflare Worker's queue has taken every
 * request queued before: its last pull (`lastPullMs`) when that pull left
 * nothing waiting, or when the sync that made it kept up (`queueSyncKeptUp`)
 * and left no more than a sync that keeps up does
 * (`CLOUDFLARE_QUEUE_RESIDUAL_WARN_COUNT`). Otherwise the requests left can
 * have waited since the queue was last empty: the last pull of its latest sync
 * that emptied this same queue. Without that evidence the whole window can
 * still receive older requests: configured retention is not a live bound,
 * and Cloudflare can report retention above the historical 14-day maximum.
 */
function queueTakenThrough(db: DatabaseClient, projectId: string, source: SelectedSource, lastPullMs: number): number {
  const backlog = source.queueBacklogCount
  if (backlog === 0) return lastPullMs
  const queueId = source.configJson.queueId
  if (backlog === null || typeof queueId !== 'string' || queueId.length === 0) return Number.NEGATIVE_INFINITY
  const syncs = and(
    eq(runs.projectId, projectId), eq(runs.kind, RunKinds['traffic-sync']), eq(runs.sourceId, source.id),
    sql`json_extract(${runs.syncSummary}, '$.queueId') = ${queueId}`,
  )
  if (backlog !== null && backlog <= CLOUDFLARE_QUEUE_RESIDUAL_WARN_COUNT && source.queueBacklogObservedAt !== null) {
    // The drain finishes its run at the commit of its last pull, the instant it stores as the source's last pull.
    const lastSync = db.select({ summary: runs.syncSummary }).from(runs).where(and(
      syncs,
      gte(runs.createdAt, new Date(lastPullMs - QUEUE_SYNC_LOOKBACK_MS).toISOString()),
      eq(runs.finishedAt, source.queueBacklogObservedAt),
    )).get()
    const drain = cloudflareQueueDrainSummarySchema.safeParse(lastSync?.summary)
    if (drain.success && queueSyncKeptUp(drain.data)) return lastPullMs
  }
  const emptied = db.select({ finishedAt: runs.finishedAt }).from(runs).where(and(
    syncs,
    lte(runs.finishedAt, new Date(lastPullMs).toISOString()),
    sql`json_extract(${runs.syncSummary}, '$.stopReason') = ${CloudflareQueueDrainStopReasons['backlog-empty']}`,
  )).orderBy(desc(runs.createdAt)).limit(1).get()
  const emptiedMs = emptied?.finishedAt ? Date.parse(emptied.finishedAt) : Number.NaN
  return Number.isFinite(emptiedMs) ? emptiedMs : Number.NEGATIVE_INFINITY
}

/**
 * Where each selected source that pulls a Cloudflare Worker's queue can
 * still write hours: `QUEUE_PULL_LATE_MS` before the last time it had taken
 * every request queued (`queueTakenThrough`), so its sync point is not read
 * as "every request before it was read". A queue never pulled is in
 * `neverSyncedReadFrom`.
 */
function queuePullUnreadFrom(db: DatabaseClient, projectId: string, sources: readonly SelectedSource[]): Map<string, number> {
  return new Map(sources
    .filter((source) => source.sourceType === TrafficSourceTypes.cloudflare
      && source.configJson.deliveryMode === CloudflareTrafficDeliveryModes['queue-pull']
      && Number.isFinite(syncedMsOf(source)))
    .map((source) => [source.id, queueTakenThrough(db, projectId, source, syncedMsOf(source)) - QUEUE_PULL_LATE_MS]))
}

/** Hours are UTC, so a bound is taken only in a form that names one instant (`isIsoInstant`). */
const refuseBound = (name: 'since' | 'until') => validationError(
  `"${name}" must be an ISO-8601 date such as 2026-10-01, or a timestamp with seconds and a zone such as 2026-10-01T05:00:00Z`,
)

/** A fraction with a non-zero digit past the millisecond, which `Date.parse` drops. */
const SUB_MILLISECOND = /\.\d{3,}[1-9]/u

/**
 * `since` as an instant: a date-only value is the start of that UTC day.
 * `written` is the instant to the millisecond, as `Date.parse` reads it.
 * `from` rounds a fraction cut to milliseconds up, so `05:00:00.0001Z` reads
 * as just after 05:00 and the window starts at 06:00, never before `since`.
 */
function parseSince(value: string | null): { written: number; from: number } | null {
  if (value === null) return null
  if (!isIsoInstant(value)) throw refuseBound('since')
  const written = Date.parse(value)
  return { written, from: written + (SUB_MILLISECOND.test(value) ? 1 : 0) }
}

/** `until` as an inclusive instant: a date-only value reads through the end of that UTC day. */
function parseUntil(value: string | null): number | null {
  if (value === null) return null
  const ms = isIsoInstant(value) ? parseInclusiveEndMs(value) : null
  if (ms === null) throw refuseBound('until')
  return ms
}

/*
 * Traffic is stored per UTC hour, so both halves read whole hours: the hours
 * that start at or after `since`, through the hour that holds `until`. For
 * timestamp bounds these are the hours the traffic events read selects; a
 * date-only `until` reads through the end of its day here, where the events
 * read stops after that day's first hour. A sweep counts when its hour's
 * traffic does, so a sweep at 10:30 is left out with `since` at 10:20, as
 * the 10:00 hour is.
 */
const hourStart = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS
const isoOrNull = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())
/** The first whole hour at or after `ms`. */
const firstHourFrom = (ms: number) => (ms % HOUR_MS === 0 ? ms : hourStart(ms) + HOUR_MS)
/** The exclusive end of the hours through `ms`: the end of the hour that holds it. */
const endOfHourHolding = (ms: number) => hourStart(ms) + HOUR_MS
/**
 * An `until` that ends the window before the hours sources are still filling
 * in: the hour before the earlier of `partialFrom` and the current hour (an
 * `until` reads through the end of its hour). Null when the window already
 * ends there, or when no whole hour of it comes before them.
 */
function pagingUntilMs(windowStart: number, windowEnd: number, partialFromMs: number | null, nowMs: number): number | null {
  const fillingFrom = Math.min(partialFromMs ?? Number.POSITIVE_INFINITY, hourStart(nowMs))
  return windowEnd <= fillingFrom || fillingFrom <= windowStart ? null : fillingFrom - HOUR_MS
}
/*
 * Hours are compared as ISO text, which sorts as time only for the years
 * 0000 to 9999: outside them a date is written `±YYYYYY-…` and sorts apart
 * from every stored hour, so such a window would read as empty.
 */
const FIRST_WINDOW_START_MS = Date.parse('0000-01-01T00:00:00.000Z')
const LAST_WINDOW_END_MS = Date.parse('9999-12-31T23:00:00.000Z')

/**
 * Row order, largest first, then path. The cited order leads with non-brand
 * cited answers, or with unclassified ones when the project cannot classify.
 * Arrivals rank by the organic ones: an ad click is not a visitor an answer sent.
 */
function sortKey(page: PageAggregate, sort: TrafficPagesSort, classified: boolean): number[] {
  const arrivals = page.aiReferralOrganicArrivals
  const cited = classified
    ? [page.cited.nonBrand, arrivals, page.aiUserFetchHits, page.aiCrawlerHits, page.cited.branded, page.cited.unclassified]
    : [page.cited.unclassified, arrivals, page.aiUserFetchHits, page.aiCrawlerHits]
  switch (sort) {
    case TrafficPagesSorts.cited: return cited
    case TrafficPagesSorts.arrivals: return [arrivals, ...cited]
    case TrafficPagesSorts['user-fetches']: return [page.aiUserFetchHits, ...cited]
    case TrafficPagesSorts.crawls: return [page.aiCrawlerHits, ...cited]
  }
}

function hasEvidence(page: PageAggregate): boolean {
  const hops = page.redirectHops
  return page.aiCrawlerHits + page.searchEngineCrawlerHits + page.aiUserFetchHits + page.aiReferralArrivals
    + hops.aiCrawler + hops.searchEngineCrawler + hops.aiUserFetch + hops.aiReferral
    + page.cited.nonBrand + page.cited.branded + page.cited.unclassified > 0
}

const sumAll = (hits: SQLiteColumn) => sql<number>`COALESCE(SUM(${hits}), 0)`
const sumWhen = (condition: SQL | undefined, hits: SQLiteColumn) => sql<number>`COALESCE(SUM(CASE WHEN ${condition} THEN ${hits} ELSE 0 END), 0)`
/** Not answered with a Location redirect. The hops are derived as total minus served, never by a second condition. */
const served = (status: SQLiteColumn) => notInArray(status, REDIRECT_STATUSES)

/**
 * Per page path: AI crawler hits, AI user fetches, AI referral arrivals and
 * the answers that cite the page, over one window of whole UTC hours. Traffic
 * comes from the hourly rollups of those hours; cited answers from the sweeps
 * created in them, selected as the cited-page reads select them
 * (`scanCitedPages`: completed or partial, never probes or spot checks).
 * Only the project's own pages join: a cited link to another site has no
 * first-party traffic. `engine` narrows both halves to one answer engine
 * (`ANSWER_ENGINE_IDENTITIES`): traffic to its operator's rows, cited answers
 * to its sweep providers.
 */
export async function trafficPagesRoutes(app: FastifyInstance) {
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>('/projects/:name/traffic/pages', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const query = request.query
    refuseUnknownQueryParams(query, KNOWN_PARAMS)

    // A later page keeps the first page's window: with `until` left to "now",
    // the window would move between pages and offsets would skip or repeat
    // rows. An explicit bound that names other hours than the cursor's is refused.
    const nowMs = Date.now()
    const cursorParam = optionalQueryString(query, 'cursor')
    const cursor = cursorParam === null ? null : readTrafficPagesCursor(cursorParam)
    const since = parseSince(optionalQueryString(query, 'since'))
    const untilMs = parseUntil(optionalQueryString(query, 'until'))
    let windowStart: number
    let windowEnd: number
    if (cursor) {
      windowStart = Date.parse(cursor.since)
      windowEnd = Date.parse(cursor.until)
      if ((since !== null && firstHourFrom(since.from) !== windowStart) || (untilMs !== null && endOfHourHolding(untilMs) !== windowEnd)) {
        throw validationError('"cursor" keeps the first page\'s window. Leave "since" and "until" out, or repeat the first page\'s values.')
      }
    } else {
      const end = untilMs ?? nowMs
      // The bounds as written: two in one millisecond are in order, and give no whole hour below.
      if (since !== null && since.written > end) throw validationError('"since" must be ≤ "until"')
      windowEnd = endOfHourHolding(end)
      windowStart = since === null ? windowEnd - TRAFFIC_PAGES_DEFAULT_WINDOW_DAYS * DAY_MS : firstHourFrom(since.from)
      // 05:10 to 05:50 reads from 06:00 to 06:00: an empty window would answer
      // zeros for hours outside the ones asked for.
      if (windowStart >= windowEnd) {
        throw validationError(
          '"since" and "until" hold no whole hour: the window starts at the first hour at or after "since" and ends with the hour that holds "until". '
          + 'Pass a "since" at the start of its hour, or a later "until".',
        )
      }
    }
    if (!(windowStart >= FIRST_WINDOW_START_MS && windowEnd <= LAST_WINDOW_END_MS)) {
      throw validationError('"since" and "until" must give a window inside the years 0000 to 9999.')
    }
    const sinceIso = new Date(windowStart).toISOString()
    const untilIso = new Date(windowEnd).toISOString()

    // A misspelled source would read as a source with no traffic.
    const sourceId = optionalQueryString(query, 'sourceId')
    const selected = selectedSources(app.db, project.id, sourceId)
    if (sourceId !== null && selected.length === 0) throw notFound('Traffic source', sourceId)

    const engineParam = optionalQueryString(query, 'engine')
    const engineParsed = engineParam === null ? null : aiReferralEngineSchema.safeParse(engineParam)
    if (engineParsed && !engineParsed.success) throw validationError(`"engine" must be one of: ${aiReferralEngineSchema.options.join(', ')}`)
    const engine = engineParsed?.data ?? null
    const identity = engine === null ? null : ANSWER_ENGINE_IDENTITIES[engine]
    const workers = selected.filter(source => source.sourceType === TrafficSourceTypes.cloudflare)
    // Read signed history even for an archived source. Decide whether we
    // can publish zeros after reading the Queue watermarks below.
    const unsigned = identity === null ? EVERY_KIND : operatorTrafficKinds(identity.operator, { crawler: false, userFetch: false })
    const signed = identity === null ? EVERY_KIND : operatorTrafficKinds(identity.operator)
    const readable = workers.length > 0 ? signed : unsigned
    const ofOperator = (column: SQLiteColumn): SQL[] => identity === null ? [] : [ofOperatorNamed(column, identity.operator)]

    // Cited answers: the same window, every query class at once. Read before
    // the traffic, because the sites its runs counted as the project's own
    // decide which "domain" is the project's.
    const scan = scanCitedPages(app, project, {
      window: 'all', range: { since: sinceIso, until: untilIso }, provider: null, queryClass: 'all', classify: true,
      providers: identity?.sweepProviders ?? null,
    })
    const currentSites = effectiveDomains(project)
    // Every sweep in the window, not only the engine's: whether a site is the
    // project's own does not turn on which engine's answers are read.
    const frozenSites = frozenOwnSitesByRun(app.db, project.id, scan.windowRuns)
    const ownSitesOf = (runId: string): readonly string[] => frozenSites.get(runId) ?? currentSites
    const ownHosts = [...new Set([
      ...currentSites.map((site) => hostOf(site) ?? site),
      ...[...new Set([...frozenSites.values()].flat())].sort(compareText),
    ])]
    const domainParam = optionalQueryString(query, 'domain')
    const domain = domainParam === null ? null : citedUrlHost(domainParam)
    if (domainParam !== null && !domain) throw validationError('"domain" must be a host such as example.com')
    if (domain !== null && !hostMatchesAnyDomain(domain, ownHosts)) {
      const remediation = `${ownHosts.length > 0 ? 'Pass one of those sites, or leave "domain" out.' : 'Leave "domain" out.'} `
        + `For another site's cited pages, use \`canonry citations urls ${shellQuote(project.name)} --domain ${shellQuote(domain)}\`.`
      const sites = ownHosts.length > 0 ? `this project's own sites (${ownHosts.join(', ')}) or a subdomain of one` : 'this project\'s own sites, and it has none'
      throw validationError(
        `"domain" must be one of ${sites}: traffic is first-party, so another site's pages have none here. ${remediation}`,
        { reason: 'not-own-domain', remediation, domain, ownDomains: ownHosts },
      )
    }

    const pathParam = optionalQueryString(query, 'path')
    const path = pathParam === null ? null : trafficPagePath(pathParam)
    if (pathParam !== null && path === null) throw validationError('"path" must be a path such as /pricing, or an http(s) URL')

    const pathClassParam = optionalQueryString(query, 'pathClass')
    const pathClasses = pathClassParam === null ? [] : parseTrafficPagesPathClasses(pathClassParam)
    if (!pathClasses) throw validationError(`"pathClass" must be ${TRAFFIC_PAGES_PATH_CLASS_HINT}`)

    const sortParsed = trafficPagesSortSchema.safeParse(optionalQueryString(query, 'sort') ?? TrafficPagesSorts.cited)
    if (!sortParsed.success) throw validationError(`"sort" must be one of: ${trafficPagesSortSchema.options.join(', ')}`)
    const sort = sortParsed.data

    // `limit` is tuning: pages of any size read the same rows, so it stays out
    // of the cursor. Everything else decides which rows exist or their order.
    const limit = parsePageLimit(query, TRAFFIC_PAGES_DEFAULT_LIMIT, TRAFFIC_PAGES_MAX_LIMIT)
    // A read without `engine` binds to the filters it always did.
    const filterBasis = { since: sinceIso, until: untilIso, sourceId, domain, path, pathClasses: [...pathClasses].sort(compareText), sort }
    const cursorBasis = engine === null ? filterBasis : { ...filterBasis, engine }
    const offset = cursor ? decodePageCursor(cursor.inner, cursorBasis) : 0

    const pages = new Map<string, PageAggregate>()
    const pageOf = (key: string): PageAggregate => {
      let page = pages.get(key)
      if (!page) {
        page = {
          path: key,
          aiCrawlerHits: 0, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: 0, aiUserFetchHits: 0,
          aiReferralArrivals: 0, aiReferralOrganicArrivals: 0, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
          redirectHops: { aiCrawler: 0, searchEngineCrawler: 0, aiUserFetch: 0, aiReferral: 0 },
          cited: { nonBrand: 0, branded: 0, unclassified: 0 },
          citedHosts: new Set(),
        }
        pages.set(key, page)
      }
      return page
    }

    // Traffic: one grouped read per hourly table, summed per stored path,
    // then merged per page key (stored paths may differ only by a slash).
    // An engine reads only its operator's rows, and none of a kind the
    // operator runs nothing of: such a figure is published as null.
    const aiCrawler = notInArray(crawlerEventsHourly.botId, [...SEARCH_ENGINE_CRAWLER_BOT_IDS])
    const crawlerScope = [
      eq(crawlerEventsHourly.projectId, project.id),
      gte(crawlerEventsHourly.tsHour, sinceIso),
      lt(crawlerEventsHourly.tsHour, untilIso),
      ...ofOperator(crawlerEventsHourly.operator),
    ]
    if (sourceId !== null) crawlerScope.push(eq(crawlerEventsHourly.sourceId, sourceId))
    if (!readable.aiCrawler) crawlerScope.push(inArray(crawlerEventsHourly.botId, [...SEARCH_ENGINE_CRAWLER_BOT_IDS]))
    if (!readable.searchEngineCrawler) crawlerScope.push(aiCrawler)
    const crawlerRows = !readable.aiCrawler && !readable.searchEngineCrawler ? [] : app.db
      .select({
        path: crawlerEventsHourly.pathNormalized,
        hits: sumAll(crawlerEventsHourly.hits),
        servedHits: sumWhen(served(crawlerEventsHourly.status), crawlerEventsHourly.hits),
        aiHits: sumWhen(aiCrawler, crawlerEventsHourly.hits),
        aiServedHits: sumWhen(and(aiCrawler, served(crawlerEventsHourly.status)), crawlerEventsHourly.hits),
        aiVerifiedServedHits: sumWhen(
          and(aiCrawler, served(crawlerEventsHourly.status), eq(crawlerEventsHourly.verificationStatus, VerificationStatuses.verified)),
          crawlerEventsHourly.hits,
        ),
      })
      .from(crawlerEventsHourly)
      .where(and(...crawlerScope))
      .groupBy(crawlerEventsHourly.pathNormalized)
      .all()
    for (const row of crawlerRows) {
      const page = pageOf(storedPageKey(row.path))
      const hits = Number(row.hits)
      const servedHits = Number(row.servedHits)
      const aiHits = Number(row.aiHits)
      const aiServedHits = Number(row.aiServedHits)
      page.aiCrawlerHits += aiServedHits
      page.aiCrawlerVerifiedHits += Number(row.aiVerifiedServedHits)
      page.searchEngineCrawlerHits += servedHits - aiServedHits
      page.redirectHops.aiCrawler += aiHits - aiServedHits
      page.redirectHops.searchEngineCrawler += (hits - aiHits) - (servedHits - aiServedHits)
    }

    const userFetchScope = [
      eq(aiUserFetchEventsHourly.projectId, project.id),
      gte(aiUserFetchEventsHourly.tsHour, sinceIso),
      lt(aiUserFetchEventsHourly.tsHour, untilIso),
      ...ofOperator(aiUserFetchEventsHourly.operator),
    ]
    if (sourceId !== null) userFetchScope.push(eq(aiUserFetchEventsHourly.sourceId, sourceId))
    const userFetchRows = !readable.aiUserFetch ? [] : app.db
      .select({
        path: aiUserFetchEventsHourly.pathNormalized,
        hits: sumAll(aiUserFetchEventsHourly.hits),
        servedHits: sumWhen(served(aiUserFetchEventsHourly.status), aiUserFetchEventsHourly.hits),
      })
      .from(aiUserFetchEventsHourly)
      .where(and(...userFetchScope))
      .groupBy(aiUserFetchEventsHourly.pathNormalized)
      .all()
    for (const row of userFetchRows) {
      const page = pageOf(storedPageKey(row.path))
      const servedHits = Number(row.servedHits)
      page.aiUserFetchHits += servedHits
      page.redirectHops.aiUserFetch += Number(row.hits) - servedHits
    }

    const referralScope = [
      eq(aiReferralEventsHourly.projectId, project.id),
      gte(aiReferralEventsHourly.tsHour, sinceIso),
      lt(aiReferralEventsHourly.tsHour, untilIso),
      ...ofOperator(aiReferralEventsHourly.operator),
    ]
    if (sourceId !== null) referralScope.push(eq(aiReferralEventsHourly.sourceId, sourceId))
    // Arrivals use the one countable condition (no hop, no file request on a
    // page's referrer). Hops are every row minus the landed ones, so a hop to
    // a file is still a hop. Paid and organic are split over arrivals only,
    // as the events read splits them: a hop's paid tags are no paid visit.
    const referralRows = !readable.aiReferral ? [] : app.db
      .select({
        path: aiReferralEventsHourly.landingPathNormalized,
        hits: sumAll(aiReferralEventsHourly.sessionsOrHits),
        landedHits: sumWhen(referralLandedCondition(), aiReferralEventsHourly.sessionsOrHits),
        arrivals: sumWhen(countableReferralCondition(), aiReferralEventsHourly.sessionsOrHits),
        paidArrivals: sumWhen(countableReferralCondition(), aiReferralEventsHourly.paidSessionsOrHits),
        organicArrivals: sumWhen(countableReferralCondition(), aiReferralEventsHourly.organicSessionsOrHits),
      })
      .from(aiReferralEventsHourly)
      .where(and(...referralScope))
      .groupBy(aiReferralEventsHourly.landingPathNormalized)
      .all()
    for (const row of referralRows) {
      const page = pageOf(storedPageKey(row.path))
      const arrivals = aiReferralClassCounts(Number(row.arrivals), Number(row.paidArrivals), Number(row.organicArrivals))
      page.aiReferralArrivals += arrivals.total
      page.aiReferralOrganicArrivals += arrivals.organic
      page.aiReferralPaidArrivals += arrivals.paid
      page.aiReferralUnknownArrivals += arrivals.unknown
      page.redirectHops.aiReferral += Number(row.hits) - Number(row.landedHits)
    }

    // One credit per answer and page, however many links to the page the
    // answer has. A link joins when its host was the project's own for the
    // run that answered (`frozenOwnSitesByRun`).
    const basis = scan.queryClassBasis ?? TrafficPagesQueryClassBases.unavailable
    const classified = basis !== TrafficPagesQueryClassBases.unavailable
    for (const answer of scan.answers) {
      const credited = new Set<string>()
      for (const url of answer.pages.keys()) {
        const host = citedUrlHost(url)
        if (!host || !hostMatchesAnyDomain(host, ownSitesOf(answer.runId))) continue
        if (domain !== null && !hostMatchesDomain(host, domain)) continue
        const key = trafficPagePath(url)
        if (key === null) continue
        const page = pageOf(key)
        page.citedHosts.add(host)
        if (credited.has(key)) continue
        credited.add(key)
        const classes = answer.classes ?? null
        if (!classes) {
          page.cited.unclassified += 1
          continue
        }
        if (classes.has(QueryClasses['non-brand'])) page.cited.nonBrand += 1
        if (classes.has(QueryClasses.branded)) page.cited.branded += 1
      }
    }

    const matching = [...pages.values()].filter((page) => hasEvidence(page)
      && (path === null || pageWithin(page.path, path))
      && (pathClasses.length === 0 || pathClasses.includes(classifyTrafficPath(page.path))))
    matching.sort((a, b) => {
      const left = sortKey(a, sort, classified)
      const right = sortKey(b, sort, classified)
      for (let i = 0; i < left.length; i += 1) {
        if (left[i] !== right[i]) return right[i]! - left[i]!
      }
      return compareText(a.path, b.path)
    })

    // A source whose syncs keep failing holds its watermark still while the
    // others move on: from the hour that holds the oldest one, the window's
    // figures can miss that source's traffic. One that has never synced has
    // no watermark, and misses its traffic from where it should have begun.
    // A queue's next pull can still bring requests from before its last one.
    const recorded = trafficRecordedThrough(app.db, project.id, sourceId)
    // Keep the same reporting scope as trafficRecordedThrough.
    const sources = sourceId !== null ? selected : selected.filter(source =>
      source.status !== TrafficSourceStatuses.archived && source.status !== TrafficSourceStatuses.paused)
    const neverSynced = neverSyncedReadFrom(sources).filter((fromMs) => fromMs < windowEnd)
    const queueUnread = queuePullUnreadFrom(app.db, project.id, sources)
    const unreadFrom = [
      ...(recorded.allThroughMs === null ? [] : [hourStart(recorded.allThroughMs)]),
      ...[...neverSynced, ...queueUnread.values()].map((fromMs) => (Number.isFinite(fromMs) ? hourStart(fromMs) : windowStart)),
    ]
    const partialFromMs = unreadFrom.length === 0 ? null : Math.max(windowStart, Math.min(...unreadFrom))

    const webBotAuthCoverage = isDeepStrictEqual(signed, unsigned)
      ? undefined
      : signatureCoverageOf(workers, queueUnread, windowStart, windowEnd, nowMs)
    const kinds = webBotAuthCoverage === WebBotAuthCoverages.full ? signed : unsigned
    const evidence = evidenceOf(matching, scan, basis, webBotAuthCoverage)
    if (cursor && cursor.evidence !== evidence) {
      const pinnedMs = pagingUntilMs(windowStart, windowEnd, partialFromMs, nowMs)
      const pinned = pinnedMs === null ? null : new Date(pinnedMs).toISOString()
      const remediation = pinned === null
        ? 'Read the first page again without "cursor".'
        : `Read the first page again without "cursor". To page while sources sync, read it with "since" ${sinceIso} and "until" ${pinned}: `
          + 'that window ends before the hours they are still filling in.'
      throw validationError(
        `The traffic, sweeps or query classing in this window, or the project's own sites, changed after the first page, so the offsets in "cursor" no longer match the rows. ${remediation}`,
        { reason: 'evidence-changed', remediation, pagingUntil: pinned },
      )
    }

    // With no answer whose pages were captured, a page's 0 would read as
    // "cited by none" when nothing was measured.
    const citationsMeasured = scan.sweepsWithPages > 0
    const classCounts = (tally: ClassTally): TrafficPagesClassCounts => classified
      ? { nonBrand: tally.nonBrand, branded: tally.branded, unclassified: tally.unclassified }
      : { nonBrand: null, branded: null, unclassified: tally.unclassified }

    const totals: TrafficCounts = {
      aiCrawlerHits: 0, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: 0, aiUserFetchHits: 0,
      aiReferralArrivals: 0, aiReferralOrganicArrivals: 0, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
      redirectHops: { aiCrawler: 0, searchEngineCrawler: 0, aiUserFetch: 0, aiReferral: 0 },
    }
    const citedHosts = new Set<string>()
    for (const page of matching) {
      totals.aiCrawlerHits += page.aiCrawlerHits
      totals.aiCrawlerVerifiedHits += page.aiCrawlerVerifiedHits
      totals.searchEngineCrawlerHits += page.searchEngineCrawlerHits
      totals.aiUserFetchHits += page.aiUserFetchHits
      totals.aiReferralArrivals += page.aiReferralArrivals
      totals.aiReferralOrganicArrivals += page.aiReferralOrganicArrivals
      totals.aiReferralPaidArrivals += page.aiReferralPaidArrivals
      totals.aiReferralUnknownArrivals += page.aiReferralUnknownArrivals
      totals.redirectHops.aiCrawler += page.redirectHops.aiCrawler
      totals.redirectHops.searchEngineCrawler += page.redirectHops.searchEngineCrawler
      totals.redirectHops.aiUserFetch += page.redirectHops.aiUserFetch
      totals.redirectHops.aiReferral += page.redirectHops.aiReferral
      for (const host of page.citedHosts) citedHosts.add(host)
    }

    // When the selected sources recorded: a zero outside that span means
    // nothing was read, not that nothing came. Not bound to the window.
    const coverageScope = (projectColumn: SQLiteColumn, sourceColumn: SQLiteColumn) => sourceId !== null
      ? and(eq(projectColumn, project.id), eq(sourceColumn, sourceId))
      : eq(projectColumn, project.id)
    const firstHours = [
      app.db.select({ first: sql<string | null>`MIN(${crawlerEventsHourly.tsHour})` }).from(crawlerEventsHourly)
        .where(coverageScope(crawlerEventsHourly.projectId, crawlerEventsHourly.sourceId)).get()?.first,
      app.db.select({ first: sql<string | null>`MIN(${aiUserFetchEventsHourly.tsHour})` }).from(aiUserFetchEventsHourly)
        .where(coverageScope(aiUserFetchEventsHourly.projectId, aiUserFetchEventsHourly.sourceId)).get()?.first,
      app.db.select({ first: sql<string | null>`MIN(${aiReferralEventsHourly.tsHour})` }).from(aiReferralEventsHourly)
        .where(coverageScope(aiReferralEventsHourly.projectId, aiReferralEventsHourly.sourceId)).get()?.first,
    ].filter((hour): hour is string => typeof hour === 'string' && hour.length > 0).sort(compareText)

    const entries: TrafficPageEntry[] = matching.slice(offset, offset + limit).map((page) => ({
      path: page.path,
      pathClass: classifyTrafficPath(page.path),
      ...publishedFigures(page, kinds),
      citedAnswers: citationsMeasured ? classCounts(page.cited) : null,
      citedHosts: [...page.citedHosts].sort(compareText),
    }))
    const nextOffset = offset + entries.length
    const active = activeMeasurementPlan(app.db, project.id)
    const answerTotals = scan.classTotals ?? { nonBrand: 0, branded: 0, unclassified: 0, both: 0 }
    // The project-wide notes read each source's marker; an engine's read its operator's own hours.
    const countingChangedAt = identity === null
      ? {
          aiReferral: aiReferralOlderCountUntil(app.db, { projectId: project.id, sourceId }),
          aiUserFetch: aiUserFetchOlderCountUntil(app.db, { projectId: project.id, sourceId }),
        }
      : operatorCountingChangedAt(app.db, { projectId: project.id, sourceId, operator: identity.operator })

    return {
      window: { since: sinceIso, until: untilIso },
      filters: { sourceId, domain, path, pathClasses, sort, engine },
      scope: {
        mode: active ? TrafficPagesScopeModes.advanced : TrafficPagesScopeModes.simple,
        planRevision: active?.version.revision ?? null,
        queryClassBasis: basis,
        // Traffic rows keep no host, so a Property, Target or market of an Advanced
        // portfolio cannot be told apart in them: this read is project-wide.
        unavailableDimensions: active ? [TrafficPagesDimensions.property, TrafficPagesDimensions.target, TrafficPagesDimensions.market] : [],
        engine: identity === null
          ? null
          : { label: aiReferralEngineLabel(identity.engine), operator: identity.operator, sweepProviders: [...identity.sweepProviders] },
      },
      traffic: {
        ...publishedFigures(totals, kinds),
        webBotAuthCoverage,
        coverageStart: firstHours[0] ?? null,
        recordedThrough: recorded.anyThroughMs === null ? null : new Date(recorded.anyThroughMs).toISOString(),
        allSourcesRecordedThrough: recorded.allThroughMs === null ? null : new Date(recorded.allThroughMs).toISOString(),
        sourcesNeverSynced: neverSynced.length,
        partialFrom: partialFromMs !== null && partialFromMs < windowEnd ? new Date(partialFromMs).toISOString() : null,
        // Only referrals and hosted browser agents' fetches were counted another
        // way, so the notes fall away with the figures they qualify.
        aiReferralCountingChangedAt: !kinds.aiReferral ? null : countingChangedAt.aiReferral,
        aiUserFetchCountingChangedAt: !(kinds.aiUserFetch && kinds.browserAgent) ? null : countingChangedAt.aiUserFetch,
      },
      citations: {
        latestRun: scan.latestRun,
        runCount: scan.runCount,
        sweepsWithPages: scan.sweepsWithPages,
        answers: classCounts(answerTotals),
        answersPagesNotCaptured: scan.answersPagesNotCaptured,
        answersPagesIncomplete: scan.answersPagesIncomplete,
        answersInBothClasses: answerTotals.both,
        citedHosts: [...citedHosts].sort(compareText),
      },
      total: matching.length,
      returned: entries.length,
      truncated: nextOffset < matching.length,
      nextCursor: nextOffset < matching.length ? encodeTrafficPagesCursor(sinceIso, untilIso, cursorBasis, nextOffset, evidence) : null,
      pagingUntil: nextOffset < matching.length ? isoOrNull(pagingUntilMs(windowStart, windowEnd, partialFromMs, nowMs)) : null,
      pages: entries,
    } satisfies TrafficPagesResponse
  })
}

import crypto from 'node:crypto'
import { and, eq, gte, lt, lte, sql } from 'drizzle-orm'
import type { DatabaseClient, RawEventSampleEventType } from '@canonry/canonry-db'
import {
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  aiUserFetchVerificationManifestsHourly,
  crawlerEventsHourly,
  crawlerVerificationManifestsHourly,
  RawEventSampleEventTypes,
  rawEventSamples,
  socialReferralEventsHourly,
  trafficEventReceipts,
  trafficSources,
  unrecognizedAgentEventsHourly,
} from '@canonry/canonry-db'
import { TrafficSourceTypes, type NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import { buildTrafficProbeReport, isSelfTraffic, type SocialReferralEventHourlyBucket, type UnrecognizedAgentEventHourlyBucket } from '@canonry/canonry-integration-traffic'
import {
  enforceRawEventSampleRetention,
  retainedRawEventSampleTimestamp,
} from './raw-event-sample-retention.js'
import { recordJourneyBatch } from './journeys.js'
import { recordAgentJourneyBatch } from './agent-journey-capture.js'
import { planScannerBursts, saveScannerBursts } from './agent-scanner-bursts.js'
import { planAiReferralArrivals, planSocialReferralArrivals, saveAiReferralArrivals, saveSocialReferralArrivals } from './ai-referral-arrivals.js'
import { addLikelyFakeAgentHits } from './likely-fake-agent-rollup.js'
import { workerReportsPageViews } from './cloudflare-worker-version.js'
import { withoutRequestsLogImportsCovered } from './traffic-log-import.js'

// Signatures expire after five minutes. Keep receipts for one additional
// replay window so clock skew and an edge retry cannot double-count, without
// retaining a full day of high-volume event ids.
export const DIRECT_PUSH_RECEIPT_TTL_MS = 10 * 60_000

/** The stored sample type for a classified request; the first matching kind wins. */
export function rawEventSampleEventType(sample: { crawler: unknown; aiUserFetch: unknown; aiReferral: unknown }): RawEventSampleEventType {
  if (sample.crawler) return RawEventSampleEventTypes.crawler
  if (sample.aiUserFetch) return RawEventSampleEventTypes.aiUserFetch
  if (sample.aiReferral) return RawEventSampleEventTypes.aiReferral
  return RawEventSampleEventTypes.unknown
}

export type TrafficWriteTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]

/** Record the first classified hour, even when no request matched. Older
 * observations and backfills can extend coverage without moving it forward. */
export function recordSocialCoverage(
  tx: TrafficWriteTransaction, sourceId: string, events: readonly NormalizedTrafficRequest[],
): void {
  let first = Infinity
  for (const event of events) {
    const at = Date.parse(event.observedAt)
    if (at < first && !isSelfTraffic(event)) first = at
  }
  if (!Number.isFinite(first)) return
  const hour = new Date(first)
  hour.setUTCMinutes(0, 0, 0)
  const start = hour.toISOString()
  tx.update(trafficSources).set({
    socialReferralCoverageStart: sql`min(coalesce(${trafficSources.socialReferralCoverageStart}, ${start}), ${start})`,
  }).where(eq(trafficSources.id, sourceId)).run()
}

/** Add a report's social-referral buckets to the hourly table; collisions sum paid/organic/total. */
export function writeSocialReferralBuckets(
  tx: TrafficWriteTransaction,
  opts: { projectId: string, sourceId: string, buckets: readonly SocialReferralEventHourlyBucket[], now: string },
): number {
  let rows = 0
  for (const bucket of opts.buckets) {
    const status = bucket.status ?? 0
    tx
      .insert(socialReferralEventsHourly)
      .values({
        projectId: opts.projectId,
        sourceId: opts.sourceId,
        tsHour: bucket.tsHour,
        platform: bucket.platform,
        sourceDomain: bucket.sourceDomain,
        evidenceType: bucket.evidenceType,
        landingPathNormalized: bucket.landingPathNormalized,
        status,
        rawHits: bucket.rawHits,
        sessionsOrHits: bucket.hits,
        paidSessionsOrHits: bucket.paidHits,
        organicSessionsOrHits: bucket.organicHits,
        createdAt: opts.now,
        updatedAt: opts.now,
      })
      .onConflictDoUpdate({
        target: [
          socialReferralEventsHourly.projectId,
          socialReferralEventsHourly.sourceId,
          socialReferralEventsHourly.tsHour,
          socialReferralEventsHourly.platform,
          socialReferralEventsHourly.sourceDomain,
          socialReferralEventsHourly.evidenceType,
          socialReferralEventsHourly.landingPathNormalized,
          socialReferralEventsHourly.status,
        ],
        set: {
          rawHits: sql`${socialReferralEventsHourly.rawHits} + ${bucket.rawHits}`,
          sessionsOrHits: sql`${socialReferralEventsHourly.sessionsOrHits} + ${bucket.hits}`,
          paidSessionsOrHits: sql`${socialReferralEventsHourly.paidSessionsOrHits} + ${bucket.paidHits}`,
          organicSessionsOrHits: sql`${socialReferralEventsHourly.organicSessionsOrHits} + ${bucket.organicHits}`,
          updatedAt: opts.now,
        },
      })
      .run()
    rows += 1
  }
  return rows
}

/** Add a report's unrecognized-agent buckets to the hourly table; an hour already stored sums. */
export function writeUnrecognizedAgentBuckets(
  tx: TrafficWriteTransaction,
  opts: { projectId: string, sourceId: string, buckets: readonly UnrecognizedAgentEventHourlyBucket[], now: string },
): void {
  for (const bucket of opts.buckets) {
    tx
      .insert(unrecognizedAgentEventsHourly)
      .values({
        projectId: opts.projectId,
        sourceId: opts.sourceId,
        tsHour: bucket.tsHour,
        agentName: bucket.agentName,
        hits: bucket.hits,
        sampledUserAgent: bucket.sampledUserAgent,
        sampledPath: bucket.sampledPath,
        createdAt: opts.now,
        updatedAt: opts.now,
      })
      .onConflictDoUpdate({
        target: [
          unrecognizedAgentEventsHourly.projectId,
          unrecognizedAgentEventsHourly.sourceId,
          unrecognizedAgentEventsHourly.tsHour,
          unrecognizedAgentEventsHourly.agentName,
        ],
        set: {
          hits: sql`${unrecognizedAgentEventsHourly.hits} + ${bucket.hits}`,
          sampledUserAgent: bucket.sampledUserAgent,
          sampledPath: bucket.sampledPath,
          updatedAt: opts.now,
        },
      })
      .run()
  }
}

type TrafficSourceRow = typeof trafficSources.$inferSelect
type TrafficSourceIngestUpdate = Partial<Pick<
  TrafficSourceRow,
  | 'lastCursor'
  | 'lastError'
  | 'lastSyncedAt'
  | 'lastWorkerVersion'
  | 'queueBacklogCount'
  | 'queueBacklogObservedAt'
  | 'status'
  | 'updatedAt'
>>

export interface WriteTrafficEventBatchOptions {
  db: DatabaseClient
  projectId: string
  sourceId: string
  events: readonly NormalizedTrafficRequest[]
  /** Events from authenticated Worker batches that reported signature support. */
  webBotAuthReports?: ReadonlySet<NormalizedTrafficRequest>
  /** Push retries have no independent watermark. Pulls and completed demo hours do. */
  progressRequiresClaim?: boolean
  receivedAt: string
  receiptTtlMs: number
  sampleLimit: number
  /** Re-evaluated inside the write transaction so archive/revoke races fail closed. */
  validateSource: (source: TrafficSourceRow | undefined) => void
  /**
   * Adapter-owned progress fields committed atomically with receipts and
   * rollups. A function gets the source row as read at the start of the
   * transaction (the row `validateSource` saw), for a field that depends on
   * its stored value.
   */
  sourceUpdate: TrafficSourceIngestUpdate | ((source: TrafficSourceRow | undefined) => TrafficSourceIngestUpdate)
  /** Install secret for AI visitor journey keys; absent writes no journey rows. */
  journeyKeySecret?: string
  /**
   * Claims the events this batch counts, inside the write transaction; the
   * rest count as duplicates. Only input events the hook returns are counted,
   * each event id once, in input order. Default: one `traffic_event_receipts`
   * row per event id, expiring after `receiptTtlMs`, for the events outside
   * the spans an access-log import of the project already read
   * (`withoutRequestsLogImportsCovered`). Log imports claim in their own
   * permanent ledger instead.
   */
  claimEvents?: (tx: TrafficWriteTransaction, events: readonly NormalizedTrafficRequest[]) => NormalizedTrafficRequest[]
  /**
   * The instant stored visitor state (scanner probe windows, AI-referral
   * arrivals) is kept relative to: default `receivedAt`, and never later. A
   * log import passes its newest request time, so the parts of an old log
   * still see each other.
   */
  visitorStateAt?: string
  /** A journey write failed and was rolled back; the traffic batch still commits. */
  onJourneyError?: (error: unknown) => void
}

export interface WriteTrafficEventBatchResult {
  acceptedEvents: number
  duplicateEvents: number
  /** Events inside a span an access-log import of the project already read; with no `claimEvents` only. */
  logImportCoveredEvents: number
  selfTrafficExcluded: number
  crawlerHits: number
  aiUserFetchHits: number
  aiUserFetchLikelyFakeHits: number
  /** Browser-agent requests other than page loads; never in `aiUserFetchHits`. */
  aiUserFetchBrowserNonPageHits: number
  aiReferralHits: number
  socialReferralHits: number
  unknownHits: number
  crawlerBucketRows: number
  aiUserFetchBucketRows: number
  aiReferralBucketRows: number
  socialReferralBucketRows: number
  sampleRows: number
}

function startsWebBotAuthCoverage(isWorker: boolean, recordedAt: string | null, acceptedReport: boolean): boolean {
  return isWorker && recordedAt === null && acceptedReport
}

function advancesTrafficProgress(requiresClaim: boolean, claimedCount: number): boolean {
  return !requiresClaim || claimedCount > 0
}

// A mixed Queue pull proves that support was seen, but cannot establish
// which Worker is still deployed. Wait for the next capable-only delivery.
function currentWebBotAuthStart(start: string | null, supported: boolean, older: boolean, receipt: string): string | null {
  if (older) return null
  return start === null && supported ? receipt : start
}

function observedUtcHourBounds(observedAt: string): { start: string; end: string } | null {
  const instant = new Date(observedAt)
  if (Number.isNaN(instant.getTime())) return null
  instant.setUTCMinutes(0, 0, 0)
  const start = instant.toISOString()
  instant.setUTCHours(instant.getUTCHours() + 1)
  return { start, end: instant.toISOString() }
}

/**
 * Claim transport-neutral event ids and write their shared rollups atomically.
 *
 * Direct push and the Queue pull consumer use the same boundary: the
 * adapter supplies normalized events, its receipt horizon, source validation,
 * and progress fields. A claim (a receipt, or the caller's own ledger entry
 * through `claimEvents`) exists iff every rollup write committed, so an
 * upstream redelivery is safe after a process crash or acknowledgement loss.
 */
export function writeTrafficEventBatch(
  opts: WriteTrafficEventBatchOptions,
): WriteTrafficEventBatchResult {
  const expiresAt = new Date(Date.parse(opts.receivedAt) + opts.receiptTtlMs).toISOString()
  let acceptedEvents = 0
  let duplicateEvents = 0
  let logImportCoveredEvents = 0
  let crawlerBucketRows = 0
  let aiUserFetchBucketRows = 0
  let aiReferralBucketRows = 0
  let socialReferralBucketRows = 0
  let sampleRows = 0
  let selfTrafficExcluded = 0
  let crawlerHits = 0
  let aiUserFetchHits = 0
  let aiUserFetchLikelyFakeHits = 0
  let aiUserFetchBrowserNonPageHits = 0
  let aiReferralHits = 0
  let socialReferralHits = 0
  let unknownHits = 0

  opts.db.transaction((tx) => {
    // Serialize writers for one source before checking its hourly sample
    // count. Receipt uniqueness protects rollups independently, while this
    // source-row lock keeps concurrent one-event pushes under the shared raw
    // sample cap. The no-op write participates in the transaction and leaves
    // the stored timestamp unchanged.
    tx
      .update(trafficSources)
      .set({ updatedAt: sql`${trafficSources.updatedAt}` })
      .where(eq(trafficSources.id, opts.sourceId))
      .run()

    const source = tx
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.id, opts.sourceId))
      .get()
    opts.validateSource(source)

    const rawSampleCutoff = enforceRawEventSampleRetention(
      tx,
      opts.sourceId,
      opts.receivedAt,
      { throttle: true },
    )

    // Opportunistic, source-local sweep. The expiry index keeps this bounded,
    // and scoping prevents one noisy source from doing cleanup work for all.
    tx
      .delete(trafficEventReceipts)
      .where(and(
        eq(trafficEventReceipts.sourceId, opts.sourceId),
        lte(trafficEventReceipts.expiresAt, opts.receivedAt),
      ))
      .run()

    const claimedEvents: NormalizedTrafficRequest[] = []
    if (opts.claimEvents) {
      // As receipts would: only this batch's events, each event id once.
      const claimed = new Set(opts.claimEvents(tx, opts.events))
      const claimedIds = new Set<string>()
      for (const event of opts.events) {
        if (!claimed.has(event) || claimedIds.has(event.eventId)) continue
        claimedIds.add(event.eventId)
        claimedEvents.push(event)
      }
      duplicateEvents = opts.events.length - claimedEvents.length
    } else {
      // A Queue drain delivers messages days old, and a Worker retries a
      // push: requests inside a span a log import already read stay the import's.
      const delivered = withoutRequestsLogImportsCovered(tx, opts.projectId, opts.events)
      logImportCoveredEvents = delivered.left
      for (const event of delivered.kept) {
        const claim = tx
          .insert(trafficEventReceipts)
          .values({
            sourceId: opts.sourceId,
            eventId: event.eventId,
            receivedAt: opts.receivedAt,
            expiresAt,
          })
          .onConflictDoNothing()
          .run()
        if (claim.changes === 1) claimedEvents.push(event)
        else duplicateEvents += 1
      }
    }
    acceptedEvents = claimedEvents.length
    // Never after the receipt: a later instant would prune the source's
    // scanner windows and arrivals, this batch's included.
    const visitorStateAt = opts.visitorStateAt !== undefined && Date.parse(opts.visitorStateAt) < Date.parse(opts.receivedAt)
      ? opts.visitorStateAt
      : opts.receivedAt

    if (claimedEvents.length > 0) {
      // Build every eligible sample from this bounded batch. The durable
      // source/hour cap below, not the transport batch size, decides which
      // samples persist. This keeps one-event push and Queue batches
      // on the same storage boundary.
      // Agent requests from a client that probed for secrets, here or in a
      // stored earlier batch, so one-event pushes read the same as batches.
      const bursts = planScannerBursts(tx, { projectId: opts.projectId, sourceId: opts.sourceId, events: claimedEvents, secret: opts.journeyKeySecret })
      saveScannerBursts(tx, { projectId: opts.projectId, sourceId: opts.sourceId, windows: bursts.windows, now: visitorStateAt })
      // Later requests of a visitor who arrived in this batch or a stored earlier one are not arrivals.
      const referralArrivals = planAiReferralArrivals(tx, { projectId: opts.projectId, sourceId: opts.sourceId, events: claimedEvents, secret: opts.journeyKeySecret })
      saveAiReferralArrivals(tx, { projectId: opts.projectId, sourceId: opts.sourceId, arrivals: referralArrivals.arrivals, now: visitorStateAt })
      const socialArrivals = planSocialReferralArrivals(tx, { projectId: opts.projectId, sourceId: opts.sourceId, events: claimedEvents, secret: opts.journeyKeySecret })
      saveSocialReferralArrivals(tx, { projectId: opts.projectId, sourceId: opts.sourceId, arrivals: socialArrivals.arrivals, now: visitorStateAt })
      const report = buildTrafficProbeReport(claimedEvents, {
        sampleLimit: claimedEvents.length,
        scannerBurstEventIds: bursts.eventIds,
        aiReferralFollowOnEventIds: referralArrivals.followOnEventIds,
        socialReferralFollowOns: socialArrivals.platforms,
      })
      // AI visitor journeys from the newly claimed events, in this transaction.
      recordJourneyBatch(tx, { projectId: opts.projectId, sourceId: opts.sourceId, events: claimedEvents, secret: opts.journeyKeySecret, now: opts.receivedAt }, {
        onError: error => opts.onJourneyError?.(error),
        outerActive: () => opts.db.$client.inTransaction,
      })
      recordAgentJourneyBatch(tx, { projectId: opts.projectId, sourceId: opts.sourceId, events: claimedEvents, secret: opts.journeyKeySecret, now: opts.receivedAt, scannerBurstEventIds: bursts.eventIds }, {
        onError: error => opts.onJourneyError?.(error),
        outerActive: () => opts.db.$client.inTransaction,
      })
      selfTrafficExcluded = report.totals.selfTrafficExcluded
      crawlerHits = report.totals.crawlerHits
      aiUserFetchHits = report.totals.aiUserFetchHits
      aiUserFetchLikelyFakeHits = report.totals.aiUserFetchLikelyFakeHits
      aiUserFetchBrowserNonPageHits = report.totals.aiUserFetchBrowserNonPageHits
      aiReferralHits = report.totals.aiReferralHits
      socialReferralHits = report.totals.socialReferralHits
      unknownHits = report.totals.unknownHits

      for (const bucket of report.crawlerEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(crawlerEventsHourly)
          .values({
            projectId: opts.projectId,
            sourceId: opts.sourceId,
            tsHour: bucket.tsHour,
            botId: bucket.botId,
            operator: bucket.operator,
            verificationStatus: bucket.verificationStatus,
            pathNormalized: bucket.pathNormalized,
            status,
            hits: bucket.hits,
            sampledUserAgent: bucket.sampledUserAgent,
            createdAt: opts.receivedAt,
            updatedAt: opts.receivedAt,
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
              updatedAt: opts.receivedAt,
            },
          })
          .run()
        // Nothing was consulted for this bucket, so there is no provenance to
        // record. A sentinel row would count these hits as ATTRIBUTED and drive
        // verificationUnattributedHits to 0; the ABSENCE of a sidecar row is what
        // makes a read report them as unattributed.
        if (bucket.verificationManifest) {
          tx
            .insert(crawlerVerificationManifestsHourly)
            .values({
              projectId: opts.projectId,
              sourceId: opts.sourceId,
              tsHour: bucket.tsHour,
              botId: bucket.botId,
              verificationStatus: bucket.verificationStatus,
              pathNormalized: bucket.pathNormalized,
              status,
              manifestId: bucket.verificationManifest.id,
              manifestJson: bucket.verificationManifest,
              hits: bucket.hits,
              createdAt: opts.receivedAt,
              updatedAt: opts.receivedAt,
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
                manifestJson: bucket.verificationManifest,
                updatedAt: opts.receivedAt,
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
            projectId: opts.projectId,
            sourceId: opts.sourceId,
            tsHour: bucket.tsHour,
            botId: bucket.botId,
            operator: bucket.operator,
            verificationStatus: bucket.verificationStatus,
            pathNormalized: bucket.pathNormalized,
            status,
            hits: bucket.hits,
            sampledUserAgent: bucket.sampledUserAgent,
            createdAt: opts.receivedAt,
            updatedAt: opts.receivedAt,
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
              updatedAt: opts.receivedAt,
            },
          })
          .run()
        // Nothing was consulted for this bucket, so there is no provenance to
        // record. A sentinel row would count these hits as ATTRIBUTED and drive
        // verificationUnattributedHits to 0; the ABSENCE of a sidecar row is what
        // makes a read report them as unattributed.
        if (bucket.verificationManifest) {
          tx
            .insert(aiUserFetchVerificationManifestsHourly)
            .values({
              projectId: opts.projectId,
              sourceId: opts.sourceId,
              tsHour: bucket.tsHour,
              botId: bucket.botId,
              verificationStatus: bucket.verificationStatus,
              pathNormalized: bucket.pathNormalized,
              status,
              manifestId: bucket.verificationManifest.id,
              manifestJson: bucket.verificationManifest,
              hits: bucket.hits,
              createdAt: opts.receivedAt,
              updatedAt: opts.receivedAt,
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
                manifestJson: bucket.verificationManifest,
                updatedAt: opts.receivedAt,
              },
            })
            .run()
        }
        aiUserFetchBucketRows += 1
      }
      addLikelyFakeAgentHits(tx, { projectId: opts.projectId, sourceId: opts.sourceId, buckets: report.aiUserFetchLikelyFakeHourly, now: opts.receivedAt })

      for (const bucket of report.aiReferralEventsHourly) {
        const status = bucket.status ?? 0
        tx
          .insert(aiReferralEventsHourly)
          .values({
            projectId: opts.projectId,
            sourceId: opts.sourceId,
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
            createdAt: opts.receivedAt,
            updatedAt: opts.receivedAt,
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
            set: {
              sessionsOrHits: sql`${aiReferralEventsHourly.sessionsOrHits} + ${bucket.hits}`,
              paidSessionsOrHits: sql`${aiReferralEventsHourly.paidSessionsOrHits} + ${bucket.paidHits}`,
              organicSessionsOrHits: sql`${aiReferralEventsHourly.organicSessionsOrHits} + ${bucket.organicHits}`,
              updatedAt: opts.receivedAt,
            },
          })
          .run()
        aiReferralBucketRows += 1
      }

      socialReferralBucketRows += writeSocialReferralBuckets(tx, {
        projectId: opts.projectId,
        sourceId: opts.sourceId,
        buckets: report.socialReferralEventsHourly,
        now: opts.receivedAt,
      })

      writeUnrecognizedAgentBuckets(tx, {
        projectId: opts.projectId,
        sourceId: opts.sourceId,
        buckets: report.unrecognizedAgentEventsHourly,
        now: opts.receivedAt,
      })

      const hourlySampleLimit = Math.max(0, Math.floor(opts.sampleLimit))
      const remainingSamplesByHour = new Map<string, number>()
      for (const sample of report.samples) {
        const sampleTimestamp = retainedRawEventSampleTimestamp(sample.observedAt, rawSampleCutoff)
        if (!sampleTimestamp) continue
        const hour = observedUtcHourBounds(sampleTimestamp)
        if (!hour || hourlySampleLimit === 0) continue
        let remaining = remainingSamplesByHour.get(hour.start)
        if (remaining === undefined) {
          const existing = tx
            .select({ total: sql<number>`COUNT(*)` })
            .from(rawEventSamples)
            .where(and(
              eq(rawEventSamples.sourceId, opts.sourceId),
              gte(rawEventSamples.ts, hour.start),
              lt(rawEventSamples.ts, hour.end),
            ))
            .get()
          remaining = Math.max(0, hourlySampleLimit - Number(existing?.total ?? 0))
        }
        if (remaining === 0) {
          remainingSamplesByHour.set(hour.start, 0)
          continue
        }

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
            projectId: opts.projectId,
            sourceId: opts.sourceId,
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
            createdAt: opts.receivedAt,
          })
          .run()
        sampleRows += 1
        remainingSamplesByHour.set(hour.start, remaining - 1)
      }
    }

    // A push retry says nothing about a new request. Queue pulls still
    // observe the backlog even when every message was already counted.
    if (!advancesTrafficProgress(opts.progressRequiresClaim === true, claimedEvents.length)) return
    const update = typeof opts.sourceUpdate === 'function' ? opts.sourceUpdate(source) : opts.sourceUpdate
    // AI-only Workers do not forward ordinary browser visits.
    if (source?.sourceType !== TrafficSourceTypes.cloudflare || workerReportsPageViews(update.lastWorkerVersion ?? source.lastWorkerVersion)) {
      recordSocialCoverage(tx, opts.sourceId, claimedEvents)
    }
    // The source lock makes this a write-once observation. Replays and
    // non-Worker imports cannot start coverage, including on migrated rows.
    const reports = opts.webBotAuthReports
    const supported = reports !== undefined && claimedEvents.some(event => reports.has(event))
    const firstReport = startsWebBotAuthCoverage(
      source?.sourceType === TrafficSourceTypes.cloudflare,
      source?.webBotAuthFirstReportedAt ?? null,
      supported,
    )
    tx
      .update(trafficSources)
      .set({
        ...update,
        webBotAuthFirstReportedAt: firstReport ? opts.receivedAt : undefined,
        webBotAuthCoverageStartedAt: reports && source?.sourceType === TrafficSourceTypes.cloudflare
          ? currentWebBotAuthStart(source.webBotAuthCoverageStartedAt, supported, claimedEvents.some(event => !reports.has(event)), opts.receivedAt)
          : undefined,
      })
      .where(eq(trafficSources.id, opts.sourceId))
      .run()
  })

  return {
    acceptedEvents,
    duplicateEvents,
    logImportCoveredEvents,
    selfTrafficExcluded,
    crawlerHits,
    aiUserFetchHits,
    aiUserFetchLikelyFakeHits,
    aiUserFetchBrowserNonPageHits,
    aiReferralHits,
    socialReferralHits,
    unknownHits,
    crawlerBucketRows,
    aiUserFetchBucketRows,
    aiReferralBucketRows,
    socialReferralBucketRows,
    sampleRows,
  }
}

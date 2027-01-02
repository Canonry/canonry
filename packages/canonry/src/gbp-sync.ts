import crypto from 'node:crypto'
import { eq, and, desc, inArray, lt } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { runs, projects, gbpLocations, gbpDailyMetrics, gbpKeywordImpressions, gbpKeywordMonthly, gbpPlaceActions, gbpLodgingSnapshots, gbpPlaceDetails, gbpAttributesSnapshots, readNegativeReviewMaxStars } from '@canonry/canonry-db'
import {
  AppError,
  buildRunErrorFromMessages,
  serializeRunError,
  describeError,
  FeatureNames,
  GBP_NO_SELECTED_LOCATIONS_ERROR,
  googleOAuthSetupSteps,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RunKinds,
  RunStatuses,
  resolveNegativeReviewMaxStars,
  shiftIsoCalendarDate,
  type GbpReviewsAccess,
  type OutcomeReasonCode,
} from '@canonry/canonry-contracts'
import { readGbpDailySpan } from '@canonry/canonry-api-routes'
import { commitGoogleTokenRefresh, refreshAccessToken } from '@canonry/canonry-integration-google'
import {
  listLocations,
  formatStorefrontAddress,
  buildLocationProfileFields,
  fetchDailyMetrics,
  listMonthlyKeywords,
  listPlaceActionLinks,
  getLodging,
  countPopulatedGroups,
  hashLodging,
  getAttributes,
  countAttributes,
  hashAttributes,
  GbpApiError,
  GBP_DAILY_METRICS,
} from '@canonry/canonry-integration-google-business-profile'
import { getPlaceDetails, hashPlaceDetails } from '@canonry/canonry-integration-google-places'
import type { CanonryConfig } from './config.js'
import { saveConfigPatch } from './config.js'
import { getGoogleAuthConfig, getGoogleConnection, patchGoogleConnection } from './google-config.js'
import { getPlacesConfig } from './places-config.js'
import { fetchLocationReviews, persistReviewObservation } from './gbp-reviews.js'
import type { ReviewFetchContext } from './gbp-reviews.js'
import { createLogger } from './logger.js'
import { claimSyncRun, requireRunningSync, syncRunInState, SyncRunStopped } from './sync-claim.js'
import { googleRunFailure, startRunOutcome, syncStopped, withOutcomeReason, type RunOutcome } from './sync-outcome.js'

const MS_PER_DAY = 86_400_000

const log = createLogger('GbpSync')

// How many locations to pull concurrently. Each location issues ~4 + a few
// calls (daily metrics + trailing-window keywords + KEYWORD_TREND_MONTHS
// per-month keyword calls + place actions + lodging), spread across four
// different API hosts that each have their own 300 QPM cap; 4 locations in
// flight keeps every host well under its cap even for large chains.
const LOCATION_CONCURRENCY = 4
const DEFAULT_DAYS_OF_METRICS = 30
// The furthest back Google serves daily metrics, about 18 months.
const MAX_DAYS_OF_METRICS = 540
// Google fills in the newest days late, so a sync starts this many days before
// the newest stored one.
const METRICS_REREAD_DAYS = 7
const DEFAULT_MONTHS_OF_KEYWORDS = 12
// How many recent COMPLETE months of per-month keyword impressions to fetch
// each sync for the accumulating monthly series (gbp_keyword_monthly). The
// monthly endpoint returns one aggregate per range, so a real month series
// needs one call per month — we fetch the last few complete months and let
// history build up across syncs. Two are enough for a month-over-month drop;
// three gives a small buffer.
const KEYWORD_TREND_MONTHS = 3
// Drop monthly keyword rows older than this many months so the accumulate
// table stays bounded.
const KEYWORD_HISTORY_RETENTION_MONTHS = 18

type GbpLocationRow = typeof gbpLocations.$inferSelect

function daysAgo(n: number): Date {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() - n)
  return d
}

/**
 * First day to ask Google for: the start this sync was given, or a week before
 * the newest stored day when that is earlier. Only a pause longer than Google
 * serves leaves a gap.
 */
function metricsStartDate(db: DatabaseClient, projectId: string, locationName: string, asked: number | undefined): Date {
  const given = daysAgo(asked ?? DEFAULT_DAYS_OF_METRICS)
  const newest = readGbpDailySpan(db, { projectId, locationNames: [locationName] }).to
  // Google drops its oldest day every day, so a first sync reads all it still has.
  if (!newest) return asked === undefined ? daysAgo(MAX_DAYS_OF_METRICS) : given
  const resume = Math.max(Date.parse(shiftIsoCalendarDate(newest, -METRICS_REREAD_DAYS)), daysAgo(MAX_DAYS_OF_METRICS).getTime())
  return new Date(Math.min(resume, given.getTime()))
}

function monthMinus(n: number): { year: number; month: number } {
  const d = new Date()
  // Anchor to day 1 BEFORE shifting months. Subtracting months while keeping
  // the day-of-month overflows when the target month is shorter (e.g. on the
  // 29th–31st, month-2 can land in the following month), which would otherwise
  // yield duplicate or skipped months in the per-month keyword series.
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() - n)
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }
}

interface GbpSyncOptions {
  locationNames?: string[]
  daysOfMetrics?: number
  monthsOfKeywords?: number
  config: CanonryConfig
  /** Persists a refreshed access token; defaults to the active config.yaml. */
  saveConfigPatch?: (patch: Partial<CanonryConfig>) => void
}

/** A zero quota is the API access gate on the Cloud project; a 404 is a location that is gone. */
function gbpRunFailure(err: unknown): ReturnType<typeof googleRunFailure> {
  if (err instanceof GbpApiError && err.status === 429 && err.quotaLimitValue === 0) {
    return { ...googleRunFailure(err), reasonCode: OutcomeReasonCodes.QUOTA_EXCEEDED }
  }
  if (err instanceof GbpApiError && err.status === 404) {
    return { ...googleRunFailure(err), reasonCode: OutcomeReasonCodes.PROPERTY_NOT_FOUND }
  }
  return googleRunFailure(err)
}

/** The stored reviews-access reason (a stable code, never free text) as an outcome reason. */
function reviewsAccessReason(status: Exclude<GbpReviewsAccess, 'ok'>, reason: string | null): OutcomeReasonCode {
  if (status === 'unavailable') return reason === 'NOT_FOUND' ? OutcomeReasonCodes.NOT_FOUND : OutcomeReasonCodes.PERMISSION_MISSING
  if (reason === 'NETWORK') return OutcomeReasonCodes.NETWORK
  if (reason?.startsWith('HTTP_5')) return OutcomeReasonCodes.HTTP_5XX
  if (reason?.startsWith('HTTP_4')) return OutcomeReasonCodes.HTTP_4XX
  return OutcomeReasonCodes.UNKNOWN
}

/** One run's Business Profile reviews access across the locations it synced. */
function reviewsOutcome(access: { ok: number; unavailable: number; error: number }, reviews: number, reason: OutcomeReasonCode | undefined): RunOutcome | null {
  const checked = access.ok + access.unavailable + access.error
  if (checked === 0) return null
  const counts = { items: checked, reviews, skipped: access.unavailable, failures: access.error }
  if (access.ok === checked) return { status: OutcomeStatuses.succeeded, counts }
  const status = access.ok > 0 ? OutcomeStatuses.partial : access.error > 0 ? OutcomeStatuses.failed : OutcomeStatuses.skipped
  return { status, reasonCode: reason ?? OutcomeReasonCodes.UNKNOWN, counts }
}

/**
 * Sync GBP performance data (daily metrics + monthly keyword impressions) for
 * a project's selected locations. Each location is range-replaced so re-runs
 * don't duplicate. Daily metrics are updated day by day instead, so they build up.
 *
 * Reviews come from the v4 API, which Google enables per Cloud project only on
 * request, so a 403 there is the normal case and never fails the location.
 * Without it, locations fall back to the public Places listing (see
 * gbp-reviews.ts). Negative reviews are queued here and sent by the notifier
 * after the run completes. The Q&A API was retired and is not synced.
 */
export async function executeGbpSync(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: GbpSyncOptions,
): Promise<boolean> {
  const kind = RunKinds['gbp-sync']
  if (!claimSyncRun(db, runId, projectId, kind)) return false
  const running = syncRunInState(runId, projectId, kind, RunStatuses.running)
  const reportOutcome = startRunOutcome(db, runId, FeatureNames.gbp, 'sync')
  const reportReviews = startRunOutcome(db, runId, FeatureNames.gbp, 'reviews')

  try {
    const { clientId, clientSecret } = getGoogleAuthConfig(opts.config)
    if (!clientId || !clientSecret) {
      throw withOutcomeReason(new Error(`Google OAuth is not configured in the local Canonry config. ${googleOAuthSetupSteps('gbp')}`), OutcomeReasonCodes.NOT_CONNECTED)
    }

    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) throw withOutcomeReason(new Error(`Project not found: ${projectId}`), OutcomeReasonCodes.NOT_FOUND)

    const conn = getGoogleConnection(opts.config, project.canonicalDomain, 'gbp')
    if (!conn || !conn.refreshToken) {
      throw withOutcomeReason(
        new Error('No GBP connection found or connection is incomplete. Run "canonry gbp connect <project>" first.'),
        OutcomeReasonCodes.NOT_CONNECTED,
      )
    }

    // Resolve the admitted selection before OAuth yields. A reconnect or edit
    // during refresh must never redirect this run or receive the old token.
    const wanted = opts.locationNames?.length ? new Set(opts.locationNames) : undefined
    const selectedLocations = () => db.select().from(gbpLocations)
      .where(and(eq(gbpLocations.projectId, projectId), eq(gbpLocations.selected, true)))
      .orderBy(gbpLocations.id).all().filter(row => !wanted || wanted.has(row.locationName))
    let locationRows = selectedLocations()
    if (!locationRows.length) {
      throw withOutcomeReason(new Error(GBP_NO_SELECTED_LOCATIONS_ERROR), OutcomeReasonCodes.PROPERTY_NOT_FOUND)
    }

    // Refresh the access token if it's within 5 minutes of expiry.
    let accessToken = conn.accessToken!
    const expiresAt = conn.tokenExpiresAt ? new Date(conn.tokenExpiresAt).getTime() : 0
    if (Date.now() > expiresAt - 5 * 60 * 1000) {
      const before = { ...conn }
      const tokens = await refreshAccessToken({ clientId, clientSecret }, before.refreshToken!)
      requireRunningSync(db, running)
      const currentProject = db.select({ canonicalDomain: projects.canonicalDomain })
        .from(projects).where(eq(projects.id, projectId)).get()
      const latest = selectedLocations()
      if (!currentProject || currentProject.canonicalDomain !== project.canonicalDomain
        || latest.length !== locationRows.length || latest.some((row, i) => row.id !== locationRows[i]?.id
          || row.accountName !== locationRows[i]?.accountName || row.locationName !== locationRows[i]?.locationName)) {
        throw withOutcomeReason(new Error('Business Profile connection or locations changed during authorization'), OutcomeReasonCodes.NOT_CONNECTED)
      }
      const current = getGoogleConnection(opts.config, project.canonicalDomain, 'gbp')
      try {
        accessToken = commitGoogleTokenRefresh(before, current, tokens, patch => {
          const draft = { ...opts.config, google: structuredClone(opts.config.google) }
          const updated = patchGoogleConnection(draft, project.canonicalDomain, 'gbp', patch)
          if (updated) {
            const persistConfigPatch = opts.saveConfigPatch ?? saveConfigPatch
            persistConfigPatch({ google: draft.google })
            opts.config.google = draft.google
          }
          return updated
        }).accessToken
      } catch (err) {
        if (err instanceof AppError && err.code === 'OPERATION_IN_PROGRESS') {
          throw withOutcomeReason(
            new Error('Business Profile connection or locations changed during authorization', { cause: err }),
            OutcomeReasonCodes.NOT_CONNECTED,
          )
        }
        throw err
      }
    }

    locationRows = await refreshSelectedLocationProfiles(db, projectId, accessToken, locationRows, running)

    const daysOfMetrics = opts.daysOfMetrics ?? DEFAULT_DAYS_OF_METRICS
    const monthsOfKeywords = opts.monthsOfKeywords ?? DEFAULT_MONTHS_OF_KEYWORDS
    const metricsEnd = daysAgo(1) // performance data lags ~1 day
    const keywordsStart = monthMinus(monthsOfKeywords)
    const keywordsEnd = monthMinus(0)
    // The last N COMPLETE months (monthMinus(0) is the in-progress current
    // month, so we start at monthMinus(1)) for the accumulating monthly series.
    const trendMonths = Array.from({ length: KEYWORD_TREND_MONTHS }, (_, i) => monthMinus(i + 1))
    const keywordRetentionCutoff = monthKey(monthMinus(KEYWORD_HISTORY_RETENTION_MONTHS))

    // Resolved Places config (key + tier + refresh cadence). Enrichment is
    // gated per-location below; when disabled or unconfigured the sync behaves
    // exactly as before.
    const { apiKey: placesApiKey, tier: placesTier, refreshIntervalDays: placesRefreshDays } = getPlacesConfig(opts.config)

    log.info('sync.start', { runId, projectId, locations: locationRows.length, daysOfMetrics, monthsOfKeywords })

    const negativeMaxStars = resolveNegativeReviewMaxStars(readNegativeReviewMaxStars(db, projectId))
    const reviewContext: ReviewFetchContext = {
      runId,
      now: new Date(),
      accessToken,
      places: { apiKey: placesApiKey, tier: placesTier },
      gate: { projectWideReason: null },
    }

    const errors = new Map<string, string>()
    let okCount = 0
    let rowsWritten = 0
    let lastLocationError: unknown
    const reviewAccess = { ok: 0, unavailable: 0, error: 0 }
    let reviewsObserved = 0
    let reviewsUnavailableReason: OutcomeReasonCode | undefined
    let reviewsErrorReason: OutcomeReasonCode | undefined

    // Process locations in bounded-concurrency batches.
    for (let i = 0; i < locationRows.length; i += LOCATION_CONCURRENCY) {
      requireRunningSync(db, running)
      const batch = locationRows.slice(i, i + LOCATION_CONCURRENCY)
      await Promise.all(batch.map(async (loc) => {
        try {
          const [metricRows, keywordRows, placeActionRows, lodging, attributes, monthlyKeywordResults, reviewFetch] = await Promise.all([
            fetchDailyMetrics(accessToken, loc.locationName, {
              metrics: GBP_DAILY_METRICS,
              startDate: metricsStartDate(db, projectId, loc.locationName, opts.daysOfMetrics),
              endDate: metricsEnd,
            }),
            listMonthlyKeywords(accessToken, loc.locationName, {
              startMonth: keywordsStart,
              endMonth: keywordsEnd,
            }),
            listPlaceActionLinks(accessToken, loc.locationName),
            // null when the location is not a lodging-category property.
            getLodging(accessToken, loc.locationName),
            // Owner-set attributes (any business category) — [] when the
            // location has none or there is no attributes resource (404).
            getAttributes(accessToken, loc.locationName),
            // Per-month keyword impressions for the accumulating monthly series.
            // One call per complete month (the endpoint aggregates a range into
            // a single figure, so month resolution requires month-sized calls).
            Promise.all(trendMonths.map(async (m) => ({
              month: monthKey(m),
              rows: await listMonthlyKeywords(accessToken, loc.locationName, { startMonth: m, endMonth: m }),
            }))),
            // Never rejects: a gated or failing reviews source is recorded on
            // the location and the rest of the sync proceeds.
            fetchLocationReviews(db, projectId, loc, reviewContext),
          ])

          requireRunningSync(db, running)
          // Lodging snapshot-on-change: only insert a new row when the content
          // hash differs from the latest stored snapshot for this location.
          const lodgingHash = lodging ? hashLodging(lodging) : null
          const latestLodging = lodging
            ? db.select().from(gbpLodgingSnapshots)
                .where(and(eq(gbpLodgingSnapshots.projectId, projectId), eq(gbpLodgingSnapshots.locationName, loc.locationName)))
                .orderBy(desc(gbpLodgingSnapshots.syncedAt))
                .limit(1)
                .get()
            : undefined
          const lodgingChanged = lodging !== null && latestLodging?.contentHash !== lodgingHash

          // Attributes snapshot-on-change (mirrors lodging). `attributes` is
          // always an array ([] when the location has none), so unlike lodging
          // this runs for every location — a zero-attribute snapshot records
          // "checked, found none", distinct from "never synced".
          const attributesHash = hashAttributes(attributes)
          const latestAttributes = db.select().from(gbpAttributesSnapshots)
            .where(and(eq(gbpAttributesSnapshots.projectId, projectId), eq(gbpAttributesSnapshots.locationName, loc.locationName)))
            .orderBy(desc(gbpAttributesSnapshots.syncedAt))
            .limit(1)
            .get()
          const attributesChanged = latestAttributes?.contentHash !== attributesHash

          // Places (New) enrichment — supplemental rendered-listing data, only
          // for lodging-capable locations that carry a Maps placeId. A refresh
          // cadence gate avoids re-fetching (and re-billing) unchanged hotels;
          // snapshot-on-change avoids storing duplicate rows. Best-effort: a
          // Places error is logged and skipped so it never fails the run.
          let placeToWrite: { contentHash: string; attributes: Record<string, unknown>; tier: string; placeId: string } | null = null
          // Id of the existing latest snapshot to re-stamp when a fetch returns
          // unchanged content. `syncedAt` doubles as the last-fetched marker the
          // cadence gate reads, so it MUST advance on every fetch — not only on
          // a content change — or a listing that stays stable past the interval
          // would be re-fetched (and re-billed) on every subsequent sync.
          let placeToTouch: string | null = null
          if (placesTier !== 'off' && placesApiKey && lodging !== null && loc.placeId) {
            const latestPlace = db.select().from(gbpPlaceDetails)
              .where(and(eq(gbpPlaceDetails.projectId, projectId), eq(gbpPlaceDetails.locationName, loc.locationName)))
              .orderBy(desc(gbpPlaceDetails.syncedAt))
              .limit(1)
              .get()
            const ageDays = latestPlace ? (Date.now() - new Date(latestPlace.syncedAt).getTime()) / MS_PER_DAY : Infinity
            if (ageDays >= placesRefreshDays) {
              try {
                const place = await getPlaceDetails(loc.placeId, placesApiKey, { tier: placesTier })
                const hash = hashPlaceDetails(place)
                if (!latestPlace || latestPlace.contentHash !== hash) {
                  placeToWrite = { contentHash: hash, attributes: place as Record<string, unknown>, tier: placesTier, placeId: loc.placeId }
                } else {
                  placeToTouch = latestPlace.id
                }
              } catch (placesErr) {
                log.warn('places.failed', { runId, location: loc.locationName, error: describeError(placesErr) })
              }
            }
          }

          const reviewNow = new Date()
          const insertNow = reviewNow.toISOString()
          // Range-replace the per-sync surfaces for this location in one
          // transaction so a re-sync never leaves stale or duplicate rows.
          const written = db.transaction((tx) => {
            requireRunningSync(tx, running)
            // A deselect during the Google calls above has cleared this
            // location's data; writing now would put it back.
            const stillSelected = tx.select({ id: gbpLocations.id }).from(gbpLocations)
              .where(and(eq(gbpLocations.id, loc.id), eq(gbpLocations.selected, true)))
              .get()
            if (!stillSelected) return false

            // Google sends every day it has, zeros included, so a missing day was
            // not reported rather than zero. Update the days it sent and never
            // delete one: a shorter or empty answer keeps the stored history.
            for (const row of metricRows) {
              tx.insert(gbpDailyMetrics).values({
                id: crypto.randomUUID(),
                projectId,
                locationName: loc.locationName,
                date: row.date,
                metric: row.metric,
                value: row.value,
                syncRunId: runId,
              }).onConflictDoUpdate({
                target: [gbpDailyMetrics.projectId, gbpDailyMetrics.locationName, gbpDailyMetrics.date, gbpDailyMetrics.metric],
                set: { value: row.value, syncRunId: runId },
              }).run()
            }

            tx.delete(gbpKeywordImpressions)
              .where(and(eq(gbpKeywordImpressions.projectId, projectId), eq(gbpKeywordImpressions.locationName, loc.locationName)))
              .run()
            for (const row of keywordRows) {
              tx.insert(gbpKeywordImpressions).values({
                id: crypto.randomUUID(),
                projectId,
                locationName: loc.locationName,
                periodStart: monthKey(keywordsStart),
                periodEnd: monthKey(keywordsEnd),
                keyword: row.keyword,
                valueCount: row.valueCount,
                valueThreshold: row.valueThreshold,
                syncRunId: runId,
              }).run()
            }

            // Keyword monthly series — ACCUMULATE (do not wipe the location's
            // whole history like the surfaces above). Replace only the months
            // we just fetched (idempotent re-sync), leave older in-retention
            // months in place, then prune anything past the retention window.
            const fetchedMonths = monthlyKeywordResults.map((r) => r.month)
            if (fetchedMonths.length > 0) {
              tx.delete(gbpKeywordMonthly)
                .where(and(
                  eq(gbpKeywordMonthly.projectId, projectId),
                  eq(gbpKeywordMonthly.locationName, loc.locationName),
                  inArray(gbpKeywordMonthly.month, fetchedMonths),
                ))
                .run()
              for (const { month, rows } of monthlyKeywordResults) {
                for (const row of rows) {
                  tx.insert(gbpKeywordMonthly).values({
                    id: crypto.randomUUID(),
                    projectId,
                    locationName: loc.locationName,
                    month,
                    keyword: row.keyword,
                    valueCount: row.valueCount,
                    valueThreshold: row.valueThreshold,
                    syncRunId: runId,
                    syncedAt: insertNow,
                  }).run()
                }
              }
              tx.delete(gbpKeywordMonthly)
                .where(and(
                  eq(gbpKeywordMonthly.projectId, projectId),
                  eq(gbpKeywordMonthly.locationName, loc.locationName),
                  lt(gbpKeywordMonthly.month, keywordRetentionCutoff),
                ))
                .run()
            }

            tx.delete(gbpPlaceActions)
              .where(and(eq(gbpPlaceActions.projectId, projectId), eq(gbpPlaceActions.locationName, loc.locationName)))
              .run()
            for (const row of placeActionRows) {
              tx.insert(gbpPlaceActions).values({
                id: crypto.randomUUID(),
                projectId,
                locationName: loc.locationName,
                placeActionLinkName: row.placeActionLinkName,
                placeActionType: row.placeActionType,
                uri: row.uri,
                isPreferred: row.isPreferred,
                providerType: row.providerType,
                syncRunId: runId,
              }).run()
            }

            // Lodging: append a new snapshot when the profile changed (hotel
            // attributes change rarely — don't store a row per sync); otherwise
            // re-stamp the latest snapshot's `syncedAt` so it records this
            // fetch. Lodging is re-fetched every sync and has no cadence gate,
            // so without this touch a stable-but-just-re-verified profile keeps
            // the first-observed timestamp and reads as stale in `gbp lodging` /
            // `gbp summary`. Mirrors the Places enrichment touch below.
            if (lodging !== null && lodgingChanged) {
              tx.insert(gbpLodgingSnapshots).values({
                id: crypto.randomUUID(),
                projectId,
                locationName: loc.locationName,
                contentHash: lodgingHash!,
                attributes: lodging,
                populatedGroupCount: countPopulatedGroups(lodging),
                syncedAt: insertNow,
                syncRunId: runId,
              }).run()
            } else if (lodging !== null && latestLodging) {
              tx.update(gbpLodgingSnapshots)
                .set({ syncedAt: insertNow, syncRunId: runId })
                .where(eq(gbpLodgingSnapshots.id, latestLodging.id))
                .run()
            }

            // Attributes: append a new snapshot when the owner-set attributes
            // changed; otherwise re-stamp the latest row's `syncedAt` so it
            // records this fetch (mirrors the lodging touch above).
            if (attributesChanged) {
              tx.insert(gbpAttributesSnapshots).values({
                id: crypto.randomUUID(),
                projectId,
                locationName: loc.locationName,
                contentHash: attributesHash,
                attributes,
                attributeCount: countAttributes(attributes),
                syncedAt: insertNow,
                syncRunId: runId,
              }).run()
            } else if (latestAttributes) {
              tx.update(gbpAttributesSnapshots)
                .set({ syncedAt: insertNow, syncRunId: runId })
                .where(eq(gbpAttributesSnapshots.id, latestAttributes.id))
                .run()
            }

            // Places: append a new rendered-listing snapshot when the Place
            // Details content changed; otherwise re-stamp the existing latest
            // row so `syncedAt` records this fetch and the cadence gate can
            // throttle the next sync (decided above, gated + cadenced).
            if (placeToWrite) {
              tx.insert(gbpPlaceDetails).values({
                id: crypto.randomUUID(),
                projectId,
                locationName: loc.locationName,
                placeId: placeToWrite.placeId,
                contentHash: placeToWrite.contentHash,
                tier: placeToWrite.tier,
                attributes: placeToWrite.attributes,
                syncedAt: insertNow,
                syncRunId: runId,
              }).run()
            } else if (placeToTouch) {
              tx.update(gbpPlaceDetails)
                .set({ syncedAt: insertNow, syncRunId: runId })
                .where(eq(gbpPlaceDetails.id, placeToTouch))
                .run()
            }

            // Reviews: store what each origin returned and queue alerts for
            // the notifier. A location's first observation is a silent baseline.
            for (const observation of reviewFetch.observations) {
              const persisted = persistReviewObservation(tx, projectId, runId, observation, { now: reviewNow, negativeMaxStars })
              if (persisted.queuedReviews > 0 || persisted.queuedRatingDrop) {
                log.info('reviews.queued', {
                  runId,
                  location: loc.locationName,
                  origin: observation.origin,
                  reviews: persisted.queuedReviews,
                  ratingDrop: persisted.queuedRatingDrop,
                })
              }
            }

            tx.update(gbpLocations)
              .set({
                syncedAt: insertNow,
                updatedAt: insertNow,
                reviewsAccess: reviewFetch.access.status,
                reviewsAccessReason: reviewFetch.access.reason,
                reviewsCheckedAt: insertNow,
              })
              .where(eq(gbpLocations.id, loc.id))
              .run()
            return true
          })
          if (!written) {
            log.info('location.deselected-during-sync', { runId, location: loc.locationName })
            return
          }
          okCount++
          rowsWritten += metricRows.length + keywordRows.length + placeActionRows.length
            + monthlyKeywordResults.reduce((total, month) => total + month.rows.length, 0)
          const access = reviewFetch.access
          reviewAccess[access.status]++
          reviewsObserved += reviewFetch.observations.reduce((total, observation) => total + observation.reviews.length, 0)
          if (access.status === 'unavailable') reviewsUnavailableReason = reviewsAccessReason(access.status, access.reason)
          if (access.status === 'error') reviewsErrorReason = reviewsAccessReason(access.status, access.reason)
        } catch (err) {
          if (err instanceof SyncRunStopped || !db.select({ id: runs.id }).from(runs).where(running).get()) return
          lastLocationError = err
          errors.set(loc.locationName, describeError(err))
          log.error('location.failed', { runId, location: loc.locationName, error: describeError(err) })
        }
      }))
    }

    const status = errors.size === 0 ? RunStatuses.completed : okCount > 0 ? RunStatuses.partial : RunStatuses.failed
    const error = errors.size === 0 ? null : serializeRunError(buildRunErrorFromMessages(errors))
    const finished = db.update(runs).set({ status, error, finishedAt: new Date().toISOString() }).where(running).run()
    if (finished.changes !== 1) return syncStopped(reportOutcome)

    log.info('sync.done', { runId, projectId, ok: okCount, failed: errors.size })
    const counts = { rows: rowsWritten, items: okCount, failures: errors.size }
    reportOutcome(errors.size === 0
      ? { status: OutcomeStatuses.succeeded, counts }
      : { status: okCount > 0 ? OutcomeStatuses.partial : OutcomeStatuses.failed, ...gbpRunFailure(lastLocationError), counts })
    const reviews = reviewsOutcome(reviewAccess, reviewsObserved, reviewsErrorReason ?? reviewsUnavailableReason)
    if (reviews) reportReviews(reviews)
    return true
  } catch (err) {
    if (err instanceof SyncRunStopped) return syncStopped(reportOutcome)
    const errorMsg = describeError(err)
    const finished = db.update(runs)
      .set({ status: RunStatuses.failed, error: serializeRunError({ message: errorMsg }), finishedAt: new Date().toISOString() })
      .where(running).run()
    if (finished.changes !== 1) return syncStopped(reportOutcome)
    log.error('sync.failed', { runId, projectId, error: errorMsg })
    reportOutcome({ status: OutcomeStatuses.failed, ...gbpRunFailure(err) })
    throw err
  }
}

// The monthly-keywords endpoint aggregates the whole requested range into one
// figure per keyword (it does not break the count down by month), so each row
// records the trailing window via periodStart / periodEnd (both YYYY-MM).
function monthKey(m: { year: number; month: number }): string {
  return `${m.year}-${String(m.month).padStart(2, '0')}`
}

async function refreshSelectedLocationProfiles(
  db: DatabaseClient,
  projectId: string,
  accessToken: string,
  locationRows: GbpLocationRow[],
  running: ReturnType<typeof syncRunInState>,
): Promise<GbpLocationRow[]> {
  const byAccount = new Map<string, GbpLocationRow[]>()
  for (const row of locationRows) {
    const accountRows = byAccount.get(row.accountName) ?? []
    accountRows.push(row)
    byAccount.set(row.accountName, accountRows)
  }

  const refreshedRows = new Map<string, GbpLocationRow>()
  for (const [accountName, accountRows] of byAccount.entries()) {
    requireRunningSync(db, running)
    const remoteLocations = await listLocations(accessToken, accountName)
    const remoteByName = new Map(remoteLocations.map((loc) => [loc.name, loc]))
    const missing = accountRows.filter((row) => !remoteByName.has(row.locationName))
    if (missing.length > 0) {
      throw withOutcomeReason(
        new Error(`Selected GBP location(s) no longer appear under ${accountName}: ${missing.map((row) => row.locationName).join(', ')}. Run "canonry gbp locations discover <project>" to refresh the selection.`),
        OutcomeReasonCodes.PROPERTY_NOT_FOUND,
      )
    }

    const updatedAt = new Date().toISOString()
    db.transaction((tx) => {
      requireRunningSync(tx, running)
      for (const row of accountRows) {
        const remote = remoteByName.get(row.locationName)!
        const profile = buildLocationProfileFields(remote)
        const update = {
          accountName,
          displayName: remote.title ?? row.displayName,
          primaryCategoryDisplayName: remote.categories?.primaryCategory?.displayName ?? null,
          storefrontAddress: formatStorefrontAddress(remote),
          websiteUri: remote.websiteUri ?? null,
          placeId: remote.metadata?.placeId ?? null,
          mapsUri: remote.metadata?.mapsUri ?? null,
          ...profile,
          updatedAt,
        }
        tx.update(gbpLocations)
          .set(update)
          .where(and(eq(gbpLocations.projectId, projectId), eq(gbpLocations.id, row.id)))
          .run()
        refreshedRows.set(row.id, { ...row, ...update })
      }
    })
  }

  return locationRows.map((row) => refreshedRows.get(row.id) ?? row)
}

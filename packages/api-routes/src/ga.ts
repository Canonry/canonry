import crypto from 'node:crypto'
import { eq, desc, and, exists, inArray, lt, or, sql } from 'drizzle-orm'
import type { SQL, SQLWrapper } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { gaTrafficSnapshots, gaTrafficSummaries, gaTrafficWindowSummaries, gaWindowMetrics, gaDailyTotals, gaAiReferrals, gaSocialReferrals, gaAcquisitionDaily, gaLeadEventsDaily, gaMeasurementSyncStates, gaSyncCoverage, runs, type DatabaseClient } from '@canonry/canonry-db'
import { parseDecimalInteger, GA_OVERVIEW_WINDOWS, GA_SEARCH_LANDING_WINDOWS, shiftIsoCalendarDate, asRecord, calendarDateRange, WINDOW_SETS, breakdownShares, classifyAiReferralTrafficClass, classifyOutcomeError, deltaPercent, formatPercent, GaOverviewPeriods, gaOverviewComparisonRanges, gaSyncOnlySchema, percentOf, shareOf, runCancelled, validationError, conflict, builtInGoogleSignInOff, GoogleApps, googleOAuthNotConfigured, googleApiDisabledRepair, googleReconnectSteps, googleRepairText, internalError, integrationNotConnected, notConnectedRefusal, connectSteps, notFound, forbidden, providerError, providerRateLimited, isRateLimitError, AppError, FeatureNames, OutcomeReasonCodes, OutcomeStatuses, RunKinds, RunStatuses, resolveDateRange, normalizeUrlPath, describeError, inclusiveDayCount, countsKeyEvents, countedLeadEventNames, linearTrend, type GA4AiReferralDailyTrend, type GA4AiReferralMonth, type GA4AiReferralMonthlyTrend } from '@canonry/canonry-contracts'
import type { GA4ChannelBreakdownDto, GaAttributionTrendResponse, GaSearchLandingSyncResult, GaSocialReferralTrendResponse, ResolvedDateRange } from '@canonry/canonry-contracts'
import { madeByAnotherProject, ownsConnectionAlone, reconnectProject, resolveProject, syncRunTrigger, writeAuditLog } from './helpers.js'
import type { ScheduledSyncClaim } from './helpers.js'
import { isInstanceAdministrator, requireGooglePropertyDiscovery, requireInstanceAdministrator } from './auth.js'
import { credentialFailure, startRouteOutcome } from './feature-outcome.js'
import { buildSessionHistory } from './ga-session-history.js'
import { buildGaOverview, parseGaOverviewWindow } from './ga-overview.js'
import { findBiggestMover } from './ga-source-mover.js'
import { buildAiReferralDailySeries, normalizeAiTrafficClass, pickWinningAttributionDimension, summarizeAiReferralCounts } from './ga-ai-referral-aggregation.js'
import { groupAiEngines, groupSocialPlatforms, paidSocialSummary, socialPlatformDailySeries } from './ga-referral-groups.js'
import { loadSocialPlatformPerformance } from './ga-social-platform-performance.js'
import { moveGaHistory, resolveCurrentGa4PropertyId, projectsSharingGoogleConnection, readGa4Properties } from './ga-property-data.js'
import { GA_PAGED_DEFINITION, planGaSyncCoverage, readMissedGaDays, saveGaSyncCoverage, fetchGaSyncRanges, type GaMissedReport, type GaSyncCoveragePlan } from './ga-sync-coverage.js'
import { keptGaWindows, settleGaWindows } from './ga-sync-windows.js'
import { persistSearchLandingFailure, persistSearchLandingSnapshot, searchLandingWindowsToFetch } from './ga-search-landing-pages.js'
import {
  getAccessToken,
  fetchTrafficByLandingPage,
  fetchAggregateSummary,
  fetchWindowSummary,
  fetchWindowMetrics,
  fetchDailyTotals,
  fetchAiReferrals,
  fetchSocialReferrals,
  fetchAcquisitionByChannel,
  fetchKeyEventNames,
  fetchLeadEvents,
  fetchSearchLandingPages,
  verifyConnection,
  verifyConnectionWithToken,
  resolveGa4SyncDays,
  GA4_MAX_SYNC_DAYS,
  listProperties,
  GA4ApiError,
  type GA4DateRange,
} from '@canonry/canonry-integration-google-analytics'
import { googleConnectionOwnedElsewhere, googleRefreshRefusal, type GoogleConnectionStore, type GoogleConnectionRecord } from './google.js'
import { connectionRoute, googleConnectionMethod } from './connection-telemetry.js'
import { createRefusalBackoff, createVerifyCache, isInteractiveCaller, verifyCacheKey } from './connection-verify-cache.js'
import { describeGoogleFailure, GoogleAuthError, googleClientOfConnection, refreshAccessToken, commitGoogleTokenRefresh } from '@canonry/canonry-integration-google'

/**
 * What `ga disconnect` removes, or why it refuses. A project can always remove
 * its own service account. The sign-in serves every project on the domain, so it
 * goes only for a caller who may remove it, and stays for everybody else.
 */
export function ga4DisconnectOutcome(
  hasServiceAccount: boolean,
  hasSignIn: boolean,
  madeElsewhere: boolean,
  isAdmin: boolean,
  ownsAlone: boolean,
): 'everything' | 'service-account-only' | 'not-connected' | 'owned-elsewhere' | 'administrator-only' {
  if (!hasSignIn) return hasServiceAccount ? 'everything' : 'not-connected'
  if (!madeElsewhere && (isAdmin || ownsAlone)) return 'everything'
  if (hasServiceAccount) return 'service-account-only'
  return madeElsewhere ? 'owned-elsewhere' : 'administrator-only'
}

function gaLog(level: 'info' | 'warn' | 'error', action: string, ctx?: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), level, module: 'GA4Routes', action, ...ctx }
  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(JSON.stringify(entry) + '\n')
}

// Format a session-share as a display string through the shared percent rule:
// one decimal from the unrounded ratio, so 18 AI sessions out of 6000 reads
// "0.3%" and a share too small for one decimal reads "<0.1%", never "0%". The
// integer `*SharePct` field beside it stays the rounded wire value.
//
// When the numerator is positive but the total is zero, the share is
// undefined — typically a partial-sync state where social/AI referral rows
// exist but the traffic snapshots/summary that drive the denominator have not
// been synced. `shareOf` returns null there, which reads "—" rather than "0%"
// so the UI doesn't claim a 0% share for 1.3K social sessions.
function formatSharePct(numerator: number, total: number): string {
  return formatPercent(shareOf(numerator, total))
}

// Each row with its 0..1 share of the rows' own sessions, so the shares of one
// breakdown table add up to 1. Computed here so the dashboard, CLI, MCP and
// Aero all read the same share instead of each dividing counts.
function withSessionShares<T extends { sessions: number }>(rows: readonly T[]): Array<T & { share: number }> {
  const shares = breakdownShares(rows.map((row) => row.sessions))
  return rows.map((row, index) => ({ ...row, share: shares[index] ?? 0 }))
}

const DAY_MS = 86_400_000
/** Most recent UTC days GA4 is still filling: left out of a fitted line. */
const GA_TREND_FILLING_DAYS = 2

/**
 * Least-squares fit of daily AI sessions over complete GA4 days. A day counts
 * when GA4 reported the site's daily total for it and a sync read its AI
 * referrals, which makes a date with no AI row a measured zero. Days before the
 * project's first stored AI row are left out, and so are the last two UTC days.
 * Positions keep their calendar gaps, as in `linearTrend`.
 */
const gaFillingFrom = (now: Date) =>
  new Date(Date.parse(now.toISOString().slice(0, 10)) - (GA_TREND_FILLING_DAYS - 1) * DAY_MS).toISOString().slice(0, 10)

export function aiReferralDailyTrend(
  days: readonly { date: string, sessions: number }[],
  measuredDates: readonly string[],
  firstAiDate: string | null,
  now: Date,
): GA4AiReferralDailyTrend | null {
  if (!firstAiDate) return null
  const fillingFrom = gaFillingFrom(now)
  const usable = [...new Set(measuredDates)].filter(date => date >= firstAiDate && date < fillingFrom).sort()
  if (usable.length < 2) return null
  const sessionsByDate = new Map(days.map(day => [day.date, day.sessions]))
  const measured = new Set(usable)
  const firstMs = Date.parse(`${usable[0]}T00:00:00.000Z`)
  const length = Math.round((Date.parse(`${usable[usable.length - 1]}T00:00:00.000Z`) - firstMs) / DAY_MS) + 1
  const axis = Array.from({ length }, (_, i) => new Date(firstMs + i * DAY_MS).toISOString().slice(0, 10))
  const fit = linearTrend(axis.map(date => (measured.has(date) ? sessionsByDate.get(date) ?? 0 : null)))
  return fit ? { ...fit, startDate: axis[fit.startIndex]!, endDate: axis[fit.endIndex]! } : null
}

const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}
const lastDayOf = (month: string) => new Date(Date.parse(`${addMonths(month, 1)}-01T00:00:00.000Z`) - DAY_MS).toISOString().slice(0, 10)

/**
 * The daily AI sessions folded into calendar months across the range, and a
 * line through the complete ones. A month is complete when the range holds
 * all of it, every day has a reported site total and was reached by the AI
 * sync, and none is still filling. A month GA4 reported no day of reads null,
 * not zero.
 *
 * `aiCoverageStart` is the first day the AI sync reached. Site totals are kept
 * for longer than the AI sync reaches back, so a day before it has a site total
 * but no AI reading: it is unmeasured, not a day with no AI visits.
 */
export function aiReferralMonthlySeries(input: {
  days: readonly { date: string, sessions: number }[]
  byEngine: { series: readonly { key: string, label: string }[], days: readonly { date: string, values: Record<string, number> }[] }
  measuredDates: readonly string[]
  range: { startDate: string | null, endDate: string | null }
  firstAiDate: string | null
  aiCoverageStart: string | null
  now: Date
}): { months: GA4AiReferralMonth[], monthlyTrend: GA4AiReferralMonthlyTrend | null } {
  const today = input.now.toISOString().slice(0, 10)
  const fillingFrom = gaFillingFrom(input.now)
  const coverageStart = input.aiCoverageStart
  const measured = new Set(coverageStart === null ? [] : input.measuredDates.filter(date => date >= coverageStart))
  const firstDay = input.range.startDate ?? [...input.days.map(day => day.date), ...measured].sort()[0]
  if (!firstDay) return { months: [], monthlyTrend: null }
  const lastDay = input.range.endDate && input.range.endDate < today ? input.range.endDate : today
  const labels = new Map(input.byEngine.series.map(s => [s.key, s.label]))
  const months: GA4AiReferralMonth[] = []
  for (let month = firstDay.slice(0, 7); month <= lastDay.slice(0, 7); month = addMonths(month, 1)) {
    const inMonth = (date: string) => date.startsWith(month)
    const monthStart = `${month}-01`
    const monthEnd = lastDayOf(month)
    const monthDates = calendarDateRange(monthStart, monthEnd)
    const days = input.days.filter(day => inMonth(day.date))
    const reported = days.length > 0 || monthDates.some(date => measured.has(date))
    const engines = new Map<string, number>()
    for (const day of input.byEngine.days) {
      if (!inMonth(day.date)) continue
      for (const [key, value] of Object.entries(day.values)) engines.set(key, (engines.get(key) ?? 0) + value)
    }
    months.push({
      month,
      sessions: reported ? days.reduce((sum, day) => sum + day.sessions, 0) : null,
      complete: reported && monthStart >= firstDay && monthEnd <= lastDay && monthEnd < fillingFrom
        && monthDates.every(date => measured.has(date)),
      engines: [...engines].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
        .map(([key, sessions]) => ({ key, label: labels.get(key) ?? key, sessions })),
    })
  }
  const fromMonth = input.firstAiDate?.slice(0, 7)
  const fit = fromMonth
    ? linearTrend(months.map(m => (m.complete && m.month >= fromMonth ? m.sessions : null)))
    : null
  const monthlyTrend = fit ? {
    ...fit,
    startMonth: months[fit.startIndex]!.month,
    endMonth: months[fit.endIndex]!.month,
    changePct: fit.start > 0 ? deltaPercent(fit.end, fit.start) : null,
  } : null
  return { months, monthlyTrend }
}

// Inclusive `date >= start` / `date <= end` predicates for a resolved range.
// Every GA read stores its date as a `YYYY-MM-DD` TEXT column, so the same two
// comparisons work verbatim on each of them.
function dateRangeConditions(column: SQLWrapper, range: Pick<ResolvedDateRange, 'startDate' | 'endDate'>): SQL[] {
  const conditions: SQL[] = []
  if (range.startDate) conditions.push(sql`${column} >= ${range.startDate}`)
  if (range.endDate) conditions.push(sql`${column} <= ${range.endDate}`)
  return conditions
}

const SOCIAL_CHANNEL_GROUPS = new Set(['Organic Social', 'Paid Social'])

function buildChannelBreakdown(input: {
  totalSessions: number
  organicSessions: number
  socialSessions: number
  directSessions: number
  aiSessionsByChannelGroup: Map<string, number>
}): GA4ChannelBreakdownDto {
  const aiSessions = [...input.aiSessionsByChannelGroup.values()].reduce((sum, sessions) => sum + sessions, 0)
  const aiOrganicOverlap = Math.min(input.organicSessions, input.aiSessionsByChannelGroup.get('Organic Search') ?? 0)
  const aiSocialOverlap = Math.min(
    input.socialSessions,
    [...input.aiSessionsByChannelGroup.entries()]
      .filter(([channelGroup]) => SOCIAL_CHANNEL_GROUPS.has(channelGroup))
      .reduce((sum, [, sessions]) => sum + sessions, 0),
  )
  const aiDirectOverlap = Math.min(input.directSessions, input.aiSessionsByChannelGroup.get('Direct') ?? 0)

  const organicSessions = Math.max(0, input.organicSessions - aiOrganicOverlap)
  const socialSessions = Math.max(0, input.socialSessions - aiSocialOverlap)
  const directSessions = Math.max(0, input.directSessions - aiDirectOverlap)
  const coveredSessions = organicSessions + socialSessions + directSessions + aiSessions
  const otherSessions = Math.max(0, input.totalSessions - coveredSessions)

  const bucket = (sessions: number) => ({
    sessions,
    sharePct: percentOf(sessions, input.totalSessions) ?? 0,
    sharePctDisplay: formatSharePct(sessions, input.totalSessions),
  })

  return {
    organic: bucket(organicSessions),
    social: bucket(socialSessions),
    direct: bucket(directSessions),
    ai: bucket(aiSessions),
    other: {
      sessions: otherSessions,
      sharePct: percentOf(otherSessions, input.totalSessions) ?? 0,
      sharePctDisplay: input.totalSessions <= 0 && coveredSessions > 0 ? '—' : formatSharePct(otherSessions, input.totalSessions),
    },
  }
}

// For each tuple key, keep the row with the highest sessions and discard the
// others. GA4 returns one row per attribution dimension (session, first_user,
// manual_utm), but those dimensions are overlapping lenses on the same visit
// — summing them across dimensions would double-count. Result is sorted by
// sessions descending.
//
// Callers MUST hand this rows whose landing pages are already summed inside
// each dimension (i.e. landing page absent from the GROUP BY, or present
// because the row IS a per-page breakdown). Feeding it per-landing-page rows
// and treating the result as a total collapses the tuple to one page. See the
// conservation invariant at the top of `ga-ai-referral-aggregation.ts`.
/**
 * Keep every row belonging to the winning attribution lens for each group.
 *
 * The lens is chosen per group by TOTAL sessions across all of that lens's
 * rows, then all of its rows survive. That matters because one lens legitimately
 * emits several rows for a source: organic and paid ChatGPT traffic are separate
 * rows under the same session lens and must both be kept.
 *
 * The group key is the source (plus landing page where the breakdown needs it)
 * and deliberately excludes medium and traffic class. Both are labels the lens
 * assigns rather than properties of the visit, so keying on either splits one
 * visit across groups and lets it survive twice. GA4 reports the manual-UTM lens
 * with medium '(not set)' where the session lens reports 'ai-assistant', which
 * is how one ChatGPT visit came to be counted as two.
 */
function keepWinningDimensionRows<T extends { sessions: number | null, sourceDimension: string }>(
  rows: T[],
  groupKey: (row: T) => string,
): T[] {
  const sessionsByGroupAndDimension = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const key = groupKey(row)
    let byDimension = sessionsByGroupAndDimension.get(key)
    if (!byDimension) {
      byDimension = new Map<string, number>()
      sessionsByGroupAndDimension.set(key, byDimension)
    }
    byDimension.set(
      row.sourceDimension,
      (byDimension.get(row.sourceDimension) ?? 0) + (row.sessions ?? 0),
    )
  }
  const winningDimension = new Map<string, string>()
  for (const [key, byDimension] of sessionsByGroupAndDimension) {
    const winner = pickWinningAttributionDimension(byDimension)
    if (winner) winningDimension.set(key, winner)
  }
  return rows
    .filter((row) => winningDimension.get(groupKey(row)) === row.sourceDimension)
    .sort((a, b) => (b.sessions ?? 0) - (a.sessions ?? 0))
}

type GaDatabase = FastifyInstance['db']
type GaTransaction = Parameters<Parameters<GaDatabase['transaction']>[0]>[0]

/** The project and sync that rows are stored for. */
interface GaRowsOf {
  projectId: string
  runId: string
  syncedAt: string
}

/** Replaces the landing-page rows of the days a report covers. */
function replaceTrafficRows(
  tx: GaTransaction,
  { projectId, runId, syncedAt }: GaRowsOf,
  range: GA4DateRange,
  rows: Awaited<ReturnType<typeof fetchTrafficByLandingPage>>,
): void {
  tx.delete(gaTrafficSnapshots)
    .where(and(
      eq(gaTrafficSnapshots.projectId, projectId),
      sql`${gaTrafficSnapshots.date} >= ${range.startDate}`,
      sql`${gaTrafficSnapshots.date} <= ${range.endDate}`,
    ))
    .run()
  for (const row of rows) {
    tx.insert(gaTrafficSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      date: row.date,
      landingPage: row.landingPage,
      landingPageNormalized: normalizeUrlPath(row.landingPage),
      sessions: row.sessions,
      organicSessions: row.organicSessions,
      directSessions: row.directSessions,
      users: row.users,
      syncedAt,
      syncRunId: runId,
    }).run()
  }
}

/** Replaces the AI referral rows of the days a report covers. */
function replaceAiReferralRows(
  tx: GaTransaction,
  { projectId, runId, syncedAt }: GaRowsOf,
  range: GA4DateRange,
  rows: Awaited<ReturnType<typeof fetchAiReferrals>>,
): void {
  tx.delete(gaAiReferrals)
    .where(and(
      eq(gaAiReferrals.projectId, projectId),
      sql`${gaAiReferrals.date} >= ${range.startDate}`,
      sql`${gaAiReferrals.date} <= ${range.endDate}`,
    ))
    .run()
  for (const row of rows) {
    tx.insert(gaAiReferrals).values({
      id: crypto.randomUUID(),
      projectId,
      date: row.date,
      source: row.source,
      medium: row.medium,
      trafficClass: row.trafficClass ?? classifyAiReferralTrafficClass({
        source: row.source,
        medium: row.medium,
        channelGroup: row.channelGroup,
        landingPage: row.landingPage,
      }),
      sourceDimension: row.sourceDimension,
      channelGroup: row.channelGroup,
      landingPage: row.landingPage,
      landingPageNormalized: normalizeUrlPath(row.landingPage),
      sessions: row.sessions,
      users: row.users,
      syncedAt,
      syncRunId: runId,
    }).run()
  }
}

/** Replaces the social referral rows of the days a report covers. */
function replaceSocialReferralRows(
  tx: GaTransaction,
  { projectId, runId, syncedAt }: GaRowsOf,
  range: GA4DateRange,
  rows: Awaited<ReturnType<typeof fetchSocialReferrals>>,
): void {
  tx.delete(gaSocialReferrals)
    .where(and(
      eq(gaSocialReferrals.projectId, projectId),
      sql`${gaSocialReferrals.date} >= ${range.startDate}`,
      sql`${gaSocialReferrals.date} <= ${range.endDate}`,
    ))
    .run()
  for (const row of rows) {
    tx.insert(gaSocialReferrals).values({
      id: crypto.randomUUID(),
      projectId,
      date: row.date,
      source: row.source,
      medium: row.medium,
      channelGroup: row.channelGroup,
      sessions: row.sessions,
      users: row.users,
      syncedAt,
      syncRunId: runId,
    }).run()
  }
}

function persistAcquisitionMeasurement(
  db: Pick<GaDatabase, 'transaction'>,
  input: {
    projectId: string
    runId: string
    syncedAt: string
    report: Awaited<ReturnType<typeof fetchAcquisitionByChannel>>
  },
): void {
  const { startDate, endDate } = input.report
  db.transaction((tx) => {
    tx.delete(gaAcquisitionDaily)
      .where(and(
        eq(gaAcquisitionDaily.projectId, input.projectId),
        sql`${gaAcquisitionDaily.date} >= ${startDate}`,
        sql`${gaAcquisitionDaily.date} <= ${endDate}`,
      ))
      .run()

    for (const row of input.report.rows) {
      tx.insert(gaAcquisitionDaily).values({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        date: row.date,
        channelGroup: row.channelGroup,
        source: row.source,
        medium: row.medium,
        hostName: row.hostName,
        landingPage: row.landingPage,
        landingPageNormalized: normalizeUrlPath(row.landingPage),
        sessions: row.sessions,
        syncedAt: input.syncedAt,
        syncRunId: input.runId,
        createdAt: input.syncedAt,
      }).run()
    }

    tx.insert(gaMeasurementSyncStates).values({
      projectId: input.projectId,
      acquisitionStatus: 'ready',
      acquisitionError: null,
      acquisitionSyncedAt: input.syncedAt,
      updatedAt: input.syncedAt,
    }).onConflictDoUpdate({
      target: gaMeasurementSyncStates.projectId,
      set: {
        acquisitionStatus: 'ready',
        acquisitionError: null,
        acquisitionSyncedAt: input.syncedAt,
        updatedAt: input.syncedAt,
      },
    }).run()
  })
}

function persistLeadMeasurement(
  db: Pick<GaDatabase, 'transaction'>,
  input: {
    projectId: string
    runId: string
    syncedAt: string
    report: Awaited<ReturnType<typeof fetchLeadEvents>>
    /** The event names this sync counted, sorted. */
    eventNames: string[]
  },
): void {
  const { startDate, endDate } = input.report
  db.transaction((tx) => {
    tx.delete(gaLeadEventsDaily)
      .where(and(
        eq(gaLeadEventsDaily.projectId, input.projectId),
        sql`${gaLeadEventsDaily.date} >= ${startDate}`,
        sql`${gaLeadEventsDaily.date} <= ${endDate}`,
      ))
      .run()

    for (const row of input.report.rows) {
      tx.insert(gaLeadEventsDaily).values({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        date: row.date,
        eventName: row.eventName,
        channelGroup: row.channelGroup,
        source: row.source,
        medium: row.medium,
        hostName: row.hostName,
        landingPage: row.landingPage,
        landingPageNormalized: input.report.attributionScope === 'landing-page'
          ? normalizeUrlPath(row.landingPage)
          : null,
        attributionScope: input.report.attributionScope,
        eventCount: row.eventCount,
        syncedAt: input.syncedAt,
        syncRunId: input.runId,
        createdAt: input.syncedAt,
      }).run()
    }

    tx.insert(gaMeasurementSyncStates).values({
      projectId: input.projectId,
      leadStatus: 'ready',
      leadError: null,
      leadSyncedAt: input.syncedAt,
      leadAttributionScope: input.report.attributionScope,
      leadEventNames: input.eventNames,
      updatedAt: input.syncedAt,
    }).onConflictDoUpdate({
      target: gaMeasurementSyncStates.projectId,
      set: {
        leadStatus: 'ready',
        leadError: null,
        leadSyncedAt: input.syncedAt,
        leadAttributionScope: input.report.attributionScope,
        leadEventNames: input.eventNames,
        updatedAt: input.syncedAt,
      },
    }).run()
  })
}

function resetLeadMeasurement(db: GaDatabase, projectId: string, updatedAt: string): void {
  db.transaction((tx) => {
    tx.delete(gaLeadEventsDaily).where(eq(gaLeadEventsDaily.projectId, projectId)).run()
    tx.delete(gaSyncCoverage).where(and(eq(gaSyncCoverage.projectId, projectId), eq(gaSyncCoverage.component, 'leads'))).run()
    tx.insert(gaMeasurementSyncStates).values({ projectId, leadStatus: 'never-synced', leadError: null, leadSyncedAt: null, leadAttributionScope: null, leadEventNames: null, updatedAt }).onConflictDoUpdate({
      target: gaMeasurementSyncStates.projectId,
      set: { leadStatus: 'never-synced', leadError: null, leadSyncedAt: null, leadAttributionScope: null, leadEventNames: null, updatedAt },
    }).run()
  })
}

/**
 * Record the property's key-event read. A failed read keeps the previous
 * list, so a transient Admin API error does not change what is counted.
 */
function persistKeyEventRead(db: GaDatabase, projectId: string, read: KeyEventRead, updatedAt: string): void {
  if (read.status === 'disabled') return
  const set = read.status === 'read'
    ? { keyEventNames: read.names, keyEventsError: null, updatedAt }
    : { keyEventsError: read.error ?? 'Key event read failed', updatedAt }
  db.insert(gaMeasurementSyncStates).values({ projectId, ...set }).onConflictDoUpdate({
    target: gaMeasurementSyncStates.projectId,
    set,
  }).run()
}

/** The property's key events as one sync sees them. */
interface KeyEventRead {
  status: 'read' | 'error' | 'disabled'
  names: string[]
  error?: string
}

function sameEventNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index])
}

function persistMeasurementError(
  db: GaDatabase,
  projectId: string,
  component: 'acquisition' | 'leads',
  message: string,
  updatedAt: string,
): void {
  if (component === 'acquisition') {
    db.insert(gaMeasurementSyncStates).values({
      projectId,
      acquisitionStatus: 'error',
      acquisitionError: message,
      updatedAt,
    }).onConflictDoUpdate({
      target: gaMeasurementSyncStates.projectId,
      set: {
        acquisitionStatus: 'error',
        acquisitionError: message,
        updatedAt,
      },
    }).run()
    return
  }

  db.insert(gaMeasurementSyncStates).values({
    projectId,
    leadStatus: 'error',
    leadError: message,
    updatedAt,
  }).onConflictDoUpdate({
    target: gaMeasurementSyncStates.projectId,
    set: {
      leadStatus: 'error',
      leadError: message,
      updatedAt,
    },
  }).run()
}

export interface Ga4CredentialRecord {
  projectName: string
  propertyId: string
  clientEmail: string
  privateKey: string
  createdAt: string
  updatedAt: string
}

export interface Ga4CredentialStore {
  getConnection: (projectName: string) => Ga4CredentialRecord | undefined
  upsertConnection: (connection: Ga4CredentialRecord) => Ga4CredentialRecord
  deleteConnection: (projectName: string) => boolean
}

export interface GoogleAuthConfig {
  clientId?: string
  clientSecret?: string
}

export interface GA4RoutesOptions {
  claimScheduledSync?: ScheduledSyncClaim
  ga4CredentialStore?: Ga4CredentialStore
  googleConnectionStore?: GoogleConnectionStore
  getGoogleAuthConfig?: () => GoogleAuthConfig
  /** See `GoogleRoutesOptions.googleSignInService`. */
  googleSignInService?: string
  /** Revokes pending/in-flight Google GA4 OAuth starts when disconnected through `/ga/disconnect`. */
  onGaOAuthDisconnected?: (domain: string) => void
}

/**
 * Refresh an OAuth token if expired (or within 5 minutes of expiry).
 * Returns the current or refreshed access token.
 */
function changedGa4Connection() {
  return conflict('The GA4 connection changed. Review the current property before trying again.', { reason: 'ga4-connection-changed' })
}

async function refreshOAuthTokenIfNeeded(
  googleStore: GoogleConnectionStore,
  opts: Pick<GA4RoutesOptions, 'getGoogleAuthConfig' | 'googleSignInService'>,
  canonicalDomain: string,
  oauthConn: GoogleConnectionRecord & { accessToken: string; refreshToken: string },
): Promise<string> {
  const expiresAt = oauthConn.tokenExpiresAt ? new Date(oauthConn.tokenExpiresAt).getTime() : 0
  const fiveMinutes = 5 * 60 * 1000
  if (Date.now() > expiresAt - fiveMinutes) {
    const client = googleClientOfConnection(oauthConn, opts.getGoogleAuthConfig?.(), opts.googleSignInService)
    if (!client) throw oauthConn.googleApp === GoogleApps.canonry ? builtInGoogleSignInOff('ga4') : googleOAuthNotConfigured('ga4')
    const tokens = await refreshAccessToken(client, oauthConn.refreshToken)
    const current = googleStore.getConnection(canonicalDomain, 'ga4')
    if (current?.googleApp !== oauthConn.googleApp) throw changedGa4Connection()
    return commitGoogleTokenRefresh(oauthConn, current, tokens, patch =>
      googleStore.updateConnection(canonicalDomain, 'ga4', patch),
    ).accessToken
  }
  return oauthConn.accessToken
}

/**
 * Google rate-limiting a GA4 call or the token refresh before it. The limit is
 * the provider's and passes, so it is a 502 PROVIDER_ERROR (CLI exit 2) with
 * reason `provider-rate-limited`, never the caller's 400 or a reconnect 403.
 * Null when the failure is anything else.
 */
function ga4RateLimit(err: unknown, context: string, details?: Record<string, unknown>): AppError | null {
  if (err instanceof GA4ApiError && err.status < 500 && isRateLimitError(err)) {
    return providerRateLimited(
      `${context}: Google Analytics is rate-limiting this connection. Try again later.`,
      { ...details, upstreamStatus: err.status },
    )
  }
  // The refresh client keeps Google's 429 on `.statusCode`.
  if (err instanceof GoogleAuthError && err.statusCode === 429) {
    return providerRateLimited(
      `${context}: Google is rate-limiting token refreshes for this connection. Try again later.`,
      { ...details, upstreamStatus: 429 },
    )
  }
  return null
}

/**
 * A failed GA4 call whose cause has its own repair whatever the route was
 * doing: an API that is off in the Google Cloud project, a Google sign-in that
 * ended, or a Google app that Google refuses. Null for anything else.
 *
 * `signInError` is `forbidden`, except on connect, which keeps its 400. It is
 * never a 5xx: trying again cannot renew a sign-in.
 */
function ga4RepairError(
  err: unknown,
  context: string,
  reconnectFrom: string | null,
  signInError: (message: string, details: Record<string, unknown>) => AppError,
  details?: Record<string, unknown>,
): AppError | null {
  if (err instanceof GA4ApiError && err.disabledApi) {
    const repair = googleApiDisabledRepair(err.disabledApi)
    return forbidden(googleRepairText(repair, context), {
      ...details,
      reason: 'ga4-api-disabled',
      upstreamStatus: err.status,
      ...err.disabledApi,
      remediation: repair.remediation,
      retryable: false,
    })
  }
  return googleRefreshRefusal(err, 'ga4', context, reconnectFrom, signInError, details)
}

/**
 * Map a GA4 client failure onto a Canonry error.
 *
 * Without this an upstream 401 propagates as-is and a web caller is treated as
 * signed out: Google saying "this refresh token is dead" is a statement about
 * the operator's GOOGLE credential, never about the caller's Canonry session.
 * Mirrors `gscErrorToAppError` in google.ts.
 */
function ga4ErrorToAppError(err: unknown, context: string, reconnectFrom: string | null): AppError {
  if (err instanceof AppError) return err

  // Before the 401/403 branch: a rate limit can arrive as a 403 with a quota
  // message, and that is not a credential problem to reconnect for.
  const limited = ga4RateLimit(err, context)
  if (limited) return limited

  if (err instanceof GA4ApiError) {
    if (err.status === 401 || err.status === 403) {
      // Deliberately NOT authRequired(): that is a 401 and logs the dashboard
      // caller out. The Canonry request authenticated fine; the stored Google
      // grant is what failed.
      const remediation = reconnectFrom === null ? googleReconnectSteps('ga4', null) : connectSteps('ga4', reconnectFrom, { reconnect: true })
      return forbidden(
        `${context}: the connected Google account was rejected by Google (${err.status}). ${remediation}`,
        { reason: 'ga4-upstream-auth', upstreamStatus: err.status, remediation },
      )
    }
    return providerError(`${context}: ${err.message}`)
  }

  return providerError(`${context}: ${describeError(err)}`)
}

/**
 * The error for a failed GA4 sync whose cause is known. Null leaves the answer
 * to the route: Google's other 4xx passes on, and the rest is unexpected.
 * Google's 401 must not pass on. It would read as the end of the caller's own
 * session and sign the dashboard out.
 */
function ga4SyncError(err: unknown, reconnectFrom: string | null): AppError | null {
  if (err instanceof AppError) return err
  const context = 'GA4 sync failed'
  const rejected = err instanceof GA4ApiError && err.status === 401
  return rejected ? ga4ErrorToAppError(err, context, reconnectFrom) : ga4RepairError(err, context, reconnectFrom, forbidden)
}

/**
 * The error for a GA4 connect whose credential check failed.
 *
 * Google refusing the property (403) stays refused until someone grants the
 * account access, so it is a 403 with its own reason a client can stop on,
 * not the 400 a malformed body gets. An API that is off and a rate limit (502)
 * are tested first: Google can send both as a 403, and granting access fixes
 * neither. Anything else keeps the 400.
 */
function ga4ConnectError(err: unknown, propertyId: string, principal: string, context: string, reconnectFrom: string | null): AppError {
  const known = ga4RepairError(err, context, reconnectFrom, validationError, { propertyId }) ?? ga4RateLimit(err, context, { propertyId })
  if (known) return known
  if (err instanceof GA4ApiError && err.status === 403) {
    return forbidden(
      `Google refused access to GA4 property ${propertyId} for ${principal}. ` +
      `Add ${principal} as a Viewer in Google Analytics (Admin > Property access management), then connect again. ` +
      'Retrying will not help until access is granted.',
      { reason: 'ga4-permission-missing', propertyId, retryable: false },
    )
  }
  return validationError(`${context}: ${describeError(err)}`)
}

function isPermissionRefusal(error: AppError): boolean {
  return error.details?.reason === 'ga4-permission-missing'
}

/**
 * Resolve a valid GA4 access token for a project.
 * Priority: service account (ga4CredentialStore) → OAuth token (googleConnectionStore).
 * Returns the access token and the resolved property ID.
 */
async function resolveGa4AccessToken(
  opts: GA4RoutesOptions,
  projectName: string,
  canonicalDomain: string,
): Promise<{ accessToken: string; propertyId: string }> {
  // 1. Try service account first
  const saConn = opts.ga4CredentialStore?.getConnection(projectName)
  if (saConn?.clientEmail && saConn?.privateKey && saConn?.propertyId) {
    const token = await getAccessToken(saConn.clientEmail, saConn.privateKey)
    return { accessToken: token, propertyId: saConn.propertyId }
  }

  // 2. Fall back to OAuth token from google connect --type ga4
  const googleStore = opts.googleConnectionStore
  if (!googleStore || !opts.getGoogleAuthConfig) {
    throw validationError(
      'No GA4 credentials found. Connect a service account or authorize Google Analytics in the browser.',
    )
  }

  const oauthConn = googleStore.getConnection(canonicalDomain, 'ga4')
  if (!oauthConn?.accessToken || !oauthConn?.refreshToken) {
    throw validationError(
      'No GA4 credentials found. Connect a service account or authorize Google Analytics in the browser.',
    )
  }

  if (!oauthConn.propertyId) {
    throw validationError(
      'GA4 property ID not set. List the properties this Google account can read, then select the numeric ID to connect.',
    )
  }

  const accessToken = await refreshOAuthTokenIfNeeded(googleStore, opts, canonicalDomain, {
    ...oauthConn, accessToken: oauthConn.accessToken, refreshToken: oauthConn.refreshToken,
  })
  return { accessToken, propertyId: oauthConn.propertyId }
}

/** The project the credential of `resolveGa4AccessToken` is renewed from. A service account is always the project's own. */
function ga4ReconnectProject(
  db: DatabaseClient, opts: GA4RoutesOptions, project: { id: string; name: string; canonicalDomain: string },
): string | null {
  const saConn = opts.ga4CredentialStore?.getConnection(project.name)
  const ownKey = saConn?.clientEmail && saConn.privateKey && saConn.propertyId
  return ownKey ? project.name : reconnectProject(db, project, opts.googleConnectionStore?.getConnection(project.canonicalDomain, 'ga4'))
}

/**
 * Why a GA4 sync failed. Before credentials resolve: no connection, no selected property, or a
 * rejected token. After: a 404 is a property that is gone.
 */
function ga4SyncFailure(
  err: unknown,
  credentialsResolved: boolean,
  opts: GA4RoutesOptions,
  project: { name: string; canonicalDomain: string },
): ReturnType<typeof classifyOutcomeError> {
  const classified = classifyOutcomeError(err)
  if (credentialsResolved) {
    return err instanceof GA4ApiError && err.status === 404 ? { ...classified, reasonCode: OutcomeReasonCodes.PROPERTY_NOT_FOUND } : classified
  }
  if (!(err instanceof AppError)) return credentialFailure(err)
  const oauth = opts.googleConnectionStore?.getConnection(project.canonicalDomain, 'ga4')
  const serviceAccount = opts.ga4CredentialStore?.getConnection(project.name)
  const unselected = Boolean(oauth?.refreshToken && !oauth.propertyId) || Boolean(serviceAccount?.clientEmail && !serviceAccount.propertyId)
  return { ...classified, reasonCode: unselected ? OutcomeReasonCodes.PROPERTY_NOT_FOUND : OutcomeReasonCodes.NOT_CONNECTED }
}

/**
 * Check that a GA4 connection (service account or OAuth) exists for a project.
 * Throws if no connection is found.
 */
function requireGa4Connection(opts: GA4RoutesOptions, projectName: string, canonicalDomain: string): void {
  const saConn = opts.ga4CredentialStore?.getConnection(projectName)
  const oauthConn = opts.googleConnectionStore?.getConnection(canonicalDomain, 'ga4')
  if (!saConn && !(oauthConn?.accessToken && oauthConn?.propertyId)) {
    throw notConnectedRefusal(validationError, 'No GA4 connection found.', 'ga4', projectName)
  }
}

export async function ga4Routes(app: FastifyInstance, opts: GA4RoutesOptions) {
  // Connect checks against Google. For API clients, a recent pass skips the
  // check for an unchanged connect and a refusal that keeps coming back is
  // replayed with backoff. The CLI and dashboard are always checked again.
  const connectPasses = createVerifyCache<true>()
  const connectRefusals = createRefusalBackoff()

  async function checkGa4Access(key: string, verify: () => Promise<unknown>, toError: (err: unknown) => AppError): Promise<
    { ok: true } | { ok: false; error: AppError; cause: unknown }
  > {
    if (!isInteractiveCaller()) {
      if (connectPasses.get(key)) return { ok: true }
      const replay = connectRefusals.replay(key)
      if (replay) return { ok: false, ...replay }
    }
    try {
      await verify()
      connectPasses.set(key, true)
      connectRefusals.cleared(key)
      return { ok: true }
    } catch (cause) {
      const error = toError(cause)
      // Only a refusal is stable enough to replay; a timeout or a bad key is checked again next time.
      if (isPermissionRefusal(error)) connectRefusals.refused(key, error, cause)
      return { ok: false, error, cause }
    }
  }

  // POST /projects/:name/ga/connect
  // Accepts an optional service account key. When omitted, checks for an existing
  // OAuth token from `canonry google connect <project> --type ga4` and registers the property ID.
  app.post<{
    Params: { name: string }
    Body: { propertyId: string; keyJson?: string }
  }>('/projects/:name/ga/connect', connectionRoute(app, (request) => {
    const body = request.body as { keyJson?: unknown } | undefined
    // A key file connects; without one this picks the property for an OAuth connection.
    return typeof body?.keyJson === 'string' && body.keyJson
      ? { integration: 'ga4', action: 'connect', method: 'service_account' }
      : { integration: 'ga4', action: 'select' }
  }, async (request, _reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)
    const { propertyId, keyJson } = request.body ?? {}

    if (!propertyId || typeof propertyId !== 'string') {
      throw validationError('propertyId is required')
    }

    // --- Service account path ---
    if (keyJson && typeof keyJson === 'string') {
      if (!opts.ga4CredentialStore) {
        throw validationError('GA4 credential storage is not configured for this deployment')
      }

      let parsed: { client_email?: string; private_key?: string }
      try {
        parsed = JSON.parse(keyJson) as { client_email?: string; private_key?: string }
      } catch {
        throw validationError('Invalid JSON in keyJson')
      }

      if (!parsed.client_email || !parsed.private_key) {
        throw validationError('Service account JSON must contain client_email and private_key')
      }
      const clientEmail = parsed.client_email
      const privateKey = parsed.private_key

      const check = await checkGa4Access(
        verifyCacheKey('ga4-service-account', project.id, propertyId, clientEmail, privateKey),
        () => verifyConnection(clientEmail, privateKey, propertyId),
        (err) => ga4ConnectError(err, propertyId, clientEmail, 'Failed to verify GA4 credentials', project.name),
      )
      if (!check.ok) {
        gaLog('error', 'connect.verify-failed', { projectId: project.id, propertyId, error: check.error.message })
        attempt.failed(check.cause)
        throw check.error
      }
      gaLog('info', 'connect.verified.service-account', { projectId: project.id, propertyId })

      const now = new Date().toISOString()
      const existing = opts.ga4CredentialStore.getConnection(project.name)
      if (existing) attempt.update({ action: 'reauth' })
      // A repeat of the stored connection changes nothing: no rewrite, no audit
      // entry. Only rows that did not follow it, because that failed, move now.
      if (existing?.clientEmail === clientEmail && existing.privateKey === privateKey && existing.propertyId === propertyId) {
        app.db.transaction(tx => { moveGaHistory(tx, opts, readGa4Properties(opts, [project])) })
        return { connected: true, propertyId, authMethod: 'service-account', clientEmail }
      }
      // GA rows belong to the property they were read from, so a connect that
      // points the project at another property puts them away.
      const before = readGa4Properties(opts, [project])
      opts.ga4CredentialStore.upsertConnection({
        projectName: project.name,
        propertyId,
        clientEmail,
        privateKey,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
      app.db.transaction((tx) => {
        moveGaHistory(tx, opts, before)
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: 'ga4.connected',
          entityType: 'ga_connection',
          entityId: propertyId,
        })
      })

      return { connected: true, propertyId, authMethod: 'service-account', clientEmail }
    }

    // --- OAuth path: no key provided, use existing OAuth token ---
    requireInstanceAdministrator(request)
    const googleStore = opts.googleConnectionStore
    if (!googleStore || !opts.getGoogleAuthConfig) {
      throw validationError(
        'Google OAuth storage is not configured on this instance. Configure it or connect a GA4 service account.',
      )
    }

    const oauthConn = googleStore.getConnection(project.canonicalDomain, 'ga4')
    if (!oauthConn?.accessToken || !oauthConn?.refreshToken) {
      attempt.failed(undefined, 'NOT_CONNECTED')
      throw validationError(
        'No GA4 OAuth grant found. Authorize Google Analytics in the browser before selecting a property.',
      )
    }

    attempt.update({ method: googleConnectionMethod(oauthConn.googleApp) })

    // Verify the (possibly refreshed) token works for this property
    const beforeGrant = { ...oauthConn }
    const { accessToken: storedAccessToken, refreshToken } = oauthConn
    const check = await checkGa4Access(
      verifyCacheKey('ga4-oauth', project.id, propertyId, refreshToken),
      async () => {
        const accessToken = await refreshOAuthTokenIfNeeded(googleStore, opts, project.canonicalDomain, {
          ...beforeGrant, accessToken: storedAccessToken, refreshToken,
        })
        return verifyConnectionWithToken(accessToken, propertyId)
      },
      (err) => err instanceof AppError ? err : ga4ConnectError(err, propertyId, 'the connected Google account', 'Failed to verify GA4 access', reconnectProject(app.db, project, googleStore.getConnection(project.canonicalDomain, 'ga4'))),
    )
    if (!check.ok) {
      gaLog('error', 'connect.verify-failed.oauth', { projectId: project.id, propertyId, error: check.error.message })
      attempt.failed(check.cause)
      throw check.error
    }
    const currentGrant = googleStore.getConnection(project.canonicalDomain, 'ga4')
    if (!currentGrant
        || currentGrant.grantId !== beforeGrant.grantId
        || currentGrant.refreshToken !== beforeGrant.refreshToken
        || currentGrant.createdAt !== beforeGrant.createdAt
        || currentGrant.createdByProjectId !== beforeGrant.createdByProjectId
        || currentGrant.googleApp !== beforeGrant.googleApp
        || currentGrant.propertyId !== beforeGrant.propertyId) {
      throw changedGa4Connection()
    }
    gaLog('info', 'connect.verified.oauth', { projectId: project.id, propertyId })
    // Same rule as the service-account path, for every project on this domain:
    // they all resolve through this record, and a service-account connection
    // still wins over it, so a project's rows move only when its property changed.
    const before = readGa4Properties(opts, projectsSharingGoogleConnection(app.db, project.canonicalDomain))
    // Selecting the property already selected changes nothing: no rewrite, no audit entry.
    if (oauthConn.propertyId === propertyId) {
      app.db.transaction(tx => { moveGaHistory(tx, opts, before) })
      return { connected: true, propertyId, authMethod: 'oauth' }
    }

    // Store the property ID on the OAuth connection record.
    googleStore.updateConnection(project.canonicalDomain, 'ga4', {
      propertyId,
      updatedAt: new Date().toISOString(),
    })
    app.db.transaction((tx) => {
      moveGaHistory(tx, opts, before)
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'ga4.connected',
        entityType: 'ga_connection',
        entityId: propertyId,
      })
    })

    return { connected: true, propertyId, authMethod: 'oauth' }
  }))

  // DELETE /projects/:name/ga/disconnect
  app.delete<{ Params: { name: string } }>('/projects/:name/ga/disconnect', connectionRoute(app, () => ({ integration: 'ga4', action: 'disconnect' }), async (request, reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)

    const saConn = opts.ga4CredentialStore?.getConnection(project.name)
    const signIn = opts.googleConnectionStore?.getConnection(project.canonicalDomain, 'ga4')

    const outcome = ga4DisconnectOutcome(
      !!saConn,
      !!signIn,
      madeByAnotherProject(app.db, project, signIn),
      isInstanceAdministrator(request),
      ownsConnectionAlone(app.db, project, signIn),
    )
    if (outcome === 'not-connected') {
      attempt.failed(undefined, 'NOT_CONNECTED')
      throw notFound('GA4 connection', project.name)
    }
    if (outcome === 'owned-elsewhere') throw googleConnectionOwnedElsewhere('ga4')
    if (outcome === 'administrator-only') requireInstanceAdministrator(request)
    const oauthConn = outcome === 'everything' ? signIn : undefined

    const propertyId = saConn?.propertyId ?? oauthConn?.propertyId ?? null
    // The other projects on this domain lose the OAuth connection too, unless it stays.
    const sharing = projectsSharingGoogleConnection(app.db, project.canonicalDomain)
    const before = readGa4Properties(opts, oauthConn ? sharing : [project])
    opts.ga4CredentialStore?.deleteConnection(project.name)
    if (oauthConn) opts.googleConnectionStore?.deleteConnection(project.canonicalDomain, 'ga4')
    // A new sign-in on this domain goes with the saved one. Without a saved one, it can be another project's.
    if (outcome === 'everything' && (oauthConn || sharing.length === 1)) {
      opts.onGaOAuthDisconnected?.(project.canonicalDomain)
    }

    app.db.transaction((tx) => {
      // Every GA read now shows the project as never synced, or the property of a sign-in
      // that stays. The history of the one it leaves returns with that property.
      moveGaHistory(tx, opts, before)
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'ga4.disconnected',
        entityType: 'ga_connection',
        entityId: propertyId,
      })
    })

    return reply.status(204).send()
  }))

  // GET /projects/:name/ga/status
  // GET /projects/:name/ga/properties
  //
  // Deliberately does NOT go through resolveGa4AccessToken: that helper
  // requires a propertyId to already be set, which is the exact thing this
  // route exists to discover. Requiring it here would make the numeric id
  // unobtainable from canonry and force the operator into the GA4 UI.
  app.get<{ Params: { name: string } }>('/projects/:name/ga/properties', { config: { paidRead: true } }, async (request) => {
    // The Admin API answers for the OAuth PRINCIPAL, not for this project, so
    // the response names every GA account and property the operator can see —
    // other clients included. A key narrowed to one project must not read it.
    requireGooglePropertyDiscovery(request)

    const project = resolveProject(app.db, request.params.name)

    const googleStore = opts.googleConnectionStore
    if (!googleStore || !opts.getGoogleAuthConfig) {
      throw googleOAuthNotConfigured('ga4')
    }

    const oauthConn = googleStore.getConnection(project.canonicalDomain, 'ga4')
    if (!oauthConn?.accessToken || !oauthConn?.refreshToken) {
      throw validationError(
        'No GA4 OAuth connection for this project. Authorize Google Analytics in the browser to list properties. ' +
        'Service-account connections already specify a property ID.',
      )
    }

    try {
      const accessToken = await refreshOAuthTokenIfNeeded(googleStore, opts, project.canonicalDomain, {
        ...oauthConn, accessToken: oauthConn.accessToken, refreshToken: oauthConn.refreshToken,
      })

      return { properties: await listProperties(accessToken) }
    } catch (err) {
      const context = 'Failed to list GA4 properties'
      const reconnectFrom = reconnectProject(app.db, project, googleStore.getConnection(project.canonicalDomain, 'ga4'))
      throw ga4RepairError(err, context, reconnectFrom, forbidden) ?? ga4ErrorToAppError(err, context, reconnectFrom)
    }
  })

  app.get<{ Params: { name: string } }>('/projects/:name/ga/status', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)

    const saConn = opts.ga4CredentialStore?.getConnection(project.name)
    const oauthConn = opts.googleConnectionStore?.getConnection(project.canonicalDomain, 'ga4')

    const connected = !!(saConn || (oauthConn?.accessToken && oauthConn?.propertyId))
    if (!connected) {
      return { connected: false, propertyId: null, clientEmail: null, authMethod: null, lastSyncedAt: null }
    }

    const latestSync = app.db
      .select({ syncedAt: gaTrafficSummaries.syncedAt })
      .from(gaTrafficSummaries)
      .where(eq(gaTrafficSummaries.projectId, project.id))
      .orderBy(desc(gaTrafficSummaries.syncedAt))
      .limit(1)
      .get()

    return {
      connected: true,
      propertyId: saConn?.propertyId ?? oauthConn?.propertyId ?? null,
      clientEmail: saConn?.clientEmail ?? null,
      authMethod: saConn ? 'service-account' : 'oauth',
      lastSyncedAt: latestSync?.syncedAt ?? null,
      createdAt: saConn?.createdAt ?? oauthConn?.createdAt ?? null,
      updatedAt: saConn?.updatedAt ?? oauthConn?.updatedAt ?? null,
    }
  })

  // POST /projects/:name/ga/sync
  // The `only` field opts out of AI or social channel breakdowns. The
  // traffic snapshots and aggregate summary are always refreshed regardless
  // — they're the denominator for every share metric in the dashboard, so
  // letting them go stale would make `socialSharePct` etc. compare social
  // sessions in the requested window with a total from a different (older)
  // window. See `share denominator` discussion below.
  //
  // Valid `only` values: "traffic" (foundation only), "ai" (foundation + AI),
  // "social" (foundation + social), "search-landing" (foundation + the GA4
  // Search Console landing-page snapshot). Omit for the full set.
  app.post<{
    Params: { name: string }
    Body: { days?: number; only?: string }
  }>('/projects/:name/ga/sync', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)

    // Bound the detail window to [1, GA4_MAX_SYNC_DAYS] with the report helper
    // so the response reports the effective window.
    // `requestedDays` and `clamped` preserve the caller's request and explain
    // when the supported bounds changed it.
    const { requestedDays, effectiveDays: days, clamped } = resolveGa4SyncDays(request.body?.days)
    const only = request.body?.only

    if (only !== undefined && !gaSyncOnlySchema.safeParse(only).success) {
      throw validationError(`Invalid "only" value "${only}". Must be one of: ${gaSyncOnlySchema.options.join(', ')}`)
    }

    const outcome = startRouteOutcome(app, FeatureNames.ga4, 'sync')
    const serviceAccount = opts.ga4CredentialStore?.getConnection(project.name)
    const oauth = opts.googleConnectionStore?.getConnection(project.canonicalDomain, 'ga4')
    if (!serviceAccount && !oauth) {
      const auth = opts.ga4CredentialStore ? undefined : opts.getGoogleAuthConfig?.()
      if (opts.ga4CredentialStore || (opts.googleConnectionStore && auth?.clientId && auth.clientSecret)) {
        const error = notConnectedRefusal(integrationNotConnected, 'No GA4 connection found.', 'ga4', project.name)
        outcome.report({ status: OutcomeStatuses.failed, ...classifyOutcomeError(error) })
        throw error
      }
    }

    // Foundation (traffic snapshots + aggregate summary) always syncs — share
    // metrics depend on a denominator that covers the same window as the
    // social/AI numerators. The `only` flag controls which channel
    // breakdowns are also refreshed.
    const syncTraffic = true
    const syncSummary = true
    const syncAi = !only || only === 'ai'
    const syncSocial = !only || only === 'social'
    const syncSearchLanding = !only || only === 'search-landing'

    // Set once the property's key events are read, after the token resolves.
    let leadDays: number = GA4_MAX_SYNC_DAYS
    let leadEventNames: string[] = []
    let keyEventRead: KeyEventRead = { status: 'disabled', names: [] }

    const startedAt = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['ga-sync'],
      status: RunStatuses.running,
      trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['ga-sync']),
      startedAt,
      createdAt: startedAt,
    }).run()

    const identity = and(eq(runs.id, runId), eq(runs.projectId, project.id), eq(runs.kind, RunKinds['ga-sync']))
    const running = and(identity, eq(runs.status, RunStatuses.running))
    const stopped = () => runCancelled(runId, 'The GA4 sync was cancelled. Data it saved before then stays saved.', { reason: 'cancelled' })
    let credentialsResolved = false
    // The first measurement component that failed outright; the sync still completes.
    let componentFailure: { error: unknown } | undefined
    try {
      const { accessToken, propertyId } = await resolveGa4AccessToken(opts, project.name, project.canonicalDomain)
      credentialsResolved = true
      const assertCurrent = () => {
        if (!app.db.select({ id: runs.id }).from(runs).where(running).get()) throw stopped()
        if (resolveCurrentGa4PropertyId(opts, project.name, project.canonicalDomain) !== propertyId) {
          throw validationError('GA4 property changed during sync; retry against the current connection')
        }
      }
      assertCurrent()

      // A connection changed outside these routes, or by a request that then
      // failed, moved nothing. Another property's rows go before this one's
      // arrive, and what was kept for this one comes back.
      app.db.transaction(tx => { moveGaHistory(tx, opts, [{ project, propertyId: null }]) })

      const measurementState = app.db.select().from(gaMeasurementSyncStates)
        .where(eq(gaMeasurementSyncStates.projectId, project.id)).get()
      // `days` is already bounded, so an incremental refresh reuses it directly;
      // a first-ever measurement sync backfills the full supported window.
      const acquisitionDays = measurementState?.acquisitionSyncedAt != null ? days : GA4_MAX_SYNC_DAYS

      // Count the configured lead events plus the property's own key events.
      // A failed read keeps the last good list and never fails the sync.
      if (countsKeyEvents(project.measurement)) {
        try {
          keyEventRead = { status: 'read', names: await fetchKeyEventNames(accessToken, propertyId) }
        } catch (error) {
          keyEventRead = { status: 'error', names: measurementState?.keyEventNames ?? [], error: describeError(error) }
        }
        app.db.transaction(() => {
          assertCurrent()
          persistKeyEventRead(app.db, project.id, keyEventRead, new Date().toISOString())
        })
      }
      leadEventNames = countedLeadEventNames(project.measurement.leadEventNames, keyEventRead.names)
      // A changed event set refreshes the whole GA4 window, so every stored
      // day counts the same events. An unknown previous set counts as changed.
      const previousLeadEvents = measurementState?.leadEventNames ?? null
      const leadEventsChanged = previousLeadEvents === null || !sameEventNames(previousLeadEvents, leadEventNames)
      leadDays = measurementState?.leadSyncedAt != null && !leadEventsChanged ? days : GA4_MAX_SYNC_DAYS

      let rows: Awaited<ReturnType<typeof fetchTrafficByLandingPage>> = []
      let aiReferrals: Awaited<ReturnType<typeof fetchAiReferrals>> = []
      let socialReferrals: Awaited<ReturnType<typeof fetchSocialReferrals>> = []

      // Non-additive totals stay native GA4 full-window reports. Detail rows
      // reuse successful coverage independently for each component.
      const WINDOW_KEYS = GA_OVERVIEW_WINDOWS
      const windowsRequestedAt = new Date()
      const [summary, windowSummaryResults, windowMetricResults] = await Promise.all([
        fetchAggregateSummary(accessToken, propertyId, days),
        Promise.allSettled(WINDOW_KEYS.map(w => fetchWindowSummary(accessToken, propertyId, w))),
        Promise.allSettled(WINDOW_KEYS.map(w => fetchWindowMetrics(accessToken, propertyId, w))),
      ])
      assertCurrent()
      // A window GA4 did not answer keeps its earlier totals; see settleGaWindows.
      const { read: windowSummaries, failed: failedSummaryWindows } = settleGaWindows(WINDOW_KEYS, windowSummaryResults)
      const { read: windowMetrics, failed: failedMetricWindows } = settleGaWindows(WINDOW_KEYS, windowMetricResults)
      // The window reports are the only ones that name the property's reporting
      // zone, and every calendar day below is read in it. With none answered
      // there is no zone to read days in, so the sync fails as it did before.
      const zoneReport = windowMetrics[0]
      if (!zoneReport) {
        const firstError = failedMetricWindows[0]!.error
        throw firstError instanceof Error ? firstError : new Error(describeError(firstError))
      }
      const reportTimeZone = zoneReport.timeZone
      const failedWindows = [...failedMetricWindows, ...failedSummaryWindows]
      for (const failure of failedWindows) {
        componentFailure ??= { error: failure.error }
        gaLog('warn', 'window.kept', {
          projectId: project.id,
          runId,
          window: failure.window,
          report: failedMetricWindows.includes(failure) ? 'totals' : 'summary',
          error: describeError(failure.error),
        })
      }
      const keptWindows = keptGaWindows(WINDOW_KEYS, failedWindows)
      const requested = { startDate: summary.periodStart, endDate: summary.periodEnd }
      const definition = JSON.stringify([GA_PAGED_DEFINITION, reportTimeZone ?? 'UTC'])
      const planInput = { projectId: project.id, propertyId, requested, definition }
      const trafficPlan = planGaSyncCoverage(app.db, { ...planInput, component: 'traffic' }, startedAt)
      const aiPlan = planGaSyncCoverage(app.db, { ...planInput, component: 'ai' }, startedAt)
      const socialPlan = planGaSyncCoverage(app.db, { ...planInput, component: 'social' }, startedAt)
      // The daily rows span the longest window and the period before it. When
      // that window's report failed, its ranges are the ones it would have read.
      const longestWindowKey = WINDOW_KEYS.at(-1)!
      const longestWindow = windowMetrics.find(metric => metric.windowKey === longestWindowKey)
        ?? gaOverviewComparisonRanges(longestWindowKey, windowsRequestedAt, reportTimeZone ?? 'UTC')
      const dailyPlan = planGaSyncCoverage(app.db, {
        ...planInput, component: 'daily', definition: JSON.stringify(['v1', reportTimeZone ?? 'UTC']),
        requested: { startDate: longestWindow.previous.startDate, endDate: shiftIsoCalendarDate(longestWindow.current.endDate, 1) },
      }, startedAt)
      const acquisitionPlan = planGaSyncCoverage(app.db, {
        ...planInput, component: 'acquisition',
        requested: { startDate: shiftIsoCalendarDate(requested.endDate, -acquisitionDays), endDate: requested.endDate },
      }, startedAt)
      const leadPlan = planGaSyncCoverage(app.db, {
        ...planInput, component: 'leads', definition: JSON.stringify([definition, ...leadEventNames]),
        requested: { startDate: shiftIsoCalendarDate(requested.endDate, -leadDays), endDate: requested.endDate },
      }, startedAt)
      const searchRequestedAt = new Date()
      const searchTimeZone = reportTimeZone ?? null
      const searchWindows = syncSearchLanding
        ? searchLandingWindowsToFetch(app.db, project.id, propertyId, searchTimeZone, searchRequestedAt.toISOString())
        : []
      // A component can fetch several disjoint ranges across separate awaits.
      function fetchCurrentRanges<T>(plan: GaSyncCoveragePlan, read: (range: GA4DateRange) => Promise<T>) {
        return fetchGaSyncRanges(plan, range => {
          assertCurrent()
          return read(range)
        })
      }
      const readTraffic = (range: GA4DateRange) => fetchTrafficByLandingPage(accessToken, propertyId, days, range)
      const readAi = (range: GA4DateRange) => fetchAiReferrals(accessToken, propertyId, days, range)
      const readSocial = (range: GA4DateRange) => fetchSocialReferrals(accessToken, propertyId, days, range)
      const readAcquisition = (range: GA4DateRange) => fetchAcquisitionByChannel(accessToken, propertyId, acquisitionDays, { dateRange: range })
      const readLeads = (range: GA4DateRange) => fetchLeadEvents(accessToken, propertyId, leadEventNames, leadDays, range)
      const measurementFetch = Promise.allSettled([
        fetchCurrentRanges(acquisitionPlan, readAcquisition),
        leadEventNames.length > 0
          ? fetchCurrentRanges(leadPlan, readLeads)
          : Promise.resolve(null),
        syncSearchLanding
          ? searchWindows.length > 0
            ? fetchSearchLandingPages(accessToken, propertyId, {
              windows: searchWindows, now: searchRequestedAt, timeZone: searchTimeZone ?? undefined,
            })
            : Promise.resolve({ status: 'ready' as const, windows: [] })
          : Promise.resolve(null),
      ])
      const [dailyReports, trafficReports, aiReports, socialReports] = await Promise.all([
        fetchCurrentRanges(dailyPlan, range => fetchDailyTotals(accessToken, propertyId, undefined, { dateRange: range })),
        fetchCurrentRanges(trafficPlan, readTraffic),
        syncAi ? fetchCurrentRanges(aiPlan, readAi) : Promise.resolve([]),
        syncSocial ? fetchCurrentRanges(socialPlan, readSocial) : Promise.resolve([]),
      ])
      rows = trafficReports.flatMap(result => result.report)
      aiReferrals = aiReports.flatMap(result => result.report)
      socialReferrals = socialReports.flatMap(result => result.report)
      const dailyTotals = { rows: dailyReports.flatMap(result => result.report.rows) }

      const now = new Date().toISOString()

      // Clear old data for this project in the synced date range, then insert fresh
      // Wrapped in a transaction to ensure atomicity — a crash mid-insert won't lose data
      app.db.transaction((tx) => {
        assertCurrent()
        const rowsOf = { projectId: project.id, runId, syncedAt: now }
        if (syncTraffic) {
          for (const { range, report } of trafficReports) replaceTrafficRows(tx, rowsOf, range, report)
        }

        // Deduplicated per-day totals. Written on every sync (not gated on
        // `syncTraffic`) because they are the honest denominator for the daily
        // series regardless of which breakdowns were refreshed. Delete-range
        // then insert keeps the unique (project, date) index clean when a
        // re-sync covers days that already have a row.
        for (const { report } of dailyReports) {
          tx.delete(gaDailyTotals)
            .where(
              and(
                eq(gaDailyTotals.projectId, project.id),
                sql`${gaDailyTotals.date} >= ${report.startDate}`,
                sql`${gaDailyTotals.date} <= ${report.endDate}`,
              ),
            )
            .run()
        }

        for (const row of dailyTotals.rows) {
          tx.insert(gaDailyTotals).values({
            id: crypto.randomUUID(),
            projectId: project.id,
            date: row.date,
            sessions: row.sessions,
            users: row.users,
            // Stored as given, nulls included: an absent reading is not a 0%
            // engagement day. Keep GA4's reported user counts independent:
            // `users - newUsers` does not reconstruct returning users.
            engagementRate: row.engagementRate,
            newUsers: row.newUsers,
            activeUsers: row.activeUsers,
            organicSessions: row.organicSessions,
            views: row.views,
            eventCount: row.eventCount,
            keyEvents: row.keyEvents,
            engagementSeconds: row.engagementSeconds,
            bounceRate: row.bounceRate,
            syncedAt: now,
            syncRunId: runId,
            createdAt: now,
          }).run()
        }

        // GA4's totals per overview window, both periods replaced together, so
        // a window never mixes two syncs. A window GA4 did not answer keeps
        // the rows an earlier sync stored, with the dates they cover.
        if (windowMetrics.length > 0) {
          tx.delete(gaWindowMetrics)
            .where(and(
              eq(gaWindowMetrics.projectId, project.id),
              inArray(gaWindowMetrics.windowKey, windowMetrics.map(metric => metric.windowKey)),
            ))
            .run()
        }
        for (const windowMetric of windowMetrics) {
          for (const [period, totals] of [
            [GaOverviewPeriods.current, windowMetric.current],
            [GaOverviewPeriods.previous, windowMetric.previous],
          ] as const) {
            tx.insert(gaWindowMetrics).values({
              id: crypto.randomUUID(),
              projectId: project.id,
              windowKey: windowMetric.windowKey,
              period,
              startDate: totals.startDate,
              endDate: totals.endDate,
              activeUsers: totals.activeUsers,
              newUsers: totals.newUsers,
              totalUsers: totals.totalUsers,
              sessions: totals.sessions,
              organicSessions: totals.organicSessions,
              views: totals.views,
              eventCount: totals.eventCount,
              keyEvents: totals.keyEvents,
              engagementRate: totals.engagementRate,
              bounceRate: totals.bounceRate,
              engagementSeconds: totals.engagementSeconds,
              syncedAt: now,
              syncRunId: runId,
            }).run()
          }
        }

        if (syncAi) {
          for (const { range, report } of aiReports) replaceAiReferralRows(tx, rowsOf, range, report)
        }

        if (syncSocial) {
          for (const { range, report } of socialReports) replaceSocialReferralRows(tx, rowsOf, range, report)
        }

        if (syncSummary) {
          // Replace aggregate summary for this project — always one row per project.
          tx.delete(gaTrafficSummaries)
            .where(eq(gaTrafficSummaries.projectId, project.id))
            .run()

          tx.insert(gaTrafficSummaries).values({
            id: crypto.randomUUID(),
            projectId: project.id,
            periodStart: summary.periodStart,
            periodEnd: summary.periodEnd,
            totalSessions: summary.totalSessions,
            totalOrganicSessions: summary.totalOrganicSessions,
            totalUsers: summary.totalUsers,
            syncedAt: now,
            syncRunId: runId,
          }).run()

          // Replace windowed summaries — one row per (project, windowKey).
          // Drives the deduplicated totalUsers headline when a window filter
          // is active in /ga/traffic. A window GA4 did not answer keeps its
          // earlier row, which carries its own period.
          if (windowSummaries.length > 0) {
            tx.delete(gaTrafficWindowSummaries)
              .where(and(
                eq(gaTrafficWindowSummaries.projectId, project.id),
                inArray(gaTrafficWindowSummaries.windowKey, windowSummaries.map(ws => ws.windowKey)),
              ))
              .run()
          }
          for (const ws of windowSummaries) {
            tx.insert(gaTrafficWindowSummaries).values({
              id: crypto.randomUUID(),
              projectId: project.id,
              windowKey: ws.windowKey,
              periodStart: ws.periodStart,
              periodEnd: ws.periodEnd,
              totalSessions: ws.totalSessions,
              totalOrganicSessions: ws.totalOrganicSessions,
              totalDirectSessions: ws.totalDirectSessions,
              totalUsers: ws.totalUsers,
              syncedAt: now,
              syncRunId: runId,
            }).run()
          }
        }
        saveGaSyncCoverage(tx, trafficPlan, trafficReports.map(result => result.range), now, runId)
        saveGaSyncCoverage(tx, dailyPlan, dailyReports.map(result => result.report), now, runId)
        if (syncAi) saveGaSyncCoverage(tx, aiPlan, aiReports.map(result => result.range), now, runId)
        if (syncSocial) saveGaSyncCoverage(tx, socialPlan, socialReports.map(result => result.range), now, runId)
      })

      const [acquisitionSettled, leadsSettled, searchLandingSettled] = await measurementFetch
      const measurementNow = new Date().toISOString()

      const recordMeasurementFailure = (
        component: 'acquisition' | 'leads',
        reason: unknown,
      ) => {
        componentFailure ??= { error: reason }
        const message = describeError(reason)
        gaLog('warn', 'measurement.component-failed', {
          projectId: project.id,
          runId,
          component,
          error: message,
        })
        try {
          persistMeasurementError(app.db, project.id, component, message, measurementNow)
        } catch (stateError) {
          gaLog('error', 'measurement.state-write-failed', {
            projectId: project.id,
            runId,
            component,
            error: describeError(stateError),
          })
        }
        return { status: 'error' as const, days: component === 'acquisition' ? acquisitionDays : leadDays, rowCount: 0, error: message }
      }

      const saveAcquisition = () => {
        if (acquisitionSettled.status === 'rejected') {
          return recordMeasurementFailure('acquisition', acquisitionSettled.reason)
        }
        try {
          app.db.transaction(tx => {
            for (const { report } of acquisitionSettled.value) {
              persistAcquisitionMeasurement(tx, {
                projectId: project.id, runId, syncedAt: measurementNow, report,
              })
            }
            saveGaSyncCoverage(tx, acquisitionPlan, acquisitionSettled.value.map(result => result.report), measurementNow, runId)
          })
          return {
            status: 'ready' as const,
            days: acquisitionDays,
            rowCount: acquisitionSettled.value.reduce((sum, result) => sum + result.report.rows.length, 0),
          }
        } catch (error) {
          return recordMeasurementFailure('acquisition', error)
        }
      }

      const saveLead = () => {
        if (leadsSettled.status === 'rejected') {
          return recordMeasurementFailure('leads', leadsSettled.reason)
        }
        if (leadsSettled.value === null) {
          resetLeadMeasurement(app.db, project.id, measurementNow)
          return { status: 'not-configured' as const, days: 0, rowCount: 0 }
        }
        try {
          app.db.transaction(tx => {
            for (const { report } of leadsSettled.value!) {
              persistLeadMeasurement(tx, {
                projectId: project.id, runId, syncedAt: measurementNow, report,
                eventNames: leadEventNames,
              })
            }
            saveGaSyncCoverage(tx, leadPlan, leadsSettled.value!.map(result => result.report), measurementNow, runId)
          })
          return {
            status: 'ready' as const,
            days: leadDays,
            rowCount: leadsSettled.value.reduce((sum, result) => sum + result.report.rows.length, 0),
            attributionScope: leadsSettled.value.at(-1)!.report.attributionScope,
            eventNames: leadEventNames,
            keyEvents: keyEventRead,
          }
        } catch (error) {
          return recordMeasurementFailure('leads', error)
        }
      }

      // A failed or unavailable attempt records its state and KEEPS the last
      // good snapshot of this property (one stored for another property is
      // dropped). The `unavailable` branch (a property without a Search
      // Console link) has not been captured live; see fetchSearchLandingPages.
      const recordSearchLandingFailure = (
        status: 'unavailable' | 'error',
        reason: unknown,
      ): GaSearchLandingSyncResult => {
        if (status === 'error') componentFailure ??= { error: reason }
        const message = describeError(reason)
        gaLog('warn', 'search-landing.component-failed', {
          projectId: project.id,
          runId,
          status,
          error: message,
        })
        try {
          persistSearchLandingFailure(app.db, project.id, propertyId, status, message, measurementNow)
        } catch (stateError) {
          gaLog('error', 'search-landing.state-write-failed', {
            projectId: project.id,
            runId,
            error: describeError(stateError),
          })
        }
        return { status, windows: [], rowCount: 0, error: message }
      }

      const saveSearchLanding = (): GaSearchLandingSyncResult | undefined => {
        if (searchLandingSettled.status === 'rejected') {
          return recordSearchLandingFailure('error', searchLandingSettled.reason)
        }
        const report = searchLandingSettled.value
        if (report === null) return undefined
        if (report.status === 'unavailable') {
          return recordSearchLandingFailure('unavailable', report.reason)
        }
        try {
          return persistSearchLandingSnapshot(app.db, {
            projectId: project.id,
            propertyId,
            runId,
            syncedAt: measurementNow,
            windows: report.windows,
            reuse: {
              windows: GA_SEARCH_LANDING_WINDOWS.filter(window => !searchWindows.includes(window)),
              timeZone: searchTimeZone,
              requestedAt: searchRequestedAt.toISOString(),
            },
          })
        } catch (error) {
          return recordSearchLandingFailure('error', error)
        }
      }

      const { acquisitionResult, leadResult, searchLandingResult } = app.db.transaction(() => {
        assertCurrent()
        return { acquisitionResult: saveAcquisition(), leadResult: saveLead(), searchLandingResult: saveSearchLanding() }
      })

      // Only reports whose own days this sync just read.
      const ifSynced = <T>(
        synced: boolean,
        plan: GaSyncCoveragePlan,
        read: (range: GA4DateRange) => Promise<T>,
        store: (tx: GaTransaction, rowsOf: GaRowsOf, range: GA4DateRange, report: T) => void,
      ): GaMissedReport[] => synced ? [{
        plan,
        read: async range => {
          const report = await read(range)
          return (tx, syncedAt) => { store(tx, { projectId: project.id, runId, syncedAt }, range, report) }
        },
      }] : []
      // Lead rates divide lead events by channel sessions, so after either report fails neither catches up.
      const channelsSynced = acquisitionResult.status === 'ready' && leadResult.status !== 'error'
      const missed = await readMissedGaDays(app.db, [
        ...ifSynced(syncTraffic, trafficPlan, readTraffic, replaceTrafficRows),
        ...ifSynced(syncAi, aiPlan, readAi, replaceAiReferralRows),
        ...ifSynced(syncSocial, socialPlan, readSocial, replaceSocialReferralRows),
        ...ifSynced(channelsSynced, acquisitionPlan, readAcquisition,
          (tx, rowsOf, _range, report) => { persistAcquisitionMeasurement(tx, { ...rowsOf, report }) }),
        ...ifSynced(channelsSynced && leadResult.status === 'ready', leadPlan, readLeads,
          (tx, rowsOf, _range, report) => { persistLeadMeasurement(tx, { ...rowsOf, report, eventNames: leadEventNames }) }),
      ], runId, assertCurrent)
      const missedDays = missed && { startDate: missed.startDate, endDate: missed.endDate, error: describeError(missed.error) }
      if (missed) {
        componentFailure ??= { error: missed.error }
        gaLog('warn', 'missed-days.failed', { projectId: project.id, runId, ...missedDays })
      }

      const completed = app.db.update(runs).set({ status: RunStatuses.completed, finishedAt: new Date().toISOString() })
        .where(running).run()
      if (!completed.changes) throw stopped()

      // List every component that was actually written this run. Foundation
      // (traffic + summary) always syncs, so it always appears when `only`
      // is set; the requested channel breakdown is appended. The Search
      // Console snapshot fails soft, so it is listed only when it was stored;
      // `measurement.searchLandingPages` carries a failed or refused attempt.
      const syncedComponents = only
        ? [
            ...(syncTraffic ? ['traffic'] : []),
            ...(syncSummary ? ['summary'] : []),
            ...(syncAi ? ['ai'] : []),
            ...(syncSocial ? ['social'] : []),
            ...(searchLandingResult?.status === 'ready' && searchLandingResult.windows.length > 0 ? ['search-landing'] : []),
          ]
        : undefined

      gaLog('info', 'sync.complete', {
        projectId: project.id,
        runId,
        rowCount: rows.length,
        aiReferralCount: aiReferrals.length,
        socialReferralCount: socialReferrals.length,
        days,
        ...(clamped ? { requestedDays, clamped } : {}),
        totalUsers: summary.totalUsers,
        ...(only ? { only } : {}),
        ...(keptWindows.length > 0 ? { keptWindows: keptWindows.map(kept => kept.window) } : {}),
      })
      const counts = { rows: rows.length + dailyTotals.rows.length + aiReferrals.length + socialReferrals.length }
      if (componentFailure) {
        outcome.report({ status: OutcomeStatuses.partial, ...classifyOutcomeError(componentFailure.error), counts })
      } else if (rows.length === 0 && dailyTotals.rows.length === 0) {
        outcome.report({ status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA, counts })
      } else {
        outcome.report({ status: OutcomeStatuses.succeeded, counts })
      }

      return {
        synced: true,
        rowCount: rows.length,
        aiReferralCount: aiReferrals.length,
        socialReferralCount: socialReferrals.length,
        days,
        requestedDays,
        clamped,
        syncedAt: now,
        measurement: {
          acquisition: acquisitionResult,
          leads: leadResult,
          ...(searchLandingResult ? { searchLandingPages: searchLandingResult } : {}),
        },
        ...(keptWindows.length > 0 ? { keptWindows } : {}),
        ...(missedDays ? { missedDays } : {}),
        ...(syncedComponents ? { syncedComponents } : {}),
      }
    } catch (e) {
      const reconnectFrom = ga4ReconnectProject(app.db, opts, project)
      const msg = describeGoogleFailure(e, 'ga4', reconnectFrom)
      const saved = app.db.update(runs)
        .set({ status: RunStatuses.failed, error: msg, finishedAt: new Date().toISOString() })
        .where(running)
        .run().changes === 1
      if (!saved && app.db.select({ status: runs.status }).from(runs).where(identity).get()?.status === RunStatuses.cancelled) {
        outcome.report({ status: OutcomeStatuses.cancelled, reasonCode: OutcomeReasonCodes.CANCELLED_BY_USER })
        throw stopped()
      }
      gaLog('error', 'sync.fetch-failed', { projectId: project.id, runId, error: msg })
      outcome.report({ status: OutcomeStatuses.failed, ...ga4SyncFailure(e, credentialsResolved, opts, project) })
      const answer = ga4SyncError(e, reconnectFrom)
      if (answer) throw new AppError(answer.code, answer.message, answer.statusCode, { ...answer.details, runId })
      if (!saved) throw e
      const error = asRecord(e)
      const httpStatus = error?.statusCode ?? error?.status ?? 500
      if (typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500) throw e
      // Match the global handler's safe unexpected-error response; only the
      // persisted run identity crosses this boundary, never provider detail.
      app.log.error(e)
      throw internalError('An unexpected error occurred', { runId })
    }
  })

  // GET /projects/:name/ga/traffic
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string; days?: string; window?: string; startDate?: string; endDate?: string }
  }>('/projects/:name/ga/traffic', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const limit = Math.max(1, Math.min(parseDecimalInteger(request.query.limit) || 50, 500))
    const range = resolveDateRange(request.query, WINDOW_SETS.gaTraffic)

    // When filtering by window, prefer the per-window summary row populated by
    // /ga/sync — it carries deduplicated totalUsers (no landing-page dimension).
    // Summing gaTrafficSnapshots.users here would double-count users who land
    // on multiple pages (one row per landing page). Falls back to the
    // snapshot SUM for backwards compatibility (projects that haven't synced
    // since the windowed-summary table was introduced).
    //
    // A precomputed row answers exactly one rolling window, so it can only be
    // used when the range IS that window. An explicit calendar range (or a
    // window paired with an endDate) has no precomputed row and must be summed.
    const windowSummaryRow = range.startDate && !range.explicitDates
      ? app.db
          .select({
            periodStart: gaTrafficWindowSummaries.periodStart,
            periodEnd: gaTrafficWindowSummaries.periodEnd,
            totalSessions: gaTrafficWindowSummaries.totalSessions,
            totalOrganicSessions: gaTrafficWindowSummaries.totalOrganicSessions,
            totalDirectSessions: gaTrafficWindowSummaries.totalDirectSessions,
            totalUsers: gaTrafficWindowSummaries.totalUsers,
          })
          .from(gaTrafficWindowSummaries)
          .where(
            and(
              eq(gaTrafficWindowSummaries.projectId, project.id),
              eq(gaTrafficWindowSummaries.windowKey, range.window),
            ),
          )
          .get()
      : null

    const projectSummaryRow = range.window === 'all' && !range.explicitDates
      ? app.db
          .select({
            periodStart: gaTrafficSummaries.periodStart,
            periodEnd: gaTrafficSummaries.periodEnd,
            totalSessions: gaTrafficSummaries.totalSessions,
            totalOrganicSessions: gaTrafficSummaries.totalOrganicSessions,
            totalUsers: gaTrafficSummaries.totalUsers,
          })
          .from(gaTrafficSummaries)
          .where(eq(gaTrafficSummaries.projectId, project.id))
          .get()
      : null

    const retainedBounds = projectSummaryRow ? [
      app.db
        .select({ min: sql<string | null>`MIN(${gaTrafficSnapshots.date})`, max: sql<string | null>`MAX(${gaTrafficSnapshots.date})` })
        .from(gaTrafficSnapshots)
        .where(eq(gaTrafficSnapshots.projectId, project.id))
        .get(),
      app.db
        .select({ min: sql<string | null>`MIN(${gaAiReferrals.date})`, max: sql<string | null>`MAX(${gaAiReferrals.date})` })
        .from(gaAiReferrals)
        .where(eq(gaAiReferrals.projectId, project.id))
        .get(),
      app.db
        .select({ min: sql<string | null>`MIN(${gaSocialReferrals.date})`, max: sql<string | null>`MAX(${gaSocialReferrals.date})` })
        .from(gaSocialReferrals)
        .where(eq(gaSocialReferrals.projectId, project.id))
        .get(),
    ] : []
    const retainedDates = retainedBounds.flatMap(bound => [bound?.min, bound?.max]).filter((date): date is string => Boolean(date))
    const projectSummaryCoversAll = Boolean(
      projectSummaryRow?.periodStart
      && projectSummaryRow.periodEnd
      && retainedDates.every(date => date >= projectSummaryRow.periodStart && date <= projectSummaryRow.periodEnd),
    )

    // THE window. Every figure in this response is measured over exactly these
    // dates, and `windowStart` / `windowEnd` / `windowDays` report them.
    //
    // A precomputed summary supplies the denominator (`totalSessions`) and the
    // deduplicated `totalUsers`, and it covers its own period — not the range
    // the caller asked for and not the span retained in the detail tables. The
    // channel counts (direct, social, AI, top pages) are summed from those
    // detail tables, so unless they are bounded to the SAME dates, every share
    // divides one period's numerator by another period's denominator.
    //
    // That shipped. With no window at all, `totalSessions` came from the
    // project summary's 30 days while direct and social summed 90 days of
    // retained rows, and a real 20.6% direct share was reported as 69% —
    // enough to describe a mostly-paid business as a direct/social brand.
    //
    // Both bounds must be present to be usable: `dateRangeConditions` drops a
    // blank bound, so a half-filled period would narrow one end and leave the
    // other open — the mix again, in a shape that looks bounded.
    // Only an exact rolling-window aggregate can supply an un-dimensioned
    // denominator. `all` (including an omitted window) means full retained
    // history, so the latest sync summary must not silently narrow that read.
    const denominatorRow = windowSummaryRow ?? (projectSummaryCoversAll ? projectSummaryRow : null)
    const denominatorPeriod = denominatorRow?.periodStart && denominatorRow.periodEnd
      ? { startDate: denominatorRow.periodStart, endDate: denominatorRow.periodEnd }
      : null
    const measuredRange: ResolvedDateRange<typeof WINDOW_SETS.gaTraffic[number]> = denominatorPeriod
      ? { ...range, ...denominatorPeriod }
      : range

    const snapshotConditions = [eq(gaTrafficSnapshots.projectId, project.id), ...dateRangeConditions(gaTrafficSnapshots.date, measuredRange)]
    const aiConditions = [eq(gaAiReferrals.projectId, project.id), ...dateRangeConditions(gaAiReferrals.date, measuredRange)]
    const socialConditions = [eq(gaSocialReferrals.projectId, project.id), ...dateRangeConditions(gaSocialReferrals.date, measuredRange)]

    // Sessions are safe to sum: gaTrafficSnapshots is dimensioned by landing
    // page and a session has exactly one landing page. USERS ARE NOT. GA counts
    // users as a COUNT DISTINCT at the grain requested, so a visitor who read
    // three landing pages is three rows here, and no summation of this table
    // recovers the distinct count.
    //
    // There is no stored un-dimensioned aggregate for an arbitrary calendar
    // range (the window summaries answer exactly one rolling window), so the
    // honest answer for an explicit range is that the figure is unavailable.
    // Emitting the inflated sum would be a plausible wrong number, which is
    // worse than a missing one.
    const snapshotTotalsRow = !denominatorRow
      ? (() => {
        const summed = app.db
          .select({
            totalSessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.sessions}), 0)`,
            totalOrganicSessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.organicSessions}), 0)`,
            totalUsers: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.users}), 0)`,
          })
          .from(gaTrafficSnapshots)
          .where(and(...snapshotConditions))
          .get()
        return {
          totalSessions: summed?.totalSessions ?? 0,
          totalOrganicSessions: summed?.totalOrganicSessions ?? 0,
          // Unavailable for an explicit or all-history range. The rolling-
          // window fallback keeps its historical summed value for projects
          // that have not yet backfilled window summaries.
          totalUsers: range.explicitDates || range.window === 'all'
            ? null
            : (summed?.totalUsers ?? 0),
        }
      })()
      : null

    const summaryRow = denominatorRow ?? snapshotTotalsRow

    // Direct-channel total. With a window filter, prefer the deduplicated value
    // from gaTrafficWindowSummaries; otherwise fall back to summing snapshots
    // (sessions are dimensioned by landing page but each session has a single
    // landing page, so SUM doesn't overcount sessions — only users).
    const directTotalRow = windowSummaryRow
      ? { totalDirectSessions: windowSummaryRow.totalDirectSessions }
      : app.db
          .select({
            totalDirectSessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.directSessions}), 0)`,
          })
          .from(gaTrafficSnapshots)
          .where(and(...snapshotConditions))
          .get()

    // Group by COALESCE(normalized, raw) so click-ID-fragmented variants
    // of the same page collapse, and partially-backfilled state (where
    // older rows have null normalized) still aggregates correctly.
    const rows = app.db
      .select({
        landingPage: sql<string>`COALESCE(${gaTrafficSnapshots.landingPageNormalized}, ${gaTrafficSnapshots.landingPage})`,
        sessions: sql<number>`SUM(${gaTrafficSnapshots.sessions})`,
        organicSessions: sql<number>`SUM(${gaTrafficSnapshots.organicSessions})`,
        directSessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.directSessions}), 0)`,
        users: sql<number>`SUM(${gaTrafficSnapshots.users})`,
      })
      .from(gaTrafficSnapshots)
      .where(and(...snapshotConditions))
      .groupBy(sql`COALESCE(${gaTrafficSnapshots.landingPageNormalized}, ${gaTrafficSnapshots.landingPage})`)
      .orderBy(sql`SUM(${gaTrafficSnapshots.sessions}) DESC`)
      .limit(limit)
      .all()

    const aiReferralRows = app.db
      .select({
        source: gaAiReferrals.source,
        medium: gaAiReferrals.medium,
        trafficClass: gaAiReferrals.trafficClass,
        sourceDimension: gaAiReferrals.sourceDimension,
        sessions: sql<number>`SUM(${gaAiReferrals.sessions})`,
      })
      .from(gaAiReferrals)
      .where(and(...aiConditions))
      .groupBy(gaAiReferrals.source, gaAiReferrals.medium, gaAiReferrals.trafficClass, gaAiReferrals.sourceDimension)
      .all()

    const aiReferralLandingPageRows = app.db
      .select({
        source: gaAiReferrals.source,
        medium: gaAiReferrals.medium,
        trafficClass: gaAiReferrals.trafficClass,
        sourceDimension: gaAiReferrals.sourceDimension,
        landingPage: sql<string>`COALESCE(${gaAiReferrals.landingPageNormalized}, ${gaAiReferrals.landingPage})`,
        sessions: sql<number>`SUM(${gaAiReferrals.sessions})`,
      })
      .from(gaAiReferrals)
      .where(and(...aiConditions))
      .groupBy(
        gaAiReferrals.source,
        gaAiReferrals.medium,
        gaAiReferrals.trafficClass,
        gaAiReferrals.sourceDimension,
        sql`COALESCE(${gaAiReferrals.landingPageNormalized}, ${gaAiReferrals.landingPage})`,
      )
      .all()

    // `users` is deliberately not selected. GA counts users DISTINCT at the
    // grain it was asked for, so the stored column cannot be summed at any
    // grain — see the users rule in `ga-ai-referral-aggregation.ts`.
    const aiRowsForTotals = app.db
      .select({
        date: gaAiReferrals.date,
        source: gaAiReferrals.source,
        medium: gaAiReferrals.medium,
        trafficClass: gaAiReferrals.trafficClass,
        sourceDimension: gaAiReferrals.sourceDimension,
        channelGroup: gaAiReferrals.channelGroup,
        sessions: gaAiReferrals.sessions,
      })
      .from(gaAiReferrals)
      .where(and(...aiConditions))
      .all()

    // Dedupe across attribution dimensions: 'session', 'first_user', and
    // 'manual_utm' are overlapping lenses on the same visit, not disjoint
    // events. Returning all three would inflate the row count (e.g. 1 source
    // showing as 6 rows). Keep only the session lens for both `aiReferrals`
    // and `aiReferralLandingPages`, matching the lens counted by the window
    // totals (`aiSessionsDeduped`, `aiSessionsBySession`).
    const aiReferrals = keepWinningDimensionRows(aiReferralRows, (r) => r.source)
    const aiReferralLandingPages = keepWinningDimensionRows(
      aiReferralLandingPageRows,
      (r) => `${r.source}\0${r.landingPage}`,
    )

    // SessionSource, firstUserSource, and manual UTM rows are overlapping
    // attribution lenses. Summarize once, keeping the existing combined AI
    // totals while also splitting paid vs organic/non-paid AI traffic.
    const aiSummary = summarizeAiReferralCounts(aiRowsForTotals)

    const socialReferrals = app.db
      .select({
        source: gaSocialReferrals.source,
        medium: gaSocialReferrals.medium,
        channelGroup: gaSocialReferrals.channelGroup,
        // No `users`. ga_social_referrals is keyed
        // (project, date, source, medium, channel_group) and its users column
        // is GA's COUNT DISTINCT at that grain, so summing over the window's
        // dates counts a returning visitor once per day they returned. Same
        // conclusion the AI-referral surfaces reached in 4.135.0.
        sessions: sql<number>`SUM(${gaSocialReferrals.sessions})`,
      })
      .from(gaSocialReferrals)
      .where(and(...socialConditions))
      .groupBy(gaSocialReferrals.source, gaSocialReferrals.medium, gaSocialReferrals.channelGroup)
      .orderBy(sql`SUM(${gaSocialReferrals.sessions}) DESC`)
      .all()

    // Daily social sessions per source for the platform chart, from the same
    // window as the rows above, so the chart cannot drift from the table.
    const socialDailyRows = app.db
      .select({
        date: gaSocialReferrals.date,
        source: gaSocialReferrals.source,
        sessions: sql<number>`SUM(${gaSocialReferrals.sessions})`,
      })
      .from(gaSocialReferrals)
      .where(and(...socialConditions))
      .groupBy(gaSocialReferrals.date, gaSocialReferrals.source)
      .all()

    // Session-scoped totals — no cross-dimension dedup needed since we only
    // query sessionDefaultChannelGroup (single attribution lens).
    const socialTotals = app.db
      .select({
        sessions: sql<number>`SUM(${gaSocialReferrals.sessions})`,
      })
      .from(gaSocialReferrals)
      .where(and(...socialConditions))
      .get()

    const latestSync = app.db
      .select({ syncedAt: gaTrafficSummaries.syncedAt })
      .from(gaTrafficSummaries)
      .where(eq(gaTrafficSummaries.projectId, project.id))
      .orderBy(desc(gaTrafficSummaries.syncedAt))
      .limit(1)
      .get()

    const total = summaryRow?.totalSessions ?? 0
    const totalDirectSessions = directTotalRow?.totalDirectSessions ?? 0
    const totalOrganicSessions = summaryRow?.totalOrganicSessions ?? 0
    const socialSessions = socialTotals?.sessions ?? 0

    const windowStart = measuredRange.startDate
    const windowEnd = measuredRange.endDate
    // Only a CLOSED window has a day count. An open bound means "everything on
    // that side", which is a span nothing here knows, and a number invented for
    // it would be the same kind of confident-and-wrong label this route just
    // stopped emitting.
    const windowDays = windowStart && windowEnd ? inclusiveDayCount(windowStart, windowEnd) : null
    const channelBreakdown = buildChannelBreakdown({
      totalSessions: total,
      organicSessions: totalOrganicSessions,
      socialSessions,
      directSessions: totalDirectSessions,
      aiSessionsByChannelGroup: aiSummary.bySessionChannelGroup,
    })

    const aiReferralDtos = withSessionShares(aiReferrals.map((r) => ({
      source: r.source,
      medium: r.medium,
      trafficClass: normalizeAiTrafficClass(r.trafficClass),
      sourceDimension: r.sourceDimension,
      sessions: r.sessions ?? 0,
    })))
    const socialReferralDtos = withSessionShares(socialReferrals.map((r) => ({
      source: r.source,
      medium: r.medium,
      channelGroup: r.channelGroup,
      sessions: r.sessions ?? 0,
    })))

    // Social and creator platforms across every GA4 channel group, with
    // conversions, over the same window. GA4's Social channel above leaves out
    // tagged ads it files elsewhere (fb_ads in Paid Other) and creator links
    // (ShopMy in Unassigned); this block reads the per-source acquisition and
    // lead tables instead, so those count under their platform.
    const socialPlatformPerformance = loadSocialPlatformPerformance(app.db, {
      projectId: project.id,
      measurement: project.measurement,
      dateConditions: (column) => dateRangeConditions(column, measuredRange),
      totalSessions: total,
    })

    return {
      totalSessions: total,
      totalOrganicSessions,
      totalDirectSessions,
      // `null` (not 0) when the range has no un-dimensioned aggregate behind
      // it. GA counts users as a COUNT DISTINCT at the grain requested, so the
      // landing-page dimensioned sum is inflated, and a 0 would read as
      // "nobody visited" rather than "not measurable for this range".
      totalUsers: summaryRow ? summaryRow.totalUsers : null,
      topPages: rows.map((r) => ({
        landingPage: r.landingPage,
        sessions: r.sessions ?? 0,
        organicSessions: r.organicSessions ?? 0,
        directSessions: r.directSessions ?? 0,
        users: r.users ?? 0,
        organicShare: shareOf(r.organicSessions ?? 0, r.sessions ?? 0),
      })),
      // No `users` on either referral row type, and no `ai*Users*` totals: GA
      // reports users as a COUNT DISTINCT at the grain requested, so summing
      // the stored column across landing pages (and, for these rows, across
      // every date in the window) counted one visitor once per row. Withdrawn
      // in 4.135.0; see `ga-ai-referral-aggregation.ts` for why no correct
      // figure can be computed or fetched.
      // Shares of the rows' own sum, which agrees with `aiSessionsDeduped`:
      // both count only the session lens across the same window.
      aiReferrals: aiReferralDtos,
      aiEngines: groupAiEngines(aiReferralDtos),
      aiReferralLandingPages: aiReferralLandingPages.map((r) => ({
        source: r.source,
        medium: r.medium,
        trafficClass: normalizeAiTrafficClass(r.trafficClass),
        sourceDimension: r.sourceDimension,
        landingPage: r.landingPage,
        sessions: r.sessions ?? 0,
      })),
      aiSessionsDeduped: aiSummary.deduped.sessions,
      paidAiSessionsDeduped: aiSummary.paidDeduped.sessions,
      organicAiSessionsDeduped: aiSummary.organicDeduped.sessions,
      aiSessionsBySession: aiSummary.bySession.sessions,
      paidAiSessionsBySession: aiSummary.paidBySession.sessions,
      organicAiSessionsBySession: aiSummary.organicBySession.sessions,
      // These rows partition `socialSessions` (same window, one lens), so each
      // share is also the row's share of that total.
      socialReferrals: socialReferralDtos,
      socialPlatforms: groupSocialPlatforms(socialReferralDtos),
      socialPlatformDaily: socialPlatformDailySeries(socialDailyRows.map((r) => ({
        date: r.date,
        source: r.source,
        sessions: r.sessions ?? 0,
      }))),
      socialPlatformPerformance,
      socialSessions,
      ...paidSocialSummary(socialReferralDtos),
      channelBreakdown,
      organicSharePct: percentOf(totalOrganicSessions, total) ?? 0,
      aiSharePct: percentOf(aiSummary.deduped.sessions, total) ?? 0,
      aiSharePctBySession: percentOf(aiSummary.bySession.sessions, total) ?? 0,
      paidAiSharePct: percentOf(aiSummary.paidDeduped.sessions, total) ?? 0,
      paidAiSharePctBySession: percentOf(aiSummary.paidBySession.sessions, total) ?? 0,
      organicAiSharePct: percentOf(aiSummary.organicDeduped.sessions, total) ?? 0,
      organicAiSharePctBySession: percentOf(aiSummary.organicBySession.sessions, total) ?? 0,
      directSharePct: percentOf(totalDirectSessions, total) ?? 0,
      socialSharePct: percentOf(socialSessions, total) ?? 0,
      otherSessions: channelBreakdown.other.sessions,
      otherSharePct: channelBreakdown.other.sharePct,
      otherSharePctDisplay: channelBreakdown.other.sharePctDisplay,
      organicSharePctDisplay: formatSharePct(totalOrganicSessions, total),
      aiSharePctDisplay: formatSharePct(aiSummary.deduped.sessions, total),
      aiSharePctBySessionDisplay: formatSharePct(aiSummary.bySession.sessions, total),
      paidAiSharePctDisplay: formatSharePct(aiSummary.paidDeduped.sessions, total),
      paidAiSharePctBySessionDisplay: formatSharePct(aiSummary.paidBySession.sessions, total),
      organicAiSharePctDisplay: formatSharePct(aiSummary.organicDeduped.sessions, total),
      organicAiSharePctBySessionDisplay: formatSharePct(aiSummary.organicBySession.sessions, total),
      directSharePctDisplay: formatSharePct(totalDirectSessions, total),
      socialSharePctDisplay: formatSharePct(socialSessions, total),
      lastSyncedAt: latestSync?.syncedAt ?? null,
      // The window every figure above was measured over — never a different
      // table's period, and never a fallback that names dates the queries did
      // not use. A `null` bound is genuinely open (all retained history on that
      // side), which is why `windowDays` is null too rather than guessing a
      // span. Read a share against these dates or not at all.
      windowStart,
      windowEnd,
      windowDays,
      // Retained aliases of `windowStart` / `windowEnd`. They previously mixed
      // the requested range with the synced range, which is what let a 30-day
      // total sit under a 90-day channel count with a label that named neither.
      periodStart: windowStart,
      periodEnd: windowEnd,
    }
  })

  // GET /projects/:name/ga/ai-referral-history
  //
  // RAW DETAIL, one row per landing page per attribution dimension. Every row
  // is a fragment of a day, very often worth exactly 1 session. Do not collapse
  // these rows into a per-date or per-source count; that is what
  // /ga/ai-referral-daily below exists for.
  app.get<{
    Params: { name: string }
    Querystring: { window?: string; startDate?: string; endDate?: string }
  }>('/projects/:name/ga/ai-referral-history', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const range = resolveDateRange(request.query, WINDOW_SETS.gaTraffic)
    const conditions = [eq(gaAiReferrals.projectId, project.id), ...dateRangeConditions(gaAiReferrals.date, range)]

    const rows = app.db
      .select({
        date: gaAiReferrals.date,
        source: gaAiReferrals.source,
        medium: gaAiReferrals.medium,
        trafficClass: gaAiReferrals.trafficClass,
        landingPage: sql<string>`COALESCE(${gaAiReferrals.landingPageNormalized}, ${gaAiReferrals.landingPage})`,
        sourceDimension: gaAiReferrals.sourceDimension,
        // No `users`: ga-ai-referral-aggregation states the rule for this
        // table, that there is no grain at which the stored users column may be
        // added up. ga4AiReferralDtoSchema.users was deprecated for this in
        // 4.135.0; the history endpoint kept emitting one.
        sessions: sql<number>`SUM(${gaAiReferrals.sessions})`,
      })
      .from(gaAiReferrals)
      .where(and(...conditions))
      .groupBy(
        gaAiReferrals.date,
        gaAiReferrals.source,
        gaAiReferrals.medium,
        gaAiReferrals.trafficClass,
        gaAiReferrals.sourceDimension,
        sql`COALESCE(${gaAiReferrals.landingPageNormalized}, ${gaAiReferrals.landingPage})`,
      )
      .orderBy(gaAiReferrals.date)
      .all()

    return rows
  })

  // GET /projects/:name/ga/ai-referral-daily
  //
  // The per-date, per-source AI session series. Reads the same raw rows the
  // traffic totals read and folds them through the same
  // `resolveWinningDimensions` primitive, so this series and the AI cards on
  // /ga/traffic agree by construction: summing `days[].sessions` over a window
  // reproduces that window's `aiSessionsDeduped` exactly.
  app.get<{
    Params: { name: string }
    Querystring: { window?: string; startDate?: string; endDate?: string }
  }>('/projects/:name/ga/ai-referral-daily', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const range = resolveDateRange(request.query, WINDOW_SETS.gaTraffic)
    const conditions = [eq(gaAiReferrals.projectId, project.id), ...dateRangeConditions(gaAiReferrals.date, range)]

    // Deliberately unaggregated in SQL. Landing pages must be summed inside a
    // dimension and dimensions must not be summed at all, which is not a single
    // GROUP BY, so the raw rows go to the shared aggregator.
    //
    // `users` is deliberately not selected. GA counts users DISTINCT at the
    // grain it was asked for, so this table's user column does not sum across
    // landing pages, sources, or dates, and no un-dimensioned AI-referral fetch
    // exists to get a true one. This series reports sessions only.
    const rows = app.db
      .select({
        date: gaAiReferrals.date,
        source: gaAiReferrals.source,
        medium: gaAiReferrals.medium,
        trafficClass: gaAiReferrals.trafficClass,
        sourceDimension: gaAiReferrals.sourceDimension,
        channelGroup: gaAiReferrals.channelGroup,
        sessions: gaAiReferrals.sessions,
      })
      .from(gaAiReferrals)
      .where(and(...conditions))
      .all()

    const series = buildAiReferralDailySeries(rows)
    const firstAiDate = app.db.select({ date: sql<string | null>`MIN(${gaAiReferrals.date})` })
      .from(gaAiReferrals).where(eq(gaAiReferrals.projectId, project.id)).get()?.date ?? null
    // Site totals reach back further than the AI sync ever fetched, so they
    // cannot say which days hold AI readings. An `ai` coverage receipt or an AI
    // row does. Before receipts were kept, one sync pass fetched landing-page
    // traffic and AI for the same days, so a traffic day older than every
    // `traffic` receipt counts too. A newer one does not: `ga sync --only`
    // refreshes traffic without AI.
    const firstReceipts = new Map(app.db
      .select({ component: gaSyncCoverage.component, date: sql<string>`MIN(${gaSyncCoverage.date})` })
      .from(gaSyncCoverage)
      .where(and(eq(gaSyncCoverage.projectId, project.id), inArray(gaSyncCoverage.component, ['ai', 'traffic'])))
      .groupBy(gaSyncCoverage.component)
      .all().map(row => [row.component, row.date] as const))
    const firstTrafficReceipt = firstReceipts.get('traffic') ?? null
    const firstTrafficDate = app.db.select({ date: sql<string | null>`MIN(${gaTrafficSnapshots.date})` })
      .from(gaTrafficSnapshots).where(eq(gaTrafficSnapshots.projectId, project.id)).get()?.date ?? null
    const trafficBeforeReceipts = firstTrafficDate !== null && (firstTrafficReceipt === null || firstTrafficDate < firstTrafficReceipt)
      ? firstTrafficDate
      : null
    const aiCoverageStart = [firstReceipts.get('ai') ?? null, trafficBeforeReceipts, firstAiDate]
      .filter((date): date is string => date !== null).sort()[0] ?? null
    // The same holds for each day after that first one: a property back after
    // more than 180 days has site totals for days that AI is never read for. A
    // day without sessions had none from AI.
    const storedThatDay = (table: typeof gaSyncCoverage | typeof gaAiReferrals | typeof gaTrafficSnapshots, ...which: SQL[]) =>
      exists(app.db.select({ stored: sql`1` }).from(table)
        .where(and(eq(table.projectId, project.id), eq(table.date, gaDailyTotals.date), ...which)))
    const measuredDates = app.db.selectDistinct({ date: gaDailyTotals.date }).from(gaDailyTotals)
      .where(and(
        eq(gaDailyTotals.projectId, project.id),
        ...dateRangeConditions(gaDailyTotals.date, range),
        or(
          eq(gaDailyTotals.sessions, 0),
          storedThatDay(gaSyncCoverage, eq(gaSyncCoverage.component, 'ai')),
          storedThatDay(gaAiReferrals),
          and(firstTrafficReceipt ? lt(gaDailyTotals.date, firstTrafficReceipt) : undefined, storedThatDay(gaTrafficSnapshots)),
        ),
      ))
      .all().map(row => row.date)
    const now = new Date()
    return {
      ...series,
      trend: aiReferralDailyTrend(series.days, measuredDates, firstAiDate, now),
      ...aiReferralMonthlySeries({ days: series.days, byEngine: series.byEngine, measuredDates, range, firstAiDate, aiCoverageStart, now }),
    }
  })

  // GET /projects/:name/ga/social-referral-history
  app.get<{
    Params: { name: string }
    Querystring: { window?: string; startDate?: string; endDate?: string }
  }>('/projects/:name/ga/social-referral-history', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const range = resolveDateRange(request.query, WINDOW_SETS.gaTraffic)
    const conditions = [eq(gaSocialReferrals.projectId, project.id), ...dateRangeConditions(gaSocialReferrals.date, range)]

    const rows = app.db
      .select({
        date: gaSocialReferrals.date,
        source: gaSocialReferrals.source,
        medium: gaSocialReferrals.medium,
        channelGroup: gaSocialReferrals.channelGroup,
        sessions: gaSocialReferrals.sessions,
        users: gaSocialReferrals.users,
      })
      .from(gaSocialReferrals)
      .where(and(...conditions))
      .orderBy(gaSocialReferrals.date)
      .all()

    return rows
  })

  // GET /projects/:name/ga/social-referral-trend
  app.get<{
    Params: { name: string }
  }>('/projects/:name/ga/social-referral-trend', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const today = new Date()
    const fmt = (d: Date) => d.toISOString().split('T')[0]!
    const daysAgo = (n: number) => { const d = new Date(today); d.setDate(d.getDate() - n); return fmt(d) }

    const sumSocial = (from: string, to: string) => app.db
      .select({ sessions: sql<number>`COALESCE(SUM(${gaSocialReferrals.sessions}), 0)` })
      .from(gaSocialReferrals)
      .where(and(
        eq(gaSocialReferrals.projectId, project.id),
        sql`${gaSocialReferrals.date} >= ${from}`,
        sql`${gaSocialReferrals.date} < ${to}`,
      ))
      .get()

    const current7d = sumSocial(daysAgo(7), fmt(today))
    const prev7d = sumSocial(daysAgo(14), daysAgo(7))
    const current30d = sumSocial(daysAgo(30), fmt(today))
    const prev30d = sumSocial(daysAgo(60), daysAgo(30))

    // Biggest mover: the source whose sessions changed most, in either
    // direction, 7d vs prev 7d. See `findBiggestMover`.
    const sourceCurrent = app.db
      .select({
        source: gaSocialReferrals.source,
        sessions: sql<number>`SUM(${gaSocialReferrals.sessions})`,
      })
      .from(gaSocialReferrals)
      .where(and(
        eq(gaSocialReferrals.projectId, project.id),
        sql`${gaSocialReferrals.date} >= ${daysAgo(7)}`,
        sql`${gaSocialReferrals.date} < ${fmt(today)}`,
      ))
      .groupBy(gaSocialReferrals.source)
      .all()

    const sourcePrev = app.db
      .select({
        source: gaSocialReferrals.source,
        sessions: sql<number>`SUM(${gaSocialReferrals.sessions})`,
      })
      .from(gaSocialReferrals)
      .where(and(
        eq(gaSocialReferrals.projectId, project.id),
        sql`${gaSocialReferrals.date} >= ${daysAgo(14)}`,
        sql`${gaSocialReferrals.date} < ${daysAgo(7)}`,
      ))
      .groupBy(gaSocialReferrals.source)
      .all()

    const response: GaSocialReferralTrendResponse = {
      socialSessions7d: current7d?.sessions ?? 0,
      socialSessionsPrev7d: prev7d?.sessions ?? 0,
      trend7dPct: deltaPercent(current7d?.sessions ?? 0, prev7d?.sessions ?? 0),
      socialSessions30d: current30d?.sessions ?? 0,
      socialSessionsPrev30d: prev30d?.sessions ?? 0,
      trend30dPct: deltaPercent(current30d?.sessions ?? 0, prev30d?.sessions ?? 0),
      biggestMover: findBiggestMover(sourceCurrent, sourcePrev),
    }
    return response
  })

  // GET /projects/:name/ga/attribution-trend
  app.get<{
    Params: { name: string }
  }>('/projects/:name/ga/attribution-trend', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const today = new Date()
    const fmt = (d: Date) => d.toISOString().split('T')[0]!
    const daysAgo = (n: number) => { const d = new Date(today); d.setDate(d.getDate() - n); return fmt(d) }
    // --- Total sessions (from gaTrafficSnapshots) ---
    const sumTotal = (from: string, to: string) => app.db
      .select({ sessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.sessions}), 0)` })
      .from(gaTrafficSnapshots)
      .where(and(eq(gaTrafficSnapshots.projectId, project.id), sql`${gaTrafficSnapshots.date} >= ${from}`, sql`${gaTrafficSnapshots.date} < ${to}`))
      .get()

    // --- Organic sessions (from gaTrafficSnapshots) ---
    const sumOrganic = (from: string, to: string) => app.db
      .select({ sessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.organicSessions}), 0)` })
      .from(gaTrafficSnapshots)
      .where(and(eq(gaTrafficSnapshots.projectId, project.id), sql`${gaTrafficSnapshots.date} >= ${from}`, sql`${gaTrafficSnapshots.date} < ${to}`))
      .get()

    // --- Direct sessions (from gaTrafficSnapshots.directSessions) ---
    const sumDirect = (from: string, to: string) => app.db
      .select({ sessions: sql<number>`COALESCE(SUM(${gaTrafficSnapshots.directSessions}), 0)` })
      .from(gaTrafficSnapshots)
      .where(and(eq(gaTrafficSnapshots.projectId, project.id), sql`${gaTrafficSnapshots.date} >= ${from}`, sql`${gaTrafficSnapshots.date} < ${to}`))
      .get()

    // --- AI sessions (sessionSource only, matching the disjoint Channel Breakdown cell). ---
    // Trend must use the same scope as the displayed AI count, otherwise the row can show
    // 5 sessions with a trend computed off 12 cross-dimensional sessions.
    const sumAi = (from: string, to: string) => app.db
      .select({ sessions: sql<number>`COALESCE(SUM(${gaAiReferrals.sessions}), 0)` })
      .from(gaAiReferrals)
      .where(and(
        eq(gaAiReferrals.projectId, project.id),
        sql`${gaAiReferrals.date} >= ${from}`,
        sql`${gaAiReferrals.date} < ${to}`,
        eq(gaAiReferrals.sourceDimension, 'session'),
      ))
      .get()

    // --- Social sessions ---
    const sumSocial = (from: string, to: string) => app.db
      .select({ sessions: sql<number>`COALESCE(SUM(${gaSocialReferrals.sessions}), 0)` })
      .from(gaSocialReferrals)
      .where(and(eq(gaSocialReferrals.projectId, project.id), sql`${gaSocialReferrals.date} >= ${from}`, sql`${gaSocialReferrals.date} < ${to}`))
      .get()

    const todayStr = fmt(today)

    const buildTrend = (sum: (from: string, to: string) => { sessions: number } | undefined) => {
      const c7 = sum(daysAgo(7), todayStr)?.sessions ?? 0
      const p7 = sum(daysAgo(14), daysAgo(7))?.sessions ?? 0
      const c30 = sum(daysAgo(30), todayStr)?.sessions ?? 0
      const p30 = sum(daysAgo(60), daysAgo(30))?.sessions ?? 0
      return { sessions7d: c7, sessionsPrev7d: p7, trend7dPct: deltaPercent(c7, p7), sessions30d: c30, sessionsPrev30d: p30, trend30dPct: deltaPercent(c30, p30) }
    }

    // --- Biggest movers (AI) — sessionSource-only to match the breakdown cell scope. ---
    const aiSourceCurrent = app.db
      .select({ source: gaAiReferrals.source, sessions: sql<number>`COALESCE(SUM(${gaAiReferrals.sessions}), 0)` })
      .from(gaAiReferrals)
      .where(and(
        eq(gaAiReferrals.projectId, project.id),
        sql`${gaAiReferrals.date} >= ${daysAgo(7)}`,
        sql`${gaAiReferrals.date} < ${todayStr}`,
        eq(gaAiReferrals.sourceDimension, 'session'),
      ))
      .groupBy(gaAiReferrals.source)
      .all()

    const aiSourcePrev = app.db
      .select({ source: gaAiReferrals.source, sessions: sql<number>`COALESCE(SUM(${gaAiReferrals.sessions}), 0)` })
      .from(gaAiReferrals)
      .where(and(
        eq(gaAiReferrals.projectId, project.id),
        sql`${gaAiReferrals.date} >= ${daysAgo(14)}`,
        sql`${gaAiReferrals.date} < ${daysAgo(7)}`,
        eq(gaAiReferrals.sourceDimension, 'session'),
      ))
      .groupBy(gaAiReferrals.source)
      .all()

    // --- Biggest movers (Social) ---
    const socialSourceCurrent = app.db
      .select({ source: gaSocialReferrals.source, sessions: sql<number>`SUM(${gaSocialReferrals.sessions})` })
      .from(gaSocialReferrals)
      .where(and(eq(gaSocialReferrals.projectId, project.id), sql`${gaSocialReferrals.date} >= ${daysAgo(7)}`, sql`${gaSocialReferrals.date} < ${todayStr}`))
      .groupBy(gaSocialReferrals.source)
      .all()

    const socialSourcePrev = app.db
      .select({ source: gaSocialReferrals.source, sessions: sql<number>`SUM(${gaSocialReferrals.sessions})` })
      .from(gaSocialReferrals)
      .where(and(eq(gaSocialReferrals.projectId, project.id), sql`${gaSocialReferrals.date} >= ${daysAgo(14)}`, sql`${gaSocialReferrals.date} < ${daysAgo(7)}`))
      .groupBy(gaSocialReferrals.source)
      .all()

    const response: GaAttributionTrendResponse = {
      total: buildTrend(sumTotal),
      organic: buildTrend(sumOrganic),
      ai: buildTrend(sumAi),
      social: buildTrend(sumSocial),
      direct: buildTrend(sumDirect),
      aiBiggestMover: findBiggestMover(aiSourceCurrent, aiSourcePrev),
      socialBiggestMover: findBiggestMover(socialSourceCurrent, socialSourcePrev),
    }
    return response
  })

  // GET /projects/:name/ga/overview — GA4's overview for a window beside the
  // period before it: GA4's own totals, their change, and the days of both.
  // Stored rows only; a sync is what asks GA4.
  app.get<{
    Params: { name: string }
    Querystring: { window?: string }
  }>('/projects/:name/ga/overview', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)
    const window = parseGaOverviewWindow(request.query.window)

    const periodRows = app.db.select().from(gaWindowMetrics)
      .where(and(eq(gaWindowMetrics.projectId, project.id), eq(gaWindowMetrics.windowKey, window)))
      .all()
    const current = periodRows.find((row) => row.period === GaOverviewPeriods.current) ?? null
    const previous = periodRows.find((row) => row.period === GaOverviewPeriods.previous) ?? null
    const fallback = gaOverviewComparisonRanges(window)
    const from = previous?.startDate ?? fallback.previous.startDate
    const to = current?.endDate ?? fallback.current.endDate
    const daily = app.db.select().from(gaDailyTotals)
      .where(and(
        eq(gaDailyTotals.projectId, project.id),
        sql`${gaDailyTotals.date} >= ${from}`,
        sql`${gaDailyTotals.date} <= ${to}`,
      ))
      .all()

    return buildGaOverview({ window, current, previous, daily, fallback })
  })

  // GET /projects/:name/ga/session-history
  app.get<{
    Params: { name: string }
    Querystring: { window?: string; startDate?: string; endDate?: string }
  }>('/projects/:name/ga/session-history', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    const range = resolveDateRange(request.query, WINDOW_SETS.gaTraffic)
    const conditions = [eq(gaTrafficSnapshots.projectId, project.id), ...dateRangeConditions(gaTrafficSnapshots.date, range)]

    const rows = app.db
      .select({
        date: gaTrafficSnapshots.date,
        sessions: sql<number>`SUM(${gaTrafficSnapshots.sessions})`,
        organicSessions: sql<number>`SUM(${gaTrafficSnapshots.organicSessions})`,
        users: sql<number>`SUM(${gaTrafficSnapshots.users})`,
      })
      .from(gaTrafficSnapshots)
      .where(and(...conditions))
      .groupBy(gaTrafficSnapshots.date)
      .orderBy(gaTrafficSnapshots.date)
      .all()

    // Deduplicated per-day users, where synced. See `buildSessionHistory` for
    // why the landing-page sum cannot be trusted for this metric.
    const totalConditions = [eq(gaDailyTotals.projectId, project.id), ...dateRangeConditions(gaDailyTotals.date, range)]
    const totals = app.db
      .select({ date: gaDailyTotals.date, users: gaDailyTotals.users })
      .from(gaDailyTotals)
      .where(and(...totalConditions))
      .all()

    return buildSessionHistory(
      rows.map((r) => ({
        date: r.date,
        sessions: r.sessions ?? 0,
        organicSessions: r.organicSessions ?? 0,
        users: r.users ?? 0,
      })),
      totals,
    )
  })

  // GET /projects/:name/ga/coverage
  app.get<{
    Params: { name: string }
  }>('/projects/:name/ga/coverage', async (request, _reply) => {
    const project = resolveProject(app.db, request.params.name)
    requireGa4Connection(opts, project.name, project.canonicalDomain)

    // Group by COALESCE(normalized, raw) so click-ID-fragmented variants of
    // the same page collapse — same identity rule as /ga/traffic. Mirrored
    // here so `canonry ga coverage` and the MCP `canonry_ga_coverage` tool
    // see the same canonicalized page list as the dashboard.
    const trafficPages = app.db
      .select({
        landingPage: sql<string>`COALESCE(${gaTrafficSnapshots.landingPageNormalized}, ${gaTrafficSnapshots.landingPage})`,
        sessions: sql<number>`SUM(${gaTrafficSnapshots.sessions})`,
        organicSessions: sql<number>`SUM(${gaTrafficSnapshots.organicSessions})`,
        users: sql<number>`SUM(${gaTrafficSnapshots.users})`,
      })
      .from(gaTrafficSnapshots)
      .where(eq(gaTrafficSnapshots.projectId, project.id))
      .groupBy(sql`COALESCE(${gaTrafficSnapshots.landingPageNormalized}, ${gaTrafficSnapshots.landingPage})`)
      .orderBy(sql`SUM(${gaTrafficSnapshots.sessions}) DESC`)
      .all()

    return {
      pages: trafficPages.map((r) => ({
        landingPage: r.landingPage,
        sessions: r.sessions ?? 0,
        organicSessions: r.organicSessions ?? 0,
        users: r.users ?? 0,
      })),
    }
  })
}

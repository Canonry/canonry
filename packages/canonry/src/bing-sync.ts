import crypto from 'node:crypto'
import { and, eq, notInArray, sql } from 'drizzle-orm'
import { claimSearchSite, type BingProject } from '@canonry/canonry-api-routes'
import type { DatabaseClient } from '@canonry/canonry-db'
import {
  bingCrawlStats,
  bingKeywordDemand,
  bingPageStats,
  bingQueryStats,
  bingSiteSnapshots,
  bingSitemaps,
  sitemapListSyncs,
  bingTrafficDaily,
  projects,
  queries,
  runs,
} from '@canonry/canonry-db'
import {
  BingSiteSnapshotKinds,
  FeatureNames,
  OutcomeReasonCodes,
  OutcomeStatuses,
  OutcomeOperationKinds,
  OutcomePhases,
  buildOutcomeDiagnostics,
  RunKinds,
  RunStatuses,
  bingSignInFailure,
  describeError,
  type BingSiteSnapshotKind,
  type BingSiteSnapshotStatus,
  type OutcomePhase,
} from '@canonry/canonry-contracts'
import {
  BingApiError,
  bingAccountKey,
  bingDateToDay,
  bingPositionOrNull,
  bingKeywordMarket,
  getActivePagePreviewBlocks,
  getBlockedUrls,
  getConnectedPages,
  getContentSubmissionQuota,
  getCountryRegionSettings,
  getCrawlIssues,
  getCrawlSettings,
  getCrawlStats,
  getDeepLinkBlocks,
  getFeedDetails,
  getFeeds,
  getFetchedUrls,
  getKeywordHistory,
  getLinkCounts,
  getPageStats,
  getQueryParameters,
  getQueryStats,
  getRankAndTrafficStats,
  getSiteRoles,
  getUrlLinks,
  getUrlSubmissionQuota,
  parseBingDate,
  BingErrorCodes,
  type BingCredential,
  type BingFeed,
  type BingKeywordMarket,
  type BingQueryStats,
} from '@canonry/canonry-integration-bing'
import { getBingConnection } from './bing-config.js'
import { syncBingLinks } from './bing-link-sync.js'
import type { CanonryConfig } from './config.js'
import { credentialGateKey, sharedRateGate, type SleepFn } from './inspect-rate-gate.js'
import { createLogger } from './logger.js'
import { claimSyncRun, requireRunningSync, SyncRunStopped, syncRunInState } from './sync-claim.js'
import { bingRunFailure, runFailure, startRunOutcome, syncFinalStatus, syncStopped, withOutcomeReason } from './sync-outcome.js'

const log = createLogger('BingSync')

/**
 * Spacing between Bing request STARTS, shared with the URL inspection sweep
 * through the same gate (`bing:<digest of bingAccountKey>`), so a sync and a
 * sweep on one key never add up to more than one request every two seconds.
 */
export const BING_SYNC_SPACING_MS = 2_000

/** A tracked query's demand is re-read once its newest stored week is older than this. */
export const BING_KEYWORD_DEMAND_REFRESH_DAYS = 7

/**
 * Most tracked queries whose demand one sync refreshes. A large basket is
 * spread over several daily syncs instead of spending one run's whole budget.
 */
export const BING_KEYWORD_DEMAND_MAX_PER_SYNC = 30

/** Sitemap indexes expanded per sync (one `GetFeedDetails` call each). */
export const BING_SITEMAP_INDEX_MAX_PER_SYNC = 20

export interface BingSyncOptions {
  config: CanonryConfig
  /** The project's credential from the server's connection store, which saves a sign-in that renews. Without it only an API key works. */
  getCredential?: (project: BingProject) => BingCredential | undefined
  /** Test seam: replaces the real two-second spacing. */
  sleep?: SleepFn
  /** Test seam: the clock used for staleness and `synced_at`. */
  now?: () => Date
}

type SectionName = 'traffic' | 'queries' | 'pages' | 'crawl-stats' | 'sitemaps' | 'site' | 'keyword-demand' | 'links'

interface SectionResult {
  section: SectionName
  ok: boolean
  rows: number
  /** It finished with at least one answer from Bing, if only an empty list. A refused setting is no answer. */
  read?: boolean
  /** It had nothing to ask Bing, such as keyword demand with no query due. */
  idle?: boolean
  error?: string
  deferred?: boolean
  cause?: unknown
  phase?: OutcomePhase
}

/** A throttle that outlasted the client's retries: stop calling Bing for the rest of the run. */
class BingSyncThrottled extends Error {
  constructor(cause: unknown) {
    super(describeError(cause), { cause })
    this.name = 'BingSyncThrottled'
  }
}

/** A section finished storing its reads, but one or more provider requests failed. */
class BingSectionReadFailure extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause })
    this.name = 'BingSectionReadFailure'
  }
}

function isThrottle(err: unknown): boolean {
  return err instanceof BingApiError && (err.isThrottle || err.status === 429)
}

/** A failed call costs one section. It ends the run when a caller stopped the run, or when the run's sign-in cannot be used any more. */
function syncIsOver(stopped: boolean, signInUnusable: boolean): boolean {
  return stopped || signInUnusable
}

function endsRun(err: unknown): boolean {
  return syncIsOver(err instanceof SyncRunStopped, bingSignInFailure(err) !== null)
}

function count(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

const BLOCKED_ENTITY_TYPES = ['page', 'directory'] as const
const BLOCKED_REQUEST_TYPES = ['cache-only', 'full-removal'] as const
const COUNTRY_REGION_TYPES = ['page', 'directory', 'domain', 'subdomain'] as const
const SITE_ROLES = ['administrator', 'read-only', 'read-write'] as const

function enumWord<T extends string>(words: readonly T[], value: unknown): T | null {
  return typeof value === 'number' && Number.isInteger(value) ? words[value] ?? null : null
}

/** Convert every `/Date(...)/` string in a raw Bing row to ISO, leaving other fields untouched. */
function convertDates(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(row)) {
    if (key === '__type') continue
    out[key] = typeof value === 'string' && value.startsWith('/Date(') ? parseBingDate(value) : value
  }
  return out
}

/**
 * Sum Bing weekly rows that share a (date, key). Bing has been seen to send a
 * query twice for one week (case variants collapse in SQLite's unique index
 * only when identical), so rows are merged before the upsert rather than
 * letting the second silently overwrite the first.
 */
function mergeWeekly(rows: readonly BingQueryStats[]): Array<{ date: string; key: string; clicks: number; impressions: number; avgClickPosition: number | null; avgImpressionPosition: number | null }> {
  const merged = new Map<string, { date: string; key: string; clicks: number; impressions: number; clickPosWeight: number; clickPosSum: number; imprPosWeight: number; imprPosSum: number }>()
  for (const row of rows) {
    const date = bingDateToDay(row.Date)
    const key = typeof row.Query === 'string' ? row.Query.trim() : ''
    if (!date || !key) continue
    const id = `${date}\u0000${key}`
    const entry = merged.get(id) ?? { date, key, clicks: 0, impressions: 0, clickPosWeight: 0, clickPosSum: 0, imprPosWeight: 0, imprPosSum: 0 }
    const clicks = count(row.Clicks)
    const impressions = count(row.Impressions)
    entry.clicks += clicks
    entry.impressions += impressions
    const clickPos = bingPositionOrNull(row.AvgClickPosition)
    if (clickPos !== null) {
      const weight = Math.max(clicks, 1)
      entry.clickPosSum += clickPos * weight
      entry.clickPosWeight += weight
    }
    const imprPos = bingPositionOrNull(row.AvgImpressionPosition)
    if (imprPos !== null) {
      const weight = Math.max(impressions, 1)
      entry.imprPosSum += imprPos * weight
      entry.imprPosWeight += weight
    }
    merged.set(id, entry)
  }
  return [...merged.values()].map((entry) => ({
    date: entry.date,
    key: entry.key,
    clicks: entry.clicks,
    impressions: entry.impressions,
    avgClickPosition: entry.clickPosWeight > 0 ? entry.clickPosSum / entry.clickPosWeight : null,
    avgImpressionPosition: entry.imprPosWeight > 0 ? entry.imprPosSum / entry.imprPosWeight : null,
  }))
}

/**
 * Read every Bing Webmaster data method for one project and store it:
 * daily traffic, weekly query and page stats, daily crawl stats, sitemaps,
 * site settings, weekly search demand for the tracked queries, and the links
 * other sites have to this one.
 *
 * Sections are independent: one failing marks the run `partial` and the rest
 * still land. A throttle that survives the client's own retries ends the run
 * there, because Bing's limit is on the account and further calls are what
 * keep it asserted (see `integration-bing/AGENTS.md`). A sign-in that ended, or
 * that somebody replaced meanwhile, fails the run at once with its cause; what
 * the run already stored stays.
 *
 * With a failure, the run is `partial` only when another section finished with
 * an answer from Bing. Without one it is `failed`: a section that had nothing
 * to ask, or only settings that Bing refused, is no success.
 */
export async function executeBingSync(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: BingSyncOptions,
): Promise<boolean> {
  const now = opts.now ?? (() => new Date())
  const kind = RunKinds['bing-sync']
  if (!claimSyncRun(db, runId, projectId, kind, now().toISOString())) return false
  const running = syncRunInState(runId, projectId, kind, RunStatuses.running)
  const reportOutcome = startRunOutcome(db, runId, FeatureNames.bing, 'sync')
  let phase: OutcomePhase = OutcomePhases.setup
  const sleep: SleepFn = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))

  try {
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) {
      throw withOutcomeReason(new Error(`Project not found: ${projectId}`), OutcomeReasonCodes.NOT_FOUND)
    }
    const conn = getBingConnection(opts.config, project.canonicalDomain)
    const credential = opts.getCredential?.(project) ?? conn?.apiKey
    if (!conn || !credential) {
      throw withOutcomeReason(
        new Error('No Bing connection found for this project. Run "canonry bing connect <project> --sign-in" first.'),
        OutcomeReasonCodes.NOT_CONNECTED,
      )
    }
    if (!conn.siteUrl) {
      throw withOutcomeReason(
        new Error('No Bing site configured. Run "canonry bing set-site <project> <url>" first.'),
        OutcomeReasonCodes.PROPERTY_NOT_FOUND,
      )
    }
    const siteUrl = conn.siteUrl
    claimSearchSite(db, 'bing', project, siteUrl)
    const gate = sharedRateGate(credentialGateKey('bing', bingAccountKey(credential)))
    let throttled = false
    let calls = 0
    let answers = 0

    /** Every Bing call is paced and only runs while this run owns the work. */
    async function call<T>(read: () => Promise<T>): Promise<T> {
      requireRunningSync(db, running)
      if (throttled) throw new BingSyncThrottled(new Error('Bing throttled this account earlier in the run'))
      calls += 1
      phase = OutcomePhases['provider-request']
      await gate.take(BING_SYNC_SPACING_MS, sleep)
      requireRunningSync(db, running)
      const result = await read().catch((err: unknown) => {
        requireRunningSync(db, running)
        if (isThrottle(err)) {
          throttled = true
          throw new BingSyncThrottled(err)
        }
        throw err
      })
      requireRunningSync(db, running)
      answers += 1
      phase = OutcomePhases.persistence
      return result
    }

    const results: SectionResult[] = []
    async function section(name: SectionName, work: (saved: (rows: number) => void) => Promise<number>): Promise<void> {
      requireRunningSync(db, running)
      if (throttled) {
        results.push({ section: name, ok: false, rows: 0, deferred: true, error: 'Deferred until the account throttle clears' })
        log.info('section.deferred', { runId, projectId, section: name, reason: 'account-throttled' })
        return
      }
      let savedRows = 0
      const callsBefore = calls
      const answersBefore = answers
      phase = OutcomePhases.persistence
      try {
        const rows = await work((rows) => { savedRows = rows })
        const idle = calls === callsBefore
        results.push({ section: name, ok: true, rows, read: answers > answersBefore, idle })
        log.info('section.completed', { runId, projectId, section: name, rows, idle })
      } catch (err) {
        if (endsRun(err)) throw err
        const error = describeError(err)
        const providerFailure = err instanceof BingSectionReadFailure || err instanceof BingSyncThrottled
        results.push({
          section: name,
          ok: false,
          rows: savedRows,
          error,
          cause: providerFailure ? err.cause : err,
          phase: providerFailure ? OutcomePhases['provider-request'] : phase,
        })
        log.warn('section.failed', { runId, projectId, section: name, error, savedRows, throttled: err instanceof BingSyncThrottled })
      }
    }

    await section('traffic', async () => {
      const rows = await call(() => getRankAndTrafficStats(credential, siteUrl))
      const syncedAt = now().toISOString()
      let written = 0
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        for (const row of rows) {
          const date = bingDateToDay(row.Date)
          if (!date) continue
          const values = { clicks: count(row.Clicks), impressions: count(row.Impressions), syncRunId: runId, syncedAt }
          tx.insert(bingTrafficDaily).values({ id: crypto.randomUUID(), projectId, date, ...values })
            .onConflictDoUpdate({ target: [bingTrafficDaily.projectId, bingTrafficDaily.date], set: values })
            .run()
          written += 1
        }
      }, { behavior: 'immediate' })
      return written
    })

    await section('queries', async () => {
      const merged = mergeWeekly(await call(() => getQueryStats(credential, siteUrl)))
      const syncedAt = now().toISOString()
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        for (const row of merged) {
          const values = { clicks: row.clicks, impressions: row.impressions, avgClickPosition: row.avgClickPosition, avgImpressionPosition: row.avgImpressionPosition, syncRunId: runId, syncedAt }
          tx.insert(bingQueryStats).values({ id: crypto.randomUUID(), projectId, date: row.date, query: row.key, ...values })
            .onConflictDoUpdate({ target: [bingQueryStats.projectId, bingQueryStats.date, bingQueryStats.query], set: values })
            .run()
        }
      }, { behavior: 'immediate' })
      return merged.length
    })

    await section('pages', async () => {
      const merged = mergeWeekly(await call(() => getPageStats(credential, siteUrl)))
      const syncedAt = now().toISOString()
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        for (const row of merged) {
          const values = { clicks: row.clicks, impressions: row.impressions, avgClickPosition: row.avgClickPosition, avgImpressionPosition: row.avgImpressionPosition, syncRunId: runId, syncedAt }
          tx.insert(bingPageStats).values({ id: crypto.randomUUID(), projectId, date: row.date, page: row.key, ...values })
            .onConflictDoUpdate({ target: [bingPageStats.projectId, bingPageStats.date, bingPageStats.page], set: values })
            .run()
        }
      }, { behavior: 'immediate' })
      return merged.length
    })

    await section('crawl-stats', async () => {
      const rows = await call(() => getCrawlStats(credential, siteUrl))
      const syncedAt = now().toISOString()
      let written = 0
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        for (const row of rows) {
          const date = bingDateToDay(row.Date)
          if (!date) continue
          const values = {
            crawledPages: count(row.CrawledPages),
            inIndex: count(row.InIndex),
            crawlErrors: count(row.CrawlErrors),
            inLinks: count(row.InLinks),
            code2xx: count(row.Code2xx),
            code301: count(row.Code301),
            code302: count(row.Code302),
            code4xx: count(row.Code4xx),
            code5xx: count(row.Code5xx),
            allOtherCodes: count(row.AllOtherCodes),
            blockedByRobotsTxt: count(row.BlockedByRobotsTxt),
            connectionTimeout: count(row.ConnectionTimeout),
            containsMalware: count(row.ContainsMalware),
            dnsFailures: count(row.DnsFailures),
            syncRunId: runId,
            syncedAt,
          }
          tx.insert(bingCrawlStats).values({ id: crypto.randomUUID(), projectId, date, ...values })
            .onConflictDoUpdate({ target: [bingCrawlStats.projectId, bingCrawlStats.date], set: values })
            .run()
          written += 1
        }
      }, { behavior: 'immediate' })
      return written
    })

    await section('sitemaps', async () => {
      const top = await call(() => getFeeds(credential, siteUrl))
      const collected = new Map<string, { feed: BingFeed; parentUrl: string | null }>()
      for (const feed of top) {
        if (feed.Url) collected.set(feed.Url, { feed, parentUrl: null })
      }
      // A sitemap index's children only appear through GetFeedDetails, which
      // returns the index itself plus one row per child sitemap.
      const indexes = top.filter((feed) => /index/i.test(feed.Type ?? '')).slice(0, BING_SITEMAP_INDEX_MAX_PER_SYNC)
      for (const index of indexes) {
        const details = await call(() => getFeedDetails(credential, siteUrl, index.Url))
        for (const child of details) {
          if (!child.Url || child.Url === index.Url || collected.has(child.Url)) continue
          collected.set(child.Url, { feed: child, parentUrl: index.Url })
        }
      }
      const syncedAt = now().toISOString()
      const urls = [...collected.keys()]
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        for (const { feed, parentUrl } of collected.values()) {
          const values = {
            parentUrl,
            type: feed.Type ?? 'Unknown',
            status: feed.Status ?? 'Unknown',
            urlCount: count(feed.UrlCount),
            fileSize: count(feed.FileSize),
            compressed: feed.Compressed === true,
            submittedAt: parseBingDate(feed.Submitted ?? null),
            lastCrawledAt: parseBingDate(feed.LastCrawled ?? null),
            syncRunId: runId,
            syncedAt,
          }
          tx.insert(bingSitemaps).values({ id: crypto.randomUUID(), projectId, url: feed.Url, ...values })
            .onConflictDoUpdate({ target: [bingSitemaps.projectId, bingSitemaps.url], set: values })
            .run()
        }
        // Bing is the record: a sitemap it no longer lists is gone.
        tx.delete(bingSitemaps)
          .where(urls.length > 0
            ? and(eq(bingSitemaps.projectId, projectId), notInArray(bingSitemaps.url, urls))
            : eq(bingSitemaps.projectId, projectId))
          .run()
        // An empty list is now a real answer, not "never read".
        tx.insert(sitemapListSyncs).values({ projectId, engine: 'bing', syncedAt, syncRunId: runId })
          .onConflictDoUpdate({ target: [sitemapListSyncs.projectId, sitemapListSyncs.engine], set: { syncedAt, syncRunId: runId } })
          .run()
      }, { behavior: 'immediate' })
      return collected.size
    })

    await section('site', async (saved) => {
      const reads: Array<{ kind: BingSiteSnapshotKind; read: () => Promise<unknown> }> = [
        {
          kind: BingSiteSnapshotKinds['url-submission-quota'],
          read: async () => {
            const quota = await getUrlSubmissionQuota(credential, siteUrl)
            return { dailyQuota: count(quota?.DailyQuota), monthlyQuota: count(quota?.MonthlyQuota) }
          },
        },
        {
          kind: BingSiteSnapshotKinds['content-submission-quota'],
          read: async () => {
            const quota = await getContentSubmissionQuota(credential, siteUrl)
            return { dailyQuota: count(quota?.DailyQuota), monthlyQuota: count(quota?.MonthlyQuota) }
          },
        },
        {
          kind: BingSiteSnapshotKinds['crawl-settings'],
          read: async () => {
            const settings = await getCrawlSettings(credential, siteUrl)
            return {
              crawlBoostAvailable: settings?.CrawlBoostAvailable === true,
              crawlBoostEnabled: settings?.CrawlBoostEnabled === true,
              crawlRate: Array.isArray(settings?.CrawlRate) ? settings.CrawlRate.filter((v) => typeof v === 'number') : [],
            }
          },
        },
        {
          kind: BingSiteSnapshotKinds['crawl-issues'],
          read: async () => (await getCrawlIssues(credential, siteUrl)).map((issue) => ({
            url: issue.Url,
            httpCode: typeof issue.HttpCode === 'number' ? issue.HttpCode : null,
            inLinks: typeof issue.InLinks === 'number' ? issue.InLinks : null,
            issues: issue.Issues ?? issue.IssueType ?? null,
          })),
        },
        {
          kind: BingSiteSnapshotKinds['blocked-urls'],
          read: async () => (await getBlockedUrls(credential, siteUrl)).map((row) => ({
            url: row.Url,
            date: parseBingDate(row.Date ?? null),
            daysToExpire: typeof row.DaysToExpire === 'number' ? row.DaysToExpire : null,
            entityType: enumWord(BLOCKED_ENTITY_TYPES, row.EntityType),
            requestType: enumWord(BLOCKED_REQUEST_TYPES, row.RequestType),
          })),
        },
        {
          kind: BingSiteSnapshotKinds['page-preview-blocks'],
          read: async () => (await getActivePagePreviewBlocks(credential, siteUrl)).map(convertDates),
        },
        {
          kind: BingSiteSnapshotKinds['deep-link-blocks'],
          read: async () => (await getDeepLinkBlocks(credential, siteUrl)).map(convertDates),
        },
        {
          kind: BingSiteSnapshotKinds['query-parameters'],
          read: async () => (await getQueryParameters(credential, siteUrl)).map((row) => ({
            parameter: row.Parameter,
            isEnabled: typeof row.IsEnabled === 'boolean' ? row.IsEnabled : null,
            date: parseBingDate(row.Date ?? null),
            source: row.Source ?? null,
          })),
        },
        {
          kind: BingSiteSnapshotKinds['country-region-settings'],
          read: async () => (await getCountryRegionSettings(credential, siteUrl)).map((row) => ({
            url: row.Url,
            countryCode: row.TwoLetterIsoCountryCode,
            type: enumWord(COUNTRY_REGION_TYPES, row.Type),
            date: parseBingDate(row.Date ?? null),
          })),
        },
        {
          kind: BingSiteSnapshotKinds['fetched-urls'],
          read: async () => (await getFetchedUrls(credential, siteUrl)).map((row) => ({
            url: row.Url,
            date: parseBingDate(row.Date ?? null),
            expired: typeof row.Expired === 'boolean' ? row.Expired : null,
            fetched: typeof row.Fetched === 'boolean' ? row.Fetched : null,
          })),
        },
        {
          kind: BingSiteSnapshotKinds['connected-pages'],
          read: async () => (await getConnectedPages(credential, siteUrl)).map(convertDates),
        },
        {
          kind: BingSiteSnapshotKinds['site-roles'],
          read: async () => (await getSiteRoles(credential, siteUrl)).map((row) => ({
            site: row.Site ?? null,
            email: row.Email ?? null,
            role: enumWord(SITE_ROLES, row.Role),
            date: parseBingDate(row.Date ?? null),
            expired: typeof row.Expired === 'boolean' ? row.Expired : null,
          })),
        },
      ]

      let failed = 0
      let stored = 0
      let lastError: unknown
      for (const { kind, read } of reads) {
        let status: BingSiteSnapshotStatus = 'ok'
        let payload: unknown = null
        let error: string | null = null
        try {
          payload = await call(read)
        } catch (err) {
          if (err instanceof BingSyncThrottled || endsRun(err)) throw err
          const unauthorized = err instanceof BingApiError && err.bingErrorCode === BingErrorCodes.NotAuthorized
          status = unauthorized ? 'unauthorized' : 'failed'
          error = unauthorized
            ? `This Bing ${typeof credential === 'string' ? 'key' : 'account'} is not allowed to read this setting (owner-only).`
            : describeError(err)
          if (!unauthorized) {
            failed += 1
            lastError = err
          }
        }
        phase = OutcomePhases.persistence
        const syncedAt = now().toISOString()
        // A failed read keeps the last good payload: the operator still sees
        // what Bing said, and `status` / `error` say it could not be re-read.
        db.transaction((tx) => {
          requireRunningSync(tx, running)
          const previous = status === 'failed'
            ? tx.select({ payload: bingSiteSnapshots.payload }).from(bingSiteSnapshots)
              .where(and(eq(bingSiteSnapshots.projectId, projectId), eq(bingSiteSnapshots.kind, kind))).get()
            : undefined
          const values = { status, payload: status === 'failed' ? previous?.payload ?? null : payload, error, syncRunId: runId, syncedAt }
          tx.insert(bingSiteSnapshots).values({ id: crypto.randomUUID(), projectId, kind, ...values })
            .onConflictDoUpdate({ target: [bingSiteSnapshots.projectId, bingSiteSnapshots.kind], set: values })
            .run()
        }, { behavior: 'immediate' })
        stored += 1
        saved(stored)
      }
      if (failed > 0) {
        throw new BingSectionReadFailure(`${failed} of ${reads.length} Bing site settings could not be read`, lastError)
      }
      return stored
    })

    await section('keyword-demand', async (saved) => {
      const market: BingKeywordMarket = bingKeywordMarket(project.country, project.language)
      const tracked = db.select({ query: queries.query }).from(queries).where(eq(queries.projectId, projectId)).all()
      if (tracked.length === 0) return 0
      const cutoff = new Date(now().getTime() - BING_KEYWORD_DEMAND_REFRESH_DAYS * 86_400_000).toISOString()
      const lastSynced = new Map(db
        .select({ query: bingKeywordDemand.query, syncedAt: sql<string>`MAX(${bingKeywordDemand.syncedAt})` })
        .from(bingKeywordDemand)
        .where(and(
          eq(bingKeywordDemand.projectId, projectId),
          eq(bingKeywordDemand.country, market.country),
          eq(bingKeywordDemand.language, market.language),
        ))
        .groupBy(bingKeywordDemand.query)
        .all()
        .map((row) => [row.query, row.syncedAt] as const))
      // Never-read queries first, then the stalest.
      const due = tracked
        .map((row) => ({ query: row.query, syncedAt: lastSynced.get(row.query) ?? null }))
        .filter((row) => row.syncedAt === null || row.syncedAt < cutoff)
        .sort((a, b) => (a.syncedAt ?? '').localeCompare(b.syncedAt ?? ''))
        .slice(0, BING_KEYWORD_DEMAND_MAX_PER_SYNC)
      let written = 0
      let failures = 0
      let lastError: unknown
      for (const { query } of due) {
        let history
        try {
          history = await call(() => getKeywordHistory(credential, query, market))
        } catch (err) {
          if (err instanceof BingSyncThrottled || endsRun(err)) throw err
          failures += 1
          lastError = err
          continue
        }
        const syncedAt = now().toISOString()
        db.transaction((tx) => {
          requireRunningSync(tx, running)
          for (const week of history) {
            const date = bingDateToDay(week.Date)
            if (!date) continue
            const values = { impressions: count(week.Impressions), broadImpressions: count(week.BroadImpressions), syncRunId: runId, syncedAt }
            tx.insert(bingKeywordDemand)
              .values({ id: crypto.randomUUID(), projectId, query, country: market.country, language: market.language, date, ...values })
              .onConflictDoUpdate({
                target: [bingKeywordDemand.projectId, bingKeywordDemand.query, bingKeywordDemand.country, bingKeywordDemand.language, bingKeywordDemand.date],
                set: values,
              })
              .run()
            written += 1
          }
          // A query Bing has no volume for still records that it was read, so
          // it is not re-requested every day.
          if (history.length === 0) {
            const date = now().toISOString().slice(0, 10)
            tx.insert(bingKeywordDemand)
              .values({ id: crypto.randomUUID(), projectId, query, country: market.country, language: market.language, date, impressions: 0, broadImpressions: 0, syncRunId: runId, syncedAt })
              .onConflictDoNothing()
              .run()
          }
        }, { behavior: 'immediate' })
        saved(written)
      }
      if (failures > 0) {
        throw new BingSectionReadFailure(`${failures} of ${due.length} keyword demand reads failed; last: ${describeError(lastError)}`, lastError)
      }
      return written
    })

    await section('links', async (saved) => {
      const { written, failures, attempts, lastError } = await syncBingLinks(db, projectId, {
        now,
        readCounts: page => call(() => getLinkCounts(credential, siteUrl, page)),
        readLinks: (url, page) => call(() => getUrlLinks(credential, siteUrl, url, page)),
        endsSection: err => err instanceof BingSyncThrottled || endsRun(err),
        requireRunning: tx => requireRunningSync(tx, running),
        saved,
      })
      // Bing refusing some pages is no reason to call the sync partial every day.
      if (failures > 0) log.warn('links.pages-failed', { runId, projectId, failures, attempts, error: describeError(lastError) })
      if (failures > 0 && failures === attempts) throw new BingSectionReadFailure(`None of ${attempts} linked pages could be read; last: ${describeError(lastError)}`, lastError)
      return written
    })

    const failed = results.filter((r) => !r.ok)
    const lastFailure = [...failed].reverse().find((r) => !r.deferred)
    const status = syncFinalStatus(results.filter((r) => r.read).length, failed.length)
    const error = failed.length === 0
      ? null
      : `${throttled ? 'Bing throttled this account; stopped early. ' : ''}${failed.map((r) => `${r.section}: ${r.error}`).join('; ')}`.slice(0, 2000)
    phase = OutcomePhases.persistence
    const finished = db.update(runs).set({ status, error, finishedAt: now().toISOString() }).where(running).run()
    if (finished.changes !== 1) return syncStopped(reportOutcome)

    const rows = results.reduce((sum, r) => sum + r.rows, 0)
    const deferred = failed.filter((r) => r.deferred).length
    const idle = results.filter((r) => r.idle).length
    const skipped = deferred + idle
    const counts = { rows, items: results.length, attempts: results.length - skipped, failures: failed.length - deferred, skipped }
    log.info('sync.completed', { runId, projectId, status, rows, attemptedSections: counts.attempts, remainingSections: failed.length, deferredSections: deferred, idleSections: idle, failedSections: failed.filter((r) => !r.deferred).map((r) => r.section) })
    if (status === RunStatuses.completed) {
      reportOutcome({ status: OutcomeStatuses.succeeded, operationKind: OutcomeOperationKinds['data-refresh'], counts, diagnostics: { phase, remainingWork: 0 } })
    } else {
      reportOutcome({
        status: status === RunStatuses.partial ? OutcomeStatuses.partial : OutcomeStatuses.failed,
        operationKind: OutcomeOperationKinds['data-refresh'],
        ...runFailure(lastFailure?.cause ?? new Error(error ?? 'Bing sync failed'), throttled ? OutcomeReasonCodes.RATE_LIMITED : undefined),
        counts,
        diagnostics: buildOutcomeDiagnostics(lastFailure?.cause, { phase: lastFailure?.phase ?? OutcomePhases.unknown, remainingWork: failed.length }),
      })
    }
    return true
  } catch (err) {
    if (err instanceof SyncRunStopped) return syncStopped(reportOutcome)
    const message = describeError(err)
    const finished = db.update(runs).set({ status: RunStatuses.failed, error: message, finishedAt: now().toISOString() }).where(running).run()
    if (finished.changes !== 1) return syncStopped(reportOutcome)
    log.error('sync.failed', { runId, projectId, error: message })
    reportOutcome({ status: OutcomeStatuses.failed, operationKind: OutcomeOperationKinds['data-refresh'], ...bingRunFailure(err), diagnostics: buildOutcomeDiagnostics(err, { phase }) })
    throw err
  }
}


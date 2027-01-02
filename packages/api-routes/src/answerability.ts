import { and, count, countDistinct, desc, eq, gte, inArray, isNotNull, isNull, lte, max, min, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  AnswerabilityCoverages,
  AnswerabilitySignals,
  AnswerabilityStates,
  AnswerabilityUnits,
  IntegrationStates,
  RunKinds,
  RunStatuses,
  SentimentOutcomes,
  SeoRunStatuses,
  StatusIntegrations,
  TrafficSourceTypes,
  answerabilityDtoSchema,
  answerabilityQuerySchema,
  answerabilitySignalSchema,
  hasCurrentSentimentTemplate,
  inclusiveDayCount,
  isCalendarDate,
  shellQuote,
  storedSentimentEvaluationDefinitionSchema,
  truncateUtf16,
  validationError,
  type AnswerabilityDto,
  type AnswerabilityPeriod,
  type AnswerabilityQuery,
  type AnswerabilitySignal,
  type AnswerabilitySignalDto,
  type AnswerabilityState,
  type AnswerabilityUnit,
  type IntegrationStatusRow,
  type RunKind,
} from '@canonry/canonry-contracts'
import {
  adsConnections,
  adsInsightsDaily,
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  backlinkSummaries,
  bingTrafficDaily,
  crawlerEventsHourly,
  gaDailyTotals,
  gbpLocations,
  gbpReviews,
  googleAdsRawSnapshots,
  gscDailyTotals,
  gscDataWatermarks,
  gtmRawSnapshots,
  projects,
  queries,
  querySnapshots,
  runs,
  schedules,
  sentimentDefinitions,
  sentimentResults,
  sentimentSettings,
  sentimentWorkItems,
  seoJobs,
  seoProfiles,
  trafficSources,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { readCommonCrawlSourceState } from './backlinks-source-state.js'
import {
  bingConnection,
  gaConnection,
  gbpConnection,
  googleMarketingConnection,
  gscConnection,
  type Connection,
} from './doctor/checks/integration-sync.js'
import { RECENT_DATA_WARN_DAYS } from './doctor/checks/traffic-source.js'
import type { DoctorContext, ProjectInfo } from './doctor/types.js'
import { countGbpDailyDays, readGbpDailySpan } from './gbp-daily-metrics.js'
import { notProbeRun, notScopedRun, resolveProject } from './helpers.js'
import { hasActiveMeasurementPlan } from './run-queue.js'
import { nextRunFromSchedule, schedulerRefusal } from './schedule-utils.js'
import { projectIntegrationRows, type StatusRoutesOptions } from './status.js'

/**
 * `GET /projects/:name/answerability`: which of a project's evidence sources
 * can answer a question, for which dates, from stored data only. No provider
 * call, doctor check, crawl or write.
 *
 * Each signal says what it answers, whether it is set up and current, the
 * dates it holds, and the tools that read it. The connection and sync state
 * come from the same readers as `GET /status` and the doctor's sync checks,
 * so the three never disagree.
 */
export type AnswerabilityRoutesOptions = Omit<StatusRoutesOptions, 'getMcpHealth'>

type ProjectRow = typeof projects.$inferSelect
interface Period { from: string; to: string }
interface Span { count: number; first: string | null; last: string | null }
type SpanReader = (within?: SQL) => Span

const DAY_MS = 86_400_000
/** A scheduled check counts as missed once it is this far past due with nothing newer saved. */
const SCHEDULE_GRACE_MS = DAY_MS
/** With no schedule, a check older than this is behind. */
export const ANSWERABILITY_UNSCHEDULED_STALE_DAYS = 30
const ERROR_LIMIT = 200

const RATED_SENTIMENT_OUTCOMES = [SentimentOutcomes.favorable, SentimentOutcomes.mixed, SentimentOutcomes.unfavorable]
const RESULT_RUN_STATUSES = [RunStatuses.completed, RunStatuses.partial]
/** Sentiment work items not yet settled (`sentiment-repository.ts` counts the same set as open). */
const SENTIMENT_OPEN_WORK_STATUSES = ['pending', 'running', 'waiting-to-retry']

export const ANSWERABILITY_NOT_COVERED = 'Canonry stores only the signals listed. When none of them covers a question (for example offline sales, phone calls the Business Profile does not count, or ads on platforms other than ChatGPT and Google), Canonry has no data for it: say what is missing instead of estimating.'

interface SignalSpec {
  label: string
  unit: AnswerabilityUnit
  answers: string
  readWith: readonly string[]
  caveats: readonly string[]
}

/** What each signal answers and which tools read it. Every tool named here is checked against the MCP catalog in tests. */
export const ANSWERABILITY_SIGNAL_CATALOG: Readonly<Record<AnswerabilitySignal, SignalSpec>> = {
  'ai-answers': {
    label: 'AI answers (mentions and citations)',
    unit: AnswerabilityUnits.check,
    answers: 'Whether the AI engines this project checks name the brand in their answers (mentions) or link its site as a source (citations), which competitors and pages they name or cite, and how each changed between checks.',
    readWith: ['canonry_project_overview', 'canonry_visibility_stats', 'canonry_competitor_landscape', 'canonry_citation_urls', 'canonry_citation_social'],
    caveats: ['Only the tracked queries were asked. An engine\'s answer to any other query was never measured.'],
  },
  sentiment: {
    label: 'Sentiment (experimental)',
    unit: AnswerabilityUnits.check,
    answers: 'How AI answers describe the brand when they name it: favorable, mixed or unfavorable, with the answers behind each rating.',
    readWith: ['canonry_sentiment', 'canonry_sentiment_evidence', 'canonry_sentiment_compare'],
    caveats: ['Ratings are model-classified and experimental.'],
  },
  'search-console': {
    label: 'Google Search Console',
    unit: AnswerabilityUnits.day,
    answers: 'Google organic search clicks, impressions, click-through rate and average position by query, page and day, plus page indexing and sitemaps.',
    readWith: ['canonry_gsc_performance', 'canonry_gsc_performance_daily', 'canonry_gsc_surfaces', 'canonry_gsc_query_totals', 'canonry_gsc_top_pages', 'canonry_gsc_coverage'],
    caveats: ['Search Console data arrives a few days late, so the newest days are not stored yet.', 'Days are Pacific time, as Google reports them.'],
  },
  'google-analytics': {
    label: 'Google Analytics 4',
    unit: AnswerabilityUnits.day,
    answers: 'Site sessions, users and engagement by day, traffic source and landing page; sessions referred by AI assistants and social platforms; and conversions (the project\'s lead events plus GA4 key events).',
    readWith: ['canonry_ga_overview', 'canonry_ga_traffic', 'canonry_ga_ai_referral_history', 'canonry_ga_attribution_trend', 'canonry_ga_coverage'],
    caveats: ['Days follow the GA4 property\'s reporting time zone.', 'Conversions are the project\'s lead events plus GA4 key events; an action the site never sends to GA4 is not counted.'],
  },
  bing: {
    label: 'Bing Webmaster Tools',
    unit: AnswerabilityUnits.day,
    answers: 'Bing search clicks, impressions and position by query and page, Bingbot crawl stats, and the sitemaps Bing has for the site.',
    readWith: ['canonry_bing_traffic', 'canonry_bing_queries', 'canonry_bing_pages', 'canonry_bing_crawl_stats', 'canonry_bing_sitemaps'],
    caveats: [],
  },
  'server-traffic': {
    label: 'Server-side traffic',
    unit: AnswerabilityUnits.day,
    answers: 'From the site\'s own request logs: AI crawler hits (GPTBot, ClaudeBot and others), pages AI assistants fetched for a person, and visitors who arrived from an AI assistant, by day, page and engine.',
    readWith: ['canonry_traffic_analytics', 'canonry_traffic_events', 'canonry_traffic_referral_assessment', 'canonry_traffic_agent_journeys'],
    caveats: ['Hours are UTC.', 'Review canonry_traffic_referral_assessment for the same dates before quoting an AI referral total.'],
  },
  'business-profile': {
    label: 'Google Business Profile',
    unit: AnswerabilityUnits.day,
    answers: 'Business Profile views, calls, direction requests and website clicks by day, the searches that showed the listing, and reviews with their ratings.',
    readWith: ['canonry_gbp_summary', 'canonry_gbp_metrics', 'canonry_gbp_keywords', 'canonry_gbp_reviews'],
    caveats: ['Google reports Business Profile days late, and a day it has not reported yet is stored as 0. canonry_gbp_summary gives the last reported day (freshness.dataThroughDate).'],
  },
  'agent-readiness': {
    label: 'Agent Readiness audits',
    unit: AnswerabilityUnits.check,
    answers: 'How readable the site is for AI agents and crawlers: the readiness score, page findings, crawl coverage, internal and dead links, and what changed since the previous scan.',
    readWith: ['canonry_agent_readiness_overview', 'canonry_agent_readiness_score', 'canonry_agent_readiness_issues', 'canonry_agent_readiness_pages', 'canonry_agent_readiness_changes'],
    caveats: ['A scan covers the pages it crawled within its page budget.'],
  },
  'seo-estimates': {
    label: 'SEO estimates',
    unit: AnswerabilityUnits.check,
    answers: 'Estimates from an outside SEO data source: organic keyword rankings, search volumes, organic competitors and keyword gaps.',
    readWith: ['canonry_seo_overview', 'canonry_seo_ranked_keywords', 'canonry_seo_keyword_metrics', 'canonry_seo_competitors', 'canonry_seo_keyword_gaps'],
    caveats: ['These are outside estimates, not measurements of the site. Search Console is the measured source for Google search.'],
  },
  backlinks: {
    label: 'Backlinks (Common Crawl)',
    unit: AnswerabilityUnits.check,
    answers: 'Which domains link to the site, from Common Crawl\'s web graph releases.',
    readWith: ['canonry_backlinks_domains', 'canonry_backlinks_sources'],
    caveats: ['Common Crawl samples the web, so it misses links, and a release shows the web as it was when crawled.'],
  },
  'chatgpt-ads': {
    label: 'ChatGPT ads (OpenAI)',
    unit: AnswerabilityUnits.day,
    answers: 'ChatGPT ad campaigns: spend, impressions, clicks and conversions by day and campaign.',
    readWith: ['canonry_ads_summary', 'canonry_ads_insights', 'canonry_ads_campaigns'],
    caveats: [],
  },
  'google-ads': {
    label: 'Google Ads',
    unit: AnswerabilityUnits.check,
    answers: 'Google Ads campaign performance, conversion actions and campaign goals, from synced snapshots.',
    readWith: ['canonry_google_ads_status', 'canonry_google_ads_performance', 'canonry_google_ads_snapshots'],
    caveats: [],
  },
  'tag-manager': {
    label: 'Google Tag Manager',
    unit: AnswerabilityUnits.check,
    answers: 'Which tags and triggers the site\'s Tag Manager container fires, to check whether a conversion is tracked.',
    readWith: ['canonry_gtm_status', 'canonry_gtm_snapshots', 'canonry_conversion_tracking_integrity'],
    caveats: [],
  },
}

/** Tools Advanced projects read AI answers with, besides the catalog's. */
export const ANSWERABILITY_ADVANCED_AI_READS: readonly string[] = ['canonry_measurement_portfolio_summary', 'canonry_measurement_data_quality']

const APPROVAL = 'needs approval'
/** For an enabled schedule the scheduler cannot run. The schedule list shows it on, with nothing marked wrong; the doctor grades it. */
const REPAIR_SCHEDULE = `Repair the schedule: canonry_doctor with check schedules.cron.runnable (${APPROVAL}) gives the cause and the command.`

/** Every next step, by signal and need. Tests check each tool they name against the MCP catalog. */
export const ANSWERABILITY_NEXT_STEPS = {
  'ai-answers': {
    setUp: () => 'Add tracked queries (canonry_queries_add), then run a check (canonry_run_trigger, ' + APPROVAL + ').',
    refresh: () => 'Run a check (canonry_run_trigger, ' + APPROVAL + '), or review the check schedule (canonry_schedules_list).',
    repairSchedule: () => `${REPAIR_SCHEDULE} Then run a check (canonry_run_trigger, ${APPROVAL}).`,
  },
  sentiment: {
    setUp: () => 'An operator can turn sentiment on (canonry_sentiment_configure).',
    refresh: () => 'Ratings follow each check; canonry_sentiment_jobs shows the rating work in progress.',
  },
  'search-console': {
    setUp: () => 'Connect Search Console (canonry_gsc_connect).',
    refresh: () => `Sync Search Console (canonry_gsc_sync, ${APPROVAL}).`,
  },
  'google-analytics': {
    setUp: () => 'Connect GA4 (canonry_ga_connect).',
    refresh: () => `Sync GA4 (canonry_ga_sync, ${APPROVAL}).`,
  },
  bing: {
    setUp: () => 'Connect Bing (canonry_bing_sign_in, or canonry_bing_connect with a saved key), then select the site (canonry_bing_set_site).',
    refresh: () => `Sync Bing (canonry_bing_sync, ${APPROVAL}).`,
  },
  'server-traffic': {
    setUp: (project: string) => `Connect a traffic source (canonry_traffic_connect_cloud_run, canonry_traffic_connect_vercel or canonry_traffic_connect_wordpress; Cloudflare only from the CLI: \`canonry traffic connect cloudflare ${shellQuote(project)} --zone-id <id> --account-id <id>\`).`,
    refresh: () => `Sync the source (canonry_traffic_sync, ${APPROVAL}).`,
    /** When every source holds imported access logs, which nothing syncs. */
    refreshImported: (project: string) => `Import a newer access log (\`canonry traffic import ${shellQuote(project)} --file <path>\`, or canonry_traffic_import, ${APPROVAL}).`,
  },
  'business-profile': {
    setUp: (project: string) => `Connect Business Profile (\`canonry gbp connect ${shellQuote(project)}\`), then select locations (canonry_gbp_location_select).`,
    refresh: () => `Sync Business Profile (canonry_gbp_sync, ${APPROVAL}).`,
  },
  'agent-readiness': {
    setUp: () => `Run a scan (canonry_agent_readiness_run, ${APPROVAL}).`,
    refresh: () => `Run a scan (canonry_agent_readiness_run, ${APPROVAL}).`,
    repairSchedule: () => `${REPAIR_SCHEDULE} Then run a scan (canonry_agent_readiness_run, ${APPROVAL}).`,
  },
  'seo-estimates': {
    setUp: () => 'Save an SEO profile (canonry_seo_profile_set). A refresh is paid and needs approval.',
    refresh: () => 'Refresh SEO evidence (canonry_seo_refresh_intent, then canonry_seo_sync; paid, ' + APPROVAL + ').',
  },
  backlinks: {
    setUp: () => 'Sync a Common Crawl release for the install (`canonry backlinks sync`, a large download).',
    refresh: (project: string) => `Extract this project's backlinks (\`canonry backlinks extract ${shellQuote(project)}\`).`,
  },
  'chatgpt-ads': {
    setUp: (project: string) => `Connect the ad account with its Ads Manager SDK key (\`canonry ads connect ${shellQuote(project)} --api-key <sdk-key>\`).`,
    refresh: () => `Sync ads (canonry_ads_sync, ${APPROVAL}).`,
  },
  'google-ads': {
    setUp: (project: string) => `Connect Google Ads on the project's Conversions page, then select a customer (\`canonry google-ads select ${shellQuote(project)} --customer <customer-id>\`).`,
    refresh: () => `Sync Google Ads (canonry_google_ads_sync, ${APPROVAL}).`,
  },
  'tag-manager': {
    setUp: (project: string) => `Connect Tag Manager on the project's Conversions page, then select a container (\`canonry gtm select ${shellQuote(project)} --account <account-id> --container <container-id>\`).`,
    refresh: () => `Sync Tag Manager (canonry_gtm_sync, ${APPROVAL}).`,
  },
} as const satisfies Record<AnswerabilitySignal, { setUp: (project: string) => string; refresh: (project: string) => string; refreshImported?: (project: string) => string; repairSchedule?: () => string }>

// ---------------------------------------------------------------------------
// Small helpers

/** The calendar day of a stored date or timestamp, or null when it is not one. */
function dayOf(value: string | null | undefined): string | null {
  if (!value) return null
  const day = value.slice(0, 10)
  return isCalendarDate(day) ? day : null
}

/** A stored timestamp as an ISO instant, or null when it does not parse. */
function instantOf(value: string | null | undefined): string | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

function dayRange(from: string, to: string): string {
  return from === to ? from : `${from} to ${to}`
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function latestOf(values: readonly (string | null)[]): string | null {
  return values.reduce<string | null>((best, value) => value !== null && (best === null || value > best) ? value : best, null)
}

function earliestOf(values: readonly (string | null)[]): string | null {
  return values.reduce<string | null>((best, value) => value !== null && (best === null || value < best) ? value : best, null)
}

/** Rows whose time falls on a day inside the period, compared as calendar days. */
function withinPeriod(time: SQL, period: Period): SQL {
  const day = sql`substr(${time}, 1, 10)`
  return and(gte(day, period.from), lte(day, period.to))!
}

function spanOf(row: { count: number | null; first: string | null; last: string | null } | undefined): Span {
  return { count: Number(row?.count ?? 0), first: row?.first ?? null, last: row?.last ?? null }
}

// ---------------------------------------------------------------------------
// Coverage of a requested period

function dailyPeriod(from: string | null, to: string | null, period: Period): AnswerabilityPeriod {
  if (!from || !to) return { coverage: AnswerabilityCoverages.none, checks: null, note: 'Nothing is stored.' }
  if (to < period.from || from > period.to) {
    return { coverage: AnswerabilityCoverages.none, checks: null, note: `Stored data covers ${dayRange(from, to)}, outside this period.` }
  }
  const missing: string[] = []
  if (from > period.from) missing.push(dayRange(period.from, shiftDay(from, -1)))
  if (to < period.to) missing.push(dayRange(shiftDay(to, 1), period.to))
  if (missing.length === 0) return { coverage: AnswerabilityCoverages.full, checks: null, note: `Stored data covers the whole period (stored: ${dayRange(from, to)}).` }
  return {
    coverage: AnswerabilityCoverages.partial,
    checks: null,
    note: `Stored data covers ${dayRange(from, to)}, so ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing.`,
  }
}

function checkPeriod(all: Span, inPeriod: Span): AnswerabilityPeriod {
  if (inPeriod.count === 0) {
    const stored = all.count === 0 ? 'Nothing is stored.' : `Stored checks run from ${dayOf(all.first)} to ${dayOf(all.last)}.`
    return { coverage: AnswerabilityCoverages.none, checks: 0, note: `No check in this period. ${stored}` }
  }
  if (inPeriod.count === 1) {
    return { coverage: AnswerabilityCoverages.full, checks: 1, note: `One check in this period (${dayOf(inPeriod.last)}). A change within the period needs two.` }
  }
  return { coverage: AnswerabilityCoverages.full, checks: inPeriod.count, note: `${inPeriod.count} checks in this period, from ${dayOf(inPeriod.first)} to ${dayOf(inPeriod.last)}.` }
}

// ---------------------------------------------------------------------------
// Freshness of checks

/**
 * Whether the latest check's age makes it behind. A schedule that runs is
 * judged by its missed checks instead, and one the scheduler cannot run counts
 * as none. Proved in `scripts/proofs/http.mjs`.
 */
function staleByAge(runs: boolean, enabled: boolean, ageDays: number, limitDays: number | null): 'current' | 'cannot-run' | 'unscheduled' {
  if (runs || limitDays === null || ageDays <= limitDays) return 'current'
  return enabled ? 'cannot-run' : 'unscheduled'
}

/**
 * Why a series of checks is behind, or null when it is current. With an
 * enabled schedule, a check is behind once a scheduled one is a day past due
 * with nothing newer saved. Without one, after `unscheduledStaleDays`, or
 * never when that is null. An enabled schedule the scheduler cannot run (a
 * stored cron or calendar it cannot read, a cron no time matches, an unknown
 * zone) has no next run. `broken` marks one: the doctor grades it, and
 * repairing it comes first.
 */
function checkStaleness(db: DatabaseClient, projectId: string, kind: RunKind, lastAt: string, now: Date, unscheduledStaleDays: number | null, noun = 'check'): { reason: string; broken: boolean } | null {
  const enabled = db.select().from(schedules)
    .where(and(eq(schedules.projectId, projectId), eq(schedules.kind, kind), eq(schedules.enabled, true)))
    .all()
  let runs = false
  for (const schedule of enabled) {
    const since = latestOf([lastAt, instantOf(schedule.enabledAt), instantOf(schedule.createdAt)]) ?? lastAt
    const due = schedulerRefusal(schedule) ? null : nextRunFromSchedule(schedule, new Date(since))
    if (!due) continue
    runs = true
    if (now.getTime() - Date.parse(due) > SCHEDULE_GRACE_MS) {
      return { reason: `A scheduled ${noun} was due ${dayOf(due)}, and none has finished since ${dayOf(lastAt)}.`, broken: false }
    }
  }
  const ageDays = Math.floor((now.getTime() - Date.parse(lastAt)) / DAY_MS)
  const standing = staleByAge(runs, enabled.length > 0, ageDays, unscheduledStaleDays)
  if (standing === 'current') return null
  const age = `${plural(ageDays, 'day')} old (${dayOf(lastAt)})`
  return standing === 'cannot-run'
    ? { reason: `The enabled schedule cannot run, and the latest ${noun} is ${age}.`, broken: true }
    : { reason: `No ${noun} is scheduled, and the latest is ${age}.`, broken: false }
}

// ---------------------------------------------------------------------------
// Synced integrations

interface Graded {
  state: AnswerabilityState
  reason: string | null
  nextStep: string | null
  lastUpdatedAt: string | null
}

const READY = (lastUpdatedAt: string | null): Graded => ({ state: AnswerabilityStates.ready, reason: null, nextStep: null, lastUpdatedAt })

function notConnectedReason(label: string, connection: Connection): string {
  if (connection.state === 'store-unavailable') return `${label} is not available on this Canonry host.`
  if (connection.state === 'no-selected-locations') return `${label} is connected, but no location is selected.`
  return `${label} is not connected for this project.`
}

/**
 * Grades a synced integration from its connection, its `GET /status` row and
 * what is stored. A disconnected source with stored data is `stale`: its old
 * data can still answer questions about the past.
 */
function gradeSynced(input: {
  label: string
  connection: Connection
  row: IntegrationStatusRow | undefined
  /** The last stored day (or snapshot day); null when no dated data is stored. */
  storedThrough: string | null
  /** Defaults to `storedThrough !== null`; true when undated data (reviews) is stored. */
  hasData?: boolean
  /** How the end of stored data reads, for snapshot sources. */
  endsAt?: (through: string) => string
  setUp: string
  refresh: string
}): Graded {
  const { label, connection, row, storedThrough } = input
  const hasData = input.hasData ?? storedThrough !== null
  const ends = storedThrough === null ? null : (input.endsAt ?? (through => `stored data ends ${through}`))(storedThrough)
  const lastUpdatedAt = instantOf(row?.lastSuccessAt)
  if (connection.state !== 'connected') {
    if (hasData) return { state: AnswerabilityStates.stale, reason: `${notConnectedReason(label, connection)} Earlier data stays stored${ends ? `; ${ends}` : ''}.`, nextStep: input.setUp, lastUpdatedAt }
    return { state: AnswerabilityStates['not-set-up'], reason: notConnectedReason(label, connection), nextStep: input.setUp, lastUpdatedAt: null }
  }
  if (row?.state === IntegrationStates.failing) {
    const error = row.latestError ? ` Latest error: ${truncateUtf16(row.latestError, ERROR_LIMIT)}` : ''
    return { state: AnswerabilityStates.failing, reason: `The last ${plural(row.consecutiveFailures, 'sync')} failed${ends ? `, so ${ends}` : ''}.${error}`, nextStep: `Fix the cause the error names, then: ${input.refresh}`, lastUpdatedAt }
  }
  if (!hasData) {
    const reason = !row || row.state === IntegrationStates['never-synced'] ? 'No sync has run yet.' : 'Synced, but nothing is stored yet.'
    return { state: AnswerabilityStates.empty, reason, nextStep: input.refresh, lastUpdatedAt }
  }
  if (row?.state === IntegrationStates.stale) {
    const lastSync = dayOf(row.lastSuccessAt)
    const parts = [ends, lastSync ? `the last successful sync was ${lastSync}` : null].filter((part): part is string => part !== null)
    const reason = parts.length > 0 ? `Behind: ${parts.join(', and ')}.` : 'Behind: no recent successful sync.'
    return { state: AnswerabilityStates.stale, reason, nextStep: input.refresh, lastUpdatedAt }
  }
  return READY(lastUpdatedAt)
}

// ---------------------------------------------------------------------------
// Readers

interface ReadContext {
  db: DatabaseClient
  project: ProjectRow
  doctor: DoctorContext
  info: ProjectInfo
  rows: IntegrationStatusRow[]
  period: Period | null
  now: Date
}

interface SignalRead {
  graded: Graded
  scope: string | null
  from: string | null
  to: string | null
  checks: number | null
  period: AnswerabilityPeriod | null
  readWith?: readonly string[]
  caveats?: readonly string[]
}

function dailyRead(ctx: ReadContext, graded: Graded, from: string | null, to: string | null, scope: string | null = null): SignalRead {
  return { graded, scope, from, to, checks: null, period: ctx.period ? dailyPeriod(from, to, ctx.period) : null }
}

function checksRead(ctx: ReadContext, graded: Graded, read: SpanReader, time: SQL, scope: string | null = null, all = read()): SignalRead {
  return {
    graded,
    scope,
    from: dayOf(all.first),
    to: dayOf(all.last),
    checks: all.count,
    period: ctx.period ? checkPeriod(all, read(withinPeriod(time, ctx.period))) : null,
  }
}

function statusRow(ctx: ReadContext, integration: IntegrationStatusRow['integration']): IntegrationStatusRow | undefined {
  return ctx.rows.find(row => row.integration === integration)
}

function dailySpan(db: DatabaseClient, table: typeof gaDailyTotals | typeof gscDailyTotals | typeof bingTrafficDaily | typeof adsInsightsDaily, projectId: string): { from: string | null; to: string | null } {
  const row = db.select({ from: min(table.date), to: max(table.date) }).from(table).where(eq(table.projectId, projectId)).get()
  return { from: dayOf(row?.from), to: dayOf(row?.to) }
}

const checkTime = sql<string>`coalesce(${runs.finishedAt}, ${runs.createdAt})`

/** Whole-project checks of one kind that saved results: probes and spot checks excluded, sibling location runs counted once. */
function runChecks(ctx: ReadContext, kind: RunKind): SpanReader {
  return within => spanOf(ctx.db.select({ count: countDistinct(runs.createdAt), first: min(checkTime), last: max(checkTime) })
    .from(runs)
    .where(and(eq(runs.projectId, ctx.project.id), eq(runs.kind, kind), inArray(runs.status, RESULT_RUN_STATUSES), notProbeRun(), notScopedRun(), within))
    .get())
}

/** The engines (provider ids) whose answers the latest whole-project check saved. */
function latestCheckEngines(ctx: ReadContext): string[] {
  const latest = ctx.db.select({ createdAt: runs.createdAt }).from(runs)
    .where(and(eq(runs.projectId, ctx.project.id), eq(runs.kind, RunKinds['answer-visibility']), inArray(runs.status, RESULT_RUN_STATUSES), notProbeRun(), notScopedRun()))
    .orderBy(desc(runs.createdAt)).limit(1).get()
  if (!latest) return []
  // The check's sibling runs first, then their answers by run id, so the read
  // stays on the run index however many answers the project stores.
  const runIds = ctx.db.select({ id: runs.id }).from(runs)
    .where(and(eq(runs.projectId, ctx.project.id), eq(runs.kind, RunKinds['answer-visibility']), eq(runs.createdAt, latest.createdAt), notProbeRun(), notScopedRun()))
    .all().map(row => row.id)
  const rows = ctx.db.selectDistinct({ provider: querySnapshots.provider }).from(querySnapshots)
    .where(inArray(querySnapshots.runId, runIds))
    .all()
  return rows.map(row => row.provider).sort()
}

function readAiAnswers(ctx: ReadContext): SignalRead {
  const advanced = hasActiveMeasurementPlan(ctx.db, ctx.project.id)
  const trackedQueries = advanced ? null : ctx.db.select({ value: count() }).from(queries).where(eq(queries.projectId, ctx.project.id)).get()?.value ?? 0
  const read = runChecks(ctx, RunKinds['answer-visibility'])
  const all = read()
  const steps = ANSWERABILITY_NEXT_STEPS['ai-answers']
  const lastAt = instantOf(all.last)
  const engines = latestCheckEngines(ctx)
  const plan = advanced ? 'Advanced measurement plan' : `Simple project with ${plural(trackedQueries ?? 0, 'tracked query', 'tracked queries')}`
  const scope = engines.length > 0 ? `${plan}; the latest check asked ${engines.join(', ')}.` : `${plan}.`
  let graded: Graded
  if (!lastAt) {
    graded = !advanced && trackedQueries === 0
      ? { state: AnswerabilityStates['not-set-up'], reason: 'The project tracks no queries.', nextStep: steps.setUp(), lastUpdatedAt: null }
      : { state: AnswerabilityStates.empty, reason: 'No check has finished yet.', nextStep: steps.refresh(), lastUpdatedAt: null }
  } else {
    const stale = checkStaleness(ctx.db, ctx.project.id, RunKinds['answer-visibility'], lastAt, ctx.now, ANSWERABILITY_UNSCHEDULED_STALE_DAYS)
    graded = stale ? { state: AnswerabilityStates.stale, reason: stale.reason, nextStep: stale.broken ? steps.repairSchedule() : steps.refresh(), lastUpdatedAt: lastAt } : READY(lastAt)
  }
  return {
    ...checksRead(ctx, graded, read, checkTime, scope, all),
    readWith: advanced ? [...ANSWERABILITY_SIGNAL_CATALOG['ai-answers'].readWith, ...ANSWERABILITY_ADVANCED_AI_READS] : ANSWERABILITY_SIGNAL_CATALOG['ai-answers'].readWith,
  }
}

/** The rating worker sends nothing under a definition frozen by an earlier evaluator template. */
function ratesNewChecks(storedDefinition: unknown): boolean {
  const definition = storedSentimentEvaluationDefinitionSchema.safeParse(storedDefinition)
  return definition.success && hasCurrentSentimentTemplate(definition.data)
}

function readSentiment(ctx: ReadContext): SignalRead {
  const settings = ctx.db.select({ enabled: sentimentSettings.enabled, installSuspended: sentimentSettings.installSuspended, definition: sentimentDefinitions.definition })
    .from(sentimentSettings).leftJoin(sentimentDefinitions, eq(sentimentDefinitions.id, sentimentSettings.evaluationDefinitionId))
    .where(eq(sentimentSettings.projectId, ctx.project.id)).get()
  const read: SpanReader = within => spanOf(ctx.db.select({ count: countDistinct(runs.createdAt), first: min(checkTime), last: max(checkTime) })
    .from(runs)
    .innerJoin(sentimentWorkItems, and(eq(sentimentWorkItems.runId, runs.id), eq(sentimentWorkItems.projectId, ctx.project.id)))
    .innerJoin(sentimentResults, eq(sentimentResults.workItemId, sentimentWorkItems.id))
    .where(and(eq(runs.projectId, ctx.project.id), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun(), inArray(sentimentResults.outcome, RATED_SENTIMENT_OUTCOMES), within))
    .get())
  const all = read()
  const steps = ANSWERABILITY_NEXT_STEPS.sentiment
  const enabled = settings?.enabled === true && settings.installSuspended !== true
  const lastAt = instantOf(all.last)
  let graded: Graded
  if (!enabled) {
    const off = settings?.installSuspended ? 'Sentiment is suspended on this install.' : 'Sentiment is off for this project.'
    graded = lastAt
      ? { state: AnswerabilityStates.stale, reason: `${off} Earlier ratings stay stored; the latest rated check is from ${dayOf(lastAt)}.`, nextStep: steps.setUp(), lastUpdatedAt: lastAt }
      : { state: AnswerabilityStates['not-set-up'], reason: off, nextStep: steps.setUp(), lastUpdatedAt: null }
  } else if (!ratesNewChecks(settings.definition)) {
    const waiting = 'The sentiment evaluator changed, so new checks are not rated until sentiment is turned on again.'
    graded = lastAt
      ? { state: AnswerabilityStates.stale, reason: `${waiting} Earlier ratings stay stored; the latest rated check is from ${dayOf(lastAt)}.`, nextStep: steps.setUp(), lastUpdatedAt: lastAt }
      : { state: AnswerabilityStates.empty, reason: waiting, nextStep: steps.setUp(), lastUpdatedAt: null }
  } else if (!lastAt) {
    graded = { state: AnswerabilityStates.empty, reason: 'No check has been rated yet.', nextStep: steps.refresh(), lastUpdatedAt: null }
  } else {
    // A check whose answers never name the brand has nothing to rate, so an
    // unrated latest check is not behind; open rating work is.
    const open = ctx.db.select({ value: count() }).from(sentimentWorkItems)
      .where(and(eq(sentimentWorkItems.projectId, ctx.project.id), inArray(sentimentWorkItems.status, SENTIMENT_OPEN_WORK_STATUSES)))
      .get()?.value ?? 0
    graded = open > 0
      ? { state: AnswerabilityStates.stale, reason: `${plural(open, 'answer')} ${open === 1 ? 'is' : 'are'} still waiting for a rating; the latest rated check is from ${dayOf(lastAt)}.`, nextStep: steps.refresh(), lastUpdatedAt: lastAt }
      : READY(lastAt)
  }
  return checksRead(ctx, graded, read, checkTime, null, all)
}

function readSearchConsole(ctx: ReadContext): SignalRead {
  const span = dailySpan(ctx.db, gscDailyTotals, ctx.project.id)
  const watermark = ctx.db.select({ through: gscDataWatermarks.dataThroughDate }).from(gscDataWatermarks)
    .where(eq(gscDataWatermarks.projectId, ctx.project.id)).limit(1).get()
  // The watermark advances on zero-impression days too, so it ends the series.
  const to = latestOf([span.to, dayOf(watermark?.through)])
  const from = span.from ?? to
  const steps = ANSWERABILITY_NEXT_STEPS['search-console']
  const graded = gradeSynced({ label: 'Search Console', connection: gscConnection(ctx.doctor, ctx.info), row: statusRow(ctx, StatusIntegrations.gsc), storedThrough: to, setUp: steps.setUp(), refresh: steps.refresh() })
  return dailyRead(ctx, graded, from, to)
}

function readGoogleAnalytics(ctx: ReadContext): SignalRead {
  const span = dailySpan(ctx.db, gaDailyTotals, ctx.project.id)
  const steps = ANSWERABILITY_NEXT_STEPS['google-analytics']
  const graded = gradeSynced({ label: 'GA4', connection: gaConnection(ctx.doctor, ctx.info), row: statusRow(ctx, StatusIntegrations.ga), storedThrough: span.to, setUp: steps.setUp(), refresh: steps.refresh() })
  return dailyRead(ctx, graded, span.from, span.to)
}

function readBing(ctx: ReadContext): SignalRead {
  const span = dailySpan(ctx.db, bingTrafficDaily, ctx.project.id)
  const steps = ANSWERABILITY_NEXT_STEPS.bing
  const graded = gradeSynced({ label: 'Bing Webmaster Tools', connection: bingConnection(ctx.doctor, ctx.info), row: statusRow(ctx, StatusIntegrations['bing-search']), storedThrough: span.to, setUp: steps.setUp(), refresh: steps.refresh() })
  return dailyRead(ctx, graded, span.from, span.to)
}

function readServerTraffic(ctx: ReadContext): SignalRead {
  const tables = [crawlerEventsHourly, aiUserFetchEventsHourly, aiReferralEventsHourly] as const
  const spans = tables.map(table => ctx.db.select({ first: min(table.tsHour), last: max(table.tsHour) }).from(table).where(eq(table.projectId, ctx.project.id)).get())
  const firstHour = earliestOf(spans.map(span => span?.first ?? null))
  const lastHour = latestOf(spans.map(span => span?.last ?? null))
  const from = dayOf(firstHour)
  const to = dayOf(lastHour)
  const sources = ctx.db.select({ id: trafficSources.id, sourceType: trafficSources.sourceType, displayName: trafficSources.displayName, lastSyncedAt: trafficSources.lastSyncedAt })
    .from(trafficSources).where(and(eq(trafficSources.projectId, ctx.project.id), isNull(trafficSources.archivedAt))).all()
  const rows = ctx.rows.filter(row => row.integration === StatusIntegrations.traffic)
  const steps = ANSWERABILITY_NEXT_STEPS['server-traffic']
  const refresh = sources.length > 0 && sources.every(source => source.sourceType === TrafficSourceTypes['generic-log'])
    ? steps.refreshImported(ctx.project.name)
    : steps.refresh()
  const lastUpdatedAt = latestOf(sources.map(source => instantOf(source.lastSyncedAt))) ?? instantOf(lastHour)
  let graded: Graded
  if (sources.length === 0) {
    graded = to
      ? { state: AnswerabilityStates.stale, reason: `No traffic source is connected now. Stored events end ${to}.`, nextStep: steps.setUp(ctx.project.name), lastUpdatedAt }
      : { state: AnswerabilityStates['not-set-up'], reason: 'No server-side traffic source is connected.', nextStep: steps.setUp(ctx.project.name), lastUpdatedAt: null }
  } else if (rows.length > 0 && rows.every(row => row.state === IntegrationStates.failing)) {
    const error = rows.map(row => row.latestError).find(Boolean)
    graded = { state: AnswerabilityStates.failing, reason: `Every traffic source's last syncs failed${to ? `, so stored events end ${to}` : ''}.${error ? ` Latest error: ${truncateUtf16(error, ERROR_LIMIT)}` : ''}`, nextStep: `Fix the cause the error names, then: ${refresh}`, lastUpdatedAt }
  } else if (!lastHour) {
    graded = { state: AnswerabilityStates.empty, reason: 'No crawler, AI fetch or AI referral event is stored yet.', nextStep: refresh, lastUpdatedAt }
  } else if (ctx.now.getTime() - Date.parse(lastHour) > RECENT_DATA_WARN_DAYS * DAY_MS) {
    graded = { state: AnswerabilityStates.stale, reason: `The newest stored event is from ${to}, more than ${RECENT_DATA_WARN_DAYS} days ago.`, nextStep: refresh, lastUpdatedAt }
  } else {
    graded = READY(lastUpdatedAt)
  }
  const scope = sources.length > 0 ? `${plural(sources.length, 'source')}: ${sources.map(source => `${source.displayName} (${source.sourceType})`).join(', ')}.` : null
  const caveats = sources.some(source => source.sourceType === TrafficSourceTypes.wordpress)
    ? [...ANSWERABILITY_SIGNAL_CATALOG['server-traffic'].caveats, 'The WordPress plugin misses page views a full-page cache or CDN serves before WordPress runs.']
    : ANSWERABILITY_SIGNAL_CATALOG['server-traffic'].caveats
  return { ...dailyRead(ctx, graded, from, to, scope), caveats }
}

/**
 * Google sends a Business Profile every day, zeros included, so a day with no
 * row is missing. A long pause between syncs, or a location selected later,
 * leaves days out that the first and last stored day hide.
 */
function profilePeriod(ctx: ReadContext, locationNames: readonly string[], span: { from: string | null; to: string | null }, period: Period): AnswerabilityPeriod {
  const ends = dailyPeriod(span.from, span.to, period)
  if (!span.from || !span.to || ends.coverage === AnswerabilityCoverages.none) return ends
  const from = span.from > period.from ? span.from : period.from
  const to = span.to < period.to ? span.to : period.to
  const days = countGbpDailyDays(ctx.db, { projectId: ctx.project.id, locationNames }, from, to)
  const complete = days.filter(stored => stored === inclusiveDayCount(from, to)).length
  if (complete === locationNames.length) return ends
  const stored = `stored: ${dayRange(span.from, span.to)}`
  const gaps = `${locationNames.length - complete} of ${plural(locationNames.length, 'selected location')}`
  return days.length === 0
    ? { coverage: AnswerabilityCoverages.none, checks: null, note: `No day in this period is stored (${stored}, with gaps).` }
    : { coverage: AnswerabilityCoverages.partial, checks: null, note: ends.coverage === AnswerabilityCoverages.partial ? `${ends.note} Inside that range, some days are missing for ${gaps}.` : `Some days in this period are missing for ${gaps} (${stored}).` }
}

function readBusinessProfile(ctx: ReadContext): SignalRead {
  const locationNames = ctx.db.select({ name: gbpLocations.locationName }).from(gbpLocations)
    .where(and(eq(gbpLocations.projectId, ctx.project.id), eq(gbpLocations.selected, true))).all().map(row => row.name)
  const selected = locationNames.length
  const span = readGbpDailySpan(ctx.db, { projectId: ctx.project.id, locationNames })
  const reviews = ctx.db.select({ value: count() }).from(gbpReviews).where(eq(gbpReviews.projectId, ctx.project.id)).get()?.value ?? 0
  const steps = ANSWERABILITY_NEXT_STEPS['business-profile']
  // Reviews alone answer review questions, so they count as stored data.
  const graded = gradeSynced({ label: 'Business Profile', connection: gbpConnection(ctx.doctor, ctx.info), row: statusRow(ctx, StatusIntegrations.gbp), storedThrough: span.to, hasData: span.to !== null || reviews > 0, setUp: steps.setUp(ctx.project.name), refresh: steps.refresh() })
  const scope = selected > 0 || reviews > 0 ? `${plural(selected, 'location')} selected; ${plural(reviews, 'review')} stored.` : null
  return { graded, scope, ...span, checks: null, period: ctx.period ? profilePeriod(ctx, locationNames, span, ctx.period) : null }
}

function readAgentReadiness(ctx: ReadContext): SignalRead {
  const read = runChecks(ctx, RunKinds['site-audit'])
  const all = read()
  const steps = ANSWERABILITY_NEXT_STEPS['agent-readiness']
  const lastAt = instantOf(all.last)
  let graded: Graded
  if (!lastAt) {
    graded = { state: AnswerabilityStates.empty, reason: 'No scan has finished yet.', nextStep: steps.setUp(), lastUpdatedAt: null }
  } else {
    const stale = checkStaleness(ctx.db, ctx.project.id, RunKinds['site-audit'], lastAt, ctx.now, ANSWERABILITY_UNSCHEDULED_STALE_DAYS, 'scan')
    graded = stale ? { state: AnswerabilityStates.stale, reason: stale.reason, nextStep: stale.broken ? steps.repairSchedule() : steps.refresh(), lastUpdatedAt: lastAt } : READY(lastAt)
  }
  return checksRead(ctx, graded, read, checkTime, null, all)
}

function readSeoEstimates(ctx: ReadContext): SignalRead {
  const profiles = ctx.db.select({ value: count() }).from(seoProfiles).where(eq(seoProfiles.projectId, ctx.project.id)).get()?.value ?? 0
  const finished = sql<string>`${seoJobs.finishedAt}`
  const read: SpanReader = within => spanOf(ctx.db.select({ count: count(), first: min(seoJobs.finishedAt), last: max(seoJobs.finishedAt) })
    .from(seoJobs)
    .where(and(eq(seoJobs.projectId, ctx.project.id), isNotNull(seoJobs.runId), isNotNull(seoJobs.finishedAt), inArray(seoJobs.status, [SeoRunStatuses.completed, SeoRunStatuses.partial]), within))
    .get())
  const all = read()
  const steps = ANSWERABILITY_NEXT_STEPS['seo-estimates']
  const lastAt = instantOf(all.last)
  let graded: Graded
  if (!lastAt) {
    graded = profiles === 0
      ? { state: AnswerabilityStates['not-set-up'], reason: 'The project has no SEO profile.', nextStep: steps.setUp(), lastUpdatedAt: null }
      : { state: AnswerabilityStates.empty, reason: 'No SEO refresh has finished yet.', nextStep: steps.refresh(), lastUpdatedAt: null }
  } else {
    // Refreshes are paid and explicit, so only a missed scheduled one makes them behind.
    const stale = checkStaleness(ctx.db, ctx.project.id, RunKinds['seo-sync'], lastAt, ctx.now, null, 'refresh')
    graded = stale ? { state: AnswerabilityStates.stale, reason: stale.reason, nextStep: steps.refresh(), lastUpdatedAt: lastAt } : READY(lastAt)
  }
  const scope = profiles > 0 ? `${plural(profiles, 'saved profile')}.` : null
  return checksRead(ctx, graded, read, finished, scope, all)
}

function readBacklinks(ctx: ReadContext): SignalRead {
  const source = readCommonCrawlSourceState(ctx.db, ctx.project.id)
  const queriedAt = sql<string>`${backlinkSummaries.queriedAt}`
  const read: SpanReader = within => spanOf(ctx.db.select({ count: count(), first: min(backlinkSummaries.queriedAt), last: max(backlinkSummaries.queriedAt) })
    .from(backlinkSummaries)
    .where(and(eq(backlinkSummaries.projectId, ctx.project.id), within))
    .get())
  const all = read()
  const latest = ctx.db.select({ release: backlinkSummaries.release }).from(backlinkSummaries)
    .where(eq(backlinkSummaries.projectId, ctx.project.id)).orderBy(desc(backlinkSummaries.queriedAt)).limit(1).get()
  const steps = ANSWERABILITY_NEXT_STEPS.backlinks
  const lastAt = instantOf(all.last)
  let graded: Graded
  if (all.count > 0) graded = READY(lastAt)
  else if (!source.hasReadyRelease) graded = { state: AnswerabilityStates['not-set-up'], reason: 'No Common Crawl release has been synced on this install.', nextStep: steps.setUp(), lastUpdatedAt: null }
  else graded = { state: AnswerabilityStates.empty, reason: 'A Common Crawl release is synced, but this project\'s backlinks were not extracted yet.', nextStep: steps.refresh(ctx.project.name), lastUpdatedAt: null }
  return checksRead(ctx, graded, read, queriedAt, latest ? `Latest release: ${latest.release}.` : null, all)
}

function readChatgptAds(ctx: ReadContext): SignalRead {
  const connection = ctx.db.select({ id: adsConnections.id, displayName: adsConnections.displayName }).from(adsConnections).where(eq(adsConnections.projectId, ctx.project.id)).limit(1).get()
  const span = dailySpan(ctx.db, adsInsightsDaily, ctx.project.id)
  const steps = ANSWERABILITY_NEXT_STEPS['chatgpt-ads']
  const graded = gradeSynced({
    label: 'ChatGPT ads',
    connection: connection ? { state: 'connected', since: null } : { state: 'not-connected' },
    row: statusRow(ctx, StatusIntegrations.ads),
    storedThrough: span.to,
    setUp: steps.setUp(ctx.project.name),
    refresh: steps.refresh(),
  })
  return dailyRead(ctx, graded, span.from, span.to, connection?.displayName ? `Ad account: ${connection.displayName}.` : null)
}

function readSnapshots(ctx: ReadContext, signal: typeof AnswerabilitySignals['google-ads'] | typeof AnswerabilitySignals['tag-manager']): SignalRead {
  const googleAds = signal === AnswerabilitySignals['google-ads']
  const table = googleAds ? googleAdsRawSnapshots : gtmRawSnapshots
  const capturedAt = sql<string>`${table.capturedAt}`
  // One sync stores several snapshot kinds, so a check is one sync run.
  const read: SpanReader = within => spanOf(ctx.db.select({ count: countDistinct(table.runId), first: min(table.capturedAt), last: max(table.capturedAt) })
    .from(table)
    .where(and(eq(table.projectId, ctx.project.id), within))
    .get())
  const all = read()
  const steps = ANSWERABILITY_NEXT_STEPS[signal]
  const graded = gradeSynced({
    label: googleAds ? 'Google Ads' : 'Tag Manager',
    connection: googleMarketingConnection(googleAds ? 'googleAds' : 'gtm')(ctx.doctor),
    row: statusRow(ctx, googleAds ? StatusIntegrations['google-ads'] : StatusIntegrations.gtm),
    storedThrough: dayOf(all.last),
    endsAt: through => `the latest snapshot is from ${through}`,
    setUp: steps.setUp(ctx.project.name),
    refresh: steps.refresh(),
  })
  return checksRead(ctx, graded, read, capturedAt, null, all)
}

const READERS: Record<AnswerabilitySignal, (ctx: ReadContext) => SignalRead> = {
  'ai-answers': readAiAnswers,
  sentiment: readSentiment,
  'search-console': readSearchConsole,
  'google-analytics': readGoogleAnalytics,
  bing: readBing,
  'server-traffic': readServerTraffic,
  'business-profile': readBusinessProfile,
  'agent-readiness': readAgentReadiness,
  'seo-estimates': readSeoEstimates,
  backlinks: readBacklinks,
  'chatgpt-ads': readChatgptAds,
  'google-ads': ctx => readSnapshots(ctx, AnswerabilitySignals['google-ads']),
  'tag-manager': ctx => readSnapshots(ctx, AnswerabilitySignals['tag-manager']),
}

// ---------------------------------------------------------------------------
// The read

export function readAnswerability(opts: AnswerabilityRoutesOptions, project: ProjectRow, query: AnswerabilityQuery, now: Date = new Date()): AnswerabilityDto {
  const info: ProjectInfo = { id: project.id, name: project.name, displayName: project.displayName, canonicalDomain: project.canonicalDomain }
  const ctx: ReadContext = {
    db: opts.db,
    project,
    info,
    doctor: {
      db: opts.db,
      project: info,
      googleConnectionStore: opts.googleConnectionStore,
      bingConnectionStore: opts.bingConnectionStore,
      ga4CredentialStore: opts.ga4CredentialStore,
      getGoogleMarketingDoctorInput: opts.getGoogleMarketingDoctorInput,
    },
    rows: projectIntegrationRows(opts, project),
    period: query.from && query.to ? { from: query.from, to: query.to } : null,
    now,
  }
  const wanted = new Set(query.signals ?? answerabilitySignalSchema.options)
  const signals: AnswerabilitySignalDto[] = answerabilitySignalSchema.options.filter(signal => wanted.has(signal)).map(signal => {
    const spec = ANSWERABILITY_SIGNAL_CATALOG[signal]
    const read = READERS[signal](ctx)
    return {
      signal,
      label: spec.label,
      answers: spec.answers,
      state: read.graded.state,
      reason: read.graded.reason,
      scope: read.scope,
      stored: { unit: spec.unit, from: read.from, to: read.to, checks: read.checks },
      lastUpdatedAt: read.graded.lastUpdatedAt,
      period: read.period,
      nextStep: read.graded.nextStep,
      readWith: [...(read.readWith ?? spec.readWith)],
      caveats: [...(read.caveats ?? spec.caveats)],
    }
  })
  const tally = (state: AnswerabilityState) => signals.filter(item => item.state === state).length
  return answerabilityDtoSchema.parse({
    project: project.name,
    generatedAt: now.toISOString(),
    period: ctx.period,
    summary: {
      ready: tally(AnswerabilityStates.ready),
      stale: tally(AnswerabilityStates.stale),
      failing: tally(AnswerabilityStates.failing),
      empty: tally(AnswerabilityStates.empty),
      notSetUp: tally(AnswerabilityStates['not-set-up']),
    },
    signals,
    notCovered: ANSWERABILITY_NOT_COVERED,
  })
}

/** `signals=a,b` from a query string, or the repeated form. */
function parseSignalsParam(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined
  const parts = (Array.isArray(value) ? value : [value]).flatMap(part => part.split(',')).map(part => part.trim()).filter(Boolean)
  return parts
}

export async function answerabilityRoutes(app: FastifyInstance, opts: AnswerabilityRoutesOptions) {
  app.get<{ Params: { name: string }; Querystring: { from?: string; to?: string; signals?: string | string[] } }>('/projects/:name/answerability', async (request) => {
    const project = resolveProject(opts.db, request.params.name)
    const parsed = answerabilityQuerySchema.safeParse({
      ...(request.query.from !== undefined ? { from: request.query.from } : {}),
      ...(request.query.to !== undefined ? { to: request.query.to } : {}),
      ...(request.query.signals !== undefined ? { signals: parseSignalsParam(request.query.signals) } : {}),
    })
    if (!parsed.success) {
      throw validationError(parsed.error.issues.map(issue => issue.message).join(' '), { signals: answerabilitySignalSchema.options })
    }
    return readAnswerability(opts, project, parsed.data)
  })
}

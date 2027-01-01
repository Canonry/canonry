import { z } from 'zod'
import { BATCH_ITEM_SENT_DESCRIPTION, batchItemErrorCodeSchema } from './batch-item-errors.js'
import { localBlockReasonSchema } from './discoverability.js'
import { gscRichResultIssueSchema } from './gsc-rich-results.js'
import { fraction, percent } from './ratio-unit.js'
import { linearTrendSchema } from './statistics.js'
import { WINDOW_SETS } from './time-window.js'

export const googleConnectionTypeSchema = z.enum(['gsc', 'ga4', 'gbp'])
export type GoogleConnectionType = z.infer<typeof googleConnectionTypeSchema>

/**
 * The Google app that a connection signed in with: the one saved in Settings
 * (`own`), or Canonry's (`canonry`), whose secret stays with Canonry's sign-in
 * service. A token works only with the app that asked for it.
 */
export const googleAppSchema = z.enum(['own', 'canonry'])
export const GoogleApps = googleAppSchema.enum
export type GoogleApp = z.infer<typeof googleAppSchema>

/** The name of each source as people know it. */
export const GOOGLE_SOURCE_NAMES: Record<GoogleConnectionType, string> = {
  gsc: 'Search Console',
  ga4: 'Google Analytics',
  gbp: 'Google Business Profile',
}

/** The sources that Google lets Canonry's own app read, for everyone. */
export const CANONRY_GOOGLE_APP_SOURCES: readonly GoogleConnectionType[] = ['gsc', 'ga4']

/** Built, but waiting for Google's approval, so off unless a test build asks for them. An approved one moves to the list above. None waits now. */
export const CANONRY_GOOGLE_APP_PREVIEW_SOURCES: readonly GoogleConnectionType[] = []

/** The sources Canonry's own app offers here. `preview` is a comma-separated list from the environment. Naming an approved source changes nothing. */
export function canonryGoogleAppSources(preview = ''): GoogleConnectionType[] {
  const asked = preview.split(',').map(name => name.trim()).filter(name => name !== '')
  const known = [...CANONRY_GOOGLE_APP_SOURCES, ...CANONRY_GOOGLE_APP_PREVIEW_SOURCES]
  const wrong = asked.find(name => !known.some(source => source === name))
  if (wrong !== undefined) throw new Error(`"${wrong}" is not a Google source to preview. Use ${known.join(', ')}.`)
  return known.filter(source => CANONRY_GOOGLE_APP_SOURCES.includes(source) || asked.includes(source))
}

/** The public service that holds the secret of Canonry's own Google app (`apps/connect`). */
export const CANONRY_GOOGLE_SIGN_IN_SERVICE = 'https://connect.canonry.ai'

/**
 * The app a new sign-in uses, or why there is none. The saved app always
 * wins, because it can ask for more access. The sign-in service sends tokens
 * only to a safe address (`isGoogleSignInReturnAddress`).
 */
export function googleAppForSignIn(
  ownApp: boolean,
  canonryApp: boolean,
  safeAddress: boolean,
): 'own' | 'canonry' | 'needs-safe-address' | 'missing' {
  if (ownApp) return 'own'
  if (!canonryApp) return 'missing'
  return safeAddress ? 'canonry' : 'needs-safe-address'
}

/** The app whose client a source's calls need: the one its connection used, or the one a new sign-in could use. */
export function googleAppOfConnection(connected: boolean, usedApp: GoogleApp | undefined, ownApp: boolean): GoogleApp {
  if (connected) return usedApp ?? 'own'
  return ownApp ? 'own' : 'canonry'
}

/** True for localhost, 127.x.x.x and ::1: the address names the computer it is opened on. */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (normalized === 'localhost' || normalized === '::1') return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)
}

/** Plain http on this computer, which no other computer can read. */
export function isLoopbackHttpUrl(url: string): boolean {
  const parsed = URL.parse(url)
  return parsed !== null && parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)
}

/** Whether a Google sign-in may return to this address: https anywhere, or this computer. */
export function isSafeSignInAddress(url: string): boolean {
  return URL.parse(url)?.protocol === 'https:' || isLoopbackHttpUrl(url)
}

/**
 * Whether the sign-in service may send a sign-in back here: Canonry's own
 * Google callback at a safe address, with nothing else in the URL.
 */
export function isGoogleSignInReturnAddress(url: string): boolean {
  return isSignInReturnAddress(url, '/google/callback')
}

/** The rule above for any provider's callback path. */
export function isSignInReturnAddress(url: string, callbackPath: string): boolean {
  const parsed = URL.parse(url)
  return parsed !== null && isSafeSignInAddress(url)
    && !parsed.username && !parsed.password && !url.includes('?') && !url.includes('#')
    && parsed.pathname.endsWith(callbackPath)
}

export const googleConnectionDtoSchema = z.object({
  id: z.string(),
  domain: z.string(),
  connectionType: googleConnectionTypeSchema,
  propertyId: z.string().nullable().optional(),
  sitemapUrl: z.string().nullable().optional(),
  grantId: z.uuid().optional().describe('Non-secret identifier that changes when Google is reauthorized. Older connections may omit it.'),
  googleApp: googleAppSchema.optional().describe("The Google app this connection signed in with: own (saved in Settings) or canonry (built in, read-only)."),
  scopes: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type GoogleConnectionDto = z.infer<typeof googleConnectionDtoSchema>

/** A Google sign-in of another website that this project can use too. Canonry stores no email address, so its websites name it. */
export const googleReusableSignInSchema = z.object({
  project: z.string().describe('The project to name in fromProject.'),
  websites: z.array(z.string()).min(1).describe('Every website that already uses this sign-in.'),
}).strict()
export type GoogleReusableSignIn = z.infer<typeof googleReusableSignInSchema>
export const googleReusableSignInListSchema = z.object({ signIns: z.array(googleReusableSignInSchema) }).strict()
export type GoogleReusableSignInList = z.infer<typeof googleReusableSignInListSchema>

/** Browser hand-off for Search Console, Analytics, or Business Profile OAuth. No token is returned. */
export const googleOAuthStartResponseSchema = z.object({
  authUrl: z.string().url(),
  redirectUri: z.string().url(),
}).strict()
export type GoogleOAuthStartResponse = z.infer<typeof googleOAuthStartResponseSchema>

export const GSC_AI_START_DATE = '2026-05-18'
export const GSC_DASHBOARD_MAX_DAYS = 1000
export const gscReportScopeSchema = z.enum(['generativeAi', 'overall'])
export const GscReportScopes = gscReportScopeSchema.enum
export type GscReportScope = z.infer<typeof gscReportScopeSchema>
export const gscReportTypeSchema = z.enum(['web', 'webMultimodal', 'discover', 'googleNews', 'news', 'image', 'video'])
export const GscReportTypes = gscReportTypeSchema.enum
export type GscReportType = z.infer<typeof gscReportTypeSchema>
export const gscReportDimensionSchema = z.enum(['date', 'total', 'page', 'country', 'device', 'query'])
export const GscReportDimensions = gscReportDimensionSchema.enum
export type GscReportDimension = z.infer<typeof gscReportDimensionSchema>

/**
 * The search types with figures from Google's AI features. Each Search Console sync saves them for the
 * connected website, with all traffic of the same type beside them.
 */
export const gscAiReportTypeSchema = gscReportTypeSchema.extract(['web', 'webMultimodal', 'discover'])
export type GscAiReportType = z.infer<typeof gscAiReportTypeSchema>
/** What a sync saves of every day besides its total. Searches have their own table (`gsc_query_daily_totals`). */
export const gscReportBreakdownSchema = gscReportDimensionSchema.extract(['page', 'country', 'device'])
export type GscReportBreakdown = z.infer<typeof gscReportBreakdownSchema>

// Google's identifier is opaque. Preserve the whole value from sites.list, including the account path.
export function isGscPlatformProperty(siteUrl: string): boolean {
  return siteUrl.startsWith('sc-creator-profile:')
}

export function gscPlatformLabel(platform: string): string {
  switch (platform.toLowerCase()) {
    case 'youtube': return 'YouTube'
    case 'instagram': return 'Instagram'
    case 'tiktok': return 'TikTok'
    case 'x': return 'X'
    default: return platform
  }
}
export const gscPlatformPropertyIdSchema = z.string().max(2048).regex(
  /^sc-creator-profile:[^\s?#]+$/,
  'Use the exact sc-creator-profile: siteUrl from Google properties.',
)

export const gscReportParamsSchema = z.strictObject({
  startDate: z.iso.date().describe('First day, inclusive, in Pacific time. Generative AI starts on May 18, 2026.'),
  endDate: z.iso.date().describe('Last day, inclusive, in Pacific time.'),
  siteUrl: gscPlatformPropertyIdSchema.optional().describe('Platform siteUrl from Google properties. Omit for the connected website.'),
  scope: gscReportScopeSchema.optional().describe('Defaults to generativeAi. Overall already includes generative AI.'),
  type: gscReportTypeSchema.optional().describe('Defaults to web. Generative AI supports web, webMultimodal and discover.'),
  dimension: gscReportDimensionSchema.optional().describe('Defaults to date. Use total for an ungrouped Google result.'),
  view: z.literal('dashboard').optional().describe(`Add full-window totals, daily readings and AI shares for up to ${GSC_DASHBOARD_MAX_DAYS} days. Omit for a single page.`),
  limit: z.number().int().min(1).max(1000).optional().describe('Rows per page, default 100.'),
  offset: z.number().int().min(0).max(2147483647).optional().describe('Zero-based row offset, default 0.'),
})
export type GscReportParams = z.infer<typeof gscReportParamsSchema>

// HTTP and CLI parameters arrive as text. Keep their decimal syntax identical.
const reportInteger = z.string().regex(/^\d+$/).transform(Number)
const reportPageParams = {
  limit: reportInteger.pipe(gscReportParamsSchema.shape.limit.unwrap()).optional(),
  offset: reportInteger.pipe(gscReportParamsSchema.shape.offset.unwrap()).optional(),
}
export const gscReportTextParamsSchema = gscReportParamsSchema.extend(reportPageParams)

export function gscReportValidationError(input: {
  scope: GscReportScope; type: GscReportType; dimension: GscReportDimension
}): string | null {
  const { scope, type, dimension } = input
  const ai = scope === GscReportScopes.generativeAi
  if (ai && type !== GscReportTypes.web && type !== GscReportTypes.webMultimodal && type !== GscReportTypes.discover) {
    return 'Generative AI performance is available for web, webMultimodal and discover only.'
  }
  if (dimension === GscReportDimensions.query && (ai || type === GscReportTypes.discover || type === GscReportTypes.googleNews || type === GscReportTypes.webMultimodal)) {
    return 'Google does not report queries for generative AI, multimodal Search, Discover or Google News.'
  }
  if (dimension === GscReportDimensions.device && type === GscReportTypes.discover) {
    return 'Discover does not support a device breakdown.'
  }
  return null
}

const gscReportMetricsSchema = z.object({
  clicks: z.number(),
  impressions: z.number(),
  ctr: fraction(),
  position: z.number().nullable(),
})
const gscReportRowsSchema = z.array(gscReportMetricsSchema.extend({ key: z.string().nullable() }))
const gscReportDashboardSchema = z.object({
  totals: gscReportMetricsSchema.nullable(),
  daily: z.array(gscReportMetricsSchema.extend({ date: z.iso.date() })),
  overall: gscReportMetricsSchema.nullable().describe('Ungrouped overall performance for the same property, search type and dates, including AI.'),
  clickShare: fraction(z.number().min(0).max(1)).nullable().describe('AI clicks divided by overall clicks, when comparable.'),
  impressionShare: fraction(z.number().min(0).max(1)).nullable().describe('AI impressions divided by overall impressions, when comparable.'),
})

export const gscReportDtoSchema = z.object({
  siteUrl: z.string(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  scope: gscReportScopeSchema,
  type: gscReportTypeSchema,
  dimension: gscReportDimensionSchema,
  limit: z.number().int(),
  offset: z.number().int(),
  nextOffset: z.number().int().nullable(),
  responseAggregationType: z.string().nullable(),
  rows: gscReportRowsSchema,
  dashboard: gscReportDashboardSchema.optional(),
})
export type GscReportDto = z.infer<typeof gscReportDtoSchema>

export const gscAiPerformanceParamsSchema = gscReportParamsSchema.omit({ siteUrl: true, view: true }).extend({
  window: z.enum(WINDOW_SETS.metrics).optional().describe('The last 7, 30 or 90 days, ending on the last day with search data, or every saved day. Defaults to all.'),
  startDate: z.iso.date().optional().describe('First day, inclusive, in Pacific time. Replaces the start of the window. Data starts on May 18, 2026.'),
  endDate: z.iso.date().optional().describe('Last day, inclusive, in Pacific time. With a window and no startDate, the window ends on this day.'),
  scope: gscReportScopeSchema.optional().describe('Defaults to generativeAi. Overall is all traffic of the same search type and already includes it.'),
  type: gscAiReportTypeSchema.optional().describe('Defaults to web, where AI Overviews and AI Mode are. webMultimodal is Lens and Circle to Search.'),
  dimension: gscReportDimensionSchema.optional().describe('What each row is. Defaults to page. Discover has no device, and only overall web traffic has query.'),
})
export type GscAiPerformanceParams = z.infer<typeof gscAiPerformanceParamsSchema>
export const gscAiPerformanceTextParamsSchema = gscAiPerformanceParamsSchema.extend(reportPageParams)

/**
 * The saved counterpart of `GscReportDto` for the connected website: every Search Console sync stores it
 * day by day, so reading it never calls Google. `dashboard` covers all days of the answer whatever page
 * `rows` is on.
 */
export const gscAiPerformanceDtoSchema = z.object({
  siteUrl: z.string().nullable().describe('The Search Console property the figures came from. Null before the first sync.'),
  startDate: z.iso.date().nullable().describe('First day of this answer. Null when no saved day is inside the dates asked for.'),
  endDate: z.iso.date().nullable(),
  saved: z.object({ startDate: z.iso.date(), endDate: z.iso.date() }).nullable()
    .describe('First and last day this report has, whatever dates were asked for, from the first day Google showed the site in search. Null until a sync has read it.'),
  scope: gscReportScopeSchema,
  type: gscAiReportTypeSchema,
  dimension: gscReportDimensionSchema,
  limit: z.number().int(),
  offset: z.number().int(),
  nextOffset: z.number().int().nullable(),
  totalRows: z.number().int().describe('Every row of the breakdown, not only this page of them.'),
  rowsFrom: z.iso.date().nullable().describe('First day `rows` cover. Later than startDate only for queries, which are saved from the first day the project collected.'),
  rows: gscReportRowsSchema,
  dashboard: gscReportDashboardSchema,
})
export type GscAiPerformanceDto = z.infer<typeof gscAiPerformanceDtoSchema>

/**
 * The Search Console reports a sync saves per day beside the web results. AI figures
 * are also part of the overall figures of the same type.
 */
export const GSC_STORED_SURFACES: readonly { scope: GscReportScope; type: GscReportType }[] = [
  ...gscAiReportTypeSchema.options.map(type => ({ scope: GscReportScopes.generativeAi, type })),
  ...gscReportTypeSchema.exclude(['web']).options.map(type => ({ scope: GscReportScopes.overall, type })),
]

const gscSurfaceCounts = {
  clicks: z.number().int().nonnegative(),
  impressions: z.number().int().nonnegative(),
  ctr: fraction(z.number().min(0)),
}

export const gscSurfaceMonthSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/).describe('Calendar month in Pacific time, YYYY-MM.'),
  ...gscSurfaceCounts,
  daysCovered: z.number().int().positive().describe('Days of the month Canonry has read from Google, days without impressions included.'),
  daysInMonth: z.number().int().positive(),
  complete: z.boolean().describe('Every day of the month was read. Compare the totals of complete months only.'),
  impressionsPerDay: z.number().nonnegative().describe('Impressions divided by daysCovered, so months of different length and partly read months compare.'),
  impressionsPerDayChange: fraction(z.number().min(-1)).nullable().describe('Relative change in impressionsPerDay from the calendar month before: -0.5 is half. Null when that month was not read, had none, or either month has under 7 days read.'),
})
export type GscSurfaceMonth = z.infer<typeof gscSurfaceMonthSchema>

/**
 * Stored daily impressions and clicks of Google AI, Discover, News, images and
 * video, and the same days added up per month. Google leaves out days without impressions, so `coverage` says which
 * days were read: a day inside it without a row had none, a day outside it is unknown.
 */
export const gscSurfacesDtoSchema = z.object({
  window: z.object({ startDate: z.iso.date().nullable(), endDate: z.iso.date().nullable() })
    .describe('Dates asked for. Null is unbounded.'),
  surfaces: z.array(z.object({
    scope: gscReportScopeSchema.describe('generativeAi is Google AI. overall is everything on that search type, AI included.'),
    type: gscReportTypeSchema.describe('generativeAi web is AI Overviews and AI Mode together. Overall web is not here: read it from the stored web performance.'),
    coverage: z.object({
      from: z.iso.date(),
      through: z.iso.date(),
      syncedAt: z.string(),
    }).nullable().describe('Every day read from Google so far, whatever the window. Null when none was: unknown, never zero.'),
    totals: z.object({ ...gscSurfaceCounts, daysCovered: z.number().int().positive() }).nullable()
      .describe('Null when no day of the window was read.'),
    months: z.array(gscSurfaceMonthSchema).describe('Oldest first. Months without a covered day in the window are left out.'),
    daily: z.array(z.object({ date: z.iso.date(), ...gscSurfaceCounts })).describe('Days with impressions, oldest first.'),
  })),
})
export type GscSurfacesDto = z.infer<typeof gscSurfacesDtoSchema>

export const gscAiPagesSortSchema = z.enum(['impressions', 'lost'])
export const GscAiPagesSorts = gscAiPagesSortSchema.enum
export type GscAiPagesSort = z.infer<typeof gscAiPagesSortSchema>
export const GSC_AI_PAGES_DEFAULT_LIMIT = 100

export const gscAiPagesQuerySchema = z.object({
  type: gscAiReportTypeSchema.optional(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.').optional(),
  sort: gscAiPagesSortSchema.optional(),
  limit: reportInteger.pipe(z.number().int().min(1).max(1000)).optional(),
  offset: reportInteger.pipe(z.number().int().min(0)).optional(),
})

const gscAiPageMonthRangeSchema = z.object({
  month: z.string(),
  from: z.iso.date(),
  through: z.iso.date(),
  daysCovered: z.number().int().positive(),
  complete: z.boolean(),
  syncedAt: z.string(),
})

/** Stored Google AI impressions of each page in one month, beside the calendar month before. */
export const gscAiPagesDtoSchema = z.object({
  type: gscAiReportTypeSchema,
  months: z.array(z.string()).describe('Every month stored, oldest first.'),
  month: gscAiPageMonthRangeSchema.nullable().describe('Days the figures add up. Null when that month was not read: unknown, never zero.'),
  previousMonth: gscAiPageMonthRangeSchema.nullable().describe('The calendar month before, or null when it was not read.'),
  total: z.number().int().nonnegative().describe('Pages with impressions in either month.'),
  limit: z.number().int(),
  offset: z.number().int(),
  rows: z.array(z.object({
    page: z.string(),
    clicks: z.number().int().nonnegative(),
    impressions: z.number().int().nonnegative(),
    impressionsPerDay: z.number().nonnegative(),
    previousClicks: z.number().int().nonnegative().nullable(),
    previousImpressions: z.number().int().nonnegative().nullable(),
    previousImpressionsPerDay: z.number().nonnegative().nullable().describe('Null when the month before was not read.'),
    impressionsPerDayChange: fraction(z.number().min(-1)).nullable().describe('Relative change in impressionsPerDay from the month before. Null when that month was not read, had none, or either month has under 7 days read.'),
  })),
})
export type GscAiPagesDto = z.infer<typeof gscAiPagesDtoSchema>

export const gscSearchDataDtoSchema = z.object({
  date: z.string(),
  query: z.string(),
  page: z.string(),
  country: z.string().nullable().optional(),
  device: z.string().nullable().optional(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: fraction(),
  position: z.number(),
})
export type GscSearchDataDto = z.infer<typeof gscSearchDataDtoSchema>

export const gscPerformanceOrderBySchema = z.enum(['clicks', 'impressions', 'date'])
export type GscPerformanceOrderBy = z.infer<typeof gscPerformanceOrderBySchema>

/**
 * Envelope for the dimensioned GSC performance read.
 *
 * `rows` is one page of the dimensioned table, ordered by `orderBy` (clicks
 * descending by default). Ordering by `date` and then truncating is what made
 * the old bare-array response return a single day: on a real project the
 * newest date alone holds more rows than the page limit, so the cap was spent
 * before the first date boundary. `totalMatching` is the COUNT over the same
 * WHERE ignoring limit/offset, so a caller can tell a complete answer from a
 * page. `latestAvailableDate` is MAX(date) for the project ignoring the date
 * filter, which is what lets a caller distinguish "no data" from "asked past
 * the GSC reporting lag".
 *
 * Never sum `rows` for a property total. The dimensioned table both understates
 * clicks (Google withholds rare and anonymised queries) and overstates
 * impressions (one impression fans out across query x page x country x device).
 * Use /performance/daily for totals.
 */
export const gscPerformanceResponseDtoSchema = z.object({
  rows: z.array(gscSearchDataDtoSchema),
  totalMatching: z.number(),
  truncated: z.boolean(),
  latestAvailableDate: z.string().nullable(),
})
export type GscPerformanceResponseDto = z.infer<typeof gscPerformanceResponseDtoSchema>

export const gscPerformanceDailyPointSchema = z.object({
  date: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: fraction(),
  /**
   * Average ranking position for the day, or `null` on a date served by the
   * dimensioned fallback. Summing `gsc_search_data` cannot produce a property
   * position (a mean of per-row positions is not the property's mean), so the
   * absence is reported rather than a fabricated `0` — which would also read as
   * an impossibly good rank on a chart with an inverted axis.
   */
  position: z.number().nullable(),
})
export type GscPerformanceDailyPoint = z.infer<typeof gscPerformanceDailyPointSchema>

/**
 * The date range a labelled window resolved to, and the reporting lag that
 * decided it.
 *
 * Search Console publishes on a two-to-three day delay, so a window anchored at
 * today spends its most recent days on dates that cannot hold data. The range
 * is therefore anchored on the last published day (what Google's own UI does),
 * and reported here so a caller can label the period it actually got instead of
 * the period it asked for.
 */
export const gscWindowRangeSchema = z.object({
  /** Inclusive lower bound, or `null` for the `all` window. */
  startDate: z.string().nullable(),
  /** Inclusive upper bound: the last date the property published. */
  endDate: z.string().nullable(),
  /** `MAX(date)` across the project's GSC data, ignoring the window. */
  latestDataDate: z.string().nullable(),
  /**
   * Calendar days since the last day with recorded traffic, on GSC's Pacific
   * calendar. `null` with no data.
   *
   * NOT Google's publication lag: Search Analytics omits zero-data days, so a
   * quiet tail is indistinguishable from an unpublished one and inflates this
   * number. Render it as "data through <endDate>", never as "Search Console is
   * N days behind".
   */
  daysSinceLatestData: z.number().nullable(),
})
export type GscWindowRange = z.infer<typeof gscWindowRangeSchema>

/**
 * Least-squares fit of one metric across the window's days, computed server-side
 * so the dashboard, the CLI, and the report all draw the SAME line (per the
 * UI/CLI parity rule — a chart-only regression would be invisible to an agent).
 *
 * `null` when the window holds fewer than two days carrying that metric.
 */
export const gscPerformanceTrendsSchema = z.object({
  clicks: linearTrendSchema.nullable(),
  impressions: linearTrendSchema.nullable(),
  ctr: linearTrendSchema.nullable(),
  position: linearTrendSchema.nullable(),
})
export type GscPerformanceTrends = z.infer<typeof gscPerformanceTrendsSchema>

const gscPeriodTotalsSchema = z.object({
  startDate: z.string(),
  endDate: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  /** The period's own `clicks / impressions`, never a mean of daily ratios. */
  ctr: fraction().nullable(),
  /** Impression-weighted mean position, or null when no day carried one. */
  position: z.number().nullable(),
  /**
   * Which table the figures came from. `gsc_daily_totals` (property-daily) and
   * `SUM(gsc_search_data)` (dimensioned) are not interchangeable: on one real
   * property-month the same period reads 1,142 clicks / 34,916 impressions from
   * the first and 792 / 45,266 from the second.
   */
  source: z.enum(['property-daily', 'dimensioned', 'mixed', 'empty']),
})

/**
 * The selected window measured against the equal-length period before it.
 *
 * This is what the headline percentages are computed from. It replaced the
 * fitted trend line's start-to-end movement, which had two failure modes on
 * real data: the unconstrained fit predicted a negative day-one value for a
 * non-negative metric (so there was no baseline and the tile printed nothing
 * on a metric that had grown six-fold), and where it did print it described the
 * LINE rather than the property — average position read as a 45.8% improvement
 * over a window in which the real position got worse.
 *
 * Both periods are real, adjacent, equal-length stretches of recorded days,
 * split over the CALENDAR rather than the row array, since Search Analytics
 * omits zero-data days. Read `basis` before reading `days`: under
 * `split-window` the two periods come out of the selected window itself, so
 * `days` is HALF of it. `null` when there is no span to divide, no evidence, or
 * the span extends beyond the project's known GSC data frontier.
 */
export const gscPeriodComparisonSchema = z.object({
  /**
   * Length of EACH period in calendar days. Equals the selected window under
   * `basis: 'prior-window'`, and half of it under `basis: 'split-window'`.
   */
  days: z.number(),
  /**
   * Which two periods these are, so a surface can say what it is showing.
   *
   * `prior-window` — the selected window against the equal-length period
   * immediately before it. What a reader means by "vs prior 90d".
   *
   * `split-window` — the selected window's own trailing and leading halves.
   * Used when there is nothing before the window to compare with: an unbounded
   * selection (`window=all`), or a prior period the sync never reached, whose
   * unsynced days would otherwise be counted as zeroes and manufacture growth.
   * A surface printing "vs prior {days}d" here is naming a period HALF the
   * length of the control the reader pressed, which is honest but surprising —
   * hence the label.
   *
   * Optional for the same reason as `window` and `trends`: a server older than
   * this field returns the comparison WITHOUT it, and declaring it required
   * would tell a generated consumer it may dereference the field safely against
   * a legacy response. Absent means the basis is unstated; every such server
   * split the window, but a surface should render the absence with its
   * period-length copy rather than assert a basis nobody sent.
   */
  basis: z.enum(['prior-window', 'split-window']).optional(),
  prior: gscPeriodTotalsSchema,
  trailing: gscPeriodTotalsSchema,
  /**
   * False when either period contains dimensioned fallback totals, in which
   * case every `change` is null. Empty/property-daily halves are comparable;
   * `SUM(gsc_search_data)` is never valid for property totals.
   */
  comparable: z.boolean(),
  /**
   * Relative change as a ratio (0.5 = +50%), null where the prior period gives
   * nothing to divide by or the trailing metric is unavailable. The sign is
   * mathematical: a POSITIVE `position` means the rank number rose, which is
   * worse. Desirability is the renderer's call.
   */
  change: z.object({
    clicks: fraction().nullable(),
    impressions: fraction().nullable(),
    ctr: fraction().nullable(),
    position: fraction().nullable(),
  }),
  /**
   * Trailing minus prior in each metric's own unit: clicks and impressions as
   * counts, CTR as a fraction (0.05 = 5 points), position in places. Null
   * wherever `comparable` is false or either period lacks the metric. A rate's
   * movement reads better in points than as a ratio of ratios, and a rank's in
   * places. Optional for the same server-skew reason as `basis`.
   */
  difference: z.object({
    clicks: z.number().nullable(),
    impressions: z.number().nullable(),
    ctr: fraction().nullable(),
    position: z.number().nullable(),
  }).optional(),
})
export type GscPeriodComparison = z.infer<typeof gscPeriodComparisonSchema>

/**
 * How often Google showed the site in its generative AI features (AI Overviews
 * and AI Mode in web search), one number a day. `totals` and `daily` of the
 * response around it already include these. Never add the two.
 *
 * Unlike that `daily`, this one has a row for every day read, zeros included. A
 * day without a row is not a zero: no sync has read it, or it is from before the
 * project's first stored search day. Google reports no position here.
 */
export const gscGenerativeAiPerformanceSchema = z.object({
  /** First and last day read inside the requested window. Google has these numbers from May 18, 2026. */
  window: z.object({ startDate: z.string(), endDate: z.string() }),
  totals: z.object({
    clicks: z.number(),
    impressions: z.number(),
    ctr: fraction(),
    /** Days read, zeros included. */
    days: z.number(),
  }),
  daily: z.array(z.object({
    date: z.string(),
    clicks: z.number(),
    impressions: z.number(),
    ctr: fraction(),
  })),
  /**
   * `window` against the equal-length period before it. Null unless a sync read
   * every day of both, and the property already had data when the first began.
   */
  periodComparison: gscPeriodComparisonSchema.nullable(),
})
export type GscGenerativeAiPerformance = z.infer<typeof gscGenerativeAiPerformanceSchema>

export const gscPerformanceDailyDtoSchema = z.object({
  totals: z.object({
    clicks: z.number(),
    impressions: z.number(),
    ctr: fraction(),
    /**
     * Impression-weighted mean position over the window, or `null` when no day
     * carried a property-level position. Weighted, not a plain mean of the
     * daily values: position is non-additive, and an unweighted mean lets a
     * one-impression day count as much as a thousand-impression day.
     */
    position: z.number().nullable(),
    /**
     * Days that carried a property-level position. Below `days`, `position`
     * describes a subset of the window and must be labelled as partial.
     */
    positionDays: z.number(),
    days: z.number(),
  }),
  daily: z.array(gscPerformanceDailyPointSchema),
  /**
   * Optional because a server older than this field omits it. Both the web and
   * the CLI guard for that skew; declaring it required here would tell a
   * generated consumer it may dereference the field safely against a legacy
   * response, which is exactly the crash those guards exist to prevent.
   */
  window: gscWindowRangeSchema.optional(),
  /**
   * Optional for the same reason as `window`: a server older than this field
   * omits it, and the chart guards for that skew.
   */
  trends: gscPerformanceTrendsSchema.optional(),
  /**
   * Optional for the same reason as `window` and `trends`, and additionally
   * null when there is no span to divide into two periods, no evidence, or the
   * span extends beyond the project's known GSC data frontier. A consumer must
   * render the absence rather than substitute a percentage.
   */
  periodComparison: gscPeriodComparisonSchema.nullable().optional(),
  /**
   * Google's generative AI features on their own. Null when the window has no
   * such day. Optional for the same reason as `window`.
   */
  generativeAi: gscGenerativeAiPerformanceSchema.nullable().optional(),
})
export type GscPerformanceDailyDto = z.infer<typeof gscPerformanceDailyDtoSchema>

export const gscTopPageRowSchema = z.object({
  page: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: fraction(),
})
export type GscTopPageRow = z.infer<typeof gscTopPageRowSchema>

/**
 * Ranked pages plus an OPTIONAL window total.
 *
 * The rows are a ranking, aggregated from the dimensioned `gsc_search_data`
 * table. That table is valid for ranking and INVALID for totals: Google
 * withholds rare/anonymised queries, so summing it under-counts clicks, and one
 * impression fans out across every query x page x country x device combination,
 * so summing it over-counts impressions. On one real property-month the sum
 * read 792 clicks against 1,142 actual and 45,266 impressions against 34,916.
 *
 * `totals` is therefore never the sum of `rows`. It is read from the
 * un-dimensioned property-level daily table and carries the explicit
 * `totalsSource` discriminator so a consumer can tell where it came from. When
 * that table has no rows in the window, `totals` is `null`: the honest answer
 * is "no property-level total available", not a plausible wrong number.
 */
export const gscTopPagesDtoSchema = z.object({
  rows: z.array(gscTopPageRowSchema),
  totals: z.object({
    clicks: z.number(),
    impressions: z.number(),
    ctr: fraction(),
    days: z.number(),
    /** First date the property-level totals actually cover. */
    coveredFrom: z.string().nullable(),
    /** Last date the property-level totals actually cover. */
    coveredThrough: z.string().nullable(),
    /**
     * False when the totals span less than the ranked rows above.
     *
     * The dimensioned and property-level tables sync independently, so a
     * 30-day totals sync can sit next to months of dimensioned rows. Printing
     * both as one period would misstate the window the totals belong to.
     */
    complete: z.boolean(),
  }).nullable(),
  totalsSource: z.literal('property-daily'),
  /** First date the ranked rows cover, so a caller can compare spans. */
  rankedFrom: z.string().nullable(),
  /** Last date the ranked rows cover. */
  rankedThrough: z.string().nullable(),
})
export type GscTopPagesDto = z.infer<typeof gscTopPagesDtoSchema>

/**
 * Where one query's window total came from.
 *
 * `google`: every day came from Google's un-dimensioned `['date','query']`
 * fetch, so the figures match Search Console's own per-query numbers.
 * `page-summed`: every day came from the legacy page-dimensioned table, where
 * one search showing several of the site's pages is stored as several rows, so
 * impressions over-count (clicks and position are still usable).
 * `mixed`: the window spans both, the normal state while a backfill is partial.
 */
export const gscQueryTotalsSourceSchema = z.enum(['google', 'page-summed', 'mixed'])
export type GscQueryTotalsSource = z.infer<typeof gscQueryTotalsSourceSchema>

export const gscQueryTotalRowSchema = z.object({
  query: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  /** clicks / impressions as a 0..1 fraction, 0 when impressions are 0. */
  ctr: fraction(),
  /**
   * Impression-weighted average position over the window:
   * sum(position * impressions) / sum(impressions). When the query has no
   * impressions in the window, the plain mean of its daily positions.
   */
  position: z.number(),
  /** Distinct dates the query appeared on in the window. */
  days: z.number(),
  source: gscQueryTotalsSourceSchema,
})
export type GscQueryTotalRow = z.infer<typeof gscQueryTotalRowSchema>

/**
 * Search Console totals per query over a date window, read from stored sync
 * data (no call to Google).
 *
 * The rows cover the queries Google NAMES. Google leaves rare and anonymised
 * queries out of per-query data, so summing `rows` gives less than the
 * property's total; read `GET /google/gsc/performance/daily` (CLI
 * `canonry google performance-daily`) for the property total.
 *
 * Rows are ordered clicks desc, impressions desc, then query ascending by code
 * point, so `limit` / `offset` pages are stable. `totalMatching` counts every
 * query in the window; `truncated` is true when more rows follow this page.
 */
export const gscQueryTotalsDtoSchema = z.object({
  rows: z.array(gscQueryTotalRowSchema),
  totalMatching: z.number(),
  truncated: z.boolean(),
  /**
   * The range the rows were read from, exactly. Explicit dates win; a labelled
   * window paired with only `endDate` spans that many days ending on it. A
   * `null` side is unbounded.
   */
  window: gscWindowRangeSchema.extend({
    /**
     * The first date with stored per-query rows (either query table), ignoring
     * the window; `null` with none. The lower edge of what this route can
     * answer: a window starting before it is only partly covered, because
     * Search Analytics stores no row for an unfetched day and the sum would
     * read as low traffic rather than missing data.
     *
     * Optional on the wire, like `basis` above: a server older than the field
     * omits it, which means coverage is unknown, not that no rows are stored.
     * This route always sends it.
     */
    earliestDataDate: z.string().nullable().optional(),
  }),
})
export type GscQueryTotalsDto = z.infer<typeof gscQueryTotalsDtoSchema>

/** Average position over the window: up to 3, up to 10, or past 10. */
export const gscPositionBandSchema = z.enum(['top-3', 'top-10', 'beyond-10'])
export type GscPositionBand = z.infer<typeof gscPositionBandSchema>
export const GscPositionBands = gscPositionBandSchema.enum

export const gscQueryPageRowSchema = z.object({
  query: z.string(),
  page: z.string(),
  clicks: z.number(),
  impressions: z.number(),
  /** clicks / impressions as a 0..1 fraction, 0 when impressions are 0. */
  ctr: fraction(),
  /** Impression-weighted average position of this page for this query. The plain mean when nothing was shown. */
  position: z.number(),
  /** Distinct dates the page appeared for the query. */
  days: z.number(),
})
export type GscQueryPageRow = z.infer<typeof gscQueryPageRowSchema>

/**
 * Which page Google showed for which query over a window, one row per pair, from stored sync data.
 *
 * A search that showed two pages is in both rows, and Google leaves rare queries out, so the rows are
 * never a query's total (`GET /google/gsc/query-totals`) or the property's
 * (`GET /google/gsc/performance/daily`). Ordered clicks desc, impressions desc, query, page.
 */
export const gscQueryPagesDtoSchema = z.object({
  rows: z.array(gscQueryPageRowSchema),
  /** Every pair that matches the filters, not only this page of them. */
  totalMatching: z.number(),
  truncated: z.boolean(),
  window: gscWindowRangeSchema,
})
export type GscQueryPagesDto = z.infer<typeof gscQueryPagesDtoSchema>

export const gscUrlInspectionDtoSchema = z.object({
  id: z.string(),
  url: z.string(),
  indexingState: z.string().nullable().optional(),
  verdict: z.string().nullable().optional(),
  coverageState: z.string().nullable().optional(),
  pageFetchState: z.string().nullable().optional(),
  robotsTxtState: z.string().nullable().optional(),
  crawlTime: z.string().nullable().optional(),
  lastCrawlResult: z.string().nullable().optional(),
  isMobileFriendly: z.boolean().nullable().optional(),
  richResults: z.array(z.string()).default([]),
  /**
   * The rich result problems Google names on this page, worst first. Null when
   * the inspection does not say: it was saved before Canonry kept them, Google
   * has not crawled the page, or the details could not be read. Never "no
   * problems", which is an empty list. A server older than the field omits it.
   */
  richResultIssues: z.array(gscRichResultIssueSchema).nullable().optional(),
  // Spec gap: server has returned `referringUrls` since the GSC inspect
  // route shipped (see google.ts handler at /gsc/inspect + /gsc/inspections),
  // but the schema dropped the field so the generated TS client (and
  // anything else reading from this DTO) lost the data silently. Adding
  // here restores end-to-end visibility.
  referringUrls: z.array(z.string()).default([]),
  /**
   * Whether the site's own robots.txt, meta robots tag or X-Robots-Tag header
   * blocks this page for the engine's crawler. Null when it was not checked or
   * could not be read, never "not blocked". Not the engine's verdict.
   */
  localBlocked: z.boolean().nullable().optional(),
  localBlockReason: localBlockReasonSchema.nullable().optional(),
  inspectedAt: z.string(),
})
export type GscUrlInspectionDto = z.infer<typeof gscUrlInspectionDtoSchema>

export const indexTransitionSchema = z.enum(['stable', 'reindexed', 'deindexed', 'still-missing', 'new'])
export type IndexTransition = z.infer<typeof indexTransitionSchema>

export const gscDeindexedRowSchema = z.object({
  url: z.string(),
  previousState: z.string().nullable(),
  currentState: z.string().nullable(),
  transitionDate: z.string(),
})
export type GscDeindexedRowDto = z.infer<typeof gscDeindexedRowSchema>

export const gscReasonGroupSchema = z.object({
  reason: z.string(),
  count: z.number(),
  urls: z.array(gscUrlInspectionDtoSchema).default([]),
})
export type GscReasonGroup = z.infer<typeof gscReasonGroupSchema>

export const gscCoverageSummaryDtoSchema = z.object({
  summary: z.object({
    /** Inspected pages, each in exactly one of `indexed` / `notIndexed`. */
    total: z.number(),
    indexed: z.number(),
    notIndexed: z.number(),
    /** Pages whose latest inspection lost the indexed state of the one before it. */
    deindexed: z.number(),
    /** `indexed / total` as a 0..100 percent rounded to one decimal; 0 when nothing was inspected. */
    percentage: percent(),
    /**
     * `indexed / total` as an unrounded 0..1 fraction, so one page short of
     * full coverage still reads short of 100%. Null when nothing was
     * inspected: an empty site has no coverage share, not a 0% one.
     */
    indexedShare: fraction(z.number().min(0).max(1)).nullable(),
    /** `notIndexed / total`, 0..1. With `indexedShare` it sums to 1. Null when nothing was inspected. */
    notIndexedShare: fraction(z.number().min(0).max(1)).nullable(),
  }),
  lastInspectedAt: z.string().nullable(),
  lastSyncedAt: z.string().nullable(),
  indexed: z.array(gscUrlInspectionDtoSchema).default([]),
  notIndexed: z.array(gscUrlInspectionDtoSchema).default([]),
  /** Project-wide bulk indexing selection, limited to the canonical host. */
  indexingUrls: z.array(z.string()).optional(),
  deindexed: z.array(gscDeindexedRowSchema).default([]),
  reasonGroups: z.array(gscReasonGroupSchema).default([]),
})
export type GscCoverageSummaryDto = z.infer<typeof gscCoverageSummaryDtoSchema>

export const indexingNotificationDtoSchema = z.object({
  url: z.string(),
  type: z.enum(['URL_UPDATED', 'URL_DELETED']),
  notifiedAt: z.string(),
})
export type IndexingNotificationDto = z.infer<typeof indexingNotificationDtoSchema>

export const indexingRequestResultDtoSchema = z.object({
  url: z.string(),
  type: z.enum(['URL_UPDATED', 'URL_DELETED']),
  notifiedAt: z.string(),
  status: z.enum(['success', 'error']),
  error: z.string().optional(),
  code: batchItemErrorCodeSchema.optional().describe('Set only on a failed item: VALIDATION_ERROR, NOT_FOUND or FORBIDDEN is the caller\'s to fix (the CLI exits 1); PROVIDER_ERROR (rate limited, upstream 5xx, or no answer) is worth retrying later (the CLI exits 2).'),
  sent: z.boolean().describe(BATCH_ITEM_SENT_DESCRIPTION),
})
export type IndexingRequestResultDto = z.infer<typeof indexingRequestResultDtoSchema>

/**
 * Wrapper returned by `POST /projects/:name/google/indexing/request` — a
 * `{summary, results[]}` shape consumed by the dashboard's batch-submit
 * UI and the CLI. Same envelope shape as Bing's indexing-request response
 * (defined in `bing.ts`), just with `IndexingRequestResultDto` elements.
 */
export const indexingRequestResponseDtoSchema = z.object({
  summary: z.object({
    total: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  results: z.array(indexingRequestResultDtoSchema).default([]),
})
export type IndexingRequestResponseDto = z.infer<typeof indexingRequestResponseDtoSchema>

export const gscCoverageSnapshotDtoSchema = z.object({
  date: z.string(),
  indexed: z.number(),
  notIndexed: z.number(),
  /**
   * Pages with no evidence either way — no impressions in the window and never
   * inspected. Deliberately NOT folded into `notIndexed`: absence of
   * impressions is not evidence of exclusion, and merging the two would report
   * every unmeasured page as a problem.
   */
  unknownPages: z.number().default(0),
  /** Of the total, how many carry a real URL Inspection verdict. */
  verifiedByInspection: z.number().default(0),
  /** Pages proven indexed by impressions alone, costing no inspection quota. */
  derivedFromImpressions: z.number().default(0),
  reasonBreakdown: z.record(z.string(), z.number()).default({}),
})
export type GscCoverageSnapshotDto = z.infer<typeof gscCoverageSnapshotDtoSchema>

/**
 * A GSC site/property the connected Google principal has access to.
 * Returned by `listSites` and wrapped in `GscSiteListResponseDto`.
 */
export const gscSiteDtoSchema = z.object({
  siteUrl: z.string(),
  permissionLevel: z.string(),
  platformProperty: z.object({ platform: z.string(), handle: z.string().optional() }).optional(),
})
export type GscSiteDto = z.infer<typeof gscSiteDtoSchema>

/**
 * Response shape for `GET /projects/:name/google/properties`. Wraps the
 * site list for forward-compat with pagination/cursors.
 */
export const gscSiteListResponseDtoSchema = z.object({
  sites: z.array(gscSiteDtoSchema).default([]),
})
export type GscSiteListResponseDto = z.infer<typeof gscSiteListResponseDtoSchema>

/**
 * Per-format content row inside a sitemap (e.g. submitted vs. indexed
 * counts per content type — `web`, `image`, `video`).
 */
export const gscSitemapContentDtoSchema = z.object({
  type: z.string(),
  submitted: z.string(),
  // Google still returns this for existing sitemap reads, but it is not a
  // reliable submission outcome. Retained only for response compatibility.
  indexed: z.string().optional().describe('Deprecated compatibility field.'),
})
export type GscSitemapContentDto = z.infer<typeof gscSitemapContentDtoSchema>

/**
 * A sitemap registered for the active GSC property. Mirrors Google's
 * Search Console API `WmxSitemap` resource.
 */
export const gscSitemapDtoSchema = z.object({
  path: z.string(),
  parentSitemapUrl: z.string().optional(),
  lastSubmitted: z.string().optional(),
  isPending: z.boolean().optional(),
  isSitemapsIndex: z.boolean().optional(),
  type: z.string().optional(),
  lastDownloaded: z.string().optional(),
  warnings: z.string().optional(),
  errors: z.string().optional(),
  contents: z.array(gscSitemapContentDtoSchema).optional(),
})
export type GscSitemapDto = z.infer<typeof gscSitemapDtoSchema>

/**
 * Response shape for `GET /projects/:name/google/gsc/sitemaps`. Wraps
 * the sitemap list for forward-compat.
 */
export const gscSitemapListResponseDtoSchema = z.object({
  sitemaps: z.array(gscSitemapDtoSchema).default([]),
  summary: z.object({
    total: z.number().int().nonnegative(),
    indexes: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
  }),
  preferredSubmissionUrls: z.array(z.string()).default([]),
})
export type GscSitemapListResponseDto = z.infer<typeof gscSitemapListResponseDtoSchema>

export const gscSubmitSitemapsRequestDtoSchema = z.object({
  sitemapUrls: z.array(
    z.string().url().refine(
      (value) => {
        const protocol = new URL(value).protocol
        return protocol === 'http:' || protocol === 'https:'
      },
      { message: 'Sitemap URL must use http or https.' },
    ),
  ).min(1).max(50),
})
export type GscSubmitSitemapsRequestDto = z.infer<typeof gscSubmitSitemapsRequestDtoSchema>

export const gscSubmitSitemapResultDtoSchema = z.object({
  sitemapUrl: z.string(),
  status: z.enum(['accepted', 'error']),
  submittedAt: z.string().optional(),
  error: z.string().optional(),
  code: batchItemErrorCodeSchema.optional().describe('Set only on a failed item: VALIDATION_ERROR, NOT_FOUND or FORBIDDEN is the caller\'s to fix (the CLI exits 1); PROVIDER_ERROR (rate limited, upstream 5xx, or no answer) is worth retrying later (the CLI exits 2).'),
})
export type GscSubmitSitemapResultDto = z.infer<typeof gscSubmitSitemapResultDtoSchema>

export const gscSubmitSitemapsResponseDtoSchema = z.object({
  summary: z.object({
    total: z.number().int().nonnegative(),
    accepted: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  results: z.array(gscSubmitSitemapResultDtoSchema),
})
export type GscSubmitSitemapsResponseDto = z.infer<typeof gscSubmitSitemapsResponseDtoSchema>

export const gscDiscoverSitemapsResponseDtoSchema = z.object({
  sitemaps: z.array(gscSitemapDtoSchema),
  primarySitemapUrl: z.string(),
  run: z.object({
    id: z.string(),
    projectId: z.string(),
    kind: z.string(),
    status: z.string(),
    trigger: z.string(),
    createdAt: z.string(),
  }).nullable(),
})
export type GscDiscoverSitemapsResponseDto = z.infer<typeof gscDiscoverSitemapsResponseDtoSchema>

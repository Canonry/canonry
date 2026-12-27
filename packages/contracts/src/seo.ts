import { z } from 'zod'
import { queryClassSchema } from './query-class.js'
import { fraction } from './ratio-unit.js'
import { trendChangeSchema } from './trends.js'

export const seoCapabilitySchema = z.enum(['keyword-metrics', 'domain-intelligence', 'ranked-keywords', 'market-rankings', 'competitor-discovery', 'keyword-gaps'])
export type SeoCapability = z.infer<typeof seoCapabilitySchema>
export const SeoCapabilities = seoCapabilitySchema.enum
export const seoProviderSchema = z.enum(['dataforseo', 'cloro'])
export const SeoProviders = seoProviderSchema.enum
export type SeoProvider = z.infer<typeof seoProviderSchema>
/** A dataset path segment that carries a provider name, such as `dataforseo-labs`. */
const SEO_PROVIDER_SEGMENT = new RegExp(`^(?:${seoProviderSchema.options.join('|')})(?:[-_].*)?$`, 'i')

/**
 * A stored dataset id without its provider segment: `dataforseo-labs/google/ranked-keywords`
 * becomes `google/ranked-keywords`. Customer-facing surfaces name an SEO source by the host's
 * connection label, never by the vendor behind it.
 */
export function seoDatasetWithoutVendor(dataset: string): string {
  return dataset.split('/').filter(segment => !SEO_PROVIDER_SEGMENT.test(segment)).join('/')
}
export const seoTargetKindSchema = z.enum(['domain', 'host'])
export const SeoTargetKinds = seoTargetKindSchema.enum
export const seoScopeKindSchema = z.enum(['project', 'group', 'market', 'property'])
export const SeoScopeKinds = seoScopeKindSchema.enum
export const seoRunStatusSchema = z.enum(['queued', 'running', 'completed', 'partial', 'failed', 'cancelled', 'reconciliation-required'])
export type SeoRunStatus = z.infer<typeof seoRunStatusSchema>
export const SeoRunStatuses = seoRunStatusSchema.enum
export const seoAvailabilitySchema = z.enum(['ready', 'unavailable'])
export const SeoAvailability = seoAvailabilitySchema.enum

export const seoTargetSchema = z.object({
  kind: seoTargetKindSchema,
  value: z.string().min(1).max(253),
  includeSubdomains: z.boolean(),
}).strict()
export type SeoTarget = z.infer<typeof seoTargetSchema>
export const seoScopeSelectionSchema = z.object({
  kind: seoScopeKindSchema,
  key: z.string().min(1).max(200).optional(),
  expectedPlanRevision: z.number().int().nonnegative().optional(),
}).strict()
export type SeoScopeSelection = z.infer<typeof seoScopeSelectionSchema>

/** The device a Google results page was collected for. Labs datasets do not say, so they read `unspecified`. */
export const seoDeviceSchema = z.enum(['desktop', 'mobile'])
export type SeoDevice = z.infer<typeof seoDeviceSchema>
export const SeoDevices = seoDeviceSchema.enum

/**
 * What a market-rankings profile searches on Google for each tracked query. Market
 * rankings always measure the project's tracked queries, never a separate keyword list.
 * `query` searches the query as written. `query-without-market-region` drops a trailing
 * ", <region>" when it names the market's region (the part of the market label after
 * its last comma), so "best apartments in Dallas, Dallas-Fort Worth" in the market
 * "Dallas, Dallas-Fort Worth" is searched as "best apartments in Dallas".
 */
export const seoSearchTextSchema = z.enum(['query', 'query-without-market-region'])
export type SeoSearchText = z.infer<typeof seoSearchTextSchema>
export const SeoSearchTexts = seoSearchTextSchema.enum

/**
 * Where one market's searches run. `key` names an Advanced market or one of its
 * groups (a market uses the first match among itself, its group and that group's
 * parents), or a Simple project location by label. `project` is the whole project.
 */
export const seoMarketLocationSchema = z.object({
  key: z.string().trim().min(1).max(200),
  locationCode: z.number().int().positive(),
  /** The provider's name for the location, shown beside results. */
  label: z.string().trim().min(1).max(200),
}).strict()
export type SeoMarketLocation = z.infer<typeof seoMarketLocationSchema>

/** One market-rankings refresh may run at most this many searches. */
export const SEO_MARKET_RANKING_MAX_SEARCHES = 1000
/** The key a project with no markets or locations uses for its one market. */
export const SEO_PROJECT_MARKET_KEY = 'project'

/** Market-rankings settings: required with that capability, rejected without it. */
export const seoRankingSettingsSchema = z.object({
  locations: z.array(seoMarketLocationSchema).max(500),
  /** How many organic results to check per search, in steps of 10. A target past this reads as not ranked. */
  depth: z.number().int().min(10).max(100).multipleOf(10),
  device: seoDeviceSchema,
  searchText: seoSearchTextSchema,
}).strict()
export type SeoRankingSettings = z.infer<typeof seoRankingSettingsSchema>

/** A saved scope is explicit. An omitted API field never silently selects a market. */
export const seoProfileInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  connectionId: z.string().min(1).max(100),
  capabilities: z.array(seoCapabilitySchema).min(1).max(6),
  targets: z.array(seoTargetSchema).max(20),
  /** Explicit comparison domains; saving them never starts provider work. */
  competitors: z.array(seoTargetSchema).max(5).optional(),
  keywords: z.array(z.string().trim().min(1).max(80).regex(/^\S+(?:\s+\S+){0,9}$/, 'Use at most 10 words per keyword.')).max(700),
  locationCode: z.number().int().positive(),
  languageCode: z.string().min(2).max(10),
  limit: z.number().int().min(1).max(1000),
  scope: seoScopeSelectionSchema,
  rankings: seoRankingSettingsSchema.optional(),
}).strict()
export type SeoProfileInput = z.infer<typeof seoProfileInputSchema>
// A distinct shape makes a checked edit fail closed on a server that only understands full replacements.
export const seoProfileWriteSchema = z.union([
  seoProfileInputSchema,
  z.object({
    profile: seoProfileInputSchema,
    expectedRevision: z.number().int().nonnegative(),
  }).strict(),
])
export type SeoProfileWrite = z.infer<typeof seoProfileWriteSchema>
export const seoProfileSchema = seoProfileInputSchema.extend({
  id: z.string(), revision: z.number().int().positive(),
  createdAt: z.string(), updatedAt: z.string(),
})
export type SeoProfile = z.infer<typeof seoProfileSchema>
export const seoProfileListSchema = z.object({ profiles: z.array(seoProfileSchema) }).strict()
export type SeoProfileList = z.infer<typeof seoProfileListSchema>

const seoLocationOptionSchema = z.object({ code: z.number().int().positive(), label: z.string() }).strict()
export type SeoLocationOption = z.infer<typeof seoLocationOptionSchema>
export const seoConnectionSummarySchema = z.object({
  id: z.string(), label: z.string(), provider: seoProviderSchema,
  locations: z.array(seoLocationOptionSchema).optional(),
  capabilities: z.array(seoCapabilitySchema),
  /** The deepest Google position this source checks for market rankings, when it is less than the profile limit. */
  maxRankingDepth: z.number().int().positive().optional(),
}).strict()
export type SeoConnectionSummary = z.infer<typeof seoConnectionSummarySchema>

/** The depth a source checks when a profile asks for one: what was asked, or the most the source can do. */
function rankingDepthOn(asked: number, limit: number): number {
  return asked > limit ? limit : asked
}

/**
 * The saved profile moved to another source, ready to save with the profile's
 * revision, or null when that source cannot supply every report in it. A
 * market-rankings depth the source cannot reach is shortened to its limit.
 */
export function seoProfileForConnection(
  { id: _id, revision: _revision, createdAt: _createdAt, updatedAt: _updatedAt, ...profile }: SeoProfile,
  connection: Pick<SeoConnectionSummary, 'id' | 'capabilities' | 'maxRankingDepth'>,
): SeoProfileInput | null {
  if (!profile.capabilities.every(capability => connection.capabilities.includes(capability))) return null
  const { rankings } = profile
  return {
    ...profile, connectionId: connection.id,
    ...(rankings && connection.maxRankingDepth !== undefined
      ? { rankings: { ...rankings, depth: rankingDepthOn(rankings.depth, connection.maxRankingDepth) } } : {}),
  }
}

export const seoContextSchema = z.object({
  available: z.boolean(), reason: z.string().nullable(),
  connections: z.array(seoConnectionSummarySchema),
  scopes: z.array(z.object({
    kind: seoScopeKindSchema, key: z.string().nullable(), label: z.string(),
    planRevision: z.number().int().nonnegative().optional(),
    supported: z.boolean(), reason: z.string().nullable(),
    capabilities: z.array(seoCapabilitySchema).optional(),
  }).strict()),
  access: z.object({ canRun: z.boolean(), canWrite: z.boolean() }).strict(),
}).strict()
export type SeoContext = z.infer<typeof seoContextSchema>
export const seoStatusSchema = z.object({
  available: z.boolean(), reason: z.string().nullable(),
  capabilities: z.array(seoCapabilitySchema),
  profileCount: z.number().int().nonnegative(),
  latestRunId: z.string().nullable(),
  latestRunStatus: seoRunStatusSchema.nullable(),
  lastCompletedAt: z.string().nullable(),
}).strict()
export type SeoStatus = z.infer<typeof seoStatusSchema>

export const seoEstimateInputSchema = z.object({ profileId: z.string().min(1) }).strict()
export type SeoEstimateInput = z.infer<typeof seoEstimateInputSchema>
export const seoRefreshIntentInputSchema = seoEstimateInputSchema
export type SeoRefreshIntentInput = SeoEstimateInput
/** Customer-safe intent. Its opaque token must not disclose financial claims. */
export const seoQuoteSchema = z.object({
  token: z.string(), expiresAt: z.string(), profileId: z.string(),
  profileRevision: z.number().int().positive(), taskCount: z.number().int().nonnegative(),
  targets: z.array(seoTargetSchema), capabilities: z.array(seoCapabilitySchema),
  marketLocations: z.array(seoLocationOptionSchema).optional(),
  availability: seoAvailabilitySchema, reason: z.string().nullable(),
}).strict()
export type SeoQuote = z.infer<typeof seoQuoteSchema>
export const seoRefreshIntentSchema = seoQuoteSchema
export type SeoRefreshIntent = SeoQuote
export const seoSyncInputSchema = z.object({
  quoteToken: z.string().min(1).max(16384), idempotencyKey: z.string().min(1).max(200),
}).strict()
export type SeoSyncInput = z.infer<typeof seoSyncInputSchema>

export const seoProvenanceSchema = z.object({
  provider: seoProviderSchema, dataset: z.string(), engine: z.literal('google'),
  locationCode: z.number().int().positive(), languageCode: z.string(),
  device: z.union([z.literal('unspecified'), seoDeviceSchema]),
  collectedAt: z.string(), sourceUpdatedAt: z.string().nullable(),
}).strict()
export type SeoProvenance = z.infer<typeof seoProvenanceSchema>
export const seoMonthlyVolumeSchema = z.object({
  year: z.number().int(), month: z.number().int().min(1).max(12),
  searchVolume: z.number().int().nonnegative().nullable(),
}).strict()
export const seoKeywordMetricsSchema = z.object({
  keyword: z.string(), searchVolume: z.number().int().nonnegative().nullable(),
  cpcUsd: z.number().nonnegative().nullable(),
  adCompetition: fraction(z.number().min(0).max(1)).nullable(),
  keywordDifficulty: z.number().min(0).max(100).nullable().describe('Provider difficulty score on a 0–100 scale; not a percentage.'),
  searchIntent: z.string().nullable(),
  monthlySearches: z.array(seoMonthlyVolumeSchema),
  coreKeyword: z.string().nullable(), provenance: seoProvenanceSchema,
}).strict()
export type SeoKeywordMetrics = z.infer<typeof seoKeywordMetricsSchema>
export const seoDomainIntelligenceSchema = z.object({
  target: seoTargetSchema,
  organicKeywords: z.number().int().nonnegative().nullable(),
  estimatedOrganicTraffic: z.number().nonnegative().nullable(),
  estimatedOrganicTrafficValueUsd: z.number().nonnegative().nullable(),
  top1: z.number().int().nonnegative().nullable(),
  top2To3: z.number().int().nonnegative().nullable(),
  top4To10: z.number().int().nonnegative().nullable(),
  top11To20: z.number().int().nonnegative().nullable(),
  provenance: seoProvenanceSchema,
}).strict()
export type SeoDomainIntelligence = z.infer<typeof seoDomainIntelligenceSchema>
export const seoRankedKeywordSchema = z.object({
  target: seoTargetSchema, keyword: z.string(), url: z.string().nullable(),
  rankOrganic: z.number().int().positive().nullable(),
  rankAbsolute: z.number().int().positive().nullable(),
  searchVolume: z.number().int().nonnegative().nullable(),
  estimatedTraffic: z.number().nonnegative().nullable(),
  cpcUsd: z.number().nonnegative().nullable(),
  keywordDifficulty: z.number().min(0).max(100).nullable().describe('Provider difficulty score on a 0–100 scale; not a percentage.'),
  serpFeatures: z.array(z.string()), provenance: seoProvenanceSchema,
}).strict()
export type SeoRankedKeyword = z.infer<typeof seoRankedKeywordSchema>

/** A competing domain observed in the provider's organic search database for this target and locale. */
export const seoCompetitorSchema = z.object({
  target: seoTargetSchema, domain: z.string(),
  sharedKeywords: z.number().int().nonnegative().nullable(),
  /** The competitor's average organic position across shared searches. */
  averagePosition: z.number().nonnegative().nullable(),
  organicKeywords: z.number().int().nonnegative().nullable(),
  estimatedOrganicTraffic: z.number().nonnegative().nullable(),
  provenance: seoProvenanceSchema,
}).strict()
export type SeoCompetitor = z.infer<typeof seoCompetitorSchema>
export const seoKeywordGapModeSchema = z.enum(['shared', 'missing'])
export type SeoKeywordGapMode = z.infer<typeof seoKeywordGapModeSchema>
export const SeoKeywordGapModes = seoKeywordGapModeSchema.enum
export const seoKeywordGapKindSchema = z.enum(['shared', 'missing', 'outranked'])
export type SeoKeywordGapKind = z.infer<typeof seoKeywordGapKindSchema>
export const SeoKeywordGapKinds = seoKeywordGapKindSchema.enum
/** Missing means absent from the provider's database result for this pair, never a fresh Google rank check. */
export const seoKeywordGapSchema = z.object({
  target: seoTargetSchema, competitor: seoTargetSchema, keyword: z.string(),
  targetRankOrganic: z.number().int().positive().nullable(),
  competitorRankOrganic: z.number().int().positive(),
  targetUrl: z.string().nullable(), competitorUrl: z.string().nullable(),
  searchVolume: z.number().int().nonnegative().nullable(),
  keywordDifficulty: z.number().min(0).max(100).nullable().describe('Provider difficulty score on a 0–100 scale; not a percentage.'),
  cpcUsd: z.number().nonnegative().nullable(),
  kind: seoKeywordGapKindSchema,
  /** Target organic position minus competitor position; positive means the competitor is ahead. Null when the target is absent. */
  rankGap: z.number().int().nullable(),
  provenance: seoProvenanceSchema,
}).strict()
export type SeoKeywordGap = z.infer<typeof seoKeywordGapSchema>

/** The comparison between two observed positions; an absent target is a provider-reported missing search. */
export function seoKeywordGapComparison(targetRankOrganic: number | null, competitorRankOrganic: number): Pick<SeoKeywordGap, 'kind' | 'rankGap'> {
  if (targetRankOrganic === null) return { kind: SeoKeywordGapKinds.missing, rankGap: null }
  const rankGap = targetRankOrganic - competitorRankOrganic
  return { kind: rankGap > 0 ? SeoKeywordGapKinds.outranked : SeoKeywordGapKinds.shared, rankGap }
}

/** The market and tracked query one market-rankings search answers. */
export const seoMarketRankingContextSchema = z.object({
  marketKey: z.string(), marketLabel: z.string(),
  /** The market's top-level group (a metro, say), or null when it has none. */
  regionKey: z.string().nullable(), regionLabel: z.string().nullable(),
  queryId: z.string().nullable(), queryText: z.string(), queryClass: queryClassSchema,
}).strict()
export type SeoMarketRankingContext = z.infer<typeof seoMarketRankingContextSchema>

const seoMarketRankingCompetitorSchema = z.object({ domain: z.string(), rankOrganic: z.number().int().positive() }).strict()

/**
 * How one market-rankings search ended. `completed` checked the requested depth. `partial`
 * got back only some of its results pages, so `depth` is how far it reached. `failed` got no
 * usable results, and `cancelled` never ran: both keep their rows, so a market shows which of
 * its queries have no rank instead of silently listing fewer.
 */
export const seoMarketRankingSearchStatusSchema = z.enum(['completed', 'partial', 'failed', 'cancelled'])
export type SeoMarketRankingSearchStatus = z.infer<typeof seoMarketRankingSearchStatusSchema>
export const SeoMarketRankingSearchStatuses = seoMarketRankingSearchStatusSchema.enum

/**
 * The target's position for one tracked query, searched on Google from the
 * market's location. In a `completed` or `partial` row a null rank means the
 * target was not in the checked results (`depth`); a `failed` or `cancelled`
 * row has no rank because the search returned nothing.
 */
export const seoMarketRankingSchema = seoMarketRankingContextSchema.extend({
  /** The exact text searched on Google for `queryText` (see `seoSearchTextSchema`). */
  searchText: z.string(), locationLabel: z.string(), target: seoTargetSchema,
  searchStatus: seoMarketRankingSearchStatusSchema,
  rankOrganic: z.number().int().positive().nullable(),
  rankAbsolute: z.number().int().positive().nullable(),
  url: z.string().nullable(),
  /** Organic results the search checked: the requested depth, less when partial, 0 when it failed or never ran. */
  depth: z.number().int().nonnegative(),
  /** Tracked competitors found in the same results at their best organic position, best first. */
  competitors: z.array(seoMarketRankingCompetitorSchema),
  /** Where the results came from; null when the search returned none. */
  provenance: seoProvenanceSchema.nullable(),
}).strict()
export type SeoMarketRanking = z.infer<typeof seoMarketRankingSchema>

/**
 * Where a query landed: page 1 (ranks 1 to 10), ranks 11 to 20, rank 21 or deeper, not in the
 * requested depth, partly checked (a partial search that did not reach the site, so ranks past
 * its `depth` are unknown), or no result because the search failed or was cancelled.
 */
export const seoMarketRankingOutcomeSchema = z.enum(['page-1', 'ranks-11-20', 'ranks-21-plus', 'not-ranked', 'partly-checked', 'failed', 'cancelled'])
export const SeoMarketRankingOutcomes = seoMarketRankingOutcomeSchema.enum
export type SeoMarketRankingOutcome = z.infer<typeof seoMarketRankingOutcomeSchema>

/** One market-rankings row as the list read returns it: the stored row, where it landed, and whether a tracked rival ranks ahead. */
export const seoMarketRankingRowSchema = seoMarketRankingSchema.extend({
  outcome: seoMarketRankingOutcomeSchema,
  /** A tracked competitor ranks within the checked `depth`, and the target ranks lower or is not in it. A rival past the checked depth is never ahead: the target can rank in the results the search did not check. */
  rivalAhead: z.boolean(),
  topCompetitor: seoMarketRankingCompetitorSchema.nullable(),
  /** Target position minus the best tracked competitor's position; null if either position is unavailable or past the checked `depth`. */
  rankGap: z.number().int().nullable(),
}).strict()
export type SeoMarketRankingRow = z.infer<typeof seoMarketRankingRowSchema>

export const seoResultsSchema = z.object({
  keywordMetrics: z.array(seoKeywordMetricsSchema),
  domainIntelligence: z.array(seoDomainIntelligenceSchema),
  rankedKeywords: z.array(seoRankedKeywordSchema),
  marketRankings: z.array(seoMarketRankingSchema),
  competitors: z.array(seoCompetitorSchema),
  keywordGaps: z.array(seoKeywordGapSchema),
}).strict()
export type SeoResults = z.infer<typeof seoResultsSchema>

/** A market-rankings row as stored: rows saved before `searchStatus` existed are completed searches without it. */
export type StoredSeoMarketRanking = Omit<SeoMarketRanking, 'searchStatus'> & Partial<Pick<SeoMarketRanking, 'searchStatus'>>

/** Stored tasks can predate market rankings, competitor discovery, or keyword-gap datasets. */
export type StoredSeoResults = Omit<SeoResults, 'marketRankings' | 'competitors' | 'keywordGaps'> & {
  marketRankings?: StoredSeoMarketRanking[]
  competitors?: SeoCompetitor[]
  keywordGaps?: SeoKeywordGap[]
}

/** A fresh accumulator for normalized SEO observations. */
export function emptySeoResults(): SeoResults {
  return { keywordMetrics: [], domainIntelligence: [], rankedKeywords: [], marketRankings: [], competitors: [], keywordGaps: [] }
}

/**
 * The region a market label names: the part after its last comma, so
 * "Buckhead, Atlanta" is "Atlanta". Null for a label without a comma.
 */
export function marketRegionName(marketLabel: string): string | null {
  const comma = marketLabel.lastIndexOf(',')
  if (comma < 0) return null
  const region = marketLabel.slice(comma + 1).trim()
  return region || null
}

/**
 * The text a tracked query is searched as on Google. Whitespace is collapsed. With
 * `query-without-market-region`, a trailing ", <region>" is dropped only when it is
 * exactly the market label's region, ignoring case; any other query is kept as written.
 */
export function seoSearchTextForQuery(queryText: string, marketLabel: string | null, rule: SeoSearchText): string {
  const text = queryText.replace(/\s+/g, ' ').trim()
  if (rule === SeoSearchTexts.query || marketLabel === null) return text
  const region = marketRegionName(marketLabel.replace(/\s+/g, ' '))
  if (!region) return text
  const suffix = `, ${region}`
  if (text.length <= suffix.length || text.slice(-suffix.length).toLowerCase() !== suffix.toLowerCase()) return text
  return text.slice(0, -suffix.length).trim()
}

export const seoRunSchema = z.object({
  id: z.string(), projectId: z.string(), profileId: z.string(),
  profileRevision: z.number().int().positive(),
  locationCode: z.number().int().positive(), languageCode: z.string(),
  cancelRequested: z.boolean(),
  status: seoRunStatusSchema, capabilities: z.array(seoCapabilitySchema),
  scope: seoScopeSelectionSchema, taskCount: z.number().int().nonnegative(),
  completedTasks: z.number().int().nonnegative(), failedTasks: z.number().int().nonnegative(),
  createdAt: z.string(), startedAt: z.string().nullable(), finishedAt: z.string().nullable(),
  error: z.string().nullable(),
}).strict()
export type SeoRun = z.infer<typeof seoRunSchema>
export const seoTaskSchema = z.object({
  id: z.string(), capability: seoCapabilitySchema, target: seoTargetSchema.nullable(),
  /** Keyword gaps: the comparison domain and shared/missing population, including failed tasks. */
  comparison: z.object({ competitor: seoTargetSchema, mode: seoKeywordGapModeSchema }).strict().nullable(),
  status: seoRunStatusSchema, error: z.string().nullable(), remoteTaskId: z.string().nullable(),
  /** Market rankings: the text searched on Google and where from, so a failed search can be named. Null for other datasets. */
  searchText: z.string().nullable(), locationLabel: z.string().nullable(),
  /** A second attempt at a search whose first attempt hit a search-engine error. It replaces that attempt, which is not listed. */
  retried: z.boolean(),
}).strict()
export type SeoTask = z.infer<typeof seoTaskSchema>
export const seoResultCountsSchema = z.object({
  keywordMetrics: z.number().int().nonnegative(),
  domainIntelligence: z.number().int().nonnegative(),
  rankedKeywords: z.number().int().nonnegative(),
  marketRankings: z.number().int().nonnegative(),
  competitors: z.number().int().nonnegative(),
  keywordGaps: z.number().int().nonnegative(),
}).strict()
export const seoRunDetailSchema = seoRunSchema.extend({
  tasks: z.array(seoTaskSchema), results: seoResultsSchema,
  resultCounts: seoResultCountsSchema, resultsTruncated: z.boolean(),
})
export type SeoRunDetail = z.infer<typeof seoRunDetailSchema>
export const seoRunListSchema = z.object({ runs: z.array(seoRunSchema) }).strict()
export type SeoRunList = z.infer<typeof seoRunListSchema>
export const seoEvidenceQuerySchema = z.object({
  profileId: z.string().optional(), runId: z.string().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(100000).optional(),
}).strict()
export type SeoEvidenceQuery = z.infer<typeof seoEvidenceQuerySchema>
const seoPageShape = {
  runId: z.string().nullable(), total: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(100), offset: z.number().int().nonnegative(),
}
export const seoRankedKeywordRowSchema = seoRankedKeywordSchema.extend({
  /** Whether this Google search also matches a tracked query in the project's AI Visibility basket. */
  trackedInAiVisibility: z.boolean().optional(),
  /** Best organic position in the update named by `comparedWith`. Null when that update did not hold this search, which does not mean the site had no position. */
  previousRank: z.number().int().positive().nullable().optional(),
  /** Places gained since then: above zero moved up, below zero moved down. Null without an earlier position. */
  rankChange: z.number().int().nullable().optional(),
  /** What Google Search Console counted for this exact query, when asked for. Null when it reported none. A measurement beside the source's estimates, never added to them. */
  searchConsole: z.object({ clicks: z.number().int().nonnegative(), impressions: z.number().int().nonnegative() }).strict().nullable().optional(),
}).strict()
export type SeoRankedKeywordRow = z.infer<typeof seoRankedKeywordRowSchema>

export const seoRankedKeywordBandSchema = z.enum(['top-3', '4-10', '11-20', '21-plus'])
export const SeoRankedKeywordBands = seoRankedKeywordBandSchema.enum
export type SeoRankedKeywordBand = z.infer<typeof seoRankedKeywordBandSchema>

/** Which way a search moved since the update its position is compared with. */
export const seoRankedKeywordMoveSchema = z.enum(['up', 'down'])
export const SeoRankedKeywordMoves = seoRankedKeywordMoveSchema.enum
export type SeoRankedKeywordMove = z.infer<typeof seoRankedKeywordMoveSchema>
export const seoRankedKeywordMoveCountsSchema = z.object({
  up: z.number().int().nonnegative(),
  down: z.number().int().nonnegative(),
  same: z.number().int().nonnegative(),
}).strict()
export type SeoRankedKeywordMoveCounts = z.infer<typeof seoRankedKeywordMoveCountsSchema>
/** The earlier update positions are compared with: the one before, from the same source with the same settings. */
export const seoComparedUpdateSchema = z.object({ runId: z.string(), observedAt: z.string() }).strict()
export type SeoComparedUpdate = z.infer<typeof seoComparedUpdateSchema>

export const seoRankedKeywordSortSchema = z.enum(['keyword', '-keyword', 'rank', '-rank', 'volume', '-volume', 'traffic', '-traffic', 'difficulty', '-difficulty'])
export const SeoRankedKeywordSorts = seoRankedKeywordSortSchema.enum
export type SeoRankedKeywordSort = z.infer<typeof seoRankedKeywordSortSchema>

export const seoRankedKeywordBandCountsSchema = z.object({
  top3: z.number().int().nonnegative(),
  pos4To10: z.number().int().nonnegative(),
  pos11To20: z.number().int().nonnegative(),
  pos21Plus: z.number().int().nonnegative(),
  unranked: z.number().int().nonnegative(),
}).strict()
export type SeoRankedKeywordBandCounts = z.infer<typeof seoRankedKeywordBandCountsSchema>

export const seoKeywordGapCountsSchema = z.object({
  missing: z.number().int().nonnegative(),
  outranked: z.number().int().nonnegative(),
  shared: z.number().int().nonnegative(),
}).strict()
export type SeoKeywordGapCounts = z.infer<typeof seoKeywordGapCountsSchema>

export const seoRankedKeywordPageSchema = z.object({
  url: z.string().nullable(),
  keywordCount: z.number().int().nonnegative(),
  top3Count: z.number().int().nonnegative(),
  top10Count: z.number().int().nonnegative(),
  bestRank: z.number().int().positive().nullable(),
  totalEstimatedTraffic: z.number().nonnegative().nullable(),
  topKeyword: z.string(),
}).strict()
export type SeoRankedKeywordPage = z.infer<typeof seoRankedKeywordPageSchema>

export const seoRankedKeywordPreviewSchema = z.object({
  keyword: z.string(),
  url: z.string().nullable(),
  rankOrganic: z.number().int().positive().nullable(),
  searchVolume: z.number().int().nonnegative().nullable(),
  estimatedTraffic: z.number().nonnegative().nullable(),
  trackedInAiVisibility: z.boolean(),
  /** Position in the overview's `rankingsComparedWith` update. Null when that update did not hold this search. */
  previousRank: z.number().int().positive().nullable().optional(),
  /** Places gained since then: above zero moved up, below zero moved down. Null without an earlier position. */
  rankChange: z.number().int().nullable().optional(),
}).strict()
export type SeoRankedKeywordPreview = z.infer<typeof seoRankedKeywordPreviewSchema>

const seoMonthlyTotalSchema = seoMonthlyVolumeSchema.extend({ searchVolume: z.number().int().nonnegative() }).strict()
/** How often people made the saved searches each month, added up over the same searches in every month. */
export const seoMonthlyDemandSchema = z.object({
  points: z.array(seoMonthlyTotalSchema).describe('Oldest month first. Every month adds up the same searches, so the months compare.'),
  searchCount: z.number().int().positive().describe('Saved searches with a figure for every month in points. Only these are added up.'),
  totalSearchCount: z.number().int().positive().describe('All saved searches in the update, with or without monthly figures.'),
  latest: seoMonthlyTotalSchema,
  busiest: seoMonthlyTotalSchema.describe('The month with the highest total, the latest one on a tie.'),
}).strict()
export type SeoMonthlyDemand = z.infer<typeof seoMonthlyDemandSchema>

export const seoKeywordMetricsListSchema = z.object({
  ...seoPageShape, items: z.array(seoKeywordMetricsSchema),
  /** Counts every saved search of the update, not only this page. Absent when the source gave no months that compare. */
  monthlyDemand: seoMonthlyDemandSchema.optional(),
}).strict()
export const seoDomainIntelligenceListSchema = z.object({ ...seoPageShape, items: z.array(seoDomainIntelligenceSchema) }).strict()
export const seoRankedKeywordListSchema = z.object({
  ...seoPageShape,
  items: z.array(seoRankedKeywordRowSchema),
  /** Disjoint rank-band counts across saved rows matching `q` (before applying `band`). */
  bandCounts: seoRankedKeywordBandCountsSchema.optional(),
  /** Absent when no earlier update compares. */
  comparedWith: seoComparedUpdateSchema.optional(),
  /** Moves across saved rows matching `q` and `band` (before applying `move`), over the searches both updates hold. */
  moveCounts: seoRankedKeywordMoveCountsSchema.optional(),
  /** The days `searchConsole` covers. Absent unless asked for, and without Search Console data. */
  searchConsoleWindow: z.object({ startDate: z.string(), endDate: z.string() }).strict().optional(),
  /** Server-aggregated per-URL roll-up when requested with `includePages=true`. */
  pages: z.array(seoRankedKeywordPageSchema).optional(),
  totalPages: z.number().int().nonnegative().optional(),
}).strict()
export type SeoKeywordMetricsList = z.infer<typeof seoKeywordMetricsListSchema>
export type SeoDomainIntelligenceList = z.infer<typeof seoDomainIntelligenceListSchema>
export type SeoRankedKeywordList = z.infer<typeof seoRankedKeywordListSchema>
export const seoRankedKeywordQuerySchema = seoEvidenceQuerySchema.extend({
  /** Case-insensitive text found in the search term or ranking URL. */
  q: z.string().trim().min(1).max(200).optional(),
  /** Restrict rows to one organic rank band. */
  band: seoRankedKeywordBandSchema.optional(),
  /** Restrict rows to searches that moved this way since the update before. */
  move: seoRankedKeywordMoveSchema.optional(),
  /** Sort all filtered rows before pagination; nulls stay last in either direction. */
  sort: seoRankedKeywordSortSchema.optional(),
  /** Include server-computed per-URL roll-up (`pages`, `totalPages`) over matching rows. */
  includePages: z.boolean().optional(),
  /** Add each row's Google Search Console clicks and impressions over the last 30 published days. */
  includeSearchConsole: z.boolean().optional(),
}).strict()
export type SeoRankedKeywordQuery = z.infer<typeof seoRankedKeywordQuerySchema>
export const seoCompetitorListSchema = z.object({ ...seoPageShape, items: z.array(seoCompetitorSchema) }).strict()
export type SeoCompetitorList = z.infer<typeof seoCompetitorListSchema>
export const seoKeywordGapListSchema = z.object({ ...seoPageShape, items: z.array(seoKeywordGapSchema) }).strict()
export type SeoKeywordGapList = z.infer<typeof seoKeywordGapListSchema>
/** Explicit organic-research order; omitted sorts retain the saved source order. Null values always sort last. */
export const seoCompetitorSortSchema = z.enum(['domain', '-domain', 'shared', '-shared', 'position', '-position', 'traffic', '-traffic'])
export const SeoCompetitorSorts = seoCompetitorSortSchema.enum
export type SeoCompetitorSort = z.infer<typeof seoCompetitorSortSchema>
export const seoKeywordGapSortSchema = z.enum(['keyword', '-keyword', 'kind', '-kind', 'target-rank', '-target-rank', 'competitor-rank', '-competitor-rank', 'rank-gap', '-rank-gap', 'volume', '-volume'])
export const SeoKeywordGapSorts = seoKeywordGapSortSchema.enum
export type SeoKeywordGapSort = z.infer<typeof seoKeywordGapSortSchema>
export const seoCompetitorQuerySchema = seoEvidenceQuerySchema.extend({ sort: seoCompetitorSortSchema.optional() }).strict()
export type SeoCompetitorQuery = z.infer<typeof seoCompetitorQuerySchema>
export const seoKeywordGapQuerySchema = seoEvidenceQuerySchema.extend({
  /** Shared includes the outranked subset; missing and outranked select their exact category. */
  kind: seoKeywordGapKindSchema.optional(),
  /** Case-insensitive text found in the search term or comparison competitor domain. */
  q: z.string().trim().min(1).max(200).optional(),
  sort: seoKeywordGapSortSchema.optional(),
}).strict()
export type SeoKeywordGapQuery = z.infer<typeof seoKeywordGapQuerySchema>
/**
 * Market-rankings outcome filters: one outcome, `needs-work` (ranks 11 and deeper, not
 * ranked or partly checked: everything off page 1 that has a result), or `rival-ahead`.
 */
export const seoMarketRankingFilterSchema = z.enum(['needs-work', 'page-1', 'ranks-11-20', 'ranks-21-plus', 'lower', 'not-ranked', 'partly-checked', 'rival-ahead', 'failed', 'cancelled'])
export const SeoMarketRankingFilters = seoMarketRankingFilterSchema.enum
export type SeoMarketRankingFilter = z.infer<typeof seoMarketRankingFilterSchema>
/**
 * Market-rankings row order. `market` (the default) reads region, market, then search
 * text. `rank` puts the best rank first, then partly checked rows, then rows not in the
 * results with the strongest rival first, then searches with no result; `-rank` puts rows
 * not in the results first, then partly checked rows, then the worst rank. `query` and
 * `-query` order by query text.
 */
export const seoMarketRankingSortSchema = z.enum(['market', 'rank', '-rank', 'query', '-query'])
export const SeoMarketRankingSorts = seoMarketRankingSortSchema.enum
export type SeoMarketRankingSort = z.infer<typeof seoMarketRankingSortSchema>
/** Market-rankings evidence narrows to one market or one region (both apply when given), an outcome and query text. */
export const seoMarketRankingQuerySchema = seoEvidenceQuerySchema.extend({
  marketKey: z.string().min(1).max(200).optional(),
  regionKey: z.string().min(1).max(200).optional(),
  outcome: seoMarketRankingFilterSchema.optional(),
  /** Case-insensitive text found in the query, its searched text or its market label. */
  q: z.string().trim().min(1).max(200).optional(),
  sort: seoMarketRankingSortSchema.optional(),
}).strict()
export type SeoMarketRankingQuery = z.infer<typeof seoMarketRankingQuerySchema>
/** One page of rows in the requested order (region, market and search text by default). */
export const seoMarketRankingListSchema = z.object({ ...seoPageShape, items: z.array(seoMarketRankingRowSchema) }).strict()
export type SeoMarketRankingList = z.infer<typeof seoMarketRankingListSchema>

/**
 * Rows by outcome. The outcome counts add up to `queries`; `needsWork` is ranks 11-20 plus
 * 21 and deeper plus not ranked plus partly checked (a partial page holds at least the top 10).
 */
export const seoMarketRankingCountsSchema = z.object({
  queries: z.number().int().nonnegative(),
  page1: z.number().int().nonnegative(),
  ranks11To20: z.number().int().nonnegative(),
  ranks21Plus: z.number().int().nonnegative(),
  /** Not in the requested depth: only searches that checked all of it, never a partial one. */
  notRanked: z.number().int().nonnegative(),
  /** A partial search that did not reach the site; ranks past what it checked are unknown. */
  partlyChecked: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  needsWork: z.number().int().nonnegative(),
  /** Rows where a tracked competitor ranks above the target; overlaps the outcome counts. */
  rivalAhead: z.number().int().nonnegative(),
}).strict()
export type SeoMarketRankingCounts = z.infer<typeof seoMarketRankingCountsSchema>
export const seoMarketRankingGroupKindSchema = z.enum(['region', 'market'])
export const SeoMarketRankingGroupKinds = seoMarketRankingGroupKindSchema.enum
export type SeoMarketRankingGroupKind = z.infer<typeof seoMarketRankingGroupKindSchema>
/** One region (a metro) or one market with its rows' counts. */
export const seoMarketRankingGroupSchema = z.object({
  key: z.string(), label: z.string(), kind: seoMarketRankingGroupKindSchema, counts: seoMarketRankingCountsSchema,
}).strict()
export type SeoMarketRankingGroup = z.infer<typeof seoMarketRankingGroupSchema>
/** A summary narrows to one region or one market; with neither it covers the whole profile. */
export const seoMarketRankingSummaryQuerySchema = seoEvidenceQuerySchema.pick({ profileId: true, runId: true }).extend({
  marketKey: z.string().min(1).max(200).optional(),
  regionKey: z.string().min(1).max(200).optional(),
}).strict()
export type SeoMarketRankingSummaryQuery = z.infer<typeof seoMarketRankingSummaryQuerySchema>
/**
 * Outcome counts for the selected scope and the groups under it: regions for the
 * whole profile (markets without a region stand alone), markets within one region,
 * none within one market. Groups come in needs-work order: most ranks 11-20, then
 * most ranks 21 and deeper, then label. `depth` is the results each search asked for
 * (a partial search's rows say how far they reached).
 */
export const seoMarketRankingSummarySchema = z.object({
  runId: z.string().nullable(), depth: z.number().int().positive().nullable(),
  regionKey: z.string().nullable(), marketKey: z.string().nullable(),
  /** Names of the selected region and market; null when none is selected or the refresh has no rows for it. */
  regionLabel: z.string().nullable(), marketLabel: z.string().nullable(),
  totals: seoMarketRankingCountsSchema, groups: z.array(seoMarketRankingGroupSchema),
}).strict()
export type SeoMarketRankingSummary = z.infer<typeof seoMarketRankingSummarySchema>
/** Where one tracked search stands on Google's first page and in AI answers. */
export const seoAiStandingSchema = z.enum(['google-only', 'ai-only', 'both', 'neither'])
export const SeoAiStandings = seoAiStandingSchema.enum
export type SeoAiStanding = z.infer<typeof seoAiStandingSchema>

/**
 * Google is strong at organic positions 1 to 10. AI answers are strong when at least half of
 * the measured answers mention the project. The two are read side by side, never combined.
 */
export function seoAiStanding(rankOrganic: number | null, mentionedCount: number, answerCount: number): SeoAiStanding {
  const google = rankOrganic !== null && rankOrganic <= 10
  const ai = answerCount > 0 && mentionedCount * 2 >= answerCount
  if (google) return ai ? SeoAiStandings.both : SeoAiStandings['google-only']
  return ai ? SeoAiStandings['ai-only'] : SeoAiStandings.neither
}

export const seoAiAnswerRowSchema = z.object({
  /** The search as Google was asked it. */
  keyword: z.string(),
  /** Null when the search was checked to its full depth and the site was not in it. */
  rankOrganic: z.number().int().positive().nullable(),
  /** Answers of the latest AI Visibility check with a measured mention, and how many mention the project. */
  answerCount: z.number().int().positive(),
  mentionedCount: z.number().int().nonnegative(),
  standing: seoAiStandingSchema,
}).strict()
export type SeoAiAnswerRow = z.infer<typeof seoAiAnswerRowSchema>
export const seoAiAnswersSchema = z.object({
  /** The AI Visibility check the answers come from; null before the first one. */
  checkedAt: z.string().nullable(),
  /** Every matched search, so a capped list still states its size. */
  total: z.number().int().nonnegative(),
  /** Searches on Google's first page that AI answers rarely mention come first. Non-brand queries only. */
  items: z.array(seoAiAnswerRowSchema),
}).strict()
export type SeoAiAnswers = z.infer<typeof seoAiAnswersSchema>

/** What else Google shows on a results page, in the groups a reader knows. */
export const seoResultsFeatureSchema = z.enum(['questions', 'local', 'ai-overview', 'images', 'videos', 'featured-answer', 'products', 'news'])
export const SeoResultsFeatures = seoResultsFeatureSchema.enum
export type SeoResultsFeature = z.infer<typeof seoResultsFeatureSchema>

/** How hard a search is to rank for: easy below 30, medium from 30 to 59, hard from 60, on the source's 0 to 100 scale. */
export const seoDifficultyLevelSchema = z.enum(['easy', 'medium', 'hard'])
export const SeoDifficultyLevels = seoDifficultyLevelSchema.enum
export type SeoDifficultyLevel = z.infer<typeof seoDifficultyLevelSchema>

export const seoOverviewDemandSchema = z.object({
  /** Absent when the source gave no months that compare. */
  monthly: seoMonthlyDemandSchema.optional(),
  /** Saved searches at each level. Searches without a difficulty are left out. */
  difficulty: z.object({ easy: z.number().int().nonnegative(), medium: z.number().int().nonnegative(), hard: z.number().int().nonnegative() }).strict(),
  /** The saved searches people make most. */
  top: z.array(seoKeywordMetricsSchema.pick({ keyword: true, searchVolume: true, keywordDifficulty: true })),
}).strict()
export type SeoOverviewDemand = z.infer<typeof seoOverviewDemandSchema>

export const seoOverviewCompetitorSchema = z.object({
  domain: z.string(),
  /** What the dashboard calls this competitor. */
  label: z.string(),
  /** Searches both sites rank for. */
  sharedSearches: z.number().int().nonnegative().nullable(),
  /** Of those, the searches where the competitor ranks higher. Null without a search-by-search comparison. */
  aheadOfYou: z.number().int().nonnegative().nullable(),
}).strict()
export type SeoOverviewCompetitor = z.infer<typeof seoOverviewCompetitorSchema>

export const seoOverviewSchema = z.object({
  status: seoStatusSchema, profiles: z.array(seoProfileSchema), latestRun: seoRunSchema.nullable(),
  evidenceRunId: z.string().nullable(),
  evidenceRun: seoRunSchema.nullable(),
  summary: z.object({
    target: seoTargetSchema,
    organicKeywords: z.number().int().nonnegative().nullable(),
    inTop10: z.number().int().nonnegative().nullable(),
    estimatedOrganicTraffic: z.number().nonnegative().nullable(),
    /** See `estimatedTrafficDisagrees` on a trend point. The value in ads comes from the same estimate, so it is null too. */
    estimatedTrafficDisagrees: z.literal(true).optional(),
    top1: z.number().int().nonnegative().nullable().optional(),
    top2To3: z.number().int().nonnegative().nullable().optional(),
    top4To10: z.number().int().nonnegative().nullable().optional(),
    top11To20: z.number().int().nonnegative().nullable().optional(),
    beyond20: z.number().int().nonnegative().nullable().optional(),
    /** What the estimated monthly visits would cost as search ads, in US dollars. The source's estimate, null when it gave none. */
    estimatedOrganicTrafficValueUsd: z.number().nonnegative().nullable().optional(),
    provenance: seoProvenanceSchema,
  }).strict().nullable(),
  keywordMetricsCount: z.number().int().nonnegative(),
  domainIntelligenceCount: z.number().int().nonnegative(),
  rankedKeywordCount: z.number().int().nonnegative(),
  /** Rows the market-rankings read returns for the evidence refresh, searches that failed or never ran included. */
  marketRankingCount: z.number().int().nonnegative(),
  competitorCount: z.number().int().nonnegative(),
  keywordGapCount: z.number().int().nonnegative(),
  /** Disjoint organic rank-band counts across saved ranked-keywords rows in the evidence refresh. */
  rankedKeywordBands: seoRankedKeywordBandCountsSchema.optional(),
  /** Disjoint 3-way counts across saved keyword-gap rows in the evidence refresh. */
  keywordGapCounts: seoKeywordGapCountsSchema.optional(),
  /** Top saved Google searches ranking in positions 1–10, annotated with AI Visibility overlap. */
  topRankedKeywords: z.array(seoRankedKeywordPreviewSchema).optional(),
  /** Top saved Google searches ranking in positions 11–20 (close to page 1), annotated with AI Visibility overlap. */
  closeToPage1Keywords: z.array(seoRankedKeywordPreviewSchema).optional(),
  /** Outcome totals for market-rankings profiles so Overview can show current distribution in one read. */
  marketRankingSummary: z.object({
    depth: z.number().int().positive().nullable(),
    totals: seoMarketRankingCountsSchema,
  }).strict().nullable().optional(),
  /** Tracked searches with a Google position beside what AI answers did with them. */
  aiAnswers: seoAiAnswersSchema.optional(),
  /** The update that `previousRank` on the searches above comes from. Absent when no earlier update compares. */
  rankingsComparedWith: seoComparedUpdateSchema.optional(),
  /** Saved ranked searches whose results page also shows each feature, most first. One search can show several. */
  resultsFeatures: z.array(z.object({ feature: seoResultsFeatureSchema, searchCount: z.number().int().positive() }).strict()).optional(),
  /** Competitors by searches in common with the site. */
  topCompetitors: z.array(seoOverviewCompetitorSchema).optional(),
  /** Search demand in short. Absent without saved keyword metrics. */
  demand: seoOverviewDemandSchema.optional(),
}).strict()
export type SeoOverview = z.infer<typeof seoOverviewSchema>

export const seoTrendDaysSchema = z.literal([30, 90, 180])
export type SeoTrendDays = z.infer<typeof seoTrendDaysSchema>
export const SEO_TREND_DEFAULT_DAYS: SeoTrendDays = 180
export const seoTrendKeywordSchema = z.string().trim().min(1).max(512)
export const seoTrendsQuerySchema = z.object({
  profileId: z.string().min(1),
  days: seoTrendDaysSchema.optional(),
  keyword: seoTrendKeywordSchema.optional(),
}).strict()
export type SeoTrendsQuery = z.infer<typeof seoTrendsQuerySchema>
export const seoTrendKindSchema = z.enum(['domain', 'market', 'ranked'])
export const SeoTrendKinds = seoTrendKindSchema.enum
export type SeoTrendKind = z.infer<typeof seoTrendKindSchema>
export const seoTrendMetricSchema = z.enum(['inTop10', 'organicKeywords', 'estimatedOrganicTraffic', 'page1', 'rankOrganic'])
export type SeoTrendMetric = z.infer<typeof seoTrendMetricSchema>
export const SEO_TREND_METRICS_BY_KIND: Record<SeoTrendKind, readonly SeoTrendMetric[]> = {
  [SeoTrendKinds.domain]: ['inTop10', 'organicKeywords', 'estimatedOrganicTraffic'],
  [SeoTrendKinds.market]: ['page1'],
  [SeoTrendKinds.ranked]: ['rankOrganic'],
}

/** Searches the site ranks for, split by position. The four add up to every ranked search the source counts. */
export const seoPositionBandsSchema = seoRankedKeywordBandCountsSchema.omit({ unranked: true })
export type SeoPositionBands = z.infer<typeof seoPositionBandsSchema>

const seoTrendPointSchema = z.object({
  runId: z.string(),
  /** When the provider collected the evidence, or when an unavailable refresh ended. */
  observedAt: z.string(),
  organicKeywords: z.number().int().nonnegative().nullable(),
  inTop10: z.number().int().nonnegative().nullable(),
  estimatedOrganicTraffic: z.number().nonnegative().nullable(),
  /**
   * The provider's site total was below the sum of its own listed searches, so one of the two is wrong and
   * nothing says which. `estimatedOrganicTraffic` is then null, and the sum never stands in for it.
   */
  estimatedTrafficDisagrees: z.literal(true).optional(),
  page1: z.number().int().nonnegative().nullable(),
  /** The chosen search's organic rank for this saved refresh, if recorded. */
  rankOrganic: z.number().int().positive().nullable().optional(),
  /** Domain trends only. Null when the source left out one of the ranges. */
  positionBands: seoPositionBandsSchema.nullable().optional(),
}).strict()
export type SeoTrendPoint = z.infer<typeof seoTrendPointSchema>

/** The SEO data connection that readings came from. The label is null once that connection is removed or disabled. */
export const seoTrendSourceSchema = z.object({ connectionId: z.string(), label: z.string().nullable() }).strict()
export type SeoTrendSource = z.infer<typeof seoTrendSourceSchema>

export const seoTrendsSchema = z.object({
  /** Null for profiles without a comparable ranking dataset. */
  kind: seoTrendKindSchema.nullable(),
  profileId: z.string(),
  profileRevision: z.number().int().positive().nullable(),
  target: seoTargetSchema.nullable(),
  scope: seoScopeSelectionSchema.nullable(),
  languageCode: z.string(),
  /** Market rankings use their saved per-market locations. */
  locationCode: z.number().int().positive().nullable(),
  days: seoTrendDaysSchema,
  /** The number of query and market pairs in the unchanged non-brand basket. */
  marketQueryCount: z.number().int().nonnegative().nullable(),
  /** At least one usable ranking reading in the default window, regardless of the selected range or search. */
  hasRankingReadings: z.boolean().optional(),
  /** The selected search and the available choices from the full comparable window. Ranked trends only. */
  keyword: seoTrendKeywordSchema.nullable().optional(),
  rankedKeywords: z.array(seoTrendKeywordSchema).optional(),
  /** Saved refresh readings oldest first. Null values preserve unavailable observations. */
  points: z.array(seoTrendPointSchema),
  /** The source of `points` and `changes`: the one the latest finished refresh used. Null before the first one. */
  source: seoTrendSourceSchema.nullable().optional(),
  /**
   * Readings in the same range from the sources used before, newest source first. Two sources count
   * differently, so no change is computed between them and `changes` never includes these.
   */
  earlierSources: z.array(seoTrendSourceSchema.extend({ points: z.array(seoTrendPointSchema) }).strict()).optional(),
  changes: z.object({
    organicKeywords: trendChangeSchema.nullable(),
    inTop10: trendChangeSchema.nullable(),
    estimatedOrganicTraffic: trendChangeSchema.nullable(),
    page1: trendChangeSchema.nullable(),
    rankOrganic: trendChangeSchema.nullable().optional(),
  }).strict(),
}).strict()
export type SeoTrends = z.infer<typeof seoTrendsSchema>

/** Host-operator-only financial inspection; never embedded in customer run DTOs. */
const seoMicrosSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
export const seoOperatorTaskSchema = z.object({
  id: z.string(), runId: z.string(), status: seoRunStatusSchema,
  reservedCostMicros: seoMicrosSchema, actualCostMicros: seoMicrosSchema.nullable(),
  receipts: z.array(z.object({
    remoteTaskId: z.string().nullable(), statusCode: z.number().int().nullable(), costMicros: seoMicrosSchema.nullable(),
  }).strict()),
}).strict()
export type SeoOperatorTask = z.infer<typeof seoOperatorTaskSchema>
export const seoReconcileInputSchema = z.object({
  actualCostMicros: seoMicrosSchema, remoteTaskId: z.string().min(1).max(255),
  outcome: z.enum(['completed', 'failed']), note: z.string().trim().min(10).max(2000),
}).strict()
export type SeoReconcileInput = z.infer<typeof seoReconcileInputSchema>
export const seoReconcileResultSchema = z.object({ id: z.string(), status: seoRunStatusSchema }).strict()
export type SeoReconcileResult = z.infer<typeof seoReconcileResultSchema>

/** One market and tracked query a market-rankings search answers, with the competitors its row reports. */
export interface SeoMarketRankingSearchMarket {
  context: SeoMarketRankingContext
  /**
   * Registrable domains of the competitors tracked for this query in this market: the project's,
   * plus those pinned to the Advanced groups whose Properties ask it. Markets that share a search
   * can track different competitors, so each row reports only its own.
   */
  competitors: string[]
}

/** One market-rankings search: how it runs and which markets and queries it answers. */
export interface SeoMarketRankingSearch {
  device: SeoDevice
  depth: number
  locationLabel: string
  markets: SeoMarketRankingSearchMarket[]
}

/** Internal adapter boundary. These cost fields never enter customer DTOs. */
export interface SeoAdapterRequest {
  capability: SeoCapability
  target: SeoTarget | null
  keywords: string[]
  locationCode: number
  languageCode: string
  limit: number
  tag: string
  /** Market rankings only: `keywords` holds the one search text, searched at `locationCode`. */
  search?: SeoMarketRankingSearch
  /** Keyword gaps only: one frozen target/competitor comparison and one disjoint database population. */
  comparison?: { competitor: SeoTarget; mode: SeoKeywordGapMode }
}
export interface SeoAdapterEstimate {
  maxCostMicros: number
  catalogRevision: string
}
export const seoAdapterOutcomeSchema = z.enum(['completed', 'partial', 'failed', 'unknown'])
export const SeoAdapterOutcomes = seoAdapterOutcomeSchema.enum
export interface SeoAdapterReceipt {
  remoteTaskId: string | null
  statusCode: number | null
  costMicros: number | null
}
export interface SeoAdapterResult {
  outcome: z.infer<typeof seoAdapterOutcomeSchema>
  tasks: SeoAdapterReceipt[]
  results: SeoResults
  error: string | null
  fetchedAt: string
  /**
   * The search engine itself returned an error: nothing was collected, the cost is known, and
   * the same request may succeed when sent again. The refresh sends it once more at its end.
   * Never set for an uncertain outcome, which must not be paid for twice.
   */
  retryable?: boolean
}
export interface SeoAdapter {
  readonly provider: z.infer<typeof seoProviderSchema>
  /** Stable non-secret funding identity shared by aliases of the same account. */
  readonly accountKey: string
  readonly capabilities: readonly SeoCapability[]
  readonly locations?: readonly SeoLocationOption[]
  /**
   * How long the runner lets one `execute` run before it aborts it, in milliseconds. Leave it
   * unset for the runner's default (90 seconds). A provider that can finish and charge a request
   * later than that sets its own limit, so the runner does not abort a search it will pay for.
   */
  readonly requestTimeoutMs?: number
  /** The deepest Google position a market-rankings search can check, when that is less than the profile limit. */
  readonly maxRankingDepth?: number
  estimate(request: SeoAdapterRequest): SeoAdapterEstimate
  execute(request: SeoAdapterRequest, options?: { signal?: AbortSignal }): Promise<SeoAdapterResult>
}

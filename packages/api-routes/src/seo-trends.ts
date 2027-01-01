import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm'
import { currentSeoTasks, runs, seoJobs, seoTasks, type DatabaseClient, type SeoJobRow, type SeoTaskRow } from '@canonry/canonry-db'
import {
  SEO_MARKET_PAGE_ONE_LAST_RANK, SEO_TREND_DEFAULT_DAYS, SeoAdapterOutcomes, SeoCapabilities, SeoMarketRankingOutcomes,
  SeoMarketRankingSearchStatuses, SeoRunStatuses, SeoTrendKinds, TrendBetter, TrendUnits,
  buildLevelTrendFigure, compareText, countMarketRankings, domainBeyond20, marketRankingRow, normalizeQueryText, queryClassSchema, seoTrendKeywordSchema, shiftIsoCalendarDate,
  type SeoComparedUpdate, type SeoDomainIntelligence, type SeoMarketRanking, type SeoMarketRankingRow, type SeoPositionBands, type SeoProfile, type SeoProfileInput, type SeoProvenance, type SeoRankedKeyword,
  type SeoTarget, type SeoTrendDays, type SeoTrendKind, type SeoTrendPoint, type SeoTrends, type SeoTrendsQuery,
} from '@canonry/canonry-contracts'
import { notProbeRun } from './helpers.js'

const EMPTY_POINT = { organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, page1: null }
const NON_BRAND = queryClassSchema.enum['non-brand']
const RANKED_KEYWORD_SUGGESTIONS = 100
/** Rounding, and the moments between the provider's two answers, can put a full list slightly above its total. */
const TRAFFIC_ROUNDING = 1.01
const CAPABILITY = {
  [SeoTrendKinds.market]: SeoCapabilities['market-rankings'],
  [SeoTrendKinds.domain]: SeoCapabilities['domain-intelligence'],
  [SeoTrendKinds.ranked]: SeoCapabilities['ranked-keywords'],
} as const

const trendJobFields = {
  id: seoJobs.id, profile: seoJobs.profile, profileRevision: seoJobs.profileRevision,
  connectionId: seoJobs.connectionId,
  createdAt: seoJobs.createdAt, finishedAt: seoJobs.finishedAt,
  mode: sql<string | null>`json_extract(${seoJobs.scopeSnapshot}, '$.mode')`,
  planVersionId: sql<string | null>`json_extract(${seoJobs.scopeSnapshot}, '$.planVersionId')`,
  planRevision: sql<number | null>`json_extract(${seoJobs.scopeSnapshot}, '$.planRevision')`,
}
type TrendJob = Pick<SeoJobRow, 'id' | 'profile' | 'profileRevision' | 'connectionId' | 'createdAt' | 'finishedAt'> & {
  mode: string | null
  planVersionId: string | null
  planRevision: number | null
}
type TrendSpan = { startDate: string; endDate: string }

function sameTarget(left: SeoTarget | null | undefined, right: SeoTarget): boolean {
  return left?.value === right.value && left.kind === right.kind && left.includeSubdomains === right.includeSubdomains
}

export function primaryDomainIntelligence(rows: readonly SeoDomainIntelligence[], target: SeoTarget | undefined): SeoDomainIntelligence | undefined {
  return target ? rows.find(row => sameTarget(row.target, target)) : undefined
}

export function domainTop10(row: SeoDomainIntelligence): number | null {
  const { top1, top2To3, top4To10 } = row
  return top1 === null || top2To3 === null || top4To10 === null ? null : top1 + top2To3 + top4To10
}

/** The site's ranked searches split by position. Null when the source left out one of the ranges. */
function domainPositionBands(row: SeoDomainIntelligence): SeoPositionBands | null {
  const { top1, top2To3, top4To10, top11To20 } = row
  const beyond20 = domainBeyond20(row)
  if (top1 === null || top2To3 === null || top4To10 === null || top11To20 === null || beyond20 === null) return null
  return { top3: top1 + top2To3, pos4To10: top4To10, pos11To20: top11To20, pos21Plus: beyond20 }
}

/**
 * The site's estimated visits, checked against the searches the provider listed in the same update. A list is
 * part of the site, so it can never add up to more than the site total. When it does, either answer can be the
 * wrong one, and neither the total nor the sum is reported.
 */
export function checkedTraffic(domain: SeoDomainIntelligence, ranked: readonly SeoRankedKeyword[]): Pick<SeoDomainIntelligence, 'estimatedOrganicTraffic' | 'estimatedOrganicTrafficValueUsd'> & { estimatedTrafficDisagrees?: true } {
  const { estimatedOrganicTraffic, estimatedOrganicTrafficValueUsd, provenance } = domain
  const listed = new Map<string, number>()
  for (const row of ranked) {
    if (row.estimatedTraffic === null || !sameTarget(row.target, domain.target) || row.provenance.provider !== provenance.provider
      || row.provenance.locationCode !== provenance.locationCode || row.provenance.languageCode !== provenance.languageCode) continue
    listed.set(JSON.stringify([normalizeQueryText(row.keyword), row.url]), row.estimatedTraffic)
  }
  const sum = [...listed.values()].reduce((total, visits) => total + visits, 0)
  return estimatedOrganicTraffic !== null && sum > estimatedOrganicTraffic * TRAFFIC_ROUNDING + 1
    ? { estimatedOrganicTraffic: null, estimatedOrganicTrafficValueUsd: null, estimatedTrafficDisagrees: true }
    : { estimatedOrganicTraffic, estimatedOrganicTrafficValueUsd }
}

function trendKind(profile: SeoProfileInput): SeoTrendKind | null {
  if (profile.capabilities.includes(CAPABILITY.market)) return SeoTrendKinds.market
  if (profile.capabilities.includes(CAPABILITY.domain)) return SeoTrendKinds.domain
  return profile.capabilities.includes(CAPABILITY.ranked) ? SeoTrendKinds.ranked : null
}

/**
 * Whether two refreshes measured the same thing, whichever source supplied them. Use measured
 * settings instead of the revision, which also changes after a profile rename. The account is
 * left out: a new key or login on the same connection reads the same data.
 */
function sameJobCohort(job: TrendJob, anchor: TrendJob, target: SeoTarget, kind: SeoTrendKind): boolean {
  const scope = job.profile.scope
  const frozenScope = anchor.profile.scope
  return job.profile.languageCode === anchor.profile.languageCode && job.profile.locationCode === anchor.profile.locationCode
    && sameTarget(job.profile.targets[0], target)
    && scope.kind === frozenScope.kind && scope.key === frozenScope.key && scope.expectedPlanRevision === frozenScope.expectedPlanRevision
    && job.mode === anchor.mode && job.planVersionId === anchor.planVersionId && job.planRevision === anchor.planRevision
    && job.profile.capabilities.includes(CAPABILITY[kind])
    && (kind !== SeoTrendKinds.ranked || job.profile.limit === anchor.profile.limit)
}

function normalizeInstant(value: string | null | undefined): string | null {
  const time = value ? Date.parse(value) : NaN
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

interface KeywordReading {
  keyword: string
  observedAt: string
  rankOrganic: number
}

interface Observation {
  point: SeoTrendPoint
  source: string | null
  basket: string | null
  marketQueryCount: number | null
  /** The market and query pairs a market refresh asked about, whatever its depth and locations. */
  marketQueries: string | null
  keywords?: Map<string, KeywordReading>
}

function observation(job: TrendJob): Observation {
  return {
    point: { runId: job.id, observedAt: normalizeInstant(job.finishedAt) ?? job.createdAt, ...EMPTY_POINT },
    source: null, basket: null, marketQueryCount: null, marketQueries: null,
  }
}

function sourceIdentity(source: SeoProvenance): string {
  return JSON.stringify([source.provider, source.dataset, source.engine, source.languageCode, source.device])
}

function settledTask(task: SeoTaskRow): boolean {
  return task.reconciliation?.outcome !== SeoAdapterOutcomes.failed
    && (task.status === SeoRunStatuses.completed || task.status === SeoRunStatuses.partial)
}

function domainObservation(job: TrendJob, tasks: SeoTaskRow[], target: SeoTarget): Observation {
  const reading = observation(job)
  const settled = tasks.filter(settledTask)
  const rows = settled.flatMap(task => task.results.domainIntelligence)
  const evidence = primaryDomainIntelligence(rows, target)
  if (!evidence) return reading
  const { provenance } = evidence
  const observedAt = normalizeInstant(provenance.collectedAt)
  if (!observedAt || provenance.locationCode !== job.profile.locationCode || provenance.languageCode !== job.profile.languageCode) return reading
  reading.source = JSON.stringify([sourceIdentity(provenance), provenance.locationCode])
  const { estimatedOrganicTraffic, estimatedTrafficDisagrees } = checkedTraffic(evidence, settled.flatMap(task => task.results.rankedKeywords))
  reading.point = { ...reading.point, observedAt, organicKeywords: evidence.organicKeywords, inTop10: domainTop10(evidence), estimatedOrganicTraffic, ...(estimatedTrafficDisagrees ? { estimatedTrafficDisagrees } : {}), positionBands: domainPositionBands(evidence) }
  return reading
}

function rankedObservation(job: TrendJob, tasks: SeoTaskRow[], target: SeoTarget): Observation {
  const reading = observation(job)
  const keywords = new Map<string, KeywordReading>()
  const sources = new Set<string>()
  let newest: string | null = null
  for (const task of tasks) {
    const { request } = task
    if (!settledTask(task) || !sameTarget(request.target, target)) continue
    for (const row of task.results.rankedKeywords) {
      const { provenance, rankOrganic } = row
      if (!sameTarget(row.target, target) || provenance.locationCode !== job.profile.locationCode || provenance.languageCode !== job.profile.languageCode) continue
      const observedAt = normalizeInstant(provenance.collectedAt)
      if (!observedAt) continue
      sources.add(sourceIdentity(provenance))
      if (!newest || observedAt > newest) newest = observedAt
      if (rankOrganic === null) continue
      const keyword = seoTrendKeywordSchema.safeParse(row.keyword)
      if (!keyword.success) continue
      const key = normalizeQueryText(keyword.data)
      const prior = keywords.get(key)
      // URLs can repeat a keyword for the same target. Use its best observed organic rank.
      if (!prior || rankOrganic < prior.rankOrganic) keywords.set(key, { keyword: keyword.data, observedAt, rankOrganic })
    }
  }
  if (sources.size === 1 && newest) {
    reading.source = [...sources][0]!
    reading.point.observedAt = newest
    reading.keywords = keywords
  }
  return reading
}

type BasketContext = Pick<SeoMarketRanking, 'marketKey' | 'regionKey' | 'queryId' | 'queryText' | 'queryClass'>
function marketSlot(context: BasketContext, searchText: string): string {
  return JSON.stringify([context.marketKey, context.regionKey, context.queryId, context.queryText, context.queryClass, searchText])
}

/** The planned cohort comes from frozen requests, even if the refresh returned no readings. */
function marketObservation(job: TrendJob, tasks: SeoTaskRow[], target: SeoTarget, rowsForTask: (task: SeoTaskRow) => SeoMarketRanking[]): Observation {
  const reading = observation(job)
  const planned: string[] = []
  const asked: string[] = []
  const rows: SeoMarketRankingRow[] = []
  let complete = true
  for (const task of tasks) {
    const { search, keywords, locationCode, languageCode } = task.request
    const searchText = keywords[0]
    if (!search || !searchText || !sameTarget(task.request.target, target)) return reading
    const expected = new Set(search.markets.filter(market => market.context.queryClass === NON_BRAND).map(market => marketSlot(market.context, searchText)))
    asked.push(...expected)
    // Depth stays out: every search covers page one, the only count compared here.
    for (const entry of expected) planned.push(JSON.stringify([entry, locationCode, languageCode, search.device]))
    for (const item of settledTask(task) ? rowsForTask(task) : []) {
      if (item.queryClass !== NON_BRAND) continue
      const row = marketRankingRow(item)
      const source = row.provenance
      // A partial search confirms page-one membership when it finds the target there, or checks the whole page.
      const checked = row.searchStatus === SeoMarketRankingSearchStatuses.completed || (row.searchStatus === SeoMarketRankingSearchStatuses.partial
        && (row.outcome === SeoMarketRankingOutcomes['page-1'] || row.depth >= SEO_MARKET_PAGE_ONE_LAST_RANK))
      complete = expected.delete(marketSlot(row, row.searchText)) && sameTarget(row.target, target) && checked
        && source?.locationCode === locationCode && source.languageCode === languageCode && source.device === search.device && complete
      rows.push(row)
    }
    if (expected.size > 0) complete = false
  }
  if (planned.length === 0 || new Set(planned).size !== planned.length) return reading
  reading.basket = JSON.stringify(planned.sort())
  reading.marketQueryCount = planned.length
  reading.marketQueries = JSON.stringify(asked.sort())
  const sources = new Set(rows.flatMap(row => row.provenance ? [sourceIdentity(row.provenance)] : []))
  if (sources.size === 1) reading.source = [...sources][0] ?? null
  if (!complete || rows.length !== planned.length || !reading.source) return reading
  const timestamps = rows.map(row => normalizeInstant(row.provenance?.collectedAt))
  if (timestamps.some(time => time === null)) return reading
  reading.point = {
    ...reading.point, observedAt: timestamps.sort().at(-1) ?? reading.point.observedAt,
    page1: countMarketRankings(rows).page1,
  }
  return reading
}

function trendChanges(points: SeoTrendPoint[], span: TrendSpan | null, kind: SeoTrendKind | null): SeoTrends['changes'] {
  const changeOf = (key: keyof typeof EMPTY_POINT | 'rankOrganic') => buildLevelTrendFigure({
    key, label: key, unit: TrendUnits.count, better: key === 'rankOrganic' ? TrendBetter.lower : TrendBetter.higher, span,
    readings: points.map(point => ({ date: point.observedAt.slice(0, 10), observedAt: point.observedAt, value: point[key] ?? null })),
  }).change
  return {
    organicKeywords: changeOf('organicKeywords'), inTop10: changeOf('inTop10'), estimatedOrganicTraffic: changeOf('estimatedOrganicTraffic'), page1: changeOf('page1'),
    ...(kind === SeoTrendKinds.ranked ? { rankOrganic: changeOf('rankOrganic') } : {}),
  }
}

function trendWindow(endDate: string, days: SeoTrendDays): TrendSpan {
  return { startDate: shiftIsoCalendarDate(endDate, -(days - 1)), endDate }
}

function rankedKeywords(observations: Observation[], requested?: string): { rankedKeywords: string[]; keyword: string | null } {
  const options = new Map<string, { keyword: string; instants: Set<string> }>()
  for (const reading of observations) {
    for (const [key, { keyword, observedAt }] of reading.keywords ?? []) {
      const option = options.get(key)
      if (option) option.instants.add(observedAt)
      else options.set(key, { keyword, instants: new Set([observedAt]) })
    }
  }
  // Stable sort makes newer saved refreshes and the provider's row order the tie-breakers.
  const rankedKeywords = [...options.values()].sort((a, b) => b.instants.size - a.instants.size)
    .slice(0, RANKED_KEYWORD_SUGGESTIONS).map(option => option.keyword)
  const keyword = requested === undefined ? rankedKeywords[0] ?? null : options.get(normalizeQueryText(requested))?.keyword ?? requested
  return { rankedKeywords, keyword }
}

function loadTrendCohort(db: DatabaseClient, anchor: TrendJob, projectId: string, profileId: string, target: SeoTarget, kind: SeoTrendKind, rowsForTask: (task: SeoTaskRow) => SeoMarketRanking[]) {
  // A domain reading checks its visits against the searches listed in the same update.
  const capabilities = kind === SeoTrendKinds.domain ? [CAPABILITY.domain, CAPABILITY.ranked] : [CAPABILITY[kind]]
  const read = (job: TrendJob): Observation => {
    const tasks = currentSeoTasks(db.select().from(seoTasks)
      .where(and(eq(seoTasks.jobId, job.id), inArray(sql<string>`json_extract(${seoTasks.request}, '$.capability')`, capabilities)))
      .orderBy(seoTasks.id).all())
    switch (kind) {
      case SeoTrendKinds.market: return marketObservation(job, tasks, target, rowsForTask)
      case SeoTrendKinds.domain: return domainObservation(job, tasks, target)
      case SeoTrendKinds.ranked: return rankedObservation(job, tasks, target)
    }
  }
  const anchorReading = read(anchor)
  let { basket, source, marketQueryCount, marketQueries } = anchorReading
  const observations: Observation[] = []
  let endDate = kind !== SeoTrendKinds.market || basket ? anchorReading.point.observedAt.slice(0, 10) : null
  const scanFrom = endDate ? trendWindow(endDate, SEO_TREND_DEFAULT_DAYS).startDate : null
  const jobs = db.select(trendJobFields).from(seoJobs).innerJoin(runs, eq(seoJobs.runId, runs.id))
    .where(and(eq(seoJobs.projectId, projectId), eq(seoJobs.profileId, profileId), notProbeRun(),
      scanFrom ? gte(seoJobs.finishedAt, scanFrom) : isNotNull(seoJobs.finishedAt)))
    .orderBy(desc(seoJobs.createdAt), sql`seo_jobs.rowid DESC`).all()
  let reachedAnchor = false
  for (const job of jobs) {
    reachedAnchor ||= job.id === anchor.id
    // Another source's refresh neither joins this history nor ends it, so switching back continues it.
    if (job.connectionId !== anchor.connectionId) continue
    if (!sameJobCohort(job, anchor, target, kind)) {
      if (!reachedAnchor) continue
      break
    }
    const reading = job.id === anchor.id ? anchorReading : read(job)
    if ((basket && reading.basket && basket !== reading.basket) || (source && reading.source && source !== reading.source)) {
      if (!reachedAnchor) continue
      break
    }
    // An unplanned market refresh cannot establish which query basket it measured.
    if (kind === SeoTrendKinds.market && (!reading.basket || (!reachedAnchor && !basket))) continue
    basket ??= reading.basket
    source ??= reading.source
    marketQueryCount ??= reading.marketQueryCount
    marketQueries ??= reading.marketQueries
    const date = reading.point.observedAt.slice(0, 10)
    if (!endDate || date > endDate) endDate = date
    observations.push(reading)
  }
  const earliest = endDate ? trendWindow(endDate, SEO_TREND_DEFAULT_DAYS).startDate : null
  return { observations: observations.filter(reading => earliest !== null && reading.point.observedAt.slice(0, 10) >= earliest), marketQueryCount, marketQueries, endDate }
}

export interface PreviousRanks {
  comparedWith: SeoComparedUpdate
  /** The earlier position of a saved row, or null when the earlier update did not hold its search. Undefined for a row that stands for no position of its own. */
  of: (row: SeoRankedKeyword) => number | null | undefined
}

/**
 * Positions in the update before this one, for the change beside each search. Only an update from the same
 * source with the same settings compares, as in the trend of one search. A search that ranks with several
 * pages compares its best position, so its other rows carry no change.
 */
export function readPreviousRanks(db: DatabaseClient, current: SeoJobRow): PreviousRanks | null {
  const target = current.profile.targets[0]
  const { projectId } = current
  if (!target || !projectId) return null
  const select = () => db.select(trendJobFields).from(seoJobs).innerJoin(runs, eq(seoJobs.runId, runs.id))
  const anchor = select().where(eq(seoJobs.id, current.id)).get()
  if (!anchor?.profile.capabilities.includes(CAPABILITY.ranked)) return null
  const read = (job: TrendJob) => rankedObservation(job, currentSeoTasks(db.select().from(seoTasks)
    .where(and(eq(seoTasks.jobId, job.id), sql`json_extract(${seoTasks.request}, '$.capability') = ${CAPABILITY.ranked}`))
    .orderBy(seoTasks.id).all()), target)
  const now = read(anchor)
  if (!now.source || !now.keywords) return null
  const best = now.keywords
  const jobs = select().where(and(eq(seoJobs.projectId, projectId), eq(seoJobs.profileId, current.profileId), notProbeRun(),
    eq(seoJobs.connectionId, current.connectionId), isNotNull(seoJobs.finishedAt),
    sql`(${seoJobs.createdAt}, seo_jobs.rowid) < (SELECT created_at, rowid FROM seo_jobs WHERE id = ${current.id})`))
    .orderBy(desc(seoJobs.createdAt), sql`seo_jobs.rowid DESC`).all()
  for (const job of jobs) {
    if (!sameJobCohort(job, anchor, target, SeoTrendKinds.ranked)) return null
    const before = read(job)
    // An update that failed or found nothing says nothing about positions. The one before it still may.
    if (!before.source || !before.keywords?.size) continue
    if (before.source !== now.source) return null
    const { keywords } = before
    return {
      comparedWith: { runId: job.id, observedAt: before.point.observedAt },
      of: row => {
        const key = normalizeQueryText(row.keyword)
        if (!sameTarget(row.target, target) || row.rankOrganic === null || best.get(key)?.rankOrganic !== row.rankOrganic) return undefined
        return keywords.get(key)?.rankOrganic ?? null
      },
    }
  }
  return null
}

function hasRankingReading(reading: Observation): boolean {
  const { organicKeywords, inTop10, estimatedOrganicTraffic, page1 } = reading.point
  return organicKeywords !== null || inTop10 !== null || estimatedOrganicTraffic !== null || page1 !== null || Boolean(reading.keywords?.size)
}

function trendSeries(observations: Observation[], window: TrendSpan | null, ranked?: { keyword: string | null }): SeoTrendPoint[] {
  if (!window) return []
  const key = ranked?.keyword ? normalizeQueryText(ranked.keyword) : null
  const instants = new Map<string, SeoTrendPoint>()
  for (const reading of observations) {
    const rank = key === null ? undefined : reading.keywords?.get(key)
    const point = ranked
      ? { ...reading.point, observedAt: rank?.observedAt ?? reading.point.observedAt, rankOrganic: rank?.rankOrganic ?? null }
      : reading.point
    const date = point.observedAt.slice(0, 10)
    if (date < window.startDate || date > window.endDate) continue
    const prior = instants.get(point.observedAt)
    if (!prior || (ranked && prior.rankOrganic === null && rank)) instants.set(point.observedAt, point)
  }
  return [...instants.values()].sort((a, b) => compareText(a.observedAt, b.observedAt))
}

/** The latest finished refresh of each source other than the anchor's that measured the same thing, newest first. */
function earlierSourceAnchors(jobs: TrendJob[], anchor: TrendJob, target: SeoTarget, kind: SeoTrendKind): TrendJob[] {
  const latest = new Map<string, TrendJob>()
  for (const job of jobs) if (job.connectionId !== anchor.connectionId && !latest.has(job.connectionId)) latest.set(job.connectionId, job)
  return [...latest.values()].filter(job => sameJobCohort(job, anchor, target, kind))
}

export function readSeoTrends(
  db: DatabaseClient, projectId: string, saved: SeoProfile, query: SeoTrendsQuery,
  rowsForTask: (task: SeoTaskRow) => SeoMarketRanking[], sourceLabel: (connectionId: string) => string | null,
): SeoTrends {
  const days = query.days ?? SEO_TREND_DEFAULT_DAYS
  const finished = db.select(trendJobFields).from(seoJobs).innerJoin(runs, eq(seoJobs.runId, runs.id))
    .where(and(eq(seoJobs.projectId, projectId), eq(seoJobs.profileId, saved.id), notProbeRun(),
      isNotNull(seoJobs.finishedAt), inArray(seoJobs.status, [SeoRunStatuses.completed, SeoRunStatuses.partial])))
    .orderBy(desc(seoJobs.createdAt), sql`seo_jobs.rowid DESC`).all()
  const anchor = finished[0]
  const profile = anchor?.profile ?? saved
  const target = profile.targets[0]
  let kind = trendKind(profile)
  if (kind === SeoTrendKinds.domain && query.keyword && profile.capabilities.includes(CAPABILITY.ranked)) kind = SeoTrendKinds.ranked
  let history = kind && target && anchor ? loadTrendCohort(db, anchor, projectId, saved.id, target, kind, rowsForTask) : null
  let hasRankingReadings = history?.observations.some(hasRankingReading) ?? false
  if (kind === SeoTrendKinds.domain && !hasRankingReadings && profile.capabilities.includes(CAPABILITY.ranked) && target && anchor) {
    const rankedHistory = loadTrendCohort(db, anchor, projectId, saved.id, target, SeoTrendKinds.ranked, rowsForTask)
    if (rankedHistory.observations.some(hasRankingReading)) {
      kind = SeoTrendKinds.ranked
      history = rankedHistory
      hasRankingReadings = true
    }
  }
  const observations = history?.observations ?? []
  const window = history?.endDate ? trendWindow(history.endDate, days) : null
  const ranked = kind === SeoTrendKinds.ranked ? rankedKeywords(observations, query.keyword) : undefined
  const series = trendSeries(observations, window, ranked)
  const usedBefore = kind && target && anchor && window ? earlierSourceAnchors(finished, anchor, target, kind) : []
  const earlierSources = usedBefore.flatMap(job => {
    const earlier = loadTrendCohort(db, job, projectId, saved.id, target!, kind!, rowsForTask)
    // Page-one counts share a chart only when both sources were asked about the same queries.
    if (earlier.marketQueries !== history?.marketQueries) return []
    const points = trendSeries(earlier.observations.filter(hasRankingReading), window, ranked)
    return points.some(point => (ranked ? point.rankOrganic : 0) !== null) ? [{ connectionId: job.connectionId, label: sourceLabel(job.connectionId), points }] : []
  })
  return {
    kind, profileId: saved.id, profileRevision: anchor?.profileRevision ?? null, target: target ?? null, scope: profile.scope,
    languageCode: profile.languageCode, locationCode: kind === SeoTrendKinds.market ? null : profile.locationCode,
    days, marketQueryCount: history?.marketQueryCount ?? null, hasRankingReadings,
    points: series, source: anchor ? { connectionId: anchor.connectionId, label: sourceLabel(anchor.connectionId) } : null,
    ...(earlierSources.length ? { earlierSources } : {}), changes: trendChanges(series, window, kind), ...ranked,
  }
}

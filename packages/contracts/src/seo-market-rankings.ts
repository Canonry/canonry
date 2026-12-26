import { z } from 'zod'
import { compareNullableAsc } from './seo-research-sort.js'
import { compareText } from './text-order.js'
import {
  SeoMarketRankingFilters, SeoMarketRankingGroupKinds, SeoMarketRankingOutcomes, SeoMarketRankingSearchStatuses, SeoMarketRankingSorts,
  seoMarketRankingFilterSchema,
  type SeoMarketRanking, type SeoMarketRankingCounts, type SeoMarketRankingFilter, type SeoMarketRankingGroup,
  type SeoMarketRankingOutcome, type SeoMarketRankingRow, type SeoMarketRankingSort,
} from './seo.js'

/** Market-rankings outcome filter matching both `ranks-11-20` and `ranks-21-plus` (position 11 and below). */
export const SEO_MARKET_RANKING_LOWER_FILTER = 'lower' as const
export const seoMarketRankingFilterWithLowerSchema = z.union([
  seoMarketRankingFilterSchema,
  z.literal(SEO_MARKET_RANKING_LOWER_FILTER),
])
export type SeoMarketRankingFilterWithLower = z.infer<typeof seoMarketRankingFilterWithLowerSchema>

export const SEO_MARKET_PAGE_ONE_LAST_RANK = 10
const CLOSE_LAST_RANK = 20

/** The best organic rank among the tracked competitors in one results page, or null when none ranked. */
function bestCompetitorRank(competitors: ReadonlyArray<{ rankOrganic: number }>): number | null {
  return competitors.reduce<number | null>((best, competitor) => best === null || competitor.rankOrganic < best ? competitor.rankOrganic : best, null)
}

/**
 * Where a row landed. A rank is a rank, even from a partial search; with no rank, a
 * completed search did not find the site in the requested depth, while a partial one only
 * checked part of it, so the row is partly checked. A failed or cancelled search has no result.
 */
function outcomeOf(row: SeoMarketRanking): SeoMarketRankingOutcome {
  switch (row.searchStatus) {
    case SeoMarketRankingSearchStatuses.failed: return SeoMarketRankingOutcomes.failed
    case SeoMarketRankingSearchStatuses.cancelled: return SeoMarketRankingOutcomes.cancelled
    case SeoMarketRankingSearchStatuses.completed:
    case SeoMarketRankingSearchStatuses.partial: {
      const rank = row.rankOrganic
      if (rank === null) return row.searchStatus === SeoMarketRankingSearchStatuses.partial ? SeoMarketRankingOutcomes['partly-checked'] : SeoMarketRankingOutcomes['not-ranked']
      if (rank <= SEO_MARKET_PAGE_ONE_LAST_RANK) return SeoMarketRankingOutcomes['page-1']
      return rank <= CLOSE_LAST_RANK ? SeoMarketRankingOutcomes['ranks-11-20'] : SeoMarketRankingOutcomes['ranks-21-plus']
    }
    default: {
      const unknown: never = row.searchStatus
      return unknown
    }
  }
}

/**
 * A market-rankings row as the list read returns it: where it landed (`outcome`), whether a
 * tracked competitor is proven to rank above the site (`rivalAhead`) and by how much
 * (`rankGap`). Only the results within the checked `depth` are proof. A rival within it ranks
 * above the site when the site ranks lower or is not in it. A rival past it keeps its rank but is
 * not ahead, because the site can rank in the results the search did not check. The gap is known
 * only when both ranks are within the checked depth.
 */
export function marketRankingRow(row: SeoMarketRanking): SeoMarketRankingRow {
  const hasResult = row.searchStatus === SeoMarketRankingSearchStatuses.completed || row.searchStatus === SeoMarketRankingSearchStatuses.partial
  const topCompetitor = hasResult ? [...row.competitors].sort((a, b) => a.rankOrganic - b.rankOrganic || compareText(a.domain, b.domain))[0] ?? null : null
  const best = topCompetitor?.rankOrganic ?? null
  const rivalChecked = best !== null && best <= row.depth
  const siteChecked = row.rankOrganic !== null && row.rankOrganic <= row.depth
  return {
    ...row, outcome: outcomeOf(row), rivalAhead: rivalChecked && (row.rankOrganic === null || best < row.rankOrganic),
    topCompetitor, rankGap: rivalChecked && siteChecked ? row.rankOrganic! - best : null,
  }
}

/** Whether a row passes an outcome filter (including `'lower'` for ranks 11 and below). */
export function matchesMarketRankingFilter(row: SeoMarketRankingRow, filter: SeoMarketRankingFilterWithLower): boolean {
  switch (filter) {
    case SeoMarketRankingFilters['needs-work']:
      return row.outcome === SeoMarketRankingOutcomes['ranks-11-20'] || row.outcome === SeoMarketRankingOutcomes['ranks-21-plus']
        || row.outcome === SeoMarketRankingOutcomes['not-ranked'] || row.outcome === SeoMarketRankingOutcomes['partly-checked']
    case SEO_MARKET_RANKING_LOWER_FILTER:
      return row.outcome === SeoMarketRankingOutcomes['ranks-11-20'] || row.outcome === SeoMarketRankingOutcomes['ranks-21-plus']
    case SeoMarketRankingFilters['rival-ahead']:
      return row.rivalAhead
    case SeoMarketRankingFilters['page-1']:
    case SeoMarketRankingFilters['ranks-11-20']:
    case SeoMarketRankingFilters['ranks-21-plus']:
    case SeoMarketRankingFilters['not-ranked']:
    case SeoMarketRankingFilters['partly-checked']:
    case SeoMarketRankingFilters.failed:
    case SeoMarketRankingFilters.cancelled:
      return row.outcome === filter
    default: {
      const unknown: never = filter
      return unknown
    }
  }
}

/** Whether a row's query, searched text or market label contains the text, ignoring case. */
export function matchesMarketRankingText(row: SeoMarketRanking, text: string): boolean {
  const needle = text.trim().toLowerCase()
  return !needle || [row.queryText, row.searchText, row.marketLabel].some(value => value.toLowerCase().includes(needle))
}

const byMarket = (a: SeoMarketRankingRow, b: SeoMarketRankingRow) => compareText(a.regionLabel ?? '', b.regionLabel ?? '')
  || compareText(a.marketLabel, b.marketLabel) || compareText(a.searchText, b.searchText) || compareText(a.queryText, b.queryText)
const byQuery = (a: SeoMarketRankingRow, b: SeoMarketRankingRow) => compareText(a.queryText.toLowerCase(), b.queryText.toLowerCase()) || byMarket(a, b)
/**
 * Closest to page 1 first: ranked rows, then partly checked rows (they may rank just past
 * the part checked), then rows not in the top `depth`, then failed searches, then searches
 * that never ran.
 */
function tier(row: SeoMarketRankingRow): number {
  switch (row.outcome) {
    case SeoMarketRankingOutcomes['page-1']:
    case SeoMarketRankingOutcomes['ranks-11-20']:
    case SeoMarketRankingOutcomes['ranks-21-plus']:
      return 0
    case SeoMarketRankingOutcomes['partly-checked']: return 1
    case SeoMarketRankingOutcomes['not-ranked']: return 2
    case SeoMarketRankingOutcomes.failed: return 3
    case SeoMarketRankingOutcomes.cancelled: return 4
    default: {
      const unknown: never = row.outcome
      return unknown
    }
  }
}
/** Furthest from page 1 first: rows not in the top `depth`, then partly checked rows, then ranked rows; searches with no result stay last. */
function worst(row: SeoMarketRankingRow): number {
  const order = tier(row)
  return order === 2 ? 0 : order === 0 ? 2 : order
}
/** Rows without a rank in the results checked: their rank is unknown, so they keep rival order. */
const unranked = (row: SeoMarketRankingRow) => tier(row) === 1 || tier(row) === 2
/** Within rows not in the results, the strongest tracked rival first and rows with no rival last. */
const rivalOrder = (a: SeoMarketRankingRow, b: SeoMarketRankingRow) => compareNullableAsc(bestCompetitorRank(a.competitors), bestCompetitorRank(b.competitors))

/** A comparator for one sort order. Every order ends in a full tie-break, so pages never shuffle. */
export function compareMarketRankingsBy(sort: SeoMarketRankingSort): (a: SeoMarketRankingRow, b: SeoMarketRankingRow) => number {
  switch (sort) {
    case SeoMarketRankingSorts.market: return byMarket
    case SeoMarketRankingSorts.query: return byQuery
    case SeoMarketRankingSorts['-query']: return (a, b) => byQuery(b, a)
    case SeoMarketRankingSorts.rank: return (a, b) => tier(a) - tier(b)
      || (a.rankOrganic !== null && b.rankOrganic !== null ? a.rankOrganic - b.rankOrganic : 0)
      || (unranked(a) ? rivalOrder(a, b) : 0) || byQuery(a, b)
    case SeoMarketRankingSorts['-rank']: return (a, b) => worst(a) - worst(b)
      || (a.rankOrganic !== null && b.rankOrganic !== null ? b.rankOrganic - a.rankOrganic : 0)
      || (unranked(a) ? rivalOrder(a, b) : 0) || byQuery(a, b)
    default: {
      const unknown: never = sort
      return unknown
    }
  }
}

/** One rank band a market-rankings summary reports. */
export interface MarketRankingBand {
  /** The count it reads from `SeoMarketRankingCounts`. */
  count: 'page1' | 'ranks11To20' | 'ranks21Plus' | 'notRanked'
  filter: SeoMarketRankingFilter
  label: string
}

/**
 * The rank bands, best first, labelled for a search depth: page 1, 11-20, 21 to the
 * depth, then not in the checked results. A band the depth cannot fill (11-20 needs
 * more than 10 results, 21 and deeper more than 20) is left out unless `totals` counts
 * rows in it. A null depth (nothing refreshed yet) keeps every band, with open labels.
 */
export function marketRankingBands(depth: number | null, totals?: SeoMarketRankingCounts): MarketRankingBand[] {
  const fills = (count: MarketRankingBand['count'], firstRank: number) => depth === null || depth >= firstRank || (totals?.[count] ?? 0) > 0
  const bands: MarketRankingBand[] = [{ count: 'page1', filter: SeoMarketRankingFilters['page-1'], label: 'Page 1' }]
  if (fills('ranks11To20', 11)) bands.push({ count: 'ranks11To20', filter: SeoMarketRankingFilters['ranks-11-20'], label: '11-20' })
  if (fills('ranks21Plus', 21)) bands.push({ count: 'ranks21Plus', filter: SeoMarketRankingFilters['ranks-21-plus'], label: depth === null || depth <= 21 ? '21 and deeper' : `21-${depth}` })
  bands.push({ count: 'notRanked', filter: SeoMarketRankingFilters['not-ranked'], label: depth === null ? 'Not ranked' : `Not in top ${depth}` })
  return bands
}

/** Rows counted by outcome. The outcome counts add up to `queries`; `needsWork` and `rivalAhead` overlap them. */
export function countMarketRankings(rows: readonly SeoMarketRankingRow[]): SeoMarketRankingCounts {
  const counts: SeoMarketRankingCounts = { queries: rows.length, page1: 0, ranks11To20: 0, ranks21Plus: 0, notRanked: 0, partlyChecked: 0, failed: 0, cancelled: 0, needsWork: 0, rivalAhead: 0 }
  for (const row of rows) {
    switch (row.outcome) {
      case SeoMarketRankingOutcomes['page-1']: counts.page1++; break
      case SeoMarketRankingOutcomes['ranks-11-20']: counts.ranks11To20++; break
      case SeoMarketRankingOutcomes['ranks-21-plus']: counts.ranks21Plus++; break
      case SeoMarketRankingOutcomes['not-ranked']: counts.notRanked++; break
      case SeoMarketRankingOutcomes['partly-checked']: counts.partlyChecked++; break
      case SeoMarketRankingOutcomes.failed: counts.failed++; break
      case SeoMarketRankingOutcomes.cancelled: counts.cancelled++; break
      default: {
        const unknown: never = row.outcome
        return unknown
      }
    }
    if (row.rivalAhead) counts.rivalAhead++
  }
  counts.needsWork = counts.ranks11To20 + counts.ranks21Plus + counts.notRanked + counts.partlyChecked
  return counts
}

/**
 * The groups under a scope: regions for the whole profile (a market without a region
 * stands alone), markets within one region, none within one market. Needs-work order:
 * most ranks 11-20, then most ranks 21 and deeper, then label.
 */
export function groupMarketRankings(rows: readonly SeoMarketRankingRow[], scope: { regionKey?: string; marketKey?: string }): SeoMarketRankingGroup[] {
  if (scope.marketKey !== undefined) return []
  const groups = new Map<string, { key: string; label: string; kind: SeoMarketRankingGroup['kind']; rows: SeoMarketRankingRow[] }>()
  for (const row of rows) {
    const region = scope.regionKey === undefined && row.regionKey !== null
    const key = region ? row.regionKey! : row.marketKey
    const id = `${region ? 'region' : 'market'}\u0000${key}`
    const group = groups.get(id) ?? { key, label: region ? row.regionLabel ?? key : row.marketLabel, kind: region ? SeoMarketRankingGroupKinds.region : SeoMarketRankingGroupKinds.market, rows: [] }
    group.rows.push(row)
    groups.set(id, group)
  }
  return [...groups.values()]
    .map(group => ({ key: group.key, label: group.label, kind: group.kind, counts: countMarketRankings(group.rows) }))
    .sort((a, b) => b.counts.ranks11To20 - a.counts.ranks11To20 || b.counts.ranks21Plus - a.counts.ranks21Plus || compareText(a.label, b.label) || compareText(a.key, b.key))
}

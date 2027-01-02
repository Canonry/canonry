import { compareText } from './text-order.js'
import {
  SeoCompetitorSorts, SeoKeywordGapKinds, SeoKeywordGapSorts, SeoRankedKeywordBands, SeoRankedKeywordSorts,
  type SeoCompetitor, type SeoCompetitorSort, type SeoDomainIntelligence, type SeoKeywordGap, type SeoKeywordGapCounts,
  type SeoKeywordGapSort, type SeoRankedKeyword, type SeoRankedKeywordBand, type SeoRankedKeywordBandCounts,
  type SeoRankedKeywordPage, type SeoRankedKeywordSort,
} from './seo.js'

type Comparator<T> = (a: T, b: T) => number

/** Only the requested value reverses; missing numbers and identity tie-breaks keep their order. */
function numberOrder<T>(value: (row: T) => number | null, direction: 1 | -1, identity: Comparator<T>): Comparator<T> {
  return (a, b) => {
    const left = value(a); const right = value(b)
    if (left === null || right === null) return left === right ? identity(a, b) : left === null ? 1 : -1
    return direction * (left - right) || identity(a, b)
  }
}

function textOrder<T>(value: (row: T) => string, direction: 1 | -1, identity: Comparator<T>): Comparator<T> {
  return (a, b) => direction * compareText(value(a).toLowerCase(), value(b).toLowerCase()) || identity(a, b)
}

const competitorIdentity: Comparator<SeoCompetitor> = (a, b) => compareText(a.target.value, b.target.value) || compareText(a.domain, b.domain)
const gapIdentity: Comparator<SeoKeywordGap> = (a, b) => compareText(a.target.value, b.target.value)
  || compareText(a.competitor.value, b.competitor.value) || compareText(a.keyword, b.keyword)
const rankedIdentity: Comparator<SeoRankedKeyword> = (a, b) => compareText(a.target.value, b.target.value)
  || compareText(a.keyword, b.keyword) || compareText(a.url ?? '', b.url ?? '')

/** Organic competitors ordered before pagination, with nulls last and fixed domain tie-breaks. */
export function compareSeoCompetitorsBy(sort: SeoCompetitorSort): Comparator<SeoCompetitor> {
  switch (sort) {
    case SeoCompetitorSorts.domain: return textOrder(row => row.domain, 1, competitorIdentity)
    case SeoCompetitorSorts['-domain']: return textOrder(row => row.domain, -1, competitorIdentity)
    case SeoCompetitorSorts.shared: return numberOrder(row => row.sharedKeywords, 1, competitorIdentity)
    case SeoCompetitorSorts['-shared']: return numberOrder(row => row.sharedKeywords, -1, competitorIdentity)
    case SeoCompetitorSorts.position: return numberOrder(row => row.averagePosition, 1, competitorIdentity)
    case SeoCompetitorSorts['-position']: return numberOrder(row => row.averagePosition, -1, competitorIdentity)
    case SeoCompetitorSorts.traffic: return numberOrder(row => row.estimatedOrganicTraffic, 1, competitorIdentity)
    case SeoCompetitorSorts['-traffic']: return numberOrder(row => row.estimatedOrganicTraffic, -1, competitorIdentity)
    default: {
      const unknown: never = sort
      return unknown
    }
  }
}

/** Keyword gaps ordered before pagination. Kind uses its wire value; identity ties stay ascending. */
export function compareSeoKeywordGapsBy(sort: SeoKeywordGapSort): Comparator<SeoKeywordGap> {
  switch (sort) {
    case SeoKeywordGapSorts.keyword: return textOrder(row => row.keyword, 1, gapIdentity)
    case SeoKeywordGapSorts['-keyword']: return textOrder(row => row.keyword, -1, gapIdentity)
    case SeoKeywordGapSorts.kind: return textOrder(row => row.kind, 1, gapIdentity)
    case SeoKeywordGapSorts['-kind']: return textOrder(row => row.kind, -1, gapIdentity)
    case SeoKeywordGapSorts['target-rank']: return numberOrder(row => row.targetRankOrganic, 1, gapIdentity)
    case SeoKeywordGapSorts['-target-rank']: return numberOrder(row => row.targetRankOrganic, -1, gapIdentity)
    case SeoKeywordGapSorts['competitor-rank']: return numberOrder(row => row.competitorRankOrganic, 1, gapIdentity)
    case SeoKeywordGapSorts['-competitor-rank']: return numberOrder(row => row.competitorRankOrganic, -1, gapIdentity)
    case SeoKeywordGapSorts['rank-gap']: return numberOrder(row => row.rankGap, 1, gapIdentity)
    case SeoKeywordGapSorts['-rank-gap']: return numberOrder(row => row.rankGap, -1, gapIdentity)
    case SeoKeywordGapSorts.volume: return numberOrder(row => row.searchVolume, 1, gapIdentity)
    case SeoKeywordGapSorts['-volume']: return numberOrder(row => row.searchVolume, -1, gapIdentity)
    default: {
      const unknown: never = sort
      return unknown
    }
  }
}

/** Ranked searches ordered before pagination; missing numbers stay last in either direction. */
export function compareSeoRankedKeywordsBy(sort: SeoRankedKeywordSort): Comparator<SeoRankedKeyword> {
  switch (sort) {
    case SeoRankedKeywordSorts.keyword: return textOrder(row => row.keyword, 1, rankedIdentity)
    case SeoRankedKeywordSorts['-keyword']: return textOrder(row => row.keyword, -1, rankedIdentity)
    case SeoRankedKeywordSorts.rank: return numberOrder(row => row.rankOrganic, 1, rankedIdentity)
    case SeoRankedKeywordSorts['-rank']: return numberOrder(row => row.rankOrganic, -1, rankedIdentity)
    case SeoRankedKeywordSorts.volume: return numberOrder(row => row.searchVolume, 1, rankedIdentity)
    case SeoRankedKeywordSorts['-volume']: return numberOrder(row => row.searchVolume, -1, rankedIdentity)
    case SeoRankedKeywordSorts.traffic: return numberOrder(row => row.estimatedTraffic, 1, rankedIdentity)
    case SeoRankedKeywordSorts['-traffic']: return numberOrder(row => row.estimatedTraffic, -1, rankedIdentity)
    case SeoRankedKeywordSorts.difficulty: return numberOrder(row => row.keywordDifficulty, 1, rankedIdentity)
    case SeoRankedKeywordSorts['-difficulty']: return numberOrder(row => row.keywordDifficulty, -1, rankedIdentity)
    default: {
      const unknown: never = sort
      return unknown
    }
  }
}

/** Searches beyond position 20 for a domain summary, or null when any top-20 band or total is missing. */
export function domainBeyond20(row: Pick<SeoDomainIntelligence, 'organicKeywords' | 'top1' | 'top2To3' | 'top4To10' | 'top11To20'>): number | null {
  const { organicKeywords, top1, top2To3, top4To10, top11To20 } = row
  if (organicKeywords === null || top1 === null || top2To3 === null || top4To10 === null || top11To20 === null) return null
  return Math.max(0, organicKeywords - (top1 + top2To3 + top4To10 + top11To20))
}

/** Whether an organic position falls in the requested ranked-keyword band. */
export function matchesSeoRankedKeywordBand(rankOrganic: number | null, band: SeoRankedKeywordBand): boolean {
  if (rankOrganic === null || rankOrganic < 1) return false
  switch (band) {
    case SeoRankedKeywordBands['top-3']: return rankOrganic <= 3
    case SeoRankedKeywordBands['4-10']: return rankOrganic >= 4 && rankOrganic <= 10
    case SeoRankedKeywordBands['11-20']: return rankOrganic >= 11 && rankOrganic <= 20
    case SeoRankedKeywordBands['21-plus']: return rankOrganic >= 21
    default: {
      const unknown: never = band
      return unknown
    }
  }
}

/** Case-insensitive match against a ranked keyword or its ranking URL. */
export function matchesSeoRankedKeywordText(row: Pick<SeoRankedKeyword, 'keyword' | 'url'>, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return row.keyword.toLowerCase().includes(needle) || (row.url?.toLowerCase().includes(needle) ?? false)
}

/** Case-insensitive match against a keyword-gap search term or competitor domain. */
export function matchesSeoKeywordGapText(row: Pick<SeoKeywordGap, 'keyword' | 'competitor'>, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return row.keyword.toLowerCase().includes(needle) || row.competitor.value.toLowerCase().includes(needle)
}

/** Disjoint position-band counts across ranked-keyword rows. Their sum equals `rows.length`. */
export function countSeoRankedKeywordBands(rows: readonly Pick<SeoRankedKeyword, 'rankOrganic'>[]): SeoRankedKeywordBandCounts {
  const counts: SeoRankedKeywordBandCounts = { top3: 0, pos4To10: 0, pos11To20: 0, pos21Plus: 0, unranked: 0 }
  for (const row of rows) {
    const rank = row.rankOrganic
    if (rank === null || rank < 1) counts.unranked += 1
    else if (rank <= 3) counts.top3 += 1
    else if (rank <= 10) counts.pos4To10 += 1
    else if (rank <= 20) counts.pos11To20 += 1
    else counts.pos21Plus += 1
  }
  return counts
}

/** Disjoint 3-way gap counts across keyword-gap rows. Their sum equals `rows.length`. */
export function countSeoKeywordGaps(rows: readonly Pick<SeoKeywordGap, 'kind'>[]): SeoKeywordGapCounts {
  const counts: SeoKeywordGapCounts = { missing: 0, outranked: 0, shared: 0 }
  for (const row of rows) {
    if (row.kind === SeoKeywordGapKinds.missing) counts.missing += 1
    else if (row.kind === SeoKeywordGapKinds.outranked) counts.outranked += 1
    else counts.shared += 1
  }
  return counts
}

/** Aggregate ranked keywords by landing URL, sorted by top-10 coverage, total ranked searches, best rank, then URL. */
export function summarizeSeoRankedKeywordPages(
  rows: readonly SeoRankedKeyword[],
  limit = 100,
): { pages: SeoRankedKeywordPage[]; totalPages: number } {
  const groups = new Map<string | null, {
    url: string | null
    keywordCount: number
    top3Count: number
    top10Count: number
    bestRank: number | null
    trafficSum: number
    hasTraffic: boolean
    topRow: SeoRankedKeyword
  }>()

  for (const row of rows) {
    const key = row.url && row.url.trim().length > 0 ? row.url : null
    const existing = groups.get(key)
    const rank = row.rankOrganic
    const inTop3 = rank !== null && rank >= 1 && rank <= 3
    const inTop10 = rank !== null && rank >= 1 && rank <= 10
    if (!existing) {
      groups.set(key, {
        url: key,
        keywordCount: 1,
        top3Count: inTop3 ? 1 : 0,
        top10Count: inTop10 ? 1 : 0,
        bestRank: rank,
        trafficSum: row.estimatedTraffic ?? 0,
        hasTraffic: row.estimatedTraffic !== null,
        topRow: row,
      })
      continue
    }
    existing.keywordCount += 1
    if (inTop3) existing.top3Count += 1
    if (inTop10) existing.top10Count += 1
    if (rank !== null && (existing.bestRank === null || rank < existing.bestRank)) existing.bestRank = rank
    if (row.estimatedTraffic !== null) {
      existing.trafficSum += row.estimatedTraffic
      existing.hasTraffic = true
    }
    if (isBetterRepresentativeKeyword(row, existing.topRow)) existing.topRow = row
  }

  const all: SeoRankedKeywordPage[] = [...groups.values()]
    .sort((a, b) =>
      (b.top10Count - a.top10Count)
      || (b.keywordCount - a.keywordCount)
      || compareNullableAsc(a.bestRank, b.bestRank)
      || compareNullableText(a.url, b.url))
    .map(group => ({
      url: group.url,
      keywordCount: group.keywordCount,
      top3Count: group.top3Count,
      top10Count: group.top10Count,
      bestRank: group.bestRank,
      totalEstimatedTraffic: group.hasTraffic ? Math.round(group.trafficSum * 100) / 100 : null,
      topKeyword: group.topRow.keyword,
    }))

  return { pages: all.slice(0, Math.max(0, limit)), totalPages: all.length }
}

function isBetterRepresentativeKeyword(candidate: SeoRankedKeyword, current: SeoRankedKeyword): boolean {
  const rankCmp = compareNullableAsc(candidate.rankOrganic, current.rankOrganic)
  if (rankCmp !== 0) return rankCmp < 0
  const volCmp = compareNullableDesc(candidate.searchVolume, current.searchVolume)
  if (volCmp !== 0) return volCmp < 0
  return compareText(candidate.keyword, current.keyword) < 0
}

export function compareNullableAsc(a: number | null, b: number | null): number {
  if (a === null) return b === null ? 0 : 1
  if (b === null) return -1
  return a - b
}

function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === null) return b === null ? 0 : 1
  if (b === null) return -1
  return b - a
}

function compareNullableText(a: string | null, b: string | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1
  return compareText(a, b)
}

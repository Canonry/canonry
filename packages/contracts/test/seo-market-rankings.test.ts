import { describe, expect, it } from 'vitest'
import {
  compareMarketRankingsBy, countMarketRankings, groupMarketRankings, marketRankingBands, marketRankingRow,
  matchesMarketRankingFilter, matchesMarketRankingText,
} from '../src/seo-market-rankings.js'
import type { SeoMarketRanking, SeoMarketRankingCounts, SeoMarketRankingFilter } from '../src/seo.js'

const target = { kind: 'domain' as const, value: 'example.com', includeSubdomains: true }
const provenance = { provider: 'dataforseo' as const, dataset: 'serp/market-rankings', engine: 'google' as const, locationCode: 1, languageCode: 'en', device: 'mobile' as const, collectedAt: '2026-10-25T00:00:00.000Z', sourceUpdatedAt: null }

/** One completed search's row as the results read returns it; market `m1` sits in region `r1` unless told otherwise. */
function ranking(queryText: string, rankOrganic: number | null, overrides: Partial<SeoMarketRanking> = {}): SeoMarketRanking {
  return {
    marketKey: 'm1', marketLabel: 'Harbor, Coast', regionKey: 'r1', regionLabel: 'Coast Metro', queryId: queryText, queryText, queryClass: 'non-brand',
    searchText: queryText, locationLabel: 'Harbor, TX', target, searchStatus: 'completed', rankOrganic, rankAbsolute: rankOrganic === null ? null : rankOrganic + 2,
    url: rankOrganic === null ? null : 'https://example.com/listing', depth: 50, competitors: [], provenance, ...overrides,
  }
}
const row = (queryText: string, rankOrganic: number | null, overrides: Partial<SeoMarketRanking> = {}) => marketRankingRow(ranking(queryText, rankOrganic, overrides))
/** A search that came back with only its first `depth` results. */
const partial = (depth: number) => ({ searchStatus: 'partial' as const, depth })
/** A search with no result: it failed, or the refresh was cancelled before it ran. */
const failedRow = (queryText: string, status: 'failed' | 'cancelled' = 'failed', marketKey = 'm1') => row(queryText, null, { marketKey, searchStatus: status, depth: 0, provenance: null })

describe('market-ranking rows', () => {
  it('marks a rival ahead of an unranked site in a partial search only within the checked depth', () => {
    // Page 1 came back (depth 1), page 2 did not, and a rival ranked 24th on page 3: the site can rank on page 2.
    const past = row('past the checked depth', null, { ...partial(1), competitors: [{ domain: 'rival.com', rankOrganic: 24 }] })
    expect(past).toMatchObject({ outcome: 'partly-checked', topCompetitor: { domain: 'rival.com', rankOrganic: 24 }, rankGap: null, rivalAhead: false })
    expect(row('within the checked depth', null, { ...partial(20), competitors: [{ domain: 'rival.com', rankOrganic: 5 }] }).rivalAhead).toBe(true)
    expect(row('at the checked depth', null, { ...partial(20), competitors: [{ domain: 'rival.com', rankOrganic: 20 }] }).rivalAhead).toBe(true)
  })

  it('keeps both ranks past the checked depth, but proves no rival lead and no gap from them', () => {
    // Page 2 did not come back (depth 10): a rival 24th and the site 27th on page 3. The site can rank on page 2.
    const rival = (rankOrganic: number) => [{ domain: 'rival.com', rankOrganic }]
    expect(row('both past', 27, { ...partial(10), competitors: rival(24) }))
      .toMatchObject({ rankOrganic: 27, topCompetitor: { domain: 'rival.com', rankOrganic: 24 }, rivalAhead: false, rankGap: null })
    // A rival within the checked depth is ahead of a site past it, but the site's real rank, so the gap, is unknown.
    expect(row('rival within', 27, { ...partial(10), competitors: rival(5) })).toMatchObject({ rivalAhead: true, rankGap: null })
    // A site within the checked depth and a rival past it: the rival can rank higher on the missing page.
    expect(row('site within', 3, { ...partial(10), competitors: rival(24) })).toMatchObject({ rivalAhead: false, rankGap: null })
    // The same ranks from a complete search are a proven lead with its gap.
    expect(row('complete', 27, { depth: 30, competitors: rival(24) })).toMatchObject({ rivalAhead: true, rankGap: 3 })
  })

  it('reads a partial search without the site as partly checked, and a rank it did return as that rank', () => {
    expect(row('whole', null)).toMatchObject({ searchStatus: 'completed', depth: 50, outcome: 'not-ranked', rivalAhead: false })
    // Ranks 31-50 were never checked, so the site is partly checked, never "not in the top 50".
    expect(row('partial', null, partial(30))).toMatchObject({ searchStatus: 'partial', depth: 30, outcome: 'partly-checked' })
    expect(row('partial ranked', 12, partial(30))).toMatchObject({ searchStatus: 'partial', depth: 30, outcome: 'ranks-11-20' })
  })

  it('reads a search with no result as failed or cancelled, never as not ranked', () => {
    expect(failedRow('lost')).toMatchObject({ outcome: 'failed', searchStatus: 'failed', rankOrganic: null, depth: 0, rivalAhead: false, provenance: null })
    expect(failedRow('skipped', 'cancelled')).toMatchObject({ outcome: 'cancelled', searchStatus: 'cancelled', depth: 0, rivalAhead: false })
  })

  it('returns the best tracked competitor and a signed gap only for two measured ranks', () => {
    const competitors = [{ domain: 'later.com', rankOrganic: 18 }, { domain: 'zebra.com', rankOrganic: 3 }, { domain: 'alpha.com', rankOrganic: 3 }]
    expect(row('behind', 12, { competitors })).toMatchObject({ topCompetitor: { domain: 'alpha.com', rankOrganic: 3 }, rankGap: 9, rivalAhead: true })
    expect(row('ahead', 1, { competitors })).toMatchObject({ rankGap: -2, rivalAhead: false })
    expect(row('tied', 3, { competitors })).toMatchObject({ rankGap: 0, rivalAhead: false })
    expect(row('unranked', null, { competitors })).toMatchObject({ topCompetitor: { domain: 'alpha.com', rankOrganic: 3 }, rankGap: null, rivalAhead: true })
    expect(row('partial', null, { ...partial(20), competitors })).toMatchObject({ rankGap: null })
    expect(row('alone', 1)).toMatchObject({ topCompetitor: null, rankGap: null })
    expect(row('failed', null, { searchStatus: 'failed', competitors })).toMatchObject({ topCompetitor: null, rankGap: null, rivalAhead: false })
  })
})

describe('countMarketRankings', () => {
  it('partitions rows by outcome, with needs work and rival ahead counted across them', () => {
    const rows = [
      row('a', 1), row('b', 10, { competitors: [{ domain: 'rival.com', rankOrganic: 2 }] }),
      row('c', 11), row('d', 14, { competitors: [{ domain: 'rival.com', rankOrganic: 1 }] }), row('e', 20),
      row('f', 21), row('g', 50),
      row('h', null, { competitors: [{ domain: 'rival.com', rankOrganic: 30 }] }), row('i', null), row('j', null), row('k', null, partial(20)),
      failedRow('l'), failedRow('m'), failedRow('n', 'cancelled'),
    ]
    expect(rows.map(entry => entry.outcome)).toEqual([
      'page-1', 'page-1', 'ranks-11-20', 'ranks-11-20', 'ranks-11-20', 'ranks-21-plus', 'ranks-21-plus',
      'not-ranked', 'not-ranked', 'not-ranked', 'partly-checked', 'failed', 'failed', 'cancelled',
    ])
    const counts = countMarketRankings(rows)
    expect(counts).toEqual({ queries: 14, page1: 2, ranks11To20: 3, ranks21Plus: 2, notRanked: 3, partlyChecked: 1, failed: 2, cancelled: 1, needsWork: 9, rivalAhead: 3 })
    // The outcomes partition the rows; needs work is everything off page 1 that came back, a partial page included.
    expect(counts.page1 + counts.ranks11To20 + counts.ranks21Plus + counts.notRanked + counts.partlyChecked + counts.failed + counts.cancelled).toBe(counts.queries)
    expect(counts.needsWork).toBe(counts.ranks11To20 + counts.ranks21Plus + counts.notRanked + counts.partlyChecked)
  })

  it('leaves a rival past the checked depth of a partial search out of rival ahead', () => {
    const rival = (rankOrganic: number) => [{ domain: 'rival.com', rankOrganic }]
    const counts = countMarketRankings([row('past', null, { ...partial(1), competitors: rival(24) }), row('within', null, { ...partial(20), competitors: rival(5) })])
    expect(counts).toMatchObject({ queries: 2, partlyChecked: 2, needsWork: 2, rivalAhead: 1 })
  })

  it('counts a rival lead only when the checked depth proves the order', () => {
    const rival = (rankOrganic: number) => [{ domain: 'rival.com', rankOrganic }]
    const counts = countMarketRankings([
      row('both past', 27, { ...partial(10), competitors: rival(24) }),
      row('rival within', 27, { ...partial(10), competitors: rival(5) }),
      row('complete', 27, { depth: 30, competitors: rival(24) }),
    ])
    expect(counts).toMatchObject({ queries: 3, ranks21Plus: 3, rivalAhead: 2 })
  })

  it('counts nothing for no rows', () => {
    expect(countMarketRankings([])).toEqual({ queries: 0, page1: 0, ranks11To20: 0, ranks21Plus: 0, notRanked: 0, partlyChecked: 0, failed: 0, cancelled: 0, needsWork: 0, rivalAhead: 0 })
  })
})

describe('market-ranking filters, text and order', () => {
  const rows = [
    row('page one', 4), row('close', 12, { competitors: [{ domain: 'rival.com', rankOrganic: 5 }] }), row('deeper', 33),
    // The largest valid position must still beat a result without a rival.
    row('missing', null), row('missing behind a rival', null, {
      depth: Number.MAX_SAFE_INTEGER, competitors: [{ domain: 'rival.com', rankOrganic: Number.MAX_SAFE_INTEGER }],
    }),
    row('missing past page 3', null, partial(30)), failedRow('lost'), failedRow('skipped', 'cancelled'),
  ]
  const kept = (filter: SeoMarketRankingFilter) => rows.filter(item => matchesMarketRankingFilter(item, filter)).map(item => item.queryText)

  it.each([
    ['needs-work', ['close', 'deeper', 'missing', 'missing behind a rival', 'missing past page 3']],
    ['page-1', ['page one']], ['ranks-11-20', ['close']], ['ranks-21-plus', ['deeper']],
    ['not-ranked', ['missing', 'missing behind a rival']], ['partly-checked', ['missing past page 3']], ['rival-ahead', ['close', 'missing behind a rival']],
    ['failed', ['lost']], ['cancelled', ['skipped']],
  ] as const)('%s keeps %j', (filter, queries) => {
    expect(kept(filter)).toEqual(queries)
  })

  it('finds text in the query, the searched text or the market, ignoring case', () => {
    const searched = row('best homes in Harbor, Coast', 3, { searchText: 'best homes in Harbor', marketLabel: 'Harbor, Coast' })
    expect(['HARBOR', 'homes in harbor', 'coast', '  best  '].map(text => matchesMarketRankingText(searched, text))).toEqual([true, true, true, true])
    expect(matchesMarketRankingText(searched, 'bayside')).toBe(false)
    expect(matchesMarketRankingText(searched, '   ')).toBe(true)
  })

  it('puts even the largest measured rival rank ahead of a missing rival', () => {
    expect([...rows].sort(compareMarketRankingsBy('rank')).map(item => item.queryText)).toEqual([
      'page one', 'close', 'deeper', 'missing past page 3', 'missing behind a rival', 'missing', 'lost', 'skipped',
    ])
  })
})

describe('groupMarketRankings', () => {
  const rows = [
    row('a', 12, { marketKey: 'harbor', marketLabel: 'Harbor, Coast' }), row('b', 15, { marketKey: 'harbor', marketLabel: 'Harbor, Coast' }), row('c', 3, { marketKey: 'bayside', marketLabel: 'Bayside, Coast' }),
    row('d', 30, { marketKey: 'bayside', marketLabel: 'Bayside, Coast' }),
    row('e', 18, { marketKey: 'uptown', marketLabel: 'Uptown, Inland', regionKey: 'r2', regionLabel: 'Inland Metro' }), row('f', 25, { marketKey: 'uptown', marketLabel: 'Uptown, Inland', regionKey: 'r2', regionLabel: 'Inland Metro' }),
    row('g', null, { marketKey: 'solo', marketLabel: 'Solo Town', regionKey: null, regionLabel: null }),
    failedRow('h', 'failed', 'harbor'),
  ]
  const summary = (groups: ReturnType<typeof groupMarketRankings>) => groups.map(group => [group.kind, group.key, group.label, group.counts.queries, group.counts.ranks11To20, group.counts.ranks21Plus])

  it('groups the whole profile by region, with a market that has none standing alone, closest to page 1 first', () => {
    expect(summary(groupMarketRankings(rows, {}))).toEqual([
      ['region', 'r1', 'Coast Metro', 5, 2, 1],
      ['region', 'r2', 'Inland Metro', 2, 1, 1],
      ['market', 'solo', 'Solo Town', 1, 0, 0],
    ])
  })

  it('groups one region by market and one market not at all', () => {
    const coast = rows.filter(item => item.regionKey === 'r1')
    expect(summary(groupMarketRankings(coast, { regionKey: 'r1' }))).toEqual([
      ['market', 'harbor', 'Harbor, Coast', 3, 2, 0],
      ['market', 'bayside', 'Bayside, Coast', 2, 0, 1],
    ])
    expect(groupMarketRankings(coast.filter(item => item.marketKey === 'harbor'), { regionKey: 'r1', marketKey: 'harbor' })).toEqual([])
  })

  it('breaks ties by ranks 21 and deeper, then by label', () => {
    const tied = [row('a', 12, { marketKey: 'b', marketLabel: 'Beta', regionKey: null }), row('b', 12, { marketKey: 'a', marketLabel: 'Alpha', regionKey: null }), row('c', 12, { marketKey: 'c', marketLabel: 'Gamma', regionKey: null }), row('d', 30, { marketKey: 'c', marketLabel: 'Gamma', regionKey: null })]
    expect(groupMarketRankings(tied, {}).map(group => group.label)).toEqual(['Gamma', 'Alpha', 'Beta'])
  })
})

describe('marketRankingBands', () => {
  const totals = (overrides: Partial<SeoMarketRankingCounts> = {}): SeoMarketRankingCounts => ({ queries: 0, page1: 0, ranks11To20: 0, ranks21Plus: 0, notRanked: 0, partlyChecked: 0, failed: 0, cancelled: 0, needsWork: 0, rivalAhead: 0, ...overrides })
  const labels = (depth: number | null, counts?: SeoMarketRankingCounts) => marketRankingBands(depth, counts).map(band => `${band.count}:${band.filter}:${band.label}`)

  it.each([
    [50, ['page1:page-1:Page 1', 'ranks11To20:ranks-11-20:11-20', 'ranks21Plus:ranks-21-plus:21-50', 'notRanked:not-ranked:Not in top 50']],
    [30, ['page1:page-1:Page 1', 'ranks11To20:ranks-11-20:11-20', 'ranks21Plus:ranks-21-plus:21-30', 'notRanked:not-ranked:Not in top 30']],
    // 20 results cannot rank 21 or deeper, and 10 cannot rank past page 1.
    [20, ['page1:page-1:Page 1', 'ranks11To20:ranks-11-20:11-20', 'notRanked:not-ranked:Not in top 20']],
    [10, ['page1:page-1:Page 1', 'notRanked:not-ranked:Not in top 10']],
    [null, ['page1:page-1:Page 1', 'ranks11To20:ranks-11-20:11-20', 'ranks21Plus:ranks-21-plus:21 and deeper', 'notRanked:not-ranked:Not ranked']],
  ])('labels the bands a depth of %s can fill', (depth, expected) => {
    expect(labels(depth)).toEqual(expected)
  })

  it('keeps a band its depth cannot fill when rows were counted in it', () => {
    expect(labels(20, totals({ ranks21Plus: 2 }))).toEqual(['page1:page-1:Page 1', 'ranks11To20:ranks-11-20:11-20', 'ranks21Plus:ranks-21-plus:21 and deeper', 'notRanked:not-ranked:Not in top 20'])
    expect(labels(10, totals({ ranks11To20: 1 }))).toEqual(['page1:page-1:Page 1', 'ranks11To20:ranks-11-20:11-20', 'notRanked:not-ranked:Not in top 10'])
  })
})

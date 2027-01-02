import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  countSeoKeywordGaps, countSeoRankedKeywordBands, domainBeyond20, matchesSeoRankedKeywordBand, summarizeSeoRankedKeywordPages,
} from '../src/seo-research-sort.js'
import {
  SeoRankedKeywordBands, seoCompetitorQuerySchema, seoKeywordGapQuerySchema, seoRankedKeywordQuerySchema,
  type SeoRankedKeyword,
} from '../src/seo.js'

const target = { kind: 'domain' as const, value: 'example.com', includeSubdomains: true }
const provenance = { provider: 'dataforseo' as const, dataset: 'google/domain-intersection', engine: 'google' as const, locationCode: 2840, languageCode: 'en', device: 'unspecified' as const, collectedAt: '2026-10-27T12:00:00Z', sourceUpdatedAt: null }

describe('organic-research sort requests', () => {
  it('keeps omitted order absent and rejects orders belonging to another dataset', () => {
    expect(seoCompetitorQuerySchema.parse({ profileId: 'saved' })).toEqual({ profileId: 'saved' })
    expect(seoKeywordGapQuerySchema.parse({ kind: 'missing', sort: '-volume', q: 'solar' })).toEqual({ kind: 'missing', sort: '-volume', q: 'solar' })
    expect(seoRankedKeywordQuerySchema.parse({ band: '11-20', sort: 'rank', includePages: true })).toEqual({ band: '11-20', sort: 'rank', includePages: true })
    expect(seoCompetitorQuerySchema.safeParse({ sort: '-volume' }).success).toBe(false)
    expect(seoKeywordGapQuerySchema.safeParse({ sort: 'traffic' }).success).toBe(false)
    expect(seoRankedKeywordQuerySchema.safeParse({ band: 'top-5' }).success).toBe(false)
  })
})

describe('ranked-keyword bands, gap counts, and page roll-ups', () => {
  const rankedBase = { target, rankAbsolute: null, cpcUsd: null, serpFeatures: [], provenance }
  const rankedRows: SeoRankedKeyword[] = [
    { ...rankedBase, keyword: 'Delta', url: 'https://example.com/a', rankOrganic: 2, searchVolume: 400, estimatedTraffic: 85.4, keywordDifficulty: 30 },
    { ...rankedBase, keyword: 'alpha', url: 'https://example.com/a', rankOrganic: 7, searchVolume: 900, estimatedTraffic: 40.25, keywordDifficulty: 50 },
    { ...rankedBase, keyword: 'Bravo', url: 'https://example.com/b', rankOrganic: 14, searchVolume: 200, estimatedTraffic: null, keywordDifficulty: null },
    { ...rankedBase, keyword: 'charlie', url: 'https://example.com/b', rankOrganic: 28, searchVolume: null, estimatedTraffic: null, keywordDifficulty: 12 },
    { ...rankedBase, keyword: 'Echo', url: null, rankOrganic: null, searchVolume: 0, estimatedTraffic: 0, keywordDifficulty: 0 },
  ]

  it('partitions ranked keywords into disjoint bands summing to the total', () => {
    const counts = countSeoRankedKeywordBands(rankedRows)
    expect(counts).toEqual({ top3: 1, pos4To10: 1, pos11To20: 1, pos21Plus: 1, unranked: 1 })
    expect(counts.top3 + counts.pos4To10 + counts.pos11To20 + counts.pos21Plus + counts.unranked).toBe(rankedRows.length)
    expect(countSeoRankedKeywordBands([])).toEqual({ top3: 0, pos4To10: 0, pos11To20: 0, pos21Plus: 0, unranked: 0 })
    expect(matchesSeoRankedKeywordBand(3, SeoRankedKeywordBands['top-3'])).toBe(true)
    expect(matchesSeoRankedKeywordBand(4, SeoRankedKeywordBands['top-3'])).toBe(false)
    expect(matchesSeoRankedKeywordBand(11, SeoRankedKeywordBands['11-20'])).toBe(true)
    expect(matchesSeoRankedKeywordBand(21, SeoRankedKeywordBands['21-plus'])).toBe(true)
    expect(matchesSeoRankedKeywordBand(null, SeoRankedKeywordBands['21-plus'])).toBe(false)
  })

  it('reconciles the known rank bands with the total, including missing fields and inconsistent provider totals', () => {
    const count = fc.nat(1_000_000)
    const coverage = fc.record({ top1: count, top2To3: count, top4To10: count, top11To20: count })
    const field = fc.constantFrom('organicKeywords', 'top1', 'top2To3', 'top4To10', 'top11To20')
    fc.assert(fc.property(coverage, count, field, (known, rest, missing) => {
      const accounted = Object.values(known).reduce((sum, value) => sum + value, 0)
      const row = { ...known, organicKeywords: accounted + rest }
      expect(domainBeyond20(row)).toBe(rest)
      expect(domainBeyond20({ ...row, organicKeywords: Math.floor(accounted / 2) })).toBe(0)
      expect(domainBeyond20({ ...row, [missing]: null })).toBeNull()
    }), { seed: 1397, numRuns: 24, examples: [[{ top1: 5, top2To3: 10, top4To10: 20, top11To20: 15 }, 50, 'top11To20']] })
  })

  it('counts 3-way keyword gaps into disjoint buckets summing to the total', () => {
    const gaps = [{ kind: 'missing' }, { kind: 'shared' }, { kind: 'shared' }, { kind: 'outranked' }] as const
    const counts = countSeoKeywordGaps(gaps)
    expect(counts).toEqual({ missing: 1, outranked: 1, shared: 2 })
    expect(counts.missing + counts.outranked + counts.shared).toBe(gaps.length)
    expect(countSeoKeywordGaps([])).toEqual({ missing: 0, outranked: 0, shared: 0 })
  })

  it('aggregates ranked keywords by landing URL with exact counts, best rank, and traffic sums', () => {
    const summary = summarizeSeoRankedKeywordPages(rankedRows)
    expect(summary.totalPages).toBe(3)
    expect(summary.pages).toEqual([
      { url: 'https://example.com/a', keywordCount: 2, top3Count: 1, top10Count: 2, bestRank: 2, totalEstimatedTraffic: 125.65, topKeyword: 'Delta' },
      { url: 'https://example.com/b', keywordCount: 2, top3Count: 0, top10Count: 0, bestRank: 14, totalEstimatedTraffic: null, topKeyword: 'Bravo' },
      { url: null, keywordCount: 1, top3Count: 0, top10Count: 0, bestRank: null, totalEstimatedTraffic: 0, topKeyword: 'Echo' },
    ])
    expect(summarizeSeoRankedKeywordPages(rankedRows, 2)).toEqual({ pages: summary.pages.slice(0, 2), totalPages: 3 })
  })
})

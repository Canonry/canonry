import {
  SeoDifficultyLevels, SeoRankedKeywordMoves, SeoResultsFeatures, seoResultsFeatureSchema,
  type SeoDifficultyLevel, type SeoKeywordMetrics, type SeoOverviewDemand, type SeoRankedKeyword, type SeoRankedKeywordMove, type SeoResultsFeature,
} from './seo.js'

/** Sources name every block of a results page. Several names mean the same thing to a reader, and most mean nothing. */
const FEATURE_OF: Readonly<Record<string, SeoResultsFeature>> = {
  people_also_ask: SeoResultsFeatures.questions,
  local_pack: SeoResultsFeatures.local,
  map: SeoResultsFeatures.local,
  ai_overview: SeoResultsFeatures['ai-overview'],
  images: SeoResultsFeatures.images,
  video: SeoResultsFeatures.videos,
  short_videos: SeoResultsFeatures.videos,
  featured_snippet: SeoResultsFeatures['featured-answer'],
  answer_box: SeoResultsFeatures['featured-answer'],
  shopping: SeoResultsFeatures.products,
  popular_products: SeoResultsFeatures.products,
  top_stories: SeoResultsFeatures.news,
}

/** What else the results page of one search shows, each group once, in a fixed order. */
export function seoResultsFeaturesOf(serpFeatures: readonly string[]): SeoResultsFeature[] {
  const found = new Set(serpFeatures.map(name => FEATURE_OF[name]))
  return seoResultsFeatureSchema.options.filter(feature => found.has(feature))
}

/** How many searches show each feature, most first. */
export function countSeoResultsFeatures(rows: readonly Pick<SeoRankedKeyword, 'keyword' | 'serpFeatures'>[]): { feature: SeoResultsFeature; searchCount: number }[] {
  const searches = new Map<SeoResultsFeature, Set<string>>()
  for (const row of rows) {
    for (const feature of seoResultsFeaturesOf(row.serpFeatures)) searches.set(feature, (searches.get(feature) ?? new Set()).add(row.keyword))
  }
  return seoResultsFeatureSchema.options
    .flatMap(feature => { const found = searches.get(feature); return found ? [{ feature, searchCount: found.size }] : [] })
    .sort((a, b) => b.searchCount - a.searchCount)
}

/** Which way a position moved. Position 1 is the top, so a smaller number is up. Null when it did not move or has nothing to compare with. */
export function seoRankMove(rankOrganic: number | null, previousRank: number | null | undefined): SeoRankedKeywordMove | null {
  if (rankOrganic === null || previousRank == null || rankOrganic === previousRank) return null
  return rankOrganic < previousRank ? SeoRankedKeywordMoves.up : SeoRankedKeywordMoves.down
}

export function seoDifficultyLevel(difficulty: number): SeoDifficultyLevel {
  if (difficulty < 30) return SeoDifficultyLevels.easy
  return difficulty < 60 ? SeoDifficultyLevels.medium : SeoDifficultyLevels.hard
}

export function countSeoDifficulty(rows: readonly Pick<SeoKeywordMetrics, 'keywordDifficulty'>[]): SeoOverviewDemand['difficulty'] {
  const counts = { easy: 0, medium: 0, hard: 0 }
  for (const { keywordDifficulty } of rows) if (keywordDifficulty !== null) counts[seoDifficultyLevel(keywordDifficulty)] += 1
  return counts
}

import type { SeoKeywordMetrics, SeoMonthlyDemand } from './seo.js'

const monthKey = (year: number, month: number) => year * 12 + month - 1

/**
 * Monthly search demand over one update's saved searches. The months are the ones most of the searches
 * report, and only searches with a figure for all of them are added up: a search that starts or stops
 * reporting would otherwise look like a change in demand. A zero is a figure. A null is not.
 * Null when no search covers those months.
 */
export function summarizeSeoMonthlyDemand(items: readonly Pick<SeoKeywordMetrics, 'keyword' | 'monthlySearches'>[]): SeoMonthlyDemand | null {
  // A search saved twice counts once.
  const byKeyword = new Map<string, Map<number, number>>()
  for (const item of items) {
    const key = item.keyword.trim().toLowerCase()
    const known = byKeyword.get(key)
    if (known && known.size > 0) continue
    const months = new Map<number, number>()
    for (const { year, month, searchVolume } of item.monthlySearches) {
      if (searchVolume !== null) months.set(monthKey(year, month), searchVolume)
    }
    byKeyword.set(key, months)
  }
  const reporting = [...byKeyword.values()].filter(months => months.size > 0)
  const reports = new Map<number, number>()
  for (const months of reporting) for (const key of months.keys()) reports.set(key, (reports.get(key) ?? 0) + 1)
  const shared = [...reports].filter(([, count]) => count * 2 > reporting.length).map(([key]) => key).sort((a, b) => a - b)
  const complete = reporting.filter(months => shared.every(key => months.has(key)))
  if (shared.length === 0 || complete.length === 0) return null
  const points = shared.map(key => ({
    year: Math.floor(key / 12), month: key % 12 + 1,
    searchVolume: complete.reduce((sum, months) => sum + months.get(key)!, 0),
  }))
  return {
    points,
    searchCount: complete.length,
    totalSearchCount: byKeyword.size,
    latest: points.at(-1)!,
    busiest: points.reduce((best, point) => point.searchVolume >= best.searchVolume ? point : best),
  }
}

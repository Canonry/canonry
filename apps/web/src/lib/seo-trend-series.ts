import type { SeoTrends } from '@canonry/canonry-contracts'
import type { TrendCardPoint } from '../components/shared/TrendCard.js'
import { viewerIsoDay } from './format-helpers.js'

export type DomainTrendMetricKey = 'organicKeywords' | 'inTop10' | 'estimatedOrganicTraffic'
type Reading = SeoTrends['points'][number]

/** One reading per calendar day, the last of that day, oldest first. */
export function dailyReadings(points: readonly Reading[]): { day: string; pt: Reading }[] {
  const byDay = new Map<string, Reading>()
  for (const pt of points) byDay.set(viewerIsoDay(pt.observedAt), pt)
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, pt]) => ({ day, pt }))
}

/** The chart's days for one figure. The source used before sits in `previous`, so the two lines never join. */
export function seoTrendSeries(points: readonly Reading[], earlier: readonly Reading[], key: DomainTrendMetricKey): TrendCardPoint[] {
  const days = new Map<string, TrendCardPoint>()
  for (const { day, pt } of dailyReadings(earlier)) {
    if (pt[key] != null) days.set(day, { date: day, current: null, previous: pt[key] })
  }
  for (const { day, pt } of dailyReadings(points)) {
    if (pt[key] != null) days.set(day, { ...days.get(day), date: day, current: pt[key] })
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/** Why the chart has two lines. Every earlier source is named, although only the newest of them is drawn. */
export function sourceChangeNote(trends: SeoTrends): string | null {
  const earlier = trends.earlierSources ?? []
  if (earlier.length === 0) return null
  const names = earlier.map(source => source.label ?? 'a removed source')
  const drawn = names.length > 1 ? ` The chart shows ${names[0]}.` : ''
  return `This report changed source. Earlier readings are from ${names.join(' and ')}. Two sources count differently, so they are not compared.${drawn}`
}

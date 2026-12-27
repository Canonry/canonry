import { expect, test } from 'vitest'
import type { SeoTrends } from '@canonry/canonry-contracts'
import { seoTrendSeries, sourceChangeNote } from '../src/lib/seo-trend-series.js'

const reading = (day: string, organicKeywords: number | null, hour = '12') => ({
  runId: `${day}-${hour}`, observedAt: `2026-${day}T${hour}:00:00Z`, organicKeywords, inTop10: null, estimatedOrganicTraffic: null, page1: null,
})

test('readings of an earlier source stay on a line of their own, and days without a value are left out', () => {
  expect(seoTrendSeries([reading('09-10', 50), reading('09-20', null), reading('09-30', 55)], [reading('08-01', 90), reading('09-10', 91)], 'organicKeywords')).toEqual([
    { date: '2026-08-01', current: null, previous: 90 },
    { date: '2026-09-10', current: 50, previous: 91 },
    { date: '2026-09-30', current: 55 },
  ])
})

test('the last reading of a day stands for it', () => {
  expect(seoTrendSeries([reading('09-10', 51, '14'), reading('09-10', 52, '16')], [], 'organicKeywords')).toEqual([{ date: '2026-09-10', current: 52 }])
})

test('the note names every earlier source, a removed one too, and says nothing when there was none', () => {
  const trends = (labels: (string | null)[]) => ({ earlierSources: labels.map((label, index) => ({ connectionId: `c${index}`, label, points: [] })) }) as unknown as SeoTrends
  expect(sourceChangeNote(trends([]))).toBeNull()
  expect(sourceChangeNote(trends([null]))).toBe('This report changed source. Earlier readings are from a removed source. Two sources count differently, so they are not compared.')
  expect(sourceChangeNote(trends(['Main account', 'Old account']))).toBe('This report changed source. Earlier readings are from Main account and Old account. Two sources count differently, so they are not compared. The chart shows Main account.')
})

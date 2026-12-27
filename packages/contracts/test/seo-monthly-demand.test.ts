import fc from 'fast-check'
import { expect, it } from 'vitest'
import { summarizeSeoMonthlyDemand } from '../src/seo-monthly-demand.js'

const search = (keyword: string, volumes: Record<string, number | null>) => ({
  keyword,
  monthlySearches: Object.entries(volumes).map(([month, searchVolume]) => {
    const [year, number] = month.split('-').map(Number)
    return { year: year!, month: number!, searchVolume }
  }),
})

it('adds up the same searches in every month, across a new year, and says how many it counted', () => {
  expect(summarizeSeoMonthlyDemand([
    search('roof repair', { '2026-01': 100, '2025-11': 300, '2025-12': 0 }),
    search('roofer near me', { '2025-11': 20, '2025-12': 40, '2026-01': 220 }),
    // The same search twice, one that stops reporting, one with a hole, one with a straggling month and one with none.
    search('Roof Repair ', { '2025-11': 9999, '2025-12': 9999, '2026-01': 9999 }),
    search('tile roof', { '2025-11': 5000 }),
    search('metal roof', { '2025-11': 7000, '2025-12': null, '2026-01': 7000 }),
    search('slate roof', { '2025-10': 1, '2025-11': 1, '2025-12': 1, '2026-01': 1 }),
    search('green roof', {}),
  ])).toEqual({
    points: [
      { year: 2025, month: 11, searchVolume: 321 },
      { year: 2025, month: 12, searchVolume: 41 },
      { year: 2026, month: 1, searchVolume: 321 },
    ],
    searchCount: 3, totalSearchCount: 6,
    latest: { year: 2026, month: 1, searchVolume: 321 },
    busiest: { year: 2026, month: 1, searchVolume: 321 },
  })
  expect(summarizeSeoMonthlyDemand([])).toBeNull()
  expect(summarizeSeoMonthlyDemand([search('green roof', { '2026-01': null })])).toBeNull()
})

it('never counts a search that misses a charted month, and keeps the months in order', () => {
  const month = fc.record({ year: fc.constantFrom(2025, 2026), month: fc.integer({ min: 1, max: 4 }), searchVolume: fc.option(fc.nat(500)) })
  fc.assert(fc.property(fc.array(fc.array(month, { maxLength: 8 }), { maxLength: 6 }), histories => {
    const items = histories.map((monthlySearches, index) => ({ keyword: `search ${index}`, monthlySearches }))
    const demand = summarizeSeoMonthlyDemand(items)
    if (!demand) return
    // The last figure a source gives for a month is the one that counts.
    const readings = items.map(item => new Map(item.monthlySearches.filter(entry => entry.searchVolume !== null).map(entry => [`${entry.year}-${entry.month}`, entry.searchVolume!])))
    const keys = demand.points.map(point => `${point.year}-${point.month}`)
    const counted = readings.filter(reading => keys.every(key => reading.has(key)))
    expect(demand.searchCount).toBe(counted.length)
    expect(demand.points.map(point => point.searchVolume)).toEqual(keys.map(key => counted.reduce((sum, reading) => sum + reading.get(key)!, 0)))
    expect(keys).toEqual([...keys].sort())
    expect(demand.busiest.searchVolume).toBe(Math.max(...demand.points.map(point => point.searchVolume)))
  }))
})

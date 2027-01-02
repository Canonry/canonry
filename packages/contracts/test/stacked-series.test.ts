import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { STACKED_SERIES_OTHER_KEY, buildStackedDailySeries } from '../src/stacked-series.js'

const point = (date: string, key: string, sessions: number) => ({ date, key, label: key.toUpperCase(), sessions })

describe('buildStackedDailySeries', () => {
  it('preserves each session across dates, ranked sources and the folded tail', () => {
    const count = fc.nat(500)
    // One row per source, three dates. Split the first observation into two
    // stored rows and omit missing values before passing them to the reader.
    const sources = fc.array(fc.tuple(count, count, count), { minLength: 1, maxLength: 7 })
    fc.assert(fc.property(sources, fc.nat(5), (matrix, limit) => {
      const dates = ['2026-10-01', '2026-10-02', '2026-10-03']
      const groups = matrix.map(([a, b, c], i) => ({
        key: String.fromCharCode(97 + i), values: [a, b, c], sessions: a + b + c,
      })).filter(group => group.sessions > 0)
      const points = groups.flatMap(({ key, values }) => values.flatMap((n, i) => {
        if (n === 0) return []
        const date = dates[i]!
        return i || n === 1 ? [point(date, key, n)] : [point(date, key, 1), point(date, key, n - 1)]
      }))
      // Reverse order so an implementation keeping the first encountered
      // group on a tie or the first seen date gives the wrong order.
      const result = buildStackedDailySeries(points.reverse(), { limit, otherLabel: 'Remaining' })
      const ranked = groups.toSorted((a, b) => b.sessions - a.sessions)
      const hide = groups.length > limit + 1 ? groups.length - limit : 0
      const named = ranked.slice(0, ranked.length - hide)
      const sum = (counts: number[]) => counts.reduce((total, n) => total + n, 0)
      const series = named.map(({ key, sessions }) => ({ key, label: key.toUpperCase(), sessions }))
      if (hide) series.push({
        key: STACKED_SERIES_OTHER_KEY, label: 'Remaining',
        sessions: sum(groups.map(g => g.sessions)) - sum(named.map(g => g.sessions)),
      })
      const days = dates.flatMap((date, i) => {
        const sessions = sum(groups.map(g => g.values[i]!))
        const values = Object.fromEntries(named.map(g => [g.key, g.values[i]!]))
        if (hide) values.other = sessions - sum(Object.values(values))
        return sessions ? [{ date, sessions, values }] : []
      })
      expect(result).toEqual({ series, days, otherCount: hide })
    }), {
      seed: 1001, numRuns: 20,
      examples: [
        [[[4, 3, 0], [2, 0, 5], [1, 0, 0]], 5],
        [[[10, 1, 0], [8, 0, 0], [3, 0, 0], [0, 2, 0]], 2],
        [[[3, 0, 0], [2, 0, 0], [1, 0, 0]], 2],
        [[[2, 0, 0], [0, 2, 0]], 5],
      ],
    })
  })

  it('returns no series and no days for no input', () => {
    expect(buildStackedDailySeries([], { limit: 5, otherLabel: 'Other' })).toEqual({ series: [], otherCount: 0, days: [] })
  })
})

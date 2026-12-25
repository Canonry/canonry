import { GaMoverChangeBases, gaSourceMoverSchema } from '@canonry/canonry-contracts'
import fc from 'fast-check'
import { expect, it } from 'vitest'
import { findBiggestMover } from '../src/ga-source-mover.js'

it('picks the largest absolute movement across both periods and reports its signed change', () => {
  const names = ['chatgpt.com', 'claude.ai', 'perplexity.ai']
  const pair = fc.tuple(fc.nat(200), fc.nat(200))
  fc.assert(fc.property(fc.array(pair, { maxLength: names.length }), periods => {
    // Start with each source's totals. Split them across rows and omit
    // sources that disappeared, as the two period queries can do.
    const traffic = periods.map(([prior, current], i) => ({ source: names[i]!, prior, current }))
    function rows(period: 'prior' | 'current') {
      return traffic.flatMap(row => {
        const total = row[period]
        if (!total) return []
        const first = Math.floor(total / 2)
        return [{ source: row.source, sessions: first || null }, { source: row.source, sessions: total - first }]
      }).reverse()
    }
    const mover = findBiggestMover(rows('current'), rows('prior'))
    const size = Math.max(0, ...traffic.map(t => Math.abs(t.current - t.prior)))
    if (size === 0) {
      expect(mover).toBeNull()
      return
    }
    // Names are in lexical order. An equal loss and gain must select the
    // first name even when the rows came in reverse order.
    const { source, prior, current } = traffic.find(t => Math.abs(t.current - t.prior) === size)!
    const expected = {
      source, sessionsPrev7d: prior, sessions7d: current, changeSessions: current - prior,
      changePct: prior ? Math.round((current - prior) * 100_000_000 / prior) / 1_000_000 : null,
      changeBasis: !prior ? GaMoverChangeBases.new : prior < 30 ? GaMoverChangeBases['small-base'] : GaMoverChangeBases.percent,
    }
    expect(mover).toEqual(expected)
    expect(gaSourceMoverSchema.parse(mover)).toEqual(expected)
  }), {
    seed: 702, numRuns: 32,
    examples: [
      [[]], [[[7, 7]]], [[[0, 4]]], [[[1, 0]]], [[[3, 0]]], [[[3, 5]]], [[[12, 30]]],
      [[[29, 44]]], [[[30, 45]]], [[[50, 60], [35, 10]]], [[[10, 12], [40, 0]]],
      [[[0, 5], [0, 5]]], [[[5, 0], [0, 5]]], [[[0, 5], [5, 0]]], [[[18, 20], [0, 9]]],
    ],
  })
  expect(findBiggestMover([{ source: 'chatgpt.com', sessions: null }], [])).toBeNull()
})

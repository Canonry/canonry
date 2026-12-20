import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CitationState } from '@canonry/canonry-contracts'
import {
  buildMentionMovementSummary,
  buildMovementComparison,
  buildMovementSummary,
  type MovementSummarySnapshot,
} from '../src/movement-summary.js'

function snap(
  queryId: string,
  citationState: CitationState = 'cited',
  answerMentioned = false,
): MovementSummarySnapshot {
  return { queryId, citationState, answerMentioned }
}

it('counts first-run coverage, omits query lists without a lookup and ignores empty IDs', () => {
  const rows = [snap(''), snap('q1', 'not-cited'), snap('q1', 'cited', true), snap('q2')]
  expect(buildMovementSummary(rows, [])).toEqual({ hasPreviousRun: false, gained: 2, lost: 0, tone: 'positive' })
  expect(buildMentionMovementSummary(rows, [])).toEqual({ hasPreviousRun: false, gained: 1, lost: 0, tone: 'positive' })
  expect(buildMovementSummary([snap('q1', 'not-cited')], [])).toEqual({ hasPreviousRun: false, gained: 0, lost: 0, tone: 'neutral' })
})

it('moves only shared, observed queries, counting each signal and each query once', () => {
  // Generate transitions first. Supply conflicting provider observations
  // and growing/shrinking baskets without changing those transitions.
  const transition = fc.constantFrom('gain', 'loss', 'steady', 'never')
  const basket = fc.array(fc.tuple(transition, transition), { minLength: 1, maxLength: 12 })
  fc.assert(fc.property(basket, changes => {
    const previous = [snap('removed', 'cited', true)]
    const latest = [snap('added', 'cited', true)]
    const queryLookup = new Map([['added', 'new query'], ['removed', 'old query']])
    const label = (i: number) => 'query ' + (changes.length - i)
    for (const [i, [citation, mention]] of changes.entries()) {
      const id = 'q' + i
      queryLookup.set(id, label(i))
      previous.push(snap(id, 'not-cited'), snap(id,
        citation === 'loss' || citation === 'steady' ? 'cited' : 'not-cited',
        mention === 'loss' || mention === 'steady'))
      latest.push(snap(id,
        citation === 'gain' || citation === 'steady' ? 'cited' : 'not-cited',
        mention === 'gain' || mention === 'steady'), snap(id, 'not-cited'))
    }
    function expected(signal: 0 | 1) {
      const names = (state: string) => changes.flatMap((pair, i) => pair[signal] === state ? [label(i)] : []).sort()
      const gainedQueries = names('gain')
      const lostQueries = names('loss')
      const delta = gainedQueries.length - lostQueries.length
      return {
        gainedQueries, lostQueries, gained: gainedQueries.length, lost: lostQueries.length,
        tone: delta === 0 ? 'neutral' : delta > 0 ? 'positive' : 'negative', hasPreviousRun: true,
      }
    }
    expect(buildMovementSummary(latest, previous, { queryLookup })).toEqual(expected(0))
    expect(buildMentionMovementSummary(latest, previous, { queryLookup })).toEqual(expected(1))
    expect(buildMovementComparison(latest, previous, { queryLookup })).toMatchObject({
      comparable: false, querySetChanged: true, comparableQueryCount: changes.length,
      currentQueryCount: changes.length + 1, previousQueryCount: changes.length + 1,
      addedQueryCount: 1, removedQueryCount: 1, addedQueries: ['new query'], removedQueries: ['old query'],
    })
  }), {
    seed: 195, numRuns: 20,
    examples: [
      [[['steady', 'steady']]], [[['steady', 'gain'], ['never', 'loss']]],
      [[['gain', 'loss'], ['gain', 'loss'], ['loss', 'gain']]], [[['loss', 'gain']]],
    ],
  })
})

describe('movement with missing evidence', () => {
  // An answer without sources (Local) observed nothing about citation.
  it('never moves a citation on an answer whose citation was not measured', () => {
    const previous = [snap('q1', 'cited'), snap('q2', 'cited'), snap('q3', 'not-measured')]
    // q1 is now answered only by an engine without sources; q2 by a measured
    // engine that no longer cites it, beside one without sources; q3 is cited.
    const latest = [snap('q1', 'not-measured'), snap('q2', 'not-cited'), snap('q2', 'not-measured'), snap('q3', 'cited')]
    const result = buildMovementSummary(latest, previous, { queryLookup: new Map([['q1', 'one'], ['q2', 'two'], ['q3', 'three']]) })
    expect(result).toMatchObject({ gained: 0, lost: 1, gainedQueries: [], lostQueries: ['two'], hasPreviousRun: true })
  })

  it('keeps mention movement on answers whose citation was not measured', () => {
    const previous = [snap('q1', 'not-measured', false)]
    const latest = [snap('q1', 'not-measured', true)]
    expect(buildMentionMovementSummary(latest, previous)).toMatchObject({ gained: 1, lost: 0 })
    expect(buildMovementSummary(latest, previous)).toMatchObject({ gained: 0, lost: 0, hasPreviousRun: true })
  })

  it('keeps counts when a query text cannot be resolved', () => {
    const result = buildMovementSummary(
      [snap('q1'), snap('q9-unknown')],
      [snap('q1', 'not-cited'), snap('q9-unknown', 'not-cited')],
      { queryLookup: new Map([['q1', 'best dentist nyc']]) },
    )
    expect(result.gained).toBe(2)
    expect(result.gainedQueries).toEqual(['best dentist nyc'])
  })
})

describe('buildMovementComparison', () => {
  const lookup = new Map([
    ['q1', 'alpha query'],
    ['q2', 'beta query'],
    ['q3', 'gamma query'],
  ])

  it('marks identical non-empty baskets comparable', () => {
    const result = buildMovementComparison(
      [snap('q1'), snap('q2')],
      [snap('q1'), snap('q2')],
      { queryLookup: lookup, previousRunAt: '2026-06-01T00:00:00.000Z' },
    )
    expect(result).toEqual({
      hasPreviousRun: true,
      comparable: true,
      querySetChanged: false,
      previousRunAt: '2026-06-01T00:00:00.000Z',
      currentQueryCount: 2,
      previousQueryCount: 2,
      comparableQueryCount: 2,
      addedQueryCount: 0,
      removedQueryCount: 0,
      addedQueries: [],
      removedQueries: [],
    })
  })

  it('reports no comparison on a first run', () => {
    const result = buildMovementComparison([snap('q1')], [], { queryLookup: lookup })
    expect(result).toMatchObject({
      hasPreviousRun: false,
      comparable: false,
      querySetChanged: false,
      currentQueryCount: 1,
      previousQueryCount: 0,
      comparableQueryCount: 0,
      addedQueryCount: 0,
      removedQueryCount: 0,
    })
  })

  it('handles an empty current basket (every query removed) without marking it comparable', () => {
    const result = buildMovementComparison(
      [],
      [snap('q1'), snap('q2')],
      { queryLookup: lookup, previousRunAt: '2026-06-01T00:00:00.000Z' },
    )
    expect(result).toEqual({
      hasPreviousRun: true,
      comparable: false,
      querySetChanged: true,
      previousRunAt: '2026-06-01T00:00:00.000Z',
      currentQueryCount: 0,
      previousQueryCount: 2,
      comparableQueryCount: 0,
      addedQueryCount: 0,
      removedQueryCount: 2,
      addedQueries: [],
      removedQueries: ['alpha query', 'beta query'],
    })
  })

  it('keeps the count when a changed query has no resolvable text (count >= list length)', () => {
    const result = buildMovementComparison(
      [snap('q1'), snap('q2'), snap('q9-unknown')],
      [snap('q1')],
      { queryLookup: lookup },
    )
    // q2 + q9-unknown are both added; only q2 resolves to text.
    expect(result.addedQueryCount).toBe(2)
    expect(result.addedQueries).toEqual(['beta query'])
  })

  it('sorts added and removed query text alphabetically regardless of input order', () => {
    const sortLookup = new Map([
      ['keep', 'shared query'],
      ['add-z', 'zebra'],
      ['add-m', 'mango'],
      ['add-a', 'apple'],
      ['rm-y', 'yak'],
      ['rm-b', 'bear'],
    ])
    const result = buildMovementComparison(
      [snap('keep'), snap('add-z'), snap('add-m'), snap('add-a')],
      [snap('keep'), snap('rm-y'), snap('rm-b')],
      { queryLookup: sortLookup },
    )
    expect(result.addedQueries).toEqual(['apple', 'mango', 'zebra'])
    expect(result.removedQueries).toEqual(['bear', 'yak'])
  })
})

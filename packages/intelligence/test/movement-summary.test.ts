import { expect, it } from 'vitest'
import { buildMovementComparison, type MovementSummarySnapshot } from '../src/movement-summary.js'

function snap(queryId: string): MovementSummarySnapshot {
  return { queryId, citationState: 'cited', answerMentioned: false }
}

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

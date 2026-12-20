import { expect, it } from 'vitest'
import { combineCitationStates } from '../src/citation-measurement.js'
import { CitationStates, type CitationState } from '../src/run.js'

const hit = CitationStates.cited
const miss = CitationStates['not-cited']
const unknown = CitationStates['not-measured']

it('combines answers by strongest evidence regardless of position or repetition', () => {
  const priority = [hit, miss, unknown]
  let histories: CitationState[][] = [[]]
  for (let size = 0; size <= 3; size++) {
    for (const states of histories) {
      const strongest = priority.find(state => states.includes(state))
      expect(combineCitationStates(states), JSON.stringify(states)).toBe(strongest ?? null)
    }
    histories = histories.flatMap(states => priority.map(next => [...states, next]))
  }
})

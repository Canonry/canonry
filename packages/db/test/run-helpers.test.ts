import fc from 'fast-check'
import { expect, test } from 'vitest'
import { groupRunsByCreatedAt, pickGroupRepresentative } from '../src/run-helpers.js'

test('fan-out keeps complete ordered sweeps and uses the greatest run ID regardless of location order', () => {
  // Build the sweep boundaries first. Only the production helper sees a flat result set.
  const history = fc.array(fc.uniqueArray(fc.uuid(), { minLength: 1, maxLength: 6 }), { maxLength: 5 })
  fc.assert(fc.property(history, sweeps => {
    const expected = sweeps.map((ids, index) => ids.map(id => ({
      id, createdAt: new Date(Date.UTC(2026, 4, 13, 17, 23, 20, 60 - index)).toISOString(),
    })))
    const groups = groupRunsByCreatedAt(expected.flat())
    expect(groups).toEqual(expected)
    for (const group of groups) {
      const last = group.map(row => row.id).sort().at(-1)
      const winner = group.find(row => row.id === last)
      expect(pickGroupRepresentative(group)).toBe(winner)
      expect(pickGroupRepresentative([...group].reverse())).toBe(winner)
    }
  }), { seed: 480, numRuns: 24, examples: [[[]], [[['a'], ['b'], ['c']]], [[['a', 'z', 'm'], ['b']]]] })
  expect(pickGroupRepresentative([])).toBeNull()
})

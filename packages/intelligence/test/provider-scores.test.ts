import { CitationStates, type CitationState } from '@canonry/canonry-contracts'
import fc from 'fast-check'
import { expect, it } from 'vitest'
import { buildProviderScores } from '../src/provider-scores.js'

it('keeps each model’s measured denominator, total and wire precision in provider and model order', () => {
  // Counts per group before expanding. Two providers share a model name.
  const groups = [
    { provider: 'gemini', model: null },
    { provider: 'gemini', model: 'flash' },
    { provider: 'gemini', model: 'pro' },
    { provider: 'gemini', model: 'unknown' },
    { provider: 'openrouter', model: 'flash' },
  ]
  const counts = fc.tuple(fc.nat(6), fc.nat(6), fc.nat(6))
  fc.assert(fc.property(fc.array(counts, { maxLength: groups.length }), (samples) => {
    const rows = samples.flatMap(([hits, misses, skipped], i) => [
      ...Array<CitationState>(hits).fill(CitationStates.cited),
      ...Array<CitationState>(misses).fill(CitationStates['not-cited']),
      ...Array<CitationState>(skipped).fill(CitationStates['not-measured']),
    ].map(citationState => ({ ...groups[i]!, citationState })))
    const expected = samples.map(([cited, misses, citationNotMeasured], i) => ({
      ...groups[i]!, cited, total: cited + misses + citationNotMeasured, citationNotMeasured,
      score: cited + misses ? Math.round(cited * 100_000_000 / (cited + misses)) / 1_000_000 : null,
    })).filter(group => group.total > 0)
    expect(buildProviderScores(rows.reverse())).toEqual(expected)
  }), {
    seed: 82, numRuns: 18,
    examples: [
      [[]], [[[0, 0, 2], [1, 2, 1], [2, 1, 0], [2, 0, 0], [0, 2, 0]]],
      [[[1, 249, 0], [249, 1, 0]]],
    ],
  })
})

it('does not count unknown stored states as citations', () => {
  const rows = ['pending', 'unknown'].map(state => ({
    provider: 'gemini', model: 'flash', citationState: state as CitationState,
  }))
  expect(buildProviderScores(rows)).toMatchObject([{ cited: 0, total: 2 }])
})

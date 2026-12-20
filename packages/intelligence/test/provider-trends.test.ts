import { CitationStates } from '@canonry/canonry-contracts'
import fc from 'fast-check'
import { expect, it } from 'vitest'
import { buildProviderTrends, providerKey, type ProviderTrendSnapshot } from '../src/provider-trends.js'

it('keeps the most recent runs oldest-first and rates distinct checked queries per model', () => {
  const counts = fc.tuple(fc.nat(8), fc.nat(8))
  fc.assert(fc.property(fc.array(counts, { maxLength: 20 }), fc.integer({ min: 1, max: 12 }), (history, limit) => {
    const runs = history.map((_, i) => ({ id: 'run' + i, createdAt: '2026-05-' + String(i + 1).padStart(2, '0') }))
    const snapshots = new Map<string, ProviderTrendSnapshot[]>()
    const expected = history.map(([hits, misses], i) => {
      const sample = { provider: 'gemini', model: 'flash' }
      const rows: ProviderTrendSnapshot[] = [{ ...sample, queryId: 'local', citationState: CitationStates['not-measured'] }]
      for (let j = 0; j < hits + misses; j++) {
        const queryId = 'q' + j
        rows.push({ ...sample, queryId, citationState: CitationStates['not-cited'] })
        if (j < hits) rows.push({ ...sample, queryId, citationState: CitationStates.cited })
      }
      snapshots.set(runs[i]!.id, rows)
      const rate = hits + misses ? Math.round(hits * 100_000_000 / (hits + misses)) / 1_000_000 : null
      return { rate, createdAt: runs[i]!.createdAt }
    })
    const trends = buildProviderTrends(runs.reverse(), snapshots, limit)
    expect(trends).toEqual(new Map(history.length ? [[providerKey('gemini', 'flash'), expected.slice(-limit)]] : []))
  }), {
    seed: 76, numRuns: 16,
    examples: [[[], 1], [[[1, 0], [0, 0], [2, 1], [1, 249]], 3], [[[1, 0], [0, 1]], 2]],
  })
})

it('distinguishes a missing engine from a present one without sources', () => {
  const runs = [{ id: 'r1', createdAt: '2026-05-10' }, { id: 'r2', createdAt: '2026-05-11' }]
  const first = { queryId: 'q1', provider: 'gemini', model: null, citationState: CitationStates.cited }
  const local = { ...first, provider: 'local', model: 'llama3', citationState: CitationStates['not-measured'] }
  const openai = { ...first, provider: 'openai', model: 'gpt-5' }
  const results = buildProviderTrends(runs, new Map<string, ProviderTrendSnapshot[]>([
    ['r1', [local, first, { ...first, model: 'flash' }, { ...first, queryId: 'q2', citationState: CitationStates['not-cited'] }]],
    ['r2', [local, openai, { ...first, model: 'unknown', citationState: CitationStates['not-measured'] }, { ...first, citationState: CitationStates['not-measured'] }, { ...first, queryId: 'q2' }]],
  ]))
  expect(results.get(providerKey('local', 'llama3'))?.map(point => point.rate)).toEqual([null, null])
  expect(results.get(providerKey('gemini', null))?.map(point => point.rate)).toEqual([50, 100])
  expect(results.get(providerKey('gemini', 'unknown'))?.map(point => point.rate)).toEqual([0, null])
  expect(results.get(providerKey('gemini', 'flash'))?.map(point => point.rate)).toEqual([100, 0])
  expect(results.get(providerKey('openai', 'gpt-5'))?.map(point => point.rate)).toEqual([0, 100])
})

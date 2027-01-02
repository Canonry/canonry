import { CitationStates } from '@canonry/canonry-contracts'
import { expect, it } from 'vitest'
import { buildProviderTrends, providerKey, type ProviderTrendSnapshot } from '../src/provider-trends.js'

it('distinguishes a missing engine from a present one without sources', () => {
  const runs = [
    { id: 'r2', createdAt: '2026-05-11' }, { id: 'old', createdAt: '2026-05-09' }, { id: 'r1', createdAt: '2026-05-10' },
  ]
  const first = { queryId: 'q1', provider: 'gemini', model: null, citationState: CitationStates.cited }
  const local = { ...first, provider: 'local', model: 'llama3', citationState: CitationStates['not-measured'] }
  const openai = { ...first, provider: 'openai', model: 'gpt-5' }
  const results = buildProviderTrends(runs, new Map<string, ProviderTrendSnapshot[]>([
    ['r1', [local, first, { ...first, citationState: CitationStates['not-cited'] }, { ...first, model: 'flash' }, { ...first, queryId: 'q2', citationState: CitationStates['not-cited'] }]],
    ['r2', [local, openai, { ...first, model: 'unknown', citationState: CitationStates['not-measured'] }, { ...first, citationState: CitationStates['not-measured'] }, { ...first, queryId: 'q2' }]],
  ]), 2)
  expect(results.get(providerKey('local', 'llama3'))?.map(point => point.rate)).toEqual([null, null])
  expect(results.get(providerKey('gemini', null))?.map(point => point.rate)).toEqual([50, 100])
  expect(results.get(providerKey('gemini', 'unknown'))?.map(point => point.rate)).toEqual([0, null])
  expect(results.get(providerKey('gemini', 'flash'))?.map(point => point.rate)).toEqual([100, 0])
  expect(results.get(providerKey('openai', 'gpt-5'))?.map(point => point.rate)).toEqual([0, 100])
})

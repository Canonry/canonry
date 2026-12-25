import { CitationStates, type CitationState } from '@canonry/canonry-contracts'
import { expect, it } from 'vitest'
import { buildProviderScores } from '../src/provider-scores.js'

it('sorts real model names separately from missing names and rounds measured rates at wire precision', () => {
  const gemini = { provider: 'gemini', model: 'flash' }
  const local = { provider: 'local', model: null, citationState: CitationStates['not-measured'] }
  const rows = [
    local,
    { ...gemini, model: 'unknown', citationState: 'pending' as CitationState },
    { ...gemini, citationState: CitationStates.cited },
    { ...gemini, citationState: CitationStates['not-cited'] },
    { ...gemini, citationState: CitationStates['not-cited'] },
    { ...gemini, citationState: CitationStates['not-measured'] },
    { ...gemini, model: null, citationState: CitationStates.cited },
  ]
  expect(buildProviderScores(rows)).toEqual([
    { ...gemini, model: null, cited: 1, total: 1, citationNotMeasured: 0, score: 100 },
    { ...gemini, cited: 1, total: 4, citationNotMeasured: 1, score: 33.333333 },
    { ...gemini, model: 'unknown', cited: 0, total: 1, citationNotMeasured: 0, score: 0 },
    { provider: 'local', model: null, cited: 0, total: 1, citationNotMeasured: 1, score: null },
  ])
})

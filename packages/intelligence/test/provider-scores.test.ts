import { describe, expect, it } from 'vitest'
import {
  buildProviderScores,
  type ProviderScoreSnapshot,
} from '../src/provider-scores.js'

function snap(overrides: Partial<ProviderScoreSnapshot> = {}): ProviderScoreSnapshot {
  return {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    citationState: 'cited',
    ...overrides,
  }
}

describe('buildProviderScores', () => {
  it('returns empty for empty input', () => {
    expect(buildProviderScores([])).toEqual([])
  })

  it('groups by (provider, model) pair', () => {
    const snapshots = [
      snap({ provider: 'gemini', model: 'flash', citationState: 'cited' }),
      snap({ provider: 'gemini', model: 'flash', citationState: 'not-cited' }),
      snap({ provider: 'gemini', model: 'pro', citationState: 'cited' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result).toHaveLength(2)
    const flash = result.find(r => r.model === 'flash')!
    const pro = result.find(r => r.model === 'pro')!
    expect(flash.cited).toBe(1)
    expect(flash.total).toBe(2)
    expect(pro.cited).toBe(1)
    expect(pro.total).toBe(1)
  })

  it('keeps the score at wire precision, not a whole percent', () => {
    const snapshots = [
      snap({ citationState: 'cited' }),
      snap({ citationState: 'cited' }),
      snap({ citationState: 'not-cited' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result[0]).toMatchObject({ cited: 2, total: 3, score: 66.666667 }) // 2/3, not 67
  })

  it('keeps the edges a whole percent used to invent', () => {
    const cited = (count: number) => Array.from({ length: 250 }, (_, i) =>
      snap({ citationState: i < count ? 'cited' : 'not-cited' }))
    expect(buildProviderScores(cited(1))[0]).toMatchObject({ cited: 1, total: 250, score: 0.4 })
    expect(buildProviderScores(cited(249))[0]).toMatchObject({ cited: 249, total: 250, score: 99.6 })
  })

  it('leaves answers without sources out of the score and says so', () => {
    const result = buildProviderScores([
      snap({ provider: 'local', model: 'llama3', citationState: 'not-measured' }),
      snap({ provider: 'local', model: 'llama3', citationState: 'not-measured' }),
      snap({ provider: 'gemini', model: 'flash', citationState: 'cited' }),
      snap({ provider: 'gemini', model: 'flash', citationState: 'not-cited' }),
      snap({ provider: 'gemini', model: 'flash', citationState: 'not-cited' }),
      // One answer the same model could not cite from does not dilute the other three.
      snap({ provider: 'gemini', model: 'flash', citationState: 'not-measured' }),
    ])
    // Not "0%, 0 of 2": nothing measured whether Local cites.
    expect(result.find(r => r.provider === 'local')).toEqual({ provider: 'local', model: 'llama3', score: null, cited: 0, total: 2, citationNotMeasured: 2 })
    // 1 cited of the 3 checked answers, not of 4.
    expect(result.find(r => r.provider === 'gemini')).toEqual({ provider: 'gemini', model: 'flash', score: 33.333333, cited: 1, total: 4, citationNotMeasured: 1 })
  })

  it('returns score 0 when no snapshots are cited', () => {
    const snapshots = [
      snap({ citationState: 'not-cited' }),
      snap({ citationState: 'not-cited' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result[0]?.score).toBe(0)
  })

  it('sorts by provider then model', () => {
    const snapshots = [
      snap({ provider: 'openai', model: 'gpt-4o' }),
      snap({ provider: 'claude', model: 'sonnet' }),
      snap({ provider: 'claude', model: 'haiku' }),
      snap({ provider: 'gemini', model: 'flash' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result.map(r => `${r.provider}/${r.model}`)).toEqual([
      'claude/haiku',
      'claude/sonnet',
      'gemini/flash',
      'openai/gpt-4o',
    ])
  })

  it('treats null model as a distinct group sortable to the start', () => {
    const snapshots = [
      snap({ provider: 'gemini', model: 'flash' }),
      snap({ provider: 'gemini', model: null }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result.map(r => r.model)).toEqual([null, 'flash'])
  })

  it('ignores unknown citationState values (treated as not-cited)', () => {
    const snapshots = [
      snap({ citationState: 'pending' }),
      snap({ citationState: 'unknown' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result[0]?.cited).toBe(0)
    expect(result[0]?.total).toBe(2)
  })

  it('excludes answers written with no web search from the cited rate and counts them (#1161)', () => {
    const snapshots = [
      snap({ citationState: 'cited', retrievalStatus: 'used' }),
      snap({ citationState: 'not-cited', retrievalStatus: 'used' }),
      snap({ citationState: 'not-cited', retrievalStatus: 'not-used' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ cited: 1, total: 2, score: 50, excludedNoRetrieval: 1 })
  })

  it('never credits a no-search snapshot as cited, even when it claims cited', () => {
    // Contradictory stored data: a `not-used` row cannot have cited anything.
    // It leaves both sides of the rate rather than counting as a citation.
    const snapshots = [snap({ citationState: 'cited', retrievalStatus: 'not-used' })]
    const result = buildProviderScores(snapshots)
    expect(result[0]).toMatchObject({ cited: 0, total: 0, score: null, excludedNoRetrieval: 1 })
  })

  it('keeps legacy rows with no recorded retrieval status in the denominator', () => {
    const snapshots = [
      snap({ citationState: 'cited', retrievalStatus: null }),
      snap({ citationState: 'not-cited' }),
    ]
    const result = buildProviderScores(snapshots)
    expect(result[0]).toMatchObject({ cited: 1, total: 2, score: 50 })
    expect(result[0]).not.toHaveProperty('excludedNoRetrieval')
  })

  it('omits excludedNoRetrieval when nothing was excluded', () => {
    const result = buildProviderScores([snap({ citationState: 'cited' })])
    expect(result[0]).not.toHaveProperty('excludedNoRetrieval')
  })
})

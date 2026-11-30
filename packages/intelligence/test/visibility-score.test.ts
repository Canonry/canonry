import { describe, expect, it } from 'vitest'
import {
  buildVisibilityScore,
  type VisibilityScoreSnapshot,
} from '../src/visibility-score.js'

function snap(overrides: Partial<VisibilityScoreSnapshot> = {}): VisibilityScoreSnapshot {
  return {
    queryId: 'q1',
    provider: 'gemini',
    citationState: 'cited',
    ...overrides,
  }
}

describe('buildVisibilityScore', () => {
  it('labels itself accurately for the citation signal it counts', () => {
    // The function reads `citationState === 'cited'` exclusively (not
    // `answerMentioned`). Per AGENTS.md vocabulary rule 3, the label must
    // describe what's actually being measured. Historically this gauge was
    // labelled "Answer Visibility" — a phrase that implies the mention
    // signal under the legacy alias rules — but the math is pure citation.
    // The rename makes label and data consistent.
    const result = buildVisibilityScore([snap()], { configuredApiProviders: ['gemini'] })
    expect(result.label).toBe('Citation Coverage')
  })

  it('returns "No data" tone:neutral when there are no snapshots', () => {
    const result = buildVisibilityScore([], { configuredApiProviders: ['gemini', 'openai'] })
    expect(result.value).toBe('No data')
    expect(result.tone).toBe('neutral')
    expect(result.progress).toBeUndefined()
    expect(result.providerCoverage).toBeUndefined()
  })

  it('keeps the share at wire precision in progress and formats value from the unrounded share', () => {
    const snapshots = [
      snap({ queryId: 'q1', citationState: 'cited' }),
      snap({ queryId: 'q2', citationState: 'cited' }),
      snap({ queryId: 'q3', citationState: 'not-cited' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.value).toBe('66.7%')
    expect(result.progress).toBe(66.666667)
    // Delta vocabulary tracks the label vocabulary — "cited", not "visible".
    expect(result.delta).toBe('2 of 3 queries cited')
  })

  // Local returns no sources: its answers are neither cited nor not cited.
  it('rates over queries with a checked answer, leaving Local-only queries out (mixed engines)', () => {
    const snapshots = [
      snap({ queryId: 'q1', provider: 'gemini', citationState: 'cited' }),
      snap({ queryId: 'q1', provider: 'local', citationState: 'not-measured' }),
      snap({ queryId: 'q2', provider: 'gemini', citationState: 'not-cited' }),
      snap({ queryId: 'q2', provider: 'local', citationState: 'not-measured' }),
      snap({ queryId: 'q3', provider: 'local', citationState: 'not-measured' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini', 'local'] })
    expect(result.value).toBe('50.0%')
    expect(result.progress).toBe(50)
    expect(result.delta).toBe('1 of 2 queries cited')
    expect(result.description).toContain('1 more query has only answers without sources')
  })

  it('reads "Not measured" with no progress when no answer carries sources', () => {
    const snapshots = [
      snap({ queryId: 'q1', provider: 'local', citationState: 'not-measured' }),
      snap({ queryId: 'q2', provider: 'local', citationState: 'not-measured' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['local'] })
    expect(result.value).toBe('Not measured')
    expect(result.tone).toBe('neutral')
    expect(result.progress).toBeUndefined()
    expect(result.delta).toBe('2 queries without sources')
  })

  it('treats a query as cited when ANY provider snapshot is cited', () => {
    const snapshots = [
      snap({ queryId: 'q1', provider: 'gemini', citationState: 'not-cited' }),
      snap({ queryId: 'q1', provider: 'openai', citationState: 'cited' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini', 'openai'] })
    expect(result.value).toBe('100%')
    expect(result.progress).toBe(100)
  })

  it('never shows an edge a whole percent used to invent, and tones by the unrounded share', () => {
    const cited = (count: number, total: number) => Array.from({ length: total }, (_, i) =>
      snap({ queryId: `q${i}`, citationState: i < count ? 'cited' : 'not-cited' }))
    const low = buildVisibilityScore(cited(1, 250), { configuredApiProviders: ['gemini'] })
    expect([low.value, low.progress, low.tone]).toEqual(['0.4%', 0.4, 'negative'])
    const high = buildVisibilityScore(cited(249, 250), { configuredApiProviders: ['gemini'] })
    expect([high.value, high.progress, high.tone]).toEqual(['99.6%', 99.6, 'positive'])
    // 99 of 250 is 39.6%: negative, where a whole percent read 40 and caution.
    const nearBand = buildVisibilityScore(cited(99, 250), { configuredApiProviders: ['gemini'] })
    expect([nearBand.value, nearBand.progress, nearBand.tone]).toEqual(['39.6%', 39.6, 'negative'])
  })

  it('applies scoreTone: positive when score >= 70', () => {
    const snapshots = [
      snap({ queryId: 'q1' }),
      snap({ queryId: 'q2' }),
      snap({ queryId: 'q3' }),
      snap({ queryId: 'q4' }),
      snap({ queryId: 'q5' }),
      snap({ queryId: 'q6' }),
      snap({ queryId: 'q7' }),
      snap({ queryId: 'q8', citationState: 'not-cited' }),
      snap({ queryId: 'q9', citationState: 'not-cited' }),
      snap({ queryId: 'q10', citationState: 'not-cited' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.tone).toBe('positive')
  })

  it('applies scoreTone: caution when score in [40, 70)', () => {
    const snapshots = [
      snap({ queryId: 'q1' }),
      snap({ queryId: 'q2' }),
      snap({ queryId: 'q3', citationState: 'not-cited' }),
      snap({ queryId: 'q4', citationState: 'not-cited' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.tone).toBe('caution')
  })

  it('applies scoreTone: negative when score < 40', () => {
    const snapshots = [
      snap({ queryId: 'q1' }),
      snap({ queryId: 'q2', citationState: 'not-cited' }),
      snap({ queryId: 'q3', citationState: 'not-cited' }),
      snap({ queryId: 'q4', citationState: 'not-cited' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.tone).toBe('negative')
  })

  it('overrides tone to caution and sets providerCoverage when only some providers ran', () => {
    const snapshots = [
      snap({ provider: 'gemini', citationState: 'cited' }),
    ]
    const result = buildVisibilityScore(snapshots, {
      configuredApiProviders: ['gemini', 'openai', 'claude'],
    })
    expect(result.tone).toBe('caution')
    expect(result.providerCoverage).toBe('1 of 3 engines')
  })

  it('does not flag partial coverage when only one provider is configured', () => {
    const snapshots = [snap({ provider: 'gemini', citationState: 'cited' })]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.providerCoverage).toBeUndefined()
    expect(result.tone).toBe('positive')
  })

  it('does not flag partial coverage when all configured providers ran', () => {
    const snapshots = [
      snap({ queryId: 'q1', provider: 'gemini', citationState: 'cited' }),
      snap({ queryId: 'q1', provider: 'openai', citationState: 'cited' }),
    ]
    const result = buildVisibilityScore(snapshots, {
      configuredApiProviders: ['gemini', 'openai'],
    })
    expect(result.providerCoverage).toBeUndefined()
  })

  it('excludes queries whose answers were all written with no web search (#1161)', () => {
    const snapshots = [
      snap({ queryId: 'q1', citationState: 'cited', retrievalStatus: 'used' }),
      snap({ queryId: 'q2', citationState: 'not-cited', retrievalStatus: 'used' }),
      snap({ queryId: 'q3', citationState: 'not-cited', retrievalStatus: 'not-used' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    // 1 of 2 searched queries cited — the unsearched query is not a miss.
    expect(result.value).toBe('50.0%')
    expect(result.progress).toBe(50)
    expect(result.delta).toBe('1 of 2 queries cited')
    expect(result.excludedNoRetrieval).toBe(1)
  })

  it('keeps a query cited when one searched snapshot cites it and another did not search', () => {
    const snapshots = [
      snap({ queryId: 'q1', provider: 'gemini', citationState: 'not-cited', retrievalStatus: 'not-used' }),
      snap({ queryId: 'q1', provider: 'openai', citationState: 'cited', retrievalStatus: 'used' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini', 'openai'] })
    expect(result.value).toBe('100%')
    expect(result.excludedNoRetrieval).toBeUndefined()
  })

  it('keeps legacy rows with no recorded retrieval status in the denominator', () => {
    const snapshots = [
      snap({ queryId: 'q1', citationState: 'cited', retrievalStatus: null }),
      snap({ queryId: 'q2', citationState: 'not-cited', retrievalStatus: 'not-used' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.value).toBe('100%')
    expect(result.delta).toBe('1 of 1 queries cited')
    expect(result.excludedNoRetrieval).toBe(1)
  })

  it('reads "No data" rather than a false 0% when every answer went unsearched', () => {
    const snapshots = [
      snap({ queryId: 'q1', citationState: 'not-cited', retrievalStatus: 'not-used' }),
      snap({ queryId: 'q2', citationState: 'not-cited', retrievalStatus: 'not-used' }),
    ]
    const result = buildVisibilityScore(snapshots, { configuredApiProviders: ['gemini'] })
    expect(result.value).toBe('No data')
    expect(result.delta).toBe('No searched answers to score')
    expect(result.tone).toBe('neutral')
    expect(result.progress).toBeUndefined()
    expect(result.excludedNoRetrieval).toBe(2)
  })
})

import { describe, it, expect } from 'vitest'
import { detectCompetitorGains, detectCompetitorLosses } from '../src/competitor-changes.js'
import type { RunData } from '../src/types.js'

function makeRun(runId: string, snapshots: RunData['snapshots']): RunData {
  return { runId, projectId: 'p1', completedAt: '2026-04-01T00:00:00Z', snapshots }
}

describe('detectCompetitorGains', () => {
  it('returns empty when no competitors are tracked', () => {
    const prev = makeRun('r1', [{ query: 'k1', provider: 'gemini', cited: false }])
    const curr = makeRun('r2', [{ query: 'k1', provider: 'gemini', cited: false, citedCompetitorDomains: ['rival.com'] }])
    expect(detectCompetitorGains(curr, prev, { trackedCompetitors: [] })).toEqual([])
  })

  it('detects every tracked competitor on a snapshot — not just the first array entry', () => {
    const prev = makeRun('r1', [
      { query: 'k1', provider: 'gemini', cited: false, citedCompetitorDomains: ['prior.com'] },
    ])
    const curr = makeRun('r2', [
      { query: 'k1', provider: 'gemini', cited: false, citedCompetitorDomains: ['prior.com', 'rival-a.com', 'untracked.com', 'rival-b.com'] },
    ])

    const result = detectCompetitorGains(curr, prev, { trackedCompetitors: ['prior.com', 'rival-a.com', 'rival-b.com'] })
    expect(result).toEqual(expect.arrayContaining([
      { query: 'k1', competitorDomain: 'rival-a.com' },
      { query: 'k1', competitorDomain: 'rival-b.com' },
    ]))
    expect(result).toHaveLength(2)
  })
})

describe('detectCompetitorLosses', () => {
  it('detects loss for any tracked competitor in the array — not just the first entry', () => {
    const prev = makeRun('r1', [
      { query: 'k1', provider: 'gemini', cited: false, citedCompetitorDomains: ['rival-a.com', 'rival-b.com'] },
    ])
    // rival-a is still present, rival-b dropped
    const curr = makeRun('r2', [
      { query: 'k1', provider: 'gemini', cited: false, citedCompetitorDomains: ['rival-a.com'] },
    ])

    const result = detectCompetitorLosses(curr, prev, { trackedCompetitors: ['rival-a.com', 'rival-b.com'] })
    expect(result).toEqual([{ query: 'k1', competitorDomain: 'rival-b.com' }])
  })
})

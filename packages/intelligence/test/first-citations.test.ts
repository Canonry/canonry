import { describe, it, expect } from 'vitest'
import { detectFirstCitations } from '../src/first-citations.js'
import type { RunData } from '../src/types.js'

function makeRun(runId: string, snapshots: RunData['snapshots']): RunData {
  return { runId, projectId: 'p1', completedAt: '2026-04-01T00:00:00Z', snapshots }
}

describe('detectFirstCitations', () => {
  it('reports each newly citing provider once for a previously uncited query', () => {
    const prev = makeRun('r1', [
      { query: 'k1', provider: 'gemini', cited: false },
      { query: 'k1', provider: 'claude', cited: false },
      { query: 'k1', provider: 'openai', cited: false },
    ])
    const curr = makeRun('r2', [
      { query: 'k1', provider: 'gemini', cited: true, citationUrl: 'https://a.com' },
      { query: 'k1', provider: 'openai', cited: false },
      { query: 'k1', provider: 'claude', cited: true },
      { query: 'k1', provider: 'claude', cited: true },
    ])

    const result = detectFirstCitations(curr, prev)
    expect(result).toEqual([
      { query: 'k1', provider: 'gemini', citationUrl: 'https://a.com', runId: 'r2' },
      { query: 'k1', provider: 'claude', runId: 'r2' },
    ])
  })

  it('does NOT flag a query that already had a cited provider in the previous run', () => {
    const prev = makeRun('r1', [
      { query: 'k1', provider: 'gemini', cited: true },
    ])
    const curr = makeRun('r2', [
      { query: 'k1', provider: 'gemini', cited: true },
      { query: 'k1', provider: 'openai', cited: true },
    ])

    expect(detectFirstCitations(curr, prev)).toEqual([])
  })
})

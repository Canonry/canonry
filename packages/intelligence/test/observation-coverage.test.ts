import { detectFirstCitations, detectGains, detectProviderPickups, detectRegressions } from '../src/citation-changes.js'
import { describe, expect, it } from 'vitest'
import { detectCompetitorGains, detectCompetitorLosses } from '../src/competitor-changes.js'
import { detectPersistentGaps } from '../src/persistent-gaps.js'
import type { PersistentGap, RunData, Snapshot } from '../src/types.js'

function run(runId: string, snapshots: Snapshot[] = []): RunData {
  return { runId, projectId: 'p', completedAt: '2026-01-01T00:00:00Z', snapshots }
}

// A failed call writes no row. A sourceless engine writes a row with cited=null.
// Neither is a measured miss. Enumerate both to keep those failure modes distinct.
const outcomes = ['missing', null, false, true] as const
type Outcome = typeof outcomes[number]

function histories(length: number): Outcome[][] {
  let rows: Outcome[][] = [[]]
  for (let i = 0; i < length; i++) {
    rows = rows.flatMap(row => outcomes.map(next => [...row, next]))
  }
  return rows
}

describe('citation transitions require measured evidence', () => {
  it('reports a first citation once per provider even when a query has duplicate answers', () => {
    const query = 'roof coating'
    const route = { query, provider: 'openrouter:openai/gpt-5:gemini' }
    const sibling = { query: query + ':openrouter:openai/gpt-5', provider: 'gemini' }
    const previous = run('r1', [
      { ...route, cited: false }, { ...sibling, cited: false }, { query, provider: 'claude', cited: false },
    ])
    const current = run('r2', [
      { ...route, cited: true, citationUrl: 'https://example.com/roof' },
      { ...sibling, cited: true },
      { query, provider: 'claude', cited: true },
      { query, provider: 'claude', cited: true },
    ])
    const expected = [
      { ...route, citationUrl: 'https://example.com/roof', runId: 'r2' },
      { ...sibling, runId: 'r2' },
      { query, provider: 'claude', runId: 'r2' },
    ]
    expect(detectFirstCitations(current, previous)).toEqual(expected)
    previous.snapshots.push({ query, provider: 'openai', cited: true }, { query: sibling.query, provider: 'openai', cited: true })
    expect(detectProviderPickups(current, previous)).toEqual(expected)
  })

  it('keeps a literal location label distinct from missing or null locations in JSON keys', () => {
    const pair = { query: 'roofers', provider: 'gemini' }
    const miss = run('r1', [{ ...pair, cited: false, location: null }])
    const hit = run('r2', [{ ...pair, cited: true, location: '__none__', citedCompetitorDomains: ['rival.com'] }])
    const tracked = { trackedCompetitors: ['rival.com'] }
    expect(detectGains(hit, miss)).toEqual([])
    expect(detectCompetitorGains(hit, miss, tracked)).toEqual([])
    delete hit.snapshots[0]!.location
    expect(detectGains(hit, miss)).toEqual([{ ...pair, runId: 'r2' }])
    expect(detectRegressions(miss, hit)).toEqual([{ ...pair, previousRunId: 'r2', currentRunId: 'r1' }])
    expect(detectCompetitorGains(hit, miss, tracked)).toEqual([{ query: pair.query, competitorDomain: 'rival.com' }])
  })

  it('publishes each cross-market change once and never turns a market switch into a gain and a loss', () => {
    const competitorDomain = 'rival.com'
    const tracked = { trackedCompetitors: [competitorDomain] }
    const pair = { query: 'roof coating', provider: 'gemini' }
    const market = (location: string, cited: boolean) => ({ ...pair, location, cited, citedCompetitorDomains: cited ? [competitorDomain] : [] })
    const previous = run('r1', [market('Mesa', false), market('Tempe', false)])
    const current = run('r2', [market('Mesa', true), market('Tempe', true)])
    const earned = [{ ...pair, runId: 'r2' }]
    expect.soft(detectCompetitorGains(current, previous, tracked)).toEqual([{ query: pair.query, competitorDomain }])
    expect.soft(detectGains(current, previous)).toEqual(earned)
    expect.soft(detectFirstCitations(current, previous)).toEqual(earned)
    previous.snapshots.push({ ...market('Mesa', true), provider: 'openai' })
    expect.soft(detectFirstCitations(current, previous)).toEqual([])
    expect.soft(detectProviderPickups(current, previous)).toEqual(earned)
    previous.snapshots = [market('Mesa', true), market('Tempe', false)]
    current.snapshots = [market('Mesa', false), market('Tempe', true)]
    expect.soft(detectGains(current, previous)).toEqual([])
    expect.soft(detectRegressions(current, previous)).toEqual([])
    expect.soft(detectCompetitorGains(current, previous, tracked)).toEqual([])
    expect.soft(detectCompetitorLosses(current, previous, tracked)).toEqual([])
  })

  it('tracks multiple rival sources on the same answer and excludes stable and untracked domains', () => {
    const pair = { query: 'roofers', provider: 'gemini', cited: false }
    const previous = run('r1', [{ ...pair, citedCompetitorDomains: ['prior.com', 'lost.com'] }])
    const current = run('r2', [
      { ...pair, citedCompetitorDomains: ['prior.com', 'rival-a.com', 'untracked.com', 'rival-b.com'] },
      { ...pair, provider: 'local', cited: null, citedCompetitorDomains: ['lost.com'] },
    ])
    const tracked = { trackedCompetitors: ['prior.com', 'rival-a.com', 'rival-b.com', 'lost.com'] }

    expect(detectCompetitorGains(current, previous, { trackedCompetitors: [] })).toEqual([])
    expect(detectCompetitorGains(current, previous, tracked)).toEqual([
      { query: 'roofers', competitorDomain: 'rival-a.com' },
      { query: 'roofers', competitorDomain: 'rival-b.com' },
    ])
    expect(detectCompetitorLosses(current, previous, tracked)).toEqual([{ query: 'roofers', competitorDomain: 'lost.com' }])
  })
})

describe('persistent gaps', () => {
  it('counts exactly the trailing measured misses in all five-sweep histories', () => {
    const runs = Array.from({ length: 5 }, (_, i) => run(`r${i}`))
    const gaps: PersistentGap[] = []
    for (const history of histories(runs.length)) {
      const query = `roof coating ${JSON.stringify(history)}`
      for (const [i, outcome] of history.entries()) {
        if (outcome === 'missing') continue
        const { snapshots } = runs[i]
        snapshots.push({ query, provider: 'local', cited: null })
        if (outcome !== null) snapshots.push({ query, provider: 'gemini', cited: false })
        if (outcome === true) snapshots.push({ query, provider: 'openai', cited: true })
      }

      const stop = history.slice().reverse().findIndex(outcome => outcome !== false)
      const streak = stop === -1 ? history.length : stop
      if (streak >= 3) gaps.push({ query, streak, threshold: 3 })
    }

    // Batching histories gives them different first-seen runs. Order is
    // covered separately, so compare the exact multiset of qualifying gaps.
    const byQuery = (a: PersistentGap, b: PersistentGap) => a.query.localeCompare(b.query)
    expect(detectPersistentGaps(runs).sort(byQuery)).toEqual(gaps.sort(byQuery))
    expect(detectPersistentGaps(runs, 4).sort(byQuery)).toEqual(gaps.filter(g => g.streak >= 4).map(g => ({ ...g, threshold: 4 })))
  })

  it('requires three sweeps by default and honors an explicit two-sweep threshold', () => {
    const miss = { query: 'roof coating', provider: 'gemini', cited: false }
    const runs = [run('r1', [miss]), run('r2', [miss])]
    expect(detectPersistentGaps(runs)).toEqual([])
    expect(detectPersistentGaps(runs, 2)).toEqual([{ query: 'roof coating', streak: 2, threshold: 2 }])
  })

  it('counts each sweep once and reports only current streaks in first-seen order', () => {
    const first = 'credit unions in Jersey City'
    const second = 'mortgage brokers in Hoboken'
    const retired = 'retirement planning in Newark'
    const miss = (query: string) => ({ query, provider: 'gemini', cited: false })
    const runs = [
      run('r1', [{ query: first, provider: 'local', cited: null }, miss(second), miss(retired)]),
      run('r2', [miss(second), miss(retired), { query: first, provider: 'openai', cited: true }, miss(first)]),
      run('r3', [miss(second), miss(first), miss(retired)]),
      run('r4', [miss(first), { query: first, provider: 'openai', cited: false }, miss(retired)]),
      run('r5', [miss(second), miss(first)]),
    ]

    expect(detectPersistentGaps(runs, 1)).toEqual([
      { query: first, streak: 3, threshold: 1 },
      { query: second, streak: 1, threshold: 1 },
    ])
  })
})

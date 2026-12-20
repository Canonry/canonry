import { detectFirstCitations, detectGains, detectProviderPickups, detectRegressions } from '../src/citation-changes.js'
import { describe, expect, it } from 'vitest'
import { detectCompetitorGains, detectCompetitorLosses } from '../src/competitor-changes.js'
import { observedKeys } from '../src/observation-coverage.js'
import { detectPersistentGaps } from '../src/persistent-gaps.js'
import type { CompetitorChange, FirstCitation, Gain, PersistentGap, ProviderPickup, Regression, RunData, Snapshot } from '../src/types.js'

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

// Put all 4^4 histories in one pair of sweeps. The query identifies the failing
// history and a measured sibling query must never plug a hole in this one.
function* transitions() {
  const sweeps = histories(2)
  for (const before of sweeps) {
    for (const after of sweeps) {
      const query = `roof repair ${JSON.stringify(before)} → ${JSON.stringify(after)}`
      // Keep the Local-only baseline and Local beside a measured provider.
      const providers = [before[0] === null && after[0] === null ? 'local' : 'gemini', 'openai']
      yield { query, providers, before, after }
    }
  }
}

// A single provider can establish presence. Absence needs at least one
// measurement and no positive evidence from any provider.
function queryStatus(sweep: Outcome[]): boolean | null {
  if (sweep.includes(true)) return true
  return sweep.includes(false) ? false : null
}

describe('citation transitions require measured evidence', () => {
  it('distinguishes pair gains and losses, query first citations and additional providers across all two-provider histories', () => {
    const previous = run('r1')
    const current = run('r2')
    const observed = new Set<string>()
    const gains: Gain[] = []
    const losses: Regression[] = []
    const first: FirstCitation[] = []
    const pickups: ProviderPickup[] = []

    for (const { query, providers, before, after } of transitions()) {
      const baseline = queryStatus(before)
      if (baseline !== null) observed.add(query)

      for (const [i, provider] of providers.entries()) {
        const was = before[i]
        const now = after[i]
        const page = encodeURIComponent(query)
        const previousCitationUrl = was === true && i === 0 ? `https://example.com/archive/${page}` : undefined
        const citationUrl = now === true && i === 0 ? `https://example.com/current/${page}` : undefined
        const snippet = citationUrl ? `Guide to ${query}` : undefined
        if (was !== 'missing') previous.snapshots.push({ query, provider, cited: was, citationUrl: previousCitationUrl })
        if (now !== 'missing') current.snapshots.push({ query, provider, cited: now, citationUrl, snippet })

        if (was === true && now === false) {
          losses.push({ query, provider, previousCitationUrl, previousRunId: 'r1', currentRunId: 'r2' })
        }
        if (now !== true) continue
        const citation = { query, provider, citationUrl, runId: 'r2' }
        if (baseline === false) first.push(citation)
        if (was === false) {
          gains.push({ ...citation, snippet })
          if (baseline === true) pickups.push(citation)
        }
      }
    }

    expect(observedKeys(previous, s => s.query)).toEqual(observed)
    expect(detectGains(current, previous)).toEqual(gains)
    expect(detectRegressions(current, previous)).toEqual(losses)
    expect(detectFirstCitations(current, previous)).toEqual(first)
    expect(detectProviderPickups(current, previous)).toEqual(pickups)
  })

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

  it('requires matching run and snapshot locations for both gains and losses', () => {
    const locations = [
      { label: undefined, timeline: 0 }, { label: null, timeline: 0 },
      { label: 'florida', timeline: 1 }, { label: '__none__', timeline: 2 },
    ]
    for (const a of locations) {
      for (const b of locations) {
        for (const scope of ['run', 'snapshot', 'both']) {
          const pair = { query: 'roofers', provider: 'gemini' }
          const miss = run('r1', [{ ...pair, cited: false, location: scope === 'run' ? undefined : a.label }])
          const hit = run('r2', [{ ...pair, cited: true, location: scope === 'run' ? undefined : b.label }])
          if (scope !== 'snapshot') {
            miss.location = a.label
            hit.location = b.label
          }
          const label = `${scope}: ${a.label} → ${b.label}`
          const same = a.timeline === b.timeline
          expect(detectGains(hit, miss), label).toEqual(same ? [{ ...pair, runId: 'r2' }] : [])
          expect(detectRegressions(miss, hit), label).toEqual(same ? [{ ...pair, previousRunId: 'r2', currentRunId: 'r1' }] : [])
          expect(detectFirstCitations(hit, miss), label).toEqual(same ? [{ ...pair, runId: 'r2' }] : [])
          miss.snapshots.push({ ...miss.snapshots[0]!, provider: 'openai', cited: true })
          expect(detectProviderPickups(hit, miss), label).toEqual(same ? [{ ...pair, runId: 'r2' }] : [])
          const competitorDomain = 'rival.com'
          hit.snapshots[0]!.citedCompetitorDomains = [competitorDomain]
          const tracked = { trackedCompetitors: [competitorDomain] }
          expect(detectCompetitorGains(hit, miss, tracked), label).toEqual(same ? [{ query: pair.query, competitorDomain }] : [])
        }
      }
    }
  })

  it('counts a tracked rival once per query across all two-provider histories, regardless of which provider cited it', () => {
    const previous = run('r1')
    const current = run('r2')
    const gains: CompetitorChange[] = []
    const losses: CompetitorChange[] = []
    const competitorDomain = 'rival.com'
    const tracked = { trackedCompetitors: [competitorDomain] }

    for (const { query, providers, before, after } of transitions()) {
      for (const [sweep, evidence] of [[previous, before], [current, after]] as const) {
        for (const [i, provider] of providers.entries()) {
          const rival = evidence[i]
          if (rival === 'missing') continue
          sweep.snapshots.push({
            query, provider,
            cited: rival === null ? null : provider === 'openai',
            citedCompetitorDomains: rival === true ? [competitorDomain] : [],
          })
        }
      }

      const was = queryStatus(before)
      const now = queryStatus(after)
      if (was === false && now === true) gains.push({ query, competitorDomain })
      if (was === true && now === false) losses.push({ query, competitorDomain })
    }
    expect(detectCompetitorGains(current, previous, tracked)).toEqual(gains)
    expect(detectCompetitorLosses(current, previous, tracked)).toEqual(losses)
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

  it('reports no losses when the entire current sweep failed', () => {
    const previous = run('r1', [{ query: 'roofers', provider: 'gemini', cited: true, citedCompetitorDomains: ['rival.com'] }])
    const current = run('r2')
    expect(observedKeys(current, s => s.query)).toEqual(new Set())
    expect(detectRegressions(current, previous)).toEqual([])
    expect(detectCompetitorLosses(current, previous, { trackedCompetitors: ['rival.com'] })).toEqual([])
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

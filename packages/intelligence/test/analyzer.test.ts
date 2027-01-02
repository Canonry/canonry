import { describe, it, expect } from 'vitest'
import { analyzeRuns } from '../src/analyzer.js'
import type { RunData } from '../src/types.js'

function makeRun(overrides: Partial<RunData> & Pick<RunData, 'snapshots'>): RunData {
  return {
    runId: 'run_default',
    projectId: 'proj_1',
    completedAt: '2026-04-01T00:00:00Z',
    ...overrides,
  }
}

describe('analyzeRuns', () => {
  it('detects regressions, gains, and health in a single pass', () => {
    const prev = makeRun({
      runId: 'run_001',
      snapshots: [
        { query: 'k1', provider: 'chatgpt', cited: true, citationUrl: 'https://a.com/1' },
        { query: 'k2', provider: 'chatgpt', cited: false },
        { query: 'k2', provider: 'gemini', cited: true, citationUrl: 'https://a.com/2' },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      snapshots: [
        { query: 'k1', provider: 'chatgpt', cited: false },            // regression
        { query: 'k2', provider: 'chatgpt', cited: true }, // gain
        { query: 'k2', provider: 'gemini', cited: true },  // stable
      ],
    })

    const result = analyzeRuns(curr, prev)

    expect(result.regressions).toHaveLength(1)
    expect(result.regressions[0].query).toBe('k1')
    expect(result.regressions[0].provider).toBe('chatgpt')

    expect(result.gains).toHaveLength(1)
    expect(result.gains[0].query).toBe('k2')
    expect(result.gains[0].provider).toBe('chatgpt')

    expect(result.health.overallCitedRate).toBeCloseTo(0.667, 2)
    expect(result.health.totalPairs).toBe(3)
    expect(result.health.citedPairs).toBe(2)
  })

  it('generates one insight per regression and per (gain, first-citation) for a previously-uncited query', () => {
    const prev = makeRun({
      runId: 'run_001',
      snapshots: [
        { query: 'k1', provider: 'chatgpt', cited: true },
        { query: 'k2', provider: 'chatgpt', cited: false },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      snapshots: [
        { query: 'k1', provider: 'chatgpt', cited: false }, // regression
        { query: 'k2', provider: 'chatgpt', cited: true },  // gain + first-citation (k2 had no cited provider before)
      ],
    })

    const result = analyzeRuns(curr, prev)
    // Additive: regression + gain + first-citation (gain stays for backward compat with consumers).
    expect(result.insights).toHaveLength(3)

    const types = result.insights.map(i => i.type)
    expect(types).toContain('regression')
    expect(types).toContain('gain')
    expect(types).toContain('first-citation')

    const regInsight = result.insights.find(i => i.type === 'regression')!
    expect(regInsight.severity).toBe('high')
    expect(regInsight.recommendation?.action).toBe('audit')

    const gainInsight = result.insights.find(i => i.type === 'gain')!
    expect(gainInsight.severity).toBe('low')
    expect(gainInsight.recommendation?.action).toBe('monitor')
  })

  it('keeps regression causes separate by query and provider and prefers the first tracked rival across locations', () => {
    const query = 'roof repair phoenix'
    const other = query + ':openrouter:openai/gpt-5'
    const prev = makeRun({
      runId: 'run_001',
      snapshots: [
        { query, provider: 'openrouter:openai/gpt-5:chatgpt', cited: true, location: 'Phoenix' },
        { query, provider: 'gemini', cited: true },
        { query: other, provider: 'chatgpt', cited: true },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      snapshots: [
        { query, provider: 'openrouter:openai/gpt-5:chatgpt', cited: false, location: 'Phoenix', citedDomains: ['phoenix.gov'] },
        { query, provider: 'gemini', cited: false, citedDomains: ['angi.com'] },
        { query: other, provider: 'chatgpt', cited: false },
        { query, provider: 'openrouter:openai/gpt-5:chatgpt', cited: false, location: 'Tempe', citedCompetitorDomains: ['rival.com'] },
        { query, provider: 'openrouter:openai/gpt-5:chatgpt', cited: false, location: 'Mesa', citedCompetitorDomains: ['second.com'] },
      ],
    })

    const result = analyzeRuns(curr, prev)
    expect(result.regressions).toHaveLength(3)
    expect(result.gains).toEqual([])
    expect(result.health.overallCitedRate).toBe(0)
    expect(result.insights.map(i => i.type)).toEqual(['regression', 'regression', 'regression'])
    expect(result.insights.map(i => i.cause)).toMatchObject([
      { cause: 'competitor_gain', competitorDomain: 'rival.com' },
      { cause: 'third_party_displacement', details: expect.stringContaining('angi.com') },
      { cause: 'unknown' },
    ])
  })

  it('returns no regressions or gains when runs are identical', () => {
    const run = makeRun({
      snapshots: [
        { query: 'k1', provider: 'chatgpt', cited: true },
        { query: 'k2', provider: 'gemini', cited: false },
      ],
    })

    const result = analyzeRuns(run, run)
    expect(result.regressions).toEqual([])
    expect(result.gains).toEqual([])
    expect(result.insights).toEqual([])
    expect(result.health.overallCitedRate).toBe(0.5)
    expect(result.trend).toBeUndefined()
  })

  it('computes trend when history is provided', () => {
    const run1 = makeRun({
      runId: 'run_001',
      snapshots: [{ query: 'k1', provider: 'chatgpt', cited: false }],
    })
    const run2 = makeRun({
      runId: 'run_002',
      snapshots: [{ query: 'k1', provider: 'chatgpt', cited: true }],
    })

    const result = analyzeRuns(run2, run1, { history: [run1, run2] })
    expect(result.trend).toBeDefined()
    expect(result.trend!.previous).toBe(0)
    expect(result.trend!.current).toBe(1.0)
    expect(result.trend!.delta).toBe(1.0)
  })

  it('emits first-citation, provider-pickup, persistent-gap, and competitor signals when configured', () => {
    const r1 = makeRun({
      runId: 'r1',
      snapshots: [
        { query: 'k1', provider: 'chatgpt', cited: false },
        { query: 'k1', provider: 'gemini', cited: false },
        { query: 'k2', provider: 'gemini', cited: true },
        // chatgpt is ASKED about k2 and declines, and k5 is measured with no
        // rival on it. A pickup and a competitor-gain are both claims that
        // something CHANGED, so each needs a measured "no" on the baseline
        // side — an absent row would mean the call errored.
        { query: 'k2', provider: 'chatgpt', cited: false },
        { query: 'k3', provider: 'chatgpt', cited: false, citedCompetitorDomains: ['rival.com'] },
        { query: 'k4', provider: 'chatgpt', cited: false },
        { query: 'k5', provider: 'chatgpt', cited: false },
      ],
    })
    const r2 = makeRun({ ...r1, runId: 'r2' })
    const r3 = makeRun({
      runId: 'r3',
      snapshots: [
        // k1: previously uncited, now cited on gemini → first-citation
        { query: 'k1', provider: 'chatgpt', cited: false },
        { query: 'k1', provider: 'gemini', cited: true, citationUrl: 'https://a.com/k1' },
        // k2: previously cited on gemini, chatgpt picks it up → provider-pickup
        { query: 'k2', provider: 'gemini', cited: true },
        { query: 'k2', provider: 'chatgpt', cited: true, citationUrl: 'https://a.com/k2' },
        // k3: rival.com no longer there → competitor-lost
        { query: 'k3', provider: 'chatgpt', cited: false },
        // k4: still uncited, 3 runs in a row → persistent-gap
        { query: 'k4', provider: 'chatgpt', cited: false },
        // k5: rival.com just appeared on this query → competitor-gained
        { query: 'k5', provider: 'chatgpt', cited: false, citedCompetitorDomains: ['rival.com'] },
      ],
    })

    const result = analyzeRuns(r3, r2, {
      trackedCompetitors: ['rival.com'],
      history: [r1, r2, r3],
    })

    expect(result.gains.map(g => `${g.query}:${g.provider}`)).toEqual(['k1:gemini', 'k2:chatgpt'])
    expect(result.firstCitations.map(f => `${f.query}:${f.provider}`)).toEqual(['k1:gemini'])
    expect(result.providerPickups.map(p => `${p.query}:${p.provider}`)).toEqual(['k2:chatgpt'])
    // k3, k4 and k5 are each uncited for 3 consecutive runs, so all three
    // qualify as persistent-gaps. (k5 joins them because the baselines now
    // measure it — which is what makes its competitor-gain claimable below.)
    expect(result.persistentGaps.map(g => g.query).sort()).toEqual(['k3', 'k4', 'k5'])
    expect(result.competitorGains.map(c => `${c.query}:${c.competitorDomain}`)).toEqual(['k5:rival.com'])
    expect(result.competitorLosses.map(c => `${c.query}:${c.competitorDomain}`)).toEqual(['k3:rival.com'])

    const types = result.insights.map(i => i.type)
    expect(types).toContain('first-citation')
    expect(types).toContain('provider-pickup')
    expect(types).toContain('persistent-gap')
    expect(types).toContain('competitor-gained')
    expect(types).toContain('competitor-lost')
  })

  it('looks past skipped searches to each pair\'s last searched answer and leaves them out of health', () => {
    const trackedCompetitors = ['rival.com']
    const market = { query: 'k1', location: 'Mesa' }
    const gemini = (cited: boolean, searchSkipped = false) => ({
      ...market, provider: 'gemini', cited, answerMentioned: cited, searchSkipped,
      citedCompetitorDomains: cited ? trackedCompetitors : [],
    })
    // OpenAI searches every sweep and never cites anyone.
    const openai = { ...market, provider: 'openai', cited: false }
    const changes = (history: RunData[]) => history.slice(1).map((run, i) => {
      const result = analyzeRuns(run, history[i]!, { trackedCompetitors, history: history.slice(0, i + 2) })
      return [result.regressions, result.gains, result.competitorLosses, result.competitorGains].map(list => list.length)
    })
    const sweeps = (first: boolean, last: boolean) => [gemini(first), gemini(false, true), gemini(false, true), gemini(last)]
      .map((answer, i) => makeRun({ runId: `r${i + 1}`, snapshots: [answer, openai] }))

    // [regressions, gains, competitor losses, competitor gains] per sweep.
    const none = [0, 0, 0, 0]
    const lost = sweeps(true, false)
    expect(changes(lost)).toEqual([none, none, [1, 0, 1, 0]])
    expect(analyzeRuns(lost[3]!, lost[2]!, { history: lost }).regressions[0]!.previousRunId).toBe('r1')
    expect(changes(sweeps(false, true))).toEqual([none, none, [0, 1, 0, 1]])
    expect(changes(sweeps(true, true))).toEqual([none, none, none])

    // OpenAI drops the rival while Gemini skips: Gemini may still cite it, so
    // the rival is lost once, when Gemini is measured without it.
    const both = sweeps(true, false)
    both[0]!.snapshots[1] = { ...openai, citedCompetitorDomains: trackedCompetitors }
    expect(changes(both).map(counts => counts[2])).toEqual([0, 0, 1])

    // One market lost while another skipped its search is not yet a lost pair.
    const mesa = gemini(true)
    const tempe = { ...gemini(true), location: 'Tempe' }
    const markets = [[mesa, tempe], [gemini(false), { ...tempe, cited: false, searchSkipped: true }], [gemini(false), { ...tempe, cited: false }]]
      .map((snapshots, i) => makeRun({ runId: `m${i + 1}`, snapshots }))
    expect(changes(markets).map(counts => counts[0])).toEqual([0, 1])

    // A missing row ends the look-back: after an outage the loss a sibling
    // market or provider already reported is not reported again.
    const outage = [[mesa, tempe], [gemini(false)], [gemini(false), { ...tempe, cited: false }]]
      .map((snapshots, i) => makeRun({ runId: `o${i + 1}`, snapshots }))
    expect(changes(outage).map(counts => counts[0])).toEqual([1, 0])
    const rivalOutage = [[gemini(true), both[0]!.snapshots[1]!], [gemini(true)], [gemini(false)], [gemini(false), openai]]
      .map((snapshots, i) => makeRun({ runId: `p${i + 1}`, snapshots }))
    expect(changes(rivalOutage).map(counts => counts[2])).toEqual([0, 1, 0])
    // So does an outage before a skipped search: only the outage itself drops
    // the rival, and the later miss has no baseline.
    const gap = [[gemini(true)], [openai], [gemini(false, true)], [gemini(false)]]
      .map((snapshots, i) => makeRun({ runId: `g${i + 1}`, snapshots }))
    expect(changes(gap)).toEqual([[0, 0, 1, 0], none, none])

    const health = analyzeRuns(makeRun({ runId: 'h2', snapshots: [gemini(true), { ...openai, searchSkipped: true }] }), lost[0]!).health
    expect(health).toMatchObject({
      overallCitedRate: 1, overallMentionRate: 1, totalPairs: 2, excludedNoRetrievalPairs: 1, citationNotMeasuredPairs: 0,
      providerBreakdown: { openai: { citedRate: null, mentionRate: null, total: 1, excludedNoRetrieval: 1 } },
    })
  })

  it('skips persistent-gap detection when history shorter than threshold', () => {
    const r1 = makeRun({ runId: 'r1', snapshots: [{ query: 'k1', provider: 'chatgpt', cited: false }] })
    const r2 = makeRun({ runId: 'r2', snapshots: [{ query: 'k1', provider: 'chatgpt', cited: false }] })

    const result = analyzeRuns(r2, r1, { history: [r1, r2] })
    expect(result.persistentGaps).toEqual([])
  })

  it('skips competitor signals when no competitors are tracked', () => {
    const r1 = makeRun({ runId: 'r1', snapshots: [{ query: 'k1', provider: 'chatgpt', cited: false, citedCompetitorDomains: ['rival.com'] }] })
    const r2 = makeRun({ runId: 'r2', snapshots: [{ query: 'k1', provider: 'chatgpt', cited: false }] })

    const result = analyzeRuns(r2, r1, { history: [r1, r2] })
    expect(result.competitorGains).toEqual([])
    expect(result.competitorLosses).toEqual([])
  })

  it('handles empty snapshot runs gracefully', () => {
    const empty = makeRun({ snapshots: [] })
    const result = analyzeRuns(empty, empty)

    expect(result.regressions).toEqual([])
    expect(result.gains).toEqual([])
    expect(result.health.overallCitedRate).toBe(0)
    expect(result.health.totalPairs).toBe(0)
    expect(result.insights).toEqual([])
  })
})

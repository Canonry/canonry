import { describe, expect, it } from 'vitest'
import type { CitationState } from '@canonry/canonry-contracts'
import {
  buildRunHistory,
  DEFAULT_RUN_HISTORY_LIMIT,
  type RunHistoryRun,
  type RunHistorySnapshot,
} from '../src/run-history.js'

function run(id: string, createdAt: string, status: string = 'completed'): RunHistoryRun {
  return { id, createdAt, status }
}

function snap(
  _runId: string,
  queryId: string,
  citationState: CitationState = 'cited',
  answerMentioned: boolean = false,
  retrievalStatus?: RunHistorySnapshot['retrievalStatus'],
): RunHistorySnapshot {
  return { queryId, citationState, answerMentioned, retrievalStatus }
}

describe('buildRunHistory', () => {
  it('returns empty array for empty runs', () => {
    expect(buildRunHistory([], new Map())).toEqual([])
  })

  it('returns one point per run with the correct fields', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([['r1', [snap('r1', 'q1', 'cited', true)]]])
    const result = buildRunHistory(runs, snapshots)
    expect(result).toEqual([
      {
        runId: 'r1',
        createdAt: '2026-01-01T00:00:00Z',
        citedCount: 1,
        totalCount: 1,
        citationNotMeasuredCount: 0,
        citationRate: 100,
        mentionedCount: 1,
        mentionRate: 100,
        status: 'completed',
      },
    ])
  })

  // An engine that returns no sources answers queries but measures no citation.
  it('rates citation over queries with a checked answer and mention over every query (mixed engines)', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([['r1', [
      // q1: Gemini cites, Local mentions. q2: Gemini does not cite. q3: only Local answered. q4: its engine skipped search.
      snap('r1', 'q1', 'cited', false),
      snap('r1', 'q1', 'not-measured', true),
      snap('r1', 'q2', 'not-cited', false),
      snap('r1', 'q3', 'not-measured', true),
      snap('r1', 'q4', 'not-cited', false, 'not-used'),
    ]]])
    const [point] = buildRunHistory(runs, snapshots)
    expect(point).toMatchObject({
      citedCount: 1,
      totalCount: 4,
      citedTotalCount: 2,
      excludedNoRetrieval: 1,
      citationNotMeasuredCount: 1,
      citationRate: 50,
      mentionedCount: 2,
      mentionRate: 50,
    })
  })

  it('has a null citation rate for a run whose answers carry no sources, never 0', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([['r1', [snap('r1', 'q1', 'not-measured', true), snap('r1', 'q2', 'not-measured', false)]]])
    const [point] = buildRunHistory(runs, snapshots)
    expect(point).toMatchObject({ citedCount: 0, totalCount: 2, citationNotMeasuredCount: 2, citationRate: null, mentionRate: 50 })
  })

  it('orders points chronologically (oldest first)', () => {
    const runs = [
      run('r3', '2026-03-01T00:00:00Z'),
      run('r1', '2026-01-01T00:00:00Z'),
      run('r2', '2026-02-01T00:00:00Z'),
    ]
    const result = buildRunHistory(runs, new Map())
    expect(result.map(p => p.runId)).toEqual(['r1', 'r2', 'r3'])
  })

  it('caps at the provided limit (taking most recent first)', () => {
    const runs: RunHistoryRun[] = Array.from({ length: 20 }, (_, i) =>
      run(`r${i}`, `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`),
    )
    const result = buildRunHistory(runs, new Map(), 5)
    expect(result).toHaveLength(5)
    // The 5 most recent: r15, r16, r17, r18, r19 — sorted ascending
    expect(result.map(p => p.runId)).toEqual(['r15', 'r16', 'r17', 'r18', 'r19'])
  })

  it('defaults to DEFAULT_RUN_HISTORY_LIMIT', () => {
    expect(DEFAULT_RUN_HISTORY_LIMIT).toBe(12)
    const runs: RunHistoryRun[] = Array.from({ length: 20 }, (_, i) =>
      run(`r${i}`, `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`),
    )
    const result = buildRunHistory(runs, new Map())
    expect(result).toHaveLength(12)
  })

  it('treats a query as cited when ANY snapshot for that query is cited', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'not-cited'),
        snap('r1', 'q1', 'cited'),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]?.citedCount).toBe(1)
    expect(result[0]?.citationRate).toBe(100)
  })

  it('treats a query as mentioned when ANY snapshot has answerMentioned, independent of cited', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'not-cited', true),
        snap('r1', 'q1', 'cited', false),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]?.mentionedCount).toBe(1)
    expect(result[0]?.mentionRate).toBe(100)
    expect(result[0]?.citedCount).toBe(1)
    expect(result[0]?.citationRate).toBe(100)
  })

  it('computes mention and cited rates independently across queries', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    // q1: cited but not mentioned. q2: mentioned but not cited. q3: cited but
    // not mentioned. This drives the two signals to DIFFERENT values (cited
    // 2/3, mentioned 1/3) so a regression that read mentioned off the cited
    // map (or vice versa) can't hide behind a coincidentally-equal number.
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'cited', false),
        snap('r1', 'q2', 'not-cited', true),
        snap('r1', 'q3', 'cited', false),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    // Cited: q1, q3 → 2/3 = 66.666667%. Mentioned: q2 only → 1/3 = 33.333333%.
    expect(result[0]?.citedCount).toBe(2)
    expect(result[0]?.mentionedCount).toBe(1)
    expect(result[0]?.totalCount).toBe(3)
    expect(result[0]?.citationRate).toBe(66.666667)
    expect(result[0]?.mentionRate).toBe(33.333333)
  })

  it('returns a zero-rate point for runs with no snapshots', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const result = buildRunHistory(runs, new Map())
    expect(result[0]).toEqual({
      runId: 'r1',
      createdAt: '2026-01-01T00:00:00Z',
      citedCount: 0,
      totalCount: 0,
      citationNotMeasuredCount: 0,
      citationRate: 0,
      mentionedCount: 0,
      mentionRate: 0,
      status: 'completed',
    })
  })

  it('passes through the run status field', () => {
    const runs = [
      run('r1', '2026-01-01T00:00:00Z', 'completed'),
      run('r2', '2026-02-01T00:00:00Z', 'partial'),
      run('r3', '2026-03-01T00:00:00Z', 'failed'),
    ]
    const result = buildRunHistory(runs, new Map())
    expect(result.map(p => p.status)).toEqual(['completed', 'partial', 'failed'])
  })

  it('keeps the citation rate at wire precision, not a whole percent', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'cited'),
        snap('r1', 'q2', 'cited'),
        snap('r1', 'q3', 'not-cited'),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]?.citationRate).toBe(66.666667)
  })

  it('keeps the rates a whole percent used to flatten to 0 and 100', () => {
    // 1 of 250 queries cited is 0.4%; 249 of 250 mentioned is 99.6%.
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', Array.from({ length: 250 }, (_, i) => snap('r1', `q${i}`, i === 0 ? 'cited' : 'not-cited', i < 249))],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]).toMatchObject({ citedCount: 1, mentionedCount: 249, totalCount: 250, citationRate: 0.4, mentionRate: 99.6 })
  })

  it('excludes answers written with no web search from the citation rate only (#1161)', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'cited', false, 'used'),
        snap('r1', 'q2', 'not-cited', false, 'used'),
        // q3 was answered with no search but still named the brand: it
        // leaves the citation population while staying in the mention one.
        snap('r1', 'q3', 'not-cited', true, 'not-used'),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]).toMatchObject({
      citedCount: 1,
      totalCount: 3,
      citedTotalCount: 2,
      citationRate: 50,
      mentionedCount: 1,
      mentionRate: 33.333333,
      excludedNoRetrieval: 1,
    })
  })

  it('leaves the citation rate unmeasured for a run whose answers all went unsearched, with the count beside it', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'not-cited', true, 'not-used'),
        snap('r1', 'q2', 'not-cited', false, 'not-used'),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]).toMatchObject({
      citedCount: 0,
      totalCount: 2,
      citedTotalCount: 0,
      citationRate: null,
      mentionedCount: 1,
      mentionRate: 50,
      excludedNoRetrieval: 2,
    })
  })

  it('keeps legacy rows with no recorded retrieval status in the citation rate', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([
      ['r1', [
        snap('r1', 'q1', 'cited', false, null),
        snap('r1', 'q2', 'not-cited', false, 'not-used'),
      ]],
    ])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]).toMatchObject({
      citedCount: 1,
      totalCount: 2,
      citedTotalCount: 1,
      citationRate: 100,
      excludedNoRetrieval: 1,
    })
  })

  it('omits the cited denominator fields when nothing was excluded', () => {
    const runs = [run('r1', '2026-01-01T00:00:00Z')]
    const snapshots = new Map([['r1', [snap('r1', 'q1', 'cited', true)]]])
    const result = buildRunHistory(runs, snapshots)
    expect(result[0]).not.toHaveProperty('citedTotalCount')
    expect(result[0]).not.toHaveProperty('excludedNoRetrieval')
  })
})

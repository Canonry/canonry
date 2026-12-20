import { formatPercent } from '@canonry/canonry-contracts'
import fc from 'fast-check'
import { expect, it } from 'vitest'
import { computeHealth, computeHealthTrend } from '../src/health.js'
import type { RunData } from '../src/types.js'

function run(snapshots: RunData['snapshots'], runId = 'run_1'): RunData {
  return { runId, projectId: 'proj_1', completedAt: '2026-04-01T00:00:00Z', snapshots }
}

it('preserves the distinct citation and mention denominators across uneven engine coverage', () => {
  const providers = ['chatgpt', 'gemini', 'claude', 'perplexity']
  // Three disjoint groups per provider. One of each pair of answers names
  // the project, regardless of the sources that answer carried.
  const counts = fc.tuple(fc.nat(5), fc.nat(5), fc.nat(5))
  fc.assert(fc.property(fc.array(counts, { maxLength: providers.length }), groups => {
    const pairs = groups.flatMap(([hits, misses, skipped], i) =>
      Array.from({ length: hits + misses + skipped }, (_, j) => ({
        query: 'q' + j, provider: providers[i]!, cited: j < hits + misses ? j < hits : null,
        answerMentioned: j % 2 === 0 ? true : [false, null, undefined][Math.floor(j / 2) % 3],
      })))
    const totalPairs = pairs.length
    const citedPairs = groups.reduce((n, [hits]) => n + hits, 0)
    const citationNotMeasuredPairs = groups.reduce((n, [, , skipped]) => n + skipped, 0)
    const measured = totalPairs - citationNotMeasuredPairs
    const mentionedPairs = groups.reduce((n, [hits, misses, skipped]) => n + Math.ceil((hits + misses + skipped) / 2), 0)
    const providerBreakdown = Object.fromEntries(groups.flatMap(([cited, misses, citationNotMeasured], i) => {
      const total = cited + misses + citationNotMeasured
      const mentioned = Math.ceil(total / 2)
      return total ? [[providers[i]!, {
        total, cited, mentioned, citationNotMeasured,
        citedRate: cited + misses ? cited / (cited + misses) : null, mentionRate: mentioned / total,
      }]] : []
    }))
    expect(computeHealth(run(pairs))).toEqual({
      totalPairs, citedPairs, citationNotMeasuredPairs, mentionedPairs, providerBreakdown,
      overallMentionRate: totalPairs ? mentionedPairs / totalPairs : 0,
      overallCitedRate: measured ? citedPairs / measured : totalPairs ? null : 0,
    })
  }), {
    seed: 707, numRuns: 20,
    examples: [[[]], [[[0, 0, 2]]], [[[3, 0, 0]]], [[[0, 2, 0]]], [[[1, 1, 0], [2, 0, 0], [0, 1, 0], [0, 1, 0]]]],
  })
})

it('counts Local for mention only and excludes missing legacy flags from the mention numerator', () => {
  const health = computeHealth(run([
    { query: 'k1', provider: '__proto__', cited: true, answerMentioned: false },
    { query: 'k2', provider: '__proto__', cited: false, answerMentioned: true },
    { query: 'k3', provider: '__proto__', cited: false, answerMentioned: null },
    { query: 'k1', provider: 'local', cited: null, answerMentioned: true },
    { query: 'k2', provider: 'local', cited: null, answerMentioned: true },
    { query: 'k3', provider: 'local', cited: null },
  ]))
  expect(JSON.parse(JSON.stringify(health))).toEqual({
    citedPairs: 1, citationNotMeasuredPairs: 3, totalPairs: 6, mentionedPairs: 3,
    overallCitedRate: 1 / 3, overallMentionRate: 0.5,
    providerBreakdown: {
      local: { citedRate: null, mentionRate: 2 / 3, cited: 0, mentioned: 2, total: 3, citationNotMeasured: 3 },
      ['__proto__']: { citedRate: 1 / 3, mentionRate: 1 / 3, cited: 1, mentioned: 1, total: 3, citationNotMeasured: 0 },
    },
  })
  expect([formatPercent(health.overallCitedRate), formatPercent(health.overallMentionRate)]).toEqual(['33.3%', '50.0%'])
})

it('takes the signed change between only the last two runs with a null delta for a missing rate', () => {
  const hits = fc.option(fc.nat(4))
  fc.assert(fc.property(fc.array(hits, { maxLength: 8 }), history => {
    const runs = history.map((n, i) => run(Array.from({ length: 4 }, (_, j) => ({
      query: 'q' + j, provider: n === null ? 'local' : 'gemini', cited: n === null ? null : j < n,
    })), 'run_' + i))
    const previous = history.length > 1 ? history.at(-2)! : 0
    const current = history.length ? history.at(-1)! : 0
    expect(computeHealthTrend(runs)).toEqual({
      previous: previous === null ? null : previous / 4, current: current === null ? null : current / 4,
      delta: previous === null || current === null ? null : (current - previous) / 4,
    })
  }), {
    seed: 108, numRuns: 18,
    examples: [[[]], [[4]], [[4, 0, 4]], [[4, 0]], [[4, 4]], [[null, 4]], [[4, null]]],
  })
})

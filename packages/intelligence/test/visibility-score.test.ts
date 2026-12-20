import { CitationStates, formatPercent } from '@canonry/canonry-contracts'
import fc from 'fast-check'
import { expect, it } from 'vitest'
import { buildMentionCoverage } from '../src/mention-coverage.js'
import { buildVisibilityScore } from '../src/visibility-score.js'

const bothEngines = { configuredApiProviders: ['gemini', 'openai'] }

it('distinguishes a missing sweep from a sweep where no engine supplied sources', () => {
  for (const gauge of [buildVisibilityScore([], bothEngines), buildMentionCoverage([], bothEngines)]) {
    expect(gauge).toMatchObject({ value: 'No data', tone: 'neutral' })
    expect(gauge.progress).toBeUndefined()
    expect(gauge.providerCoverage).toBeUndefined()
  }

  const local = ['q1', 'q2'].map(queryId => ({
    queryId, provider: 'local', citationState: CitationStates['not-measured'], answerMentioned: queryId === 'q1',
  }))
  const options = { configuredApiProviders: ['local'] }
  const coverage = buildVisibilityScore(local, options)
  expect(coverage).toMatchObject({ value: 'Not measured', tone: 'neutral', delta: '2 queries without sources' })
  expect(coverage.progress).toBeUndefined()
  expect(buildMentionCoverage(local, options).value).toBe('50.0%')
})

it('warns on a partial provider run even when every query is cited and mentioned', () => {
  const rows = [{ queryId: 'q1', provider: 'gemini', citationState: CitationStates.cited, answerMentioned: true }]
  const partial = { configuredApiProviders: ['gemini', 'openai', 'claude'] }
  const complete = { configuredApiProviders: ['gemini'] }
  for (const build of [buildVisibilityScore, buildMentionCoverage]) {
    expect(build(rows, partial)).toMatchObject({ tone: 'caution', providerCoverage: '1 of 3 engines' })
    const result = build(rows, complete)
    expect(result.providerCoverage).toBeUndefined()
    expect(result.tone).toBe('positive')
  }
})

it('counts distinct queries independently for citations and mentions across engines', () => {
  const size = fc.nat(12)
  // Decide the answer at query level before expanding into conflicting provider rows.
  const counts = fc.tuple(size, size, size, size, size).filter(([both, cite, mention, neither]) => both + cite + mention + neither > 0)
  fc.assert(fc.property(counts, ([both, cite, mention, neither, localOnly]) => {
    const measured = both + cite + mention + neither
    const answered = measured + localOnly
    const rows = Array.from({ length: answered }, (_, i) => {
      const queryId = 'q' + i
      const local = { queryId, provider: 'local', citationState: CitationStates['not-measured'], answerMentioned: true }
      if (i >= measured) return [local]
      const legacy = i % 2 ? undefined : null
      const answers = [
        { queryId, provider: 'gemini', citationState: CitationStates['not-cited'], answerMentioned: legacy },
        {
          queryId, provider: 'openai',
          citationState: i < both + cite ? CitationStates.cited : CitationStates['not-cited'],
          // Keep legacy-only answers in the mention denominator.
          answerMentioned: i >= both + cite + mention ? legacy : i < both || i >= both + cite,
        },
      ]
      if (i % 2) answers.reverse()
      if (localOnly && i === 0) return [...answers, { ...local, answerMentioned: false }]
      return answers
    }).flat()
    const citations = buildVisibilityScore(rows, bothEngines)
    const mentions = buildMentionCoverage(rows, bothEngines)
    if (localOnly === 1) expect(citations.description).toContain('1 more query has only answers without sources')
    function expected(hits: number, total: number) {
      return {
        value: formatPercent(hits / total),
        progress: Math.round(hits * 100_000_000 / total) / 1_000_000,
        tone: 10 * hits < 4 * total ? 'negative' : 10 * hits < 7 * total ? 'caution' : 'positive',
        providerCoverage: undefined,
      }
    }
    const named = both + mention + localOnly
    expect(citations).toMatchObject({
      ...expected(both + cite, measured), label: 'Citation Coverage', delta: `${both + cite} of ${measured} queries cited`,
    })
    expect(mentions).toMatchObject({
      ...expected(named, answered), label: 'Mention Coverage', delta: `${named} of ${answered} queries mentioned`,
    })
  }), {
    seed: 605, numRuns: 32,
    examples: [
      [[1, 1, 1, 0, 0]], [[1, 0, 0, 2, 0]], [[0, 1, 0, 1, 1]], [[0, 0, 0, 2, 0]], [[1, 0, 0, 0, 0]],
      [[0, 1, 249, 0, 0]], [[0, 249, 1, 0, 0]], [[99, 0, 75, 76, 0]],
      [[0, 3, 7, 0, 0]], [[0, 4, 6, 0, 0]], [[0, 6, 4, 0, 0]], [[0, 7, 3, 0, 0]],
    ],
  })
})

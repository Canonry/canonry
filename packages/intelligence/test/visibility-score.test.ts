import { CitationStates } from '@canonry/canonry-contracts'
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

it('publishes fractional citation coverage and a separate mention rate for the same sweep', () => {
  // A later miss cannot erase q1's citation. A legacy answer without a
  // mention flag and a local-only query both belong in the mention total.
  const rows = [
    { queryId: 'q1', provider: 'gemini', citationState: CitationStates.cited, answerMentioned: false },
    { queryId: 'q1', provider: 'openai', citationState: CitationStates['not-cited'], answerMentioned: null },
    { queryId: 'q2', provider: 'openai', citationState: CitationStates['not-cited'], answerMentioned: undefined },
    { queryId: 'q3', provider: 'gemini', citationState: CitationStates['not-cited'], answerMentioned: true },
    { queryId: 'q4', provider: 'local', citationState: CitationStates['not-measured'], answerMentioned: true },
  ]
  const citations = buildVisibilityScore(rows, bothEngines)
  expect(citations).toMatchObject({
    label: 'Citation Coverage', value: '33.3%', progress: 33.333333, delta: '1 of 3 queries cited',
    tone: 'negative', providerCoverage: undefined,
  })
  expect(citations.description).toContain('1 more query has only answers without sources')
  expect(buildMentionCoverage(rows, bothEngines)).toMatchObject({
    label: 'Mention Coverage', value: '50.0%', progress: 50, delta: '2 of 4 queries mentioned',
    tone: 'caution', providerCoverage: undefined,
  })
})

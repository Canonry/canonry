import { CitationStates } from '@canonry/canonry-contracts'
import { expect, it } from 'vitest'
import { buildGapQueryScore, buildMentionGapScore, type GapQueryScoreSnapshot } from '../src/gap-query-score.js'

it('distinguishes absent evidence from unmeasured citations', () => {
  const empty = [buildGapQueryScore([]), buildMentionGapScore([])]
  expect.soft(empty.map(score => score.label)).toEqual(['Citation Gaps', 'Mention Gaps'])
  for (const score of empty) {
    expect(score).toMatchObject({ value: 'No data', tone: 'neutral' })
    expect(score.progress).toBeUndefined()
  }
  const local = [{ queryId: 'q1', citationState: CitationStates['not-measured'], citedCompetitorDomains: [], mentionedCompetitorDomains: ['rival.com'], answerMentioned: null }]
  const citations = buildGapQueryScore(local)
  expect(citations).toMatchObject({ value: 'Not measured', tone: 'neutral' })
  expect(citations.progress).toBeUndefined()
  expect.soft(buildMentionGapScore(local)).toMatchObject({
    value: '1', delta: '1 of 1 query', description: '1 tracked query mentions competitors but never your brand.',
  })

  const measured = { ...local[0], citationState: CitationStates['not-cited'], citedCompetitorDomains: ['rival.com'] }
  expect(buildGapQueryScore([...local, measured])).toMatchObject({
    value: '1', delta: '1 of 1 query', description: '1 tracked query currently cites competitors without citing your domain.',
  })
})

it('publishes plural citation gaps and a separate mention gap for a query without sources', () => {
  const rivals = ['rival.com', 'foe.com']
  const cited = { citationState: CitationStates['not-cited'], citedCompetitorDomains: rivals, mentionedCompetitorDomains: [] }
  const rows: GapQueryScoreSnapshot[] = [
    { ...cited, queryId: 'q1' },
    { ...cited, queryId: 'q2' },
    { ...cited, queryId: 'q3', mentionedCompetitorDomains: rivals },
    { ...cited, queryId: 'q3', citationState: CitationStates.cited, answerMentioned: true },
    { queryId: 'q4', citationState: CitationStates['not-measured'], citedCompetitorDomains: [], mentionedCompetitorDomains: rivals },
  ]
  expect(buildGapQueryScore(rows)).toMatchObject({
    label: 'Citation Gaps', value: '2', delta: '2 of 3 queries', progress: 66.666667, tone: 'negative',
    description: '2 tracked queries currently cite competitors without citing your domain.',
  })
  expect(buildMentionGapScore(rows)).toMatchObject({
    label: 'Mention Gaps', value: '1', delta: '1 of 4 queries', progress: 25, tone: 'caution',
  })
})

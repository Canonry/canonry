import { CitationStates } from '@canonry/canonry-contracts'
import fc from 'fast-check'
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

it('counts each competitive gap once and closes it only on project evidence for the same signal', () => {
  const signal = fc.constantFrom('gap', 'shared', 'neither')
  const neither: ['neither', 'neither'] = ['neither', 'neither']
  const queries = fc.array(fc.tuple(signal, signal), { minLength: 1, maxLength: 14 })
  fc.assert(fc.property(queries, fc.boolean(), (basket, localOnly) => {
    const rows: GapQueryScoreSnapshot[] = []
    for (const [i, [citation, mention]] of basket.entries()) {
      const queryId = 'q' + i
      const rivals = ['rival.com', 'foe.com']
      rows.push({
        queryId, citationState: CitationStates['not-cited'], answerMentioned: false,
        citedCompetitorDomains: citation === 'neither' ? [] : rivals,
        mentionedCompetitorDomains: mention === 'neither' ? [] : rivals,
      }, {
        queryId, citationState: citation === 'shared' ? CitationStates.cited : CitationStates['not-cited'],
        answerMentioned: mention === 'shared',
        // A rival and the project can co-occur or be named by different engines.
        citedCompetitorDomains: i % 2 === 0 && citation === 'shared' ? rivals : [],
        mentionedCompetitorDomains: i % 2 === 0 && mention === 'shared' ? rivals : [],
      })
    }
    if (localOnly) rows.push({
      queryId: 'q0', citationState: CitationStates['not-measured'], answerMentioned: false,
      citedCompetitorDomains: [], mentionedCompetitorDomains: [],
    }, {
      queryId: 'local', citationState: CitationStates['not-measured'], answerMentioned: false,
      citedCompetitorDomains: [], mentionedCompetitorDomains: [],
    })

    function expected(gaps: number, total: number) {
      return {
        value: String(gaps), delta: `${gaps} of ${total} ${total === 1 ? 'query' : 'queries'}`,
        progress: Math.round(gaps * 100_000_000 / total) / 1_000_000,
        tone: gaps === 0 ? 'positive' : gaps * 10 < total * 3 ? 'caution' : 'negative',
      }
    }
    const citations = buildGapQueryScore(rows)
    const citedGaps = basket.filter(([citation]) => citation === 'gap').length
    const mentionGaps = basket.filter(([, mention]) => mention === 'gap').length
    expect(citations).toMatchObject({ label: 'Citation Gaps', ...expected(citedGaps, basket.length) })
    if (citedGaps) expect(citations.description).toContain(`${citedGaps} tracked ${citedGaps === 1 ? 'query' : 'queries'} currently cite`)
    expect(buildMentionGapScore(rows)).toMatchObject({ label: 'Mention Gaps', ...expected(mentionGaps, basket.length + Number(localOnly)) })
  }), {
    seed: 1351, numRuns: 24,
    examples: [
      [[['gap', 'neither']], false], [[['neither', 'gap']], false], [[['shared', 'shared'], ['shared', 'shared']], false],
      [[['gap', 'shared'], ['shared', 'gap'], ['neither', 'gap']], false],
      [[['gap', 'neither'], ['gap', 'neither']], true],
      [[['gap', 'gap'], ['gap', 'neither'], ['gap', 'neither'], ...Array<typeof neither>(7).fill(neither)], false],
    ],
  })
})

import fc from 'fast-check'
import { expect, it } from 'vitest'
import { buildCompetitorPressureScore, buildOverviewCompetitors } from '../src/competitor-pressure-score.js'

it('distinguishes an empty run from a project with no competitors', () => {
  expect(buildCompetitorPressureScore([], ['rival.com'], 1)).toMatchObject({
    value: 'None', delta: 'No overlap detected', tone: 'neutral', description: '1 competitor tracked.',
  })
  const rows = [{ queryId: 'q1', citedDomains: ['rival.com'] }]
  expect(buildCompetitorPressureScore(rows, [], 0)).toMatchObject({ value: 'None', description: 'No competitors configured.' })
  expect(buildOverviewCompetitors(rows, [])).toEqual([])
})

it('counts overlapping answers once for pressure and distinct cited queries once per rival', () => {
  const competitors = [{ id: 'cust-1', domain: 'rival.com' }, { domain: 'foe.com' }]
  // Each query has two answers. A positive answer cites two tracked rivals
  // and a second path to one of them. The rest only name them in prose.
  const hits = fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 16 })
  fc.assert(fc.property(hits, counts => {
    const names = new Map([['q0', 'best CRM'], ['q1', 'affordable CRM']])
    const rows = counts.flatMap((count, i) => [0, 1].map(index => ({
      queryId: 'q' + i, competitorOverlap: ['rival.com', 'foe.com'], answerText: 'Rival and Foe',
      citedDomains: index < count ? ['blog.rival.com', 'docs.rival.com', 'foe.com'] : ['unconfigured.com'],
    })))
    const overlappingAnswers = counts.reduce((sum, n) => sum + n, 0)
    const queryIds = counts.flatMap((n, i) => n > 0 ? ['q' + i] : [])
    const band = (n: number, total: number) =>
      !n ? 'None' : 5 * n < total ? 'Low' : 2 * n < total ? 'Moderate' : 'High'
    const value = band(overlappingAnswers, rows.length)
    const tones = { None: 'neutral', Low: 'neutral', Moderate: 'caution', High: 'negative' }
    expect(buildCompetitorPressureScore(rows, ['rival.com', 'foe.com'], 2)).toMatchObject({
      value, tone: tones[value], description: '2 competitors tracked.',
      delta: overlappingAnswers ? overlappingAnswers + ' overlapping citations' : 'No overlap detected',
    })
    const common = {
      citationCount: queryIds.length, totalQueries: counts.length,
      pressureLabel: band(queryIds.length, counts.length),
      citedQueries: queryIds.map(id => names.get(id) ?? id).sort(),
    }
    expect(buildOverviewCompetitors(rows, competitors, { byId: names })).toEqual([
      { ...common, id: 'cust-1', domain: 'rival.com' },
      { ...common, id: 'comp_1', domain: 'foe.com' },
    ])
  }), {
    seed: 192, numRuns: 18,
    examples: [[[0]], [[1]], [[1, 0, 0, 0, 0, 0]], [[2, 0, 0, 0, 0]], [[1, 1, 2, 0]], [[1, 0, 0, 0]]],
  })
})

it('keeps the cited query sets separate when different sources overlap the same query', () => {
  const rows = [
    { queryId: 'banana', citedDomains: ['rival.com'] },
    { queryId: 'apple', citedDomains: ['rival.com', 'foe.com'] },
  ]
  const rivals = [{ domain: 'rival.com' }, { domain: 'foe.com' }]
  expect(buildOverviewCompetitors(rows, rivals).map(r => r.citedQueries)).toEqual([['apple', 'banana'], ['apple']])
})

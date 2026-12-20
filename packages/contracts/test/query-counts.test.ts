import { describe, expect, it } from 'vitest'
import { CitationStates } from '../src/run.js'
import { summarizeObservedQueryCounts, summarizeObservedQueryCountsByClass, type IdentifiedQuerySignal } from '../src/query-counts.js'
import { QueryClasses, type QueryClass } from '../src/query-class.js'

it('credits each query once per independent signal across every ordered pair of answers', () => {
  const states = [CitationStates.cited, CitationStates['not-cited'], CitationStates['not-measured']]
  const answers = states.flatMap(citationState =>
    [true, false, null, undefined].map(answerMentioned => ({ queryId: 'q1', citationState, answerMentioned })))
  for (const first of answers) {
    for (const second of answers) {
      const pair = [first, second]
      expect(summarizeObservedQueryCounts(pair), JSON.stringify(pair)).toEqual({
        totalQueries: 1,
        citedQueries: Number(pair.some(a => a.citationState === CitationStates.cited)),
        mentionedQueries: Number(pair.some(a => a.answerMentioned === true)),
        citationNotMeasuredQueries: Number(pair.every(a => a.citationState === CitationStates['not-measured'])),
      })
    }
  }
})

describe('observed query counts by class', () => {
  const classes = new Map<string, QueryClass | null>([
    ['n1', QueryClasses['non-brand']],
    ['n2', QueryClasses['non-brand']],
    ['b1', QueryClasses.branded],
    ['b2', QueryClasses.branded],
    ['b3', QueryClasses.branded],
    ['u1', null],
  ])
  const classOf = (queryId: string) => classes.get(queryId) ?? null
  const zero = { totalQueries: 0, citedQueries: 0, mentionedQueries: 0, citationNotMeasuredQueries: 0 }

  it('counts each query once, in its own class, and the classes add up to the pooled total', () => {
    const snapshots: IdentifiedQuerySignal[] = [
      { queryId: 'n1', citationState: CitationStates.cited, answerMentioned: false },
      { queryId: 'n2', citationState: CitationStates['not-measured'], answerMentioned: true },
      { queryId: 'b1', citationState: CitationStates.cited, answerMentioned: true },
      { queryId: 'b2', citationState: CitationStates.cited, answerMentioned: null },
      { queryId: 'b3', citationState: CitationStates['not-cited'], answerMentioned: undefined },
      { queryId: 'u1', citationState: CitationStates['not-cited'], answerMentioned: true },
      { queryId: 'n1', citationState: CitationStates['not-cited'], answerMentioned: true },
      { queryId: 'u1', citationState: CitationStates['not-cited'], answerMentioned: false },
      { queryId: 'n1', citationState: CitationStates.cited, answerMentioned: true },
      { queryId: 'n1', citationState: CitationStates['not-cited'], answerMentioned: false },
    ]
    const split = summarizeObservedQueryCountsByClass(snapshots, classOf)
    expect(split).toEqual({
      nonBrand: { totalQueries: 2, citedQueries: 1, mentionedQueries: 2, citationNotMeasuredQueries: 1 },
      branded: { totalQueries: 3, citedQueries: 2, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
      unclassifiedQueries: 1,
    })
    // No query is double counted or dropped: the classes and the unclassified ones make up the pooled total.
    const pooled = summarizeObservedQueryCounts(snapshots)
    expect(pooled).toEqual({ totalQueries: 6, citedQueries: 3, mentionedQueries: 4, citationNotMeasuredQueries: 1 })
    expect(split!.nonBrand.totalQueries + split!.branded.totalQueries + split!.unclassifiedQueries).toBe(pooled.totalQueries)
  })

  it('is null when queries were observed and none has a class, so the counts can only be pooled', () => {
    expect(summarizeObservedQueryCountsByClass([
      { queryId: 'u1', citationState: CitationStates.cited, answerMentioned: true },
      { queryId: 'u1', citationState: CitationStates['not-cited'], answerMentioned: false },
    ], classOf)).toBeNull()
  })

  it('reports zero for both classes when no query was observed', () => {
    expect(summarizeObservedQueryCounts([])).toEqual(zero)
    expect(summarizeObservedQueryCountsByClass([], classOf)).toEqual({ nonBrand: zero, branded: zero, unclassifiedQueries: 0 })
  })
})

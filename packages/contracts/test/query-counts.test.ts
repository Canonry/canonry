import fc from 'fast-check'
import { expect, it } from 'vitest'
import { CitationStates, type CitationState } from '../src/run.js'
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

it('partitions interleaved query answers by class without counting any identity twice', () => {
  const hit = CitationStates.cited
  const miss = CitationStates['not-cited']
  const unknown = CitationStates['not-measured']
  const answer = fc.tuple(fc.constantFrom(hit, miss, unknown), fc.constantFrom(true, false, null, undefined))
  const group = fc.tuple(fc.constantFrom(QueryClasses.branded, QueryClasses['non-brand'], null),
    fc.array(answer, { minLength: 1, maxLength: 8 }))
  type Group = [QueryClass | null, Array<[CitationState, boolean | null | undefined]>]

  // Start with distinct queries. Calculate expectations before flattening
  // them into stored answers, so the oracle never needs to deduplicate IDs.
  function counts(groups: Group[]) {
    return {
      totalQueries: groups.length,
      citedQueries: groups.filter(([, rows]) => rows.some(([state]) => state === hit)).length,
      mentionedQueries: groups.filter(([, rows]) => rows.some(([, mentioned]) => mentioned)).length,
      citationNotMeasuredQueries: groups.filter(([, rows]) => rows.every(([state]) => state === unknown)).length,
    }
  }
  fc.assert(fc.property(fc.array(group, { maxLength: 24 }), groups => {
    const snapshots: IdentifiedQuerySignal[] = []
    const classes = new Map<string, QueryClass | null>()
    for (const [i, [queryClass, answers]] of groups.entries()) {
      const queryId = `query-${i}`
      classes.set(queryId, queryClass)
      for (const [citationState, answerMentioned] of answers) {
        snapshots.push({ queryId, citationState, answerMentioned })
      }
    }
    // Interleave repeated IDs as in a sweep ordered by provider.
    snapshots.sort((a, b) => a.citationState.localeCompare(b.citationState))
    const unclassifiedQueries = groups.filter(([kind]) => kind === null).length
    const split = summarizeObservedQueryCountsByClass(snapshots, id => classes.get(id) ?? null)
    expect(summarizeObservedQueryCounts(snapshots)).toEqual(counts(groups))
    expect(split).toEqual(groups.length > 0 && unclassifiedQueries === groups.length ? null : {
      nonBrand: counts(groups.filter(([kind]) => kind === QueryClasses['non-brand'])),
      branded: counts(groups.filter(([kind]) => kind === QueryClasses.branded)),
      unclassifiedQueries,
    })
  }), {
    seed: 1729, numRuns: 64,
    examples: [
      [[]],
      [[[null, [[hit, true], [miss, false]]]]],
      [[
        [QueryClasses['non-brand'], [[hit, false], [miss, true], [hit, true], [miss, false]]],
        [QueryClasses['non-brand'], [[unknown, true]]],
        [QueryClasses.branded, [[hit, true]]],
        [QueryClasses.branded, [[hit, null]]],
        [QueryClasses.branded, [[miss, undefined]]],
        [null, [[miss, true], [miss, false]]],
      ]],
    ],
  })
})

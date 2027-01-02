import { describe, expect, it } from 'vitest'
import { oneSnapshotPerKey } from '../src/snapshot-key.js'
import type { Snapshot } from '../src/types.js'

// A run from before two spellings of a query merged holds both spellings'
// answers under the kept query's text: one key, two answers.
describe('oneSnapshotPerKey', () => {
  const answer = (overrides: Partial<Snapshot>): Snapshot => ({ query: 'roof coating', provider: 'gemini', cited: false, ...overrides })

  it('reads two answers for one key as one: cited and mentioned if either was, with both answers\' sources', () => {
    const combined = oneSnapshotPerKey([
      answer({ cited: false, answerMentioned: true, citedCompetitorDomains: ['rival.test'], citedDomains: ['rival.test', 'news.test'] }),
      answer({ cited: true, answerMentioned: false, citationUrl: 'example.com', citedCompetitorDomains: ['other.test'], citedDomains: ['example.com', 'rival.test'] }),
    ])
    expect(combined).toEqual([answer({
      cited: true, answerMentioned: true, citationUrl: 'example.com',
      citedCompetitorDomains: ['rival.test', 'other.test'], citedDomains: ['rival.test', 'news.test', 'example.com'],
    })])
  })

  it('keeps "not cited" over "not measured", and "not measured" only when no answer was checked', () => {
    expect(oneSnapshotPerKey([answer({ cited: null, answerMentioned: null, citedCompetitorDomains: ['stale.test'], citedDomains: ['stale.test'] }), answer({ cited: false, answerMentioned: false })]))
      .toEqual([answer({ cited: false, answerMentioned: false })])
    // An answer written without a web search never overrides one that searched.
    const searched = answer({ cited: false, answerMentioned: false })
    const skipped = answer({ cited: null, answerMentioned: true, searchSkipped: true })
    expect(oneSnapshotPerKey([searched, skipped])).toEqual([searched])
    expect(oneSnapshotPerKey([skipped, searched])).toEqual([searched])
    expect(oneSnapshotPerKey([answer({ cited: null }), answer({ cited: null })])).toEqual([answer({ cited: null })])
  })

  it('leaves answers for different engines, locations or queries apart, in their first order', () => {
    const answers = [
      answer({ provider: 'openai' }),
      answer({ location: 'florida', cited: true }),
      answer({ location: 'michigan' }),
      answer({ query: 'roof repair' }),
      answer({}),
    ]
    expect(oneSnapshotPerKey(answers)).toEqual(answers)
  })
})

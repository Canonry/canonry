import { describe, expect, it } from 'vitest'
import { parseRichResultIssues } from '../src/index.js'

const CRAWLED = '2026-12-01T08:00:00Z'
const answer = (...detectedItems: unknown[]) => ({ verdict: 'PASS', detectedItems })
const item = (name: string | undefined, ...issues: unknown[]) => ({ name, issues })
const warning = { issueMessage: 'Invalid datetime value for "dateModified"', severity: 'WARNING' }

describe('parseRichResultIssues', () => {
  it('keeps every named problem once, worst first, with the items that have it', () => {
    const missing = { issueMessage: 'Missing field\n"image"', severity: 'ERROR' }
    expect(parseRichResultIssues(answer(
      // Google leaves the type of some rich results blank.
      { richResultType: '', items: [item('Ana Example', warning, warning), item(undefined, warning)] },
      { richResultType: 'Products', items: [item('Lamp', missing), item('Chair', { ...missing, severity: 'LATER_ADDITION' })] },
      { richResultType: 'Breadcrumbs', items: [item('Trail')] },
      { richResultType: 'FAQ' },
    ), CRAWLED)).toEqual([
      { richResultType: 'Products', message: 'Missing field "image"', severity: 'ERROR', itemCount: 2, itemNames: ['Lamp', 'Chair'] },
      { richResultType: '', message: warning.issueMessage, severity: 'WARNING', itemCount: 2, itemNames: ['Ana Example'] },
    ])
  })

  it('reads no problems only from an answer about a crawled page, and anything unreadable as unknown', () => {
    expect(parseRichResultIssues(undefined, CRAWLED)).toEqual([])
    expect(parseRichResultIssues({ verdict: 'PASS' }, CRAWLED)).toEqual([])
    const many = Array.from({ length: 101 }, (_, i) => ({ ...warning, issueMessage: `Problem ${i}` }))
    const unknown = [
      [undefined, undefined], [answer(), null], ['PASS', CRAWLED], [{ detectedItems: {} }, CRAWLED], [answer(null), CRAWLED],
      [answer({ items: 'x' }), CRAWLED], [answer({ items: [null] }), CRAWLED], [answer({ items: [{ issues: {} }] }), CRAWLED],
      [answer({ items: [item('A', { severity: 'ERROR' })] }), CRAWLED], [answer({ items: [item('A', ...many)] }), CRAWLED],
    ] as const
    expect(unknown.map(([block, crawled]) => parseRichResultIssues(block, crawled))).toEqual(unknown.map(() => null))
  })

  it('bounds long text without splitting a character', () => {
    const [issue] = parseRichResultIssues(answer({ richResultType: 'FAQ', items: [item('n'.repeat(300), { issueMessage: '😀'.repeat(600), severity: 'ERROR' })] }), CRAWLED)!
    expect(issue!.message).toBe(`${'😀'.repeat(499)}…`)
    expect([...issue!.itemNames[0]!]).toHaveLength(200)
  })
})

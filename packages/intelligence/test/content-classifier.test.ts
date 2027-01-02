import fc from 'fast-check'
import { expect, it } from 'vitest'
import { classifyContentAction } from '../src/content-classifier.js'

it('prescribes a topical page whenever the only match is the homepage', () => {
  expect(classifyContentAction({ ourPage: null, ourPageInGroundingSources: false, ourPageHasSchema: null })).toBe('create')
  const root = fc.tuple(fc.nat(5), fc.boolean()).map(([count, withQuery]) =>
    '/'.repeat(count) + (withQuery ? '?utm_source=newsletter' : ''))
  fc.assert(fc.property(root, fc.boolean(), fc.integer({ min: 1, max: 30 }), (url, cited, position) => {
    const input = {
      ourPage: { url, position, source: 'gsc' as const },
      ourPageInGroundingSources: cited, ourPageHasSchema: false,
    }
    expect(classifyContentAction(input)).toBe('create')
    // The same signal on a top-level service page must preserve the page.
    expect(classifyContentAction({ ...input, ourPage: { ...input.ourPage, url: '/spray-foam-insulation/' } }))
      .toBe(cited ? 'add-schema' : position <= 10 ? 'refresh' : 'expand')
  }), {
    seed: 516, numRuns: 12,
    examples: [['', false, 5], ['/', true, 4], ['/', false, 22], ['//', false, 4], ['/?utm_source=newsletter', false, 4]],
  })
})

it('prioritizes a citation over SEO rank and proposes schema only when an audit found it missing', () => {
  // Generate positions within known bands, including fractional GSC averages.
  const rank = fc.oneof(
    fc.integer({ min: 10, max: 100 }).map(n => [n / 10, 'refresh'] as const),
    fc.integer({ min: 101, max: 300 }).map(n => [n / 10, 'expand'] as const),
    fc.integer({ min: 301, max: 2000 }).map(n => [n / 10, 'create'] as const),
  )
  fc.assert(fc.property(rank, fc.option(fc.boolean()), fc.boolean(), ([position, organic], audit, cited) => {
    const action = classifyContentAction({
      ourPage: { url: '/blog/roofing', position, source: 'gsc' },
      ourPageInGroundingSources: cited, ourPageHasSchema: audit,
    })
    expect(action).toBe(cited ? (audit === false ? 'add-schema' : null) : organic)
  }), {
    seed: 109, numRuns: 26,
    examples: [
      [[10, 'refresh'], null, false], [[10.1, 'expand'], null, false], [[30, 'expand'], true, false],
      [[30.1, 'create'], false, false], [[50, 'create'], false, true], [[50, 'create'], true, true],
      [[6, 'refresh'], null, true], [[22, 'expand'], false, true], [[22, 'expand'], true, true],
      [[4, 'refresh'], true, false], [[50, 'create'], true, false],
    ],
  })
})

it('honors an inventory citation even without a Search Console position', () => {
  const page = { url: '/blog/roofing', source: 'inventory' as const }
  expect(classifyContentAction({
    ourPage: { ...page, position: 100 }, ourPageInGroundingSources: false, ourPageHasSchema: true,
  })).toBe('create')
  expect(classifyContentAction({
    ourPage: { ...page, position: 0 }, ourPageInGroundingSources: true, ourPageHasSchema: false,
  })).toBe('add-schema')
})

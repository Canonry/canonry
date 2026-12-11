import { describe, expect, it } from 'vitest'
import { parseTrafficPagesPathClasses } from '../src/traffic-pages.js'

describe('parseTrafficPagesPathClasses', () => {
  it.each([
    ['all', []],
    ['content', ['content']],
    // Each class once, in the order given; spaces and empty members are ignored.
    [' asset, content,asset ', ['asset', 'content']],
    ['robots,', ['robots']],
  ])('reads %j as %j', (value, expected) => {
    expect(parseTrafficPagesPathClasses(value)).toEqual(expected)
  })

  it.each(['', ',', 'pages', 'content,pages', 'ALL', 'all,content'])('refuses %j', (value) => {
    expect(parseTrafficPagesPathClasses(value)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { hasMetaNoindex, hasXRobotsNoindex, isDisallowedByRobots, parseRobotsTxt, SearchCrawlers } from '../src/discoverability.js'

const { googlebot, bingbot } = SearchCrawlers
const blocks = (robots: string, path: string, crawler: 'googlebot' | 'bingbot' = googlebot) =>
  isDisallowedByRobots(parseRobotsTxt(robots), `https://example.com${path}`, crawler)

describe('robots.txt', () => {
  it('applies the longest matching rule, with Allow winning a tie', () => {
    const robots = 'User-agent: *\nDisallow: /private/\nAllow: /private/public/\nDisallow: /tie\nAllow: /tie'
    expect(blocks(robots, '/private/page')).toBe(true)
    expect(blocks(robots, '/private/public/page')).toBe(false)
    expect(blocks(robots, '/tie')).toBe(false)
    expect(blocks(robots, '/other')).toBe(false)
  })

  it('reads the wildcard group only for a crawler no group names', () => {
    const robots = 'User-agent: *\nDisallow: /all\n\nUser-agent: Googlebot/2.1\nDisallow: /google-only'
    expect(blocks(robots, '/google-only')).toBe(true)
    expect(blocks(robots, '/all')).toBe(false)
    expect(blocks(robots, '/google-only', bingbot)).toBe(false)
    expect(blocks(robots, '/all', bingbot)).toBe(true)
    // Another Google crawler's group is not Googlebot's.
    expect(blocks('User-agent: googlebot-image\nDisallow: /\nUser-agent: google\nDisallow: /', '/a')).toBe(false)
  })

  it('joins separate groups for one crawler, and crawlers that share a group', () => {
    const robots = 'User-agent: googlebot\nDisallow: /a\nUser-agent: bingbot\nUser-agent: googlebot\nDisallow: /b'
    expect(['/a', '/b'].map((path) => blocks(robots, path))).toEqual([true, true])
    expect(['/a', '/b'].map((path) => blocks(robots, path, bingbot))).toEqual([false, true])
  })

  it('keeps a crawler whose only rule is an empty Disallow out of the next group', () => {
    const robots = 'User-agent: googlebot\nDisallow:\n\nUser-agent: *\nDisallow: /'
    expect(blocks(robots, '/page')).toBe(false)
    expect(blocks(robots, '/page', bingbot)).toBe(true)
  })

  it('matches * anywhere and $ at the end', () => {
    const robots = 'User-agent: *\nDisallow: /*?sort=\nDisallow: /exact$\nDisallow: /*.pdf$\nDisallow: /a*b*c$'
    expect(['/shop?sort=price', '/exact', '/files/x.pdf', '/a-b-b-c'].map((path) => blocks(robots, path))).toEqual([true, true, true, true])
    expect(['/shop', '/exact/more', '/files/x.pdf?v=1', '/a-c'].map((path) => blocks(robots, path))).toEqual([false, false, false, false])
  })

  it('compares escaped and plain characters, past a byte order mark, comments and other fields', () => {
    const robots = '\uFEFFDisallow: /early\r\nUser-agent: * # everyone\r\nCrawl-delay: 5\r\nDisallow: /café # closed\r\nDisallow: /a%2fb'
    expect(['/caf%C3%A9/menu', '/a%2Fb'].map((path) => blocks(robots, path))).toEqual([true, true])
    expect(blocks(robots, '/early')).toBe(false)
  })
})

describe('hasMetaNoindex', () => {
  it.each([
    ['<meta name="robots" content="noindex, follow">', true],
    ["<META content='NoIndex' name=Googlebot>", true],
    ['<meta name=robots content=none>', true],
    ['<meta name="description" content="a > b"><meta name="robots" content="noindex">', true],
    ['<meta name="bingbot" content="noindex">', false],
    ['<meta name="robots" content="index, follow">', false],
    ['<meta name="description" content="noindex">', false],
    ['<!-- <meta name="robots" content="noindex"> -->', false],
    // What a browser still reads as a tag: past a stray quote, a short or odd comment, an unclosed name.
    ['<meta name="description" content="A 5" pipe"><meta name="robots" content="noindex"><meta property="x" content="A 5" pipe">', true],
    ['<!--><meta name="robots" content="noindex">', true],
    ['<!-- x --!><meta name="robots" content="noindex">', true],
    ['<title-bar></title-bar><meta name="robots" content="noindex">', true],
    ['<meta name="robots" content="noindex&#44;nofollow">', true],
    ['<meta name="robots" name="x" content="index" content="noindex">', false],
    ['<title><meta name="robots" content="noindex"></title>', false],
    ['<template><meta name="robots" content="noindex"></template>', false],
    ['<template></template><meta name="robots" content="noindex">', true],
    ['<meta name="robots" content="noindex', false],
    ['<script>x = \'<meta name="robots" content="noindex">\'</script><meta name="robots" content="index">', false],
  ])('reads %s as %s for Googlebot', (html, expected) => {
    expect(hasMetaNoindex(html, googlebot)).toBe(expected)
  })

  it('reads a hostile page in one pass', () => {
    const size = 2 * 1024 * 1024
    const attributes = Array.from({ length: size / 8 }, (_, i) => i.toString(36)).join(' ')
    for (const text of ['<meta ', '<meta a="', '<!--', '<script>', '<', '<a'].map((part) => part.repeat(size / part.length))
      .concat(`<meta ${'a'.repeat(size)}>`, `<meta ${attributes}>`, `<meta name="robots" content="${'&#'.repeat(size / 2)}">`)) {
      expect(hasMetaNoindex(text, googlebot)).toBe(false)
    }
  })
})

describe('hasXRobotsNoindex', () => {
  it.each([
    ['noindex', true],
    ['nofollow, none', true],
    ['googlebot: nofollow, noindex', true],
    ['bingbot: nofollow, noindex', null],
    ['bingbot: nofollow, noindex, googlebot: noindex', true],
    ['bingbot: noindex, nofollow', false],
    ['bingbot: noindex, googlebot: nofollow', false],
    ['bingbot: nofollow, googlebot: noindex', true],
    // A directive with its own value does not start a crawler's scope.
    ['max-snippet: 20, noindex', true],
    ['unavailable_after: 25 Jun 2030 15:00:00 PST, noindex', true],
    ['index', false],
    [null, false],
  ])('reads %s as %s for Googlebot', (header, expected) => {
    expect(hasXRobotsNoindex(header, googlebot)).toBe(expected)
  })
})

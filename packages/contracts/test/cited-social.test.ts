import { describe, expect, it } from 'vitest'
import {
  cleanCitedSourceText,
  cleanCitedSourceTitle,
  isWholeSocialPlatformPattern,
  normalizeSourceOwnerPattern,
  parseCitedSocialUrl,
  redditThreadLinkTitle,
  resolveCitedSocialOwner,
} from '../src/cited-social.js'

describe('parseCitedSocialUrl', () => {
  // URL canonicalization, reserved handles and key spelling as stored.
  // social-identity proves the path and ownership decisions for all segments.
  const cases: Array<[string, { platform: string; kind: string; url?: string; community?: string; account?: string; name?: string; ownerKeys?: string[] }]> = [
    ['https://www.reddit.com/r/CampingGear/comments/1abc2d/best_four_season_tent/?utm_source=openai', {
      platform: 'reddit', kind: 'thread', url: 'https://reddit.com/r/campinggear/comments/1abc2d', community: 'reddit.com/r/campinggear', name: 'r/campinggear', ownerKeys: ['reddit.com/r/campinggear'],
    }],
    // A video link names no channel; only a lookup can.
    ['https://youtu.be/mxqBK5TdsmA?t=42', { platform: 'youtube', kind: 'video', url: 'https://youtube.com/watch?v=mxqBK5TdsmA', ownerKeys: [] }],
    ['https://www.youtube.com/shorts/mxqBK5TdsmA', { platform: 'youtube', kind: 'video', url: 'https://youtube.com/watch?v=mxqBK5TdsmA', ownerKeys: [] }],
    ['https://www.youtube.com/@NorthwindOutfitters/videos', { platform: 'youtube', kind: 'account', account: 'youtube.com/@northwindoutfitters', ownerKeys: ['youtube.com/@northwindoutfitters'] }],
    // twitter.com and x.com are one account.
    ['https://twitter.com/SummitGear/status/1790000000000000000', { platform: 'x', kind: 'post', account: 'x.com/summitgear', name: '@SummitGear', ownerKeys: ['x.com/summitgear'] }],
    ['https://x.com/search?q=tents', { platform: 'x', kind: 'page', ownerKeys: [] }],
    ['https://www.threads.net/@summitgear/post/C8abcDEF', { platform: 'threads', kind: 'post', account: 'threads.com/@summitgear' }],
    ['https://www.instagram.com/reel/C8abcDEF123/', { platform: 'instagram', kind: 'video', ownerKeys: [] }],
    ['https://www.instagram.com/northwind.outfitters/', { platform: 'instagram', kind: 'account', account: 'instagram.com/northwind.outfitters' }],
    ['https://www.facebook.com/groups/123456789/posts/987654321/', { platform: 'facebook', kind: 'post', community: 'facebook.com/groups/123456789', ownerKeys: ['facebook.com/groups/123456789'] }],
    ['https://www.facebook.com/SummitGear/videos/winter-setup/1122334455/', { platform: 'facebook', kind: 'video', account: 'facebook.com/summitgear' }],
    ['https://www.facebook.com/SummitGear/constructor/1122334455/', { platform: 'facebook', kind: 'account', account: 'facebook.com/summitgear' }],
    ['https://uk.linkedin.com/in/trail-jane', { platform: 'linkedin', kind: 'account', account: 'linkedin.com/in/trail-jane' }],
    // A platform's other hosts are not profile pages.
    ['https://developers.facebook.com/docs/graph-api', { platform: 'facebook', kind: 'page', ownerKeys: [] }],
    ['https://www.quora.com/What-is-the-best-four-season-tent', { platform: 'quora', kind: 'page', ownerKeys: [] }],
  ]

  it.each(cases)('reads %s', (input, expected) => {
    const ref = parseCitedSocialUrl(input)
    expect(ref).not.toBeNull()
    expect({ platform: ref!.platform, kind: ref!.kind }).toEqual({ platform: expected.platform, kind: expected.kind })
    if (expected.url !== undefined) expect(ref!.url).toBe(expected.url)
    expect(ref!.community?.key ?? null).toBe(expected.community ?? null)
    expect(ref!.account?.key ?? null).toBe(expected.account ?? null)
    if (expected.name !== undefined) expect((ref!.community ?? ref!.account)?.name).toBe(expected.name)
    if (expected.ownerKeys !== undefined) expect(ref!.ownerKeys).toEqual(expected.ownerKeys)
  })

  it('returns null for a link on any other site, and for a value that is not a link', () => {
    expect(parseCitedSocialUrl('https://notreddit.com/r/campinggear')).toBeNull()
    expect(parseCitedSocialUrl('reddit.com/r/campinggear')).toBeNull()
  })
})

describe('normalizeSourceOwnerPattern', () => {
  it.each([
    ['youtube.com/@NorthwindOutfitters', 'youtube.com/@northwindoutfitters'],
    ['https://www.youtube.com/@NorthwindOutfitters/?si=abc', 'youtube.com/@northwindoutfitters'],
    ['https://twitter.com/SummitGear', 'x.com/summitgear'],
    ['https://www.reddit.com/r/Northwind/', 'reddit.com/r/northwind'],
    ['https://old.reddit.com/r/CampingGear/comments/1ABC2D/best_tent/', 'reddit.com/r/campinggear/comments/1abc2d'],
    ['YouTube.com', 'youtube.com'],
  ])('writes %s as %s', (input, expected) => {
    expect(normalizeSourceOwnerPattern(input)).toBe(expected)
  })

  it.each([
    '   ', 'not a host', 'localhost', 'ftp://youtube.com/@a', 'https://user:pw@youtube.com/@a', 'youtube.com:8080/@a',
    // Only links on a social platform have an owner to assign.
    'files.sharedhost.example/summitgear', 'notyoutube.com/@northwind',
    // An outbound short link names no account or post on the platform.
    't.co/AbCdEf1234',
  ])('refuses %j', (input) => {
    expect(normalizeSourceOwnerPattern(input)).toBeNull()
  })

  it('knows a whole platform from a channel on it', () => {
    expect(isWholeSocialPlatformPattern('youtube.com')).toBe(true)
    expect(isWholeSocialPlatformPattern('x.com')).toBe(true)
    expect(isWholeSocialPlatformPattern('youtube.com/@northwindoutfitters')).toBe(false)
    expect(isWholeSocialPlatformPattern('youtube.com/watch?v=mxqbk5tdsma')).toBe(false)
  })
})

describe('source owner matching', () => {
  const rules = [
    { pattern: 'youtube.com/@northwindoutfitters', owner: 'own' as const },
    { pattern: 'linkedin.com/company/northwind-outfitters', owner: 'own' as const },
  ]

  it('matches a company rule to a LinkedIn post with an ambiguous author', () => {
    const post = parseCitedSocialUrl('https://www.linkedin.com/posts/northwind-outfitters_winter-camping-activity-7200000000000000000-AbCd')!
    expect(post).toMatchObject({
      platform: 'linkedin', kind: 'post', account: null, community: null,
      ownerKeys: ['linkedin.com/company/northwind-outfitters', 'linkedin.com/in/northwind-outfitters'],
    })
    expect(resolveCitedSocialOwner(post, rules)).toEqual({ owner: 'own', rule: rules[1] })
  })

  it('reads a video as unknown until a lookup names its channel', () => {
    const video = parseCitedSocialUrl('https://www.youtube.com/watch?v=mxqBK5TdsmA')!
    expect(resolveCitedSocialOwner(video, rules)).toEqual({ owner: 'unknown', rule: null })
    expect(resolveCitedSocialOwner(video, rules, 'youtube.com/@northwindoutfitters')).toEqual({ owner: 'own', rule: rules[0] })
    expect(resolveCitedSocialOwner(video, rules, 'youtube.com/@trailjane')).toEqual({ owner: 'other', rule: null })
  })

  it('keeps two videos apart when their ids differ only by case', () => {
    // The owner as the API stores it for a pasted link to one video.
    const rule = { pattern: normalizeSourceOwnerPattern('https://youtu.be/mxqBK5TdsmA?t=42')!, owner: 'own' as const }
    expect(rule.pattern).toBe('youtube.com/watch?v=mxqBK5TdsmA')
    const video = parseCitedSocialUrl('https://www.youtube.com/watch?v=mxqBK5TdsmA')!
    expect(resolveCitedSocialOwner(video, [rule])).toEqual({ owner: 'own', rule })
    // A stored 7.141.0 pattern retains its case-insensitive fallback.
    const legacy = { ...rule, pattern: 'youtube.com/watch?v=mxqbk5tdsma' }
    expect(resolveCitedSocialOwner(video, [legacy])).toEqual({ owner: 'own', rule: legacy })
    expect(resolveCitedSocialOwner(parseCitedSocialUrl('https://www.youtube.com/watch?v=MXQbk5tDSMa')!, [rule])).toEqual({ owner: 'unknown', rule: null })
  })
})

describe('cleanCitedSourceText', () => {
  it.each([
    ['  Winter   camping\n checklist ', 'Winter camping checklist'],
    ['   ', null],
    [null, null],
    [undefined, null],
  ])('reads %j as %j', (value, expected) => {
    expect(cleanCitedSourceText(value)).toBe(expected)
  })
})

describe('cleanCitedSourceTitle', () => {
  // Title shapes as engines store them next to a cited source.
  it.each([
    ['How to pitch a four-season tent - YouTube', 'youtube', 'How to pitch a four-season tent'],
    ['Best four season tent? : r/CampingGear - Reddit', 'reddit', 'Best four season tent?'],
    ['r/CampingGear on Reddit: Best four season tent?', 'reddit', 'Best four season tent?'],
    ['  Winter   camping\n checklist ', 'tiktok', 'Winter camping checklist'],
  ] as const)('reads %j on %s as %j', (title, platform, expected) => {
    expect(cleanCitedSourceTitle(title, platform)).toBe(expected)
  })

  // Gemini titles a source with its bare host; some engines return the link or the site name.
  it.each([
    ['reddit.com', 'reddit'],
    ['youtube.com', 'youtube'],
    ['https://www.youtube.com/watch?v=mxqBK5TdsmA', 'youtube'],
    ['YouTube', 'youtube'],
    ['Reddit - The heart of the internet', 'reddit'],
    ['', 'reddit'],
  ] as const)('reads %j on %s as no title', (title, platform) => {
    expect(cleanCitedSourceTitle(title, platform)).toBeNull()
  })
})

describe('redditThreadLinkTitle', () => {
  it('reads the words a thread link carries, and null when it carries none', () => {
    expect(redditThreadLinkTitle('https://www.reddit.com/r/CampingGear/comments/1abc2d/best_four_season_tent/?utm_source=openai')).toBe('best four season tent')
    expect(redditThreadLinkTitle('https://www.reddit.com/r/CampingGear/comments/1abc2d?utm_source=openai')).toBeNull()
    expect(redditThreadLinkTitle('https://www.reddit.com/r/CampingGear/')).toBeNull()
  })
})

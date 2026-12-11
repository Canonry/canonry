import { describe, expect, it } from 'vitest'
import {
  cleanCitedSourceText,
  cleanCitedSourceTitle,
  isWholeSocialPlatformPattern,
  matchSourceOwner,
  normalizeSourceOwnerPattern,
  parseCitedSocialUrl,
  redditThreadLinkTitle,
  resolveCitedSocialOwner,
  sourceOwnerPatternCovers,
} from '../src/cited-social.js'

describe('parseCitedSocialUrl', () => {
  // Link shapes as engines store them in `cited_urls`.
  const cases: Array<[string, { platform: string; kind: string; url?: string; community?: string; account?: string; ownerKeys?: string[] }]> = [
    ['https://www.reddit.com/r/CampingGear/comments/1abc2d/best_four_season_tent/?utm_source=openai', {
      platform: 'reddit', kind: 'thread', url: 'https://reddit.com/r/campinggear/comments/1abc2d', community: 'reddit.com/r/campinggear', ownerKeys: ['reddit.com/r/campinggear'],
    }],
    ['https://www.reddit.com/r/CampingGear/', { platform: 'reddit', kind: 'community', community: 'reddit.com/r/campinggear', ownerKeys: ['reddit.com/r/campinggear'] }],
    ['https://www.reddit.com/user/TrailJane/comments/9zzz1/my_review/', { platform: 'reddit', kind: 'thread', account: 'reddit.com/user/trailjane', ownerKeys: ['reddit.com/user/trailjane'] }],
    // A video link names no channel; only a lookup can.
    ['https://youtu.be/mxqBK5TdsmA?t=42', { platform: 'youtube', kind: 'video', url: 'https://youtube.com/watch?v=mxqBK5TdsmA', ownerKeys: [] }],
    ['https://www.youtube.com/shorts/mxqBK5TdsmA', { platform: 'youtube', kind: 'video', url: 'https://youtube.com/watch?v=mxqBK5TdsmA', ownerKeys: [] }],
    ['https://www.youtube.com/@NorthwindOutfitters/videos', { platform: 'youtube', kind: 'account', account: 'youtube.com/@northwindoutfitters', ownerKeys: ['youtube.com/@northwindoutfitters'] }],
    ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv?utm_source=openai', { platform: 'youtube', kind: 'account', account: 'youtube.com/channel/ucabcdefghijklmnopqrstuv' }],
    ['https://www.youtube.com/hashtag/camping', { platform: 'youtube', kind: 'page', ownerKeys: [] }],
    ['https://www.tiktok.com/@summitgear/video/7301234567890123456', { platform: 'tiktok', kind: 'video', account: 'tiktok.com/@summitgear', ownerKeys: ['tiktok.com/@summitgear'] }],
    ['https://www.tiktok.com/discover/winter-tents', { platform: 'tiktok', kind: 'page', ownerKeys: [] }],
    // twitter.com and x.com are one account.
    ['https://twitter.com/SummitGear/status/1790000000000000000', { platform: 'x', kind: 'post', account: 'x.com/summitgear', ownerKeys: ['x.com/summitgear'] }],
    ['https://x.com/search?q=tents', { platform: 'x', kind: 'page', ownerKeys: [] }],
    ['https://www.threads.net/@summitgear/post/C8abcDEF', { platform: 'threads', kind: 'post', account: 'threads.com/@summitgear' }],
    ['https://www.instagram.com/reel/C8abcDEF123/', { platform: 'instagram', kind: 'video', ownerKeys: [] }],
    ['https://www.instagram.com/northwind.outfitters/', { platform: 'instagram', kind: 'account', account: 'instagram.com/northwind.outfitters' }],
    ['https://www.facebook.com/groups/123456789/posts/987654321/', { platform: 'facebook', kind: 'post', community: 'facebook.com/groups/123456789', ownerKeys: ['facebook.com/groups/123456789'] }],
    ['https://www.facebook.com/SummitGear/videos/winter-setup/1122334455/', { platform: 'facebook', kind: 'video', account: 'facebook.com/summitgear' }],
    ['https://www.facebook.com/people/Trail-Jane/100012345678901/', { platform: 'facebook', kind: 'account', account: 'facebook.com/people/trail-jane/100012345678901' }],
    ['https://www.linkedin.com/company/northwind-outfitters', { platform: 'linkedin', kind: 'account', account: 'linkedin.com/company/northwind-outfitters' }],
    // A post link opens with its author's slug, a company page or a member profile.
    ['https://www.linkedin.com/posts/northwind-outfitters_winter-camping-activity-7200000000000000000-AbCd', {
      platform: 'linkedin', kind: 'post', ownerKeys: ['linkedin.com/company/northwind-outfitters', 'linkedin.com/in/northwind-outfitters'],
    }],
    ['https://www.linkedin.com/pulse/how-pick-tent-trail-jane', { platform: 'linkedin', kind: 'post', ownerKeys: [] }],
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
    if (expected.ownerKeys !== undefined) expect(ref!.ownerKeys).toEqual(expected.ownerKeys)
  })

  it('returns null for a link on any other site, and for a value that is not a link', () => {
    expect(parseCitedSocialUrl('https://northwind-outfitters.example/tents')).toBeNull()
    expect(parseCitedSocialUrl('https://notreddit.com/r/campinggear')).toBeNull()
    expect(parseCitedSocialUrl('reddit.com/r/campinggear')).toBeNull()
  })

  // X wraps every outbound link in t.co and LinkedIn in lnkd.in, so a cited
  // one leads to a page on another site.
  it.each(['https://t.co/AbCdEf1234', 'https://lnkd.in/gAbCdEfG'])('does not read the outbound short link %s as a post', (link) => {
    expect(parseCitedSocialUrl(link)).toBeNull()
  })

  it('names a community and an account the way the platform writes them', () => {
    expect(parseCitedSocialUrl('https://www.reddit.com/r/CampingGear/comments/1abc2d/x/')!.community).toEqual({ key: 'reddit.com/r/campinggear', name: 'r/campinggear' })
    expect(parseCitedSocialUrl('https://twitter.com/SummitGear')!.account).toEqual({ key: 'x.com/summitgear', name: '@SummitGear' })
  })
})

describe('normalizeSourceOwnerPattern', () => {
  it.each([
    ['youtube.com/@NorthwindOutfitters', 'youtube.com/@northwindoutfitters'],
    ['https://www.youtube.com/@NorthwindOutfitters/?si=abc', 'youtube.com/@northwindoutfitters'],
    ['https://twitter.com/SummitGear', 'x.com/summitgear'],
    ['https://www.reddit.com/r/Northwind/', 'reddit.com/r/northwind'],
    // A pasted video or thread link takes its one cited form. A video id keeps
    // its case: two ids can differ by nothing else.
    ['https://youtu.be/mxqBK5TdsmA?t=42', 'youtube.com/watch?v=mxqBK5TdsmA'],
    ['https://old.reddit.com/r/CampingGear/comments/1ABC2D/best_tent/', 'reddit.com/r/campinggear/comments/1abc2d'],
    ['YouTube.com', 'youtube.com'],
  ])('writes %s as %s', (input, expected) => {
    expect(normalizeSourceOwnerPattern(input)).toBe(expected)
  })

  it.each([
    '', '   ', 'not a host', 'localhost', 'ftp://youtube.com/@a', 'https://user:pw@youtube.com/@a', 'youtube.com:8080/@a',
    // Only links on a social platform have an owner to assign.
    'trailreviews.example', 'files.sharedhost.example/summitgear', 'notyoutube.com/@northwind',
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
  it.each([
    ['reddit.com/r/northwind', 'reddit.com/r/northwind', true],
    ['reddit.com/r/northwind', 'reddit.com/r/northwind/comments/1abc2d', true],
    // A path boundary, never a name prefix.
    ['reddit.com/r/northwind', 'reddit.com/r/northwindfans', false],
    ['x.com/summitgear', 'x.com/summitgear?lang=en', true],
    // A pattern with a query names one link.
    ['youtube.com/watch?v=mxqbk5tdsma', 'youtube.com/watch?v=mxqbk5tdsma', true],
    ['youtube.com/watch?v=mxqbk5tdsm', 'youtube.com/watch?v=mxqbk5tdsma', false],
    // Two videos whose ids differ only by case.
    ['youtube.com/watch?v=mxqBK5TdsmA', 'youtube.com/watch?v=mxqBK5TdsmA', true],
    ['youtube.com/watch?v=mxqBK5TdsmA', 'youtube.com/watch?v=MXQbk5tDSMa', false],
    // Version 7.141.0 stored a one-video pattern all in lowercase: it still covers its video.
    ['youtube.com/watch?v=mxqbk5tdsma', 'youtube.com/watch?v=mxqBK5TdsmA', true],
    ['youtube.com/@summitgear', 'youtube.com/@summitgearfans/videos', false],
  ])('%s covers %s: %s', (pattern, key, expected) => {
    expect(sourceOwnerPatternCovers(pattern, key)).toBe(expected)
  })

  it('picks the longest pattern that covers any key', () => {
    // One thread in a competitor's community, claimed apart from the community.
    const rules = [{ pattern: 'reddit.com/r/summitgear' }, { pattern: 'reddit.com/r/summitgear/comments/1abc2d' }, { pattern: 'youtube.com/@northwindoutfitters' }]
    expect(matchSourceOwner(rules, ['reddit.com/r/summitgear/comments/1abc2d', 'reddit.com/r/summitgear'])?.pattern).toBe('reddit.com/r/summitgear/comments/1abc2d')
    expect(matchSourceOwner(rules, ['reddit.com/r/summitgear/comments/9zzz1', 'reddit.com/r/summitgear'])?.pattern).toBe('reddit.com/r/summitgear')
    expect(matchSourceOwner(rules, ['youtube.com/watch?v=mxqbk5tdsma'])).toBeNull()
  })

  const rules = [
    { pattern: 'youtube.com/@northwindoutfitters', owner: 'own' as const },
    { pattern: 'tiktok.com/@summitgear', owner: 'competitor' as const },
    { pattern: 'linkedin.com/company/northwind-outfitters', owner: 'own' as const },
  ]

  it('places a link by the account or community it names', () => {
    expect(resolveCitedSocialOwner(parseCitedSocialUrl('https://www.tiktok.com/@summitgear/video/7301234567890123456')!, rules))
      .toEqual({ owner: 'competitor', rule: rules[1] })
    expect(resolveCitedSocialOwner(parseCitedSocialUrl('https://www.linkedin.com/posts/northwind-outfitters_winter-activity-72-AbCd')!, rules))
      .toEqual({ owner: 'own', rule: rules[2] })
    // The link names its subreddit and no rule covers it: someone else's.
    expect(resolveCitedSocialOwner(parseCitedSocialUrl('https://www.reddit.com/r/CampingGear/comments/1abc2d/x/')!, rules))
      .toEqual({ owner: 'other', rule: null })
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
    expect(resolveCitedSocialOwner(parseCitedSocialUrl('https://www.youtube.com/watch?v=mxqBK5TdsmA')!, [rule])).toEqual({ owner: 'own', rule })
    expect(resolveCitedSocialOwner(parseCitedSocialUrl('https://www.youtube.com/watch?v=MXQbk5tDSMa')!, [rule])).toEqual({ owner: 'unknown', rule: null })
  })
})

describe('cleanCitedSourceText', () => {
  it.each([
    // A channel name as YouTube returned it, with a space after it.
    ['Trail Jane ', 'Trail Jane'],
    ['  Winter   camping\n checklist ', 'Winter camping checklist'],
    ['   ', null],
    ['', null],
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
    ['Best four season tent? : r/CampingGear', 'reddit', 'Best four season tent?'],
    ['Best four season tent? - Reddit', 'reddit', 'Best four season tent?'],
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

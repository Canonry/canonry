import { z } from 'zod'
import { metricsWindowSchema } from './analytics.js'
import { canonicalCitedUrl, citationUrlEntrySchema, citationUrlSortSchema, citedUrlHost } from './citation-urls.js'
import { queryClassFilterSchema } from './query-class.js'
import { ownValue } from './record.js'
import { SOCIAL_PLATFORM_DEFINITIONS, SocialPlatforms, socialPlatformLabel, socialPlatformSchema, type SocialPlatform } from './social-platform.js'

/**
 * What a cited social link points at. `page` is a link on a social platform
 * whose path names nothing more specific (a search page, a hashtag, a link
 * form this parser does not read).
 */
export const citedSocialKindSchema = z.enum(['thread', 'video', 'post', 'community', 'account', 'page'])
export type CitedSocialKind = z.infer<typeof citedSocialKindSchema>
export const CitedSocialKinds = citedSocialKindSchema.enum

/** A community (subreddit, Facebook group) or an account (channel, handle, company page). */
export const citedSocialGroupSchema = z.object({
  /** `host/path` in lowercase with no scheme: the form a source owner is written in, e.g. `reddit.com/r/hiking`, `youtube.com/@northwind`. */
  key: z.string(),
  /** How the platform writes it: `r/hiking`, `@northwind`, or the channel name from a lookup. */
  name: z.string(),
})
export type CitedSocialGroup = z.infer<typeof citedSocialGroupSchema>

export interface CitedSocialRef {
  platform: SocialPlatform
  kind: CitedSocialKind
  /** The link written one way (see `canonicalCitedUrl`). */
  url: string
  community: CitedSocialGroup | null
  /** The account the link itself names. A YouTube video link names none; a lookup adds it. */
  account: CitedSocialGroup | null
  /**
   * Keys a source owner may match besides the link: the community, the
   * account, or both spellings of a LinkedIn post's author. Empty when the
   * link does not say who could own it.
   */
  ownerKeys: string[]
}

/**
 * The hosts that serve each platform's pages. The first is the host its keys
 * are written with, so `twitter.com/acme` and `x.com/acme` are one account.
 * A platform's short-link hosts (redd.it, pin.it, fb.me) are left out: their
 * paths name no page this parser reads.
 */
const SOCIAL_SITE_HOSTS: Record<SocialPlatform, readonly string[]> = {
  instagram: ['instagram.com'],
  facebook: ['facebook.com', 'fb.com'],
  pinterest: ['pinterest.com'],
  linkedin: ['linkedin.com'],
  x: ['x.com', 'twitter.com'],
  youtube: ['youtube.com'],
  tiktok: ['tiktok.com'],
  reddit: ['reddit.com'],
  threads: ['threads.com', 'threads.net'],
  snapchat: ['snapchat.com'],
  nextdoor: ['nextdoor.com'],
  quora: ['quora.com'],
  shopmy: ['shopmy.us'],
  ltk: ['shopltk.com'],
}

/** Subdomains that serve the same pages as the platform's main site. Others (developers., business., help.) are not social pages. */
const SOCIAL_MIRROR_SUBDOMAINS: ReadonlySet<string> = new Set(['mobile', 'web', 'new', 'np', 'amp', 'music', 'touch', 'mbasic'])

/**
 * Short-link hosts that redirect to a page on another site: X wraps every
 * outbound link in t.co and LinkedIn in lnkd.in. A cited one is not a post on
 * the platform, so the cited social read leaves it to the cited pages read.
 * (A visit referred by one still comes from the platform, which is why the
 * shared platform list keeps them.)
 */
const OUTBOUND_SHORT_LINK_HOSTS: ReadonlySet<string> = new Set(['t.co', 'lnkd.in'])

function socialPlatformOfHost(host: string): { platform: SocialPlatform; mainSite: boolean } | null {
  if (OUTBOUND_SHORT_LINK_HOSTS.has(host)) return null
  const platform = SOCIAL_PLATFORM_DEFINITIONS
    .find((definition) => definition.domains.some((domain) => host === domain || host.endsWith(`.${domain}`)))?.platform
  if (!platform) return null
  const mainSite = SOCIAL_SITE_HOSTS[platform].some((site) => {
    if (host === site) return true
    if (!host.endsWith(`.${site}`)) return false
    const sub = host.slice(0, -site.length - 1)
    // A two-letter label is a country site (uk.linkedin.com, ca.pinterest.com).
    return SOCIAL_MIRROR_SUBDOMAINS.has(sub) || /^[a-z]{2}$/.test(sub)
  })
  return { platform, mainSite }
}

type ParsedPath = Partial<Pick<CitedSocialRef, 'kind' | 'community' | 'account' | 'ownerKeys'>>

function group(platform: SocialPlatform, path: string, name: string): CitedSocialGroup {
  return { key: `${SOCIAL_SITE_HOSTS[platform][0]!}/${path.toLowerCase()}`, name }
}

function owned(kind: CitedSocialKind, account: CitedSocialGroup): ParsedPath {
  return { kind, account, ownerKeys: [account.key] }
}

const HANDLE = /^[\w.-]{1,60}$/

const X_RESERVED: ReadonlySet<string> = new Set([
  'home', 'explore', 'search', 'hashtag', 'i', 'intent', 'share', 'settings', 'notifications', 'messages',
  'compose', 'login', 'signup', 'tos', 'privacy', 'about', 'download', 'jobs',
])
const INSTAGRAM_RESERVED: ReadonlySet<string> = new Set([
  'p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'about', 'developer', 'legal', 'directory', 'stories',
  'web', 'api', 'popular', 'challenge', 'emails', 'press', 'privacy', 'terms', 'static', 'graphql',
])
const FACEBOOK_RESERVED: ReadonlySet<string> = new Set([
  'groups', 'people', 'pages', 'watch', 'reel', 'share', 'events', 'marketplace', 'profile.php', 'permalink.php',
  'story.php', 'photo', 'photo.php', 'photos', 'video.php', 'login', 'help', 'policies', 'business', 'gaming',
  'hashtag', 'public', 'sharer', 'sharer.php', 'dialog', 'plugins', 'l.php', 'ads', 'notes', 'media', 'legal',
  'privacy', 'terms', 'stories', 'messages', 'search', 'fundraisers', 'donate', 'games', 'live', 'places',
])
const FACEBOOK_ITEMS: Readonly<Record<string, CitedSocialKind>> = { posts: 'post', photos: 'post', videos: 'video', reels: 'video' }

/** Path segments past the end of a link read as undefined, so every parser checks before it uses one. */
const PATH_PARSERS: Partial<Record<SocialPlatform, (segments: ReadonlyArray<string | undefined>, url: URL) => ParsedPath>> = {
  reddit: ([a, b, c, d]) => {
    if (a === 'r' && b) {
      const community = group('reddit', `r/${b}`, `r/${b.toLowerCase()}`)
      return { kind: c === 'comments' && d ? 'thread' : 'community', community, ownerKeys: [community.key] }
    }
    if ((a === 'user' || a === 'u') && b) {
      return owned(c === 'comments' && d ? 'thread' : 'account', group('reddit', `user/${b}`, `u/${b}`))
    }
    return a === 'comments' && b ? { kind: 'thread' } : {}
  },
  youtube: ([a, b], url) => {
    if (a === 'watch' && url.searchParams.has('v')) return { kind: 'video' }
    if (a?.startsWith('@') && a.length > 1) return owned('account', group('youtube', a, a))
    if ((a === 'channel' || a === 'c' || a === 'user') && b) return owned('account', group('youtube', `${a}/${b}`, b))
    return a === 'post' && b ? { kind: 'post' } : {}
  },
  tiktok: ([a, b, c]) => {
    if (!a?.startsWith('@') || a.length < 2) return {}
    return owned(b === 'video' && c ? 'video' : b === 'photo' && c ? 'post' : 'account', group('tiktok', a, a))
  },
  threads: ([a, b, c]) => {
    if (!a?.startsWith('@') || a.length < 2) return {}
    return owned(b === 'post' && c ? 'post' : 'account', group('threads', a, a))
  },
  x: ([a, b, c]) => {
    if (!a || X_RESERVED.has(a.toLowerCase()) || !/^\w{1,15}$/.test(a)) return {}
    return owned(b === 'status' && c ? 'post' : 'account', group('x', a, `@${a}`))
  },
  instagram: ([a, b, c]) => {
    if (!a) return {}
    const itemKind = (segment: string | undefined): CitedSocialKind | null =>
      segment === 'p' ? 'post' : segment === 'reel' || segment === 'reels' || segment === 'tv' ? 'video' : null
    const direct = itemKind(a)
    if (direct) return b ? { kind: direct } : {}
    if (INSTAGRAM_RESERVED.has(a.toLowerCase()) || !HANDLE.test(a)) return {}
    const nested = itemKind(b)
    return owned(nested && c ? nested : 'account', group('instagram', a, `@${a}`))
  },
  facebook: ([a, b, c, d]) => {
    if (!a) return {}
    const first = a.toLowerCase()
    if (first === 'groups' && b) {
      const community = group('facebook', `groups/${b}`, b)
      return { kind: (c === 'posts' || c === 'permalink') && d ? 'post' : 'community', community, ownerKeys: [community.key] }
    }
    if ((first === 'people' || first === 'pages') && b && c) return owned('account', group('facebook', `${first}/${b}/${c}`, b))
    if (first === 'watch' || first === 'reel') return { kind: 'video' }
    if (FACEBOOK_RESERVED.has(first) || !HANDLE.test(a)) return {}
    return owned((b && c && ownValue(FACEBOOK_ITEMS, b)) || 'account', group('facebook', a, a))
  },
  linkedin: ([a, b]) => {
    if (!a || !b) return {}
    if (a === 'company' || a === 'school' || a === 'showcase' || a === 'in') return owned('account', group('linkedin', `${a}/${b}`, b))
    if (a === 'posts') {
      // A post link opens with its author's public name, which is the slug of
      // a company page or of a member profile; the link does not say which.
      const author = b.includes('_') ? b.split('_')[0]!.toLowerCase() : ''
      return { kind: 'post', ownerKeys: author ? [`linkedin.com/company/${author}`, `linkedin.com/in/${author}`] : [] }
    }
    return a === 'pulse' || (a === 'feed' && b === 'update') ? { kind: 'post' } : {}
  },
}

/**
 * Reads a cited link on a social platform: the platform, what it points at,
 * and the community or account the link itself names. Returns null for a link
 * on any other site. Platforms are the shared `socialPlatformSchema` list.
 */
export function parseCitedSocialUrl(value: string): CitedSocialRef | null {
  const url = canonicalCitedUrl(value)
  if (!url) return null
  const parsed = new URL(url)
  const site = socialPlatformOfHost(parsed.hostname)
  if (!site) return null
  const ref: CitedSocialRef = { platform: site.platform, kind: 'page', url, community: null, account: null, ownerKeys: [] }
  const parser = site.mainSite ? PATH_PARSERS[site.platform] : undefined
  return parser ? { ...ref, ...parser(parsed.pathname.split('/').filter(Boolean), parsed) } : ref
}

/**
 * A cited link as a source-owner key: `host/path?query` with the platform's
 * host written one way. The host and path are lowercase (handles and
 * community names ignore case). The query keeps its case, because it carries
 * ids that do not: `watch?v=AbC` and `watch?v=aBc` are two YouTube videos.
 */
export function citedSourceKey(canonicalUrl: string): string {
  const rest = canonicalUrl.replace(/^https?:\/\//i, '')
  const queryStart = rest.indexOf('?')
  const location = (queryStart === -1 ? rest : rest.slice(0, queryStart)).toLowerCase()
  const query = queryStart === -1 ? '' : rest.slice(queryStart)
  const slash = location.indexOf('/')
  const host = slash === -1 ? location : location.slice(0, slash)
  const site = socialPlatformOfHost(host)
  return `${site?.mainSite ? SOCIAL_SITE_HOSTS[site.platform][0]! : host}${slash === -1 ? '' : location.slice(slash)}${query}`
}

export const SOURCE_OWNER_PATTERN_MAX_LENGTH = 300
export const SOURCE_OWNER_PATTERN_HINT = 'a channel, community, profile or post on a social platform, such as youtube.com/@northwind, reddit.com/r/northwind or linkedin.com/company/northwind'

/**
 * A source owner pattern written one way, or null when it is not a link on a
 * social platform: only cited social links have owners to assign (a site's
 * own domain already belongs to the project or to a tracked competitor).
 * Accepts a pasted link: the scheme, `www.`, tracking parameters and a
 * trailing slash are dropped, and a video or thread link takes its one cited
 * form, so a pattern always compares equal to the links it names.
 */
export function normalizeSourceOwnerPattern(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > SOURCE_OWNER_PATTERN_MAX_LENGTH || /\s/.test(trimmed)) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return null
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.port) return null
  const host = citedUrlHost(parsed.hostname)
  if (!host || !socialPlatformOfHost(host)) return null
  const url = canonicalCitedUrl(parsed.href)
  return url ? citedSourceKey(url) : null
}

/** True when a normalized pattern is a whole platform (`youtube.com`), which no one brand owns. */
export function isWholeSocialPlatformPattern(pattern: string): boolean {
  return !/[/?]/.test(pattern)
}

/**
 * Whether a source owner pattern covers a key: the same key, or a path under
 * it at a `/` or `?` boundary, so `reddit.com/r/acme` never covers
 * `reddit.com/r/acmefans`. A pattern that carries a query covers that one
 * link only. Version 7.141.0 stored such a pattern all in lowercase; one still
 * in that form covers its link whatever the case of the link's query.
 */
export function sourceOwnerPatternCovers(pattern: string, key: string): boolean {
  if (key === pattern) return true
  if (pattern.includes('?')) return pattern === pattern.toLowerCase() && key.toLowerCase() === pattern
  return key.startsWith(`${pattern}/`) || key.startsWith(`${pattern}?`)
}

/** The most specific rule (longest pattern) that covers any of the keys, or null. */
export function matchSourceOwner<T extends { pattern: string }>(rules: readonly T[], keys: readonly string[]): T | null {
  let best: T | null = null
  for (const rule of rules) {
    if (best && rule.pattern.length <= best.pattern.length) continue
    if (keys.some((key) => sourceOwnerPatternCovers(rule.pattern, key))) best = rule
  }
  return best
}

/** Who a source owner rule assigns a page, channel or community to. */
export const sourceOwnerSchema = z.enum(['own', 'competitor'])
export type SourceOwner = z.infer<typeof sourceOwnerSchema>
export const SourceOwners = sourceOwnerSchema.enum

/**
 * Who owns a cited social link. `other`: the link names its community or
 * account and no source owner covers it. `unknown`: nothing on record says
 * whose it is (a video whose channel was never looked up, a post link that
 * names no account), so it may still be the project's own or a competitor's.
 */
export const citedSocialOwnerSchema = z.enum(['own', 'competitor', 'other', 'unknown'])
export type CitedSocialOwner = z.infer<typeof citedSocialOwnerSchema>
export const CitedSocialOwners = citedSocialOwnerSchema.enum

export interface ResolvedCitedSocialOwner<T> {
  owner: CitedSocialOwner
  rule: T | null
}

/**
 * Who owns one cited link, from the project's source owners. `accountKey` is
 * the account a lookup stored for the link, when the link names none.
 */
export function resolveCitedSocialOwner<T extends { pattern: string; owner: SourceOwner }>(
  ref: CitedSocialRef,
  rules: readonly T[],
  accountKey: string | null = null,
): ResolvedCitedSocialOwner<T> {
  const ownerKeys = accountKey && !ref.ownerKeys.includes(accountKey) ? [...ref.ownerKeys, accountKey] : ref.ownerKeys
  const rule = matchSourceOwner(rules, [citedSourceKey(ref.url), ...ownerKeys])
  if (rule) return { owner: rule.owner, rule }
  return { owner: ownerKeys.length > 0 ? CitedSocialOwners.other : CitedSocialOwners.unknown, rule: null }
}

/**
 * Text a platform or an engine returned for a cited source (a title, a
 * channel name) as it is stored and shown: each run of whitespace is one
 * space and the ends are trimmed. Null when nothing is left.
 */
export function cleanCitedSourceText(value: string | null | undefined): string | null {
  return value?.replace(/\s+/g, ' ').trim() || null
}

/**
 * The title an engine returned with a cited source, without the platform's
 * own suffix (`... - YouTube`, `... : r/hiking`). Null when the value is not a
 * title: empty, a bare host (Gemini titles a source with its host), a link, or
 * the platform's generic page title.
 */
export function cleanCitedSourceTitle(title: string, platform: SocialPlatform): string | null {
  let text = cleanCitedSourceText(title) ?? ''
  if (!text || /^https?:\/\//i.test(text) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(text)) return null
  const label = socialPlatformLabel(platform).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const platformSuffix = new RegExp(`\\s*[-|:/\\u2013\\u2014]\\s*${label}$`, 'i')
  text = text
    .replace(/^r\/\w+ on Reddit:\s*/i, '')
    .replace(platformSuffix, '')
    .replace(/\s*[:|-]\s*r\/\w+$/i, '')
    .replace(platformSuffix, '')
    .trim()
  if (!text || text.toLowerCase() === socialPlatformLabel(platform).toLowerCase()) return null
  if (platform === SocialPlatforms.reddit && /heart of the internet/i.test(text)) return null
  return text
}

/** The title words a Reddit thread link carries after its id (`/comments/<id>/<slug>`), or null. Lowercase and cut short by Reddit. */
export function redditThreadLinkTitle(rawUrl: string): string | null {
  let path: string
  try {
    path = new URL(rawUrl.trim()).pathname
  } catch {
    return null
  }
  const slug = /\/comments\/[a-z0-9]+\/([^/]+)/i.exec(path)?.[1]
  if (!slug) return null
  let text: string
  try {
    text = decodeURIComponent(slug)
  } catch {
    text = slug
  }
  text = text.replace(/[_-]+/g, ' ').trim()
  return text && text !== 'comment' ? text : null
}

/** The public oEmbed record YouTube returns for one video. `author_url` is the channel link. */
export const youtubeOembedSchema = z.object({
  title: z.string(),
  author_name: z.string(),
  author_url: z.string(),
})
export type YoutubeOembed = z.infer<typeof youtubeOembedSchema>

/** One stored source owner. */
export const sourceOwnerDtoSchema = z.object({
  id: z.string(),
  /** `host/path` in lowercase with no scheme (see `normalizeSourceOwnerPattern`). Covers the link itself and every path under it. A pattern for one link keeps the case of the link's query, such as a YouTube video id. */
  pattern: z.string(),
  owner: sourceOwnerSchema,
  /** The tracked competitor's domain when `owner` is `competitor`; null for `own`. */
  competitorDomain: z.string().nullable(),
  /**
   * True when `owner` is `competitor` and the project no longer tracks
   * `competitorDomain`. A stale source owner stays on record and decides
   * nothing: the rows it covers read `other` or `unknown` until the competitor
   * is tracked again or the pattern is set to another owner.
   */
  stale: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type SourceOwnerDto = z.infer<typeof sourceOwnerDtoSchema>

export const sourceOwnersResponseSchema = z.object({
  owners: z.array(sourceOwnerDtoSchema),
  total: z.number().int().nonnegative(),
})
export type SourceOwnersResponse = z.infer<typeof sourceOwnersResponseSchema>

export const sourceOwnerSetRequestSchema = z.object({
  pattern: z.string().trim().min(1).max(SOURCE_OWNER_PATTERN_MAX_LENGTH),
  owner: sourceOwnerSchema,
  /** Required with `owner: competitor`: the domain of a competitor the project tracks. */
  competitor: z.string().trim().min(1).optional(),
}).strict()
export type SourceOwnerSetRequest = z.infer<typeof sourceOwnerSetRequestSchema>

export const citedSocialTitleSourceSchema = z.enum(['lookup', 'answer-source', 'link'])
export type CitedSocialTitleSource = z.infer<typeof citedSocialTitleSourceSchema>

export const citedSocialEntrySchema = citationUrlEntrySchema.omit({ domain: true, category: true, label: true }).extend({
  platform: socialPlatformSchema,
  platformLabel: z.string(),
  kind: citedSocialKindSchema,
  /** Null when no title is on record. */
  title: z.string().nullable(),
  /**
   * Where the title came from. `lookup`: the platform's own record.
   * `answer-source`: the title an engine returned with the source.
   * `link`: the words in the link, lowercase and often cut short.
   */
  titleSource: citedSocialTitleSourceSchema.nullable(),
  community: citedSocialGroupSchema.nullable(),
  account: citedSocialGroupSchema.nullable(),
  owner: citedSocialOwnerSchema,
  /** The tracked competitor's domain when `owner` is `competitor`. */
  ownerCompetitor: z.string().nullable(),
  /** The source owner pattern that decided `owner`; null for `other` and `unknown`. */
  ownerPattern: z.string().nullable(),
})
export type CitedSocialEntry = z.infer<typeof citedSocialEntrySchema>

export const citedSocialGroupTypeSchema = z.enum(['community', 'account'])

export const citedSocialResponseSchema = z.object({
  filters: z.object({
    window: metricsWindowSchema,
    platforms: z.array(socialPlatformSchema),
    owners: z.array(citedSocialOwnerSchema),
    /** With `owner=competitor`: only this tracked competitor's domain. */
    competitor: z.string().nullable(),
    provider: z.string().nullable(),
    queryClass: queryClassFilterSchema,
    /** Only answers to this query, matched on its exact text whatever the case; null for every query. */
    query: z.string().nullable(),
    newInLatest: z.boolean(),
    sort: citationUrlSortSchema,
  }),
  /** The latest sweep in scope, or null when no sweep is. A multi-location sweep is one sweep. */
  latestRun: z.object({ id: z.string(), createdAt: z.string() }).nullable(),
  /** Sweeps in scope: completed or partial, never probes, inside the window. */
  runCount: z.number().int().nonnegative(),
  /**
   * Answers in scope whose engine returns sources and whose pages were
   * captured. The denominator for every `answers` count. With `query`, only
   * that query's answers: zero means none of its answers is counted here
   * (none stored in scope, or none with captured pages), never that its
   * answers cite nothing.
   */
  answerTotal: z.number().int().nonnegative(),
  /**
   * Of `answerTotal`, the answers citing at least one row that matches the
   * filters, each counted once. The `answers` of `byPlatform`, `byOwner` and
   * `groups` can add up to more, because an answer that cites rows of two
   * entries counts under both.
   */
  answersCitingSocial: z.number().int().nonnegative(),
  sweepsWithPages: z.number().int().nonnegative(),
  /** Answers stored before page capture existed: their pages are unknown, never "cited nothing". Left out of every count. */
  answersPagesNotCaptured: z.number().int().nonnegative(),
  /** Answers whose page capture was partial or failed. Their captured pages count. */
  answersPagesIncomplete: z.number().int().nonnegative(),
  /** Answers left out because their query has no class for `queryClass`. */
  unclassifiedAnswers: z.number().int().nonnegative(),
  /**
   * Rows whose owner is `unknown`, counted before the `owner` and `competitor`
   * filters, so a read of `owner=own` still says how many rows could not be
   * placed.
   */
  ownerUnknown: z.number().int().nonnegative(),
  /** Of those, YouTube videos whose title and channel were never looked up. The lookup action fills them in. */
  lookupPending: z.number().int().nonnegative(),
  /** Of those, YouTube videos the lookup found no public record for. The lookup asks again only with `retryUnavailable`. */
  lookupUnavailable: z.number().int().nonnegative(),
  /**
   * Tracked competitors with no source owner in force, by domain. None of
   * their channels, communities or profiles is on record, so their posts read
   * `other` or `unknown` and an `owner=competitor` read cannot include them.
   * A project fact: no filter changes it.
   */
  competitorsWithoutSourceOwner: z.array(z.string()),
  /** Source owners left out of this read because their competitor is no longer tracked (`stale` in the source owners list). */
  staleSourceOwners: z.number().int().nonnegative(),
  /** Matching rows per platform. `answers` counts an answer once per platform, so the entries can add up to more than `answersCitingSocial`. */
  byPlatform: z.array(z.object({
    platform: socialPlatformSchema,
    label: z.string(),
    posts: z.number().int().nonnegative(),
    answers: z.number().int().nonnegative(),
  })),
  /** Matching rows per owner, one entry per tracked competitor. `answers` counts an answer once per entry, so the entries can add up to more than `answersCitingSocial`. */
  byOwner: z.array(z.object({
    owner: citedSocialOwnerSchema,
    competitor: z.string().nullable(),
    posts: z.number().int().nonnegative(),
    answers: z.number().int().nonnegative(),
  })),
  /** Communities and accounts behind the matching rows, most answers first, capped at `CITED_SOCIAL_GROUP_LIMIT`. */
  groups: z.array(z.object({
    type: citedSocialGroupTypeSchema,
    key: z.string(),
    name: z.string(),
    platform: socialPlatformSchema,
    owner: citedSocialOwnerSchema,
    ownerCompetitor: z.string().nullable(),
    posts: z.number().int().nonnegative(),
    answers: z.number().int().nonnegative(),
  })),
  /** Communities and accounts behind the matching rows, before the cap. */
  groupTotal: z.number().int().nonnegative(),
  /** Rows that match, across all pages. */
  total: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
  truncated: z.boolean(),
  /** Pass as `cursor`, with the same filters, for the next page; null on the last page. */
  nextCursor: z.string().nullable(),
  posts: z.array(citedSocialEntrySchema),
})
export type CitedSocialResponse = z.infer<typeof citedSocialResponseSchema>

export const CITED_SOCIAL_GROUP_LIMIT = 50
export const CITED_SOCIAL_LOOKUP_DEFAULT_LIMIT = 50
export const CITED_SOCIAL_LOOKUP_MAX_LIMIT = 200

/** What `platform` accepts: one platform or a comma-separated list. */
export const CITED_SOCIAL_PLATFORM_HINT = `one or more (comma-separated) of: ${socialPlatformSchema.options.join(', ')}`
export const CITED_SOCIAL_OWNER_HINT = `one or more (comma-separated) of: ${citedSocialOwnerSchema.options.join(', ')}`

function parseList<T extends string>(value: string, schema: z.ZodType<T>): T[] | null {
  const members: T[] = []
  for (const member of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = schema.safeParse(member)
    if (!parsed.success) return null
    if (!members.includes(parsed.data)) members.push(parsed.data)
  }
  return members.length > 0 ? members : null
}

/** Parses `platform`: each platform once, in the order given, or null when empty or unknown. */
export function parseCitedSocialPlatforms(value: string): SocialPlatform[] | null {
  return parseList(value, socialPlatformSchema)
}

/** Parses `owner`: each owner once, in the order given, or null when empty or unknown. */
export function parseCitedSocialOwners(value: string): CitedSocialOwner[] | null {
  return parseList(value, citedSocialOwnerSchema)
}

export const citedSocialLookupRequestSchema = z.object({
  /** Videos to look up in this call, most cited first. */
  limit: z.number().int().min(1).max(CITED_SOCIAL_LOOKUP_MAX_LIMIT).optional(),
  /**
   * Also ask again about videos stored as unavailable, after the videos with
   * no record, least recently asked first. Without it a stored `unavailable`
   * record is never asked again.
   */
  retryUnavailable: z.boolean().optional(),
}).strict()
export type CitedSocialLookupRequest = z.infer<typeof citedSocialLookupRequestSchema>

export const citedSocialLookupResponseSchema = z.object({
  /** Cited YouTube videos with no stored record before this call. */
  pending: z.number().int().nonnegative(),
  /** Cited YouTube videos stored as unavailable before this call. Asked again only with `retryUnavailable`. */
  storedUnavailable: z.number().int().nonnegative(),
  /** Videos this call asked YouTube about. */
  attempted: z.number().int().nonnegative(),
  /** Of `attempted`, videos that were stored as unavailable. Zero without `retryUnavailable`. */
  retried: z.number().int().nonnegative(),
  /** Title and channel stored. */
  found: z.number().int().nonnegative(),
  /** YouTube answered that it has no public record of the video (removed, private, or embedding turned off). Stored, so it is not asked again unless `retryUnavailable` is set. */
  unavailable: z.number().int().nonnegative(),
  /** The request failed (network, rate limit, server error) or YouTube refused the request itself. Nothing stored; the next call asks again. */
  failed: z.number().int().nonnegative(),
  /** Videos still without a record after this call. */
  remaining: z.number().int().nonnegative(),
})
export type CitedSocialLookupResponse = z.infer<typeof citedSocialLookupResponseSchema>

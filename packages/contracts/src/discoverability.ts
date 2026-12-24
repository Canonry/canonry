import { z } from 'zod'

/**
 * Local discoverability signals for a URL that is already in a sitemap
 * (issue #357). These are independent of what GSC or Bing report: a URL can
 * sit in the sitemap telling engines to index it while the site's own
 * robots.txt, meta robots tag or X-Robots-Tag header blocks indexing.
 */
export const localBlockReasonSchema = z.enum(['robots-disallow', 'meta-noindex', 'x-robots-tag-noindex'])
export type LocalBlockReason = z.infer<typeof localBlockReasonSchema>
export const LocalBlockReasons = localBlockReasonSchema.enum

/** The search crawler a sweep reads the signals for: Googlebot on a GSC run, Bingbot on a Bing run. */
export const searchCrawlerSchema = z.enum(['googlebot', 'bingbot'])
export type SearchCrawler = z.infer<typeof searchCrawlerSchema>
export const SearchCrawlers = searchCrawlerSchema.enum

export interface LocalBlockCheck {
  /** Null when a signal could not be read and none of the others blocks. Never "not blocked". */
  localBlocked: boolean | null
  localBlockReason: LocalBlockReason | null
}

/**
 * Whether the site blocks a URL, from its three signals. Each is null when it
 * could not be read. One proven block is enough, but "not blocked" needs all
 * three read.
 */
export function localBlockState(
  robotsDisallowed: boolean | null,
  metaNoindex: boolean | null,
  headerNoindex: boolean | null,
): boolean | null {
  if (robotsDisallowed === true || metaNoindex === true || headerNoindex === true) return true
  if (robotsDisallowed === null || metaNoindex === null || headerNoindex === null) return null
  return false
}

/** The strongest blocking signal. robots.txt comes first because it stops the crawl itself. */
export function strongestLocalBlock(
  robotsDisallowed: boolean | null,
  metaNoindex: boolean | null,
  headerNoindex: boolean | null,
): LocalBlockReason | null {
  if (robotsDisallowed === true) return LocalBlockReasons['robots-disallow']
  if (metaNoindex === true) return LocalBlockReasons['meta-noindex']
  if (headerNoindex === true) return LocalBlockReasons['x-robots-tag-noindex']
  return null
}

/** The BLOCKED cell of an inspection table: the blocking signal, `No`, or `?` when it is not known. */
export function localBlockLabel(blocked: boolean | null, reason: LocalBlockReason | null): string {
  if (blocked === null) return '?'
  if (!blocked) return 'No'
  if (reason === LocalBlockReasons['robots-disallow']) return 'robots'
  if (reason === LocalBlockReasons['meta-noindex']) return 'meta'
  if (reason === LocalBlockReasons['x-robots-tag-noindex']) return 'header'
  return 'Yes'
}

// ── robots.txt (RFC 9309) ───────────────────────────────────────────────

export interface RobotsRule {
  /** Pattern from the `Allow:` / `Disallow:` line, `*` and trailing `$` kept. */
  pattern: string
  allow: boolean
}

export interface RobotsGroup {
  /** Lowercased product tokens from the `User-agent:` lines (`*` included). */
  userAgents: string[]
  rules: RobotsRule[]
}

/** `Googlebot/2.1` names the product `googlebot`; a version or comment after it is ignored. */
function productToken(value: string): string {
  if (value.startsWith('*')) return '*'
  return /^[a-z_-]*/iu.exec(value)![0].toLowerCase()
}

/** Percent-encode what a URL would, so `/café` in the file matches `/caf%C3%A9` in the address. */
function normalizeEscapes(value: string): string {
  return value
    .replace(/\P{ASCII}+/gu, encodeURIComponent)
    .replace(/%[0-9a-f]{2}/giu, (escape) => escape.toUpperCase())
}

/**
 * Parse a robots.txt body into groups. A `User-agent:` line after any rule
 * starts a new group, an empty `Disallow:` included: it allows everything, so
 * its group stays, with no rule. Other fields (`Sitemap:`, `Crawl-delay:`)
 * and rules before the first `User-agent:` are ignored.
 */
export function parseRobotsTxt(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = []
  let current: RobotsGroup | null = null
  let sawRule = false
  for (const rawLine of text.replace(/^\uFEFF/u, '').split(/\r\n|\r|\n/u)) {
    const line = rawLine.split('#')[0]!
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const field = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (field === 'user-agent') {
      if (current === null || sawRule) {
        current = { userAgents: [], rules: [] }
        groups.push(current)
        sawRule = false
      }
      current.userAgents.push(productToken(value))
    } else if ((field === 'allow' || field === 'disallow') && current !== null) {
      sawRule = true
      if (value !== '') current.rules.push({ pattern: normalizeEscapes(value), allow: field === 'allow' })
    }
  }
  return groups
}

/** Greedy wildcard match. It never backtracks, so a hostile pattern stays linear. */
function matchesRobotsPattern(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const [prefix, ...rest] = (anchored ? pattern.slice(0, -1) : pattern).split('*')
  if (!path.startsWith(prefix!)) return false
  let at = prefix!.length
  if (rest.length === 0) return !anchored || at === path.length
  const last = anchored ? rest.pop()! : ''
  for (const part of rest) {
    const found = path.indexOf(part, at)
    if (found === -1) return false
    at = found + part.length
  }
  return path.length - last.length >= at && path.endsWith(last)
}

/**
 * Whether robots.txt disallows `url` for `crawler`. The groups naming the
 * crawler apply together; the `*` groups apply only when none names it. The
 * longest matching rule wins, and `Allow:` wins a tie.
 */
export function isDisallowedByRobots(groups: readonly RobotsGroup[], url: string, crawler: SearchCrawler): boolean {
  const parsed = URL.parse(url)
  if (parsed === null) return false
  const path = normalizeEscapes(`${parsed.pathname}${parsed.search}`)
  const named = groups.filter((group) => group.userAgents.includes(crawler))
  const applicable = named.length > 0 ? named : groups.filter((group) => group.userAgents.includes('*'))
  let best: RobotsRule | null = null
  for (const rule of applicable.flatMap((group) => group.rules)) {
    if (!matchesRobotsPattern(rule.pattern, path)) continue
    const longer = best === null || rule.pattern.length > best.pattern.length
    if (longer || (rule.allow && rule.pattern.length === best!.pattern.length)) best = rule
  }
  return best !== null && !best.allow
}

// ── meta robots and X-Robots-Tag ────────────────────────────────────────

function hasNoindexToken(directives: string): boolean {
  return directives.toLowerCase().split(/[,\s]+/u).some((token) => token === 'noindex' || token === 'none')
}

/** Elements whose content is text, so a `<meta>` written inside one is not a tag. */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set(['script', 'style', 'title', 'textarea', 'noscript', 'iframe', 'xmp', 'noembed', 'noframes'])

/** Read one tag's attributes from `at`, or null when the page ends inside the tag. */
function readAttributes(html: string, at: number): { attrs: Map<string, string>; end: number } | null {
  const attrs = new Map<string, string>()
  const gap = /[\s/]*/uy
  const attrName = /[^\s/>][^\s/>=]*/uy
  const equals = /\s*=\s*/uy
  const bare = /[^\s>]*/uy
  const read = (pattern: RegExp): string | null => {
    pattern.lastIndex = at
    const text = pattern.exec(html)?.[0] ?? null
    if (text !== null) at = pattern.lastIndex
    return text
  }
  for (;;) {
    read(gap)
    if (at >= html.length) return null
    if (html[at] === '>') return { attrs, end: at + 1 }
    const key = read(attrName)!.toLowerCase()
    let value = ''
    if (read(equals) !== null) {
      const quote = html[at]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1)
        if (close === -1) return null
        value = html.slice(at + 1, close)
        at = close + 1
      } else {
        value = read(bare)!
      }
    }
    // The first of a repeated attribute counts, as in a browser.
    if (!attrs.has(key)) attrs.set(key, value)
  }
}

/**
 * Attributes of every `<meta>` tag a browser would see. One pass that never
 * goes back over the page: it runs on up to 2 MB a stranger wrote, where a
 * whole-tag regular expression can block the process for minutes.
 */
function metaTags(html: string): Map<string, string>[] {
  const tags: Map<string, string>[] = []
  const tagName = /<(\/?)([a-z][^\s/>]*)/iuy
  const commentEnd = /--!?>/gu
  let templates = 0
  let at = html.indexOf('<')
  while (at !== -1) {
    tagName.lastIndex = at
    const tag = tagName.exec(html)
    if (tag) {
      const name = tag[2]!.toLowerCase()
      const read = readAttributes(html, tagName.lastIndex)
      if (!read) break
      at = read.end
      if (name === 'template') templates = Math.max(0, templates + (tag[1] ? -1 : 1))
      else if (!tag[1] && name === 'meta' && templates === 0) tags.push(read.attrs)
      else if (!tag[1] && TEXT_ELEMENTS.has(name)) {
        const close = new RegExp(`</${name}(?=[\\s/>])`, 'giu')
        close.lastIndex = at
        at = close.exec(html)?.index ?? html.length
      }
    } else if (html.startsWith('<!--', at)) {
      // `<!-->` and `<!--->` are whole comments, so the end may overlap the start.
      commentEnd.lastIndex = html.startsWith('>', at + 4) || html.startsWith('->', at + 4) ? at + 2 : at + 4
      if (!commentEnd.test(html)) break
      at = commentEnd.lastIndex
    } else {
      at += 1
    }
    at = html.indexOf('<', at)
  }
  return tags
}

function decodeNumericEntities(value: string): string {
  return value.replace(/&#(?:x([0-9a-f]+)|(\d+));?/giu, (_all, hex: string | undefined, decimal: string) =>
    String.fromCharCode(hex ? Number.parseInt(hex, 16) : Number(decimal)))
}

/** Whether a `<meta name="robots">` tag, or one naming `crawler`, asks for noindex. */
export function hasMetaNoindex(html: string, crawler: SearchCrawler): boolean {
  return metaTags(html).some((attrs) => {
    const name = attrs.get('name')?.trim().toLowerCase()
    return (name === 'robots' || name === crawler) && hasNoindexToken(decodeNumericEntities(attrs.get('content') ?? ''))
  })
}

/** Directives that carry their own colon, so `max-snippet: 20` is not read as a crawler name. */
const VALUED_DIRECTIVES: ReadonlySet<string> = new Set(['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview'])

/**
 * Whether an `X-Robots-Tag` value asks `crawler` for noindex. A crawler name
 * scopes the directives after it until the next name. Repeated headers arrive
 * joined by commas, so in `bingbot: nofollow, noindex` the noindex may be
 * Bingbot's or a second header for everyone: null for any other crawler.
 */
export function hasXRobotsNoindex(header: string | null, crawler: SearchCrawler): boolean | null {
  let scope: string | null = null
  let ambiguous = false
  for (const part of (header ?? '').split(',')) {
    const prefix = /^\s*([\w-]+)\s*:/u.exec(part)
    const named = prefix !== null && !VALUED_DIRECTIVES.has(prefix[1]!.toLowerCase())
    if (named) scope = prefix[1]!.toLowerCase()
    if (!hasNoindexToken(named ? part.slice(prefix[0].length) : part)) continue
    if (scope === null || scope === crawler) return true
    if (!named) ambiguous = true
  }
  return ambiguous ? null : false
}

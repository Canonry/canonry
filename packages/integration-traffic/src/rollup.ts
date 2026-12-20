import type { AiReferralTrafficClass, NormalizedTrafficRequest, SocialPlatform } from '@canonry/canonry-contracts'
import { AiReferralTrafficClasses, hostOf, isLocationRedirectStatus, JOURNEY_LOOKBACK_DAYS, JOURNEY_VISIT_IDLE_MINUTES } from '@canonry/canonry-contracts'
import { AgentTrustLevels } from '@canonry/canonry-contracts'
import { withScannerBurst } from './agent-trust.js'
import { browserAgentRequestKind, countsAsAiUserFetchHit } from './browser-agents.js'
import { classifyAiReferral, classifyAiUserFetch, classifyCrawler, classifySocialReferral, isSelfTraffic, socialVisitIdentity } from './classifier.js'
import { isStepReferer, siteDomainHosts } from './journey.js'
import { findScannerBurstsInBatch } from './scanner-bursts.js'
import type {
  AiReferralEventHourlyBucket,
  AiReferralEvidenceType,
  AiUserFetchEventHourlyBucket,
  AiUserFetchLikelyFakeHourlyBucket,
  BuildTrafficProbeReportOptions,
  ClassifiedAiReferral,
  ClassifiedSocialReferral,
  CrawlerEventHourlyBucket,
  SocialReferralEventHourlyBucket,
  SocialReferralEvidenceType,
  TrafficProbeReport,
  UnrecognizedAgentEventHourlyBucket,
} from './types.js'
import { unrecognizedAgentName } from './unlisted-agents.js'

const DEFAULT_SAMPLE_LIMIT = 25
// Bounds what a burst of random user agents can write per batch; the busiest
// names are kept.
const MAX_UNRECOGNIZED_AGENT_NAMES = 200
const DEFAULT_AI_REFERRAL_SESSION_WINDOW_MS = 60_000
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LONG_HEX_SEGMENT = /^[0-9a-f]{16,}$/i
const NUMERIC_SEGMENT = /^\d+$/
const ASSET_EXTENSION_PATTERN = /\.(?:avif|bmp|css|gif|ico|jpe?g|js|json|map|mjs|mp4|otf|png|svg|webm|webmanifest|woff2?|xml)$/i
const ASSET_PATH_PREFIXES = [
  '/_next/static/',
  '/assets/',
  '/build/',
  '/dist/',
  '/fonts/',
  '/images/',
  '/img/',
  '/static/',
]

interface AiReferralSession {
  tsHour: string
  operator: string
  product: string
  sourceDomain: string
  evidenceType: AiReferralEvidenceType
  landingPathNormalized: string
  status: number | null
  trafficClass: AiReferralTrafficClass
}

interface SocialReferralSession {
  tsHour: string
  platform: SocialPlatform
  sourceDomain: string
  evidenceType: SocialReferralEvidenceType
  landingPathNormalized: string
  status: number | null
  trafficClass: AiReferralTrafficClass
}

export function normalizeTrafficPathPattern(path: string): string {
  const cleanPath = path.trim() || '/'
  const pathOnly = cleanPath.split('?')[0] || '/'
  const segments = pathOnly.split('/').map((segment) => {
    if (!segment) return segment
    if (UUID_SEGMENT.test(segment) || LONG_HEX_SEGMENT.test(segment) || NUMERIC_SEGMENT.test(segment)) {
      return ':id'
    }
    return segment
  })
  const normalized = segments.join('/')
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

/** The origin a bare path is read against. Reserved (RFC 6761), never fetched. */
const PATH_ONLY_ORIGIN = 'http://path.invalid'

/**
 * The ASCII characters a link may carry raw inside a path segment: those
 * WHATWG URL parsing leaves as they are, less `/` and `%`. Read from the
 * parser, so an escape decoded to one of them meets the raw form however the
 * runtime's parser treats the rest.
 */
const RAW_PATH_CHARACTERS: ReadonlySet<string> = new Set(
  Array.from({ length: 0x7e - 0x20 }, (_, offset) => String.fromCharCode(0x21 + offset))
    .filter((character) => character !== '/' && character !== '%'
      && new URL(`${PATH_ONLY_ORIGIN}/a${character}b`).pathname === `/a${character}b`),
)
const UTF8_BYTES = new TextEncoder()
const ESCAPED_BYTE = /^%[0-9a-f]{2}$/iu
const escapeByte = (byte: number) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`

/**
 * The character whose well-formed UTF-8 bytes start at `bytes[index]`, with
 * how many bytes it takes, or null when no character starts there (RFC 3629:
 * no overlong form, surrogate or code point past U+10FFFF). Checked byte by
 * byte, never by a decoder that throws, so a long run of stray bytes costs
 * no more than text. Each character is read on its own, so a byte order mark
 * is kept wherever it sits.
 */
function utf8CharacterAt(bytes: readonly number[], index: number): { character: string; length: number } | null {
  const lead = bytes[index]!
  // The second byte's range narrows after E0, ED, F0 and F4.
  const [length, low, high] = lead >= 0xc2 && lead <= 0xdf ? [2, 0x80, 0xbf]
    : lead === 0xe0 ? [3, 0xa0, 0xbf]
    : lead === 0xed ? [3, 0x80, 0x9f]
    : lead >= 0xe1 && lead <= 0xef ? [3, 0x80, 0xbf]
    : lead === 0xf0 ? [4, 0x90, 0xbf]
    : lead === 0xf4 ? [4, 0x80, 0x8f]
    : lead >= 0xf1 && lead <= 0xf3 ? [4, 0x80, 0xbf]
    : [0, 0, 0]
  if (length === 0 || index + length > bytes.length) return null
  let codePoint = lead & (0xff >> (length + 1))
  for (let offset = 1; offset < length; offset += 1) {
    const byte = bytes[index + offset]!
    if (offset === 1 ? byte < low || byte > high : byte < 0x80 || byte > 0xbf) return null
    codePoint = (codePoint << 6) | (byte & 0x3f)
  }
  return { character: String.fromCodePoint(codePoint), length }
}

/** Text with every character a link may not carry raw escaped as UTF-8 bytes. */
function escapePathText(text: string): string {
  let escaped = ''
  for (const character of text) {
    if (character === '/' || RAW_PATH_CHARACTERS.has(character)) escaped += character
    else for (const byte of UTF8_BYTES.encode(character)) escaped += escapeByte(byte)
  }
  return escaped
}

/**
 * One spelling of a parsed (so ASCII) path, however its escapes were written:
 * an escape of a character a link may carry raw is that character (`%7E` is
 * `~`, `%27` is `'`), escaped UTF-8 text is decoded and put in Unicode NFC
 * with the raw text around it (`cafe%CC%81` is `caf%C3%A9`), and every other
 * byte keeps an upper-case escape. `%2F`, `%3F`, `%23` and `%25` stay
 * escaped, so decoding never splits a segment, ends the path or starts an
 * escape; a lone `%` is `%25`. A byte that is not part of a UTF-8 character
 * stays escaped, and the text beside it is still decoded (`e%CC%81%FF` is
 * `%C3%A9%FF`); a byte order mark is text like any other, kept where it is.
 */
function canonicalPathEscapes(path: string): string {
  let written = ''
  let text = ''
  let utf8Run: number[] = []
  const keepEscaped = (escapes: string) => {
    written += escapePathText(text.normalize('NFC')) + escapes
    text = ''
  }
  const closeUtf8Run = () => {
    for (let index = 0; index < utf8Run.length;) {
      const decoded = utf8CharacterAt(utf8Run, index)
      if (decoded === null) {
        keepEscaped(escapeByte(utf8Run[index]!))
        index += 1
      } else {
        text += decoded.character
        index += decoded.length
      }
    }
    utf8Run = []
  }
  for (let index = 0; index < path.length;) {
    const escape = path.slice(index, index + 3)
    if (ESCAPED_BYTE.test(escape)) {
      index += 3
      const byte = Number.parseInt(escape.slice(1), 16)
      if (byte >= 0x80) {
        utf8Run.push(byte)
        continue
      }
      closeUtf8Run()
      const character = String.fromCharCode(byte)
      if (RAW_PATH_CHARACTERS.has(character)) text += character
      else keepEscaped(escapeByte(byte))
      continue
    }
    closeUtf8Run()
    text += path[index]
    index += 1
  }
  closeUtf8Run()
  keepEscaped('')
  return written
}

/**
 * The page a stored traffic path or a cited URL names, written one way so the
 * two can be joined: the host, query string and fragment are dropped, number,
 * long hex and UUID segments become `:id` (`normalizeTrafficPathPattern`, as
 * stored traffic paths already are), and a trailing slash is dropped. So
 * `https://acme.example/blog/2024/launch/?utm_source=x`, `/blog/2024/launch`
 * and the stored `/blog/:id/launch/` are all `/blog/:id/launch`. Case counts,
 * as it does in stored paths. A path and a URL are escaped one way however
 * they were written (`canonicalPathEscapes`): `/café`,
 * `https://acme.example/café`, `/caf%c3%a9` and the decomposed `/cafe%CC%81`
 * are all `/caf%C3%A9`, and `/%7Eteam` is `/~team`. A path is read as a link
 * is (WHATWG URL parsing): dot segments resolve, escaped ones too (`/a/../b`
 * and `/%2e%2e/b` are `/b`, a probe for `/..` is `/`, the page a server
 * answers it with), a backslash is a slash, and tabs and newlines are
 * dropped. White space at either end is dropped as `String.trim` reads it,
 * as every caller trims a cited link, a stored path or a `path` filter, so a
 * no-break space or byte order mark there goes too; written escaped, it is
 * text and stays. Null for a URL that is not http(s) and for a value that is
 * neither a URL nor a path; a value that starts with `/` always has a key.
 */
export function trafficPagePath(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  let url: URL
  try {
    // A path is appended to the origin as text, not resolved as a reference,
    // so `//double/slash` stays a path instead of naming a host.
    url = new URL(trimmed.startsWith('/') ? `${PATH_ONLY_ORIGIN}${trimmed}` : trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const normalized = normalizeTrafficPathPattern(canonicalPathEscapes(url.pathname))
  return normalized.length > 1 ? normalized.replace(/\/+$/u, '') || '/' : normalized
}

function hourBucket(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  date.setUTCMinutes(0, 0, 0)
  return date.toISOString()
}

function sessionWindowBucket(value: string, windowMs: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Date(Math.floor(date.getTime() / windowMs) * windowMs).toISOString()
}

function sameHost(a: string | null, b: string | null): boolean {
  const normalizedA = hostOf(a)
  const normalizedB = hostOf(b)
  return !!normalizedA && !!normalizedB && normalizedA === normalizedB
}

function pathFromSameOriginReferer(event: NormalizedTrafficRequest): string | null {
  if (!event.referer) return null
  try {
    const refererUrl = new URL(event.referer)
    if (!sameHost(refererUrl.hostname, event.host)) return null
    return refererUrl.pathname || '/'
  } catch {
    return null
  }
}

function resolveAiReferralLandingPath(
  event: NormalizedTrafficRequest,
  evidenceType: AiReferralEvidenceType | SocialReferralEvidenceType,
): string {
  if (evidenceType === 'referer-utm') {
    const refererPath = pathFromSameOriginReferer(event)
    if (refererPath) return normalizeTrafficPathPattern(refererPath)
  }
  return normalizeTrafficPathPattern(event.path)
}

function isLikelySubresourcePath(path: string): boolean {
  const cleanPath = path.split('?')[0] || '/'
  return ASSET_PATH_PREFIXES.some(prefix => cleanPath.startsWith(prefix)) ||
    ASSET_EXTENSION_PATTERN.test(cleanPath)
}

/** One visitor's IP and user agent, or null when the request reports neither. Never stored. */
function batchActorKey(event: NormalizedTrafficRequest): string | null {
  const remoteIp = event.remoteIp?.trim()
  const userAgent = event.userAgent?.trim()
  return remoteIp || userAgent ? `${remoteIp ?? 'unknown-ip'}\t${userAgent ?? 'unknown-ua'}` : null
}

function actorKey(event: NormalizedTrafficRequest): string {
  return batchActorKey(event) ?? `event:${event.eventId}`
}

/**
 * How long an AI arrival covers its visitor's later same-site requests that
 * still carry the engine's utm: the journeys' lookback. Within it such a
 * request is a step of that arrival, not another arrival.
 */
export const AI_REFERRAL_LOOKBACK_MS = JOURNEY_LOOKBACK_DAYS * 24 * 60 * 60_000

/**
 * How far after an outside landing a stored stand-in (below) can be and still
 * be that landing's own visit: the journeys' visit idle window.
 */
export const AI_REFERRAL_SAME_VISIT_MS = JOURNEY_VISIT_IDLE_MINUTES * 60_000

/** One AI arrival remembered for a visitor and engine. */
export interface AiReferralArrival {
  /** When it arrived (epoch ms). */
  at: number
  /**
   * A same-site request counted as the arrival because no landing was known
   * before it: the cached-site case, or a later request that reached ingest
   * before its own landing did.
   */
  standIn: boolean
}

/** A remembered arrival covers a later same-site step within the caller's window. */
function arrivalCoversStep(arrivedAt: number, stepAt: number, lookback: number): boolean {
  return arrivedAt <= stepAt && stepAt - arrivedAt <= lookback
}

/** Only a stand-in seen out of order can absorb an outside landing. */
function standInCoversLanding(arrival: AiReferralArrival, landingAt: number, visitMs: number): boolean {
  return arrival.standIn && arrival.at >= landingAt && arrival.at - landingAt <= visitMs
}

export interface FindAiReferralFollowOnsOptions {
  /**
   * The visitor behind a request and the engine that sent it (its IP, user
   * agent and the referral's product), or null to leave the request alone.
   * One engine's arrival never covers another engine's requests.
   */
  actorKey: (event: NormalizedTrafficRequest, product: string) => string | null
  /** The arrivals stored for each visitor this batch names, from earlier batches. */
  known?: (actors: readonly string[]) => ReadonlyMap<string, readonly AiReferralArrival[]>
  /** The project's own domains. A referer on them, or on the request's own host, is a step. */
  siteDomains?: readonly string[]
  lookbackMs?: number
}

export interface AiReferralFollowOns {
  /** AI-referral requests that are steps of an arrival already counted, never counted as arrivals. */
  eventIds: Set<string>
  /** The arrivals this batch counted, by visitor, oldest first. */
  arrivals: Map<string, AiReferralArrival[]>
}

/**
 * Which AI-referral requests are arrivals, by the journeys' rule. A request
 * whose referer is outside the site (the AI engine's page, or none) is an
 * arrival. A request with a same-site referer (`isStepReferer`) that still
 * carries the engine's utm, on its own URL or its referer's, is a later page,
 * asset or API call of a visitor already on the site: the landing page's tags
 * ride every request the visit makes. It is a step of any arrival of that
 * visitor from the same engine within `lookbackMs` before it, in this batch or
 * a stored earlier one (`known`), and otherwise it stands in for the landing:
 * a site whose pages a cache serves before the logs see them shows only these
 * requests. Only requests that open a session count (static files are never a
 * landing), and a Location redirect is a hop, never the arrival: it covers
 * nothing, and a same-site one is always a step. At the same instant an
 * arrival from outside comes before a step.
 *
 * Ingest does not always see a visit in order (concurrent one-event pushes, a
 * Queue that reorders). When a stored stand-in falls within
 * `AI_REFERRAL_SAME_VISIT_MS` after an outside landing, it was that landing's
 * own later request reaching ingest first, so the visit is already counted
 * and the landing is not counted again.
 */
export function findAiReferralFollowOns(
  events: readonly NormalizedTrafficRequest[],
  options: FindAiReferralFollowOnsOptions,
): AiReferralFollowOns {
  const lookbackMs = options.lookbackMs ?? AI_REFERRAL_LOOKBACK_MS
  const siteHosts = siteDomainHosts(options.siteDomains)
  const candidates: Array<{ eventId: string, actor: string, at: number, step: boolean, hop: boolean }> = []
  for (const event of events) {
    if (isSelfTraffic(event)) continue
    const referral = classifyAiReferral(event)
    if (!referral || isLikelySubresourcePath(resolveAiReferralLandingPath(event, referral.evidenceType))) continue
    const at = Date.parse(event.observedAt)
    const actor = options.actorKey(event, referral.product)
    if (!Number.isFinite(at) || actor === null) continue
    const hop = event.status !== null && isLocationRedirectStatus(event.status)
    candidates.push({ eventId: event.eventId, actor, at, step: isStepReferer(event, siteHosts), hop })
  }
  candidates.sort((a, b) => a.at - b.at || Number(a.step) - Number(b.step))

  const actors = [...new Set(candidates.map(candidate => candidate.actor))]
  const known = actors.length > 0 && options.known ? options.known(actors) : new Map<string, readonly AiReferralArrival[]>()
  const eventIds = new Set<string>()
  const arrivals = new Map<string, AiReferralArrival[]>()
  const counted = (actor: string, arrival: AiReferralArrival) => {
    const list = arrivals.get(actor)
    if (list) list.push(arrival)
    else arrivals.set(actor, [arrival])
  }
  for (const candidate of candidates) {
    const remembered = [...(known.get(candidate.actor) ?? []), ...(arrivals.get(candidate.actor) ?? [])]
    if (candidate.step) {
      const covered = remembered.some(arrival => arrivalCoversStep(arrival.at, candidate.at, lookbackMs))
      if (covered || candidate.hop) {
        eventIds.add(candidate.eventId)
        continue
      }
      counted(candidate.actor, { at: candidate.at, standIn: true })
      continue
    }
    if (candidate.hop) continue
    const alreadyCounted = remembered.some(arrival => standInCoversLanding(arrival, candidate.at, AI_REFERRAL_SAME_VISIT_MS))
    if (alreadyCounted) {
      eventIds.add(candidate.eventId)
      continue
    }
    counted(candidate.actor, { at: candidate.at, standIn: false })
  }
  return { eventIds, arrivals }
}

/** Follow-ons within one batch, keyed by raw IP, user agent and engine, and never stored. */
export function findAiReferralFollowOnsInBatch(events: readonly NormalizedTrafficRequest[]): Set<string> {
  return findAiReferralFollowOns(events, {
    actorKey: (event, product) => {
      const actor = batchActorKey(event)
      return actor === null ? null : `${actor}\t${product}`
    },
  }).eventIds
}

export interface SocialReferralArrival extends AiReferralArrival {
  platform: SocialPlatform
}

export interface FindSocialReferralFollowOnsOptions {
  actorKey: (event: NormalizedTrafficRequest, identity: string) => string | null
  known?: (actors: readonly string[]) => ReadonlyMap<string, readonly SocialReferralArrival[]>
  siteDomains?: readonly string[]
  lookbackMs?: number
}

/**
 * Same arrival-vs-follow-on rule as `findAiReferralFollowOns`, scoped per
 * click ID (platform when absent) and strictly disjoint from crawler, AI user-fetch, and AI
 * referral requests.
 */
export function findSocialReferralFollowOns(
  events: readonly NormalizedTrafficRequest[],
  options: FindSocialReferralFollowOnsOptions,
): { platforms: Map<string, SocialPlatform>, arrivals: Map<string, SocialReferralArrival[]> } {
  const lookbackMs = options.lookbackMs ?? AI_REFERRAL_LOOKBACK_MS
  const siteHosts = siteDomainHosts(options.siteDomains)
  const candidates: Array<{ eventId: string, actor: string, platform: SocialPlatform, at: number, step: boolean, hop: boolean }> = []
  for (const event of events) {
    if (isSelfTraffic(event) || classifyCrawler(event) || classifyAiUserFetch(event) || classifyAiReferral(event)) continue
    const referral = classifySocialReferral(event)
    if (!referral || isLikelySubresourcePath(resolveAiReferralLandingPath(event, referral.evidenceType))) continue
    const at = Date.parse(event.observedAt)
    const actor = options.actorKey(event, socialVisitIdentity(event, referral.platform))
    if (!Number.isFinite(at) || actor === null) continue
    const hop = event.status !== null && isLocationRedirectStatus(event.status)
    candidates.push({ eventId: event.eventId, actor, platform: referral.platform, at, step: isStepReferer(event, siteHosts), hop })
  }
  candidates.sort((a, b) => a.at - b.at || Number(a.step) - Number(b.step))

  const actors = [...new Set(candidates.map(candidate => candidate.actor))]
  const known = actors.length > 0 && options.known ? options.known(actors) : new Map<string, readonly SocialReferralArrival[]>()
  const platforms = new Map<string, SocialPlatform>()
  const arrivals = new Map<string, SocialReferralArrival[]>()
  const counted = (actor: string, arrival: SocialReferralArrival) => {
    const list = arrivals.get(actor)
    if (list) list.push(arrival)
    else arrivals.set(actor, [arrival])
  }
  for (const candidate of candidates) {
    const remembered = [...(known.get(candidate.actor) ?? []), ...(arrivals.get(candidate.actor) ?? [])]
    if (candidate.step) {
      let covered: SocialReferralArrival | undefined
      for (const arrival of remembered) {
        if (arrivalCoversStep(arrival.at, candidate.at, lookbackMs)
          && (!covered || arrival.at > covered.at)) covered = arrival
      }
      if (covered || candidate.hop) {
        platforms.set(candidate.eventId, covered?.platform ?? candidate.platform)
        continue
      }
      counted(candidate.actor, { platform: candidate.platform, at: candidate.at, standIn: true })
      continue
    }
    if (candidate.hop) continue
    const alreadyCounted = remembered.some(arrival => standInCoversLanding(arrival, candidate.at, AI_REFERRAL_SAME_VISIT_MS))
    if (alreadyCounted) {
      platforms.set(candidate.eventId, candidate.platform)
      continue
    }
    counted(candidate.actor, { platform: candidate.platform, at: candidate.at, standIn: false })
  }
  return { platforms, arrivals }
}

/** Social-referral follow-ons within one batch, keyed by raw IP, user agent and click ID or platform, never stored. */
export function findSocialReferralFollowOnsInBatch(events: readonly NormalizedTrafficRequest[]): Map<string, SocialPlatform> {
  return findSocialReferralFollowOns(events, {
    actorKey: (event, identity) => {
      const actor = batchActorKey(event)
      return actor === null ? null : `${actor}\t${identity}`
    },
  }).platforms
}

function socialReferralSessionKey(
  event: NormalizedTrafficRequest,
  socialReferral: ClassifiedSocialReferral,
  landingPathNormalized: string,
  windowMs: number,
): string {
  return [
    hourBucket(event.observedAt),
    sessionWindowBucket(event.observedAt, windowMs),
    actorKey(event),
    socialVisitIdentity(event, socialReferral.platform),
    socialReferral.sourceDomain,
    landingPathNormalized,
  ].join('\t')
}

function socialEvidenceRank(evidenceType: SocialReferralEvidenceType): number {
  switch (evidenceType) {
    case 'referer': return 4
    case 'utm': return 3
    case 'click-id': return 2
    case 'referer-utm': return 1
  }
}

/** A landing beats a redirect. Otherwise the first at the best evidence tier wins. */
function preferReferralCandidate(currentHop: boolean, nextHop: boolean, currentRank: number, nextRank: number): boolean {
  return currentHop !== nextHop ? currentHop : nextRank > currentRank
}

/** Paid evidence survives a later hit with no campaign tags. */
function referralSessionClass(current: AiReferralTrafficClass, next: AiReferralTrafficClass): AiReferralTrafficClass {
  return current === AiReferralTrafficClasses.paid || next === AiReferralTrafficClasses.paid
    ? AiReferralTrafficClasses.paid
    : AiReferralTrafficClasses.organic
}

function mergeSocialReferralSession(
  current: SocialReferralSession,
  next: SocialReferralSession,
): SocialReferralSession {
  // Always prefer a landed (non-Location-redirect) response over a redirect hop
  // when HTTP→HTTPS or www→apex redirects share the same session key and
  // evidence tier, while preserving paid attribution from either request.
  const currentIsHop = current.status !== null && isLocationRedirectStatus(current.status)
  const nextIsHop = next.status !== null && isLocationRedirectStatus(next.status)
  const winner = preferReferralCandidate(currentIsHop, nextIsHop, socialEvidenceRank(current.evidenceType), socialEvidenceRank(next.evidenceType)) ? next : current
  return { ...winner, trafficClass: referralSessionClass(current.trafficClass, next.trafficClass) }
}

function sortSocialReferralBuckets(a: SocialReferralEventHourlyBucket, b: SocialReferralEventHourlyBucket): number {
  return a.tsHour.localeCompare(b.tsHour) ||
    a.platform.localeCompare(b.platform) ||
    a.sourceDomain.localeCompare(b.sourceDomain) ||
    a.landingPathNormalized.localeCompare(b.landingPathNormalized) ||
    String(a.status).localeCompare(String(b.status))
}

function aiReferralSessionKey(
  event: NormalizedTrafficRequest,
  aiReferral: ClassifiedAiReferral,
  landingPathNormalized: string,
  windowMs: number,
): string {
  return [
    hourBucket(event.observedAt),
    sessionWindowBucket(event.observedAt, windowMs),
    actorKey(event),
    aiReferral.sourceDomain,
    landingPathNormalized,
  ].join('\t')
}

function evidenceRank(evidenceType: AiReferralEvidenceType): number {
  switch (evidenceType) {
    case 'referer': return 3
    case 'utm': return 2
    case 'referer-utm': return 1
  }
}

function mergeReferralSession(
  current: AiReferralSession,
  next: AiReferralSession,
): AiReferralSession {
  const winner = evidenceRank(next.evidenceType) > evidenceRank(current.evidenceType) ? next : current
  // Paid evidence anywhere in the session settles the class. A session's hits
  // are one actor's burst: the landing request carries the ad's UTM tags, the
  // sub-resource requests that follow carry none. Absence of the tags on a
  // later hit is not evidence the click was organic.
  return { ...winner, trafficClass: referralSessionClass(current.trafficClass, next.trafficClass) }
}

function sortCrawlerBuckets(a: CrawlerEventHourlyBucket, b: CrawlerEventHourlyBucket): number {
  return a.tsHour.localeCompare(b.tsHour) ||
    a.botId.localeCompare(b.botId) ||
    a.verificationStatus.localeCompare(b.verificationStatus) ||
    (a.verificationManifest?.id ?? '').localeCompare(b.verificationManifest?.id ?? '') ||
    a.pathNormalized.localeCompare(b.pathNormalized) ||
    String(a.status).localeCompare(String(b.status))
}

function sortAiUserFetchBuckets(a: AiUserFetchEventHourlyBucket, b: AiUserFetchEventHourlyBucket): number {
  return a.tsHour.localeCompare(b.tsHour) ||
    a.botId.localeCompare(b.botId) ||
    a.verificationStatus.localeCompare(b.verificationStatus) ||
    (a.verificationManifest?.id ?? '').localeCompare(b.verificationManifest?.id ?? '') ||
    a.pathNormalized.localeCompare(b.pathNormalized) ||
    String(a.status).localeCompare(String(b.status))
}

function sortLikelyFakeBuckets(a: AiUserFetchLikelyFakeHourlyBucket, b: AiUserFetchLikelyFakeHourlyBucket): number {
  return a.tsHour.localeCompare(b.tsHour) || a.botId.localeCompare(b.botId) || a.reason.localeCompare(b.reason)
}

function sortReferralBuckets(a: AiReferralEventHourlyBucket, b: AiReferralEventHourlyBucket): number {
  return a.tsHour.localeCompare(b.tsHour) ||
    a.product.localeCompare(b.product) ||
    a.sourceDomain.localeCompare(b.sourceDomain) ||
    a.landingPathNormalized.localeCompare(b.landingPathNormalized) ||
    String(a.status).localeCompare(String(b.status))
}

function topEntries<T extends Record<string, string>>(
  map: Map<string, { fields: T; hits: number }>,
  limit: number,
): Array<T & { hits: number }> {
  return [...map.values()]
    .sort((a, b) => b.hits - a.hits || JSON.stringify(a.fields).localeCompare(JSON.stringify(b.fields)))
    .slice(0, limit)
    .map((entry) => ({ ...entry.fields, hits: entry.hits }))
}

/**
 * Whether this request carries AI or agent evidence: a crawler, an AI user fetch, including likely fake ones
 * and browser non-page requests, an AI referral or an unrecognized agent.
 * Canonry's own traffic records nothing. Scanner bursts and referral
 * follow-ons only change how such requests count, and only ever look at such
 * requests, so a batch filtered by this yields the same rollups as the whole
 * batch for AI traffic. A log import also checks social evidence separately.
 */
export function hasAiTrafficEvidence(event: NormalizedTrafficRequest): boolean {
  if (isSelfTraffic(event)) return false
  return classifyCrawler(event) !== null
    || classifyAiUserFetch(event) !== null
    || classifyAiReferral(event) !== null
    || unrecognizedAgentName(event) !== null
}

export function buildTrafficProbeReport(
  events: NormalizedTrafficRequest[],
  options: BuildTrafficProbeReportOptions = {},
): TrafficProbeReport {
  const sampleLimit = options.sampleLimit ?? DEFAULT_SAMPLE_LIMIT
  const configuredSessionWindowMs = options.aiReferralSessionWindowMs ?? DEFAULT_AI_REFERRAL_SESSION_WINDOW_MS
  const aiReferralSessionWindowMs = configuredSessionWindowMs > 0
    ? configuredSessionWindowMs
    : DEFAULT_AI_REFERRAL_SESSION_WINDOW_MS
  const crawlerBuckets = new Map<string, CrawlerEventHourlyBucket>()
  const aiUserFetchBuckets = new Map<string, AiUserFetchEventHourlyBucket>()
  const likelyFakeBuckets = new Map<string, AiUserFetchLikelyFakeHourlyBucket>()
  const aiReferralBuckets = new Map<string, AiReferralEventHourlyBucket>()
  const socialReferralBuckets = new Map<string, SocialReferralEventHourlyBucket>()
  const socialBucket = (session: SocialReferralSession) => {
    const { tsHour, platform, sourceDomain, evidenceType, landingPathNormalized, status } = session
    const key = JSON.stringify([tsHour, platform, sourceDomain, evidenceType, landingPathNormalized, status])
    let bucket = socialReferralBuckets.get(key)
    if (!bucket) {
      bucket = { tsHour, platform, sourceDomain, evidenceType, landingPathNormalized, status, rawHits: 0, hits: 0, paidHits: 0, organicHits: 0 }
      socialReferralBuckets.set(key, bucket)
    }
    return bucket
  }
  const unrecognizedAgentBuckets = new Map<string, UnrecognizedAgentEventHourlyBucket>()
  const aiReferralSessions = new Map<string, AiReferralSession>()
  const socialReferralSessions = new Map<string, SocialReferralSession>()
  const topBots = new Map<string, { fields: { botId: string; operator: string }; hits: number }>()
  const topCrawlerPaths = new Map<string, { fields: { pathNormalized: string }; hits: number }>()
  const topAiUserFetchBots = new Map<string, { fields: { botId: string; operator: string }; hits: number }>()
  const topAiUserFetchPaths = new Map<string, { fields: { pathNormalized: string }; hits: number }>()
  const topAiReferrers = new Map<string, { fields: { sourceDomain: string; product: string }; hits: number }>()
  const topAiReferralLandingPaths = new Map<string, { fields: { landingPathNormalized: string }; hits: number }>()

  // Drop Canonry's own tooling (e.g. the AEO auditor) before rollup so our
  // measurement traffic never inflates a client's crawler / unknown / total
  // counts. The dropped count is surfaced in `totals.selfTrafficExcluded`.
  const includedEvents = events.filter((event) => !isSelfTraffic(event))
  const selfTrafficExcluded = events.length - includedEvents.length
  const scannerBursts = options.scannerBurstEventIds ?? findScannerBurstsInBatch(includedEvents)
  const aiReferralFollowOns = options.aiReferralFollowOnEventIds ?? findAiReferralFollowOnsInBatch(includedEvents)
  const socialReferralFollowOns = options.socialReferralFollowOns ?? findSocialReferralFollowOnsInBatch(includedEvents)

  let crawlerHits = 0
  let aiUserFetchHits = 0
  let aiUserFetchLikelyFakeHits = 0
  let aiUserFetchBrowserNonPageHits = 0
  let aiReferralHits = 0
  let aiReferralPaidSessions = 0
  let aiReferralOrganicSessions = 0
  let socialReferralHits = 0
  let socialReferralPaidSessions = 0
  let socialReferralOrganicSessions = 0
  let unknownHits = 0
  const samples: TrafficProbeReport['samples'] = []

  for (const event of includedEvents) {
    const tsHour = hourBucket(event.observedAt)
    const pathNormalized = normalizeTrafficPathPattern(event.path)
    const crawler = classifyCrawler(event)
    const classifiedFetch = classifyAiUserFetch(event)
    const aiUserFetch = classifiedFetch && scannerBursts.has(event.eventId) ? withScannerBurst(classifiedFetch) : classifiedFetch
    const aiReferral = classifyAiReferral(event)
    const socialReferral = !crawler && !aiUserFetch && !aiReferral ? classifySocialReferral(event) : null

    if (crawler) {
      crawlerHits += 1
      const key = [
        tsHour,
        crawler.botId,
        crawler.verificationStatus,
        crawler.verificationManifest?.id ?? 'no-manifest',
        pathNormalized,
        event.status ?? 'null',
      ].join('\t')
      const existing = crawlerBuckets.get(key)
      if (existing) {
        existing.hits += 1
      } else {
        crawlerBuckets.set(key, {
          tsHour,
          botId: crawler.botId,
          operator: crawler.operator,
          product: crawler.product,
          verificationStatus: crawler.verificationStatus,
          verificationManifest: crawler.verificationManifest,
          pathNormalized,
          status: event.status,
          hits: 1,
          sampledUserAgent: event.userAgent,
        })
      }
      const botKey = `${crawler.botId}\t${crawler.operator}`
      const botEntry = topBots.get(botKey)
      if (botEntry) botEntry.hits += 1
      else topBots.set(botKey, { fields: { botId: crawler.botId, operator: crawler.operator }, hits: 1 })
      incrementBucket(topCrawlerPaths, pathNormalized, { pathNormalized })
    }

    if (aiUserFetch?.trust === AgentTrustLevels.likely_fake) {
      // Not an AI agent visit: counted on its own, never as an AI user fetch.
      aiUserFetchLikelyFakeHits += 1
      const reason = aiUserFetch.trustReasons[0]!
      const key = [tsHour, aiUserFetch.botId, reason].join('\t')
      const existing = likelyFakeBuckets.get(key)
      if (existing) existing.hits += 1
      else likelyFakeBuckets.set(key, { tsHour, botId: aiUserFetch.botId, operator: aiUserFetch.operator, reason, hits: 1 })
    } else if (aiUserFetch && !countsAsAiUserFetchHit(aiUserFetch, event)) {
      // A browser agent's page loads are its user fetches. The files, data
      // calls and prefetches its pages made, and its actions, are not.
      aiUserFetchBrowserNonPageHits += 1
    } else if (aiUserFetch) {
      aiUserFetchHits += 1
      const key = [
        tsHour,
        aiUserFetch.botId,
        aiUserFetch.verificationStatus,
        aiUserFetch.verificationManifest?.id ?? 'no-manifest',
        pathNormalized,
        event.status ?? 'null',
      ].join('\t')
      const existing = aiUserFetchBuckets.get(key)
      if (existing) {
        existing.hits += 1
      } else {
        aiUserFetchBuckets.set(key, {
          tsHour,
          botId: aiUserFetch.botId,
          operator: aiUserFetch.operator,
          product: aiUserFetch.product,
          verificationStatus: aiUserFetch.verificationStatus,
          verificationManifest: aiUserFetch.verificationManifest,
          pathNormalized,
          status: event.status,
          hits: 1,
          sampledUserAgent: event.userAgent,
        })
      }
      const botKey = `${aiUserFetch.botId}\t${aiUserFetch.operator}`
      const botEntry = topAiUserFetchBots.get(botKey)
      if (botEntry) botEntry.hits += 1
      else topAiUserFetchBots.set(botKey, { fields: { botId: aiUserFetch.botId, operator: aiUserFetch.operator }, hits: 1 })
      incrementBucket(topAiUserFetchPaths, pathNormalized, { pathNormalized })
    }

    if (aiReferral) {
      aiReferralHits += 1
      const landingPathNormalized = resolveAiReferralLandingPath(event, aiReferral.evidenceType)
      // A later request of a visitor who already arrived is a hit, not another arrival.
      if (!aiReferralFollowOns.has(event.eventId) && !isLikelySubresourcePath(landingPathNormalized)) {
        const session: AiReferralSession = {
          tsHour,
          operator: aiReferral.operator,
          product: aiReferral.product,
          sourceDomain: aiReferral.sourceDomain,
          evidenceType: aiReferral.evidenceType,
          landingPathNormalized,
          status: event.status,
          trafficClass: aiReferral.trafficClass,
        }
        const key = aiReferralSessionKey(event, aiReferral, landingPathNormalized, aiReferralSessionWindowMs)
        const existing = aiReferralSessions.get(key)
        aiReferralSessions.set(key, existing ? mergeReferralSession(existing, session) : session)
      }
    }

    if (socialReferral) {
      socialReferralHits += 1
      const landingPathNormalized = resolveAiReferralLandingPath(event, socialReferral.evidenceType)
      const session: SocialReferralSession = {
        ...socialReferral, tsHour, landingPathNormalized, status: event.status,
        platform: socialReferralFollowOns.get(event.eventId) ?? socialReferral.platform,
      }
      // Preserve the original response even if a later response wins the session.
      socialBucket(session).rawHits += 1
      if (!socialReferralFollowOns.has(event.eventId) && !isLikelySubresourcePath(landingPathNormalized)) {
        const key = socialReferralSessionKey(event, socialReferral, landingPathNormalized, aiReferralSessionWindowMs)
        const existing = socialReferralSessions.get(key)
        socialReferralSessions.set(key, existing ? mergeSocialReferralSession(existing, session) : session)
      }
    }

    if (!crawler && !aiUserFetch && !aiReferral && !socialReferral) {
      unknownHits += 1
      const agentName = unrecognizedAgentName(event)
      if (agentName) {
        const key = `${tsHour}\t${agentName}`
        const existing = unrecognizedAgentBuckets.get(key)
        if (existing) {
          existing.hits += 1
          existing.sampledUserAgent = event.userAgent ?? existing.sampledUserAgent
          existing.sampledPath = pathNormalized
        } else {
          unrecognizedAgentBuckets.set(key, { tsHour, agentName, hits: 1, sampledUserAgent: event.userAgent ?? '', sampledPath: pathNormalized })
        }
      }
    }

    // Keep the most-recent `sampleLimit` events by iteration order, not the
    // first ones we see. Pulls run timestamp-asc, so a FIFO retention would
    // surface only the oldest slice of the window — the least useful for
    // classifier debugging.
    samples.push({
      eventId: event.eventId,
      observedAt: event.observedAt,
      sourceType: event.sourceType,
      path: event.path,
      pathNormalized,
      status: event.status,
      userAgent: event.userAgent,
      referer: event.referer,
      crawler,
      // A browser agent's sample says what its request was: only its page
      // loads count, and samples keep no method or query to tell them apart.
      aiUserFetch: aiUserFetch?.browser ? { ...aiUserFetch, requestKind: browserAgentRequestKind(event) } : aiUserFetch,
      aiReferral,
    })
    if (samples.length > sampleLimit) samples.shift()
  }

  for (const session of aiReferralSessions.values()) {
    const key = [
      session.tsHour,
      session.product,
      session.sourceDomain,
      session.evidenceType,
      session.landingPathNormalized,
      session.status ?? 'null',
    ].join('\t')
    const { trafficClass, ...bucketFields } = session
    const paid = trafficClass === AiReferralTrafficClasses.paid
    if (paid) aiReferralPaidSessions += 1
    else aiReferralOrganicSessions += 1
    const existing = aiReferralBuckets.get(key)
    if (existing) {
      existing.hits += 1
      if (paid) existing.paidHits += 1
      else existing.organicHits += 1
    } else {
      aiReferralBuckets.set(key, {
        ...bucketFields,
        hits: 1,
        paidHits: paid ? 1 : 0,
        organicHits: paid ? 0 : 1,
      })
    }
    incrementBucket(topAiReferrers, session.sourceDomain, {
      sourceDomain: session.sourceDomain,
      product: session.product,
    })
    incrementBucket(topAiReferralLandingPaths, session.landingPathNormalized, {
      landingPathNormalized: session.landingPathNormalized,
    })
  }

  for (const session of socialReferralSessions.values()) {
    if (session.status !== null && isLocationRedirectStatus(session.status)) continue
    const bucket = socialBucket(session)
    bucket.hits += 1
    if (session.trafficClass === AiReferralTrafficClasses.paid) {
      bucket.paidHits += 1
      socialReferralPaidSessions += 1
    } else {
      bucket.organicHits += 1
      socialReferralOrganicSessions += 1
    }
  }

  return {
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    totals: {
      normalizedEvents: includedEvents.length,
      selfTrafficExcluded,
      crawlerHits,
      aiUserFetchHits,
      aiUserFetchLikelyFakeHits,
      aiUserFetchBrowserNonPageHits,
      aiReferralSessions: aiReferralSessions.size,
      aiReferralPaidSessions,
      aiReferralOrganicSessions,
      aiReferralHits,
      socialReferralSessions: socialReferralPaidSessions + socialReferralOrganicSessions,
      socialReferralPaidSessions,
      socialReferralOrganicSessions,
      socialReferralHits,
      unknownHits,
    },
    crawlerEventsHourly: [...crawlerBuckets.values()].sort(sortCrawlerBuckets),
    aiUserFetchEventsHourly: [...aiUserFetchBuckets.values()].sort(sortAiUserFetchBuckets),
    aiUserFetchLikelyFakeHourly: [...likelyFakeBuckets.values()].sort(sortLikelyFakeBuckets),
    aiReferralEventsHourly: [...aiReferralBuckets.values()].sort(sortReferralBuckets),
    socialReferralEventsHourly: [...socialReferralBuckets.values()].sort(sortSocialReferralBuckets),
    unrecognizedAgentEventsHourly: busiestUnrecognizedAgents(unrecognizedAgentBuckets),
    topBots: topEntries(topBots, 10),
    topCrawlerPaths: topEntries(topCrawlerPaths, 10),
    topAiUserFetchBots: topEntries(topAiUserFetchBots, 10),
    topAiUserFetchPaths: topEntries(topAiUserFetchPaths, 10),
    topAiReferrers: topEntries(topAiReferrers, 10),
    topAiReferralLandingPaths: topEntries(topAiReferralLandingPaths, 10),
    samples,
  }
}

function busiestUnrecognizedAgents(buckets: Map<string, UnrecognizedAgentEventHourlyBucket>): UnrecognizedAgentEventHourlyBucket[] {
  const hitsByName = new Map<string, number>()
  for (const bucket of buckets.values()) hitsByName.set(bucket.agentName, (hitsByName.get(bucket.agentName) ?? 0) + bucket.hits)
  const kept = new Set(
    [...hitsByName.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_UNRECOGNIZED_AGENT_NAMES)
      .map(([name]) => name),
  )
  return [...buckets.values()]
    .filter((bucket) => kept.has(bucket.agentName))
    .sort((a, b) => a.tsHour.localeCompare(b.tsHour) || a.agentName.localeCompare(b.agentName))
}

function incrementBucket<T extends Record<string, string>>(
  map: Map<string, { fields: T; hits: number }>,
  key: string,
  fields: T,
): void {
  const existing = map.get(key)
  if (existing) existing.hits += 1
  else map.set(key, { fields, hits: 1 })
}

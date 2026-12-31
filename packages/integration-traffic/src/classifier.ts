import type { AiReferralTrafficClass, NormalizedTrafficRequest, SocialPlatform, TrafficSourceType } from '@canonry/canonry-contracts'
import {
  AiReferralTrafficClasses,
  classifyAiReferralTrafficClass,
  hasAdClickIdParameter,
  hostMatchesAnyDomain,
  hostMatchesDomain,
  hostOf,
  SOCIAL_AD_CLICK_ID_PLATFORMS,
  SOCIAL_NETWORK_CLICK_ID_PLATFORMS,
  SOCIAL_PLATFORM_DEFINITIONS,
  socialPlatformForReferralSource,
  TrafficSourceTypes,
  VerificationStatuses,
  WEB_BOT_AUTH_MANIFEST_PREFIX,
} from '@canonry/canonry-contracts'
import { assessAgentTrust } from './agent-trust.js'
import { hasVerificationDataFor, verifyIpForRuleDecision } from './ip-verify.js'
import { isLikelyBrowser } from './journey.js'
import { DEFAULT_AI_CRAWLER_RULES, DEFAULT_AI_REFERRER_RULES, SELF_TRAFFIC_USER_AGENT_PATTERNS } from './rules.js'
import { BROWSER_SHAPED_AGENT_MARKERS } from './unlisted-agents.js'
import type {
  AiCrawlerRule,
  ClassifiedAiReferral,
  ClassifiedAiUserFetch,
  ClassifiedCrawler,
  ClassifiedSocialReferral,
} from './types.js'

// Rules with this `purpose` represent per-user, on-demand fetches from an AI
// surface (e.g. ChatGPT-User, Perplexity-User, MistralAI-User) — not bulk
// crawl. Operators care about the distinction: machine crawl is "AI may
// reference my page someday"; user-fetch is "AI is reading my page right now
// because a real user asked." Routed through classifyAiUserFetch, kept out of
// classifyCrawler so the two signals stay disjoint end-to-end.
const USER_FETCH_PURPOSE = 'user-agent'

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, '')
}

function hostMatches(host: string, domain: string): boolean {
  return hostMatchesDomain(host, domain)
}

// UTM source values are often a short label rather than a hostname (e.g.
// `utm_source=chatgpt` for `chatgpt.com`). Match against the first DNS label
// of the rule's domain so we don't miss the short form.
function utmTokenMatchesDomain(utmSource: string, domain: string): boolean {
  if (hostMatches(utmSource, domain)) return true
  const normalizedUtm = normalizeHost(utmSource)
  const firstLabel = normalizeHost(domain).split('.')[0]
  return Boolean(firstLabel) && normalizedUtm === firstLabel
}

function hostFromUrl(value: string | null): string | null {
  return hostOf(value)
}

function utmSourceFromQuery(queryString: string | null): string | null {
  if (!queryString) return null
  const params = new URLSearchParams(queryString)
  const source = params.get('utm_source')
  return source ? normalizeHost(source) : null
}

function utmSourceFromUrl(value: string | null): string | null {
  if (!value) return null
  try {
    return utmSourceFromQuery(new URL(value).search.replace(/^\?/, ''))
  } catch {
    return null
  }
}

function paramsFromQuery(queryString: string | null): URLSearchParams | null {
  if (!queryString) return null
  const params = new URLSearchParams(queryString)
  return [...params.keys()].length > 0 ? params : null
}

function paramsFromUrl(value: string | null): URLSearchParams | null {
  if (!value) return null
  try {
    return paramsFromQuery(new URL(value).search.replace(/^\?/, ''))
  } catch {
    return null
  }
}

/**
 * Paid vs organic for a server-side AI referral.
 *
 * Evaluated over EVERY query string on the event, independent of which tier of
 * `classifyAiReferral`'s cascade matched. A paid ChatGPT ad click carries
 * `utm_medium=cpc` on the request while still matching on the referer host, and
 * an edge-cached sub-resource carries the landing URL's UTMs on its referer —
 * so neither query string can be skipped.
 *
 * There is no server-side equivalent of GA4's `channelGroup`, which leaves the
 * UTM tokens as the only discriminator. `organic` therefore means "no paid
 * evidence found", exactly as it does for GA4: an ad click that carries no UTM
 * tags is indistinguishable from an organic click on either surface.
 */
export function classifyAiReferralTrafficClassFromEvent(
  event: NormalizedTrafficRequest,
): AiReferralTrafficClass {
  for (const params of [paramsFromQuery(event.queryString), paramsFromUrl(event.referer)]) {
    if (!params) continue
    const trafficClass = classifyAiReferralTrafficClass({
      source: params.get('utm_source'),
      medium: params.get('utm_medium'),
      channelGroup: null,
      // Carries utm_campaign / utm_content / utm_term to the shared rules.
      landingPage: `/?${params.toString()}`,
    })
    if (trafficClass === AiReferralTrafficClasses.paid) return AiReferralTrafficClasses.paid
  }
  return AiReferralTrafficClasses.organic
}

function signatureMatches(source: TrafficSourceType, agent: string, registered: string | undefined): boolean {
  return source === TrafficSourceTypes.cloudflare && registered !== undefined && registered === agent
}

// The Worker supplies only verified identities. Match the exact registered
// origin again on ingest, ignoring raw headers and generic bot flags.
function signedBot(event: NormalizedTrafficRequest) {
  const auth = event.webBotAuth
  if (!auth) return null
  const rule = DEFAULT_AI_CRAWLER_RULES.find(candidate => signatureMatches(event.sourceType, auth.agent, candidate.signatureAgent))
  return rule ? { rule, auth } : null
}

/**
 * True when the event was generated by Canonry's own tooling (e.g. the AEO
 * auditor crawling a client's sitemap/robots/llms.txt). Such events are not
 * real visitors or third-party crawlers and are dropped from the rollup so our
 * own measurement never inflates a client's traffic counts.
 */
export function isSelfTraffic(event: NormalizedTrafficRequest): boolean {
  const userAgent = event.userAgent?.trim()
  if (!userAgent) return false
  return SELF_TRAFFIC_USER_AGENT_PATTERNS.some((pattern) => pattern.test(userAgent)) && !signedBot(event)
}

// Resolve a verified signer before checking any UA. A misleading token
// cannot divert a browser agent into the crawler channel or vice versa.
function matchBot(event: NormalizedTrafficRequest, userFetch: boolean) {
  const userAgent = event.userAgent?.trim() ?? ''
  const signed = signedBot(event)
  if (!signed && !userAgent) return null
  const inChannel = (rule: AiCrawlerRule) => (rule.purpose === USER_FETCH_PURPOSE) === userFetch
  const rule = signed?.rule ?? DEFAULT_AI_CRAWLER_RULES.find(candidate =>
    inChannel(candidate) && candidate.userAgentPatterns.some(pattern => pattern.test(userAgent)),
  )
  if (!rule || !inChannel(rule)) return null

  // A key rotation, like an IP range change, starts a new provenance bucket.
  const verification = signed ? {
    verified: true,
    webBotAuth: true as const,
    manifest: {
      id: `${WEB_BOT_AUTH_MANIFEST_PREFIX}${signed.auth.agent}:${signed.auth.keyId}`,
      source: signed.auth.agent,
      version: signed.auth.keyId,
    },
  } : verifyIpForRuleDecision(event.remoteIp, rule.id)
  const identity = {
    botId: rule.id,
    operator: rule.operator,
    product: rule.product,
    verificationStatus: verification.verified ? VerificationStatuses.verified : VerificationStatuses.claimed_unverified,
    verificationManifest: verification.manifest,
    matchedUserAgent: userAgent,
  }
  return { rule, verification, identity }
}

export function classifyCrawler(event: NormalizedTrafficRequest): ClassifiedCrawler | null {
  const bot = matchBot(event, false)
  return bot && { ...bot.identity, purpose: bot.rule.purpose }
}

export function classifyAiUserFetch(event: NormalizedTrafficRequest): ClassifiedAiUserFetch | null {
  const bot = matchBot(event, true)
  if (!bot) return null
  const { rule, verification, identity } = bot
  return {
    ...identity,
    browser: rule.browser === true,
    ...assessAgentTrust({
      rule,
      userAgent: identity.matchedUserAgent,
      path: event.path,
      verification,
      listPublished: hasVerificationDataFor(rule.id),
    }),
  }
}

export function classifyAiReferral(event: NormalizedTrafficRequest): ClassifiedAiReferral | null {
  if (signedBot(event)) return null
  // Independent of the evidence cascade below: the tier that identifies WHICH
  // engine sent the visit says nothing about whether the visit was paid for.
  const trafficClass = classifyAiReferralTrafficClassFromEvent(event)

  const refererHost = hostFromUrl(event.referer)
  if (refererHost) {
    const rule = DEFAULT_AI_REFERRER_RULES.find((candidate) => hostMatches(refererHost, candidate.domain))
    if (rule) {
      return {
        operator: rule.operator,
        product: rule.product,
        sourceDomain: refererHost,
        evidenceType: 'referer',
        trafficClass,
      }
    }
  }

  const utmSource = utmSourceFromQuery(event.queryString)
  if (utmSource) {
    const rule = DEFAULT_AI_REFERRER_RULES.find((candidate) => utmTokenMatchesDomain(utmSource, candidate.domain))
    if (rule) {
      return {
        operator: rule.operator,
        product: rule.product,
        sourceDomain: utmSource,
        evidenceType: 'utm',
        trafficClass,
      }
    }
  }

  // Edge-cached pages serve the HTML hit from the CDN; only the cache-busting
  // sub-resource requests (JS chunks, fonts, etc.) reach the origin. Those
  // requests carry the original landing-URL UTM in their referer's query
  // string, so we look there too — without it we lose ~all human AI-referral
  // signal on cached sites. Every later page, asset and API call of a visitor
  // already on the site carries the same tags, so this only names the engine:
  // the rollup decides which request is the arrival (`findAiReferralFollowOns`).
  const refererUtmSource = utmSourceFromUrl(event.referer)
  if (refererUtmSource) {
    const rule = DEFAULT_AI_REFERRER_RULES.find((candidate) => utmTokenMatchesDomain(refererUtmSource, candidate.domain))
    if (rule) {
      return {
        operator: rule.operator,
        product: rule.product,
        sourceDomain: refererUtmSource,
        evidenceType: 'referer-utm',
        trafficClass,
      }
    }
  }

  return null
}

const SIGN_IN_SOCIAL_EXCLUDE_HOSTS = new Set(['accounts.youtube.com'])

function socialPlatformFromClickIds(params: URLSearchParams | null): { platform: SocialPlatform; param: string; value: string } | null {
  if (!params) return null
  // Paid ad click IDs take deterministic precedence over network click IDs,
  // regardless of query-parameter order. Maps prevent Object.prototype lookups.
  let networkMatch: { platform: SocialPlatform; param: string; value: string } | null = null
  for (const [key, value] of params.entries()) {
    if (!value.trim()) continue
    const lower = key.toLowerCase()
    const paidPlatform = SOCIAL_AD_CLICK_ID_PLATFORMS.get(lower)
    if (paidPlatform) return { platform: paidPlatform, param: lower, value }
    if (networkMatch === null) {
      const networkPlatform = SOCIAL_NETWORK_CLICK_ID_PLATFORMS.get(lower)
      if (networkPlatform) networkMatch = { platform: networkPlatform, param: lower, value }
    }
  }
  return networkMatch
}

/** Transient visit identity only. Persist a keyed hash, never the click ID. */
export function socialVisitIdentity(event: NormalizedTrafficRequest, platform: SocialPlatform): string {
  const click = socialPlatformFromClickIds(paramsFromQuery(event.queryString))
    ?? (isSameSiteReferer(event.referer, event.host, event.requestUrl)
      ? socialPlatformFromClickIds(paramsFromUrl(event.referer)) : null)
  // Instagram and Facebook both append fbclid. A script seeing only its
  // own page URL must find the landing even when its platform fallback differs.
  return click ? JSON.stringify([click.param, click.value]) : platform
}

function allQueryValuesCaseInsensitive(params: URLSearchParams | null, targetKey: string): string[] {
  if (!params) return []
  const values: string[] = []
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === targetKey && value.trim()) values.push(value)
  }
  return values
}

function isSameSiteReferer(referer: string | null, eventHost: string | null, requestUrl: string | null): boolean {
  const refererHost = hostFromUrl(referer)
  const targetHost = hostFromUrl(eventHost ? `https://${eventHost}` : requestUrl)
  return Boolean(refererHost && targetHost && refererHost === targetHost)
}

function isHumanSocialBrowser(userAgent: string | null): boolean {
  const ua = userAgent?.trim()
  if (!ua) return true
  if (!isLikelyBrowser(ua)) return false
  const lower = ua.toLowerCase()
  for (const marker of BROWSER_SHAPED_AGENT_MARKERS) {
    if (marker === 'compatible;') {
      if (lower.includes(marker) && !lower.includes('msie')) return false
      continue
    }
    if (lower.includes(marker)) return false
  }
  return true
}

/**
 * Paid vs organic for a server-side social referral.
 *
 * Paid when ANY query string (request or same-site referer) carries either paid
 * UTM attribution (`utm_medium=cpc`, `paidsocial`, `paid-social`, etc.,
 * matched case-insensitively across repeated parameters) or an ad-only click ID
 * (`li_fat_id`, `ttclid`, `gclid`, ...). Network click IDs (`fbclid`, `twclid`)
 * are NOT paid evidence because Meta and X append them to unpaid shares too.
 */
export function classifySocialReferralTrafficClassFromEvent(
  event: NormalizedTrafficRequest,
): AiReferralTrafficClass {
  const paramSets: Array<URLSearchParams | null> = [paramsFromQuery(event.queryString)]
  if (isSameSiteReferer(event.referer, event.host, event.requestUrl)) {
    paramSets.push(paramsFromUrl(event.referer))
  }
  for (const params of paramSets) {
    if (!params) continue
    if (hasAdClickIdParameter(params)) return AiReferralTrafficClasses.paid
    for (const source of allQueryValuesCaseInsensitive(params, 'utm_source')) {
      if (classifyAiReferralTrafficClass({ source, channelGroup: null }) === AiReferralTrafficClasses.paid) {
        return AiReferralTrafficClasses.paid
      }
    }
    for (const medium of allQueryValuesCaseInsensitive(params, 'utm_medium')) {
      if (classifyAiReferralTrafficClass({ medium, channelGroup: null }) === AiReferralTrafficClasses.paid) {
        return AiReferralTrafficClasses.paid
      }
    }
    if (classifyAiReferralTrafficClass({ landingPage: `/?${params.toString()}`, channelGroup: null }) === AiReferralTrafficClasses.paid) {
      return AiReferralTrafficClasses.paid
    }
  }
  return AiReferralTrafficClasses.organic
}

/**
 * Classify a human social-platform arrival from Referer, UTM source, or click ID.
 *
 * Strictly disjoint from self-traffic, crawlers, AI user fetches, and AI referrals.
 * Excludes HEAD/OPTIONS probes, link-preview fetchers (`facebookexternalhit`,
 * `LinkedInBot`, `Twitterbot`, `Slackbot`, `facebookcatalog`, `Pinterest/0.1`,
 * `CFNetwork`, `Embedly`, etc.), and non-browser HTTP libraries.
 */
export function classifySocialReferral(event: NormalizedTrafficRequest): ClassifiedSocialReferral | null {
  const method = event.method?.trim().toUpperCase()
  if (method === 'HEAD' || method === 'OPTIONS') return null
  if (!isHumanSocialBrowser(event.userAgent)) return null
  if (isSelfTraffic(event) || classifyCrawler(event) || classifyAiUserFetch(event) || classifyAiReferral(event)) {
    return null
  }

  const trafficClass = classifySocialReferralTrafficClassFromEvent(event)

  // Tier 1: External HTTP(S) referer host matched strictly against social domains
  // or mobile app scheme (`android-app://com.linkedin.android`, app ID only).
  const rawReferer = event.referer?.trim()
  if (rawReferer) {
    const refererLower = rawReferer.toLowerCase()
    const appSchemeMatch = /^(android-app|ios-app):\/\/([^/?#]+)/.exec(refererLower)
    if (appSchemeMatch) {
      const appOrigin = `${appSchemeMatch[1]}://${appSchemeMatch[2]}`
      const platform = socialPlatformForReferralSource(appOrigin, { minLabelLength: 2 })
      if (platform) {
        return {
          platform,
          sourceDomain: appOrigin,
          evidenceType: 'referer',
          trafficClass,
        }
      }
    } else if (/^https?:\/\//i.test(rawReferer)) {
      const refererHost = hostFromUrl(rawReferer)
      if (refererHost && !SIGN_IN_SOCIAL_EXCLUDE_HOSTS.has(refererHost)) {
        const def = SOCIAL_PLATFORM_DEFINITIONS.find((d) => hostMatchesAnyDomain(refererHost, d.domains))
        if (def) {
          return {
            platform: def.platform,
            sourceDomain: refererHost,
            evidenceType: 'referer',
            trafficClass,
          }
        }
      }
    }
  }

  // Tier 2: Request `utm_source` (case-insensitive across repeated values;
  // accept exact bare `x`, require 2+ chars for compound tokens).
  const requestParams = paramsFromQuery(event.queryString)
  for (const rawUtm of allQueryValuesCaseInsensitive(requestParams, 'utm_source')) {
    const utmSource = normalizeHost(rawUtm)
    const platform = socialPlatformForReferralSource(utmSource, {
      minLabelLength: utmSource === 'x' ? 1 : 2,
    })
    if (platform) {
      return {
        platform,
        sourceDomain: utmSource,
        evidenceType: 'utm',
        trafficClass,
      }
    }
  }

  // Tier 3: Request social click IDs (`li_fat_id`, `ttclid`, `fbclid`, `twclid`)
  // when mobile/in-app browsers strip the Referer header.
  const requestClickId = socialPlatformFromClickIds(requestParams)
  if (requestClickId) {
    return {
      platform: requestClickId.platform,
      sourceDomain: requestClickId.param,
      evidenceType: 'click-id',
      trafficClass,
    }
  }

  // Tier 4: Edge-cached subresource carrying the landing URL's social UTM or
  // click ID in its SAME-SITE Referer query string (never cross-origin links).
  if (isSameSiteReferer(event.referer, event.host, event.requestUrl)) {
    const refererParams = paramsFromUrl(event.referer)
    for (const rawUtm of allQueryValuesCaseInsensitive(refererParams, 'utm_source')) {
      const refererUtmSource = normalizeHost(rawUtm)
      const platform = socialPlatformForReferralSource(refererUtmSource, {
        minLabelLength: refererUtmSource === 'x' ? 1 : 2,
      })
      if (platform) {
        return {
          platform,
          sourceDomain: refererUtmSource,
          evidenceType: 'referer-utm',
          trafficClass,
        }
      }
    }

    const refererClickId = socialPlatformFromClickIds(refererParams)
    if (refererClickId) {
      return {
        platform: refererClickId.platform,
        sourceDomain: refererClickId.param,
        evidenceType: 'referer-utm',
        trafficClass,
      }
    }
  }

  return null
}

/**
 * The traffic figures one operator's stored rows can fill, as this classifier
 * routes its rules: a user-agent rule to user fetches, any other bot rule to
 * the crawler rows (a `searchEngine` rule apart from AI crawling there) and a
 * referrer rule to referrals. A read narrowed to one operator reports a figure
 * none of its rules fill as not measured, never 0. `browserAgent` is true when
 * it runs a hosted browser agent, whose user fetches older rules counted
 * differently. The operator matches in any ASCII case.
 */
export interface OperatorTrafficKinds {
  aiCrawler: boolean
  searchEngineCrawler: boolean
  aiUserFetch: boolean
  aiReferral: boolean
  browserAgent: boolean
}

function canMeasureBot(hasToken: boolean, signedAvailable: boolean): boolean {
  return hasToken || signedAvailable
}

export function operatorTrafficKinds(operator: string, signed = { crawler: true, userFetch: true }): OperatorTrafficKinds {
  const key = operator.toLowerCase()
  const bots = DEFAULT_AI_CRAWLER_RULES.filter((rule) => {
    if (rule.operator.toLowerCase() !== key) return false
    const covered = rule.purpose === USER_FETCH_PURPOSE ? signed.userFetch : signed.crawler
    return canMeasureBot(rule.userAgentPatterns.length > 0, covered && rule.signatureAgent !== undefined)
  })
  const crawlers = bots.filter((rule) => rule.purpose !== USER_FETCH_PURPOSE)
  return {
    aiCrawler: crawlers.some((rule) => rule.searchEngine !== true),
    searchEngineCrawler: crawlers.some((rule) => rule.searchEngine === true),
    aiUserFetch: bots.some((rule) => rule.purpose === USER_FETCH_PURPOSE),
    aiReferral: DEFAULT_AI_REFERRER_RULES.some((rule) => rule.operator.toLowerCase() === key),
    browserAgent: bots.some((rule) => rule.browser === true),
  }
}

import type {
  AgentTrust,
  AgentTrustReason,
  AiReferralTrafficClass,
  BrowserAgentRequestKind,
  NormalizedTrafficRequest,
  SocialPlatform,
  TrafficVerificationManifest,
} from '@canonry/canonry-contracts'

export type CrawlerVerificationStatus = 'verified' | 'claimed_unverified' | 'unknown_ai_like'
export type AiReferralEvidenceType = 'referer' | 'utm' | 'referer-utm'
export type SocialReferralEvidenceType = 'referer' | 'utm' | 'click-id' | 'referer-utm'

export interface AiCrawlerRule {
  id: string
  operator: string
  product: string
  purpose: string
  userAgentPatterns: RegExp[]
  /** Exact HTTPS origin identifying this rule through Web Bot Auth. */
  signatureAgent?: string
  /**
   * The operator's published FULL user-agent string(s), for user-triggered
   * agents only. Set it only when the operator labels the string as the full
   * string (not an example). A matching request whose user agent differs is
   * judged likely fake. Leave it unset when no exact string is published.
   */
  documentedUserAgents?: RegExp[]
  /**
   * A hosted browser that browses and acts for a person, for user-triggered
   * agents only. It loads a page the way a person's browser does, so most of
   * its requests are files, data calls and prefetches the page made by itself
   * (`browserAgentRequestKind`). Only its page loads count as AI user fetch
   * hits; journeys keep its page loads, its actions and any request that
   * failed. The scanner check spares the app files and sign-in endpoints such
   * pages load (`isScannerPath`).
   */
  browser?: boolean
  /**
   * A classic web search engine's crawler (Googlebot, Bingbot, ...), indexing
   * for a results page rather than for an AI product. Stored with the AI
   * crawlers; a read that reports AI crawling counts it apart
   * (`SEARCH_ENGINE_CRAWLER_BOT_IDS`). It changes no stored row, so the
   * classification fingerprint leaves it out.
   */
  searchEngine?: boolean
}

export interface AiReferrerRule {
  domain: string
  operator: string
  product: string
}

export interface ClassifiedCrawler {
  botId: string
  operator: string
  product: string
  purpose: string
  verificationStatus: CrawlerVerificationStatus
  verificationManifest: TrafficVerificationManifest | null
  matchedUserAgent: string
}

// On-demand per-user fetches from an AI surface (ChatGPT-User, Perplexity-User,
// MistralAI-User, …). Same identity evidence as ClassifiedCrawler, but kept
// in a distinct type so the dashboard, API, and report can split "machine
// crawl" from "human-in-the-loop fetch". See rules.ts for the `purpose:
// 'user-agent'` discriminator.
export interface ClassifiedAiUserFetch {
  botId: string
  operator: string
  product: string
  verificationStatus: CrawlerVerificationStatus
  verificationManifest: TrafficVerificationManifest | null
  matchedUserAgent: string
  /** A hosted browser acting for a person (`AiCrawlerRule.browser`). */
  browser: boolean
  trust: AgentTrust
  /** Display order; never empty. */
  trustReasons: AgentTrustReason[]
}

export interface ClassifiedAiReferral {
  operator: string
  product: string
  sourceDomain: string
  evidenceType: AiReferralEvidenceType
  /**
   * Paid vs organic, decided from the event's UTM tags. Orthogonal to
   * `evidenceType`, which only says which signal identified the engine.
   */
  trafficClass: AiReferralTrafficClass
}

export interface ClassifiedSocialReferral {
  platform: SocialPlatform
  sourceDomain: string
  evidenceType: SocialReferralEvidenceType
  /**
   * Paid vs organic, decided from UTM tags and ad click IDs (`li_fat_id`, `ttclid`, etc.).
   * Network click IDs (`fbclid`, `twclid`) identify the platform without marking paid.
   */
  trafficClass: AiReferralTrafficClass
}

export interface CrawlerEventHourlyBucket {
  tsHour: string
  botId: string
  operator: string
  product: string
  verificationStatus: CrawlerVerificationStatus
  verificationManifest: TrafficVerificationManifest | null
  pathNormalized: string
  status: number | null
  hits: number
  sampledUserAgent: string | null
}

export interface AiUserFetchEventHourlyBucket {
  tsHour: string
  botId: string
  operator: string
  product: string
  verificationStatus: CrawlerVerificationStatus
  verificationManifest: TrafficVerificationManifest | null
  pathNormalized: string
  status: number | null
  hits: number
  sampledUserAgent: string | null
}

/** Likely fake agent requests, keyed by their first reason. Kept out of AI user fetch buckets. */
export interface AiUserFetchLikelyFakeHourlyBucket {
  tsHour: string
  botId: string
  operator: string
  reason: AgentTrustReason
  hits: number
}

export interface AiReferralEventHourlyBucket {
  tsHour: string
  operator: string
  product: string
  sourceDomain: string
  evidenceType: AiReferralEvidenceType
  landingPathNormalized: string
  status: number | null
  hits: number
  /**
   * Traffic class is a property of the arriving session, not of the bucket's
   * identity — one hour, product, domain, evidence type, and landing path can
   * legitimately carry both paid and organic arrivals. So the class splits the
   * MEASURE rather than joining the key: `paidHits + organicHits === hits` for
   * every bucket this rollup emits.
   */
  paidHits: number
  organicHits: number
}

export interface SocialReferralEventHourlyBucket {
  tsHour: string
  platform: SocialPlatform
  sourceDomain: string
  evidenceType: SocialReferralEvidenceType
  landingPathNormalized: string
  status: number | null
  rawHits: number
  /** Deduplicated arrivals, split by paid and organic below. */
  hits: number
  paidHits: number
  organicHits: number
}

/**
 * An AI user fetch as its sample records it. A browser agent's sample also
 * says what its request was (`browserAgentRequestKind`), so its counted page
 * loads read apart from the resources and actions that were not.
 */
export interface SampledAiUserFetch extends ClassifiedAiUserFetch {
  /** Browser agents only. */
  requestKind?: BrowserAgentRequestKind
}

export interface TrafficProbeSample {
  eventId: string
  observedAt: string
  sourceType: NormalizedTrafficRequest['sourceType']
  path: string
  pathNormalized: string
  status: number | null
  userAgent: string | null
  referer: string | null
  crawler: ClassifiedCrawler | null
  aiUserFetch: SampledAiUserFetch | null
  aiReferral: ClassifiedAiReferral | null
}

/**
 * Requests from one bot or agent that no rule recognizes, by hour. The sample
 * is the last user agent and path seen for that name in the batch.
 */
export interface UnrecognizedAgentEventHourlyBucket {
  tsHour: string
  agentName: string
  hits: number
  sampledUserAgent: string
  sampledPath: string
}

export interface TrafficProbeReport {
  generatedAt: string
  totals: {
    /** Events rolled up (after dropping Canonry self-traffic). */
    normalizedEvents: number
    /** Self-traffic events (Canonry's own tooling) dropped before rollup. */
    selfTrafficExcluded: number
    crawlerHits: number
    /** Requests from user-triggered agents, excluding likely fake ones. */
    aiUserFetchHits: number
    /** Requests that claim a user-triggered agent but are judged likely fake. */
    aiUserFetchLikelyFakeHits: number
    /**
     * Requests from hosted browser agents other than
     * page loads: the files, data calls, prefetches and beacons their pages
     * made, and their actions (form posts, checkouts, API writes). Never in
     * `aiUserFetchHits` or its buckets.
     */
    aiUserFetchBrowserNonPageHits: number
    aiReferralSessions: number
    /** Sessions carrying paid-attribution UTM evidence. Sums with `aiReferralOrganicSessions` to `aiReferralSessions`. */
    aiReferralPaidSessions: number
    /** Sessions with no paid-attribution evidence. */
    aiReferralOrganicSessions: number
    aiReferralHits: number
    socialReferralSessions: number
    socialReferralPaidSessions: number
    socialReferralOrganicSessions: number
    socialReferralHits: number
    unknownHits: number
  }
  crawlerEventsHourly: CrawlerEventHourlyBucket[]
  aiUserFetchEventsHourly: AiUserFetchEventHourlyBucket[]
  aiUserFetchLikelyFakeHourly: AiUserFetchLikelyFakeHourlyBucket[]
  aiReferralEventsHourly: AiReferralEventHourlyBucket[]
  socialReferralEventsHourly: SocialReferralEventHourlyBucket[]
  /** Named bots and agents no rule recognizes, capped at the busiest 200 names per report. */
  unrecognizedAgentEventsHourly: UnrecognizedAgentEventHourlyBucket[]
  topBots: Array<{ botId: string; operator: string; hits: number }>
  topCrawlerPaths: Array<{ pathNormalized: string; hits: number }>
  topAiUserFetchBots: Array<{ botId: string; operator: string; hits: number }>
  topAiUserFetchPaths: Array<{ pathNormalized: string; hits: number }>
  topAiReferrers: Array<{ sourceDomain: string; product: string; hits: number }>
  topAiReferralLandingPaths: Array<{ landingPathNormalized: string; hits: number }>
  samples: TrafficProbeSample[]
}

export interface BuildTrafficProbeReportOptions {
  generatedAt?: string
  sampleLimit?: number
  aiReferralSessionWindowMs?: number
  /**
   * Agent requests from a client that probed for scanner paths
   * (`findScannerBursts`), counted as likely fake. Found within the batch
   * when omitted.
   */
  scannerBurstEventIds?: ReadonlySet<string>
  /**
   * AI-referral requests that are later steps of a visitor who already
   * arrived (`findAiReferralFollowOns`), counted as hits but never as
   * arrivals. Found within the batch when omitted.
   */
  aiReferralFollowOnEventIds?: ReadonlySet<string>
  /**
   * Social-referral requests that are later steps of a visitor who already
   * arrived (`findSocialReferralFollowOns`), counted as hits but never as
   * arrivals. Found within the batch when omitted.
   */
  socialReferralFollowOns?: ReadonlyMap<string, SocialPlatform>
}

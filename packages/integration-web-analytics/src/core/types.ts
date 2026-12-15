import type {
  AiReferralEngine,
  WebAnalyticsProviderDescriptor,
  WebAnalyticsSignal,
  WebAnalyticsVerification,
} from '@canonry/canonry-contracts'

/**
 * A connection as an adapter sees it: credentials and settings checked
 * against the descriptor, with every setting's default filled in.
 */
export interface WebAnalyticsConnection {
  credentials: Readonly<Record<string, string>>
  settings: Readonly<Record<string, string>>
}

/** Inclusive calendar dates (`YYYY-MM-DD`) in the provider's reporting days. */
export interface WebAnalyticsDateRange {
  startDate: string
  endDate: string
}

/**
 * One request an adapter asks the shared HTTP layer to make. The adapter builds
 * the URL and its auth headers; the shared layer adds the deadline, size cap,
 * retries and error mapping. Secrets belong in `headers`, never in `url`.
 */
export interface WebAnalyticsHttpRequest {
  /** Absolute `https://` URL. */
  url: string
  headers?: Readonly<Record<string, string>>
  /** Names the operation in errors and logs (`event segmentation`). Never a secret. */
  operation: string
  /** Omit upstream error text and transport causes from failures. */
  redactErrors?: boolean
}

/** What the shared layer hands an adapter for one verify or fetch. */
export interface WebAnalyticsRequestContext {
  /** GET a JSON body with the shared retries, deadline, size cap and error mapping. */
  getJson: (request: WebAnalyticsHttpRequest) => Promise<unknown>
  /** POST a JSON body once, during connection verification only. */
  createJson?: (request: WebAnalyticsHttpRequest, body: unknown) => Promise<unknown>
  /** True when the value names an AI engine, by the shared AI-referrer classification. */
  isAiSource: (value: string) => boolean
  /**
   * Lowercase fragments of every AI engine host, name and app id, none
   * containing another. For a provider-side "contains" pre-filter only: the
   * shared classification still decides every value it returns.
   */
  aiSourceFragments: readonly string[]
}

/** One aggregate count an adapter reports. Nothing here names a user, device or event. */
export interface WebAnalyticsReportRow {
  date: string
  signal: WebAnalyticsSignal
  /** The value that attributed the count (a referring host, a `utm_source`). */
  source: string
  /**
   * The page as the provider reported it: a full URL (which keeps the host,
   * so pages of different sites stay apart), a path, or
   * `WEB_ANALYTICS_OTHER_LANDING_PAGES`.
   */
  landingPage: string
  count: number
}

/** One day's site total, as an adapter reports it. */
export interface WebAnalyticsDailyTotal {
  date: string
  count: number
  /**
   * False when a provider limit cut the day's AI source list short, so its
   * AI-referral count is only a lower bound. Omitted means complete.
   */
  aiComplete?: boolean
}

/** What an adapter returns for one date range, in the provider's count unit. */
export interface WebAnalyticsReport {
  /**
   * Every day the provider answered for, with the site's total. A day listed
   * here is measured; every row's date must be listed. Read the totals after
   * the AI-referral counts, so a day's total includes every event they saw.
   */
  dailyTotals: WebAnalyticsDailyTotal[]
  /** AI-referral counts. A row whose source is not an AI engine is dropped by the shared layer. */
  rows: WebAnalyticsReportRow[]
  /** A provider limit cut a source or page breakdown short. */
  breakdownCapped: boolean
}

/**
 * A web analytics provider. Members are function-typed properties, never
 * methods, because the shared layer passes them on detached.
 *
 * An adapter only handles auth, querying and mapping into the shared shape. It
 * never classifies engines, stores anything or reads another provider's data,
 * and it asks for aggregate counts only: never raw events, user or device
 * ids, or user properties.
 */
export interface WebAnalyticsProviderDefinition {
  descriptor: WebAnalyticsProviderDescriptor
  /** Optional credentials accepted during verification and omitted from storage and source identity. */
  setupCredentialKeys?: readonly string[]
  /** Whether two configurations count the same traffic despite different breakdowns. */
  sameTraffic?: (left: WebAnalyticsConnection, right: WebAnalyticsConnection) => boolean
  /** Prove the connection works. An explicitly authorized setup may create a missing resource. */
  verify: (connection: WebAnalyticsConnection, context: WebAnalyticsRequestContext) => Promise<WebAnalyticsVerification>
  /** Daily totals and AI-referral counts for an inclusive date range. */
  fetchAiReferrals: (
    connection: WebAnalyticsConnection,
    range: WebAnalyticsDateRange,
    context: WebAnalyticsRequestContext,
  ) => Promise<WebAnalyticsReport>
}

/** A report row after the shared checks, with its engine and the page split into host and path. */
export interface WebAnalyticsAiReferralRow extends WebAnalyticsReportRow {
  engine: AiReferralEngine
  /** The page's bare host; empty when the provider reported a path or a page bucket. */
  host: string
  /** The page's path without query string or fragment, `(other)` or `(not set)`. */
  landingPage: string
}

/** What the shared layer returns from one fetch, ready to store. */
export interface WebAnalyticsAiReferralReport extends WebAnalyticsDateRange {
  provider: string
  dailyTotals: Array<{ date: string; count: number; aiComplete: boolean }>
  rows: WebAnalyticsAiReferralRow[]
  breakdownCapped: boolean
  /** Requests made to the provider, retries excluded. */
  requests: number
  /** Rows dropped because their source named no AI engine. */
  droppedRows: number
  /**
   * Days left out, total and rows, because their AI-referral count exceeded
   * the site total: the provider answered inconsistently, so the day stays
   * unmeasured rather than reporting either number.
   */
  droppedDays: string[]
}

/** Transport knobs for one verify or fetch. */
export interface WebAnalyticsTransportOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  /** Injected for tests so retries do not wait. */
  sleep?: (ms: number) => Promise<void>
  /** Per-request deadline. */
  timeoutMs?: number
  /** Called before every provider operation; throwing stops it (a cancelled run, for example). */
  beforeRequest?: () => void
}

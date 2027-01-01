import type { GoogleApi } from '@canonry/canonry-contracts'
import { SEARCH_CONSOLE_API } from './constants.js'

export interface GoogleTokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
  token_type: string
  scope?: string
}

export type { GscSiteDto as GscSite } from '@canonry/canonry-contracts'

export interface GscSearchAnalyticsRequest {
  startDate: string
  endDate: string
  dimensions: string[]
  rowLimit?: number
  startRow?: number
  dimensionFilterGroups?: Array<{
    groupType?: string
    filters: Array<{
      dimension: string
      operator: string
      expression: string
    }>
  }>
}

export interface GscSearchAnalyticsRow {
  keys: string[]
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export interface GscSearchAnalyticsResponse {
  rows?: GscSearchAnalyticsRow[]
  responseAggregationType?: string
}

/** Totals have no keys, and AI, Discover and Google News omit position. */
export interface GscReportResponse {
  rows?: Array<{
    keys?: string[]
    clicks: number
    impressions: number
    ctr: number
    position?: number
  }>
  responseAggregationType?: string
}

/** One page, country or device on one day. */
export interface GscReportBreakdownRow {
  date: string
  value: string
  clicks: number
  impressions: number
  position: number | null
}

export interface GscUrlInspectionResult {
  inspectionResult: {
    inspectionResultLink?: string
    indexStatusResult?: {
      verdict?: string
      coverageState?: string
      robotsTxtState?: string
      indexingState?: string
      lastCrawlTime?: string
      pageFetchState?: string
      googleCanonical?: string
      userCanonical?: string
      referringUrls?: string[]
      crawlResult?: string
    }
    mobileUsabilityResult?: {
      verdict?: string
      issues?: Array<{ issueType: string; severity: string; message: string }>
    }
    richResultsResult?: {
      verdict?: string
      detectedItems?: Array<{ richResultType: string; items?: unknown[] }>
    }
  }
}

export interface GscSitemapContent {
  type: string
  submitted: string
  indexed: string
}

export interface GscSitemap {
  path: string
  lastSubmitted?: string
  isPending?: boolean
  isSitemapsIndex?: boolean
  type?: string
  lastDownloaded?: string
  warnings?: string
  errors?: string
  contents?: GscSitemapContent[]
}

export interface IndexingApiNotification {
  url: string
  type: 'URL_UPDATED' | 'URL_DELETED'
}

export interface IndexingApiResponse {
  urlNotificationMetadata: {
    url: string
    latestUpdate?: {
      url: string
      type: string
      notifyTime: string
    }
    latestRemove?: {
      url: string
      type: string
      notifyTime: string
    }
  }
}

export class GoogleAuthError extends Error {
  public statusCode?: number
  /**
   * The `error` code Google refused a token refresh with, such as
   * `invalid_grant`. A failed code exchange leaves it unset: the same code
   * there means a used or expired link, not a sign-in that ended.
   */
  public readonly refreshError?: string
  constructor(message: string, statusCode?: number, refreshError?: string) {
    super(message)
    this.name = 'GoogleAuthError'
    this.statusCode = statusCode
    this.refreshError = refreshError
  }
}

export class GoogleApiError extends Error {
  public status: number
  public readonly retryAfter?: string | null
  /** The API the call went to, for a refusal that names none. */
  public readonly api: GoogleApi
  constructor(message: string, status: number, retryAfter?: string | null, api: GoogleApi = SEARCH_CONSOLE_API) {
    super(message)
    this.name = 'GoogleApiError'
    this.status = status
    this.retryAfter = retryAfter
    this.api = api
  }
}

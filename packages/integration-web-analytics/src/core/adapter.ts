import {
  WEB_ANALYTICS_DEFAULT_SYNC_DAYS,
  shiftIsoCalendarDate,
  webAnalyticsVerificationSchema,
  type WebAnalyticsProviderDescriptor,
  type WebAnalyticsVerification,
} from '@canonry/canonry-contracts'
import { AI_SOURCE_FRAGMENTS, isAiSource } from './ai-sources.js'
import { createJson, getJson } from './http.js'
import { normalizeWebAnalyticsReport, WebAnalyticsAdapterError } from './report.js'
import type {
  WebAnalyticsAiReferralReport,
  WebAnalyticsConnection,
  WebAnalyticsDateRange,
  WebAnalyticsProviderDefinition,
  WebAnalyticsRequestContext,
  WebAnalyticsTransportOptions,
} from './types.js'

function createContext(descriptor: WebAnalyticsProviderDescriptor, options: WebAnalyticsTransportOptions): { context: WebAnalyticsRequestContext; requests: () => number } {
  let requests = 0
  const context: WebAnalyticsRequestContext = {
    getJson: async (request) => {
      options.beforeRequest?.()
      requests += 1
      return getJson(descriptor.displayName, request, options)
    },
    isAiSource,
    aiSourceFragments: AI_SOURCE_FRAGMENTS,
  }
  return { context, requests: () => requests }
}

/** Prove a connection works before saving it. */
export async function verifyWebAnalyticsConnection(
  provider: WebAnalyticsProviderDefinition,
  connection: WebAnalyticsConnection,
  options: WebAnalyticsTransportOptions = {},
): Promise<WebAnalyticsVerification> {
  const { context } = createContext(provider.descriptor, options)
  context.createJson = async (request, body) => {
    options.beforeRequest?.()
    return createJson(provider.descriptor.displayName, request, body, options)
  }
  const verification = await provider.verify(connection, context)
  const parsed = webAnalyticsVerificationSchema.safeParse(verification)
  if (!parsed.success) throw new WebAnalyticsAdapterError(provider.descriptor.displayName, 'verify returned an invalid result')
  return parsed.data
}

/**
 * Fetch one range of aggregate AI-referral counts and site totals from a
 * provider, checked and classified by the shared rules, ready to store.
 */
export async function fetchWebAnalyticsAiReferrals(
  provider: WebAnalyticsProviderDefinition,
  connection: WebAnalyticsConnection,
  range: WebAnalyticsDateRange,
  options: WebAnalyticsTransportOptions = {},
): Promise<WebAnalyticsAiReferralReport> {
  const { context, requests } = createContext(provider.descriptor, options)
  const report = await provider.fetchAiReferrals(connection, range, context)
  return {
    provider: provider.descriptor.id,
    ...range,
    ...normalizeWebAnalyticsReport(provider.descriptor, range, report),
    requests: requests(),
  }
}

export interface WebAnalyticsSyncWindow extends WebAnalyticsDateRange {
  /** Days refreshed, after clamping. */
  days: number
  /** The days the caller asked for; null when it named none. */
  requestedDays: number | null
  clamped: boolean
}

/**
 * The days one sync refreshes: the requested count (30 by default) ending
 * today in UTC, clamped to 1 and the provider's `maxSyncDays`. Providers
 * answer in their own reporting time zone, so the last day can still be
 * filling; the next sync refreshes it.
 */
export function resolveWebAnalyticsSyncWindow(
  descriptor: WebAnalyticsProviderDescriptor,
  requestedDays: number | undefined,
  now: Date = new Date(),
): WebAnalyticsSyncWindow {
  const requested = requestedDays ?? WEB_ANALYTICS_DEFAULT_SYNC_DAYS
  const days = Math.min(Math.max(Math.trunc(requested), 1), descriptor.maxSyncDays)
  const endDate = now.toISOString().slice(0, 10)
  return {
    startDate: shiftIsoCalendarDate(endDate, -(days - 1)),
    endDate,
    days,
    requestedDays: requestedDays ?? null,
    clamped: requestedDays !== undefined && days !== requestedDays,
  }
}

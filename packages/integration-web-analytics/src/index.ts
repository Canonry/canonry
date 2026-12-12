export type {
  WebAnalyticsAiReferralReport,
  WebAnalyticsAiReferralRow,
  WebAnalyticsConnection,
  WebAnalyticsDailyTotal,
  WebAnalyticsDateRange,
  WebAnalyticsHttpRequest,
  WebAnalyticsProviderDefinition,
  WebAnalyticsReport,
  WebAnalyticsReportRow,
  WebAnalyticsRequestContext,
  WebAnalyticsTransportOptions,
} from './core/types.js'
export { AI_SOURCE_FRAGMENTS, aiEngineForWebAnalyticsSource, isAiSource } from './core/ai-sources.js'
export { fetchWebAnalyticsAiReferrals, resolveWebAnalyticsSyncWindow, verifyWebAnalyticsConnection, type WebAnalyticsSyncWindow } from './core/adapter.js'
export { publicSettings, resolveWebAnalyticsConnection, webAnalyticsSourceChanged } from './core/connection.js'
export { getJson, upstreamErrorMessage, WebAnalyticsHttpError, WebAnalyticsProtocolError, WEB_ANALYTICS_MAX_RETRIES, WEB_ANALYTICS_REQUEST_TIMEOUT_MS } from './core/http.js'
export { normalizeWebAnalyticsReport, storedWebAnalyticsPage, storedWebAnalyticsSource, WebAnalyticsAdapterError, type StoredWebAnalyticsPage } from './core/report.js'
export { findWebAnalyticsProvider, WEB_ANALYTICS_PROVIDERS } from './providers/index.js'
export { amplitudeDescriptor, amplitudeProvider, AMPLITUDE_DEFAULT_SETTINGS } from './providers/amplitude/index.js'

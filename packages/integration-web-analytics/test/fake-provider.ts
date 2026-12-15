import { WebAnalyticsCountUnits, WebAnalyticsSignals, type WebAnalyticsProviderDescriptor } from '@canonry/canonry-contracts'
import type { WebAnalyticsDateRange, WebAnalyticsProviderDefinition, WebAnalyticsReport } from '../src/index.js'

/**
 * A TEST-ONLY provider for other packages' end-to-end tests (exported as
 * `@canonry/canonry-integration-web-analytics/testing`). It is not a vendor,
 * makes no HTTP request and must never be registered in
 * `WEB_ANALYTICS_PROVIDERS`. It counts sessions and reports one merged source
 * dimension, unlike Amplitude, so a shared surface that only works for one
 * provider shape fails against it.
 */
export const FAKE_WEB_ANALYTICS_PROVIDER_ID = 'fake-analytics'

export const fakeWebAnalyticsDescriptor: WebAnalyticsProviderDescriptor = {
  id: FAKE_WEB_ANALYTICS_PROVIDER_ID,
  displayName: 'Fake Analytics',
  description: 'Test-only provider with canned counts.',
  countUnit: WebAnalyticsCountUnits.sessions,
  vendorDocsUrl: 'https://analytics.example/docs',
  docsPath: 'docs/web-analytics.md',
  credentials: [
    { key: 'token', label: 'Token', description: 'Test token.', kind: 'secret', required: true, identifiesSource: true },
  ],
  settings: [
    { key: 'site', label: 'Site', description: 'Test site id.', kind: 'text', default: 'site-1', required: false, identifiesSource: true },
  ],
  maxSyncDays: 90,
}

export interface FakeWebAnalyticsCalls {
  verify: number
  fetch: WebAnalyticsDateRange[]
}

/**
 * A provider whose report is `report(range)`: by default a session total of
 * 100 per day and 3 ChatGPT sessions on `/pricing` each day.
 */
export function createFakeWebAnalyticsProvider(options: {
  report?: (range: WebAnalyticsDateRange) => WebAnalyticsReport
  failWith?: () => Error
} = {}): { provider: WebAnalyticsProviderDefinition; calls: FakeWebAnalyticsCalls } {
  const calls: FakeWebAnalyticsCalls = { verify: 0, fetch: [] }
  const defaultReport = (range: WebAnalyticsDateRange): WebAnalyticsReport => {
    const dates: string[] = []
    for (let date = range.startDate; date <= range.endDate;) {
      dates.push(date)
      date = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
    }
    return {
      dailyTotals: dates.map(date => ({ date, count: 100 })),
      rows: dates.map(date => ({ date, signal: WebAnalyticsSignals.source, source: 'chatgpt.com', landingPage: '/pricing', count: 3 })),
      breakdownCapped: false,
    }
  }
  const provider: WebAnalyticsProviderDefinition = {
    descriptor: fakeWebAnalyticsDescriptor,
    verify: async () => {
      calls.verify += 1
      if (options.failWith) throw options.failWith()
      return { trackedEventSeen: null, notes: [] }
    },
    fetchAiReferrals: async (_connection, range) => {
      calls.fetch.push(range)
      if (options.failWith) throw options.failWith()
      return (options.report ?? defaultReport)(range)
    },
  }
  return { provider, calls }
}

/** Amplitude's documentation-derived responses, for other packages' end-to-end tests. */
export { DATES as AMPLITUDE_FIXTURE_DATES, fakeAmplitude } from './providers/amplitude/fixtures.js'
export * as posthogFixture from './providers/posthog/fixtures.js'

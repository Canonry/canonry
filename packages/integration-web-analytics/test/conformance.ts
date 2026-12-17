import type { AiReferralEngine } from '@canonry/canonry-contracts'
import type { WebAnalyticsConnection, WebAnalyticsDateRange } from '../src/index.js'
import { AMPLITUDE_DEFAULT_SETTINGS } from '../src/providers/amplitude/index.js'
import { DATES as AMPLITUDE_DATES, RANGE as AMPLITUDE_RANGE, fakeAmplitude } from './providers/amplitude/fixtures.js'
import { CONNECTION as POSTHOG_CONNECTION, DATES as POSTHOG_DATES, RANGE as POSTHOG_RANGE, fakePosthog } from './providers/posthog/fixtures.js'

/**
 * One documentation-derived scenario per registered provider, run by the
 * shared matrix in `conformance.test.ts`: a connection, a fake HTTP layer
 * serving the provider's documented responses, the range asked, and the
 * engines the fixtures contain.
 */
export interface ProviderScenario {
  connection: WebAnalyticsConnection
  range: WebAnalyticsDateRange
  dates: string[]
  engines: AiReferralEngine[]
  fake: () => { fetchImpl: typeof fetch; requests: () => string[] }
}

export const PROVIDER_SCENARIOS: Record<string, ProviderScenario> = {
  amplitude: {
    connection: { credentials: { apiKey: 'conformance-key', secretKey: 'conformance-secret' }, settings: { ...AMPLITUDE_DEFAULT_SETTINGS } },
    range: AMPLITUDE_RANGE,
    dates: [...AMPLITUDE_DATES],
    engines: ['chatgpt', 'perplexity'],
    fake: () => {
      const fake = fakeAmplitude()
      return { fetchImpl: fake.fetchImpl, requests: () => fake.urls }
    },
  },
  posthog: {
    connection: POSTHOG_CONNECTION,
    range: POSTHOG_RANGE,
    dates: [...POSTHOG_DATES],
    engines: ['chatgpt', 'perplexity'],
    fake: () => {
      const fake = fakePosthog({ existing: true })
      return { fetchImpl: fake.fetchImpl, requests: () => fake.requests.map(request => request.url) }
    },
  },
}

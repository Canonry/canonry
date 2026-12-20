// Provider decisions after wire decoding. Currencies here are integer micros.
// Calendar offsets, page counts and cost operands are bounded by the callers.
import { BING_SERVER_FAULT_ERROR_CODES, BING_THROTTLE_ERROR_CODES } from '../../packages/integration-bing/src/types.ts'
import { GOOGLE_ADS_MAX_RESULT_ROWS } from '../../packages/integration-google-ads/src/constants.ts'
import { GscReportDimensions, GscReportScopes } from '../../packages/contracts/src/google.ts'

import { SeoAdapterOutcomes, SeoCapabilities } from '../../packages/contracts/src/seo.ts'

function provider(path, name, ensures, options = {}) {
  return { file: 'packages/integration-' + path, name, ensures, ...options }
}

const seo = 'dataforseo/src/adapter.ts'
const ranking = 'dataforseo/src/normalize.ts'
const snapshot = 'google-tag-manager/src/snapshot.ts'
const reviews = 'google-business-profile/src/reviews-client.ts'
const ads = 'google-ads/src/google-ads-client.ts'
const capability = ["SeoAdapterRequest['capability']"]
const fingerprintKnown = '(live !== undefined && live !== null && live !== "" && draft !== undefined && draft !== null && draft !== "")'

export const marketingRules = [
  provider(seo, 'serpReservationMicros', [
    'surcharged ? outcome === 10000 * pages : outcome === 2000 * pages',
  ], { constants: ['OPERATOR_SURCHARGE'] }),
  provider(seo, 'labsReservationMicros', [
    'capability === "keyword-metrics" ? outcome - 12000 === keywords * 120 : true',
    'capability === "domain-intelligence" ? outcome === 12120 : true',
    'capability in ["keyword-metrics", "domain-intelligence"] || outcome - 12000 === limit * 120',
  ], { strings: capability, bindings: { SeoCapabilities } }),
  provider(seo, 'collectedTask', [
    '(outcome === "complete") === (status === 20000)',
    '(outcome === "partial") === (status === 40106 && capability === "market-rankings")',
    'outcome === "complete" || outcome === "partial" || outcome === null',
  ], { strings: capability, constants: ['PARTIAL_RESULTS'], bindings: { SeoCapabilities }, output: 'string | null' }),
  provider(seo, 'collectionOutcome', [
    '(outcome === "completed") === (total === complete)',
    '(outcome === "failed") === (total !== complete && partial + complete <= 0)',
    'outcome in ["completed", "partial", "failed"]',
  ], { bindings: { SeoAdapterOutcomes } }),
  provider('dataforseo/src/client.ts', 'rejectedWithoutCharge', [
    'outcome === (cost === 0 && status in [40202, 40209])',
  ]),

  provider(seo, 'retryableSearchReceipt', [
    '!outcome === (status !== 40101 || costMicros === null)',
  ], { constants: ['SEARCH_ENGINE_ERROR'] }),
  provider(ranking, 'rankingDepth', [
    'outcome <= requested',
    '!partial || requested <= deepest ? outcome === requested : outcome === deepest',
  ]),
  provider(ranking, 'outranks', [
    'incumbent === undefined ? outcome : (!outcome === (rank >= incumbent))',
  ], { id: 'seoOutranks' }),

  provider('google/src/gsc-client.ts', 'reportRowLimit', [
    'dimension === "total" ? outcome === 1 : outcome === limit',
  ], { strings: ["FetchGscReportOptions['dimension']"], bindings: { GscReportDimensions } }),
  provider('google/src/gsc-client.ts', 'matchesReportScope', [
    '!outcome === (finitePosition === false || (scope === "generativeAi" && finitePosition !== undefined))',
  ], { strings: ["FetchGscReportOptions['scope']"], bindings: { GscReportScopes } }),

  provider('google-analytics/src/constants.ts', 'boundSyncWindow', [
    'outcome.requestedDays === requestedDays',
    'outcome.clamped === (requestedDays < 1 || requestedDays > 180)',
    'outcome.clamped ? (requestedDays < 1 ? outcome.effectiveDays === 1 : outcome.effectiveDays === 180) : outcome.effectiveDays === requestedDays',
  ], { constants: ['GA4_MAX_SYNC_DAYS'], output: 'Ga4SyncWindow' }),
  provider(ads, 'customerCoverage', [
    'outcome.totalAccessible === totalAccessible',
    'outcome.attempted === attempted',
    'outcome.returned === returned',
    'outcome.omitted + attempted === totalAccessible',
    'outcome.truncated === (attempted < totalAccessible)',
  ], { output: 'CustomerCoverage' }),
  provider(ads, 'campaignGoalsComplete', [
    '!outcome === (rowCount >= 10000)',
  ], { bindings: { GOOGLE_ADS_MAX_RESULT_ROWS } }),

  provider(snapshot, 'fingerprintMatches', [
    `(outcome === null) === !${fingerprintKnown}`,
    `(outcome === true) === (${fingerprintKnown} && live === draft)`,
  ], { output: 'boolean | null' }),
  provider(snapshot, 'entityChangeStatus', [
    '(outcome === "added") === !live',
    '(outcome === "removed") === (live && !draft)',
    '(outcome === "changed") === (live && draft && !contentMatches)',
    '(outcome === "unchanged") === (live && draft && contentMatches)',
  ]),
  provider(snapshot, 'comparisonState', [
    '(outcome === "conflicted") === (conflicts > 0)',
    '(outcome === "in-sync") === (conflicts <= 0 && pending <= 0 && !changed)',
    'outcome in ["conflicted", "unpublished-changes", "in-sync"]',
  ]),

  provider(reviews, 'reviewCoverageComplete', [
    '!outcome === (read !== distinct || (reported !== null && read !== reported))',
  ]),
  provider(reviews, 'projectReviewsBlocked', [
    'outcome === ((status === 429 && quota === 0) || (status === 403 && reason !== null && reason in ["SERVICE_DISABLED", "API_DISABLED"]))',
  ]),
  provider('google-business-profile/src/http.ts', 'canRetryGbpStatus', [
    'outcome === (status === 503 || (status === 429 && quota !== 0))',
  ]),
  provider('google-places/src/review-signals.ts', 'boundedStars', [
    'rounded in [1, 2, 3, 4, 5] ? outcome === rounded : outcome === null',
  ], { output: 'number | null' }),

  provider('bing/src/types.ts', 'isBingThrottle', [
    'outcome === (status === 429 || code === 4 || code === 5)',
  ], { bindings: { BING_THROTTLE_ERROR_CODES } }),
  provider('bing/src/types.ts', 'isBingServerFault', [
    'outcome === (status >= 500 || code === 1 || code === 2)',
  ], { bindings: { BING_SERVER_FAULT_ERROR_CODES } }),
  provider('commoncrawl/src/release-id.ts', 'releaseMonths', [
    'outcome.first - month === 12 * year',
    'outcome.last + 1 === outcome.first + 3',
    'month === 10 ? outcome.last === (year + 1) * 12 : true',
  ], { output: 'ReleaseMonths' }),
  provider('indexnow/src/indexnow-client.ts', 'keyFileProblem', [
    '(outcome === null) === (!truncated && body === key)',
    '(outcome === "empty") === (!truncated && body === "" && key !== "")',
    'outcome === null || outcome === "empty" || outcome === "different-content"',
  ], { output: 'string | null' }),
]

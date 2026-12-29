// Provider decisions after wire decoding. Currencies here are integer micros.
// Calendar offsets, page counts and cost operands are bounded by the callers.
import { parseSignature } from './translate.mjs'


function provider(path, name, ensures, options = {}) {
  return { file: 'packages/integration-' + path, ...parseSignature(name), ensures, ...options }
}

const seo = 'dataforseo/src/adapter.ts'
const ranking = 'dataforseo/src/normalize.ts'
const snapshot = 'google-tag-manager/src/snapshot.ts'
const reviews = 'google-business-profile/src/reviews-client.ts'
const ads = 'google-ads/src/google-ads-client.ts'
const capability = ["SeoAdapterRequest['capability']"]
const fingerprintKnown = '(live !== undefined && live !== null && live !== "" && draft !== undefined && draft !== null && draft !== "")'

export const marketingRules = [
  provider(seo, 'serpReservationMicros(pages, surcharged)', [
    'surcharged ? outcome === 10000 * pages + 10000 : outcome === 2000 * pages + 2000',
  ], ),
  provider(seo, 'labsReservationMicros(capability, keywords, limit)', [
    'capability === "keyword-metrics" ? outcome - 12000 === keywords * 120 : true',
    'capability === "domain-intelligence" ? outcome === 12120 : true',
    'capability in ["keyword-metrics", "domain-intelligence"] || outcome - 12000 === limit * 120',
  ], { strings: capability }),
  provider(seo, 'collectedTask(status, capability)', [
    '(outcome === "complete") === (status === 20000)',
    '(outcome === "partial") === (status === 40106 && capability === "market-rankings")',
    'outcome === "complete" || outcome === "partial" || outcome === null',
  ], { strings: capability, output: 'string | null' }),
  provider(seo, 'collectionOutcome(total, complete, partial)', [
    '(outcome === "completed") === (total === complete)',
    '(outcome === "failed") === (total !== complete && partial + complete <= 0)',
    'outcome in ["completed", "partial", "failed"]',
  ], ),
  provider('dataforseo/src/client.ts', 'rejectedWithoutCharge(status, cost)', [
    'outcome === (cost === 0 && status in [40202, 40209])',
  ]),

  provider(seo, 'retryableSearchReceipt(status, costMicros)', [
    '!outcome === (status !== 40101 || costMicros === null)',
  ], ),
  provider(ranking, 'rankingDepth(requested, partial, deepest)', [
    'outcome <= requested',
    '!partial || requested <= deepest ? outcome === requested : outcome === deepest',
  ]),
  provider(ranking, 'outranks(rank, incumbent)', [
    'incumbent === undefined ? outcome : (!outcome === (rank >= incumbent))',
  ], { id: 'seoOutranks' }),

  provider('google/src/gsc-client.ts', 'reportRowLimit(dimension, limit)', [
    'dimension === "total" ? outcome === 1 : outcome === limit',
  ], { strings: ["FetchGscReportOptions['dimension']"] }),
  provider('google/src/gsc-client.ts', 'matchesReportScope(scope, finitePosition)', [
    '!outcome === (finitePosition === false || (scope === "generativeAi" && finitePosition !== undefined))',
  ], { strings: ["FetchGscReportOptions['scope']"] }),

  provider('google-analytics/src/constants.ts', 'boundSyncWindow(requestedDays)', [
    'outcome.requestedDays === requestedDays',
    'outcome.clamped === (requestedDays < 1 || requestedDays > 180)',
    'outcome.clamped ? (requestedDays < 1 ? outcome.effectiveDays === 1 : outcome.effectiveDays === 180) : outcome.effectiveDays === requestedDays',
  ], { output: 'Ga4SyncWindow' }),
  provider(ads, 'customerCoverage(totalAccessible, attempted, returned)', [
    'outcome.totalAccessible === totalAccessible',
    'outcome.attempted === attempted',
    'outcome.returned === returned',
    'outcome.omitted + attempted === totalAccessible',
    'outcome.truncated === (attempted < totalAccessible)',
  ], { output: 'CustomerCoverage' }),
  provider(ads, 'campaignGoalsComplete(rowCount)', [
    '!outcome === (rowCount >= 10000)',
  ], ),

  provider(snapshot, 'fingerprintMatches(live, draft)', [
    `(outcome === null) === !${fingerprintKnown}`,
    `(outcome === true) === (${fingerprintKnown} && live === draft)`,
  ], { output: 'boolean | null' }),
  provider(snapshot, 'entityChangeStatus(live, draft, contentMatches)', [
    '(outcome === "added") === !live',
    '(outcome === "removed") === (live && !draft)',
    '(outcome === "changed") === (live && draft && !contentMatches)',
    '(outcome === "unchanged") === (live && draft && contentMatches)',
  ]),
  provider(snapshot, 'comparisonState(conflicts, pending, changed)', [
    '(outcome === "conflicted") === (conflicts > 0)',
    '(outcome === "in-sync") === (conflicts <= 0 && pending <= 0 && !changed)',
    'outcome in ["conflicted", "unpublished-changes", "in-sync"]',
  ]),

  provider(reviews, 'reviewCoverageComplete(read, distinct, reported)', [
    '!outcome === (read !== distinct || (reported !== null && read !== reported))',
  ]),
  provider(reviews, 'projectReviewsBlocked(status, reason, quota)', [
    'outcome === ((status === 429 && quota === 0) || (status === 403 && reason !== null && reason in ["SERVICE_DISABLED", "API_DISABLED"]))',
  ]),
  provider('google-business-profile/src/http.ts', 'canRetryGbpStatus(status, quota)', [
    'outcome === (status === 503 || (status === 429 && quota !== 0))',
  ]),
  provider('google-places/src/review-signals.ts', 'boundedStars(rounded)', [
    'rounded in [1, 2, 3, 4, 5] ? outcome === rounded : outcome === null',
  ], { output: 'number | null' }),

  provider('bing/src/types.ts', 'isBingThrottle(status, code)', [
    'outcome === (status === 429 || code === 4 || code === 5)',
  ], ),
  provider('bing/src/types.ts', 'isBingServerFault(status, code)', [
    'outcome === (status >= 500 || code === 1 || code === 2)',
  ], ),
  provider('bing/src/bing-client.ts', 'isTokenRefusal(status, code)', [
    'outcome === (status === 401 || code === 18)',
  ]),
  provider('commoncrawl/src/release-id.ts', 'releaseMonths(year, month)', [
    'outcome.first - month === 12 * year',
    'outcome.last + 1 === outcome.first + 3',
    'month === 10 ? outcome.last === (year + 1) * 12 : true',
  ], { output: 'ReleaseMonths' }),
  provider('indexnow/src/indexnow-client.ts', 'keyFileProblem(truncated, body, key)', [
    '(outcome === null) === (!truncated && body === key)',
    '(outcome === "empty") === (!truncated && body === "" && key !== "")',
    'outcome === null || outcome === "empty" || outcome === "different-content"',
  ], { output: 'string | null' }),
]

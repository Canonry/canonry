import { parseSignature } from './translate.mjs'

export const paginationRules = [
  {
    file: 'packages/integration-google-analytics/src/ga4-client.ts',
    ...parseSignature('gaPageState(received, limit, offset, reported)'),
    ensures: [
      '(outcome === "complete") === (reported === undefined ? received < limit : reported <= offset)',
      '(outcome === "stalled") === (reported !== undefined && reported > offset && received === 0)',
      '(outcome === "more") === (reported === undefined ? received >= limit : reported > offset && received !== 0)',
      'limit > 0 && outcome === "more" ==> received !== 0',
    ],
  },
  {
    file: 'packages/integration-openai-ads/src/ads-client.ts',
    ...parseSignature('adsPageState(more, pages, maxPages, freshCursor)'),
    ensures: [
      '(outcome === "done") === (!more || (pages === maxPages && maxPages < 100))',
      '(outcome === "invalid") === (more && !freshCursor && (maxPages >= 100 || pages !== maxPages))',
      '(outcome === "next") === (more && freshCursor && (maxPages >= 100 || pages !== maxPages))',
    ],
  },
  {
    file: 'packages/integration-google/src/gsc-client.ts',
    ...parseSignature('searchAnalyticsPage(offset, received)'),
    ensures: [
      '(outcome === "overflow") === (received > 1000000 - offset)',
      '(outcome === "more") === (received >= 25000 && offset + received <= 1000000)',
      '(outcome === "done") === (received < 25000 && offset + received <= 1000000)',
      'offset === 1000000 && received >= 0 ==> (outcome === "done") === (received === 0)',
    ],
  },
]

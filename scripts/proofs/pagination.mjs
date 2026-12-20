import { OPENAI_ADS_MAX_PAGES } from '../../packages/integration-openai-ads/src/constants.ts'

export const paginationRules = [
  {
    file: 'packages/integration-google-analytics/src/ga4-client.ts',
    name: 'gaPageState',
    ensures: [
      '(outcome === "complete") === (reported === undefined ? received < limit : reported <= offset)',
      '(outcome === "stalled") === (reported !== undefined && reported > offset && received === 0)',
      '(outcome === "more") === (reported === undefined ? received >= limit : reported > offset && received !== 0)',
      'limit > 0 && outcome === "more" ==> received !== 0',
    ],
  },
  {
    file: 'packages/integration-openai-ads/src/ads-client.ts',
    name: 'adsPageState',
    bindings: { OPENAI_ADS_MAX_PAGES },
    ensures: [
      '(outcome === "done") === (!more || (pages === maxPages && maxPages < 100))',
      '(outcome === "invalid") === (more && !freshCursor && (maxPages >= 100 || pages !== maxPages))',
      '(outcome === "next") === (more && freshCursor && (maxPages >= 100 || pages !== maxPages))',
    ],
  },
]

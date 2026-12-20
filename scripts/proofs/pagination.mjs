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
]

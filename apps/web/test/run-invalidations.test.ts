import { afterEach, beforeEach, expect, test } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

import { RunKinds } from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsQueryKey, getApiV1RunsQueryKey, getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey,
  getApiV1ProjectsByNameRunPreviewQueryKey, getApiV1ProjectsByNameSitemapsQueryKey,
  getApiV1ProjectsByNameTrendsQueryKey, getApiV1ProjectsByNameVisibilityReportQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../src/api.js'

import { invalidateQueriesForRunKind } from '../src/queries/run-invalidations.js'

let queryClient: QueryClient

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
})

afterEach(() => {
  queryClient.clear()
})

const operation = (suffix: string, name = 'demo') => [{ _id: `getApiV1ProjectsByName${suffix}`, path: { name } }]

function checkRefresh(kind: Parameters<typeof invalidateQueriesForRunKind>[1], stale: readonly (readonly unknown[])[], fresh: readonly (readonly unknown[])[]) {
  for (const key of [...stale, ...fresh]) queryClient.setQueryData(key, { saved: true })
  invalidateQueriesForRunKind(queryClient, kind, 'demo')
  for (const key of stale) expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true)
  for (const key of fresh) expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(false)
}

test('a sweep refreshes runs, all its saved competitor scopes and readiness, leaving other projects and the prior chart revision cached', () => {
  const queries = [{ window: '30d' as const }, { window: '7d' as const, groupKey: 'north' }, { scope: 'all-markets' as const, queryClass: 'branded' as const }]
  const report = (name: string) => [{ ...getApiV1ProjectsByNameVisibilityReportQueryKey({
    client: heyClient, path: { name }, query: { queryClass: 'all', limit: 1 },
  })[0], tags: ['run-revision'] }]
  checkRefresh(RunKinds['answer-visibility'], [
    getApiV1RunsQueryKey({ client: heyClient }), getApiV1ProjectsQueryKey({ client: heyClient }),
    operation('Runs'), operation('QueryTracking'), report('demo'),
    getApiV1ProjectsByNameRunPreviewQueryKey({ client: heyClient, path: { name: 'demo' } }),
    ...queries.map(query => getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({ client: heyClient, path: { name: 'demo' }, query })),
  ], [
    // The runs list rotates the trend key. Invalidating the old key would cause a second full-history read.
    ['analytics-metrics', 'demo', 'all', 'frame', '2026-07-19T00:00:00.000Z:run-1'],
    report('other'), operation('QueryTracking', 'other'), operation('ResearchRuns'),
    getApiV1ProjectsByNameRunPreviewQueryKey({ client: heyClient, path: { name: 'other' } }),
    getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({ client: heyClient, path: { name: 'other' } }),
    ...['GoogleGscCoverage', 'BingCoverage', 'GaTraffic', 'GbpSummary', 'AgentReadiness'].map(id => operation(id)),
  ])
})

test.each([
  [RunKinds['site-audit'], ['AgentReadiness', 'AgentReadinessPages', 'AgentReadinessGraph'], 'AgentConversations'],
  [RunKinds['gsc-sync'], ['GoogleGscCoverage', 'GoogleGscPerformance'], 'BingCoverage'],
  [RunKinds['inspect-sitemap'], ['GoogleGscSitemaps'], 'BingCoverage'],
  [RunKinds['bing-inspect'], ['BingInspections', 'BingCoverage'], 'GoogleGscCoverage'],
  [RunKinds['bing-inspect-sitemap'], ['BingCoverage'], 'GoogleGscCoverage'],
  [RunKinds['bing-sync'], ['BingCoverage'], 'GoogleGscCoverage'],
] as const)('%s refreshes its own evidence and the project’s trend and sitemap data', (kind, reads, unrelated) => {
  const cards = (name: string) => [
    getApiV1ProjectsByNameTrendsQueryKey({ client: heyClient, path: { name }, query: { surface: kind === RunKinds['site-audit'] ? 'site-health' : 'index-coverage' } }),
    getApiV1ProjectsByNameSitemapsQueryKey({ client: heyClient, path: { name } }),
  ]
  checkRefresh(kind, [...cards('demo'), ...reads.map(id => operation(id))], [...cards('other'), operation(unrelated)])
})

test.each([
  [RunKinds['ga-sync'], ['GaTraffic', 'GaStatus'], 'GbpSummary'],
  [RunKinds['gbp-sync'], ['GbpSummary', 'GbpKeywords'], 'GaTraffic'],
  [RunKinds['google-ads-sync'], ['GoogleAdsStatus', 'GoogleAdsSnapshots', 'ConversionTrackingContractsByContractIdIntegrity'], 'GtmStatus'],
  [RunKinds['gtm-sync'], ['GtmStatus', 'GtmSnapshots', 'ConversionTrackingContractsByContractIdIntegrity'], 'GoogleAdsStatus'],
] as const)('%s refreshes only the affected integration data', (kind, reads, unrelated) => {
  checkRefresh(kind, reads.map(id => operation(id)), [operation(unrelated)])
})

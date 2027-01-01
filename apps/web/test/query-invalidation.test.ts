import { expect, test, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

import {
  invalidateProjectQueryDomain,
} from '../src/queries/query-invalidation.js'

test('the Google connection domain includes connection-owned and GSC queries', async () => {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

  await invalidateProjectQueryDomain(queryClient, 'google')

  const predicate = invalidate.mock.calls[0]?.[0]?.predicate
  expect(predicate).toBeTypeOf('function')
  const matches = (id: string) => predicate?.({ queryKey: [{ _id: id }] } as never)

  expect(matches('getApiV1ProjectsByNameGoogleConnections')).toBe(true)
  expect(matches('getApiV1ProjectsByNameGoogleProperties')).toBe(true)
  expect(matches('getApiV1ProjectsByNameGoogleGscCoverage')).toBe(true)
  // Overview reads there which projects have a source.
  expect(matches('getApiV1Status')).toBe(true)
  expect(matches('getApiV1ProjectsByNameGaStatus')).toBe(false)
  expect(matches('getApiV1ProjectsByNameBingStatus')).toBe(false)
})

test('a completed SEO profile refresh leaves other profiles and projects cached', async () => {
  const queryClient = new QueryClient()
  const keys = [
    [{ _id: 'getApiV1ProjectsByNameSeoOverview', path: { name: 'alpha' }, query: { profileId: 'france' } }],
    [{ _id: 'getApiV1ProjectsByNameSeoRankedKeywords', path: { name: 'alpha' }, query: { profileId: 'france', runId: 'saved' } }],
    [{ _id: 'getApiV1ProjectsByNameSeoOverview', path: { name: 'alpha' }, query: { profileId: 'germany' } }],
    [{ _id: 'getApiV1ProjectsByNameSeoOverview', path: { name: 'beta' }, query: { profileId: 'france' } }],
    [{ _id: 'getApiV1ProjectsByNameGoogleGscCoverage', path: { name: 'alpha' } }],
  ]
  for (const key of keys) queryClient.setQueryData(key, { saved: true })
  await invalidateProjectQueryDomain(queryClient, 'seo', { projectName: 'alpha', profileId: 'france' })
  expect(keys.map(key => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true, false, false, false])
  queryClient.clear()
})

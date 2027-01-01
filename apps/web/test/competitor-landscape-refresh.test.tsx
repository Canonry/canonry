import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { waitForState } from './wait-for-state.js'
import { focusManager, QueryClient, QueryClientProvider, useQueries, useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../src/api.js'
import { competitorEvidenceRevision, useCompetitorLandscapeRefresh } from '../src/queries/competitor-landscape-refresh.js'
import { invalidateQueriesForRunKind } from '../src/queries/run-invalidations.js'

afterEach(() => { cleanup(); focusManager.setFocused(undefined) })

test('completion revisions cover older runs, but exclude running, probe and unrelated work', () => {
  const completed = { id: 'newer', kind: 'answer-visibility', status: 'completed', trigger: 'manual' } as const
  const older = { ...completed, id: 'older', status: 'running' as const }
  const before = competitorEvidenceRevision([completed, older])
  expect(competitorEvidenceRevision([older, completed])).toBe(before)
  expect(competitorEvidenceRevision([completed, { ...older, status: 'partial' }])).not.toBe(before)
  expect(competitorEvidenceRevision([completed, { ...completed, id: 'probe', trigger: 'probe' }, { ...completed, id: 'audit', kind: 'site-audit' }])).toBe(before)
})

test.each([false, true])('a revision change supersedes an in-flight old-history read (cached=%s)', async cached => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const key = getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({ client: heyClient, path: { name: 'demo' }, query: { window: '30d' } })
  let finishOld: ((value: { observed: string[] }) => void) | undefined
  if (cached) client.setQueryData(key, { observed: ['initial'] })
  const fetchLandscape = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
    .mockResolvedValue({ observed: ['fresh-rival'] })
  const { rerender } = renderHook(({ revision }) => {
    useQuery({ queryKey: key, queryFn: fetchLandscape, staleTime: 0 })
    useCompetitorLandscapeRefresh('demo', revision, true)
  }, {
    initialProps: { revision: ['before-pin'] as readonly unknown[] },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  await waitForState(() => expect(fetchLandscape).toHaveBeenCalledTimes(1))
  rerender({ revision: ['after-pin'] })
  await waitForState(() => expect(client.getQueryData(key)).toEqual({ observed: ['fresh-rival'] }))
  expect(fetchLandscape).toHaveBeenCalledTimes(2)
  await act(async () => { finishOld?.({ observed: ['stale-rival'] }) })
  expect(client.getQueryData(key)).toEqual({ observed: ['fresh-rival'] })
})

test('each revision refreshes all and only the active scopes for this project once', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
  const history = (name: string, scope: { groupKey?: string; scope?: 'all-markets' } = {}) => ({
    queryKey: getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({ client: heyClient, path: { name }, query: { window: '30d', ...scope } }),
    queryFn: vi.fn(async () => ({ observed: [] })),
    refetchOnWindowFocus: 'always' as const,
  })
  const queries = [history('demo'), history('demo', { groupKey: 'north' }), history('demo', { scope: 'all-markets' }), history('neighbor')]
  const reads = () => queries.map(query => query.queryFn.mock.calls.length)
  const { rerender } = renderHook(({ revision }) => {
    useQueries({ queries })
    useCompetitorLandscapeRefresh('demo', revision, true)
  }, {
    initialProps: { revision: ['history-1', 'pins-1', 'active-1', 'draft-none'] as readonly unknown[] },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  await waitForState(() => expect(reads()).toEqual([1, 1, 1, 1]))
  await act(async () => { invalidateQueriesForRunKind(client, 'answer-visibility', 'demo') })
  expect(reads()).toEqual([1, 1, 1, 1])
  rerender({ revision: ['history-2', 'pins-1', 'active-1', 'draft-none'] })
  await waitForState(() => expect(reads()).toEqual([2, 2, 2, 1]))
  rerender({ revision: ['history-2', 'pins-1', 'active-1', 'draft-none'] })
  expect(reads()).toEqual([2, 2, 2, 1])
  rerender({ revision: ['history-2', 'pins-2', 'active-1', 'draft-none'] })
  await waitForState(() => expect(reads()).toEqual([3, 3, 3, 1]))
  rerender({ revision: ['history-2', 'pins-2', 'active-1', 'draft-2'] })
  await waitForState(() => expect(reads()).toEqual([4, 4, 4, 1]))
  rerender({ revision: ['history-2', 'pins-2', 'active-2', 'draft-none'] })
  await waitForState(() => expect(reads()).toEqual([5, 5, 5, 1]))
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true) })
  await waitForState(() => expect(reads()).toEqual([6, 6, 6, 2]))
})

test('an input arriving is not a change: a first load reads competitor history once', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
  const fetchLandscape = vi.fn().mockResolvedValue({ observed: [] })
  const key = getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({ client: heyClient, path: { name: 'demo' }, query: { window: '30d' } })
  const { rerender } = renderHook(({ revision }) => {
    useQuery({ queryKey: key, queryFn: fetchLandscape, staleTime: 0 })
    useCompetitorLandscapeRefresh('demo', revision, true)
  }, {
    // The overview names the competitors; until it loads they are unknown.
    initialProps: { revision: ['history-1', undefined, 'draft-none'] as readonly unknown[] },
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  await waitForState(() => expect(fetchLandscape).toHaveBeenCalledTimes(1))
  rerender({ revision: ['history-1', ['rival.example='], 'draft-none'] })
  await act(async () => {})
  expect(fetchLandscape).toHaveBeenCalledTimes(1)
  // Control: the same input changing once known still refreshes.
  rerender({ revision: ['history-1', ['rival.example=Rival'], 'draft-none'] })
  await waitForState(() => expect(fetchLandscape).toHaveBeenCalledTimes(2))
  // A known input going unknown and back is not a change either.
  rerender({ revision: ['history-1', undefined, 'draft-none'] })
  rerender({ revision: ['history-1', ['rival.example=Rival'], 'draft-none'] })
  await act(async () => {})
  expect(fetchLandscape).toHaveBeenCalledTimes(2)
  // But one that comes back different is: the overview reloads after a
  // competitor edit and names a new list. The hook compares it with the last
  // known list, not with the unknown in between.
  rerender({ revision: ['history-1', undefined, 'draft-none'] })
  await act(async () => {})
  rerender({ revision: ['history-1', ['other.example=Other', 'rival.example=Rival'], 'draft-none'] })
  await waitForState(() => expect(fetchLandscape).toHaveBeenCalledTimes(3))
})

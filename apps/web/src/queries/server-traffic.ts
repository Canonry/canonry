import { useMemo } from 'react'
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import type {
  AiReferralEngine,
  TrafficEventKind,
  TrafficPagesSort,
  TrafficSeriesGranularity,
  TrafficSourceStatus,
} from '@canonry/canonry-contracts'
import { TrafficSourceStatuses } from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameTrafficEventsInfiniteOptions,
  getApiV1ProjectsByNameTrafficEventsOptions,
  getApiV1ProjectsByNameTrafficPagesInfiniteOptions,
  getApiV1ProjectsByNameTrafficPagesOptions,
  getApiV1ProjectsByNameTrafficSourcesByIdOptions,
  getApiV1ProjectsByNameTrafficSourcesOptions,
  getApiV1ProjectsByNameTrafficStatusOptions,
  getApiV1RunsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import {
  connectServerTrafficCloudRun,
  connectServerTrafficVercel,
  connectServerTrafficWordpress,
  heyClient,
  triggerServerTrafficSync,
  type ApiTrafficSyncResult,
  type TrafficConnectCloudRunRequest,
  type TrafficConnectVercelRequest,
  type TrafficConnectWordpressRequest,
} from '../api.js'
import type { MetricTone } from '../view-models.js'
import { TRAFFIC_STALE_MS } from './query-client.js'
import { invalidateProjectQueryDomain } from './query-invalidation.js'

export function toneFromTrafficSourceStatus(status: TrafficSourceStatus): MetricTone {
  switch (status) {
    case TrafficSourceStatuses.connected:
      return 'positive'
    case TrafficSourceStatuses.paused:
      return 'caution'
    case TrafficSourceStatuses.error:
      return 'negative'
    case TrafficSourceStatuses.archived:
      return 'neutral'
  }
}

export interface ServerTrafficEventsFilters {
  /** One kind, 'all', or several comma-separated (`trafficFetchKind`). */
  kind?: TrafficEventKind | 'all' | (string & {})
  sourceId?: string
  sinceMinutes?: number
  /** An exact span (one chart bucket). Takes the place of `sinceMinutes`. */
  range?: { since: string; until: string }
  limit?: number
  granularity?: TrafficSeriesGranularity
  groupBy?: string
  path?: string
  agent?: string
  pathClass?: string
  status?: string
  operator?: string
  verification?: string
  cursor?: string
}

/**
 * Coerce the filter object into the URL-string shape the generated SDK
 * expects (`limit` is `string` in the query schema because `?limit=10`
 * is always a string before parsing).
 */
function paramsForFilters(filters: ServerTrafficEventsFilters): {
  kind?: string
  sourceId?: string
  since?: string
  until?: string
  limit?: string
  granularity?: TrafficSeriesGranularity
  groupBy?: string
  path?: string
  agent?: string
  pathClass?: string
  status?: string
  operator?: string
  verification?: string
  cursor?: string
} {
  const params: {
    kind?: string
    sourceId?: string
    since?: string
    until?: string
    limit?: string
    granularity?: TrafficSeriesGranularity
    groupBy?: string
    path?: string
    agent?: string
    pathClass?: string
    status?: string
  operator?: string
  verification?: string
    cursor?: string
  } = {}
  if (filters.kind && filters.kind !== 'all') params.kind = filters.kind
  if (filters.sourceId) params.sourceId = filters.sourceId
  if (filters.range) {
    params.since = filters.range.since
    params.until = filters.range.until
  } else if (filters.sinceMinutes !== undefined) {
    params.since = new Date(Date.now() - filters.sinceMinutes * 60_000).toISOString()
  }
  if (filters.limit !== undefined) params.limit = String(filters.limit)
  if (filters.granularity !== undefined) params.granularity = filters.granularity
  if (filters.groupBy) params.groupBy = filters.groupBy
  if (filters.path) params.path = filters.path
  if (filters.agent) params.agent = filters.agent
  if (filters.pathClass) params.pathClass = filters.pathClass
  if (filters.status) params.status = filters.status
  if (filters.operator) params.operator = filters.operator
  if (filters.verification) params.verification = filters.verification
  if (filters.cursor) params.cursor = filters.cursor
  return params
}

export interface ServerTrafficPagesFilters {
  range?: { since: string; until: string }
  sourceId?: string
  domain?: string
  path?: string
  pathClass?: string
  sort?: TrafficPagesSort
  engine?: AiReferralEngine
  limit?: number
  cursor?: string
}

function paramsForPagesFilters(filters: ServerTrafficPagesFilters): {
  since?: string
  until?: string
  sourceId?: string
  domain?: string
  path?: string
  pathClass?: string
  sort?: TrafficPagesSort
  engine?: AiReferralEngine
  limit?: number
  cursor?: string
} {
  const params: {
    since?: string
    until?: string
    sourceId?: string
    domain?: string
    path?: string
    pathClass?: string
    sort?: TrafficPagesSort
    engine?: AiReferralEngine
    limit?: number
    cursor?: string
  } = {}
  if (filters.range) {
    params.since = filters.range.since
    params.until = filters.range.until
  }
  if (filters.sourceId) params.sourceId = filters.sourceId
  if (filters.domain) params.domain = filters.domain
  if (filters.path) params.path = filters.path
  if (filters.pathClass) params.pathClass = filters.pathClass
  if (filters.sort !== undefined) params.sort = filters.sort
  if (filters.engine !== undefined) params.engine = filters.engine
  if (filters.limit !== undefined) params.limit = filters.limit
  if (filters.cursor) params.cursor = filters.cursor
  return params
}

/**
 * Invalidate every generated traffic query for a project. The generated
 * `<op>QueryKey` helpers produce flat keys (`[{ _id: 'getApiV1ProjectsByNameTrafficSources', … }]`)
 * with no shared hierarchical prefix, so we match by operation-id pattern
 * rather than invalidating each one individually — keeps it robust against
 * new traffic endpoints landing in the SDK.
 */
function invalidateTrafficQueries(queryClient: QueryClient) {
  void invalidateProjectQueryDomain(queryClient, 'traffic')
}

export function useServerTrafficSources(project: string | null) {
  return useQuery({
    ...getApiV1ProjectsByNameTrafficSourcesOptions({ client: heyClient, path: { name: project ?? '' } }),
    enabled: Boolean(project),
    staleTime: TRAFFIC_STALE_MS,
  })
}

export function useServerTrafficStatus(project: string | null) {
  return useQuery({
    ...getApiV1ProjectsByNameTrafficStatusOptions({ client: heyClient, path: { name: project ?? '' } }),
    enabled: Boolean(project),
    staleTime: TRAFFIC_STALE_MS,
  })
}

export function useServerTrafficSource(project: string | null, sourceId: string | null) {
  return useQuery({
    ...getApiV1ProjectsByNameTrafficSourcesByIdOptions({
      client: heyClient,
      path: { name: project ?? '', id: sourceId ?? '' },
    }),
    enabled: Boolean(project && sourceId),
    staleTime: TRAFFIC_STALE_MS,
  })
}

export function useServerTrafficEvents(
  project: string | null,
  filters: ServerTrafficEventsFilters,
  options: { enabled?: boolean; keepPreviousData?: boolean } = {},
) {
  // CRITICAL: memoize the query params on `filters.sinceMinutes`, NOT
  // on every render. `paramsForFilters` computes `since` via
  // `Date.now() - sinceMinutes * 60_000`, so calling it inline inside
  // useQuery on every render produced a new ISO string → new query key
  // → react-query treated it as a fresh query → fetched → re-rendered
  // with new data → new query key → fetched again. Infinite loop, with
  // every cached response retained for cacheTime (5 min default) so
  // browser memory climbed monotonically.
  //
  // Memoizing snaps `since` to the moment `sinceMinutes` changed (or
  // the page mounted), so the query key is stable until the user picks
  // a different window. The data is still "last N minutes from now" in
  // intent — it just doesn't tick forward on every render frame.
  // The range is keyed by its two strings, never the object, for the same reason.
  const stableQuery = useMemo(
    () => paramsForFilters(filters),
    [
      filters.kind,
      filters.sourceId,
      filters.sinceMinutes,
      filters.range?.since,
      filters.range?.until,
      filters.limit,
      filters.granularity,
      filters.groupBy,
      filters.path,
      filters.agent,
      filters.pathClass,
      filters.status,
      filters.operator,
      filters.verification,
      filters.cursor,
    ],
  )
  return useQuery({
    ...getApiV1ProjectsByNameTrafficEventsOptions({
      client: heyClient,
      path: { name: project ?? '' },
      query: stableQuery,
    }),
    enabled: Boolean(project) && options.enabled !== false,
    staleTime: TRAFFIC_STALE_MS,
    ...(options.keepPreviousData ? { placeholderData: keepPreviousData } : {}),
  })
}

export function useServerTrafficEventsInfinite(
  project: string | null,
  filters: Omit<ServerTrafficEventsFilters, 'cursor'>,
  options: { enabled?: boolean } = {},
) {
  const stableQuery = useMemo(
    () => paramsForFilters(filters),
    [
      filters.kind,
      filters.sourceId,
      filters.sinceMinutes,
      filters.range?.since,
      filters.range?.until,
      filters.limit,
      filters.granularity,
      filters.groupBy,
      filters.path,
      filters.agent,
      filters.pathClass,
      filters.status,
      filters.operator,
      filters.verification,
    ],
  )
  const input = {
    client: heyClient,
    path: { name: project ?? '' },
    query: stableQuery,
  }
  return useInfiniteQuery({
    ...getApiV1ProjectsByNameTrafficEventsInfiniteOptions(input),
    initialPageParam: { path: input.path, query: input.query },
    getNextPageParam: (lastPage) => lastPage.eventRows.nextCursor ?? undefined,
    enabled: Boolean(project) && options.enabled !== false,
    staleTime: TRAFFIC_STALE_MS,
  })
}

export function useServerTrafficPages(
  project: string | null,
  filters: ServerTrafficPagesFilters,
  options: { enabled?: boolean; keepPreviousData?: boolean } = {},
) {
  const stableQuery = useMemo(
    () => paramsForPagesFilters(filters),
    [
      filters.range?.since,
      filters.range?.until,
      filters.sourceId,
      filters.domain,
      filters.path,
      filters.pathClass,
      filters.sort,
      filters.engine,
      filters.limit,
      filters.cursor,
    ],
  )
  return useQuery({
    ...getApiV1ProjectsByNameTrafficPagesOptions({
      client: heyClient,
      path: { name: project ?? '' },
      query: stableQuery,
    }),
    enabled: Boolean(project) && options.enabled !== false,
    staleTime: TRAFFIC_STALE_MS,
    ...(options.keepPreviousData ? { placeholderData: keepPreviousData } : {}),
  })
}

export function useServerTrafficPagesInfinite(
  project: string | null,
  filters: Omit<ServerTrafficPagesFilters, 'cursor'>,
  options: { enabled?: boolean } = {},
) {
  const stableQuery = useMemo(
    () => paramsForPagesFilters(filters),
    [
      filters.range?.since,
      filters.range?.until,
      filters.sourceId,
      filters.domain,
      filters.path,
      filters.pathClass,
      filters.sort,
      filters.engine,
      filters.limit,
    ],
  )
  const input = {
    client: heyClient,
    path: { name: project ?? '' },
    query: stableQuery,
  }
  return useInfiniteQuery({
    ...getApiV1ProjectsByNameTrafficPagesInfiniteOptions(input),
    initialPageParam: { path: input.path, query: input.query },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(project) && options.enabled !== false,
    staleTime: TRAFFIC_STALE_MS,
  })
}

export function useConnectServerTrafficCloudRun(project: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: TrafficConnectCloudRunRequest) => {
      if (!project) throw new Error('Project is required to connect a Cloud Run source')
      return connectServerTrafficCloudRun(project, request)
    },
    onSuccess: () => {
      if (!project) return
      invalidateTrafficQueries(queryClient)
    },
  })
}

export function useConnectServerTrafficWordpress(project: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: TrafficConnectWordpressRequest) => {
      if (!project) throw new Error('Project is required to connect a WordPress source')
      return connectServerTrafficWordpress(project, request)
    },
    onSuccess: () => {
      if (!project) return
      invalidateTrafficQueries(queryClient)
    },
  })
}

export function useConnectServerTrafficVercel(project: string | null) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: TrafficConnectVercelRequest) => {
      if (!project) throw new Error('Project is required to connect a Vercel source')
      return connectServerTrafficVercel(project, request)
    },
    onSuccess: () => {
      if (!project) return
      invalidateTrafficQueries(queryClient)
    },
  })
}

export function useSyncServerTrafficSource(project: string | null, sourceId: string | null) {
  const queryClient = useQueryClient()
  return useMutation<ApiTrafficSyncResult, Error, { sinceMinutes?: number } | void>({
    mutationFn: (variables) => {
      if (!project || !sourceId) throw new Error('Project and sourceId are required to sync')
      return triggerServerTrafficSync(project, sourceId, variables ?? undefined)
    },
    onSuccess: () => {
      if (!project) return
      invalidateTrafficQueries(queryClient)
      // Refresh the top-level runs list so the just-created sync run
      // appears. Exact-key match (not a `getApiV1Runs` prefix) so we
      // don't churn unrelated run-detail caches.
      void queryClient.invalidateQueries({ queryKey: getApiV1RunsQueryKey({ client: heyClient }) })
    },
  })
}

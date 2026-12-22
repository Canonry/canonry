import { afterEach, describe, expect, onTestFinished, test } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { waitForState } from './wait-for-state.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'

import { useProjectDashboard } from '../src/queries/use-project-dashboard.js'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function project(name: string) {
  return {
    id: `${name}-id`, name, displayName: name, canonicalDomain: `${name}.example`,
    ownedDomains: [], aliases: [], country: 'US', language: 'en', tags: [], labels: [],
    providers: [], providerModels: {}, measurement: null, locations: [], defaultLocation: null,
    autoExtractBacklinks: false, configSource: 'config', configRevision: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function run(id: string, projectName: string, createdAt: string, trigger = 'manual') {
  return {
    id, projectId: `${projectName}-id`, kind: 'answer-visibility', status: 'completed', trigger,
    createdAt, startedAt: createdAt, finishedAt: createdAt, location: null, error: null,
  }
}

function pathOf(input: RequestInfo | URL): string {
  const url = input instanceof Request ? input.url : String(input)
  return url.replace(/^https?:\/\/[^/]+/, '') || url
}

function installFetch(handler: (path: string) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => handler(pathOf(input))) as typeof fetch
  return () => { globalThis.fetch = realFetch }
}

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children)
  }
  return { Wrapper, client }
}

function projectNameFrom(path: string): string {
  return path.match(/^\/api\/v1\/projects\/([^/?]+)/)?.[1] ?? 'alpha'
}

function standardResponse(path: string, runs = [run('run-1', 'alpha', '2026-01-01T00:00:00.000Z')]): Response {
  if (/^\/api\/v1\/projects\/[^/]+\/runs/.test(path)) return jsonResponse(runs)
  if (/^\/api\/v1\/projects\/[^/]+\/overview/.test(path)) return jsonResponse(null)
  if (/^\/api\/v1\/projects\/[^/]+\/queries/.test(path)) return jsonResponse([])
  if (/^\/api\/v1\/projects\/[^/]+\/timeline/.test(path)) return jsonResponse([])
  if (/^\/api\/v1\/runs\//.test(path)) return jsonResponse({ id: path.split('/').at(-1), snapshots: [] })
  if (/^\/api\/v1\/projects\/[^/?]+/.test(path)) return jsonResponse(project(projectNameFrom(path)))
  return jsonResponse({ error: `unexpected ${path}` }, 404)
}

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

describe('useProjectDashboard', () => {
  test('loads only project metadata and project-scoped runs by default', async () => {
    const paths: string[] = []
    const restoreFetch = installFetch(path => {
      paths.push(path)
      return standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())

    const { result } = renderHook(() => useProjectDashboard('alpha'), { wrapper: Wrapper })

    await waitForState(() => expect(result.current.project?.name).toBe('alpha'))
    expect(paths.some(path => /\/overview(?:\?|$)/.test(path))).toBe(false)
    expect(paths.some(path => /\/(?:queries|timeline)(?:\?|$)/.test(path))).toBe(false)
    expect(paths.some(path => /^\/api\/v1\/runs\//.test(path))).toBe(false)
    expect(paths.some(path => /\/(?:competitors|insights)(?:\?|$)|\/google\/gsc\/coverage|\/bing\/coverage/.test(path))).toBe(false)
  })

  test('keeps core metadata and overview usable while evidence is stalled', async () => {
    let releaseEvidence: (() => void) | undefined
    const stalledEvidence = new Promise<Response>(resolve => { releaseEvidence = () => resolve(jsonResponse([])) })
    const restoreFetch = installFetch(path => {
      if (/\/(?:queries|timeline)(?:\?|$)/.test(path)) return stalledEvidence
      return standardResponse(path)
    })
    onTestFinished(() => { releaseEvidence?.(); restoreFetch() })
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())

    const { result } = renderHook(
      () => useProjectDashboard('alpha', { overview: true, evidence: true }),
      { wrapper: Wrapper },
    )

    await waitForState(() => {
      expect(result.current.project?.name).toBe('alpha')
      expect(result.current.overviewLoading).toBe(false)
    })
    expect(result.current.evidenceLoading).toBe(true)
  })

  test('starts and stops evidence reads only when evidence is enabled', async () => {
    const paths: string[] = []
    const restoreFetch = installFetch(path => {
      paths.push(path)
      return standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())

    const { result, rerender } = renderHook(
      ({ evidence }: { evidence: boolean }) => useProjectDashboard('alpha', { evidence }),
      { initialProps: { evidence: false }, wrapper: Wrapper },
    )
    await waitForState(() => expect(result.current.project?.name).toBe('alpha'))
    expect(paths.some(path => /\/(?:queries|timeline)(?:\?|$)/.test(path))).toBe(false)

    rerender({ evidence: true })
    await waitForState(() => expect(result.current.evidenceLoading).toBe(false))
    expect(paths.some(path => /\/queries(?:\?|$)/.test(path))).toBe(true)
    expect(paths.some(path => /\/timeline(?:\?|$)/.test(path))).toBe(true)
    expect(paths.some(path => /^\/api\/v1\/runs\/run-1(?:\?|$)/.test(path))).toBe(true)

    const evidenceReads = paths.filter(path => /\/(?:queries|timeline)(?:\?|$)/.test(path)).length
    rerender({ evidence: false })
    expect(paths.filter(path => /\/(?:queries|timeline)(?:\?|$)/.test(path)).length).toBe(evidenceReads)
  })

  test('rotates evidence to the latest whole check, with every location and the history back to the check before', async () => {
    const day = (month: number, date: number) => new Date(Date.UTC(2026, month - 1, date)).toISOString()
    const asked = (id: string, createdAt: string) => ({ ...run(id, 'alpha', createdAt), queries: ['roof repair'] })
    const generations = [
      [run('old', 'alpha', day(1, 1)), run('probe', 'alpha', day(2, 1), 'probe')],
      [run('new-a', 'alpha', day(3, 1)), run('new-b', 'alpha', day(3, 1)), run('probe', 'alpha', day(4, 1), 'probe')],
      // Setup ran chosen queries before the first check. More sit between the checks and after the last one.
      [asked('setup', '2025-12-30T00:00:00.000Z'), run('old-a', 'alpha', day(1, 1)), run('old-b', 'alpha', day(1, 1)), ...Array.from({ length: 20 }, (_, index) => asked(`asked-${index}`, day(2, index + 1))),
        run('new-a', 'alpha', day(3, 1)), run('new-b', 'alpha', day(3, 1)), asked('asked-since', day(3, 5)),
        { ...run('part-of-the-plan', 'alpha', day(3, 6)), measurementScope: { groupKeys: ['lake'] } }],
      // Seven checks of three places are 21 runs.
      Array.from({ length: 21 }, (_, index) => run(`place-${index}`, 'alpha', day(5, 1 + Math.floor(index / 3) * 2))),
      // York was in the first two checks only. Leeds has been checked 24 times since.
      [['York', 1], ['Leeds', 1], ['York', 3], ['Leeds', 3], ...Array.from({ length: 24 }, (_, index) => ['Leeds', 5 + index] as const)]
        .map(([place, date]) => ({ ...run(`${place}-${date}`, 'alpha', day(7, date as number)), location: place })),
    ]
    // Then York is asked again, and its check is the project's newest too.
    generations.push([...generations[4]!, { ...run('York-29', 'alpha', day(7, 29)), location: 'York' }])
    // The site moved to an Advanced plan in June. Its checks are never compared with the ones from before.
    const planned = (id: string, createdAt: string) => ({ ...run(id, 'alpha', createdAt), measurementPlanVersionId: 'plan-1' })
    generations.push([run('simple', 'alpha', day(5, 1)), planned('advanced-1', day(6, 1)), planned('advanced-2', day(8, 1))])
    let generation = 0
    const paths: string[] = []
    const restoreFetch = installFetch(path => {
      paths.push(path)
      if (/^\/api\/v1\/projects\/alpha\/runs/.test(path)) return jsonResponse(generations[generation])
      return standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())
    const { result, rerender } = renderHook(
      ({ place }: { place?: string }) => useProjectDashboard('alpha', { evidence: true, place }),
      { initialProps: {}, wrapper: Wrapper },
    )

    // Nothing says there was no check until the runs are read.
    expect(result.current.newestCheckAt).toBeUndefined()
    await waitForState(() => expect(result.current.latestVisibilityRevision).toBe('2026-01-01T00:00:00.000Z:old'))
    await waitForState(() => expect(paths.some(path => /\/runs\/old(?:\?|$)/.test(path))).toBe(true))
    generation = 1
    await act(async () => { await result.current.refetch() })

    await waitForState(() => expect(result.current.latestVisibilityRevision).toBe('2026-03-01T00:00:00.000Z:new-a,new-b'))
    await waitForState(() => {
      expect(paths.some(path => /\/runs\/new-a(?:\?|$)/.test(path))).toBe(true)
      expect(paths.some(path => /\/runs\/new-b(?:\?|$)/.test(path))).toBe(true)
    })
    expect(paths.some(path => /\/runs\/probe(?:\?|$)/.test(path))).toBe(false)

    const readsOf = async (next: number, revision: string, place?: string) => {
      generation = next
      paths.length = 0
      rerender({ place })
      await act(async () => { await result.current.refetch() })
      await waitForState(() => expect(result.current.latestVisibilityRevision).toBe(revision))
      await waitForState(() => expect(result.current.evidenceLoading).toBe(false))
      const evidence = paths.slice(paths.findLastIndex(path => /\/timeline/.test(path)))
      return { history: evidence[0]!.split('?')[1], answers: evidence.flatMap(path => path.match(/^\/api\/v1\/runs\/([^?]+)/)?.[1] ?? []) }
    }
    expect(await readsOf(2, `${day(3, 6)}:asked-since,new-a,new-b,part-of-the-plan`)).toEqual({ history: 'limit=26', answers: ['new-a', 'new-b', 'asked-since'] })
    expect(result.current.firstCheckAt).toBe(day(1, 1))
    expect(await readsOf(3, `${day(5, 13)}:place-18,place-19,place-20`)).toEqual({ history: 'limit=21', answers: ['place-18', 'place-19', 'place-20'] })
    // One place reads its own newest check, however old, and the history back to the check it had before.
    expect(await readsOf(4, `${day(7, 28)}:Leeds-28`)).toEqual({ history: 'limit=20', answers: ['Leeds-28'] })
    expect(result.current.newestCheckAt).toBe(day(7, 28))
    expect(await readsOf(4, `${day(7, 3)}:York-3`, 'york')).toEqual({ history: 'limit=28', answers: ['York-3'] })
    expect(result.current.newestCheckAt).toBe(day(7, 3))
    // Both read the same newest check. York's needs more history, so picking York reads again.
    expect(await readsOf(5, `${day(7, 29)}:York-29`)).toEqual({ history: 'limit=20', answers: ['York-29'] })
    paths.length = 0
    rerender({ place: 'york' })
    await waitForState(() => expect(paths.filter(path => /\/timeline/.test(path)).map(path => path.split('?')[1])).toEqual(['limit=27']))

    await readsOf(6, `${day(8, 1)}:advanced-2`)
    expect(result.current.firstCheckAt).toBe(day(6, 1))
  })

  test('refetching core state does not activate disabled optional queries', async () => {
    const paths: string[] = []
    const restoreFetch = installFetch(path => {
      paths.push(path)
      return standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())
    const { result } = renderHook(() => useProjectDashboard('alpha'), { wrapper: Wrapper })

    await waitForState(() => expect(result.current.project?.name).toBe('alpha'))
    await act(async () => { await result.current.refetch() })
    expect(paths.some(path => /\/(?:overview|queries|timeline)(?:\?|$)/.test(path))).toBe(false)
    expect(paths.some(path => /^\/api\/v1\/runs\//.test(path))).toBe(false)
  })

  test('isolates optional data when the project changes', async () => {
    const paths: string[] = []
    const restoreFetch = installFetch(path => {
      paths.push(path)
      return standardResponse(path, [run(`${projectNameFrom(path)}-run`, projectNameFrom(path), '2026-01-01T00:00:00.000Z')])
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())
    const { result, rerender } = renderHook(
      ({ name }: { name: string }) => useProjectDashboard(name, { overview: true }),
      { initialProps: { name: 'alpha' }, wrapper: Wrapper },
    )
    await waitForState(() => expect(result.current.project?.name).toBe('alpha'))

    rerender({ name: 'beta' })
    await waitForState(() => expect(result.current.project?.name).toBe('beta'))
    await waitForState(() => expect(paths.some(path => /^\/api\/v1\/projects\/beta\/overview/.test(path))).toBe(true))
    expect(result.current.latestVisibilityRevision).toBe('2026-01-01T00:00:00.000Z:beta-run')
  })

  test.each(['project', 'runs'])('stops the answer loading state when %s fails', async (failedRequest) => {
    const restoreFetch = installFetch(path => {
      const isFailedRequest = failedRequest === 'project'
        ? path === '/api/v1/projects/alpha'
        : path.startsWith('/api/v1/projects/alpha/runs')
      return isFailedRequest
        ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'try again' } }, 500)
        : standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())
    const { result } = renderHook(() => useProjectDashboard('alpha', { evidence: true }), { wrapper: Wrapper })

    await waitForState(() => expect(result.current.isError).toBe(true))
    expect(result.current.evidenceLoading).toBe(false)
    expect(result.current.commandCenter).toBeNull()
  })

  test('keeps cached optional results visible when a background refresh fails', async () => {
    let failRefresh = false
    const restoreFetch = installFetch(path => {
      if (failRefresh && /\/(?:overview|timeline)(?:\?|$)/.test(path)) {
        return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'try again' } }, 500)
      }
      return standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())
    const { result } = renderHook(
      () => useProjectDashboard('alpha', { overview: true, evidence: true }),
      { wrapper: Wrapper },
    )
    await waitForState(() => {
      expect(result.current.overviewLoading).toBe(false)
      expect(result.current.evidenceLoading).toBe(false)
    })
    failRefresh = true
    await act(async () => { await result.current.refetch() })

    expect(client.getQueryState(['project-dashboard-full', 'alpha-id', 'run-1', 'overview'])?.status).toBe('error')
    expect(client.getQueryState(['project-dashboard-full', 'alpha-id', 'run-1', null, 'evidence'])?.status).toBe('error')
    expect(result.current.overviewError).toBe(false)
    expect(result.current.evidenceError).toBe(false)
    expect(result.current.commandCenter?.project.name).toBe('alpha')
  })

  test('exposes optional failures and retries the active optional query', async () => {
    let overviewAttempts = 0
    const restoreFetch = installFetch(path => {
      if (/\/overview(?:\?|$)/.test(path)) {
        overviewAttempts += 1
        return overviewAttempts === 1
          ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'try again' } }, 500)
          : jsonResponse(null)
      }
      return standardResponse(path)
    })
    onTestFinished(restoreFetch)
    const { Wrapper, client } = makeWrapper()
    onTestFinished(() => client.clear())
    const { result } = renderHook(() => useProjectDashboard('alpha', { overview: true }), { wrapper: Wrapper })

    await waitForState(() => expect(result.current.overviewError).toBe(true))
    await act(async () => { await result.current.refetch() })
    await waitForState(() => expect(result.current.overviewError).toBe(false))
    expect(overviewAttempts).toBeGreaterThanOrEqual(2)
  })
})

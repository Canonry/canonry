import { describe, it, expect } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import {
  patchProjectDashboardCache,
} from '../src/pages/ProjectPage.js'
import type { ApiProject } from '../src/api.js'

/**
 * Regression test for the cross-project cache corruption in
 * `handleUpdateProject`: the detail-cache patch matched on the key head
 * (`'project-dashboard-full'`) alone, so saving project A's engine settings
 * overwrote the cached `.project` of every OTHER project that had been
 * visited this session. `useProjectDashboard` builds `commandCenter` from
 * that entry, so project B's settings screen then rendered project A — and
 * the form saved to A.
 */
describe('patchProjectDashboardCache', () => {
  function project(id: string, name: string, providerModels: Record<string, string> = {}): ApiProject {
    return {
      id,
      name,
      displayName: name,
      canonicalDomain: `${name}.com`,
      ownedDomains: [],
      aliases: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['openai'],
      providerModels,
      locations: [],
      defaultLocation: null,
      autoExtractBacklinks: false,
      configSource: 'cli',
      configRevision: 1,
    } as unknown as ApiProject
  }

  function seed(queryClient: QueryClient, p: ApiProject, runIdsKey = 'run-1') {
    queryClient.setQueryData(['project-dashboard-full', p.id, runIdsKey], { project: p, queries: [] })
  }

  function cached(queryClient: QueryClient, projectId: string, runIdsKey = 'run-1') {
    return queryClient.getQueryData<{ project: ApiProject }>(['project-dashboard-full', projectId, runIdsKey])
  }

  it('patches every revision of the edited project and leaves unrelated data untouched', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const a = project('id-a', 'client-a')
    const b = project('id-b', 'client-b')
    seed(queryClient, a)
    seed(queryClient, a, 'run-2')
    queryClient.setQueryData(['project-overview-slim', 'id-a', 'run-1'], { project: a })
    queryClient.setQueryData(['project-dashboard-full', 'id-a', 'none'], { queries: [] })
    seed(queryClient, b)

    const savedA = project('id-a', 'client-a', { openai: 'gpt-5' })
    patchProjectDashboardCache(queryClient, savedA)

    expect(cached(queryClient, 'id-a')?.project.providerModels).toEqual({ openai: 'gpt-5' })
    // The whole point: B still holds B, not A.
    expect(cached(queryClient, 'id-b')?.project).toBe(b)
    expect(cached(queryClient, 'id-b')?.project.id).toBe('id-b')
    expect(cached(queryClient, 'id-b')?.project.providerModels).toEqual({})

    expect(cached(queryClient, 'id-a', 'run-2')?.project.providerModels).toEqual({ openai: 'gpt-5' })
    expect(queryClient.getQueryData<{ project: ApiProject }>(['project-overview-slim', 'id-a', 'run-1'])?.project).toBe(a)
    expect(queryClient.getQueryData(['project-dashboard-full', 'id-a', 'none'])).toEqual({ queries: [] })

    queryClient.clear()
  })
})

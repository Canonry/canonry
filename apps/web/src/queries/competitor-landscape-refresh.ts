import { useEffect, useRef } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { RunDto } from '@canonry/canonry-contracts'

/** Every contributing run, not just the latest: older runs can finish later. */
export function competitorEvidenceRevision(runs: readonly Pick<RunDto, 'id' | 'kind' | 'status' | 'trigger'>[]): string {
  return JSON.stringify(runs
    .filter(run => run.kind === 'answer-visibility' && run.trigger !== 'probe'
      && (run.status === 'completed' || run.status === 'partial'))
    .map(run => [run.id, run.status] as const)
    .sort(([left], [right]) => left.localeCompare(right)))
}

export async function invalidateCompetitorLandscapes(
  queryClient: Pick<QueryClient, 'invalidateQueries' | 'cancelQueries'>,
  projectName: string,
  refetchType: 'active' | 'none' = 'active',
): Promise<void> {
  const predicate = (query: { queryKey: readonly unknown[] }) => {
    const key = query.queryKey[0] as { _id?: string; path?: { name?: string } } | undefined
    return key?.path?.name === projectName && (
      key._id === 'getApiV1ProjectsByNameAnalyticsCompetitors' || key._id === 'getApiV1ProjectsByNameCompetitorSuggestions'
    )
  }
  // invalidateQueries alone deduplicates an initial request with no cached
  // data, even with cancelRefetch enabled. A changed revision must supersede
  // that old request too, or its result can hide a new competitor until focus.
  if (refetchType === 'active') await queryClient.cancelQueries({ predicate })
  return queryClient.invalidateQueries({ predicate, refetchType })
}

/**
 * Polling and embeds have no completion notification; evidence changes own the refresh.
 *
 * `revision` lists the evidence the history depends on, one part per source.
 * A part is `undefined` while its read is still loading. Arriving is not a
 * change: the server already counted that evidence, so the history read made
 * at mount stands. Only a part that changes from one known value to another
 * refreshes the history.
 */
export function useCompetitorLandscapeRefresh(projectName: string, revision: readonly unknown[], enabled: boolean): void {
  const queryClient = useQueryClient()
  const parts = revision.map(part => part === undefined ? undefined : JSON.stringify(part))
  const key = JSON.stringify(parts.map(part => part ?? null))
  const previous = useRef({ projectName, parts, enabled })
  useEffect(() => {
    const before = previous.current
    const sameProject = before.projectName === projectName
    // A part that goes unknown again keeps its last known value.
    previous.current = { projectName, parts: parts.map((part, index) => part ?? (sameProject ? before.parts[index] : undefined)), enabled }
    // Mounts, project navigation and re-enabling already fetch through useQuery.
    if (!enabled || !before.enabled || !sameProject) return
    const changed = parts.some((part, index) => part !== undefined && before.parts[index] !== undefined && part !== before.parts[index])
    if (changed) void invalidateCompetitorLandscapes(queryClient, projectName)
    // `key` stands for `parts`, which is rebuilt each render.
  }, [enabled, projectName, queryClient, key])
}

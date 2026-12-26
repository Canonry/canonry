import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import {
  getApiV1RunsOptions,
  getApiV1RunsQueryKey,
  postApiV1RunsByIdCancelMutation,
} from '@canonry/canonry-api-client/react-query'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../../lib/extract-error-message.js'

import { heyClient, isDashboardManagedSweeps, type ApiRun } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { addToast } from '../../lib/toast-store.js'
import { cn } from '../../lib/utils.js'
import { RUNS_STALE_MS } from '../../queries/query-client.js'

export interface JobLineProps {
  /** Prefer active checks belonging to the sidebar's active project when present. */
  projectId?: string | null
  /** Optional pre-fetched run list; otherwise polled directly every 3s while active. */
  runs?: readonly ApiRun[]
  className?: string
}

function isActiveCheckRun(run: ApiRun): boolean {
  return (
    run.kind === RunKinds['answer-visibility']
    && (run.status === RunStatuses.queued || run.status === RunStatuses.running)
    && run.trigger !== RunTriggers.probe
  )
}

interface ActiveCheckGroup {
  projectId: string
  createdAt: string
  runs: ApiRun[]
}

function selectActiveCheck(runs: readonly ApiRun[], preferredProjectId?: string | null): ActiveCheckGroup | null {
  const active = runs.filter(isActiveCheckRun)
  if (active.length === 0) return null

  const groups = new Map<string, ActiveCheckGroup>()
  for (const run of active) {
    const key = `${run.projectId}::${run.createdAt}`
    const existing = groups.get(key)
    if (existing) existing.runs.push(run)
    else groups.set(key, { projectId: run.projectId, createdAt: run.createdAt, runs: [run] })
  }

  const sorted = [...groups.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  if (preferredProjectId) {
    const preferred = sorted.find(group => group.projectId === preferredProjectId)
    if (preferred) return preferred
  }
  return sorted[0] ?? null
}

function formatRunningLabel(runs: readonly ApiRun[]): string {
  let saved = 0
  let planned = 0
  let hasSaved = false
  let hasPlanned = false

  for (const run of runs) {
    if (typeof run.answerCount === 'number') {
      saved += run.answerCount
      hasSaved = true
    }
    if (typeof run.plannedAnswers === 'number' && run.plannedAnswers > 0) {
      planned += run.plannedAnswers
      hasPlanned = true
    }
  }

  if (hasPlanned && saved <= planned) {
    return `AI check running, ${saved} of ${planned} ${planned === 1 ? 'answer' : 'answers'}`
  }
  if (hasSaved) {
    return `AI check running, ${saved} ${saved === 1 ? 'answer' : 'answers'}`
  }
  return 'AI check running'
}

export function JobLine({ projectId, runs: providedRuns, className }: JobLineProps) {
  const { canWrite } = useAccount()
  const canStop = canWrite && !isDashboardManagedSweeps()
  const queryClient = useQueryClient()

  const runsQuery = useQuery({
    ...getApiV1RunsOptions({ client: heyClient, query: { kind: RunKinds['answer-visibility'] } }),
    enabled: providedRuns === undefined,
    staleTime: RUNS_STALE_MS,
    refetchInterval: query => (Array.isArray(query.state.data) && query.state.data.some(isActiveCheckRun) ? 3000 : false),
  })

  const runs = Array.isArray(providedRuns) ? providedRuns : Array.isArray(runsQuery.data) ? runsQuery.data : []
  const activeCheck = useMemo(() => selectActiveCheck(runs, projectId), [runs, projectId])

  const cancelMutation = useMutation({
    ...postApiV1RunsByIdCancelMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })

  if (!activeCheck) return null

  const statusText = formatRunningLabel(activeCheck.runs)

  const handleStop = async () => {
    if (!canStop || cancelMutation.isPending) return
    try {
      const results = await Promise.allSettled(
        activeCheck.runs.map(run => cancelMutation.mutateAsync({ path: { id: run.id } })),
      )
      const failed = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      await queryClient.invalidateQueries({
        predicate: query =>
          Array.isArray(query.queryKey)
          && (
            (typeof query.queryKey[0] === 'object'
              && query.queryKey[0] !== null
              && (query.queryKey[0] as { _id?: string })._id === 'getApiV1Runs')
            || query.queryKey[0] === getApiV1RunsQueryKey({ client: heyClient })[0]
          ),
      })
      if (failed) {
        addToast({
          title: 'Could not stop AI check',
          detail: extractErrorMessage(failed.reason),
          tone: 'negative',
        })
      }
    } catch (err: unknown) {
      addToast({
        title: 'Could not stop AI check',
        detail: extractErrorMessage(err),
        tone: 'negative',
      })
    }
  }

  return (
    <span role="status" className={cn('busy inline-flex items-center gap-2.5 pr-2 text-copy-14 text-secondary', className)}>
      <LoaderCircle className="size-4 shrink-0 text-(--you) motion-safe:animate-spin" aria-hidden="true" />
      <span className="truncate">{statusText}</span>
      {canStop && (
        <button
          type="button"
          disabled={cancelMutation.isPending}
          onClick={() => {
            void handleStop()
          }}
          className="link ml-1 shrink-0 cursor-pointer text-copy-14 disabled:cursor-default disabled:opacity-50"
        >
          {cancelMutation.isPending ? 'Stopping…' : 'Stop'}
        </button>
      )}
    </span>
  )
}

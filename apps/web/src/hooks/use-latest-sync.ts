import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiV1ProjectsByNameRunsOptions } from '@canonry/canonry-api-client/react-query'
import { RunStatuses, type RunKind } from '@canonry/canonry-contracts'

import { heyClient } from '../api.js'
import { isTerminalRunStatus } from '../lib/run-tracker-store.js'
import { invalidateQueriesForRunKind } from '../queries/run-invalidations.js'

const SYNC_POLL_MS = 2_000

export function latestSyncOptions(projectName: string, kind: RunKind) {
  return getApiV1ProjectsByNameRunsOptions({ client: heyClient, path: { name: projectName }, query: { kind, limit: 1 } })
}

/** The newest sync of one kind, whoever started it, read again every two seconds until it ends. */
export function useNewestSync(projectName: string, kind: RunKind, enabled: boolean) {
  const latest = useQuery({
    ...latestSyncOptions(projectName, kind),
    enabled,
    refetchInterval: query => {
      const run = query.state.data?.[0]
      return run && !isTerminalRunStatus(run.status) ? SYNC_POLL_MS : false
    },
  }).data?.[0]
  return { latest, running: latest !== undefined && !isTerminalRunStatus(latest.status) }
}

/**
 * The newest sync, for the panel that shows how it went. The run, not the request
 * that queued it, says when it ends: `onEnd` then gets the outcome to show, and the
 * data it stored is read again.
 */
export function useLatestSync(projectName: string, kind: RunKind, enabled: boolean, onEnd: (outcome: string) => void) {
  const queryClient = useQueryClient()
  const { latest, running } = useNewestSync(projectName, kind, enabled)
  const wasRunning = useRef(false)
  const status = latest?.status
  useEffect(() => {
    if (wasRunning.current && !running) {
      if (status === RunStatuses.completed) onEnd('Sync finished.')
      if (status === RunStatuses.partial) onEnd('Sync finished, but some data is missing.')
      invalidateQueriesForRunKind(queryClient, kind, projectName)
    }
    wasRunning.current = running
  }, [running, status, queryClient, kind, projectName, onEnd])
  return { latest, running }
}

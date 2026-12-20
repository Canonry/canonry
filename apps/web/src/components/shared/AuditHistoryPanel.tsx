import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AuditLogEntry } from '@canonry/canonry-contracts'
import {
  getApiV1HistoryOptions,
  getApiV1ProjectsOptions,
  getApiV1ProjectsByNameHistoryOptions,
} from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../../api.js'
import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import { DataTableSearch } from './DataTableControls.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatTimestamp } from '../../lib/format-helpers.js'

const PAGE_SIZE = 100

type HistoryWindow = '30d' | '90d' | '365d' | 'all'

function sinceForWindow(window: HistoryWindow): string | undefined {
  if (window === 'all') return undefined
  const days = Number.parseInt(window, 10)
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
}

function clientLabel(entry: AuditLogEntry): string {
  const userAgent = entry.userAgent?.toLowerCase() ?? ''
  if (userAgent.includes('canonry-mcp')) return 'MCP'
  if (userAgent.includes('canonry-cli')) return 'CLI'
  if (userAgent.includes('mozilla/')) return 'Dashboard'
  if (entry.actor === 'sample-data') return 'Sample data'
  if (entry.actor === 'api') return 'API'
  if (entry.actor === 'scheduler') return 'Scheduler'
  if (entry.actor === 'agent') return 'Agent'
  if (entry.actor === 'mcp') return 'MCP'
  if (entry.actor === 'cli') return 'CLI'
  return entry.actor
}

function actionLabel(action: string): string {
  if (action === 'demo.seeded') return 'Demo project created'
  if (action === 'demo.site-health.snapshot') return 'Agent Readiness results saved'
  const words = action.replace(/[._-]+/g, ' ').replace(/\b(api|ga4|gbp|gtm|seo)\b/g, word => word.toUpperCase())
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function searchableEntry(entry: AuditLogEntry, project?: string): string {
  return [
    actionLabel(entry.action),
    clientLabel(entry),
    project,
    entry.project,
    entry.projectId,
    entry.action,
    entry.actor,
    entry.entityType,
    entry.entityId,
    entry.actorSession,
    entry.userAgent,
    entry.diff == null ? '' : JSON.stringify(entry.diff),
  ].filter(Boolean).join(' ').toLowerCase()
}

export function AuditHistoryPanel({ projectName }: { projectName?: string }) {
  const [page, setPage] = useState(0)
  const [window, setWindow] = useState<HistoryWindow>('90d')
  const [actor, setActor] = useState('')
  const [search, setSearch] = useState('')
  const since = useMemo(() => sinceForWindow(window), [window])
  const query = {
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
    since,
    actor: actor || undefined,
  }
  const projectHistoryQuery = useQuery({
    ...getApiV1ProjectsByNameHistoryOptions({ client: heyClient, path: { name: projectName ?? '' }, query }),
    enabled: Boolean(projectName),
  })
  const globalHistoryQuery = useQuery({
    ...getApiV1HistoryOptions({ client: heyClient, query }),
    enabled: !projectName,
  })
  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: !projectName,
  })
  const historyQuery = projectName ? projectHistoryQuery : globalHistoryQuery
  const entries = historyQuery.data ?? []
  const projectLabels = useMemo(
    () => new Map((projectsQuery.data ?? []).map((project) => [project.id, project.displayName || project.name])),
    [projectsQuery.data],
  )
  const normalizedSearch = search.trim().toLowerCase()
  const visibleEntries = useMemo(
    () => normalizedSearch ? entries.filter((entry) => searchableEntry(entry, projectLabels.get(entry.projectId ?? '')).includes(normalizedSearch)) : entries,
    [entries, normalizedSearch, projectLabels],
  )

  const resetPage = (callback: () => void) => {
    setPage(0)
    callback()
  }

  return (
    <section className="mt-5" aria-label="Change history">
      <div className="mb-4 grid grid-cols-2 gap-2 md:flex md:flex-wrap" role="group" aria-label="Change history filters">
        <DataTableSearch
          label="Search change history"
          value={search}
          onChange={setSearch}
          placeholder="Search this page"
          className="min-w-0 md:min-w-48 md:flex-1"
        />
        <select
          aria-label="Filter change history by actor"
          value={actor}
          onChange={(event) => resetPage(() => setActor(event.target.value))}
          className="run-filter-control"
        >
          <option value="">All actors</option>
          <option value="api">API and dashboard</option>
          <option value="cli">CLI</option>
          <option value="scheduler">Scheduler</option>
          <option value="agent">Agent</option>
          <option value="mcp">MCP</option>
        </select>
        <select
          aria-label="Filter change history by date range"
          value={window}
          onChange={(event) => resetPage(() => setWindow(event.target.value as HistoryWindow))}
          className="run-filter-control"
        >
          <option value="30d">Last 30 days</option>
          <option value="90d">Last 90 days</option>
          <option value="365d">Last year</option>
          <option value="all">All retained history</option>
        </select>
        <Button type="button" variant="outline" onClick={() => void historyQuery.refetch()} disabled={historyQuery.isFetching}>
          {historyQuery.isFetching ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      {historyQuery.isLoading ? <p className="supporting-copy" role="status">Loading change history…</p> : historyQuery.isError ? (
        <Card className="surface-card empty-card" role="alert">
          <h3>Change history unavailable</h3>
          <p>{extractErrorMessage(historyQuery.error)}</p>
        </Card>
      ) : visibleEntries.length === 0 ? (
        <Card className="surface-card empty-card">
          <h3>{normalizedSearch ? 'No matches on this page' : 'No changes match these filters'}</h3>
          <p>Widen the date range or clear the actor and search filters.</p>
        </Card>
      ) : (
        <div className="data-table-wrapper">
          <table className="data-table table-fixed wrap-anywhere max-md:block">
            <thead className="max-md:sr-only">
              <tr>
                <th scope="col" className="w-2/5">Action</th>
                {!projectName && <th scope="col">Scope</th>}
                <th scope="col">Origin</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody className="max-md:block">
              {visibleEntries.map(entry => {
                const project = entry.projectId ? projectLabels.get(entry.projectId) ?? entry.project : null
                const deleted = !!entry.projectId && !project && projectsQuery.isSuccess
                return (
                  <tr key={entry.id} className="max-md:flex max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-1 max-md:p-3 max-md:[&>td]:p-0">
                    <td className="max-md:w-full">
                      <details>
                        <summary className="cursor-pointer text-copy-14-strong text-primary hover:underline">
                          {actionLabel(entry.action)}
                        </summary>
                        <div className="mt-2 space-y-1 text-copy-13 text-secondary">
                          <p>Action · {entry.action}</p>
                          <p>Entity · {entry.entityType}{entry.entityId && ` · ${entry.entityId}`}</p>
                          {entry.projectId && <p>{deleted ? 'Deleted project' : 'Project'} · {entry.projectId}</p>}
                          {entry.actorSession && <p>Session {entry.actorSession}</p>}
                          {entry.diff != null && <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-bg-elevated p-3">{JSON.stringify(entry.diff, null, 2)}</pre>}
                        </div>
                      </details>
                    </td>
                    {!projectName && (
                      <td className="text-secondary max-md:text-copy-13">
                        {entry.projectId ? project ?? (deleted ? 'Deleted project' : 'Project unavailable') : 'Instance settings'}
                      </td>
                    )}
                    <td className="text-secondary max-md:text-copy-13">{clientLabel(entry)}</td>
                    <td className="tabular-nums text-secondary max-md:text-copy-13">{formatTimestamp(entry.createdAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {!historyQuery.isError && (page > 0 || entries.length === PAGE_SIZE) ? (
        <div className="mt-4 flex items-center justify-between gap-3">
          <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</Button>
          <span className="text-label-12 tabular-nums text-muted">Page {page + 1}</span>
          <Button type="button" variant="outline" size="sm" disabled={entries.length < PAGE_SIZE} onClick={() => setPage((value) => value + 1)}>Next</Button>
        </div>
      ) : null}
    </section>
  )
}

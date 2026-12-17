import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getApiV1ProjectsByNameGaStatusOptions,
  getApiV1ProjectsByNameMeasurementPlanOptions,
  getApiV1ProjectsByNameWebAnalyticsAiReferralsOptions,
  getApiV1ProjectsByNameWebAnalyticsStatusOptions,
  getApiV1WebAnalyticsProvidersOptions,
} from '@canonry/canonry-api-client/react-query'
import { GA_OVERVIEW_WINDOW_DAYS, isGaOverviewWindow, type GaOverviewWindow, type WebAnalyticsConnectionDto } from '@canonry/canonry-contracts'

import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { extractApiErrorInfo } from '../../lib/extract-error-message.js'
import { useAccount } from '../../contexts/account-context.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
import { Button } from '../ui/button.js'
import { AnalyticsReport } from './AnalyticsReport.js'
import { AnalyticsAdmin } from './AnalyticsAdmin.js'

const GOOGLE = 'ga4'
export type SourceSelection = { activitySource?: string; activityTargetKey?: string }

function sourceConflict(error: unknown) {
  const info = extractApiErrorInfo(error)
  return info.details?.reason === 'web-analytics-connection-changed' ? info.message : null
}

function Report({ projectName, connection, targetKey, window, revision, property }: {
  property?: string
  projectName: string
  connection: WebAnalyticsConnectionDto
  targetKey?: string
  window: GaOverviewWindow
  revision?: number
}) {
  const provider = connection.provider
  const options = getApiV1ProjectsByNameWebAnalyticsAiReferralsOptions({
    client: heyClient, path: { name: projectName }, query: { provider, targetKey, window, limit: 100 },
  })
  // A CLI or scheduled sync changes the report without changing the connection date.
  const { lastSync } = connection
  const identity = {
    ...options.queryKey[0],
    sourceRevision: connection.revision ?? connection.updatedAt,
    syncRevision: [lastSync?.runId, lastSync?.status, lastSync?.finishedAt],
    planRevision: revision,
  }
  const result = useQuery({
    ...options,
    queryKey: [identity],
    staleTime: TRAFFIC_STALE_MS,
  })
  if (result.isPending) return <p role="status" className="text-copy-14 text-secondary">Loading saved traffic…</p>
  const conflict = sourceConflict(result.error)
  if (conflict) return <p role="alert" className="text-copy-14 text-negative">{conflict}</p>
  const data = result.data
  if (!data || data.provider !== provider || data.targetKey !== (targetKey ?? null) || data.range.window !== window) {
    return <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-secondary">
      Could not load this source and period.
      <Button variant="outline" size="sm" onClick={() => { void result.refetch() }}>Retry</Button>
    </div>
  }
  return <>
    {result.isError && <p role="alert" className="mb-3 text-copy-13 text-caution">Could not update this report. Showing the last saved results.</p>}
    <AnalyticsReport report={data} property={property} />
  </>
}

function useConnections(projectName: string, enabled = true) {
  return useQuery({
    ...getApiV1ProjectsByNameWebAnalyticsStatusOptions({ client: heyClient, path: { name: projectName }, query: { includeConflicts: true } }),
    enabled, staleTime: 0, refetchOnWindowFocus: true, retry: false,
  })
}

export function AnalyticsSources({ projectName, selected, onChange, window, periodControl, serverHistory, social, children }: {
  serverHistory: ReactNode
  social: boolean
  projectName: string
  selected: SourceSelection
  onChange: (selection: SourceSelection) => void
  window: GaOverviewWindow
  periodControl: ReactNode
  children: ReactNode
}) {
  const path = { name: projectName }
  const enabled = !social && !isEmbed() && !isPublicDemo()
  const status = useConnections(projectName, enabled)
  const connections = enabled ? status.data?.connections ?? [] : []
  const ga = useQuery({
    ...getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path }),
    enabled, staleTime: TRAFFIC_STALE_MS, retry: false,
  })
  const plan = useQuery({
    ...getApiV1ProjectsByNameMeasurementPlanOptions({ client: heyClient, path }),
    enabled: enabled && connections.length > 0,
  })
  const first = connections.find(item => !item.targetKey) ?? connections[0]
  // Never combine sessions with another provider's visits or page views.
  const initial = ga.data?.connected === false && first ? first : undefined
  const active = selected.activitySource ?? initial?.provider ?? GOOGLE
  const target = selected.activityTargetKey ?? (selected.activitySource ? undefined : initial?.targetKey ?? undefined)
  const providers = new Map(connections.map(connection => [connection.provider, connection.displayName]))
  const scoped = connections.filter(connection => connection.provider === active)
  const direct = scoped.find(connection => connection.targetKey === (target ?? null))
  const fallback = scoped.find(connection => connection.targetKey === null)
  const properties = new Map((plan.data?.active?.plan.targets ?? []).map(item => [item.stableKey, item.label]))
  const targets = new Map<string, string>()
  if (fallback) {
    targets.set('', 'Whole project')
    for (const [key, label] of properties) targets.set(key, label)
  }
  for (const item of scoped) {
    if (item.targetKey) targets.set(item.targetKey, properties.get(item.targetKey) ?? item.targetKey)
  }
  const connection = target && (!properties.has(target) || plan.isError) ? undefined : direct ?? fallback
  const google = !enabled || (active === GOOGLE && !target)
  const showGoogle = ga.data?.connected !== false || google || !connections.length
  const missing = !google && !connection
  const choose = (provider: string) => {
    const choices = connections.filter(item => item.provider === provider)
    const same = target && choices.some(item => item.targetKey === target || (!item.targetKey && properties.has(target)))
    const targetKey = same ? target : choices.some(item => !item.targetKey) ? undefined : choices[0]?.targetKey ?? undefined
    onChange({ activitySource: provider, activityTargetKey: targetKey })
  }
  if (enabled && ((status.isPending && selected.activitySource !== GOOGLE) || (ga.isPending && !selected.activitySource && first))) {
    return <p role="status">Loading analytics sources…</p>
  }
  const conflict = sourceConflict(status.error)
  const picker = providers.size + Number(showGoogle) > 1 || missing
  return <>
    {(picker || targets.size > 1 || !google) && <div className="mb-4 flex flex-wrap items-center gap-3">
      {picker && <label className="flex min-w-0 flex-wrap items-center gap-2 text-label-13 text-secondary">Analytics source
        <select aria-label="Analytics source" className="setup-input max-w-full" value={active} onChange={event => choose(event.target.value)}>
          {!providers.has(active) && !google && <option value={active} disabled>Source unavailable</option>}
          {showGoogle && <option value={GOOGLE}>Google Analytics 4</option>}
          {[...providers].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>}
      {(targets.size > 1 || (missing && targets.size > 0)) && <label className="flex min-w-0 flex-wrap items-center gap-2 text-label-13 text-secondary">Property
        <select aria-label="Analytics property" className="setup-input max-w-full" value={target ?? ''}
          onChange={event => onChange({ activitySource: active, activityTargetKey: event.target.value || undefined })}>
          {!targets.has(target ?? '') && <option value={target ?? ''} disabled>Property unavailable</option>}
          {[...targets].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>}
      {!google && periodControl}
    </div>}
    {enabled && status.isError && <p role="alert" className="mb-3 text-copy-13 text-secondary">{conflict ?? 'Could not load analytics sources.'} <Button size="sm" variant="ghost" onClick={() => { void status.refetch() }}>Retry</Button></p>}
    {plan.isError && !google && <p role="alert" className="text-copy-14 text-negative">
      Could not check Properties. <Button size="sm" variant="ghost" onClick={() => { void plan.refetch() }}>Retry</Button>
    </p>}
    {google ? children : conflict ? null : connection?.reconnectRequired ? (
      <p role="alert" className="text-copy-14 text-negative">The {connection.displayName} source changed. Reconnect it in Project settings to resume reporting.</p>
    ) : connection ? (
      <Report key={JSON.stringify([active, target, window, connection.updatedAt])} projectName={projectName}
        connection={connection} property={target ? properties.get(target) : undefined} targetKey={target} window={window} revision={plan.data?.active?.revision} />
    ) : target && plan.isLoading ? <p role="status">Loading properties…</p>
      : <p role="status" className="text-copy-14 text-secondary">This source or Property is unavailable. Choose another analytics source.
        <Button size="sm" variant="ghost" onClick={() => choose(GOOGLE)}>View GA4</Button>
      </p>}
    {!google && serverHistory}
  </>
}

export function ProviderSettings({ projectName, source, targetKey, window }: {
  projectName: string; source?: unknown; targetKey?: unknown; window?: unknown
}) {
  const { canWrite } = useAccount()
  const enabled = canWrite && !isEmbed() && !isPublicDemo()
  const catalog = useQuery({ ...getApiV1WebAnalyticsProvidersOptions({ client: heyClient }), enabled })
  const status = useConnections(projectName, enabled)
  const client = useQueryClient()
  if (!enabled) return null
  if (catalog.isError || status.isError) return <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-secondary">
    {sourceConflict(status.error) ?? 'Could not load additional analytics providers.'}
    <Button variant="outline" size="sm" onClick={() => { void catalog.refetch(); void status.refetch() }}>Retry</Button>
  </div>
  if (!status.data || !catalog.data) return <p role="status">Loading analytics connections…</p>
  return <AnalyticsAdmin key={projectName} projectName={projectName} providers={catalog.data.providers}
    initialSource={typeof source === 'string' ? source : undefined}
    initialTargetKey={typeof targetKey === 'string' ? targetKey : undefined}
    initialDays={isGaOverviewWindow(window) ? GA_OVERVIEW_WINDOW_DAYS[window] : undefined}
    connections={status.data.connections} onChanged={() => { void invalidateProjectQueryDomain(client, 'webAnalytics', { projectName }) }} />
}

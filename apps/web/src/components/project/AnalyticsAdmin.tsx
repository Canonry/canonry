import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteApiV1ProjectsByNameWebAnalyticsConnectionsByProvider,
  getApiV1ProjectsByNameMeasurementPlan,
  getApiV1ProjectsByNameWebAnalyticsStatus,
  postApiV1ProjectsByNameWebAnalyticsConnect,
  postApiV1ProjectsByNameWebAnalyticsSync,
} from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameMeasurementPlanOptions,
  getApiV1ProjectsByNameWebAnalyticsAiReferralsQueryKey,
  getApiV1ProjectsByNameWebAnalyticsStatusQueryKey,
} from '@canonry/canonry-api-client/react-query'
import {
  formatRunErrorOneLine, parseRunError, RunStatuses, WEB_ANALYTICS_DEFAULT_SYNC_DAYS, webAnalyticsFieldKindSchema,
  type WebAnalyticsConnectionDto, type WebAnalyticsField, type WebAnalyticsProviderDescriptor,
  type WebAnalyticsProvidersResponse, type WebAnalyticsStatusResponse,
} from '@canonry/canonry-contracts'
import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { extractApiErrorInfo } from '../../lib/extract-error-message.js'
import { addToast } from '../../lib/toast-store.js'
import { Button } from '../ui/button.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { ToneBadge } from '../shared/ToneBadge.js'

type AnalyticsAdminProps = {
  projectName: string
  providers: WebAnalyticsProvidersResponse['providers']
  connections: WebAnalyticsStatusResponse['connections']
  initialSource?: string
  initialTargetKey?: string
  initialDays?: number
  onChanged: (source?: { provider: string; targetKey?: string }) => void
}
type Property = { stableKey: string; label: string }
type Action = 'connect' | 'sync' | 'disconnect'
const fieldKinds = webAnalyticsFieldKindSchema.enum

export function AnalyticsAdmin(props: AnalyticsAdminProps) {
  const { canWrite } = useAccount()
  if (!canWrite || isEmbed() || isPublicDemo()) return null
  return <AnalyticsConnections key={JSON.stringify([props.projectName, props.initialSource, props.initialTargetKey, props.initialDays])} {...props} />
}

function AnalyticsConnections({ projectName, providers, connections, onChanged, initialSource, initialTargetKey, initialDays }: AnalyticsAdminProps) {
  const plan = useQuery({
    ...getApiV1ProjectsByNameMeasurementPlanOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: 30_000,
  })
  if (plan.isError) return <div className="flex flex-wrap items-center gap-3 py-3">
    <p role="alert" className="text-copy-14 text-negative">Could not load analytics scopes.</p>
    <Button type="button" variant="outline" size="sm" onClick={() => { void plan.refetch() }}>Retry</Button>
  </div>
  if (plan.isPending) return <p role="status" className="py-3 text-copy-14 text-secondary">Loading analytics scopes…</p>
  const active = plan.data.active
  // A provider removed from this installation can still have saved connections to remove.
  const ids = new Set([...providers.map(p => p.id), ...connections.map(c => c.provider)])
  return <>{Array.from(ids, id => <ProviderRow key={id} projectName={projectName} provider={id}
    initialTargetKey={initialSource === id ? initialTargetKey ?? '' : undefined} initialDays={initialDays}
    descriptor={providers.find(p => p.id === id)} connections={connections.filter(c => c.provider === id)}
    properties={active?.plan.targets ?? []} planRevision={active?.revision} onChanged={onChanged} />)}</>
}

function ProviderRow({ projectName, provider, descriptor, connections, properties, planRevision, onChanged, initialTargetKey, initialDays }: {
  projectName: string
  provider: string
  descriptor?: WebAnalyticsProviderDescriptor
  connections: WebAnalyticsConnectionDto[]
  properties: Property[]
  planRevision?: number
  initialTargetKey?: string
  initialDays?: number
  onChanged: AnalyticsAdminProps['onChanged']
}) {
  const [selection, setSelection] = useState(() => initialTargetKey ?? (connections.some(c => c.targetKey === null) ? '' : connections[0]?.targetKey ?? ''))
  const [review, setReview] = useState<{ action: Action; revision: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const pending = useRef(false)
  const preflight = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  const client = useQueryClient()
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const scopes = new Map<string, string>([['', 'Whole project']])
  for (const property of properties) scopes.set(property.stableKey, property.label)
  const available = descriptor && scopes.has(selection)
  const byScope = new Map<string, WebAnalyticsConnectionDto>()
  for (const row of connections) {
    byScope.set(row.targetKey ?? '', row)
    if (row.targetKey && !scopes.has(row.targetKey)) scopes.set(row.targetKey, row.targetKey + ' (inactive)')
  }
  const connection = byScope.get(selection)
  const fromProject = Boolean(available && selection && !connection && byScope.has(''))
  const name = descriptor?.displayName ?? connection?.displayName ?? provider
  const scope = scopes.get(selection) ?? 'Unavailable Property'
  const scopeLabel = selection ? 'Property ' + scope : 'the whole project'
  const syncLabel = selection ? 'Sync ' + name : 'Sync all ' + name + ' connections'
  const connectLabel = (connection ? 'Reconnect ' : 'Connect ') + name
  const disconnectLabel = 'Disconnect ' + name
  const running = (c: WebAnalyticsConnectionDto) => c.lastSync?.status === RunStatuses.running
  const syncTargets = selection ? connections.filter(row => row.targetKey === selection) : connections
  const canSync = available && syncTargets.length > 0 && !syncTargets.some(row => row.reconnectRequired)
  const syncing = selection ? Boolean(connection && running(connection)) : connections.some(running)
  const action = review?.action
  const requestedDays = initialDays !== undefined && Number.isInteger(initialDays) && initialDays > 0 ? initialDays : WEB_ANALYTICS_DEFAULT_SYNC_DAYS
  const maxDays = descriptor?.maxSyncDays ?? requestedDays
  const [days, setDays] = useState(Math.min(maxDays, requestedDays))
  const periods = Array.from(new Set([7, 30, 90, 180, maxDays, days])).filter(n => n <= maxDays).sort((a, b) => a - b)
  // Only an unscoped sync touches sibling Properties. Compare the whole set in that case.
  function reviewRevision(operation: Action, rows: WebAnalyticsConnectionDto[]) {
    const all = operation === 'sync' && !selection
    const affected = rows.filter(row => row.provider === provider && (all || (row.targetKey ?? '') === selection))
      .map(row => JSON.stringify([row.targetKey, row.revision, row.reconnectRequired, row.updatedAt, row.lastSync?.runId, row.lastSync?.status]))
      .sort()
    return JSON.stringify([planRevision, descriptor, selection, operation, days, affected])
  }
  const revision = action && reviewRevision(action, connections)
  const stale = review !== null && (review.revision !== revision || (action === 'sync' && syncing))
  useLayoutEffect(() => () => { preflight.current?.abort() }, [revision])

  function open(next: Action, button: HTMLButtonElement) {
    opener.current = button
    setReview({ action: next, revision: reviewRevision(next, connections) })
    setError(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (!action || stale || pending.current || isEmbed() || isPublicDemo() || !event.currentTarget.checkValidity()) return
    pending.current = true
    setBusy(true)
    setError(null)
    const path = { name: projectName }
    const source = { provider, ...(selection ? { targetKey: selection } : {}) }
    const expectedRevision = connection ? connection.revision : 'absent'
    let title: string
    let detail: string | undefined
    const check = new AbortController()
    preflight.current = check
    try {
      const form = event.currentTarget
      const inputs = new FormData(form)
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
      const opts = { client: heyClient, path, throwOnError: true, cache: 'no-store', signal: check.signal } as const
      const [status, plan] = await Promise.all([
        getApiV1ProjectsByNameWebAnalyticsStatus({ ...opts, query: { includeConflicts: true } }),
        getApiV1ProjectsByNameMeasurementPlan(opts),
      ])
      if (check.signal.aborted || !mounted.current || isEmbed() || isPublicDemo()) return
      preflight.current = null
      if (plan.data.active?.revision !== planRevision || reviewRevision(action, status.data.connections) !== revision) {
        void client.invalidateQueries({ queryKey: getApiV1ProjectsByNameMeasurementPlanOptions({ client: heyClient, path }).queryKey })
        setReview({ action, revision: '' })
        void client.invalidateQueries({ queryKey: getApiV1ProjectsByNameWebAnalyticsStatusQueryKey({ client: heyClient, path }) })
        return
      }
      if (action !== 'sync' && !expectedRevision) {
        setError('This server cannot verify the connection revision. Update Canonry before changing it.')
        return
      }
      if (action === 'disconnect') {
        await deleteApiV1ProjectsByNameWebAnalyticsConnectionsByProvider({
          client: heyClient, path: { ...path, provider }, query: { targetKey: selection || undefined, expectedRevision }, throwOnError: true,
        })
        title = name + ' disconnected for ' + scopeLabel + '.'
      } else if (action === 'sync') {
        const { data } = await postApiV1ProjectsByNameWebAnalyticsSync({
          client: heyClient, path, body: { ...source, days }, throwOnError: true,
        })
        title = name + ' synced for ' + (selection ? scopeLabel : 'all connections in this project') + '.'
        if (data.syncs.some(s => s.incompleteDays || s.droppedDays)) detail = 'Some days have incomplete data.'
      } else {
        if (!descriptor) return
        // Credentials live only in the form and this SDK request, never in the mutation cache.
        const values = (group: 'credentials' | 'settings') => Object.fromEntries(descriptor[group].flatMap(field => {
          const value = inputs.get(group + '.' + field.key)
          return typeof value === 'string' && value.trim() ? [[field.key, value.trim()] as const] : []
        }))
        const { data } = await postApiV1ProjectsByNameWebAnalyticsConnect({
          client: heyClient, path, body: { ...source, expectedRevision, credentials: values('credentials'), settings: values('settings') }, throwOnError: true,
        })
        title = name + ' connected for ' + scopeLabel + '.'
        detail = [...data.verification.notes,
          data.clearedStoredData ? 'Stored counts for the previous source were cleared.' : ''].join(' ').trim()
      }
    } catch (cause) {
      if (check.signal.aborted || !mounted.current) return
      // A sync can commit earlier connections before another fails.
      const options = { client: heyClient, path }
      void client.invalidateQueries({ queryKey: getApiV1ProjectsByNameWebAnalyticsStatusQueryKey(options) })
      void client.invalidateQueries({ queryKey: getApiV1ProjectsByNameWebAnalyticsAiReferralsQueryKey(options) })
      const info = extractApiErrorInfo(cause)
      if (info.details?.reason === 'web-analytics-connection-changed') {
        setReview({ action, revision: '' })
        return
      }
      const partial = info.details?.completed
      setError((Array.isArray(partial) && partial.length ? 'Some connections synced. ' : '') + info.message)
      return
    } finally {
      preflight.current = null
      pending.current = false
      setBusy(false)
    }
    if (!mounted.current) return
    setReview(null)
    addToast({ title, detail, tone: detail ? 'caution' : 'positive' })
    onChanged(action === 'disconnect' ? undefined : source)
  }

  return <section className="min-w-0 border-t border-subtle py-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h4 ref={heading} tabIndex={-1} className="text-heading-14 text-heading">{name}</h4>
          {descriptor && <InfoTooltip text={descriptor.description} />}
          <ToneBadge tone={!available || connection?.reconnectRequired ? 'caution' : connection ? 'positive' : 'neutral'}>
            {!available ? 'Unavailable' : connection?.reconnectRequired ? 'Reconnect required' : connection ? 'Connected' : fromProject ? 'Uses project data' : 'Not connected'}
          </ToneBadge>
        </div>
        {(scopes.size > 1 || selection) && <select aria-label={name + ' scope'} value={selection}
          className="setup-input max-w-full" onChange={event => setSelection(event.target.value)}>
          {!scopes.has(selection) && <option disabled value={selection}>Unavailable Property</option>}
          {Array.from(scopes, ([key, label]) => <option key={key} value={key}>
            {label}{byScope.get(key)?.reconnectRequired ? ' · Reconnect required' : byScope.has(key) ? ' · Connected' : ''}
          </option>)}
        </select>}
        {fromProject && <p className="max-w-prose text-copy-13 text-secondary">
          This Property uses landing pages matched from the whole project. Select Whole project to manage that connection or connect a separate account here.
        </p>}
        {canSync && <label className="flex flex-wrap items-center gap-2 text-label-13 text-secondary">
          {name} sync period
          <select className="setup-input max-w-full" disabled={busy} value={days} onChange={event => setDays(Number(event.target.value))}>
            {periods.map(value => <option key={value} value={value}>{value} days</option>)}
          </select>
        </label>}
        {connection?.reconnectRequired ? <p className="text-copy-13 text-caution">The source changed. Reconnect to resume reporting.</p>
          : connection && <p className="text-copy-13 text-secondary">
          {connection.dataThrough ? 'Data through ' + connection.dataThrough : 'No stored data'}
          {connection.lastSync && ' · Last sync ' + connection.lastSync.status}
        </p>}
        {connection?.lastSync?.error && <p className="max-w-prose break-words text-copy-13 text-negative">{formatRunErrorOneLine(parseRunError(connection.lastSync.error)!)}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {canSync && <Button type="button" size="sm" variant="outline" disabled={syncing}
          aria-label={syncLabel} onClick={e => open('sync', e.currentTarget)}>{syncing ? 'Syncing…' : selection ? 'Sync' : 'Sync all'}</Button>}
        {available && <Button type="button" size="sm" variant="outline" aria-label={connectLabel}
          onClick={e => open('connect', e.currentTarget)}>{connection ? 'Reconnect' : 'Connect'}</Button>}
        {connection && <Button type="button" size="sm" variant="ghost" aria-label={disconnectLabel}
          onClick={e => open('disconnect', e.currentTarget)}>Disconnect</Button>}
      </div>
    </div>
    <Dialog.Root open={Boolean(review)} onOpenChange={value => { if (!value && !pending.current) setReview(null) }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/80" />
        <Dialog.Content className="material-modal fixed left-1/2 top-1/2 z-50 max-h-[calc(100%_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-auto p-6"
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (opener.current?.isConnected && !opener.current.disabled) opener.current.focus()
            else heading.current?.focus()
          }}>
          <Dialog.Title className="text-heading-16 text-heading">
            {action === 'connect' ? connectLabel : action === 'sync' ? syncLabel : disconnectLabel}
          </Dialog.Title>
          <Dialog.Description className="mt-2 break-words text-copy-14 text-secondary">
            {projectName} · {action === 'sync' && !selection ? 'All connections, including every linked Property' : scope}
          </Dialog.Description>
          {action === 'sync' && !selection && !stale && (
            <ul className="mt-2 list-inside list-disc break-words text-copy-14 text-primary">
              {connections.map(row => <li key={row.targetKey ?? ''}>{scopes.get(row.targetKey ?? '')}</li>)}
            </ul>
          )}
          <form onSubmit={event => { void submit(event) }} autoComplete="off" className="mt-4 space-y-4">
            {stale && !busy ? <p role="alert" className="text-copy-14 text-negative">The connection or Property changed. Close and review the current settings.</p>
              : action === 'connect' && descriptor ? <ConnectionFields descriptor={descriptor} connection={connection} busy={busy} />
                : action === 'disconnect' ? <p className="text-copy-14 text-primary">This removes the credentials and permanently deletes the stored {name} counts for {scopeLabel}.</p>
                  : <p className="text-copy-14 text-primary">Request the last {days} days from {name} and replace the stored counts for this period.</p>}
            {error && <p role="alert" className="break-words text-copy-14 text-negative">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Dialog.Close asChild><Button type="button" variant="outline" disabled={busy}>Cancel</Button></Dialog.Close>
              <Button type="submit" variant={action === 'disconnect' ? 'destructive' : 'default'} disabled={busy || stale}>
                {busy ? 'Working…' : action === 'sync' ? 'Confirm sync' : action === 'disconnect' ? 'Confirm disconnect'
                  : connection ? 'Verify and reconnect' : 'Verify and connect'}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>
}

function ConnectionFields({ descriptor, connection, busy }: {
  descriptor: WebAnalyticsProviderDescriptor
  connection?: WebAnalyticsConnectionDto
  busy: boolean
}) {
  const id = useId()
  function fieldInput(group: 'credentials' | 'settings', field: WebAnalyticsField) {
    const name = group + '.' + field.key
    const secret = group === 'credentials' || field.kind === fieldKinds.secret
    const value = secret ? undefined : connection?.settings[field.key] ?? field.default
    const props = { id: id + name, name, required: field.required, defaultValue: value, className: 'setup-input w-full' }
    return <div key={name} className="min-w-0 space-y-1">
      <div className="flex items-center gap-1.5">
        <label htmlFor={props.id} className="text-label-14 text-heading">{field.label}</label>
        <InfoTooltip text={field.description} />
      </div>
      {!secret && field.kind === fieldKinds.choice
        ? <select {...props}>
          {!value && <option value="">Select an option</option>}
          {field.options?.map(option => <option key={option} value={option}>{option}</option>)}
        </select>
        : <input {...props} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'} spellCheck={false} />}
    </div>
  }
  const optional = descriptor.settings.filter(field => !field.required && field.kind === fieldKinds.text)
  return <fieldset disabled={busy} className="min-w-0 space-y-4">
    <div className="grid gap-3 sm:grid-cols-2">
      {descriptor.credentials.map(field => fieldInput('credentials', field))}
      {descriptor.settings.filter(field => !optional.includes(field)).map(field => fieldInput('settings', field))}
    </div>
    {optional.length > 0 && <details>
      <summary className="cursor-pointer text-label-14 text-primary">Advanced settings</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">{optional.map(field => fieldInput('settings', field))}</div>
    </details>}
    {connection && <label className="flex items-start gap-2 text-copy-14 text-primary">
      <input type="checkbox" required className="mt-1" />
      I understand that changing the data source clears stored counts for this connection.
    </label>}
  </fieldset>
}

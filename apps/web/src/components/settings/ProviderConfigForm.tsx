import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type ComponentProps } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeft, ArrowUpRight, Bot, Check, ChevronDown, ChevronRight, Globe, Network, Search, Server, type LucideIcon } from 'lucide-react'
import { describeError, isOpenRouterRoute, ProviderConnectionsUnavailableReasons, ProviderKinds, ProviderNames, ProviderQuotaFields, type ProjectDto, type ProviderCatalogEntryDto, type ProviderConnectionSettingsDto, type ProviderConnectionsUnavailableReason, type ProviderQuotaField, type ProviderSettingsUpdateRequest, type SettingsDto } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { disconnectProvider, fetchProviderConnection, fetchSettings, isEmbed, isPublicDemo, reloadProviderConnections, updateProviderConfig } from '../../api.js'
import { useUnsavedChanges } from '../../hooks/use-unsaved-changes.js'
import { OpenRouterProjectModels, type EngineProjectChoice } from '../shared/OpenRouterModelPicker.js'
import { WorkspaceProjectName } from '../../contexts/dashboard-context.js'
import { useAccount } from '../../contexts/account-context.js'
import { isAnswerServiceRouteFor, SWEEP_WORKFLOW } from '../../lib/provider-routes.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { forgetProviderConnectionTests, isConnectedRecord, useProviderConnectionTestRecords, useProviderConnectionTests, type ProviderConnectionTestRecord, type ProviderConnectionTestTarget } from '../../queries/provider-connection-tests.js'
import { ConnectionMark } from './ConnectionMark.js'
import { PROVIDER_CONNECTION_TEST_COPY, ProviderConnectionTestLine, connectionUsesProviderAccount, providerConnectionStatus } from './ProviderConnectionTest.js'

/** Existing connections use the same revision, reset, and limit controls in setup and Settings. */
export function ProviderConfigForm(props: ComponentProps<typeof NewProviderConfigForm> & { configured?: boolean; onCancel?: () => void }) {
  const queryClient = useQueryClient()
  const providerName = props.providerName.toLowerCase()
  const connection = useQuery({
    queryKey: ['settings', 'provider-connection', providerName],
    queryFn: () => fetchProviderConnection(providerName),
    enabled: props.configured === true,
    staleTime: 0,
    retry: false,
  })
  if (!props.configured) return <NewProviderConfigForm {...props} />
  if (connection.isPending) return <p role="status" className="text-copy-14 text-secondary">Loading connection…</p>
  if (connection.isError) return <div className="space-y-3"><p role="alert" className="text-copy-14 text-negative">{describeError(connection.error)}</p><Button type="button" variant="outline" onClick={() => { void connection.refetch() }}>Retry loading connection</Button></div>
  return <div className="space-y-3">
    {props.leadingField}
    <ProviderConnectionEditor
      key={`${connection.data.name}:${connection.data.revision}`}
      compact={props.compact}
      connection={connection.data}
      onDirtyChange={props.onDirtyChange ?? (() => {})}
      onBusyChange={props.onBusyChange ?? (() => {})}
      onCancel={props.onCancel ?? props.onSaved}
      onSaved={async () => {
        forgetProviderConnectionTests(queryClient, providerName)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
          invalidateProjectQueryDomain(queryClient, 'runAdmission'),
        ])
        addToast({ title: 'Connection saved', detail: 'Test the connection to verify access.', tone: 'positive' })
        props.onSaved()
      }}
    />
    {props.secondaryActions}
  </div>
}

function ConnectionSummary({ children }: { children: ReactNode }) {
  return <summary className="flex min-h-6 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-label-14-strong text-heading focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
    {children}
    <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-secondary group-open/connection:rotate-180" />
  </summary>
}

function NewProviderConfigForm({ providerName, keyUrl, modelHint, defaultModel, kind, compact = false, offerFreeTier = true, leadingField, secondaryActions, saveLabel, onSaved, onDirtyChange, onBusyChange }: {
  providerName: string
  keyUrl?: string
  /** The server's example for the model field, shown only when the default model is unknown. */
  modelHint?: string
  /** The model the provider runs when the model field is left blank. */
  defaultModel?: string
  /** A routed connection (gateway or answer service) takes no connection model; projects pick routes. */
  kind?: 'answer-engine' | 'model-gateway' | 'answer-service'
  /** Keep optional tuning out of the first-run provider connection path. */
  compact?: boolean
  /** Lead the compact Gemini form with its free tier. Off once another provider is connected. */
  offerFreeTier?: boolean
  /** An adjacent provider selector for the compact connection form. */
  leadingField?: ReactNode
  /** Keep connection actions together in the compact form footer. */
  secondaryActions?: ReactNode
  /** Names what saving leads to when the caller shows a next step, such as choosing models. */
  saveLabel?: string
  onSaved: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const queryClient = useQueryClient()
  const isLocal = providerName.toLowerCase() === 'local'
  const isOpenRouter = providerName.toLowerCase() === 'openrouter'
  const routedConnection = isOpenRouter || kind === 'model-gateway' || kind === 'answer-service'
  const showGeminiFreeTier = compact && offerFreeTier && providerName.toLowerCase() === 'gemini' && !!keyUrl
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [maxConcurrency, setMaxConcurrency] = useState('')
  const [maxPerMinute, setMaxPerMinute] = useState('')
  const [maxPerDay, setMaxPerDay] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  const canSave = isLocal ? baseUrl.trim().length > 0 : apiKey.trim().length > 0
  const dirty = Boolean(apiKey || baseUrl || model || maxConcurrency || maxPerMinute || maxPerDay)
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    onBusyChange?.(true)
    setError(null)
    setSuccess(false)
    try {
      const parseQuotaField = (s: string): number | undefined => {
        const n = parseInt(s.trim(), 10)
        return Number.isFinite(n) && n > 0 ? n : undefined
      }
      const quota: { maxConcurrency?: number; maxRequestsPerMinute?: number; maxRequestsPerDay?: number } = {}
      const maxConcurrencyVal = parseQuotaField(maxConcurrency)
      if (maxConcurrencyVal !== undefined) quota.maxConcurrency = maxConcurrencyVal
      const maxPerMinuteVal = parseQuotaField(maxPerMinute)
      if (maxPerMinuteVal !== undefined) quota.maxRequestsPerMinute = maxPerMinuteVal
      const maxPerDayVal = parseQuotaField(maxPerDay)
      if (maxPerDayVal !== undefined) quota.maxRequestsPerDay = maxPerDayVal
      await updateProviderConfig(providerName.toLowerCase(), {
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(model.trim() ? { model: model.trim() } : {}),
        ...(Object.keys(quota).length > 0 ? { quota } : {}),
      })
      setApiKey('')
      setBaseUrl('')
      setModel('')
      setMaxConcurrency('')
      setMaxPerMinute('')
      setMaxPerDay('')
      setSuccess(true)
      forgetProviderConnectionTests(queryClient, providerName.toLowerCase())
      // A new key, model or endpoint lifts that provider's hold on every
      // project, so their notices and sweep buttons must not wait for staleness.
      void invalidateProjectQueryDomain(queryClient, 'runAdmission')
      // The model catalog is read with the saved credential, so a corrected key
      // must reach any open model picker now, not after the settings read goes stale.
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
      addToast({
        title: 'Provider updated',
        detail: `${providerDisplayName(providerName)} configuration saved.`,
        tone: 'positive',
        dedupeKey: `settings:provider:${providerName}`,
        dedupeMode: 'replace',
      })
      onSaved()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
      onBusyChange?.(false)
    }
  }

  const labelClassName = compact ? 'block text-label-14-strong text-secondary' : 'block text-label-14-strong text-heading'
  // The shared field style, so focus reads stronger than rest here as in every other form.
  const inputClassName = compact ? 'setup-input min-h-11 w-full' : 'setup-input mt-2 h-10 w-full'
  const quotaInputs = [
    { id: `quota-concurrency-${providerName}`, label: 'Max concurrent', placeholder: 'Concurrent', value: maxConcurrency, onChange: setMaxConcurrency },
    { id: `quota-per-minute-${providerName}`, label: 'Per minute', placeholder: '/min', value: maxPerMinute, onChange: setMaxPerMinute },
    { id: `quota-per-day-${providerName}`, label: 'Per day', placeholder: '/day', value: maxPerDay, onChange: setMaxPerDay },
  ]

  const limits = (
    <fieldset className="min-w-0">
      <legend className={compact ? labelClassName : 'sr-only'}>Quota (optional)</legend>
      <div className={compact ? 'mt-0.5 grid grid-cols-3 gap-1.5' : 'grid gap-3 sm:grid-cols-3'}>
        {quotaInputs.map(field => (
          <div key={field.id}>
            <input
              id={field.id}
              type="number"
              min="1"
              className={compact ? inputClassName : 'setup-input w-full'}
              placeholder={field.placeholder}
              value={field.value}
              onChange={(e) => field.onChange(e.target.value)}
            />
            <label htmlFor={field.id} className="mt-1 block text-copy-14 text-secondary">{field.label}</label>
          </div>
        ))}
      </div>
    </fieldset>
  )
  const optionalFields = (
    <>
      {!routedConnection && <div className={compact ? 'space-y-1.5' : undefined}>
        <label className={labelClassName} htmlFor={`model-${providerName}`}>Model (optional)</label>
        <input
          id={`model-${providerName}`}
          type="text"
          className={inputClassName}
          placeholder={defaultModel ?? modelHint ?? 'Model ID'}
          aria-describedby={`model-default-${providerName}`}
          value={model}
          onChange={(e) => setModel(e.target.value)}
        />
        {/* A blank field still runs a model; name it rather than leave it to the placeholder. */}
        <p id={`model-default-${providerName}`} className="mt-1 text-copy-14 text-secondary">
          {defaultModel ? `Default model: ${defaultModel}` : 'Leave blank to use the provider’s default model.'}
        </p>
      </div>}
      {compact ? limits : <details className="group/connection border-t border-default pt-4">
        <ConnectionSummary>Request limits</ConnectionSummary>
        <div className="mt-3">{limits}</div>
      </details>}
    </>
  )

  const localEndpointField = isLocal ? (
    <div className={compact ? 'min-w-0 space-y-1.5' : undefined}>
      <label className={labelClassName} htmlFor={`base-url-${providerName}`}>Base URL</label>
      <input
        id={`base-url-${providerName}`}
        type="text"
        className={inputClassName}
        placeholder="http://localhost:11434/v1"
        aria-describedby={`base-url-help-${providerName}`}
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
      />
      <p id={`base-url-help-${providerName}`} className="mt-1 text-copy-14 text-secondary">Use any OpenAI-compatible endpoint, such as Ollama or vLLM.</p>
    </div>
  ) : null
  const apiKeyField = (
    <div className={compact ? 'min-w-0 space-y-1.5' : undefined}>
      <div className={compact ? 'flex items-center justify-between gap-3' : 'flex items-center justify-between'}>
        <span className="flex items-center gap-2">
          <label className={labelClassName} htmlFor={`api-key-${providerName}`}>
            API key{isLocal ? ' (optional)' : ''}
          </label>
          {isOpenRouter && <InfoTooltip text="OpenRouter bills your account for each answer, including its web search. An AI Visibility check asks every query once per model." />}
        </span>
        {keyUrl && !showGeminiFreeTier && (
          <a
            href={keyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-label-14 text-secondary hover:text-neutral underline underline-offset-2"
          >
            Get API key {'\u2197'}
          </a>
        )}
      </div>
      <input
        id={`api-key-${providerName}`}
        type="password"
        autoComplete="new-password"
        autoCapitalize="none"
        spellCheck={false}
        className={inputClassName}
        placeholder={isLocal ? 'Optional. Most local servers do not need one.' : `Enter ${providerDisplayName(providerName)} API key`}
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
      />
    </div>
  )
  const saveButton = (
    <Button type="button" size={compact ? 'default' : 'sm'} className={compact ? 'pointer-coarse:min-h-11' : undefined} disabled={!canSave || saving} onClick={asyncHandler(handleSave)}>
      {saving ? 'Saving\u2026' : saveLabel ?? (compact ? 'Save connection' : 'Save')}
    </Button>
  )
  // A local server needs its endpoint and rarely a key, so the required field leads.
  const firstField = isLocal ? localEndpointField : apiKeyField
  const secondField = isLocal ? apiKeyField : null

  return (
    <div className={compact ? 'space-y-3' : 'mt-6 space-y-5'}>
      {showGeminiFreeTier && (
        <div className="space-y-1 pb-2">
          <h3 className="text-heading-16 text-heading">Connect Gemini</h3>
          {/* The key link stays in the sentence so pasting a key and saving remain the primary path. */}
          <p className="max-w-prose text-copy-14 text-secondary">
            <a href={keyUrl} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2">
              Get a key in Google AI Studio {'\u2197'}
            </a>
            . Free usage depends on the model and your account.{' '}
            <a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2">
              Pricing and limits
            </a>
          </p>
        </div>
      )}
      {compact ? (
        <>
          <div className={leadingField ? 'grid items-start gap-3 sm:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)]' : undefined}>
            {leadingField}
            {firstField}
          </div>
          {secondField}
        </>
      ) : <>{firstField}{secondField}</>}
      {compact ? (
        <details>
          <summary className="min-h-11 cursor-pointer text-label-14 text-secondary py-3">Advanced provider settings</summary>
          <div className="space-y-3 pt-2">{optionalFields}</div>
        </details>
      ) : optionalFields}
      {error && <p role="alert" className="text-copy-14 text-negative-400">{error}</p>}
      {success && <p className="text-copy-14 text-positive-400">Provider updated.</p>}
      {compact ? <div className="flex flex-wrap items-center gap-2">{saveButton}{secondaryActions}</div> : <div className="flex justify-end border-t border-default pt-5">{saveButton}</div>}
    </div>
  )
}

const quotaFields: { key: ProviderQuotaField; label: string }[] = [
  { key: ProviderQuotaFields.maxConcurrency, label: 'Concurrent requests' },
  { key: ProviderQuotaFields.maxRequestsPerMinute, label: 'Requests per minute' },
  { key: ProviderQuotaFields.maxRequestsPerDay, label: 'Requests per day' },
]

function ProviderConnectionEditor({ connection, catalog, heading, compact = false, onDirtyChange, onBusyChange, onSaved, onCancel }: {
  connection: ProviderConnectionSettingsDto
  compact?: boolean
  catalog?: ProviderCatalogEntryDto
  heading?: ReactNode
  onDirtyChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  onSaved: () => Promise<void>
  onCancel: () => void
}) {
  const id = useId()
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [baseUrl, setBaseUrl] = useState(connection.baseUrl ?? '')
  const [inheritEndpoint, setInheritEndpoint] = useState(connection.capabilities.resetBaseUrl && connection.baseUrl === null)
  const [model, setModel] = useState(connection.model ?? '')
  const [inheritModel, setInheritModel] = useState(connection.model === null)
  const [quota, setQuota] = useState(() => Object.fromEntries(quotaFields.map(({ key }) => [key, String(connection.quota.overrides[key] ?? connection.quota.defaults[key])])))
  const [inherited, setInherited] = useState(() => new Set(quotaFields.filter(({ key }) => connection.quota.overrides[key] === undefined).map(({ key }) => key)))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const capabilities = connection.capabilities
  const batchPending = connection.blockers.some(blocker => blocker.code === 'outstanding-batches')
  // Only saved settings can be tested, at the revision this editor shows.
  const connectionTest = useProviderConnectionTests([{ name: connection.name, revision: connection.revision, lastTest: connection.lastTest }])
  // An engine's or gateway's test is a request on the operator's provider account. A browser
  // connection's reaches Chrome, and a search answer service's is a free key check or none.
  const testSendsRequest = connection.configured && connection.mode !== 'browser' && connection.kind !== ProviderKinds['answer-service']
  const testRecord = connectionTest.records[0]
  const dirty = apiKey.trim() !== '' || clearKey
    || (inheritEndpoint ? connection.baseUrl !== null : baseUrl.trim() !== (connection.baseUrl ?? ''))
    || (inheritModel ? connection.model !== null : model.trim() !== (connection.model ?? '') || connection.model === null)
    || quotaFields.some(({ key }) => inherited.has(key) ? connection.quota.overrides[key] !== undefined : Number(quota[key]) !== connection.quota.overrides[key])

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  async function save() {
    if (!dirty || saving || connectionTest.testing) return
    const body: ProviderSettingsUpdateRequest = { expectedRevision: connection.revision }
    const reset: NonNullable<ProviderSettingsUpdateRequest['reset']> = {}
    if (capabilities.apiKey && apiKey.trim()) body.apiKey = apiKey.trim()
    if (capabilities.clearApiKey && clearKey) reset.apiKey = true
    if (capabilities.resetBaseUrl && inheritEndpoint && connection.baseUrl !== null) reset.baseUrl = true
    else if (capabilities.baseUrl && !inheritEndpoint && baseUrl.trim() !== (connection.baseUrl ?? '')) body.baseUrl = baseUrl.trim()
    if (capabilities.model) {
      if (inheritModel && connection.model !== null) reset.model = true
      else if (!inheritModel && model.trim() !== connection.model) body.model = model.trim()
    }
    if (capabilities.quota) {
      const changes: NonNullable<ProviderSettingsUpdateRequest['quota']> = {}
      const resets: ProviderQuotaField[] = []
      for (const { key } of quotaFields) {
        if (inherited.has(key)) { if (connection.quota.overrides[key] !== undefined) resets.push(key) }
        else if (Number(quota[key]) !== connection.quota.overrides[key]) changes[key] = Number(quota[key])
      }
      if (Object.keys(changes).length) body.quota = changes
      if (resets.length) reset.quota = resets
    }
    if (Object.keys(reset).length) body.reset = reset
    setSaving(true)
    onBusyChange(true)
    setError(null)
    try {
      await updateProviderConfig(connection.name, body)
      // A successful write must clear the secret even if the follow-up read fails.
      setApiKey('')
      onDirtyChange(false)
      await onSaved()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
      onBusyChange(false)
    }
  }

  const keyField = (capabilities.apiKey || connection.apiKeyConfigured) && <div className="space-y-2">
        <label htmlFor={`${id}-key`} className="block text-label-14 text-heading">{connection.apiKeyConfigured ? 'Replace API key' : 'API key'}</label>
        {capabilities.apiKey ? <input id={`${id}-key`} className="setup-input w-full" type="password" autoComplete="new-password" value={apiKey} disabled={clearKey || batchPending} onChange={event => setApiKey(event.target.value)} placeholder={connection.apiKeyConfigured ? 'Leave blank to keep the saved key' : 'Enter API key'} /> : <p className="text-copy-14 text-secondary">Managed on the host.</p>}
        <p className="text-copy-14 text-secondary">{connection.apiKeyConfigured ? 'Test the connection to verify the saved key.' : 'No API key is saved.'}{catalog?.keyUrl && <> <a className="text-link" href={catalog.keyUrl} target="_blank" rel="noreferrer">Get an API key</a></>}</p>
        {capabilities.clearApiKey && connection.apiKeyConfigured && <label className="flex items-center gap-2 text-label-14 text-secondary"><input type="checkbox" checked={clearKey} disabled={batchPending} onChange={event => { setClearKey(event.target.checked); setApiKey('') }} />Remove the saved API key</label>}
      </div>
  const testButton = connection.configured && <Button type="button" size={heading ? 'sm' : 'default'} variant="outline" disabled={saving || dirty || connectionTest.testing} aria-describedby={testSendsRequest ? `${id}-test-notice ${id}-test-status` : `${id}-test-status`} onClick={connectionTest.test}>{connectionTest.testing ? PROVIDER_CONNECTION_TEST_COPY.testing : PROVIDER_CONNECTION_TEST_COPY.testOne}</Button>
  const testStatus = <>
      {testSendsRequest && <p id={`${id}-test-notice`} className="text-copy-13 text-secondary">{PROVIDER_CONNECTION_TEST_COPY.sends([{ label: connection.displayName, usesAccount: connectionUsesProviderAccount(connection.name) }])}
        {connection.kind === ProviderKinds['model-gateway'] && <InfoTooltip text="This checks the saved connection. Each route still depends on model availability and account credit." />}
      </p>}
      {connection.configured && <div id={`${id}-test-status`} role="status" className="empty:hidden">
        {dirty
          ? <p className="text-copy-14 text-secondary">{PROVIDER_CONNECTION_TEST_COPY.saveFirst}</p>
          : testRecord && <ProviderConnectionTestLine record={testRecord} />}
      </div>}
  </>

  const gateway = connection.kind === ProviderKinds['model-gateway']
  const modelLabel = gateway ? 'Text generation model' : compact ? 'Instance model' : 'Default model'
  const modelInput = <>
    <label htmlFor={`${id}-model`} className="sr-only">Model ID</label>
    <input id={`${id}-model`} className="setup-input h-10 w-full" list={`${id}-models`}
      value={inheritModel ? '' : model} required={!inheritModel} disabled={batchPending}
      onChange={event => { setModel(event.target.value); setInheritModel(false) }}
      placeholder={connection.defaultModel ?? 'Model ID'} />
    <datalist id={`${id}-models`}>{catalog?.knownModels.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}</datalist>
  </>
  const inheritControl = <label className="flex min-w-0 items-center gap-2 text-copy-13 text-secondary [overflow-wrap:anywhere]">
    <input type="checkbox" checked={inheritModel} disabled={batchPending} onChange={event => setInheritModel(event.target.checked)} />
    Use provider default{connection.defaultModel ? `: ${connection.defaultModel}` : ''}
  </label>
  const modelHint = [
    gateway ? 'Used by text generation features that inherit the connection model. Project routes keep their selected model.' : 'Projects inherit this model unless they choose an override.',
    catalog?.modelValidationHint,
  ].filter(Boolean).join(' ')
  const modelField = capabilities.model && (heading ? <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div className="flex items-center gap-1">
        <h3 className="text-label-14-strong text-heading">{modelLabel}</h3>
        <InfoTooltip text={modelHint} />
      </div>
      {inheritControl}
    </div>
    {modelInput}
  </div> : <details open={!compact || undefined} className="group/connection space-y-2">
    <ConnectionSummary>{modelLabel}{compact ? `: ${connection.model ?? connection.defaultModel ?? 'Provider default'}` : ''}</ConnectionSummary>
    {inheritControl}
    {!inheritModel && modelInput}
    <p className="text-copy-14 text-secondary">{modelHint}</p>
  </details>)
  const savedKey = Boolean(heading && connection.apiKeyConfigured)
  const endpointFirst = !heading || (!savedKey && connection.name === ProviderNames.local)
  const section = heading ? 'group/connection min-w-0 border-t border-default pt-3' : 'group/connection min-w-0'

  return <form className="space-y-4" aria-label={`${connection.displayName} connection settings`} aria-busy={saving} onSubmit={event => { event.preventDefault(); void save() }}>
    {heading && <>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">{heading}{testButton}</div>
        {testStatus}
      </div>
    </>}
    {connection.blockers.map(blocker => <p key={blocker.code} role="status" className="text-copy-14 text-caution-400">{blocker.message}</p>)}
    <fieldset disabled={saving} className={`@container/editor min-w-0 ${heading ? 'space-y-3' : 'space-y-4'}`}>
      {savedKey && modelField}
      {savedKey ? <details className={section}>
        <ConnectionSummary>API key · Saved</ConnectionSummary>
        <div className="mt-3">{keyField}</div>
      </details> : keyField}
      {!savedKey && !endpointFirst && modelField}
      {(capabilities.baseUrl || connection.baseUrl) && <details open={connection.name === ProviderNames.local || connection.baseUrl !== null} className={section}>
        <ConnectionSummary>Endpoint</ConnectionSummary>
        <div className="mt-3 space-y-2">
          {capabilities.resetBaseUrl && <label className="flex items-center gap-2 text-label-14 text-secondary"><input type="checkbox" checked={inheritEndpoint} disabled={batchPending} onChange={event => setInheritEndpoint(event.target.checked)} />Use provider default endpoint</label>}
          {!inheritEndpoint && <><label htmlFor={`${id}-endpoint`} className="block text-label-14 text-heading">Endpoint URL</label><input id={`${id}-endpoint`} className="setup-input w-full" type="url" value={baseUrl} required disabled={!capabilities.baseUrl || batchPending} onChange={event => setBaseUrl(event.target.value)} placeholder={connection.name === ProviderNames.local ? 'http://localhost:11434/v1' : 'https://api.example.com/v1'} /></>}
          <p className="text-copy-14 text-secondary">{connection.name === ProviderNames.local ? 'Use the OpenAI-compatible base URL, including its API path. A key is optional for a local endpoint.' : 'Override only when your provider uses a custom API endpoint.'}</p>
        </div>
      </details>}
      {endpointFirst && modelField}
      {capabilities.quota && <details className={section}>
        <ConnectionSummary>{connection.kind === ProviderKinds['model-gateway'] ? 'Shared request limits' : 'Request limits'}</ConnectionSummary>
        <p className="mt-2 text-copy-14 text-secondary">Shared by projects using this connection. Provider defaults stay inherited when they change.</p>
        <div className="mt-3 grid gap-4 @[580px]/editor:grid-cols-3">{quotaFields.map(({ key, label }) => <div key={key} className="space-y-2">
          <label htmlFor={`${id}-${key}`} className="block text-label-14 text-heading">{label}</label>
          <input id={`${id}-${key}`} className="setup-input w-full" type="number" min="1" step="1" required disabled={inherited.has(key)} value={inherited.has(key) ? connection.quota.defaults[key] : quota[key]} onChange={event => setQuota(current => ({ ...current, [key]: event.target.value }))} />
          <label className="flex items-center gap-2 text-label-13 text-secondary"><input type="checkbox" checked={inherited.has(key)} onChange={event => setInherited(current => { const next = new Set(current); if (event.target.checked) next.add(key); else next.delete(key); return next })} />Use default ({connection.quota.defaults[key]})</label>
        </div>)}</div>
        <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => setInherited(new Set(quotaFields.map(field => field.key)))}>Reset all limits to defaults</Button>
      </details>}
      {(connection.hostManaged.vertex || connection.hostManaged.batch || connection.hostManaged.pricing || connection.hostUses.length > 0) && <details className={section}>
        <ConnectionSummary>Managed on the host</ConnectionSummary>
        <p className="mt-2 text-copy-14 text-secondary">Update these settings in the host configuration, then reload connections.</p>
        <dl className="definition-list mt-3">
          {connection.hostManaged.vertex && <><div><dt>Vertex project</dt><dd>{connection.hostManaged.vertex.project}</dd></div><div><dt>Region</dt><dd>{connection.hostManaged.vertex.region ?? 'Provider default'}</dd></div><div><dt>Credentials</dt><dd>{connection.hostManaged.vertex.credentialsConfigured ? 'Configured' : 'Application default credentials'}</dd></div></>}
          {connection.hostManaged.batch && <><div><dt>Batch processing</dt><dd>{connection.hostManaged.batch.enabled ? 'Enabled' : 'Disabled'}</dd></div>{connection.hostManaged.batch.maxRequestsPerBatch && <div><dt>Requests per batch</dt><dd>{connection.hostManaged.batch.maxRequestsPerBatch}</dd></div>}{connection.hostManaged.batch.deadlineHours && <div><dt>Batch deadline</dt><dd>{connection.hostManaged.batch.deadlineHours} hours</dd></div>}</>}
          {connection.hostUses.map(use => <div key={use}><dt>Host usage</dt><dd>{use}</dd></div>)}
        </dl>
        {connection.hostManaged.pricing && <details className="mt-3"><summary className="cursor-pointer text-label-14 text-secondary">Model pricing overrides</summary><pre className="mt-2 overflow-auto text-label-12-mono text-secondary">{JSON.stringify(connection.hostManaged.pricing, null, 2)}</pre></details>}
      </details>}
      {error && <p role="alert" className="text-copy-14 text-negative-400">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-default pt-5">
        {dirty && <span className="mr-auto text-label-12 text-secondary">Unsaved changes</span>}
        {!heading && testButton}
        <Button type="button" size={heading ? 'sm' : 'default'} variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size={heading ? 'sm' : 'default'} disabled={!dirty || connectionTest.testing}>{saving ? 'Saving…' : 'Save connection'}</Button>
      </div>
      {!heading && testStatus}
    </fieldset>
  </form>
}

export const PROVIDER_CONNECTIONS_COPY = {
  configUnreadable: 'Saved connection settings could not be read',
  internalError: 'Connection details could not be loaded',
  configuredOnServer: 'Configured on this server',
  noneConnected: 'No answer engines are connected yet.',
  usageUnknown: (count: number) => `Usage unknown for ${count} ${count === 1 ? 'project' : 'projects'}`,
  usageUnknownDetail: (count: number) => count === 1
    ? 'Saved measurement settings could not be read for 1 project, so whether it uses this connection is unknown.'
    : `Saved measurement settings could not be read for ${count} projects, so whether they use this connection is unknown.`,
} as const

/** The server's reason decides the heading and whether re-reading can help; its message carries the instructions. */
function unavailableView(reason: ProviderConnectionsUnavailableReason): { title: string; retry: boolean } {
  switch (reason) {
    // Repairing the file is only half the fix; the message sends the operator to Reload from config file.
    case ProviderConnectionsUnavailableReasons['config-unreadable']: return { title: PROVIDER_CONNECTIONS_COPY.configUnreadable, retry: false }
    case ProviderConnectionsUnavailableReasons['internal-error']: return { title: PROVIDER_CONNECTIONS_COPY.internalError, retry: true }
  }
}

function usageSummary(usage: ProviderConnectionSettingsDto['usage']): string {
  return [
    usage.projectCount > 0 ? `Used by ${usage.projectCount} ${usage.projectCount === 1 ? 'project' : 'projects'}` : '',
    usage.unknown ? PROVIDER_CONNECTIONS_COPY.usageUnknown(usage.unknown.projectCount) : '',
  ].filter(part => part !== '').join(' · ')
}

function ConnectionStatusBadge({ result }: { result: ProviderConnectionTestRecord | undefined }) {
  const status = providerConnectionStatus([result])
  return <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
}

function OtherProviders({ reveal, children }: { reveal: boolean; children: ReactNode }) {
  return (
    <details className="group px-1" open={reveal || undefined}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm py-2 text-label-13 text-secondary hover:text-heading focus-visible:ring-2 focus-visible:ring-mono-400 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 group-open:rotate-90" aria-hidden="true" />
        Other providers
      </summary>
      <div className="divide-y divide-default">{children}</div>
    </details>
  )
}

type EditorControls = {
  setDirty: (dirty: boolean) => void
  setBusy: (busy: boolean) => void
  request: (action: () => void) => void
  close: () => void
  reload: ReactNode
  readOnly: boolean
}

export interface SettingsDestination {
  id: string
  title: string
  group: 'SEO sources' | 'Search and browser' | 'System'
  icon: LucideIcon
  keywords?: string
  status?: string
  render: (controls: EditorControls) => ReactNode
}

function providerIcon(name: string, kind?: ProviderConnectionSettingsDto['kind']): LucideIcon {
  if (kind === ProviderKinds['model-gateway'] || name === ProviderNames.openrouter) return Network
  if (kind === ProviderKinds['answer-service']) return Globe
  return name === ProviderNames.local ? Server : Bot
}

type ConnectionProject = EngineProjectChoice & Pick<ProjectDto, 'id' | 'canonicalDomain'>

function projectChoiceLabel(project: ConnectionProject) {
  return project.displayName && project.displayName !== project.name ? `${project.displayName} · ${project.name}` : project.name
}

function usageDetails(connection: ProviderConnectionSettingsDto, catalog: ProviderCatalogEntryDto[], projects: ConnectionProject[]) {
  const { usage } = connection
  if (!usage.projects.length && !usage.unknown) return null
  const domains = new Map(projects.map(project => [project.name, project.canonicalDomain]))
  return <div className="mt-4">
    <h3 className="text-label-14-strong text-heading">Affected projects</h3>
    <ul className="mt-2 divide-y divide-default">
      {usage.projects.map(project => {
        const direct = project.providers.length === 1 && project.providers[0] === connection.name
        const domain = direct ? domains.get(project.name) : undefined
        return <li key={project.name} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-3 text-copy-14">
          <span className="text-primary">{project.displayName}</span>
          <span className="text-copy-13 text-secondary">{domain || project.providers.map(route => providerDisplayName(route, catalog)).join(' · ')}</span>
        </li>
      })}
      {usage.unknown?.projects.map(project => <li key={project.name} className="flex flex-wrap justify-between gap-2 py-3 text-copy-14"><span>{project.displayName}</span><span className="text-caution">Usage unknown</span></li>)}
    </ul>
  </div>
}

function ProjectChoices({ projects, project, onSelect, connection, catalog, providers, disabled, readOnly, retry }: {
  projects: ConnectionProject[]
  project?: ConnectionProject
  onSelect: (id: string) => void
  connection: SettingsDto['providers'][number] | ProviderConnectionSettingsDto
  catalog: ProviderCatalogEntryDto[]
  providers: SettingsDto['providers']
  disabled: boolean
  readOnly: boolean
  retry: () => Promise<unknown>
}) {
  const service = connection.kind === ProviderKinds['answer-service']
  const entry = catalog.find(item => item.name === connection.name)
  const profiles = entry?.profiles ?? []
  const gateway = connection.name === ProviderNames.openrouter
  const saved = project?.providers.filter(provider => gateway ? isOpenRouterRoute(provider) : profiles.some(profile => profile.route === provider)) ?? []
  const selectable = !service || profiles.some(profile => catalog.some(item => item.name === profile.route && isAnswerServiceRouteFor(item, SWEEP_WORKFLOW)))
  return <section className="mt-6 border-t border-default pt-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-heading-16 text-heading">{service ? 'Project profiles' : 'Project models'}</h3>
      {projects.length > 0 && <label className="flex min-w-0 items-center gap-2 text-label-14 text-secondary">
        <span className="sr-only">Project</span>
        <select className="setup-input min-w-0 max-w-64" value={project?.name ?? ''} onChange={event => {
          const next = projects.find(item => item.name === event.target.value)
          if (next) onSelect(next.id)
        }}>
          {!project && <option value="" disabled>Choose a project</option>}
          {projects.map(item => <option key={item.id} value={item.name}>{projectChoiceLabel(item)}</option>)}
        </select>
      </label>}
    </div>
    {project ? <>
      {saved.length > 0
        ? <ul className="mt-3 divide-y divide-default border-y border-default">{saved.map(route => <li key={route} className="py-3 text-copy-14 text-primary">{providerDisplayName(route, catalog)}</li>)}</ul>
        : <p className="my-3 text-copy-14 text-secondary">{service ? 'No profiles selected' : 'No models selected'}</p>}
      {!selectable && <p className="my-3 text-copy-14 text-secondary">No profiles available for AI Visibility checks.</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {gateway && entry && !readOnly && <OpenRouterProjectModels key={project.id} project={project} projectLabel={projectChoiceLabel(project)} catalog={entry} providers={providers} entries={catalog} disabled={disabled} retry={retry} />}
        <Link className="inline-flex items-center gap-1 text-label-14 text-link hover:underline" to="/projects/$projectName/settings" params={{ projectName: project.name }} hash="answer-engines">
          Project settings <ArrowUpRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
      <p className="mt-3 text-copy-13 text-secondary">Project defaults apply to future checks. Published portfolio assignments stay unchanged.</p>
    </> : projects.length === 0 && !readOnly && <Link className="mt-3 inline-block text-label-14 text-link" to="/setup">Create a project</Link>}
  </section>
}

export function ProviderConnectionsSection({ projects, destinations = [], hash, navigate }: {
  projects: ConnectionProject[]
  destinations?: SettingsDestination[]
  hash?: string
  navigate?: (id: string) => void
}) {
  const { canWrite } = useAccount()
  const readOnly = !canWrite || isPublicDemo() || isEmbed()
  const queryClient = useQueryClient()
  const settings = useQuery<SettingsDto>({ queryKey: ['settings'], queryFn: fetchSettings, staleTime: 60_000 })
  const workspaceProject = useContext(WorkspaceProjectName)
  // Keep the explicit selection above the editor, which remounts after a save.
  const [projectId, setProjectId] = useState<string>()
  const selectedProject = projectId === undefined
    ? projects.find(item => item.name === workspaceProject) ?? projects.at(0)
    : projects.find(item => item.id === projectId)
  const [localSelection, setLocalSelection] = useState('')
  const selected = hash ?? localSelection
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<ProviderConnectionSettingsDto | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [epoch, setEpoch] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState<ProviderConnectionSettingsDto | null>(null)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const guard = useUnsavedChanges(dirty, busy)
  const connections = settings.data?.providerConnections
  const catalog = settings.data?.providerCatalog ?? []
  const unavailable = settings.data?.providerConnectionsUnavailable
  const unavailableState = unavailable ? { ...unavailableView(unavailable.reason), message: unavailable.message } : null
  const configuredOnServer = settings.data?.providers.filter(provider => provider.configured) ?? []
  const providers = (connections ?? (unavailable ? [] : settings.data?.providers ?? []))
    .filter(provider => provider.name !== ProviderNames.cdpChatgpt && !('mode' in provider && provider.mode === 'browser'))
  const first = providers.find(provider => provider.configured) ?? providers.find(provider => provider.kind !== ProviderKinds['answer-service'])
  const chosen = selected === 'provider-' + ProviderNames.cdpChatgpt ? 'browser-connection' : selected
  const active = chosen || (draft ? 'provider-' + draft.name : first ? 'provider-' + first.name : '')
  const currentProvider = providers.find(provider => 'provider-' + provider.name === active)
  const current = destinations.find(destination => destination.id === active)
  const connection = connections?.find(item => item.name === currentProvider?.name)
  const detail = useQuery({
    queryKey: ['settings', 'provider-connection', connection?.name],
    queryFn: () => fetchProviderConnection(connection!.name),
    enabled: Boolean(chosen && connection && !dirty && !busy),
    retry: false,
    staleTime: 0,
  })
  // A background read may change the revision. Preserve the operator's base
  // until save or discard so a stale write receives the server's conflict.
  const fresh = chosen && connection && detail.data && detail.dataUpdatedAt >= settings.dataUpdatedAt ? detail.data : connection
  const editing = draft && active === 'provider-' + draft.name ? draft : fresh
  const testTargets: ProviderConnectionTestTarget[] = connections
    ? connections.map(item => editing && item.name === editing.name ? editing : item).filter(connection => connection.configured && connection.mode !== 'browser').map(connection => ({ name: connection.name, revision: connection.revision, lastTest: connection.lastTest }))
    : configuredOnServer.map(provider => ({ name: provider.name }))
  const tested = useProviderConnectionTestRecords(testTargets)
  const testIndex = (name: string) => testTargets.findIndex(target => target.name === name)
  const testResult = (name: string) => tested.results[testIndex(name)]
  const testRecord = (name: string) => tested.records[testIndex(name)]
  const index = useRef<HTMLElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const inspector = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const scroll = useRef(0)
  const previous = useRef(selected)

  function reset() {
    setDraft(null)
    setDirty(false)
    setEpoch(value => value + 1)
    setError(null)
  }

  function focusEditor() {
    const panel = inspector.current
    if (!panel) return
    panel.focus({ preventScroll: true })
    // Align only a hidden top edge. Scrolling the entire editor into view can
    // hide the connection name behind the sticky top bar on long forms.
    if (panel.getBoundingClientRect().top < parseFloat(getComputedStyle(panel).scrollMarginTop)) {
      if (typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'start' })
    }
  }

  useLayoutEffect(() => {
    if (selected === previous.current) return
    previous.current = selected
    reset()
    if (selected) {
      focusEditor()
    } else {
      if (index.current) index.current.scrollTop = scroll.current
      const target = opener.current?.isConnected ? opener.current : searchBox.current
      target?.focus({ preventScroll: true })
      target?.scrollIntoView?.({ block: 'nearest' })
      opener.current = null
    }
  }, [selected])

  function choose(id: string, trigger?: HTMLElement) {
    if (busy) return
    if (trigger) {
      opener.current = trigger
      scroll.current = index.current?.scrollTop ?? 0
    }
    if (id === selected) {
      if (id) focusEditor()
      else guard.request(() => { reset(); searchBox.current?.focus() })
    } else if (navigate) {
      // The same router blocker handles a new hash, Back, and leaving Settings.
      navigate(id)
    } else guard.request(() => setLocalSelection(id))
  }

  function closeEditor() { choose('') }

  async function refresh() {
    // Both the index (including the default editor without a hash) and the
    // detail cache can hold a passing test for the previous revision. Drop
    // both snapshots until a successful read establishes the saved revision.
    await queryClient.resetQueries({ queryKey: ['settings'] })
    void invalidateProjectQueryDomain(queryClient, 'runAdmission')
  }

  async function previewDisconnect(name: string) {
    reset()
    setBusy(true)
    setDisconnectError(null)
    try { setDisconnecting(await fetchProviderConnection(name)) }
    catch (cause) { setError(describeError(cause)) }
    finally { setBusy(false) }
  }

  async function disconnect() {
    if (!disconnecting) return
    setBusy(true)
    setDisconnectError(null)
    try {
      await disconnectProvider(disconnecting.name, disconnecting.impactRevision)
      forgetProviderConnectionTests(queryClient, disconnecting.name)
      setDisconnecting(null)
      addToast('Connection removed. Project selections and history are retained.', 'positive')
      await refresh()
    } catch (cause) { setDisconnectError(describeError(cause)) }
    finally { setBusy(false) }
  }

  async function reload() {
    reset()
    setBusy(true)
    try {
      await reloadProviderConnections()
      forgetProviderConnectionTests(queryClient)
      await refresh()
      addToast('Connections reloaded from the config file', 'positive')
    } catch (cause) { setError(describeError(cause)) }
    finally { setBusy(false) }
  }

  const reloadControl = !readOnly && (unavailable || connections?.some(item => item.capabilities.reload)) && <span className="inline-flex items-center">
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => guard.request(() => void reload())}>Reload from config file</Button>
    <InfoTooltip text="Re-read provider keys, models and quotas from this server's config file, for example after editing it. Makes no provider calls." />
  </span>

  const query = search.trim().toLowerCase()
  const matches = (text: string) => text.toLowerCase().includes(query)
  const matching = providers.filter(item => matches([item.name, connectionTitle(item), item.kind, item.defaultModel, item.model, item.kind === ProviderKinds['model-gateway'] ? 'Model gateways' : 'AI providers'].join(' ')))
  const ai = matching.filter(item => item.kind !== ProviderKinds['model-gateway'] && (item.kind !== ProviderKinds['answer-service'] || item.configured))
  const gateways = matching.filter(item => item.kind === ProviderKinds['model-gateway'])
  const other = matching.filter(item => item.kind === ProviderKinds['answer-service'] && !item.configured)
  const extras = destinations.filter(item => matches([item.title, item.group, item.keywords].join(' ')))
  const browser = connections?.find(item => item.mode === 'browser')
  const noneConfigured = connections !== undefined && !connections.some(item => item.configured)

  function connectionTitle(item: (typeof providers)[number]) {
    const title = item.displayName?.trim()
    if (title && title !== item.name) return title
    const listed = providerDisplayName(item.name, catalog)
    return listed === item.name ? providerDisplayName(item.name) : listed
  }

  function indexRow(id: string, title: string, Icon: LucideIcon, status?: string, label?: string) {
    const verified = status === PROVIDER_CONNECTION_TEST_COPY.connected || status === 'Configured'
    const className = 'flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-label-14 text-primary hover:bg-surface-inset-hover aria-pressed:bg-surface-active aria-[current=true]:bg-surface-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-mono-400 disabled:opacity-50 pointer-coarse:min-h-11'
    const content = <>
      <ConnectionMark id={id} fallback={Icon} />
      <span className={`min-w-0 flex-1 break-words ${active === id ? 'text-label-14-strong text-heading' : ''}`}>{title}</span>
      {status && <span title={status} className="shrink-0">
        {verified && <Check aria-hidden="true" className="size-4 text-positive" />}
        <span className="sr-only" id={id + '-status'}>{status}</span>
      </span>}
    </>
    return <div key={id} id={id.startsWith('provider-') ? id : undefined} className="scroll-mt-24">
      {id === 'browser-connection'
        ? <Link className={className} to="/settings" hash="browser-connection" resetScroll={false} aria-label="Browser settings" aria-current={active === id ? 'true' : undefined} onClick={event => { opener.current = event.currentTarget; scroll.current = index.current?.scrollTop ?? 0 }}>{content}</Link>
        : <button type="button" className={className} aria-label={label ?? title} aria-describedby={status ? id + '-status' : undefined} aria-pressed={active === id} disabled={busy} onClick={event => choose(id, event.currentTarget)}>{content}</button>}
    </div>
  }

  function providerRow(item: (typeof providers)[number]) {
    const title = connectionTitle(item)
    const status = item.configured ? providerConnectionStatus([testResult(item.name)]).label : 'Not configured'
    const record = testRecord(item.name)
    return <div key={item.name}>
      {indexRow('provider-' + item.name, title, providerIcon(item.name, item.kind), status, readOnly ? title : (item.configured ? 'Manage ' : 'Configure ') + title)}
      {record && !isConnectedRecord(record) && active !== 'provider-' + item.name && <div className="px-2 pb-2"><ProviderConnectionTestLine record={record} /></div>}
    </div>
  }

  const itemHeading = 'mb-1.5 px-2.5 text-label-13 text-secondary'
  const controls: EditorControls = { setDirty, setBusy, request: guard.request, close: closeEditor, reload: reloadControl, readOnly }
  const provider = editing ?? currentProvider

  function connectionPanel(item: NonNullable<typeof provider>) {
    const name = item.name
    const entry = catalog.find(row => row.name === name)
    const kind = item.kind ?? entry?.kind
    const gateway = kind === ProviderKinds['model-gateway'] || name === ProviderNames.openrouter
    const service = kind === ProviderKinds['answer-service']
    const Icon = providerIcon(name, kind)
    const status = item.configured ? providerConnectionStatus([testResult(name)]) : { tone: 'neutral' as const, label: 'Not configured' }
    const legacy = !('revision' in item)
    const activeRecord = testRecord(name)
    const heading = <div className="min-w-0 flex-1 basis-56">
      <div className="flex items-center gap-4">
        <ConnectionMark id={'provider-' + name} fallback={Icon} large />
        <div className="min-w-0 space-y-1">
          <h2 className="text-heading-20 text-heading">{connectionTitle(item)}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {status.tone === 'caution' ? <ToneBadge tone={status.tone}>{status.label}</ToneBadge> : (
              <span className={`inline-flex items-center gap-2 text-copy-13 ${status.tone === 'positive' ? 'text-positive' : 'text-secondary'}`}>
                <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{status.label}
              </span>
            )}
            {editing && !editing.capabilities.apiKey && !editing.capabilities.baseUrl && <span className="text-label-13 text-secondary">Host managed</span>}
            {editing && <span className="text-copy-13 text-secondary">{usageSummary(editing.usage) || 'No projects yet'}</span>}
          </div>
        </div>
      </div>
      {gateway && <p className="mt-3 text-copy-13 text-secondary">One API key and shared request limits cover all routed models across projects.</p>}
      {service && <p className="mt-3 text-copy-13 text-secondary">This account supplies search answers through the profiles you choose in each project.</p>}
    </div>
    return <>
      {(readOnly || !editing || (detail.isError && !draft)) && heading}
      {readOnly ? <div className="mt-4 space-y-2 text-copy-14 text-secondary">
        {activeRecord && !isConnectedRecord(activeRecord) && <ProviderConnectionTestLine record={activeRecord} />}
        {editing?.effectiveModel && <p>Default model · {editing.effectiveModel}</p>}
        {editing?.baseUrl && <p>Endpoint · {editing.baseUrl}</p>}
        <p>View only</p>
      </div> : editing ? <>
        {detail.isError && !draft ? <div className="mt-4 space-y-2">
          <p role="alert" className="text-copy-14 text-negative">{describeError(detail.error)}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => { void detail.refetch() }}>Retry loading connection</Button>
        </div> : <ProviderConnectionEditor key={editing.name + ':' + editing.revision + ':' + epoch}
          connection={editing} catalog={entry} heading={heading} onDirtyChange={next => { setDirty(next); setDraft(next ? editing : null) }} onBusyChange={setBusy}
          onCancel={closeEditor} onSaved={async () => {
            forgetProviderConnectionTests(queryClient, name)
            reset()
            await refresh()
            addToast('Connection saved', 'positive')
          }} />}
      </> : legacy && <>
        <p className="mt-4 text-copy-14 text-secondary">This host supports connection setup only. Use the host configuration to reset or disconnect a provider.</p>
        <ProviderConfigForm key={name + epoch} providerName={name} keyUrl={item.keyUrl} modelHint={item.modelHint} defaultModel={item.defaultModel} kind={kind} onDirtyChange={setDirty} onBusyChange={setBusy} onSaved={() => { reset(); void refresh() }} />
      </>}
      {item.configured && (gateway || service) && <ProjectChoices projects={projects} project={selectedProject} onSelect={setProjectId} connection={item} catalog={catalog} providers={settings.data?.providers ?? []} disabled={busy || dirty} readOnly={readOnly} retry={settings.refetch} />}
      {editing && (gateway || service) && (editing.usage.projects.length > 0 || editing.usage.unknown) && <details className="group/connection mt-5">
        <ConnectionSummary>Shared account usage</ConnectionSummary>
        {usageDetails(editing, catalog, projects)}
      </details>}
      {editing && !gateway && !service && usageDetails(editing, catalog, projects)}
      {editing?.configured && !readOnly && <div className="mt-5 border-t border-default pt-3">
        <Button type="button" variant="ghost" size="sm" disabled={busy || !editing.capabilities.disconnect} onClick={() => guard.request(() => void previewDisconnect(name))}>Disconnect {editing.displayName}</Button>
        {!editing.capabilities.disconnect && <p className="mt-1 text-copy-14 text-secondary">This connection must be removed on the host.</p>}
      </div>}
    </>
  }

  return <section aria-label="Provider connections" className="@container/settings" aria-busy={busy || settings.isLoading}>
    {(settings.isError || error) && <div className="mb-4 space-y-2"><p role="alert" className="text-copy-14 text-negative">{error ?? 'Could not load provider connections.'}</p><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setError(null); void settings.refetch() }}>Retry</Button></div>}
    {unavailableState && <div className="mb-6 space-y-4">
      <div role="alert" className="space-y-1">
        <p className="text-copy-14-strong text-heading">{unavailableState.title}</p>
        <p className="text-copy-14 text-secondary">{unavailableState.message}</p>
      </div>
      {unavailableState.retry && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { void settings.refetch() }}>Retry</Button>}
      {reloadControl}
      {configuredOnServer.length > 0 && <div>
        <h3 className="text-label-13 text-secondary">{PROVIDER_CONNECTIONS_COPY.configuredOnServer}</h3>
        <div className="mt-1 divide-y divide-default">{configuredOnServer.map(item => <div key={item.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0"><p className="text-copy-14-strong text-heading">{connectionTitle(item)}</p>{(item.model ?? item.defaultModel) && <p className="break-words text-copy-14 text-secondary">{item.model ?? item.defaultModel}</p>}</div>
          <ConnectionStatusBadge result={testResult(item.name)} />
        </div>)}</div>
      </div>}
    </div>}
    {noneConfigured && <p className="mb-4 text-copy-14 text-secondary">{PROVIDER_CONNECTIONS_COPY.noneConnected}</p>}
    <div className="material-base grid min-w-0 grid-cols-1 @[730px]/settings:grid-cols-[clamp(250px,25%,305px)_minmax(0,1fr)]">
      <nav ref={index} aria-label="Settings index" className={`min-w-0 space-y-4.5 rounded-md bg-[color-mix(in_srgb,var(--color-bg),var(--color-surface-inset))] px-3.5 py-4.5 @[730px]/settings:block @[730px]/settings:max-h-[max(36rem,calc(100dvh-6rem))] @[730px]/settings:overflow-y-auto @[730px]/settings:rounded-r-none @[730px]/settings:border-r @[730px]/settings:border-default ${chosen ? 'hidden' : ''}`}>
        <label className="relative block">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-secondary" />
          <input ref={searchBox} type="search" aria-label="Search connections" placeholder="Search connections" className="setup-input w-full pl-9" value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        {(ai.length > 0 || other.length > 0) && <div>
          <h3 className={itemHeading}>AI providers</h3>
          {ai.map(providerRow)}
          {other.length > 0 && <OtherProviders reveal={Boolean(query) || other.some(item => active === 'provider-' + item.name)}>{other.map(providerRow)}</OtherProviders>}
        </div>}
        {gateways.length > 0 && <div><h3 className={itemHeading}>Model gateways</h3>{gateways.map(providerRow)}</div>}
        {(['SEO sources', 'Search and browser', 'System'] as const).map(group => {
          const items = extras.filter(item => item.group === group)
          if (!items.length && !(group === 'Search and browser' && browser && matches(browser.displayName))) return null
          return <div key={group}>
            <h3 className={itemHeading}>{group}</h3>
            {items.map(item => indexRow(item.id, item.title, item.icon, item.id === 'browser-connection' && browser?.configured ? 'Configured' : item.status))}
            {group === 'Search and browser' && browser && !destinations.some(item => item.id === 'browser-connection') && indexRow('browser-connection', browser.displayName, Globe, browser.configured ? 'Configured' : undefined)}
          </div>
        })}
        {query && !matching.length && !extras.length && <div className="space-y-2 px-2">
          <p className="text-copy-14 text-secondary">No matching connections.</p>
          <Button size="sm" type="button" variant="outline" onClick={() => { setSearch(''); searchBox.current?.focus() }}>Clear search</Button>
        </div>}
      </nav>
      <div ref={inspector} role="region" aria-label="Selected setting" tabIndex={-1}
        onKeyDown={event => {
          if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Element)) return
          if (event.target.closest('[role=dialog], [role=tooltip]') || event.currentTarget.querySelector('.info-tooltip-trigger[aria-expanded=true]') || document.querySelector('[role=tooltip]')) return
          event.preventDefault()
          closeEditor()
        }}
        className={`min-w-0 scroll-mt-20 break-words p-5 focus:outline-none @[730px]/settings:block @[730px]/settings:px-[clamp(1.5rem,4.8cqw,3.5rem)] @[730px]/settings:py-10 ${chosen ? '' : 'hidden'}`}>
        <Button type="button" variant="ghost" size="sm" className="-ml-3 mb-4 @[730px]/settings:hidden" disabled={busy} onClick={closeEditor}><ArrowLeft className="size-4" />All settings</Button>
        <div key={active + ':' + epoch}>
          {current ? current.render(controls) : provider ? connectionPanel(provider)
            : settings.isLoading ? <p role="status" className="text-copy-14 text-secondary">Loading connections…</p>
            : <p className="text-copy-14 text-secondary">{chosen ? 'This setting is unavailable.' : 'Choose a setting to see its details.'}</p>}
        </div>
      </div>
    </div>
    {guard.dialog}
    <Dialog.Root open={disconnecting !== null} onOpenChange={open => { if (!open && !busy) setDisconnecting(null) }}><Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/80" />
      <Dialog.Content className="material-modal fixed left-1/2 top-1/2 z-50 max-h-[calc(100%_-_2rem)] w-[calc(100%_-_2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-auto p-6" onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onPointerDownOutside={event => { if (busy) event.preventDefault() }}>
        <Dialog.Title className="text-heading-16 text-heading">Disconnect {disconnecting?.displayName}?</Dialog.Title>
        <Dialog.Description className="mt-2 text-copy-14 text-secondary">Remove this connection's saved configuration. Project selections and recorded history remain. Selected engines using it will be unavailable until it is configured again.</Dialog.Description>
        {disconnecting && <div className="mt-4 space-y-3 text-copy-14 text-secondary">
          <p>{disconnecting.usage.projectCount} {disconnecting.usage.projectCount === 1 ? 'project references' : 'projects reference'} this connection.</p>
          {disconnecting.usage.projects.length > 0 && <ul className="space-y-2">{disconnecting.usage.projects.map(project => <li key={project.name}><span className="text-heading">{project.displayName}</span><span className="block break-words text-label-12">{project.providers.map(provider => providerDisplayName(provider, settings.data?.providerCatalog)).join(', ')} · {project.sources.join(', ')}</span></li>)}</ul>}
          {disconnecting.usage.unknown && <div role="status" className="space-y-2">
            <p className="text-caution-400">{PROVIDER_CONNECTIONS_COPY.usageUnknownDetail(disconnecting.usage.unknown.projectCount)}</p>
            <ul className="space-y-2">{disconnecting.usage.unknown.projects.map(project => <li key={project.name}><span className="text-heading">{project.displayName}</span><span className="block break-words text-label-12">Unreadable: {project.sources.join(', ')}</span></li>)}</ul>
          </div>}
          {disconnecting.hostUses.map(use => <p key={use}>Host usage: {use}</p>)}
          {disconnecting.blockers.map(blocker => <p key={blocker.code} role="status" className="text-caution-400">{blocker.message}</p>)}
          {!disconnecting.capabilities.disconnect && <p className="text-caution-400">This connection cannot be disconnected here.</p>}
        </div>}
        {disconnectError && <div className="mt-3 space-y-2"><p role="alert" className="text-copy-14 text-negative-400">{disconnectError}</p><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { if (disconnecting) void previewDisconnect(disconnecting.name) }}>Refresh impact</Button></div>}
        <div className="mt-5 flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setDisconnecting(null)}>Keep connection</Button><Button type="button" variant="destructive" disabled={busy || !disconnecting?.capabilities.disconnect || disconnecting.blockers.some(blocker => blocker.code === 'outstanding-batches')} onClick={() => void disconnect()}>{busy ? 'Disconnecting…' : 'Disconnect'}</Button></div>
      </Dialog.Content>
    </Dialog.Portal></Dialog.Root>
  </section>
}

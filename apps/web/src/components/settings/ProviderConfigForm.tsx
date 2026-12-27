import { useContext, useEffect, useId, useState, type ReactNode, type ComponentProps } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Bot, ChevronDown, Globe, Monitor, Network, Server, type LucideIcon } from 'lucide-react'
import { describeError, isOpenRouterRoute, ProviderConnectionsUnavailableReasons, ProviderKinds, ProviderNames, ProviderQuotaFields, type ProjectDto, type ProviderCatalogEntryDto, type ProviderConnectionSettingsDto, type ProviderConnectionsUnavailableReason, type ProviderQuotaField, type ProviderSettingsUpdateRequest, type SettingsDto } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { configureCdp, disconnectProvider, fetchCdpStatus, fetchProviderConnection, fetchSettings, isEmbed, isPublicDemo, reloadProviderConnections, updateProviderConfig } from '../../api.js'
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
import { Field, Fields, Saves, SettingRow, SettingSection, Tick } from '../shared/SettingRows.js'
import { forgetProviderConnectionTests, isFailedRecord, useProviderConnectionTestRecords, useProviderConnectionTests, type ProviderConnectionTestRecord, type ProviderConnectionTestTarget } from '../../queries/provider-connection-tests.js'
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

/** What a connection asks for: an API key, unless its service names something else, such as a login and password. */
function keyLabelOf(entry: Pick<ProviderCatalogEntryDto, 'settingsFields'> | undefined): string {
  const label = entry?.settingsFields?.[0]?.label
  return label && label.toLowerCase() !== 'api key' ? label : 'API key'
}

/** Where a connection's key stands: saved, borrowed from an SEO data connection, or missing. */
function savedKeyNote(connection: ProviderConnectionSettingsDto, saved: string): string {
  if (connection.apiKeyConfigured) return saved
  return connection.sharedAccount
    ? `Uses the account saved for SEO data (${connection.sharedAccount}). Save one here to use another account for AI answers.`
    : 'No API key is saved.'
}

function ConnectionSummary({ children }: { children: ReactNode }) {
  return <summary className="flex min-h-6 cursor-pointer list-none items-center justify-between gap-3 rounded-sm text-label-14-strong text-heading focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
    {children}
    <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-secondary group-open/connection:rotate-180" />
  </summary>
}

function NewProviderConfigForm({ providerName, keyUrl, keyLabel = 'API key', modelHint, defaultModel, kind, compact = false, offerFreeTier = true, leadingField, secondaryActions, saveLabel, onSaved, onDirtyChange, onBusyChange }: {
  providerName: string
  keyUrl?: string
  keyLabel?: string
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
            {keyLabel}{isLocal ? ' (optional)' : ''}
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
        placeholder={isLocal ? 'Optional. Most local servers do not need one.' : `Enter ${providerDisplayName(providerName)} ${keyLabel}`}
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
        <label htmlFor={`${id}-key`} className="block text-label-14 text-heading">{connection.apiKeyConfigured ? `Replace ${keyLabelOf(catalog)}` : keyLabelOf(catalog)}</label>
        {capabilities.apiKey ? <input id={`${id}-key`} className="setup-input w-full" type="password" autoComplete="new-password" value={apiKey} disabled={clearKey || batchPending} onChange={event => setApiKey(event.target.value)} placeholder={connection.apiKeyConfigured ? 'Leave blank to keep the saved key' : `Enter ${keyLabelOf(catalog)}`} /> : <p className="text-copy-14 text-secondary">Managed on the host.</p>}
        <p className="text-copy-14 text-secondary">{savedKeyNote(connection, 'Test the connection to verify the saved key.')}{catalog?.keyUrl && <> <a className="text-link" href={catalog.keyUrl} target="_blank" rel="noreferrer">Get an API key</a></>}</p>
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

const ENGINE_GIVES: Record<string, string> = {
  local: 'A model on your own server',
  openrouter: 'Many models with one key',
  exa: 'Answers from Exa',
  parallel: 'Answers from Parallel',
  cloro: 'What a logged-out visitor sees in ChatGPT, Gemini and others',
  dataforseo: 'What a logged-out visitor sees in ChatGPT, Gemini and Google AI Mode',
  'cdp:chatgpt': 'ChatGPT answers read in a Chrome window',
  openai: 'Answers from OpenAI',
  gemini: 'Answers from Gemini',
  claude: 'Answers from Claude',
  perplexity: 'Answers from Perplexity',
  muse: 'Answers from Muse',
}

const V8_QUOTA_FIELDS: { key: ProviderQuotaField; label: string }[] = [
  { key: ProviderQuotaFields.maxConcurrency, label: 'Answers at once' },
  { key: ProviderQuotaFields.maxRequestsPerMinute, label: 'Answers a minute' },
  { key: ProviderQuotaFields.maxRequestsPerDay, label: 'Answers a day' },
]

function parseCdpAddress(input: string): { host: string; port: number } | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
    const parsed = new URL(withScheme)
    const port = parsed.port ? Number(parsed.port) : 9222
    if (!parsed.hostname || !Number.isInteger(port) || port < 1 || port > 65535) return null
    return { host: parsed.hostname, port }
  } catch {
    return null
  }
}

function ConnectionStatusBadge({ result }: { result: ProviderConnectionTestRecord | undefined }) {
  const status = providerConnectionStatus([result])
  return <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
}

export interface SettingsDestination {
  id: string
  title: string
  group: 'SEO sources' | 'Search and browser' | 'System'
  icon: LucideIcon
  keywords?: string
  status?: string
  render: (controls: {
    setDirty: (dirty: boolean) => void
    setBusy: (busy: boolean) => void
    request: (action: () => void) => void
    close: () => void
    reload: ReactNode
    readOnly: boolean
  }) => ReactNode
}

function providerIcon(name: string, kind?: ProviderConnectionSettingsDto['kind']): LucideIcon {
  if (name === ProviderNames.cdpChatgpt) return Monitor
  if (kind === ProviderKinds['model-gateway'] || name === ProviderNames.openrouter) return Network
  if (kind === ProviderKinds['answer-service']) return Globe
  return name === ProviderNames.local ? Server : Bot
}

type ConnectionProject = EngineProjectChoice & Pick<ProjectDto, 'id' | 'canonicalDomain'>

function projectChoiceLabel(project: ConnectionProject) {
  return project.displayName && project.displayName !== project.name ? `${project.displayName} · ${project.name}` : project.name
}

function formatUsedByList(connection: ProviderConnectionSettingsDto): string | null {
  const { projects, unknown } = connection.usage
  if (!projects.length && !unknown) return null
  const parts: string[] = []
  if (projects.length > 0) {
    const head = projects.slice(0, 5).map(project => project.displayName)
    const rest = projects.length - head.length
    const names = rest > 0 ? `${head.join(', ')} and ${rest} more` : head.join(', ')
    parts.push(`Used by ${names}`)
  }
  if (unknown) {
    parts.push(PROVIDER_CONNECTIONS_COPY.usageUnknown(unknown.projectCount))
  }
  return parts.join(' · ')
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
  return <div className="grid gap-3 border-t border-(--line-row) pt-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-copy-15-strong text-primary">{service ? 'Project profiles' : 'Project models'}</h3>
      {projects.length > 0 && (
        <label className="flex min-w-0 items-center gap-2 text-copy-14 text-secondary">
          <span className="sr-only">Project</span>
          <select
            className="h-10 min-w-0 max-w-64 rounded-lg border border-(--line-control) bg-bg px-3 text-copy-14 text-primary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you)"
            value={project?.name ?? ''}
            onChange={event => {
              const next = projects.find(item => item.name === event.target.value)
              if (next) onSelect(next.id)
            }}
          >
            {!project && <option value="" disabled>Choose a project</option>}
            {projects.map(item => <option key={item.id} value={item.name}>{projectChoiceLabel(item)}</option>)}
          </select>
        </label>
      )}
    </div>
    {project ? <>
      {saved.length > 0
        ? <ul className="divide-y divide-(--line-row) border-y border-(--line-row)">{saved.map(route => <li key={route} className="py-2.5 text-copy-14 text-primary">{providerDisplayName(route, catalog)}</li>)}</ul>
        : <p className="text-copy-14 text-secondary">{service ? 'No profiles selected' : 'No models selected'}</p>}
      {!selectable && <p className="text-copy-14 text-secondary">No profiles available for AI Visibility checks.</p>}
      <div className="flex flex-wrap items-center gap-3">
        {gateway && entry && !readOnly && <OpenRouterProjectModels key={project.id} project={project} projectLabel={projectChoiceLabel(project)} catalog={entry} providers={providers} entries={catalog} disabled={disabled} retry={retry} />}
        <Link className="inline-flex items-center gap-1 text-copy-14 text-link hover:underline" to="/projects/$projectName/settings" params={{ projectName: project.name }} hash="answer-engines">
          Project settings <ArrowUpRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
      <p className="text-copy-13 text-secondary">Project defaults apply to future checks. Published portfolio assignments stay unchanged.</p>
    </> : projects.length === 0 && !readOnly && <Link className="inline-block text-copy-14 text-link hover:underline" to="/setup">Create a project</Link>}
  </div>
}

function V8ConnectedEngineEditor({
  connection,
  catalog,
  disconnecting,
  disconnectError,
  busy,
  onDirtyChange,
  onBusyChange,
  onSaved,
  onCancel,
  onRequestDisconnect,
  onCancelDisconnect,
  onConfirmDisconnect,
  onRefreshImpact,
}: {
  connection: ProviderConnectionSettingsDto
  catalog?: ProviderCatalogEntryDto
  disconnecting: ProviderConnectionSettingsDto | null
  disconnectError: string | null
  busy: boolean
  onDirtyChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  onSaved: () => Promise<void>
  onCancel: () => void
  onRequestDisconnect: () => void
  onCancelDisconnect: () => void
  onConfirmDisconnect: () => void
  onRefreshImpact: () => void
}) {
  const id = useId()
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [baseUrl, setBaseUrl] = useState(connection.baseUrl ?? '')
  const [inheritEndpoint, setInheritEndpoint] = useState(connection.capabilities.resetBaseUrl && connection.baseUrl === null)
  const [model, setModel] = useState(connection.model ?? '')
  const [inheritModel, setInheritModel] = useState(connection.model === null)
  const [quota, setQuota] = useState(() => Object.fromEntries(V8_QUOTA_FIELDS.map(({ key }) => [key, String(connection.quota.overrides[key] ?? connection.quota.defaults[key])])))
  const [inherited, setInherited] = useState(() => new Set(V8_QUOTA_FIELDS.filter(({ key }) => connection.quota.overrides[key] === undefined).map(({ key }) => key)))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const capabilities = connection.capabilities
  const batchPending = connection.blockers.some(blocker => blocker.code === 'outstanding-batches')
  const connectionTest = useProviderConnectionTests([{ name: connection.name, revision: connection.revision, lastTest: connection.lastTest }])
  const testSendsRequest = connection.configured && connection.mode !== 'browser' && connection.kind !== ProviderKinds['answer-service']
  const testRecord = connectionTest.records[0]

  const dirty = apiKey.trim() !== '' || clearKey
    || (inheritEndpoint ? connection.baseUrl !== null : baseUrl.trim() !== (connection.baseUrl ?? ''))
    || (inheritModel ? connection.model !== null : model.trim() !== (connection.model ?? '') || connection.model === null)
    || V8_QUOTA_FIELDS.some(({ key }) => inherited.has(key) ? connection.quota.overrides[key] !== undefined : Number(quota[key]) !== connection.quota.overrides[key])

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
      for (const { key } of V8_QUOTA_FIELDS) {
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

  const gateway = connection.kind === ProviderKinds['model-gateway']
  const modelHelp = [
    gateway ? 'Used by text generation features that inherit the connection model.' : 'Projects use this model unless they pick their own',
    catalog?.modelValidationHint,
  ].filter(Boolean).join(' ')
  const usedByLine = formatUsedByList(connection)

  if (disconnecting && disconnecting.name === connection.name) {
    const blocked = disconnecting.blockers.some(blocker => blocker.code === 'outstanding-batches')
    return (
      <div className="grid gap-4">
        <p className="max-w-[640px] text-copy-15 text-primary">
          Removes {disconnecting.displayName}’s saved configuration. Project selections and recorded history remain. This can’t be undone.
        </p>
        <div className="grid gap-2 text-copy-14 text-secondary">
          <p>{disconnecting.usage.projectCount} {disconnecting.usage.projectCount === 1 ? 'project references' : 'projects reference'} this connection.</p>
          {disconnecting.usage.projects.length > 0 && (
            <ul className="grid gap-1.5">
              {disconnecting.usage.projects.map(project => (
                <li key={project.name}>
                  <span className="text-primary">{project.displayName}</span>
                  {' · '}
                  <span>{project.providers.map(provider => providerDisplayName(provider, catalog ? [catalog] : undefined)).join(', ')} · {project.sources.join(', ')}</span>
                </li>
              ))}
            </ul>
          )}
          {disconnecting.usage.unknown && (
            <div className="grid gap-1 text-caution">
              <p>{PROVIDER_CONNECTIONS_COPY.usageUnknownDetail(disconnecting.usage.unknown.projectCount)}</p>
              {disconnecting.usage.unknown.projects.length > 0 && (
                <ul className="grid gap-1">
                  {disconnecting.usage.unknown.projects.map(project => (
                    <li key={project.name}>
                      <span className="text-primary">{project.displayName}</span>
                      {project.sources.length > 0 ? ` · ${project.sources.join(', ')}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {disconnecting.hostUses.map(use => <p key={use}>Host usage: {use}</p>)}
          {disconnecting.blockers.map(blocker => <p key={blocker.code} role="status" className="text-caution">{blocker.message}</p>)}
          {!disconnecting.capabilities.disconnect && <p className="text-caution">This connection must be removed on the host.</p>}
        </div>
        {disconnectError ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-copy-14 text-negative">{disconnectError}</p>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRefreshImpact}>Refresh impact</Button>
          </div>
        ) : null}
        <Saves
          primary={
            <button
              type="button"
              disabled={busy}
              onClick={onCancelDisconnect}
              className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
            >
              Keep it
            </button>
          }
          cancel={
            <button
              type="button"
              disabled={busy || !disconnecting.capabilities.disconnect || blocked}
              onClick={onConfirmDisconnect}
              className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
            >
              {busy ? 'Disconnecting…' : 'Disconnect'}
            </button>
          }
        />
      </div>
    )
  }

  return (
    <form className="grid gap-6" aria-label={`${connection.displayName} connection settings`} aria-busy={saving} onSubmit={event => { event.preventDefault(); void save() }}>
      {connection.blockers.map(blocker => <p key={blocker.code} role="status" className="text-copy-14 text-caution">{blocker.message}</p>)}
      <fieldset disabled={saving} className="grid gap-5">
        <Fields>
          {capabilities.model && (
            <Field label={gateway ? 'Text generation model' : 'Model'} help={modelHelp} htmlFor={`${id}-model`}>
              <input
                id={`${id}-model`}
                list={`${id}-models`}
                value={inheritModel ? '' : model}
                required={!inheritModel}
                disabled={batchPending || inheritModel}
                onChange={event => { setModel(event.target.value); setInheritModel(false) }}
                placeholder={connection.defaultModel ?? 'The maker’s default'}
              />
              <datalist id={`${id}-models`}>{catalog?.knownModels.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}</datalist>
              <div className="pt-1">
                <Tick
                  label={`Use the maker’s default${connection.defaultModel ? `: ${connection.defaultModel}` : ''}`}
                  checked={inheritModel}
                  disabled={batchPending}
                  onChange={checked => setInheritModel(checked)}
                />
              </div>
            </Field>
          )}
          {(capabilities.apiKey || connection.apiKeyConfigured) && (
            <Field
              label={keyLabelOf(catalog)}
              htmlFor={`${id}-key`}
              help={
                <>
                  {savedKeyNote(connection, 'Saved. Leave empty to keep it')}
                  {catalog?.keyUrl ? <> <a className="text-link hover:underline" href={catalog.keyUrl} target="_blank" rel="noreferrer">Get an API key</a></> : null}
                </>
              }
            >
              {capabilities.apiKey ? (
                <input
                  id={`${id}-key`}
                  type="password"
                  autoComplete="new-password"
                  value={apiKey}
                  disabled={clearKey || batchPending}
                  onChange={event => setApiKey(event.target.value)}
                  placeholder={connection.apiKeyConfigured ? 'Saved. Leave empty to keep it' : `Enter ${keyLabelOf(catalog)}`}
                />
              ) : (
                <p className="text-copy-14 text-secondary">Managed on the host.</p>
              )}
              {capabilities.clearApiKey && connection.apiKeyConfigured && (
                <div className="pt-1">
                  <Tick
                    label="Remove the saved API key"
                    checked={clearKey}
                    disabled={batchPending}
                    onChange={checked => { setClearKey(checked); setApiKey('') }}
                  />
                </div>
              )}
            </Field>
          )}
        </Fields>

        {(capabilities.baseUrl || connection.baseUrl) && (
          <Fields>
            <Field
              size="wide"
              label="Server address"
              htmlFor={`${id}-endpoint`}
              help={connection.name === ProviderNames.local ? 'Use the OpenAI-compatible base URL, including its API path. A key is optional for a local endpoint.' : 'Override only when this AI engine uses a custom server address.'}
            >
              <input
                id={`${id}-endpoint`}
                type="url"
                value={inheritEndpoint ? '' : baseUrl}
                required={!inheritEndpoint}
                disabled={!capabilities.baseUrl || batchPending || inheritEndpoint}
                onChange={event => { setBaseUrl(event.target.value); setInheritEndpoint(false) }}
                placeholder={connection.name === ProviderNames.local ? 'http://localhost:11434/v1' : 'https://openrouter.ai/api/v1'}
              />
              {capabilities.resetBaseUrl && (
                <div className="pt-1">
                  <Tick
                    label="Use default server address"
                    checked={inheritEndpoint}
                    disabled={batchPending}
                    onChange={checked => setInheritEndpoint(checked)}
                  />
                </div>
              )}
            </Field>
          </Fields>
        )}

        {capabilities.quota && (
          <Fields>
            {V8_QUOTA_FIELDS.map(({ key, label }) => {
              const isDefault = inherited.has(key)
              return (
                <Field key={key} size="third" label={label} htmlFor={`${id}-${key}`}>
                  <input
                    id={`${id}-${key}`}
                    type="number"
                    min="1"
                    step="1"
                    required={!isDefault}
                    disabled={isDefault}
                    placeholder={String(connection.quota.defaults[key])}
                    value={isDefault ? '' : quota[key]}
                    onChange={event => setQuota(current => ({ ...current, [key]: event.target.value }))}
                  />
                  <div className="pt-1">
                    <Tick
                      label={`Default (${connection.quota.defaults[key]})`}
                      checked={isDefault}
                      onChange={checked => setInherited(current => {
                        const next = new Set(current)
                        if (checked) next.add(key)
                        else next.delete(key)
                        return next
                      })}
                    />
                  </div>
                </Field>
              )
            })}
          </Fields>
        )}

        {(connection.hostManaged.vertex || connection.hostManaged.batch || connection.hostManaged.pricing || connection.hostUses.length > 0) && (
          <details className="border-t border-(--line-row) pt-3">
            <summary className="cursor-pointer text-copy-14 text-secondary hover:text-primary">Managed on the host</summary>
            <p className="mt-2 text-copy-14 text-secondary">Update these settings in the host configuration, then read the file again on System.</p>
            <dl className="definition-list mt-3">
              {connection.hostManaged.vertex && <><div><dt>Vertex project</dt><dd>{connection.hostManaged.vertex.project}</dd></div><div><dt>Region</dt><dd>{connection.hostManaged.vertex.region ?? 'Provider default'}</dd></div><div><dt>Credentials</dt><dd>{connection.hostManaged.vertex.credentialsConfigured ? 'Configured' : 'Application default credentials'}</dd></div></>}
              {connection.hostManaged.batch && <><div><dt>Batch processing</dt><dd>{connection.hostManaged.batch.enabled ? 'Enabled' : 'Disabled'}</dd></div>{connection.hostManaged.batch.maxRequestsPerBatch && <div><dt>Requests per batch</dt><dd>{connection.hostManaged.batch.maxRequestsPerBatch}</dd></div>}{connection.hostManaged.batch.deadlineHours && <div><dt>Batch deadline</dt><dd>{connection.hostManaged.batch.deadlineHours} hours</dd></div>}</>}
              {connection.hostUses.map(use => <div key={use}><dt>Host usage</dt><dd>{use}</dd></div>)}
            </dl>
            {connection.hostManaged.pricing && <details className="mt-3"><summary className="cursor-pointer text-label-14 text-secondary">Model pricing overrides</summary><pre className="mt-2 overflow-auto text-label-12-mono text-secondary">{JSON.stringify(connection.hostManaged.pricing, null, 2)}</pre></details>}
          </details>
        )}

        {usedByLine && <p className="text-copy-14 text-secondary">{usedByLine}</p>}

        {testSendsRequest && (
          <p className="text-copy-13 text-secondary">
            {PROVIDER_CONNECTION_TEST_COPY.sends([{ label: connection.displayName, usesAccount: connectionUsesProviderAccount(connection.name) }])}
            {gateway && <InfoTooltip text="This checks the saved connection. Each route still depends on model availability and account credit." />}
          </p>
        )}

        {connection.configured && (
          <div role="status" className="empty:hidden">
            {dirty
              ? <p className="text-copy-14 text-secondary">{PROVIDER_CONNECTION_TEST_COPY.saveFirst}</p>
              : testRecord && <ProviderConnectionTestLine record={testRecord} />}
          </div>
        )}

        {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}

        <Saves
          primaryLabel={saving ? 'Saving…' : 'Save'}
          primaryType="submit"
          saving={saving}
          disabled={!dirty || connectionTest.testing}
          onCancel={onCancel}
          extras={
            <>
              {connection.configured && (
                <button
                  type="button"
                  disabled={saving || dirty || connectionTest.testing}
                  onClick={connectionTest.test}
                  className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
                >
                  {connectionTest.testing ? PROVIDER_CONNECTION_TEST_COPY.testing : 'Test it'}
                </button>
              )}
              <button
                type="button"
                disabled={busy || !connection.capabilities.disconnect}
                onClick={onRequestDisconnect}
                className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
              >
                Disconnect
              </button>
            </>
          }
        />
      </fieldset>
    </form>
  )
}

function V8ConnectEngineForm({
  providerName,
  keyUrl,
  keyLabel,
  defaultModel,
  kind,
  onSaved,
  onCancel,
  onDirtyChange,
  onBusyChange,
}: {
  providerName: string
  keyUrl?: string
  keyLabel: string
  defaultModel?: string
  kind?: 'answer-engine' | 'model-gateway' | 'answer-service'
  onSaved: () => void
  onCancel: () => void
  onDirtyChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
}) {
  const queryClient = useQueryClient()
  const fieldId = useId()
  const isLocal = providerName.toLowerCase() === ProviderNames.local
  const isCdp = providerName.toLowerCase() === ProviderNames.cdpChatgpt
  const isOpenRouter = providerName.toLowerCase() === ProviderNames.openrouter
  const routedConnection = isOpenRouter || kind === ProviderKinds['model-gateway'] || kind === ProviderKinds['answer-service']
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [chromeAddress, setChromeAddress] = useState('http://localhost:9222')
  const [model, setModel] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canSave = isCdp
    ? parseCdpAddress(chromeAddress) !== null
    : isLocal
      ? baseUrl.trim().length > 0
      : apiKey.trim().length > 0

  const dirty = isCdp
    ? chromeAddress.trim() !== 'http://localhost:9222'
    : Boolean(apiKey || baseUrl || model)

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  async function handleConnect() {
    if (!canSave || saving) return
    setSaving(true)
    onBusyChange(true)
    setError(null)
    try {
      if (isCdp) {
        const parsed = parseCdpAddress(chromeAddress)
        if (!parsed) throw new Error('Enter a valid Chrome address, such as http://localhost:9222.')
        await configureCdp(parsed.host, parsed.port)
        forgetProviderConnectionTests(queryClient, ProviderNames.cdpChatgpt)
      } else {
        await updateProviderConfig(providerName.toLowerCase(), {
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
          ...(model.trim() ? { model: model.trim() } : {}),
        })
        forgetProviderConnectionTests(queryClient, providerName.toLowerCase())
      }
      setApiKey('')
      setBaseUrl('')
      setModel('')
      onDirtyChange(false)
      void invalidateProjectQueryDomain(queryClient, 'runAdmission')
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
      addToast({
        title: `${providerDisplayName(providerName)} connected`,
        tone: 'positive',
        dedupeKey: `settings:provider:${providerName}`,
        dedupeMode: 'replace',
      })
      onSaved()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
      onBusyChange(false)
    }
  }

  return (
    <form aria-label={`Connect ${providerDisplayName(providerName)}`} className="grid gap-6" onSubmit={asyncHandler(async event => { event.preventDefault(); await handleConnect() })}>
      <Fields>
        {isCdp ? (
          <Field
            size="wide"
            label="Chrome address"
            htmlFor={`${fieldId}-chrome`}
            help="Launch Chrome with --remote-debugging-port=9222 and a separate --user-data-dir."
          >
            <input
              id={`${fieldId}-chrome`}
              type="text"
              placeholder="http://localhost:9222"
              value={chromeAddress}
              disabled={saving}
              onChange={event => setChromeAddress(event.target.value)}
            />
          </Field>
        ) : isLocal ? (
          <>
            <Field label="Server address" htmlFor={`${fieldId}-url`} help="Use any OpenAI-compatible endpoint, such as Ollama or vLLM.">
              <input
                id={`${fieldId}-url`}
                type="text"
                placeholder="http://localhost:11434/v1"
                value={baseUrl}
                disabled={saving}
                onChange={event => setBaseUrl(event.target.value)}
              />
            </Field>
            <Field label="API key (optional)" htmlFor={`${fieldId}-local-key`}>
              <input
                id={`${fieldId}-local-key`}
                type="password"
                autoComplete="new-password"
                placeholder="Optional"
                value={apiKey}
                disabled={saving}
                onChange={event => setApiKey(event.target.value)}
              />
            </Field>
          </>
        ) : (
          <>
            <Field
              label={keyLabel}
              htmlFor={`${fieldId}-key`}
              help={keyUrl ? <a href={keyUrl} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Get API key ↗</a> : undefined}
            >
              <input
                id={`${fieldId}-key`}
                type="password"
                autoComplete="new-password"
                placeholder={`Enter ${providerDisplayName(providerName)} ${keyLabel}`}
                value={apiKey}
                disabled={saving}
                onChange={event => setApiKey(event.target.value)}
              />
            </Field>
            {!routedConnection && (
              <Field label="Model (optional)" htmlFor={`${fieldId}-model`} help={defaultModel ? `Default: ${defaultModel}` : 'Leave empty to use the maker’s default.'}>
                <input
                  id={`${fieldId}-model`}
                  type="text"
                  placeholder={defaultModel ?? 'The maker’s default'}
                  value={model}
                  disabled={saving}
                  onChange={event => setModel(event.target.value)}
                />
              </Field>
            )}
          </>
        )}
      </Fields>
      {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
      <Saves
        primaryLabel={saving ? 'Connecting…' : 'Connect'}
        primaryType="submit"
        saving={saving}
        disabled={!canSave}
        onCancel={onCancel}
      />
    </form>
  )
}

function CdpConnectedRowEditor({
  connection,
  busy,
  onDirtyChange,
  onBusyChange,
  onSaved,
  onCancel,
  onRequestDisconnect,
  onCancelDisconnect,
  onConfirmDisconnect,
  disconnecting,
  disconnectError,
}: {
  connection?: ProviderConnectionSettingsDto
  busy: boolean
  onDirtyChange: (dirty: boolean) => void
  onBusyChange: (busy: boolean) => void
  onSaved: () => Promise<void>
  onCancel: () => void
  onRequestDisconnect: () => void
  onCancelDisconnect: () => void
  onConfirmDisconnect: () => void
  disconnecting: ProviderConnectionSettingsDto | null
  disconnectError: string | null
}) {
  const queryClient = useQueryClient()
  const cdpFieldId = useId()
  const cdpQuery = useQuery({
    queryKey: ['settings', 'cdp-status'],
    queryFn: fetchCdpStatus,
    retry: false,
  })
  const initialEndpoint = cdpQuery.data?.endpoint ?? connection?.baseUrl ?? 'http://localhost:9222'
  const [address, setAddress] = useState(initialEndpoint)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (cdpQuery.data?.endpoint) setAddress(cdpQuery.data.endpoint)
  }, [cdpQuery.data?.endpoint])

  const dirty = address.trim() !== initialEndpoint.trim()
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  if (disconnecting?.name === ProviderNames.cdpChatgpt) {
    return (
      <div className="grid gap-4">
        <p className="max-w-[640px] text-copy-15 text-primary">
          Removes ChatGPT in Chrome’s saved configuration. This can’t be undone.
        </p>
        {disconnectError ? <p role="alert" className="text-copy-14 text-negative">{disconnectError}</p> : null}
        <Saves
          primary={
            <button
              type="button"
              disabled={busy}
              onClick={onCancelDisconnect}
              className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
            >
              Keep it
            </button>
          }
          cancel={
            <button
              type="button"
              disabled={busy || !disconnecting.capabilities.disconnect}
              onClick={onConfirmDisconnect}
              className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
            >
              {busy ? 'Disconnecting…' : 'Disconnect'}
            </button>
          }
        />
      </div>
    )
  }

  async function saveCdp() {
    const parsed = parseCdpAddress(address)
    if (!parsed || saving) {
      setError('Enter a valid Chrome address, such as http://localhost:9222.')
      return
    }
    setSaving(true)
    onBusyChange(true)
    setError(null)
    try {
      await configureCdp(parsed.host, parsed.port)
      forgetProviderConnectionTests(queryClient, ProviderNames.cdpChatgpt)
      await cdpQuery.refetch()
      onDirtyChange(false)
      addToast({ title: 'ChatGPT in Chrome updated', tone: 'positive' })
      await onSaved()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
      onBusyChange(false)
    }
  }

  const cdpStatus = cdpQuery.data
  return (
    <form aria-label="ChatGPT in Chrome" className="grid gap-6" onSubmit={asyncHandler(async event => { event.preventDefault(); await saveCdp() })}>
      {cdpStatus?.browserVersion && (
        <p className="text-copy-14 text-secondary">
          {cdpStatus.connected ? `Connected · ${cdpStatus.browserVersion}` : `Not connected · ${cdpStatus.browserVersion}`}
        </p>
      )}
      <Fields>
        <Field size="wide" label="Chrome address" htmlFor={`${cdpFieldId}-chrome`} help="Launch Chrome with --remote-debugging-port=9222 and a separate --user-data-dir.">
          <input
            id={`${cdpFieldId}-chrome`}
            type="text"
            placeholder="http://localhost:9222"
            value={address}
            disabled={saving}
            onChange={event => setAddress(event.target.value)}
          />
        </Field>
      </Fields>
      {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
      <Saves
        primaryLabel={saving ? 'Saving…' : 'Save'}
        primaryType="submit"
        saving={saving}
        disabled={!dirty}
        onCancel={onCancel}
        extras={connection?.capabilities.disconnect ? (
          <button
            type="button"
            disabled={busy}
            onClick={onRequestDisconnect}
            className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50"
          >
            Disconnect
          </button>
        ) : undefined}
      />
    </form>
  )
}

function legacyHashToRowId(hash?: string): string | null {
  if (!hash) return null
  if (hash === 'browser-connection') return `e-${ProviderNames.cdpChatgpt}`
  if (hash.startsWith('provider-')) return `e-${hash.slice('provider-'.length)}`
  return null
}

export function ProviderConnectionsSection({
  projects,
  openRow,
  onToggleRow,
  registerButtonRef,
  hash,
  navigate,
}: {
  projects: ConnectionProject[]
  destinations?: SettingsDestination[]
  hash?: string
  navigate?: (id: string) => void
  openRow?: string | null
  onToggleRow?: (id: string, nextOpen: boolean) => void
  registerButtonRef?: (id: string, el: HTMLButtonElement | null) => void
}) {
  const { canWrite } = useAccount()
  const readOnly = !canWrite || isPublicDemo() || isEmbed()
  const queryClient = useQueryClient()
  const settings = useQuery<SettingsDto>({ queryKey: ['settings'], queryFn: fetchSettings, staleTime: 60_000 })
  const workspaceProject = useContext(WorkspaceProjectName)
  const [projectId, setProjectId] = useState<string>()
  const selectedProject = projectId === undefined
    ? projects.find(item => item.name === workspaceProject) ?? projects.at(0)
    : projects.find(item => item.id === projectId)

  const [localOpen, setLocalOpen] = useState<string | null>(() => legacyHashToRowId(hash))
  const activeRow = openRow !== undefined ? openRow : localOpen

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
  const providers = connections ?? (unavailable ? [] : settings.data?.providers ?? [])

  const openProviderName = activeRow?.startsWith('e-') ? activeRow.slice(2) : null
  const openConnection = connections?.find(item => item.name === openProviderName)
  const detail = useQuery({
    queryKey: ['settings', 'provider-connection', openConnection?.name],
    queryFn: () => fetchProviderConnection(openConnection!.name),
    enabled: Boolean(openConnection && openConnection.configured && !dirty && !busy),
    retry: false,
    staleTime: 0,
  })

  const testTargets: ProviderConnectionTestTarget[] = connections
    ? connections.filter(connection => connection.configured && connection.mode !== 'browser').map(connection => ({ name: connection.name, revision: connection.revision, lastTest: connection.lastTest }))
    : configuredOnServer.map(provider => ({ name: provider.name }))
  const tested = useProviderConnectionTestRecords(testTargets)
  const testIndex = (name: string) => testTargets.findIndex(target => target.name === name)
  const testResult = (name: string) => tested.results[testIndex(name)]

  function resetDraft() {
    setDirty(false)
    setDisconnecting(null)
    setDisconnectError(null)
    setEpoch(value => value + 1)
    setError(null)
  }

  function handleToggle(rowId: string, nextOpen: boolean, force = false) {
    if (busy && !force) return
    const apply = () => {
      resetDraft()
      const target = nextOpen ? rowId : null
      if (openRow === undefined) setLocalOpen(target)
      onToggleRow?.(rowId, nextOpen)
      if (navigate) {
        navigate(nextOpen ? (rowId === `e-${ProviderNames.cdpChatgpt}` ? 'browser-connection' : `provider-${rowId.slice(2)}`) : '')
      }
    }
    if (force) apply()
    else guard.request(apply)
  }

  async function refresh() {
    await queryClient.resetQueries({ queryKey: ['settings'] })
    void invalidateProjectQueryDomain(queryClient, 'runAdmission')
  }

  async function previewDisconnect(name: string) {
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
      const rowId = `e-${disconnecting.name}`
      setDisconnecting(null)
      resetDraft()
      handleToggle(rowId, false)
      addToast('Connection removed. Project selections and history are retained.', 'positive')
      await refresh()
    } catch (cause) { setDisconnectError(describeError(cause)) }
    finally { setBusy(false) }
  }

  async function reload() {
    resetDraft()
    setBusy(true)
    try {
      await reloadProviderConnections()
      forgetProviderConnectionTests(queryClient)
      await refresh()
      addToast('Connections reloaded from the config file', 'positive')
    } catch (cause) { setError(describeError(cause)) }
    finally { setBusy(false) }
  }

  function connectionTitle(item: (typeof providers)[number]) {
    const title = item.displayName?.trim()
    const raw = title && title !== item.name ? title : providerDisplayName(item.name, catalog)
    return (raw === item.name ? providerDisplayName(item.name) : raw).replace(' (Browser)', ' in Chrome')
  }

  const connected = providers.filter(item => item.configured)
  const notConnected = providers.filter(item => !item.configured)
  const noneConfigured = connections !== undefined && connected.length === 0

  function renderRow(item: (typeof providers)[number]) {
    const rowId = `e-${item.name}`
    const isOpen = activeRow === rowId
    const entry = catalog.find(row => row.name === item.name)
    const kind = item.kind ?? entry?.kind
    const Icon = providerIcon(item.name, kind)
    const mark = <ConnectionMark id={item.name === ProviderNames.cdpChatgpt ? 'browser-connection' : `provider-${item.name}`} fallback={Icon} />
    const title = connectionTitle(item)
    const gateway = kind === ProviderKinds['model-gateway'] || item.name === ProviderNames.openrouter
    const service = kind === ProviderKinds['answer-service']
    const isCdp = item.name === ProviderNames.cdpChatgpt || ('mode' in item && item.mode === 'browser')
    const usageCount = 'usage' in item ? item.usage.projectCount : 0
    const unknownCount = 'usage' in item ? item.usage.unknown?.projectCount : undefined
    const failedTest = item.configured && isFailedRecord(testResult(item.name))

    const valueNode = item.configured
      ? isCdp
        ? (('baseUrl' in item && item.baseUrl) ? item.baseUrl : 'Chrome')
        : (item.model || 'The maker’s default')
      : undefined
    const quietParts: string[] = []
    if (item.configured) {
      if (usageCount > 0) quietParts.push(`${usageCount} ${usageCount === 1 ? 'project' : 'projects'}`)
      if (unknownCount) quietParts.push(PROVIDER_CONNECTIONS_COPY.usageUnknown(unknownCount))
      if (failedTest) quietParts.push('Test failed')
    } else if (ENGINE_GIVES[item.name]) {
      quietParts.push(ENGINE_GIVES[item.name]!)
    }

    const activeConnection = isOpen && item.configured && 'revision' in item
      ? (detail.data && detail.data.name === item.name ? detail.data : item)
      : undefined

    return (
      <SettingRow
        key={item.name}
        id={rowId}
        name={title}
        mark={mark}
        value={valueNode}
        quiet={quietParts.length > 0 ? quietParts.join(' · ') : undefined}
        open={isOpen}
        onToggle={next => handleToggle(rowId, next)}
        buttonRef={el => registerButtonRef?.(rowId, el)}
      >
        {readOnly ? (
          <div className="grid gap-2 text-copy-14 text-secondary">
            {activeConnection?.effectiveModel && <p>Default model · {activeConnection.effectiveModel}</p>}
            {activeConnection?.baseUrl && <p>Server address · {activeConnection.baseUrl}</p>}
            <p>View only</p>
          </div>
        ) : item.configured ? (
          <>
            {isCdp ? (
              <CdpConnectedRowEditor
                key={`${rowId}:${epoch}`}
                connection={activeConnection}
                busy={busy}
                onDirtyChange={setDirty}
                onBusyChange={setBusy}
                onSaved={refresh}
                onCancel={() => handleToggle(rowId, false)}
                onRequestDisconnect={() => guard.request(() => void previewDisconnect(item.name))}
                onCancelDisconnect={() => setDisconnecting(null)}
                onConfirmDisconnect={() => void disconnect()}
                disconnecting={disconnecting}
                disconnectError={disconnectError}
              />
            ) : activeConnection ? (
              detail.isError && !dirty ? (
                <div className="grid gap-3">
                  <p role="alert" className="text-copy-14 text-negative">{describeError(detail.error)}</p>
                  <Saves primaryLabel="Retry" onSave={() => { void detail.refetch() }} onCancel={() => handleToggle(rowId, false)} />
                </div>
              ) : (
                <V8ConnectedEngineEditor
                  key={`${activeConnection.name}:${activeConnection.revision}:${epoch}`}
                  connection={activeConnection}
                  catalog={entry}
                  disconnecting={disconnecting}
                  disconnectError={disconnectError}
                  busy={busy}
                  onDirtyChange={setDirty}
                  onBusyChange={setBusy}
                  onCancel={() => handleToggle(rowId, false)}
                  onSaved={async () => {
                    forgetProviderConnectionTests(queryClient, item.name)
                    resetDraft()
                    await refresh()
                    addToast('Saved', 'positive')
                  }}
                  onRequestDisconnect={() => guard.request(() => void previewDisconnect(item.name))}
                  onCancelDisconnect={() => setDisconnecting(null)}
                  onConfirmDisconnect={() => void disconnect()}
                  onRefreshImpact={() => { void previewDisconnect(item.name) }}
                />
              )
            ) : (
              <ProviderConfigForm
                key={`${item.name}:${epoch}`}
                providerName={item.name}
                keyUrl={'keyUrl' in item ? item.keyUrl : entry?.keyUrl}
                keyLabel={keyLabelOf(entry)}
                modelHint={'modelHint' in item ? item.modelHint : undefined}
                defaultModel={item.defaultModel ?? undefined}
                kind={kind}
                onDirtyChange={setDirty}
                onBusyChange={setBusy}
                onSaved={() => { resetDraft(); void refresh() }}
                onCancel={() => handleToggle(rowId, false)}
              />
            )}
            {(gateway || service) && (
              <ProjectChoices
                projects={projects}
                project={selectedProject}
                onSelect={setProjectId}
                connection={item}
                catalog={catalog}
                providers={settings.data?.providers ?? []}
                disabled={busy || dirty}
                readOnly={readOnly}
                retry={settings.refetch}
              />
            )}
          </>
        ) : (
          <V8ConnectEngineForm
            key={`${item.name}:${epoch}`}
            providerName={item.name}
            keyUrl={'keyUrl' in item ? item.keyUrl : entry?.keyUrl}
            keyLabel={keyLabelOf(entry)}
            defaultModel={item.defaultModel ?? undefined}
            kind={kind}
            onDirtyChange={setDirty}
            onBusyChange={setBusy}
            onSaved={() => { resetDraft(); void refresh(); handleToggle(rowId, false, true) }}
            onCancel={() => handleToggle(rowId, false)}
          />
        )}
      </SettingRow>
    )
  }

  return (
    <div aria-busy={busy || settings.isLoading} className="grid gap-6">
      {(settings.isError || error) && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-copy-14 text-negative">{error ?? 'Could not load AI engines.'}</p>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setError(null); void settings.refetch() }}>Retry</Button>
        </div>
      )}

      {unavailableState && (
        <div className="grid gap-4">
          <div role="alert" className="grid gap-1">
            <p className="text-copy-15-strong text-primary">{unavailableState.title}</p>
            <p className="max-w-[640px] text-copy-14 text-secondary">{unavailableState.message}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {unavailableState.retry && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { void settings.refetch() }}>Retry</Button>}
            {!readOnly && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => guard.request(() => void reload())}>Read the file again</Button>}
          </div>
          {configuredOnServer.length > 0 && (
            <div>
              <h3 className="mb-2 text-copy-14 text-secondary">{PROVIDER_CONNECTIONS_COPY.configuredOnServer}</h3>
              <div className="divide-y divide-(--line-row) border-y border-(--line-row)">
                {configuredOnServer.map(item => (
                  <div key={item.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="text-copy-15-strong text-primary">{connectionTitle(item)}</p>
                      {(item.model ?? item.defaultModel) && <p className="text-copy-14 text-secondary">{item.model ?? item.defaultModel}</p>}
                    </div>
                    <ConnectionStatusBadge result={testResult(item.name)} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {noneConfigured && <p className="text-copy-14 text-secondary">{PROVIDER_CONNECTIONS_COPY.noneConnected}</p>}

      {settings.isLoading && providers.length === 0 ? (
        <p role="status" className="text-copy-14 text-secondary">Loading connections…</p>
      ) : (
        <>
          {connected.length > 0 && (
            <SettingSection title="Connected">
              {connected.map(renderRow)}
            </SettingSection>
          )}
          {notConnected.length > 0 && (
            <SettingSection title="Not connected">
              {notConnected.map(renderRow)}
            </SettingSection>
          )}
        </>
      )}

      {guard.dialog}
    </div>
  )
}

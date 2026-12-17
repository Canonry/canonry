import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getApiV1ProjectsByNameQueryKey, getApiV1ProjectsQueryKey, patchApiV1ProjectsByNameMutation } from '@canonry/canonry-api-client/react-query'
import { ArrowRight, Network } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { OPENROUTER_RECOMMENDED_SWEEP_MODELS, describeError, formatModelName, isOpenRouterRoute, openRouterRouteModel, openRouterRouteName, ProviderKinds, type ProjectDto, type ProviderCatalogEntryDto, type SettingsDto } from '@canonry/canonry-contracts'

import { heyClient } from '../../api.js'
import { useUnsavedChanges } from '../../hooks/use-unsaved-changes.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { catalogRouteFamilies, isRoutedConnection } from '../../lib/provider-routes.js'
import { addToast } from '../../lib/toast-store.js'
import { Drawer } from '../layout/Drawer.js'
import { Button } from '../ui/button.js'

/** The OpenRouter entry of the settings provider catalog: what the picker lists and how it checks a typed model ID. */
export interface OpenRouterPickerCatalog {
  knownModels: readonly { id: string; displayName: string }[]
  modelValidationPattern: { source: string; flags: string }
  modelValidationHint: string
}

/**
 * Common vendors offered as one-click filters, by their OpenRouter ID
 * prefixes. Only vendors with at least one model in the loaded catalog are
 * shown.
 */
const VENDOR_FILTERS = [
  { label: 'OpenAI', prefixes: ['openai/'] },
  { label: 'Google', prefixes: ['google/'] },
  { label: 'Anthropic', prefixes: ['anthropic/'] },
  { label: 'Perplexity', prefixes: ['perplexity/'] },
  { label: 'xAI', prefixes: ['x-ai/'] },
  { label: 'DeepSeek', prefixes: ['deepseek/'] },
  { label: 'Mistral', prefixes: ['mistralai/'] },
  { label: 'Meta', prefixes: ['meta/', 'meta-llama/'] },
] as const

function modelCount(count: number): string {
  return `${count} ${count === 1 ? 'model' : 'models'}`
}

/**
 * Concrete sweep models share the OpenRouter connection, but each remains a
 * separate selection. The picker leads with a few recommended models and keeps
 * OpenRouter's full catalog behind "Browse all", so the common choice takes
 * one click and the long list stays out of the way. Project Answer engines
 * opens it behind "Add models" and stages the chosen routes for "Save
 * engines"; first-sweep setup renders it `inline`, always open, and saves the
 * chosen routes with "Save N models".
 *
 * `onAdd` receives new routes, or all chosen routes in the project drawer. A
 * pending save keeps the picker busy and shows a rejection as an
 * error, keeping the choices so the operator can retry.
 */
export function OpenRouterModelPicker({ catalog, selected, onAdd, editor, onRetry, disabled = false, inline = false, trigger = 'button', triggerLabel = 'Add models' }: {
  catalog: OpenRouterPickerCatalog
  selected: readonly string[]
  onAdd: (routes: string[]) => void | Promise<void>
  /** In the settings drawer the draft replaces all OpenRouter routes on Save engines. */
  editor?: {
    canClear: boolean
    close: () => void
    setDirty: (dirty: boolean) => void
  }
  onRetry?: () => void
  disabled?: boolean
  inline?: boolean
  /** How the staged picker's opener looks: a button, or a quieter text link. */
  trigger?: 'button' | 'link'
  triggerLabel?: string
}) {
  const names = new Map(catalog.knownModels.map(model => [model.id, formatModelName(model.id, catalog.knownModels)]))
  const recommended = editor ? [] : OPENROUTER_RECOMMENDED_SWEEP_MODELS.filter(model => names.has(model.id))
  const catalogEmpty = catalog.knownModels.length === 0
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState(recommended.length === 0)
  const [vendor, setVendor] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<string[]>(() => editor ? selected.filter(isOpenRouterRoute) : [])
  const [manual, setManual] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const id = useId()
  const busy = disabled || submitting
  const query = search.trim().toLowerCase()
  const vendors = VENDOR_FILTERS.filter(filter => catalog.knownModels.some(model => filter.prefixes.some(prefix => model.id.startsWith(prefix))))
  const publishers = new Set(catalog.knownModels.map(model => model.id.split('/')[0]).filter(Boolean))
  const vendorPrefixes = editor && vendor ? [vendor + '/'] : VENDOR_FILTERS.find(filter => filter.label === vendor)?.prefixes ?? []
  const matches = catalog.knownModels
    .filter(model => vendorPrefixes.length === 0 || vendorPrefixes.some(prefix => model.id.startsWith(prefix)))
    .filter(model => `${model.displayName} ${model.id}`.toLowerCase().includes(query))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
  const candidates = editor ? draft : draft.filter(route => !selected.includes(route))
  const removed = editor ? selected.filter(route => isOpenRouterRoute(route) && !draft.includes(route)) : []
  const changed = removed.length > 0 || draft.some(route => !selected.includes(route))
  const missing = editor ? [...new Set([...selected.filter(isOpenRouterRoute), ...draft])]
    .map(openRouterRouteModel).filter((model): model is string => Boolean(model && !names.has(model))) : []
  const setDirty = editor?.setDirty
  useEffect(() => { setDirty?.(changed || Boolean(manual)) }, [setDirty, changed, manual])
  const candidateNames = candidates.map((route) => {
    const model = openRouterRouteModel(route) ?? route
    return names.get(model) ?? model
  })

  function toggle(route: string, checked: boolean) {
    setDraft(current => (checked ? [...new Set([...current, route])] : current.filter(value => value !== route)))
  }

  function addManual() {
    const model = manual.trim()
    if (!new RegExp(catalog.modelValidationPattern.source, catalog.modelValidationPattern.flags).test(model)) {
      setError(catalog.modelValidationHint)
      return
    }
    let route: string
    try {
      route = openRouterRouteName(model)
    } catch (cause) {
      setError(describeError(cause))
      return
    }
    setDraft(current => [...new Set([...current, route])])
    setManual('')
    setError(null)
  }

  function finish() {
    setDraft([])
    if (!inline) setOpen(false)
  }

  function submit() {
    setError(null)
    const pending = onAdd(candidates)
    if (!(pending instanceof Promise)) {
      finish()
      return
    }
    setSubmitting(true)
    void pending
      .then(finish, (cause: unknown) => { setError(describeError(cause)) })
      .finally(() => { setSubmitting(false) })
  }

  const modelRow = (modelId: string, title: string, detail: string) => {
    const route = openRouterRouteName(modelId)
    const added = !editor && selected.includes(route)
    const detailId = `${id}-${modelId}-${detail === modelId ? "catalog" : "summary"}`
    return (
      <label key={modelId} data-model-id={modelId} className="flex min-h-11 cursor-pointer items-center gap-3 py-2 text-label-14 text-secondary hover:bg-bg-elevated">
        <input type="checkbox" aria-label={title} aria-describedby={detailId} checked={added || draft.includes(route)} disabled={added} onChange={event => toggle(route, event.target.checked)} />
        <span className="min-w-0 flex-1 break-words">
          <span className="block text-copy-14-strong text-heading">{title}</span>
          <span id={detailId} className="block text-copy-13">{added ? 'Added' : detail}</span>
        </span>
      </label>
    )
  }

  const manualEntry = (
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 text-label-14 text-secondary">Model ID<input className="setup-input mt-1 w-full" disabled={busy} value={manual} placeholder="vendor/model" onChange={event => setManual(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (manual.trim()) addManual() } }} /></label>
      <Button type="button" variant="outline" disabled={busy || !manual.trim()} onClick={addManual}>Add ID</Button>
    </div>
  )

  const panel = (
    <div
      id={id}
      role="group"
      aria-label={inline ? 'Choose OpenRouter models' : 'Add OpenRouter models'}
      className={inline ? 'space-y-3' : 'space-y-3 border-y border-default py-3'}
    >
      {missing.length > 0 && <fieldset className="min-w-0 divide-y divide-default" disabled={busy}>
        <legend className="text-label-13 text-secondary">Outside the catalog</legend>
        {missing.map(model => modelRow(model, formatModelName(model), model))}
      </fieldset>}
      {catalogEmpty ? (
        <>
          <p className="text-copy-14 text-secondary">
            Couldn't load OpenRouter's model list. Check the OpenRouter key in{' '}
            {/* In the setup wizard a new tab keeps the operator on this step while they fix the key. */}
            <Link to="/settings" hash="provider-openrouter" className="text-link hover:underline" {...(inline ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>Settings</Link>
            , or enter a model ID below.
          </p>
          {onRetry && <Button type="button" disabled={busy} variant="outline" size="sm" onClick={onRetry}>Retry model list</Button>}
          {manualEntry}
        </>
      ) : (
        <>
          {recommended.length > 0 && (
            <fieldset disabled={busy} className="divide-y divide-default">
              <legend className="mb-1 text-label-14-strong text-heading">Recommended</legend>
              {recommended.map(model => modelRow(model.id, names.get(model.id) ?? model.id, `From the maker of ${model.engine}`))}
            </fieldset>
          )}
          {recommended.length > 0 && (
            <button type="button" className="text-button-14 text-secondary underline decoration-border-strong underline-offset-4 hover:text-heading" aria-expanded={browsing} aria-controls={`${id}-browse`} onClick={() => setBrowsing(value => !value)}>
              {browsing ? 'Hide the full list' : `Browse all ${catalog.knownModels.length} models`}
            </button>
          )}
          {browsing && (
            <div id={`${id}-browse`} className="space-y-3">
              {editor ? <div className="flex flex-wrap gap-2">
                <input type="search" aria-label="Search OpenRouter models" placeholder="Search models or publishers" className="setup-input min-w-0 flex-1 basis-52" disabled={busy} value={search} onChange={event => setSearch(event.target.value)} />
                <select className="setup-input max-w-full" aria-label="Publisher" value={vendor ?? ''} disabled={busy} onChange={event => setVendor(event.target.value || null)}>
                  <option value="">All publishers</option>
                  {[...publishers].sort().map(publisher => <option key={publisher} value={publisher}>
                    {vendors.find(filter => filter.prefixes.some(prefix => prefix === publisher + '/'))?.label ?? publisher}
                  </option>)}
                </select>
              </div> : vendors.length > 0 && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by vendor">
                  {vendors.map((filter) => {
                    const active = vendor === filter.label
                    return (
                      <button
                        key={filter.label}
                        type="button"
                        aria-pressed={active}
                        disabled={busy}
                        onClick={() => setVendor(active ? null : filter.label)}
                        className="min-h-8 rounded-md border border-default px-3 text-button-14 hover:bg-bg-elevated aria-pressed:bg-accent aria-pressed:text-on-inverse pointer-coarse:min-h-11"
                      >
                        {filter.label}
                      </button>
                    )
                  })}
                </div>
              )}
              {!editor && <label className="block text-label-14 text-secondary">Search OpenRouter models<input className="setup-input mt-1 w-full" type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>}
              <fieldset disabled={busy} className="min-w-0 max-h-[min(42dvh,28rem)] overflow-y-auto divide-y divide-default border-y border-default">
                <legend className="sr-only">OpenRouter models</legend>
                {matches.map(model => modelRow(model.id, formatModelName(model.id, catalog.knownModels), model.id))}
                {matches.length === 0 && <p className="py-3 text-copy-14 text-secondary">{search.trim() ? `No models match "${search.trim()}".` : `No ${vendor ?? ''} models in OpenRouter's list.`}</p>}
                {matches.length === 0 && <Button type="button" variant="outline" size="sm" className="mb-3" onClick={() => { setSearch(''); setVendor(null) }}>Clear filters</Button>}
              </fieldset>
              {editor ? <details><summary className="cursor-pointer text-label-14 text-secondary">Enter a model ID</summary><div className="pt-3">{manualEntry}</div></details> : manualEntry}
            </div>
          )}
        </>
      )}
      {editor && <div className="space-y-1 rounded-md bg-surface p-4 text-copy-13 text-secondary">
        <p className="text-copy-14-strong text-heading">{draft.length} selected · One shared quota</p>
        {removed.length > 0 && <p className="break-words text-caution">Removing {removed.map(route => formatModelName(openRouterRouteModel(route) ?? route, catalog.knownModels)).join(', ')}</p>}
        {!editor.canClear && !draft.length && <p>Keep at least one model or choose another engine in Project settings.</p>}
        <p>Each model adds a separate answer per query. Published portfolio assignments stay unchanged.</p>
      </div>}
      {candidateNames.length > 0 && <p className="break-words text-copy-14 text-secondary">Selected: {candidateNames.join(', ')}</p>}
      {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
      {editor ? <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={editor.close}>Cancel</Button>
        <Button type="button" disabled={busy || !changed || (!editor.canClear && !draft.length)} onClick={submit}>{submitting ? 'Saving…' : 'Save engines'}</Button>
      </div> : <div className="flex gap-2">
        <Button type="button" disabled={busy || candidates.length === 0} onClick={submit}>
          {inline
            ? (submitting ? 'Saving models…' : candidates.length > 0 ? `Save ${modelCount(candidates.length)}` : 'Save models')
            : candidates.length > 0 ? `Add ${modelCount(candidates.length)}` : 'Add selected'}
        </Button>
        {!inline && <Button type="button" variant="outline" onClick={() => setOpen(false)}>Close</Button>}
      </div>}
    </div>
  )

  if (inline) return panel
  return <div className="space-y-3">
    {trigger === 'link'
      ? <button type="button" className="block w-fit text-button-14 text-secondary underline decoration-border-strong underline-offset-4 hover:text-heading disabled:opacity-50" disabled={disabled} aria-expanded={open} aria-controls={id} onClick={() => { setOpen(value => !value); setDraft([]); setError(null) }}>{triggerLabel}</button>
      : <Button type="button" variant="outline" disabled={disabled} aria-expanded={open} aria-controls={id} onClick={() => { setOpen(value => !value); setDraft([]); setError(null) }}>{triggerLabel}</Button>}
    {open && panel}
  </div>
}

export type EngineProjectChoice = Pick<ProjectDto, 'name' | 'displayName' | 'providers' | 'providerModels' | 'providerDispatchModes' | 'configRevision'>

/** Snapshot the chosen project and its implicit direct engines when opening.
 * A later project poll cannot silently rebase the draft or widen the save. */
function openRouterProjectDraft(project: EngineProjectChoice, providers: SettingsDto['providers'], entries: ProviderCatalogEntryDto[]) {
  const keep = project.providers.filter(name => !isOpenRouterRoute(name))
  const disconnected: string[] = []
  const preferences: string[] = []
  if (!project.providers.length) {
    // Converting automatic defaults to a list prunes settings for omitted
    // providers. Retain disconnected direct engines with saved preferences
    // without opting a project into an unchosen route.
    const families = catalogRouteFamilies(entries)
    preferences.push(...Object.keys({ ...project.providerModels, ...project.providerDispatchModes }))
    for (const item of providers) {
      if (item.kind === ProviderKinds['answer-service'] || item.kind === ProviderKinds['model-gateway'] || isRoutedConnection(item.name, families)) continue
      if (!item.configured && !preferences.includes(item.name)) continue
      keep.push(item.name)
      if (!item.configured) disconnected.push(item.displayName ?? item.name)
    }
  }
  function selection(routes: string[]) {
    const next = [...keep, ...routes]
    if (!project.configRevision || !next.length) throw new Error('Reopen Project settings to review the current engines.')
    const omitted = preferences.filter(name => !next.includes(name))
    if (omitted.length) throw new Error(`Saving would remove preferences for ${omitted.join(', ')}. Review the engines in Project settings.`)
    return { expectedConfigRevision: project.configRevision, providers: next }
  }
  const notice = disconnected.length > 0 && <p className="text-copy-14 text-secondary">{disconnected.join(', ')} will resume when reconnected. Their saved settings stay in place.</p>
  return { project, canClear: keep.length > 0, notice, selection }
}

export function OpenRouterSetupModels({ project, settings, catalog, retry, save }: {
  project: EngineProjectChoice
  settings: SettingsDto
  catalog: OpenRouterPickerCatalog
  retry: () => void
  save: (next: Pick<ProjectDto, 'providers' | 'providerModels'> & { expectedConfigRevision: number }) => Promise<void>
}) {
  const [base] = useState(() => openRouterProjectDraft(project, settings.providers, settings.providerCatalog))
  return <>
    {base.notice}
    <OpenRouterModelPicker inline catalog={catalog} selected={base.project.providers} onRetry={retry}
      onAdd={async routes => save({ ...base.selection(routes), providerModels: base.project.providerModels })} />
  </>
}

export function OpenRouterProjectModels({ project, projectLabel, catalog, providers, entries, disabled, retry }: {
  projectLabel: string
  project: EngineProjectChoice
  catalog: OpenRouterPickerCatalog
  providers: SettingsDto['providers']
  entries: ProviderCatalogEntryDto[]
  disabled: boolean
  retry: () => Promise<unknown>
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [base, setBase] = useState<ReturnType<typeof openRouterProjectDraft> | null>(null)
  const [dirty, setDirty] = useState(false)
  const client = useQueryClient()
  const mutation = useMutation({ ...patchApiV1ProjectsByNameMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const guard = useUnsavedChanges(dirty, mutation.isPending)
  const close = () => guard.request(() => { setBase(null); setDirty(false) })

  function open() {
    setBase(openRouterProjectDraft(project, providers, entries))
  }

  async function save(routes: string[]) {
    if (!base || mutation.isPending) return
    const { name } = base.project
    const body = base.selection(routes)
    try {
      const updated = await mutation.mutateAsync({ path: { name }, body })
      client.setQueryData(getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name } }), updated)
      client.setQueryData<ProjectDto[]>(getApiV1ProjectsQueryKey({ client: heyClient }), items => items?.map(item => item.name === updated.name ? updated : item))
      void client.invalidateQueries({ queryKey: ['settings'] })
      setBase(null)
      setDirty(false)
      addToast('Engines saved.', 'positive')
    } catch (cause) {
      throw new Error(extractErrorMessage(cause))
    }
  }

  return <>
    <Button type="button" ref={trigger} variant="outline" size="sm" disabled={disabled} onClick={open}>Choose models <ArrowRight className="size-4" aria-hidden="true" /></Button>
    <Drawer title="Answer engines" subtitle={projectLabel + ' · Project defaults'} open={Boolean(base)} onClose={close} onClosed={() => trigger.current?.focus()}>
      {base && <div className="space-y-4">
        <h3 className="flex items-center gap-2 text-heading-16 text-heading"><Network className="size-5" aria-hidden="true" />OpenRouter models</h3>
        <p className="text-copy-14 text-secondary">{base.project.providers.length ? 'Choose models for future checks. Other saved engines keep their own results.' : 'Choosing models pins the currently configured direct engines. Future connections must be added manually.'}</p>
        {base.notice}
        <OpenRouterModelPicker inline catalog={catalog} selected={base.project.providers} onAdd={save} onRetry={() => { void retry() }}
          editor={{ canClear: base.canClear, setDirty, close }} />
      </div>}
    </Drawer>
    {guard.dialog}
  </>
}

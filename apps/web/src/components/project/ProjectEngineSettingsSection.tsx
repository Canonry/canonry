import { formatModelName } from '@canonry/canonry-contracts'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, Bot } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useUnsavedChanges } from '../../hooks/use-unsaved-changes.js'

import { fetchSettings, isDashboardManagedRunKind, isEmbed, isPublicDemo, type ApiProject } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import {
  FULL_SITE_PAGE_BUDGET_LABEL,
  PAGE_BUDGET_PRESETS,
  pageCountLabel,
  savedPageBudgetLabel,
} from '../../lib/site-audit-page-budget.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { OpenRouterModelPicker } from '../shared/OpenRouterModelPicker.js'
import { Button } from '../ui/button.js'
import { describeError, isOpenRouterRoute, providerConnectionName, ProviderKinds, ProviderSelectionKinds, resolveProviderRoute, RunKinds, SITE_AUDIT_MAX_PAGE_LIMIT, SITE_AUDIT_ONBOARDING_PAGE_LIMIT, siteAuditPageBudgetSchema } from '@canonry/canonry-contracts'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { sameSites, scanSiteChoices, toggleSite } from '../../lib/site-audit-sites.js'
import { catalogRouteFamilies, isAnswerServiceRouteFor, isRoutedConnection, SWEEP_WORKFLOW } from '../../lib/provider-routes.js'

type EngineProject = Pick<ApiProject, 'name' | 'providers' | 'providerModels' | 'configRevision'>
type EngineSave = Pick<ApiProject, 'providers' | 'providerModels'> & { expectedConfigRevision?: number }

function copyModels(models: Record<string, string> | undefined): Record<string, string> {
  return { ...(models ?? {}) }
}

function sameModels(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b))
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b))
  return leftEntries.length === rightEntries.length && leftEntries.every(([provider, model], index) => {
    const other = rightEntries[index]
    return other?.[0] === provider && other[1] === model
  })
}

/** Visible copy for the Answer engines section, exported so tests assert the shipped strings. */
export const ENGINE_SETTINGS_COPY = {
  saved: 'Engines saved.',
} as const

/**
 * Project-scoped provider selection and model inheritance. Kept apart from
 * metadata settings because a provider/model edit changes future execution,
 * not a project’s identity.
 */
interface EngineSettingsProps {
  project: EngineProject
  onSave: (next: EngineSave) => Promise<void>
}

export function ProjectEngineSettingsSection(props: EngineSettingsProps) {
  return <ProjectEngineEditor key={props.project.name} {...props} />
}

function ProjectEngineEditor({ project, onSave }: EngineSettingsProps) {
  const { isAdmin, canWrite } = useAccount()
  const editable = canWrite && !isPublicDemo()
  const draftRevision = useRef<number | undefined>(undefined)
  // Do not request settings when this section is hidden for non-admins or embeds.
  // Bookmarked Settings tabs must not trigger an unseen 403.
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 60_000,
    enabled: isAdmin && !isEmbed(),
  })
  const [automatic, setAutomatic] = useState(project.providers.length === 0)
  const [selected, setSelected] = useState<string[]>(project.providers)
  const [addedRoutes, setAddedRoutes] = useState<string[]>(project.providers.filter(isOpenRouterRoute))
  const [models, setModels] = useState<Record<string, string>>(() => copyModels(project.providerModels))
  const [saved, setSaved] = useState<EngineSave>({ providers: project.providers, providerModels: copyModels(project.providerModels) })
  const [saving, setSaving] = useState(false)
  // Once the operator has touched the form, background dashboard refetches (which
  // hand down a fresh `project` object identity even when the data is unchanged)
  // must not reset their in-progress edits — mirror ProjectSettingsSection's
  // `editing` guard.
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Said beside Save engines, where the "not saved" note was, until the next edit.
  const [notice, setNotice] = useState<string | null>(null)
  const [engineSearch, setEngineSearch] = useState('')
  const [selectedOnly, setSelectedOnly] = useState(false)
  const customInput = useRef<HTMLInputElement>(null)

  const catalog = useMemo(() => settings.data?.providerCatalog ?? [], [settings.data])
  const routeFamilies = useMemo(() => catalogRouteFamilies(catalog), [catalog])
  const openRouterCatalog = catalog.find(provider => provider.name === 'openrouter')
  const configured = useMemo(
    () => new Set((settings.data?.providers ?? []).filter(provider => provider.configured).map(provider => provider.name)),
    [settings.data],
  )
  // Engines "All configured" would run: never a routed connection, so a newly
  // connected gateway or answer service never joins an existing project.
  // The connection a row's credentials come from: an answer-service profile
  // names it; any other route resolves it through the route families.
  const rowConnection = (provider: { name: string; connection?: string | null }) => provider.connection ?? providerConnectionName(provider.name, routeFamilies)
  const automaticEngines = useMemo(() => [...configured].filter(name => !isRoutedConnection(name, routeFamilies)), [configured, routeFamilies])
  const rows = useMemo(() => {
    const instanceModels = new Map(settings.data?.providers.map(provider => [provider.name, provider.model]))
    const known = new Map(catalog.filter(entry => {
      if (isRoutedConnection(entry.name, routeFamilies)) return false
      if (isOpenRouterRoute(entry.name)) return addedRoutes.includes(entry.name) || selected.includes(entry.name)
      // Answer-service profiles are opt-in rows, offered once their service is connected.
      if (entry.kind === 'answer-service') return selected.includes(entry.name) || (isAnswerServiceRouteFor(entry, SWEEP_WORKFLOW) && configured.has(entry.connection ?? entry.name))
      return true
    }).map(entry => [entry.name, { ...entry, defaultModel: instanceModels.get(entry.name) || entry.defaultModel }]))
    for (const provider of [...Object.keys(models), ...addedRoutes, ...selected]) {
      if (!known.has(provider)) {
        const pinned = resolveProviderRoute(provider, routeFamilies)?.selection
        known.set(provider, {
          name: provider,
          displayName: providerDisplayName(provider),
          mode: 'api' as const,
          modelConfigurable: pinned === undefined,
          defaultModel: pinned ?? '',
          knownModels: [],
          modelValidationPattern: { source: '.', flags: '' },
          modelValidationHint: 'Validate this custom model ID with the server.',
        })
      }
    }
    const profileOrder = new Map(catalog
      .filter(entry => entry.selectionKind === ProviderSelectionKinds.profile)
      .flatMap(entry => (entry.profiles ?? []).map((profile, index) => [profile.route, { service: entry.displayName, index }] as const)))
    return [...known.values()].sort((a, b) => {
      const left = profileOrder.get(a.name)
      const right = profileOrder.get(b.name)
      return (left?.service ?? a.displayName).localeCompare(right?.service ?? b.displayName)
        || (left?.index ?? 0) - (right?.index ?? 0)
        || a.displayName.localeCompare(b.displayName)
    })
  }, [catalog, models, settings.data?.providers, addedRoutes, selected, routeFamilies, configured])
  const hasModelChange = !sameModels(models, saved.providerModels)
  const draftProviders = automatic ? [] : selected
  const hasProviderChange = draftProviders.length !== saved.providers.length
    || draftProviders.some(provider => !saved.providers.includes(provider))
  const hasUnsavedChanges = hasProviderChange || hasModelChange
  const guard = useUnsavedChanges(hasUnsavedChanges, saving)
  // Models added through the picker are only staged: they run once Save engines stores them.
  const unsavedModels = draftProviders.filter(provider => isOpenRouterRoute(provider) && !saved.providers.includes(provider)).length
  const removedModels = saved.providers.filter(provider => isOpenRouterRoute(provider) && !draftProviders.includes(provider))
  const openRouterAvailable = Boolean(openRouterCatalog) && configured.has('openrouter')

  useEffect(() => {
    // Re-sync from the prop only on a genuine project change, and never while the
    // operator is mid-edit — a background dashboard refetch hands down a fresh
    // `project` identity with unchanged data, and resetting then would wipe the
    // in-progress selection. `editing`/`saving` are intentionally read but not in
    // the dep list: their transitions must not themselves trigger a re-sync.
    if (saving || editing) return
    const next = { providers: project.providers, providerModels: copyModels(project.providerModels) }
    setSaved(next)
    setAutomatic(next.providers.length === 0)
    setSelected(next.providers)
    setAddedRoutes(next.providers.filter(isOpenRouterRoute))
    setModels(next.providerModels)
  }, [project])

  function startEditing() {
    if (!editing) draftRevision.current = project.configRevision
    setEditing(true)
    setNotice(null)
  }

  function chooseEngines() {
    startEditing()
    setAutomatic(false)
    // Preserve a previous explicit draft during this edit session. First entry
    // materializes from the currently configured catalogue.
    if (selected.length === 0) setSelected(automaticEngines)
  }

  function setModel(provider: string, value: string, currentIsKnown = false) {
    startEditing()
    setModels(current => {
      const next = { ...current }
      if (value === '__inherit__') delete next[provider]
      // Switching to custom from a known catalog id must actually enter custom
      // mode. Keeping the known id would make `selectValue` recompute back to it,
      // so the custom input would never render — clear it to an empty draft.
      else if (value === '__custom__') next[provider] = currentIsKnown ? '' : (next[provider] ?? '')
      else next[provider] = value
      return next
    })
    if (value === '__custom__') queueMicrotask(() => customInput.current?.focus())
  }

  function toggleProvider(provider: string, checked: boolean) {
    startEditing()
    // With no direct engine, rows show before any mode is chosen, so a ticked
    // row is an explicit choice: automatic mode would save no engines.
    setAutomatic(false)
    setSelected(current => checked ? [...new Set([...current, provider])] : current.filter(name => name !== provider))
  }

  function cancel() {
    setEditing(false)
    draftRevision.current = undefined
    setSaved({ providers: project.providers, providerModels: copyModels(project.providerModels) })
    setAutomatic(project.providers.length === 0)
    setSelected(project.providers)
    setAddedRoutes(project.providers.filter(isOpenRouterRoute))
    setModels(copyModels(project.providerModels))
    setError(null)
    setNotice(null)
  }

  async function save() {
    if (!editable || saving || settings.isError || settings.isLoading || (!automatic && selected.length === 0)) return
    if (Object.entries(models).some(([provider, model]) => (automatic || selected.includes(provider)) && !model.trim())) {
      setError('Enter a custom model ID or use the instance setting.')
      return
    }
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      // Only persist overrides the operator can actually manage: drop blank
      // custom drafts and (in choose mode) overrides for unselected engines, so a
      // deselected engine's model never lingers and silently re-applies later.
      const providerModels = Object.fromEntries(
        Object.entries(models).filter(([provider, model]) =>
          model.trim() !== '' && (automatic || selected.includes(provider))).map(([provider, model]) => [provider, model.trim()]),
      )
      const next = { providers: automatic ? [] : selected, providerModels, expectedConfigRevision: draftRevision.current ?? project.configRevision }
      await onSave(next)
      draftRevision.current = undefined
      setSaved({ providers: [...next.providers], providerModels: copyModels(next.providerModels) })
      setEditing(false)
      setNotice(ENGINE_SETTINGS_COPY.saved)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }

  if (isEmbed() || !isAdmin) return null
  if (settings.isLoading) {
    return <section id="answer-engines" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4" aria-busy="true"><p role="status" className="text-copy-14 text-secondary">Loading engine settings…</p></section>
  }
  if (settings.isError) {
    return (
      <section id="answer-engines" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4">
        <h2>Answer engines</h2>
        <p role="alert" className="text-copy-14 text-negative-400">Could not load the engine catalogue. Saving is disabled until it is available.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void settings.refetch()}>Retry</Button>
      </section>
    )
  }
  if (catalog.length === 0) {
    return (
      <section id="answer-engines" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4">
        <h2>Answer engines</h2>
        <p role="alert" className="text-copy-14 text-negative-400">The engine catalogue is incomplete. Saving is disabled so existing project overrides cannot be cleared.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void settings.refetch()}>Retry</Button>
      </section>
    )
  }
  if (!editable) {
    return <section id="answer-engines" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4">
      <h2>Answer engines</h2>
      <p className="text-copy-14 text-secondary">{project.providers.length
        ? project.providers.map(name => providerDisplayName(name, catalog)).join(' · ')
        : 'All configured direct engines'}</p>
    </section>
  }
  if (configured.size === 0 && selected.length === 0 && !hasUnsavedChanges) {
    return <section id="answer-engines" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4"><h2>Answer engines</h2><p className="text-copy-14 text-secondary">Configure an answer engine in <Link to="/settings" className="text-link">global Settings</Link> before choosing project engines.</p></section>
  }

  // With no direct engine connected, "All connected engines" would run nothing
  // (OpenRouter models and search answer services run only where chosen), so
  // the panel leads with choosing what runs instead of offering that mode.
  const noDirectEngine = configured.size > 0 && automaticEngines.length === 0
  const onlyOpenRouter = noDirectEngine && configured.size > 0 && [...configured].every(name => name === 'openrouter')
  const connectionNames = (settings.data?.providers ?? []).filter(provider => provider.configured).map(provider => provider.displayName)
  const connectedLabel = connectionNames.length === 0 ? 'No connections configured. Saved selections remain below.' : `${connectionNames.length > 1 ? `${connectionNames.slice(0, -1).join(', ')} and ${connectionNames.at(-1)}` : connectionNames[0]} connected`
  const engineHelp = onlyOpenRouter
    ? 'OpenRouter runs only the models you choose here. A direct engine connected later in Settings can run too.'
    : noDirectEngine
      ? 'Search answer services and OpenRouter models run only where you choose them. A direct engine connected later in Settings can run too.'
      : 'All connected engines includes engines connected later in global Settings. Search answer services and OpenRouter models run only where you choose them.'
  const visibleRows = rows.filter(provider => (selected.includes(provider.name) || configured.has(rowConnection(provider)))
    && (!selectedOnly || selected.includes(provider.name))
    && `${provider.displayName} ${provider.name} ${provider.defaultModel}`.toLowerCase().includes(engineSearch.trim().toLowerCase()))
  const showSave = !noDirectEngine || selected.length > 0 || hasUnsavedChanges
  const connectLink = rows.some(provider => !configured.has(rowConnection(provider)))
    ? <Link to="/settings" className="block w-fit text-label-14 text-secondary underline decoration-border-strong underline-offset-4 hover:text-heading">Connect another engine</Link>
    : null

  function addRoutes(routes: string[]) {
    startEditing()
    setAutomatic(false)
    setAddedRoutes(current => [...new Set([...current, ...routes])])
    setSelected(current => [...new Set([...(automatic ? automaticEngines : current), ...routes])])
  }

  const modelControl = 'setup-input h-9 w-full min-w-0 py-1.5 pointer-coarse:min-h-11'

  function engineRow(provider: (typeof rows)[number]) {
    const checked = selected.includes(provider.name)
    const configuredNow = configured.has(rowConnection(provider))
    const routed = isOpenRouterRoute(provider.name)
    const stale = checked && !configuredNow
    const model = models[provider.name]
    const known = provider.knownModels.some(item => item.id === model)
    const selectValue = model === undefined ? '__inherit__' : known ? model : '__custom__'
    const nameId = `project-engine-${provider.name}`
    const hintId = `project-model-hint-${provider.name}`
    return (
      <div key={provider.name} className="project-engine-row">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1">
            <label className="project-engine-provider flex-1">
              <input type="checkbox" aria-label={routed ? providerDisplayName(provider.name, catalog) : undefined}
                aria-describedby={stale ? `${nameId}-warning` : undefined}
                checked={checked} disabled={!configuredNow && !checked} onChange={event => toggleProvider(provider.name, event.target.checked)} />
              {!routed && provider.modelConfigurable && <ConnectionMark id={'provider-' + provider.name} fallback={Bot} />}
              <span id={nameId} title={routed ? provider.defaultModel : undefined}>{routed ? formatModelName(provider.defaultModel, openRouterCatalog?.knownModels) : provider.displayName}</span>
              {routed && <span className="ml-auto text-label-14 text-secondary">via OpenRouter</span>}
            </label>
            {!routed && !provider.modelConfigurable && <InfoTooltip text={routeHelp(provider)} />}
          </div>
          {stale && <div className="flex flex-wrap gap-x-2 gap-y-1 pl-5 text-copy-13">
            <span id={`${nameId}-warning`} className="text-caution-400">Not configured, skipped</span>
            <Link to="/settings" hash={`provider-${rowConnection(provider)}`} className="text-link hover:underline">Manage connection</Link>
          </div>}
        </div>
        {checked && provider.modelConfigurable && (
          <div className="project-engine-model">
            <label htmlFor={`project-model-${provider.name}`} className="text-label-13 text-secondary">Model</label>
            <div className="grid min-w-0 gap-2">
              <select id={`project-model-${provider.name}`} aria-describedby={`${nameId} ${hintId}`} className={modelControl}
                value={selectValue} onChange={event => setModel(provider.name, event.target.value, known)}>
                <option value="__inherit__">Use instance setting: {provider.defaultModel || 'default'}</option>
                {provider.knownModels.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}
                <option value="__custom__">Custom model ID…</option>
              </select>
              {selectValue === '__custom__' && <input ref={customInput} className={modelControl} aria-label={`${provider.displayName} custom model ID`} value={model} onChange={event => { startEditing(); setModels(current => ({ ...current, [provider.name]: event.target.value })) }} aria-describedby={hintId} />}
            </div>
            <p id={hintId} className="flex items-center gap-1 text-copy-13 text-secondary">{model ? 'Project override' : 'Instance setting'} <InfoTooltip text={provider.modelValidationHint} /></p>
          </div>
        )}
      </div>
    )
  }

  const groups = new Map<string, typeof visibleRows>()
  for (const provider of visibleRows) {
    let label: string
    if (isOpenRouterRoute(provider.name) || provider.kind === ProviderKinds['answer-service']) {
      const connection = rowConnection(provider)
      label = catalog.find(entry => entry.name === connection)?.displayName ?? connection
    } else label = provider.mode === 'browser' ? 'Browser engines' : 'Direct engines'
    const group = groups.get(label) ?? []
    group.push(provider)
    groups.set(label, group)
  }
  const engineList = <>
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <input type="search" aria-label="Search answer engines" className="setup-input min-w-0 flex-1 basis-56" placeholder="Search engines and models" value={engineSearch} onChange={event => setEngineSearch(event.target.value)} />
      <label className="flex items-center gap-2 text-label-14 text-secondary"><input type="checkbox" checked={selectedOnly} onChange={event => setSelectedOnly(event.target.checked)} />Selected only</label>
    </div>
    {[...groups].map(([label, entries]) => (
      <div key={label} className="mt-4">
        <div className="project-engine-columns">
          <h3>{label}</h3>
          {entries.some(entry => entry.modelConfigurable && selected.includes(entry.name)) && (
            <div aria-hidden="true"><span>Model</span><span>Source</span></div>
          )}
        </div>
        <div className="project-engine-list">{entries.map(engineRow)}</div>
      </div>
    ))}
    {visibleRows.length === 0 && <div className="flex flex-wrap items-center gap-2 py-3">
      <p className="text-copy-14 text-secondary">No engines match this filter.</p>
      {(selectedOnly || engineSearch) && <Button type="button" variant="outline" size="sm" onClick={() => { setEngineSearch(''); setSelectedOnly(false) }}>Clear filters</Button>}
    </div>}
  </>

  return (
    <section id="answer-engines" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4" aria-busy={saving}>
      <div className="flex items-center gap-2">
        <h2>Answer engines</h2>
        <InfoTooltip text={engineHelp} />
      </div>
      {configured.size === 0 && <p className="mt-3 text-copy-14 text-caution-400">No connections configured. Saved selections remain below. Automatic selection resumes when a direct engine is connected.</p>}
      {noDirectEngine ? (
        <fieldset disabled={saving} className="project-engine-fieldset">
          <legend className="sr-only">Engines to run</legend>
          <p className="text-copy-14 text-heading">{connectedLabel}</p>
          {selected.length === 0 && <p className="text-copy-14-strong text-caution-400">{onlyOpenRouter ? 'No models selected.' : 'Nothing selected to run.'}</p>}
          {engineList}
          <div className="space-y-2 pb-2">
            {openRouterAvailable && openRouterCatalog ? <OpenRouterModelPicker triggerLabel={selected.some(isOpenRouterRoute) ? 'Add models' : onlyOpenRouter ? 'Choose models' : 'Choose OpenRouter models'} catalog={openRouterCatalog} onRetry={() => { void settings.refetch() }} selected={selected} disabled={saving} onAdd={addRoutes} /> : null}
            {connectLink}
          </div>
        </fieldset>
      ) : (
        <fieldset disabled={saving} className="project-engine-fieldset">
          <legend className="sr-only">Engines to run</legend>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-primary">
            <label className="flex items-center gap-2"><input type="radio" checked={automatic} onChange={() => { startEditing(); setAutomatic(true) }} /> All connected engines</label>
            <label className="flex items-center gap-2"><input type="radio" checked={!automatic} onChange={chooseEngines} /> Choose engines</label>
          </div>
          {automatic && <div className="py-2 text-copy-14 text-secondary"><p>{automaticEngines.map(name => settings.data?.providers.find(provider => provider.name === name)?.displayName ?? name).join(' · ')}</p><p className="mt-1 text-copy-13 text-secondary">Future direct engine connections are included automatically.</p></div>}
          {!automatic && engineList}
          <div className="space-y-2 pb-2">
            {openRouterAvailable && openRouterCatalog ? <OpenRouterModelPicker trigger="link" triggerLabel="Add OpenRouter models" catalog={openRouterCatalog} onRetry={() => { void settings.refetch() }} selected={selected} disabled={saving} onAdd={addRoutes} /> : null}
            {connectLink}
          </div>
        </fieldset>
      )}
      <div className="mt-4 space-y-3 empty:hidden">
        {!noDirectEngine && !automatic && selected.length === 0 && <p role="alert" className="text-copy-14 text-negative-400">Choose at least one configured engine.</p>}
        {error && <p role="alert" className="text-copy-14 text-negative-400">{error}</p>}
        {unsavedModels > 0 && !saving && <p role="status" className="text-copy-14 text-secondary">{unsavedModels === 1 ? '1 model added, not saved' : `${unsavedModels} models added, not saved`}</p>}
        {removedModels.length > 0 && <p className="break-words text-copy-14 text-caution">Removing {removedModels.map(model => providerDisplayName(model, catalog)).join(', ')} from future checks.</p>}
        {hasUnsavedChanges && <p className="text-copy-13 text-secondary">Unsaved changes to project defaults. Published portfolio assignments stay unchanged.</p>}
        {notice && <p role="status" className="text-copy-14 text-positive">{notice}</p>}
        {hasModelChange && <p className="flex items-center gap-1.5 text-copy-14 text-caution-400"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />Model changed <InfoTooltip text="Existing history remains visible. If the recorded model changes, month-to-month comparison may exclude that engine." /></p>}
        {showSave && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant={hasUnsavedChanges ? 'default' : 'outline'} onClick={() => void save()} disabled={saving || (!automatic && selected.length === 0)}>{saving ? 'Saving engines…' : 'Save engines'}</Button>
              <Button type="button" size="sm" variant="outline" onClick={cancel} disabled={saving}>Cancel</Button>
            </div>
            <p className="text-copy-13 text-secondary">Applies on the next check</p>
          </div>
        )}
      </div>
      {guard.dialog}
    </section>
  )
}

/** The fixed identity a pinned row runs: its profile for an answer service, its model for a gateway. */
function routeHelp(provider: { name: string; kind?: string; defaultModel: string; profiles?: ReadonlyArray<{ description: string }> }): string {
  if (provider.kind === 'answer-service') return provider.profiles?.[0]?.description ?? 'Search answer service profile.'
  return isOpenRouterRoute(provider.name) ? provider.defaultModel : 'Model is detected/fixed for this browser engine.'
}

/** Visible copy for the Agent Readiness audit scans section, exported so tests assert the shipped strings. */
export const SITE_HEALTH_SCAN_SETTINGS_COPY = {
  heading: 'Agent Readiness audit scans',
  help: `Used by every scan, scheduled or manual, unless the scan sets its own. The quick scan in setup respects smaller limits and caps the main domain at ${pageCountLabel(SITE_AUDIT_ONBOARDING_PAGE_LIMIT)}.`,
  sites: 'Sites scanned',
  mainSite: 'Main domain, always scanned',
  addSites: 'Add a site you own under Project settings, Owned domains.',
  sharedBudget: 'One budget covers every site scanned.',
  pageBudget: 'Page budget',
  customOption: 'Custom number...',
  customLabel: 'Custom page budget',
  customError: `Enter a whole number from 1 to ${SITE_AUDIT_MAX_PAGE_LIMIT.toLocaleString('en-US')}.`,
  save: 'Save scan settings',
  saving: 'Saving scan settings…',
  saved: 'Scan settings saved.',
} as const

const FULL_SITE_CHOICE = 'full'
const CUSTOM_CHOICE = 'custom'

type PageBudgetForm = { choice: string; customText: string }

/** The select and custom field that show a saved budget: null is the full site, a preset its own option. */
function pageBudgetForm(budget: number | null): PageBudgetForm {
  if (budget === null) return { choice: FULL_SITE_CHOICE, customText: '' }
  if (PAGE_BUDGET_PRESETS.some(preset => preset.value === budget)) return { choice: String(budget), customText: '' }
  return { choice: CUSTOM_CHOICE, customText: String(budget) }
}

/**
 * The budget a form would save: null for the full site, else whole pages. The
 * contract's own budget schema decides a custom number, so the dashboard
 * accepts exactly what the API does. Undefined while the custom number is not
 * a valid budget.
 */
function pageBudgetFromForm({ choice, customText }: PageBudgetForm): number | null | undefined {
  if (choice === FULL_SITE_CHOICE) return null
  if (choice !== CUSTOM_CHOICE) return Number(choice)
  const text = customText.trim()
  if (text === '') return undefined
  const parsed = siteAuditPageBudgetSchema.safeParse(Number(text))
  return parsed.success ? parsed.data : undefined
}

/**
 * The project's saved Agent Readiness page budget: what every scan that sets no
 * budget of its own uses, scheduled or manual. Null is the full site.
 *
 * Writers can change it, except that a deployment which manages Agent Readiness
 * scans leaves it to administrators, as it does the scan controls themselves.
 * Everyone else, embeds and the public demo included, reads the saved value.
 */
export function SiteHealthScanSettingsSection({
  project,
  onSave,
}: {
  project: Pick<ApiProject, 'siteAuditMaxPages'> & Partial<Pick<ApiProject, 'canonicalDomain' | 'ownedDomains' | 'siteAuditDomains'>>
  /** Saves the budget, and the sites only when this edit changed them. */
  onSave: (settings: { siteAuditMaxPages: number | null; siteAuditDomains?: string[] }) => Promise<void>
}) {
  // The main domain is always scanned; each owned domain is a tick.
  const siteChoices = scanSiteChoices(project)
  const storedSites = project.siteAuditDomains ?? []
  const storedSitesKey = storedSites.join('\n')
  const [savedSites, setSavedSites] = useState<string[]>(storedSites)
  const [scannedSites, setScannedSites] = useState<string[]>(storedSites)
  const sitesChanged = !sameSites(scannedSites, savedSites)
  const { canWrite, isAdmin } = useAccount()
  const canEdit = canWrite && !isEmbed() && !isPublicDemo()
    && (!isDashboardManagedRunKind(RunKinds['site-audit']) || isAdmin)
  const storedBudget = project.siteAuditMaxPages ?? null
  const [saved, setSaved] = useState<number | null>(storedBudget)
  const [form, setForm] = useState<PageBudgetForm>(() => pageBudgetForm(storedBudget))
  // Only a custom number the operator has typed gets an error; choosing
  // "Custom number..." opens an empty field without scolding.
  const [customTouched, setCustomTouched] = useState(false)
  // Mirrors the engine section: a background project refetch must not reset an edit in progress.
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const customInput = useRef<HTMLInputElement>(null)
  const id = useId()
  const headingId = `${id}-heading`
  const selectId = `${id}-page-budget`
  const customId = `${id}-custom-page-budget`
  const customErrorId = `${id}-custom-page-budget-error`
  const mainSiteNoteId = `${id}-main-site-note`

  useEffect(() => {
    // Re-sync only when the stored budget itself changes, and never mid-edit.
    // `editing`/`saving` are read but deliberately not dependencies.
    if (saving || editing) return
    setSaved(storedBudget)
    setForm(pageBudgetForm(storedBudget))
  }, [storedBudget])

  useEffect(() => {
    // The same rule for the sites, keyed by their text so a refetch that
    // returns an equal list is not a change.
    if (saving || editing) return
    setSavedSites(storedSites)
    setScannedSites(storedSites)
  }, [storedSitesKey])

  const draft = pageBudgetFromForm(form)
  const customInvalid = form.choice === CUSTOM_CHOICE && draft === undefined
  const showCustomError = customInvalid && (customTouched || form.customText.trim() !== '')
  const changed = draft !== undefined && (draft !== saved || sitesChanged)

  function choose(choice: string) {
    setEditing(true)
    setError(null)
    setNotice(null)
    setForm(current => ({ ...current, choice }))
    if (choice === CUSTOM_CHOICE) {
      setCustomTouched(false)
      queueMicrotask(() => customInput.current?.focus())
    }
  }

  function typeCustom(customText: string) {
    setEditing(true)
    setError(null)
    setNotice(null)
    setCustomTouched(true)
    setForm(current => ({ ...current, customText }))
  }

  function tickSite(site: string, checked: boolean) {
    setEditing(true)
    setError(null)
    setNotice(null)
    setScannedSites(current => toggleSite(siteChoices.owned, current, site, checked))
  }

  function cancel() {
    setEditing(false)
    setScannedSites(savedSites)
    setForm(pageBudgetForm(saved))
    setCustomTouched(false)
    setError(null)
    setNotice(null)
  }

  async function save() {
    if (saving || draft === undefined) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      // Sites only when changed: a stale list could name a domain no longer owned.
      await onSave({ siteAuditMaxPages: draft, ...(sitesChanged ? { siteAuditDomains: scannedSites } : {}) })
      setSaved(draft)
      setSavedSites(scannedSites)
      // A typed custom number that matches a preset shows as that preset.
      setForm(pageBudgetForm(draft))
      setCustomTouched(false)
      setEditing(false)
      setNotice(SITE_HEALTH_SCAN_SETTINGS_COPY.saved)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }

  const fieldClass = 'setup-input h-9 w-full min-w-0 py-1.5 pointer-coarse:min-h-11'

  return (
    <section id="audit-scans" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4" aria-labelledby={headingId} aria-busy={saving}>
      <div className="section-head section-head-inline">
        {/* The tooltip is a SIBLING of the heading so its text stays out of the heading's name. */}
        <div className="flex items-center gap-1.5">
          <h2 id={headingId}>{SITE_HEALTH_SCAN_SETTINGS_COPY.heading}</h2>
          <InfoTooltip text={SITE_HEALTH_SCAN_SETTINGS_COPY.help} />
        </div>
      </div>
      {canEdit ? (
        <div className="grid min-w-0 items-start gap-4 [overflow-wrap:anywhere] @[38rem]/engine-settings:grid-cols-2">
          {siteChoices.main && siteChoices.owned.length === 0 && (
            <div className="grid min-w-0 gap-1">
              <p className="text-label-14-strong text-heading">{SITE_HEALTH_SCAN_SETTINGS_COPY.sites}</p>
              <p className="text-label-14-mono text-primary">{siteChoices.main}</p>
              <p className="text-copy-13 text-secondary">{SITE_HEALTH_SCAN_SETTINGS_COPY.addSites}</p>
            </div>
          )}
          {siteChoices.main && siteChoices.owned.length > 0 && (
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-2 text-label-14-strong text-heading">{SITE_HEALTH_SCAN_SETTINGS_COPY.sites}</legend>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked disabled aria-describedby={mainSiteNoteId} className="size-4 shrink-0 rounded border-base accent-mono-200" />
                  <span className="text-label-14-mono text-primary">{siteChoices.main}</span>
                </label>
                <span id={mainSiteNoteId} className="text-copy-13 text-secondary">{SITE_HEALTH_SCAN_SETTINGS_COPY.mainSite}</span>
              </div>
              {siteChoices.owned.map((site) => (
                <label key={site} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={scannedSites.includes(site)}
                    disabled={saving}
                    onChange={event => tickSite(site, event.target.checked)}
                    className="size-4 shrink-0 rounded border-base accent-mono-200 focus-visible:ring-2 focus-visible:ring-mono-400"
                  />
                  <span className="text-label-14-mono text-primary">{site}</span>
                </label>
              ))}
              <p className="text-copy-13 text-secondary">{SITE_HEALTH_SCAN_SETTINGS_COPY.addSites}</p>
            </fieldset>
          )}
          <div className="grid min-w-0 max-w-sm gap-1">
            <label htmlFor={selectId} className="text-label-14-strong text-heading">{SITE_HEALTH_SCAN_SETTINGS_COPY.pageBudget}</label>
            <select
              id={selectId}
              value={form.choice}
              disabled={saving}
              onChange={event => choose(event.target.value)}
              className={fieldClass}
            >
              <option value={FULL_SITE_CHOICE}>{FULL_SITE_PAGE_BUDGET_LABEL}</option>
              {PAGE_BUDGET_PRESETS.map(preset => (
                <option key={preset.value} value={String(preset.value)}>{preset.label}</option>
              ))}
              <option value={CUSTOM_CHOICE}>{SITE_HEALTH_SCAN_SETTINGS_COPY.customOption}</option>
            </select>
            {form.choice === CUSTOM_CHOICE && (
              <>
                <label htmlFor={customId} className="mt-2 text-label-14-strong text-heading">{SITE_HEALTH_SCAN_SETTINGS_COPY.customLabel}</label>
                <input
                  ref={customInput}
                  id={customId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={SITE_AUDIT_MAX_PAGE_LIMIT}
                  step={1}
                  value={form.customText}
                  disabled={saving}
                  aria-invalid={showCustomError}
                  aria-describedby={showCustomError ? customErrorId : undefined}
                  onChange={event => typeCustom(event.target.value)}
                  className={fieldClass}
                />
                {showCustomError && (
                  <p id={customErrorId} role="alert" className="text-copy-14 text-negative">{SITE_HEALTH_SCAN_SETTINGS_COPY.customError}</p>
                )}
              </>
            )}
            {scannedSites.length > 0 && <p className="text-copy-13 text-secondary">{SITE_HEALTH_SCAN_SETTINGS_COPY.sharedBudget}</p>}
          </div>
          {error && <p role="alert" className="col-span-full text-copy-14 text-negative">{error}</p>}
          {notice && <p role="status" className="col-span-full text-copy-14 text-positive">{notice}</p>}
          <div className="col-span-full flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void save()} disabled={saving || !changed}>
              {saving ? SITE_HEALTH_SCAN_SETTINGS_COPY.saving : SITE_HEALTH_SCAN_SETTINGS_COPY.save}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={cancel} disabled={saving || !editing}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-1">
          {siteChoices.main && (
            <p className="text-copy-14 text-secondary">
              {SITE_HEALTH_SCAN_SETTINGS_COPY.sites}: <span className="text-strong">{[siteChoices.main, ...savedSites].join(', ')}</span>
            </p>
          )}
          <p className="text-copy-14 text-secondary">
            {SITE_HEALTH_SCAN_SETTINGS_COPY.pageBudget}: <span className="text-strong">{savedPageBudgetLabel(saved)}</span>
          </p>
        </div>
      )}
    </section>
  )
}

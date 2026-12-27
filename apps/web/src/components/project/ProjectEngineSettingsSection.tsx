import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Bot } from 'lucide-react'
import {
  describeError,
  engineReaders,
  formatModelName,
  getProviderLocationHandling,
  isOpenRouterRoute,
  OPENROUTER_RECOMMENDED_SWEEP_MODELS,
  openRouterReader,
  openRouterRouteModel,
  openRouterRouteName,
  providerConnectionName,
  ProviderKinds,
  ProviderSelectionKinds,
  resolveProviderRoute,
  RunKinds,
  RunStatuses,
  SITE_AUDIT_MAX_PAGE_LIMIT,
  SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
  siteAuditPageBudgetSchema,
  type QueryClass,
  type SentimentBackfillPreview,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameMeasurementPlanOptions,
  getApiV1ProjectsByNameMeasurementSetupOptions,
  getApiV1ProjectsByNameRunsOptions,
} from '@canonry/canonry-api-client/react-query'

import {
  fetchSchedule,
  fetchSentimentSettings,
  fetchSettings,
  heyClient,
  isDashboardManagedRunKind,
  isEmbed,
  isPublicDemo,
  previewSentimentBackfill,
  saveSchedule,
  submitSentimentBackfill,
  updateSentimentSettings,
  type ApiProject,
  type ApiSchedule,
} from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useUnsavedChanges } from '../../hooks/use-unsaved-changes.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { catalogRouteFamilies, isAnswerServiceRouteFor, isRoutedConnection, SWEEP_WORKFLOW } from '../../lib/provider-routes.js'
import {
  FULL_SITE_PAGE_BUDGET_LABEL,
  PAGE_BUDGET_PRESETS,
  pageCountLabel,
  savedPageBudgetLabel,
} from '../../lib/site-audit-page-budget.js'
import { sameSites, scanSiteChoices, toggleSite } from '../../lib/site-audit-sites.js'
import { addToast } from '../../lib/toast-store.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { sentimentQueryKey } from '../../queries/sentiment.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { OpenRouterModelPicker } from '../shared/OpenRouterModelPicker.js'
import { Field, Fields, Saves, SettingRow, SettingSection } from '../shared/SettingRows.js'
import { Button } from '../ui/button.js'
import { resolveAdvancedMeasurementMode } from './advanced-measurement/model.js'

type EngineProject = Pick<ApiProject, 'name' | 'providers' | 'providerModels' | 'configRevision'> & Partial<Pick<ApiProject, 'locations'>>
type EngineSave = Pick<ApiProject, 'providers' | 'providerModels'> & { expectedConfigRevision?: number }

const OUTLINE_BTN_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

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

interface EngineSettingsProps {
  project: EngineProject
  onSave: (next: EngineSave) => Promise<void>
  showMeasuring?: boolean
  openRowId?: string | null
  onOpenRowChange?: (rowId: string | null) => void
}

export function ProjectEngineSettingsSection(props: EngineSettingsProps) {
  return <ProjectEngineEditor key={props.project.name} {...props} />
}

interface EngineReader {
  name: string
  /** What people read: "OpenAI", "GPT-5.4 via OpenRouter". */
  label: string
  /** The model it answers with, or null when the reader decides or nobody has said. */
  model: string | null
  takesLocation: boolean
}

/** What a move changes for the answers, in the order it matters. */
function moveNotes(from: EngineReader, to: EngineReader, project: { hasPlaces: boolean; automatic: boolean; scheduleNamesIt: boolean }): string[] {
  const [before, after] = [from.model && formatModelName(from.model), to.model && formatModelName(to.model)]
  return [
    `The next AI check asks ${to.label} and no longer asks ${from.label}.`,
    ...(project.scheduleNamesIt ? ['The schedule names its own engines, so it moves too.'] : []),
    ...(project.automatic ? ['Engines you connect later stay off here until you turn them on.'] : []),
    'New answers start their own history. Earlier ones stay, and the two are not compared.',
    ...(before && after && before !== after ? [`The model changes from ${before} to ${after}.`] : []),
    ...(project.hasPlaces && from.takesLocation && !to.takesLocation ? [`${to.label} does not use the places you check from.`] : []),
    ...(isOpenRouterRoute(to.name) ? ['Each answer uses one web search and up to five results, so it can cite fewer sources.', 'OpenRouter bills you for these answers.'] : []),
  ]
}

function routeHelp(provider: { name: string; kind?: string; defaultModel: string; profiles?: ReadonlyArray<{ description: string }> }): string {
  if (provider.kind === 'answer-service') return provider.profiles?.[0]?.description ?? 'Search answer service profile.'
  return isOpenRouterRoute(provider.name) ? provider.defaultModel : 'Model is detected/fixed for this browser engine.'
}

function ProjectEngineEditor({
  project,
  onSave,
  showMeasuring = false,
  openRowId,
  onOpenRowChange,
}: EngineSettingsProps) {
  const { isAdmin, canWrite } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const editable = canWrite && !demo && !embed
  const showEnginesSection = isAdmin && !embed
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const currentOpen = openRowId !== undefined ? openRowId : localOpen
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const setRowOpen = (rowId: string, nextOpen: boolean, restoreFocus = false) => {
    const next = nextOpen ? rowId : null
    if (!nextOpen && restoreFocus) {
      queueMicrotask(() => buttonRefs.current[rowId]?.focus())
    }
    if (openRowId === undefined) setLocalOpen(next)
    onOpenRowChange?.(next)
  }

  const draftRevision = useRef<number | undefined>(undefined)
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 60_000,
    enabled: showEnginesSection,
  })

  const [automatic, setAutomatic] = useState(project.providers.length === 0)
  const [selected, setSelected] = useState<string[]>(project.providers)
  const [addedRoutes, setAddedRoutes] = useState<string[]>(project.providers.filter(isOpenRouterRoute))
  const [models, setModels] = useState<Record<string, string>>(() => copyModels(project.providerModels))
  const [saved, setSaved] = useState<EngineSave>({ providers: project.providers, providerModels: copyModels(project.providerModels) })
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The reader picked for one engine, until it is confirmed or dropped. */
  const [move, setMove] = useState<{ from: string; to: string } | null>(null)
  // What decides which engines a check asks besides the project's own list. Read once a move is considered.
  const moving = move !== null
  const plan = useQuery({
    ...getApiV1ProjectsByNameMeasurementPlanOptions({ client: heyClient, path: { name: project.name } }),
    enabled: moving, retry: false,
  })
  const schedule = useQuery({ queryKey: ['engine-move-schedule', project.name], queryFn: () => fetchSchedule(project.name), enabled: moving, retry: false, staleTime: 0 })
  const planPicksEngines = Number(plan.data?.active?.plan.schemaVersion) === 2
  const customInput = useRef<HTMLInputElement>(null)
  const fieldId = useId()

  const catalog = useMemo(() => settings.data?.providerCatalog ?? [], [settings.data])
  const routeFamilies = useMemo(() => catalogRouteFamilies(catalog), [catalog])
  const openRouterCatalog = catalog.find(provider => provider.name === 'openrouter')
  const configured = useMemo(
    () => new Set((settings.data?.providers ?? []).filter(provider => provider.configured).map(provider => provider.name)),
    [settings.data],
  )
  const rowConnection = (provider: { name: string; connection?: string | null }) =>
    provider.connection ?? providerConnectionName(provider.name, routeFamilies)
  const automaticEngines = useMemo(
    () => [...configured].filter(name => !isRoutedConnection(name, routeFamilies)),
    [configured, routeFamilies],
  )

  const rows = useMemo(() => {
    const instanceModels = new Map(settings.data?.providers.map(provider => [provider.name, provider.model]))
    const known = new Map(
      catalog
        .filter(entry => {
          if (isRoutedConnection(entry.name, routeFamilies)) return false
          if (isOpenRouterRoute(entry.name)) return addedRoutes.includes(entry.name) || selected.includes(entry.name)
          if (entry.kind === 'answer-service') {
            return selected.includes(entry.name) || (isAnswerServiceRouteFor(entry, SWEEP_WORKFLOW) && configured.has(entry.connection ?? entry.name))
          }
          return true
        })
        .map(entry => [entry.name, { ...entry, defaultModel: instanceModels.get(entry.name) || entry.defaultModel }]),
    )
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
    const profileOrder = new Map(
      catalog
        .filter(entry => entry.selectionKind === ProviderSelectionKinds.profile)
        .flatMap(entry => (entry.profiles ?? []).map((profile, index) => [profile.route, { service: entry.displayName, index }] as const)),
    )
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
  const openRouterAvailable = Boolean(openRouterCatalog) && configured.has('openrouter')
  const noDirectEngine = configured.size > 0 && automaticEngines.length === 0

  const editingRef = useRef(editing)
  const savingRef = useRef(saving)
  editingRef.current = editing
  savingRef.current = saving
  useEffect(() => {
    if (savingRef.current || editingRef.current) return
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
    setError(null)
  }

  function setModel(provider: string, value: string, currentIsKnown = false) {
    startEditing()
    setModels(current => {
      const next = { ...current }
      if (value === '__inherit__') delete next[provider]
      else if (value === '__custom__') next[provider] = currentIsKnown ? '' : (next[provider] ?? '')
      else next[provider] = value
      return next
    })
    if (value === '__custom__') queueMicrotask(() => customInput.current?.focus())
  }

  function cancel(rowId: string) {
    setEditing(false)
    draftRevision.current = undefined
    setSaved({ providers: project.providers, providerModels: copyModels(project.providerModels) })
    setAutomatic(project.providers.length === 0)
    setSelected(project.providers)
    setAddedRoutes(project.providers.filter(isOpenRouterRoute))
    setModels(copyModels(project.providerModels))
    setError(null)
    setMove(null)
    setRowOpen(rowId, false, true)
  }

  async function save(
    rowId: string,
    override?: { nextAutomatic?: boolean; nextSelected?: string[]; nextModels?: Record<string, string>; done?: string; schedule?: ApiSchedule },
  ) {
    const nextAuto = override?.nextAutomatic ?? automatic
    const nextSel = override?.nextSelected ?? selected
    const nextMod = override?.nextModels ?? models

    if (!editable || saving || settings.isError || settings.isLoading) return
    if (!nextAuto && nextSel.length === 0) {
      setError('Choose at least one configured engine.')
      return
    }
    if (Object.entries(nextMod).some(([provider, model]) => (nextAuto || nextSel.includes(provider)) && !model.trim())) {
      setError('Enter a custom model ID or use the instance setting.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      const providerModels = Object.fromEntries(
        Object.entries(nextMod)
          .filter(([provider, model]) => model.trim() !== '' && (nextAuto || nextSel.includes(provider)))
          .map(([provider, model]) => [provider, model.trim()]),
      )
      const next: EngineSave = {
        providers: nextAuto ? [] : nextSel,
        providerModels,
        expectedConfigRevision: draftRevision.current ?? project.configRevision,
      }
      await onSave(next)
      draftRevision.current = undefined
      if (override?.schedule) await moveSchedule(override.schedule)
      setSaved({ providers: [...next.providers], providerModels: copyModels(next.providerModels) })
      setAutomatic(nextAuto)
      setSelected(nextSel)
      setModels(copyModels(next.providerModels))
      setEditing(false)
      setMove(null)
      setRowOpen(rowId, false, true)
      addToast({
        title: override?.done ?? ENGINE_SETTINGS_COPY.saved,
        tone: 'positive',
        dedupeKey: `project:engines:${project.name}`,
        dedupeMode: 'replace',
      })
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }

  async function moveSchedule({ kind, timezone, enabled, providers, recurrence, preset, cronExpr, updatedAt }: ApiSchedule) {
    try {
      await saveSchedule(project.name, { kind, timezone, enabled, providers, expectedUpdatedAt: updatedAt, ...(recurrence ? { recurrence } : preset ? { preset } : { cron: cronExpr }) })
    } catch (cause) {
      throw new Error(`The engine moved, but the schedule still asks the old one: ${describeError(cause)}`, { cause })
    }
  }

  function addRoutes(routes: string[]) {
    startEditing()
    const baseSelected = automatic ? automaticEngines : selected
    const nextSelected = [...new Set([...baseSelected, ...routes])]
    setAutomatic(false)
    setAddedRoutes(current => [...new Set([...current, ...routes])])
    setSelected(nextSelected)
  }

  const readerNames = new Map(rows.map(row => [row.name, row.displayName.replace(' (Browser)', ' in Chrome')]))
  const visibleRows = rows.filter(provider => configured.has(rowConnection(provider)) || selected.includes(provider.name))

  return (
    <>
      {showEnginesSection ? (
        <SettingSection id="answer-engines" title="AI engines">
          {settings.isLoading ? (
            <p role="status" className="py-4 text-copy-14 text-secondary">Loading AI engine settings…</p>
          ) : settings.isError || catalog.length === 0 ? (
            <div className="grid gap-3 py-4">
              <p role="alert" className="text-copy-14 text-negative">
                {settings.isError
                  ? 'Could not load the engine catalogue. Saving is disabled until it is available.'
                  : 'The engine catalogue is incomplete. Saving is disabled so existing project overrides cannot be cleared.'}
              </p>
              <div>
                <button type="button" onClick={() => void settings.refetch()} className={OUTLINE_BTN_CLASS}>
                  Retry
                </button>
              </div>
            </div>
          ) : (
            <>
              <SettingRow
                id="g-all"
                name="Which engines"
                mark={<Bot className="size-5" />}
                value={noDirectEngine ? `${selected.length} picked` : automatic ? 'All connected' : `${selected.length} picked`}
                open={currentOpen === 'g-all'}
                onToggle={next => {
                  setError(null)
                  setRowOpen('g-all', next)
                }}
                buttonRef={el => { buttonRefs.current['g-all'] = el }}
              >
                {noDirectEngine ? (
                  <p>
                    Search answer services and OpenRouter models run only where you turn them on. A direct engine connected later in Settings can run too.
                  </p>
                ) : (
                  <Fields>
                    <Field
                      label="AI checks ask"
                      wide
                      htmlFor={`${fieldId}-which-engines`}
                      help="Every connected engine includes ones you connect later. OpenRouter models and search answers run only where you turn them on"
                    >
                      <select
                        id={`${fieldId}-which-engines`}
                        disabled={!editable || saving}
                        value={automatic ? 'all' : 'picked'}
                        onChange={event => {
                          startEditing()
                          const nextAuto = event.target.value === 'all'
                          setAutomatic(nextAuto)
                          if (!nextAuto && selected.length === 0) setSelected(automaticEngines)
                        }}
                      >
                        <option value="all">Every connected engine</option>
                        <option value="picked">Only the ones turned on below</option>
                      </select>
                    </Field>
                  </Fields>
                )}

                {openRouterAvailable && openRouterCatalog && editable ? (
                  <div>
                    <OpenRouterModelPicker
                      trigger="link"
                      triggerLabel={selected.some(isOpenRouterRoute) ? 'Add OpenRouter models' : 'Choose OpenRouter models'}
                      catalog={openRouterCatalog}
                      onRetry={() => { void settings.refetch() }}
                      selected={selected}
                      disabled={saving}
                      onAdd={addRoutes}
                    />
                  </div>
                ) : null}

                {editable ? (
                  <Saves
                    saving={saving}
                    disabled={!hasUnsavedChanges || (!automatic && selected.length === 0)}
                    onSave={() => void save('g-all')}
                    onCancel={() => cancel('g-all')}
                    status={error}
                    statusTone="negative"
                    extras={
                      hasRouter && rows.some(provider => !configured.has(rowConnection(provider))) ? (
                        <Link to="/settings" className="text-copy-15-strong text-link hover:underline">
                          Connect another engine
                        </Link>
                      ) : undefined
                    }
                  />
                ) : null}
              </SettingRow>

              {visibleRows.map(provider => {
                const rowId = `g-${provider.name}`
                const routed = isOpenRouterRoute(provider.name)
                const connName = rowConnection(provider)
                const configuredNow = configured.has(connName)
                const isOn = automatic
                  ? (!isRoutedConnection(provider.name, routeFamilies) && provider.kind !== ProviderKinds['answer-service'] && configuredNow)
                  : selected.includes(provider.name)
                const stale = selected.includes(provider.name) && !configuredNow
                const model = models[provider.name]
                const known = provider.knownModels.some(item => item.id === model)
                const selectValue = model === undefined ? '__inherit__' : known ? model : '__custom__'
                const effectiveModel = model || provider.defaultModel || 'The maker’s default'
                const displayName = routed
                  ? `${formatModelName(provider.defaultModel, openRouterCatalog?.knownModels)} via OpenRouter`
                  : provider.displayName.replace(' (Browser)', ' in Chrome')

                const markId = routed
                  ? 'provider-openrouter'
                  : provider.mode === 'browser'
                    ? 'browser-connection'
                    : `provider-${connName}`

                const enginesOn = automatic ? automaticEngines : selected
                const listedModels = openRouterAvailable ? openRouterCatalog?.knownModels ?? [] : []
                const gateway = openRouterReader(provider.name, provider.modelConfigurable ? effectiveModel : null, listedModels.map(item => item.id))
                const connected = visibleRows.filter(row => configured.has(rowConnection(row))).map(row => row.name)
                const otherReaders = isOn
                  ? engineReaders(provider.name, [...new Set([...connected, ...(gateway ? [gateway] : [])])]).filter(name => !enginesOn.includes(name))
                  : []
                const unconnectedReaders = isOn && otherReaders.length === 0 ? engineReaders(provider.name, [
                  ...catalog.filter(entry => !configured.has(rowConnection(entry))).map(entry => entry.name),
                  ...(openRouterCatalog && !openRouterAvailable ? OPENROUTER_RECOMMENDED_SWEEP_MODELS.map(item => openRouterRouteName(item.id)) : []),
                ]) : []
                const readerOf = (name: string): EngineReader => {
                  const row = rows.find(item => item.name === name)
                  const profile = row && 'profiles' in row ? row.profiles?.[0] : undefined
                  return {
                    name,
                    label: isOpenRouterRoute(name) ? providerDisplayName(name, catalog) : readerNames.get(name) ?? name,
                    model: openRouterRouteModel(name)?.split('/')[1] ?? (row?.modelConfigurable ? models[name] || row.defaultModel || null : null),
                    takesLocation: profile ? profile.locationGranularity === 'full' : getProviderLocationHandling(name).supportsLocationContext,
                  }
                }
                const scheduleNamesIt = schedule.data?.providers.includes(provider.name) ?? false
                const movingTo = move?.from === provider.name && otherReaders.includes(move.to) ? readerOf(move.to) : null

                const handleToggleEngine = () => {
                  const baseList = automatic ? automaticEngines : selected
                  const nextSelected = isOn
                    ? baseList.filter(name => name !== provider.name)
                    : [...new Set([...baseList, provider.name])]
                  void save(rowId, { nextAutomatic: false, nextSelected })
                }

                return (
                  <SettingRow
                    key={provider.name}
                    id={rowId}
                    name={displayName}
                    mark={<ConnectionMark id={markId} fallback={Bot} />}
                    value={isOn && !stale ? effectiveModel : undefined}
                    quiet={stale ? 'Not configured, skipped' : !isOn ? 'Off' : undefined}
                    open={currentOpen === rowId}
                    onToggle={next => {
                      setError(null)
                      setRowOpen(rowId, next)
                    }}
                    buttonRef={el => { buttonRefs.current[rowId] = el }}
                  >
                    {stale ? (
                      <p className="text-caution">
                        Not configured, skipped.{' '}
                        {hasRouter ? (
                          <Link to="/settings" hash={`provider-${connName}`} className="text-link hover:underline">
                            Manage connection
                          </Link>
                        ) : null}
                      </p>
                    ) : null}

                    {provider.modelConfigurable ? (
                      <Fields>
                        <Field
                          label="Model"
                          htmlFor={`${fieldId}-model-${provider.name}`}
                          help={model ? 'This project’s own pick' : 'From Settings, for every project'}
                        >
                          <select
                            id={`${fieldId}-model-${provider.name}`}
                            disabled={!editable || saving}
                            value={selectValue}
                            onChange={event => setModel(provider.name, event.target.value, known)}
                          >
                            <option value="__inherit__">
                              Use instance setting: {provider.defaultModel || 'default'}
                            </option>
                            {provider.knownModels.map(item => (
                              <option key={item.id} value={item.id}>{item.displayName}</option>
                            ))}
                            <option value="__custom__">Custom model ID…</option>
                          </select>
                        </Field>
                        {selectValue === '__custom__' ? (
                          <Field label="Custom model ID" htmlFor={`${fieldId}-custom-model-${provider.name}`}>
                            <input
                              ref={customInput}
                              id={`${fieldId}-custom-model-${provider.name}`}
                              type="text"
                              readOnly={!editable}
                              disabled={saving}
                              value={model ?? ''}
                              onChange={event => {
                                startEditing()
                                setModels(current => ({ ...current, [provider.name]: event.target.value }))
                              }}
                            />
                          </Field>
                        ) : null}
                      </Fields>
                    ) : (
                      <p>{routeHelp(provider)}</p>
                    )}

                    {otherReaders.length > 0 ? (
                      <Fields>
                        <Field
                          label="Read through"
                          htmlFor={`${fieldId}-reader-${provider.name}`}
                          help="Who Canonry asks for this engine’s answers"
                        >
                          <select
                            id={`${fieldId}-reader-${provider.name}`}
                            disabled={!editable || saving || hasUnsavedChanges}
                            value={movingTo?.name ?? provider.name}
                            onChange={event => {
                              const to = event.target.value
                              setError(null)
                              setMove(to === provider.name ? null : { from: provider.name, to })
                            }}
                          >
                            {[provider.name, ...otherReaders].map(name => (
                              <option key={name} value={name}>{readerOf(name).label}</option>
                            ))}
                          </select>
                        </Field>
                      </Fields>
                    ) : unconnectedReaders.length > 0 && editable && hasRouter ? (
                      <p className="text-copy-14 text-secondary">
                        To read this engine through another provider, <Link to="/settings" className="text-link hover:underline">connect it in Settings</Link>.
                      </p>
                    ) : null}

                    {movingTo ? (
                      <div role="group" aria-label={`Move to ${movingTo.label}`} className="grid gap-4">
                        {plan.isError || schedule.isError ? (
                          <p role="alert" className="text-copy-14 text-negative">Could not read this project’s setup and schedule, so nothing was moved. Try again.</p>
                        ) : plan.isPending || schedule.isPending ? (
                          <p role="status" className="text-copy-14 text-secondary">Checking what this changes…</p>
                        ) : planPicksEngines ? (
                          <p>
                            This portfolio’s published setup picks its engines. Change {readerOf(provider.name).label} to {movingTo.label} there and publish it.
                            {hasRouter && <>{' '}<Link to="/projects/$projectName/portfolio" params={{ projectName: project.name }} className="text-link hover:underline">Open the setup</Link></>}
                          </p>
                        ) : (
                          <ul className="grid list-disc gap-1 pl-5 text-copy-15 text-primary">
                            {moveNotes(readerOf(provider.name), movingTo, { hasPlaces: (project.locations?.length ?? 0) > 0, automatic, scheduleNamesIt }).map(note => <li key={note}>{note}</li>)}
                          </ul>
                        )}
                        <Saves
                          primaryLabel={saving ? 'Moving…' : 'Move engine'}
                          primary={planPicksEngines ? null : undefined}
                          disabled={!plan.isSuccess || !schedule.isSuccess}
                          saving={saving}
                          onSave={() => {
                            startEditing()
                            void save(rowId, { nextAutomatic: false, nextSelected: enginesOn.map(name => name === provider.name ? movingTo.name : name), done: `The next AI check asks ${movingTo.label}`, ...(scheduleNamesIt ? { schedule: { ...schedule.data!, providers: schedule.data!.providers.map(name => name === provider.name ? movingTo.name : name) } } : {}) })
                          }}
                          onCancel={() => { setError(null); setMove(null) }}
                          status={error}
                          statusTone="negative"
                        />
                      </div>
                    ) : null}

                    {hasModelChange ? (
                      <p className="flex items-center gap-1.5 text-copy-14 text-caution">
                        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                        <span>Model changed</span>
                        <InfoTooltip text="Existing history remains visible. If the recorded model changes, month-to-month comparison may exclude that engine." />
                      </p>
                    ) : null}

                    {editable && !movingTo ? (
                      <Saves
                        saving={saving}
                        disabled={!hasUnsavedChanges}
                        onSave={() => void save(rowId)}
                        onCancel={() => cancel(rowId)}
                        status={error}
                        statusTone="negative"
                        extras={
                          <button
                            type="button"
                            disabled={saving || (isOn && !automatic && selected.length <= 1)}
                            onClick={handleToggleEngine}
                            className={OUTLINE_BTN_CLASS}
                          >
                            {isOn ? 'Turn off' : 'Turn on'}
                          </button>
                        }
                      />
                    ) : null}
                  </SettingRow>
                )
              })}
            </>
          )}
        </SettingSection>
      ) : null}

      {showMeasuring ? (
        <MeasuringSettingsSection
          projectName={project.name}
          canWrite={canWrite}
          editable={editable}
          openRowId={currentOpen}
          onToggleRow={setRowOpen}
          buttonRefs={buttonRefs}
        />
      ) : null}

      {guard.dialog}
    </>
  )
}

function MeasuringSettingsSection({
  projectName,
  canWrite,
  editable,
  openRowId,
  onToggleRow,
  buttonRefs,
}: {
  projectName: string
  canWrite: boolean
  editable: boolean
  openRowId: string | null
  onToggleRow: (rowId: string, nextOpen: boolean, restoreFocus?: boolean) => void
  buttonRefs: React.MutableRefObject<Record<string, HTMLButtonElement | null>>
}) {
  const queryClient = useQueryClient()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const fieldId = useId()

  const sentimentQuery = useQuery({
    queryKey: sentimentQueryKey(projectName, 'settings'),
    queryFn: () => fetchSentimentSettings(projectName),
    retry: false,
    staleTime: 0,
    enabled: !embed,
  })

  const [backfillOpen, setBackfillOpen] = useState(false)
  const [backfillRunId, setBackfillRunId] = useState('')
  const [backfillClass, setBackfillClass] = useState<QueryClass>('branded')
  const [preview, setPreview] = useState<SentimentBackfillPreview | null>(null)
  const idempotencyKeyRef = useRef<string | null>(null)

  const runsQuery = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { kind: RunKinds['answer-visibility'], limit: 10 },
    }),
    enabled: openRowId === 'm-tone' && backfillOpen && !embed,
    retry: false,
  })

  const eligibleRuns = useMemo(
    () => (runsQuery.data ?? []).filter(
      run => run.status === RunStatuses.completed || run.status === RunStatuses.partial,
    ),
    [runsQuery.data],
  )

  const toggleSentimentMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      if (!(await fetchSentimentSettings(projectName)).actions.configure) {
        throw new Error('Administrator permission is required to configure sentiment.')
      }
      return updateSentimentSettings(projectName, { enabled })
    },
    onSuccess: async () => {
      setPreview(null)
      idempotencyKeyRef.current = null
      await queryClient.invalidateQueries({ queryKey: ['sentiment', projectName] })
      await queryClient.invalidateQueries({ queryKey: ['project-overview-slim'] })
    },
  })

  const previewBackfillMutation = useMutation({
    mutationFn: async () => {
      if (!(await fetchSentimentSettings(projectName)).actions.backfill) {
        throw new Error('Administrator permission is required to backfill sentiment.')
      }
      return previewSentimentBackfill(projectName, {
        mode: 'auto',
        scope: 'project',
        queryClass: backfillClass,
        runId: backfillRunId,
      })
    },
    onSuccess: value => {
      setPreview(value)
      idempotencyKeyRef.current = crypto.randomUUID()
    },
  })

  const submitBackfillMutation = useMutation({
    mutationFn: async () => {
      if (!preview?.previewToken || !idempotencyKeyRef.current) {
        throw new Error('Create and review a backfill preview first.')
      }
      if (!(await fetchSentimentSettings(projectName)).actions.backfill) {
        throw new Error('Administrator permission is required to backfill sentiment.')
      }
      return submitSentimentBackfill(projectName, preview.previewToken, idempotencyKeyRef.current)
    },
    onSuccess: async () => {
      setPreview(null)
      idempotencyKeyRef.current = null
      setBackfillOpen(false)
      await queryClient.invalidateQueries({ queryKey: ['sentiment', projectName] })
      addToast({
        title: 'Rating past checks started',
        detail: 'Each rating is saved when it is done.',
        tone: 'positive',
      })
    },
  })

  const measurementSetupQuery = useQuery({
    ...getApiV1ProjectsByNameMeasurementSetupOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    staleTime: 30_000,
  })
  const measurementPlanQuery = useQuery({
    ...getApiV1ProjectsByNameMeasurementPlanOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    staleTime: 30_000,
  })

  const activePlan = measurementPlanQuery.data?.active ?? null
  const propertyCount = activePlan?.plan.targets.length ?? 0
  const marketCount = activePlan && Number(activePlan.plan.schemaVersion) === 2
    ? ((activePlan.plan as { groups?: Array<{ parentGroupKey?: string }> }).groups ?? []).filter(
      group => group.parentGroupKey === undefined,
    ).length
    : 0

  const propertiesSummary = measurementPlanQuery.isPending
    ? { quiet: 'Loading…' }
    : propertyCount > 0
      ? {
          value: marketCount > 0
            ? `${propertyCount} ${propertyCount === 1 ? 'property' : 'properties'} in ${marketCount} ${marketCount === 1 ? 'market' : 'markets'}`
            : `${propertyCount} ${propertyCount === 1 ? 'property' : 'properties'}`,
        }
      : { quiet: 'One site' }

  const setupMode = measurementSetupQuery.data
    ? resolveAdvancedMeasurementMode({
        activePlanSchemaVersion: activePlan ? Number(activePlan.plan.schemaVersion) : null,
        hasDraft: Boolean(measurementSetupQuery.data.draft),
      })
    : null
  const propertiesActionLabel = setupMode?.setupAction === 'continue'
    ? 'Continue setup'
    : setupMode?.setupAction === 'republish'
      ? 'Republish setup'
      : setupMode?.setupAction === 'edit'
        ? 'Edit properties'
        : 'Set up'

  const sentimentData = sentimentQuery.data
  const sentimentBusy = toggleSentimentMutation.isPending || previewBackfillMutation.isPending || submitBackfillMutation.isPending

  return (
    <SettingSection id="measuring-settings" title="Measuring">
      {!embed ? (
        <SettingRow
          id="m-tone"
          name="Sentiment"
          value={sentimentData?.enabled ? 'On' : undefined}
          quiet={sentimentQuery.isPending ? 'Loading…' : sentimentQuery.isError ? 'Unavailable' : !sentimentData?.enabled ? 'Off' : undefined}
          open={openRowId === 'm-tone'}
          onToggle={next => {
            setBackfillOpen(false)
            setPreview(null)
            onToggleRow('m-tone', next)
          }}
          buttonRef={el => { buttonRefs.current['m-tone'] = el }}
        >
          <p>Rates each branded answer as favorable, mixed or unfavorable.</p>
          {sentimentData?.actions.configure ? (
            <p className="text-copy-14 text-secondary">{sentimentData.disclosure}</p>
          ) : null}
          {sentimentData && !sentimentData.ready ? (
            <p className="text-copy-14 text-secondary">
              {sentimentData.readinessReasons.join('; ') || 'An administrator must configure sentiment on this installation.'}
            </p>
          ) : null}

          {editable && sentimentData ? (
            <div className="flex flex-wrap items-center gap-3">
              {sentimentData.actions.configure ? (
                <button
                  type="button"
                  disabled={sentimentBusy}
                  onClick={() => toggleSentimentMutation.mutate(!sentimentData.enabled)}
                  className={OUTLINE_BTN_CLASS}
                >
                  {toggleSentimentMutation.isPending
                    ? 'Saving…'
                    : sentimentData.enabled
                      ? 'Turn off'
                      : 'Turn on'}
                </button>
              ) : null}
              {sentimentData.actions.backfill ? (
                <button
                  type="button"
                  disabled={sentimentBusy || !sentimentData.enabled || !sentimentData.ready}
                  onClick={() => {
                    setBackfillOpen(current => !current)
                    setPreview(null)
                  }}
                  className={OUTLINE_BTN_CLASS}
                >
                  Rate past checks
                </button>
              ) : null}
            </div>
          ) : null}

          {toggleSentimentMutation.isError ? (
            <p role="alert" className="text-copy-14 text-negative">
              {describeError(toggleSentimentMutation.error)}
            </p>
          ) : null}

          {editable && backfillOpen && sentimentData?.actions.backfill ? (
            <div className="grid gap-4 border-t border-(--line-row) pt-4">
              <Fields>
                <Field label="Saved check" htmlFor={`${fieldId}-backfill-run`}>
                  <select
                    id={`${fieldId}-backfill-run`}
                    disabled={sentimentBusy || runsQuery.isPending}
                    value={backfillRunId}
                    onChange={event => {
                      setBackfillRunId(event.target.value)
                      setPreview(null)
                      idempotencyKeyRef.current = null
                    }}
                  >
                    <option value="">{runsQuery.isPending ? 'Loading checks…' : 'Select a saved check'}</option>
                    {eligibleRuns.map(run => (
                      <option key={run.id} value={run.id}>
                        {run.finishedAt ? formatSweepDay(run.finishedAt) : run.id} · {run.status}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Query class" htmlFor={`${fieldId}-backfill-class`}>
                  <select
                    id={`${fieldId}-backfill-class`}
                    disabled={sentimentBusy}
                    value={backfillClass}
                    onChange={event => {
                      setBackfillClass(event.target.value as QueryClass)
                      setPreview(null)
                      idempotencyKeyRef.current = null
                    }}
                  >
                    <option value="branded">Branded</option>
                    <option value="non-brand">Non-brand</option>
                  </select>
                </Field>
              </Fields>

              <div>
                <button
                  type="button"
                  disabled={sentimentBusy || !backfillRunId || !sentimentData.enabled || !sentimentData.ready}
                  onClick={() => previewBackfillMutation.mutate()}
                  className={OUTLINE_BTN_CLASS}
                >
                  {previewBackfillMutation.isPending ? 'Checking answers…' : 'Review past check'}
                </button>
              </div>

              {previewBackfillMutation.isError ? (
                <p role="alert" className="text-copy-14 text-negative">
                  {describeError(previewBackfillMutation.error)}
                </p>
              ) : null}

              {preview ? (
                <div className="grid gap-3">
                  <p className="text-copy-14 text-primary">
                    {preview.eligibleAssessments} {preview.eligibleAssessments === 1 ? 'answer' : 'answers'} to rate
                    {preview.alreadyClassified > 0 ? ` (${preview.alreadyClassified} already rated)` : ''}
                    {preview.estimatedCostUsd != null ? ` · estimated cost \$${preview.estimatedCostUsd}` : ''}.
                  </p>
                  <Saves
                    primaryLabel={submitBackfillMutation.isPending ? 'Starting…' : 'Confirm'}
                    saving={submitBackfillMutation.isPending}
                    disabled={preview.eligibleAssessments === 0}
                    onSave={() => submitBackfillMutation.mutate()}
                    onCancel={() => {
                      setBackfillOpen(false)
                      setPreview(null)
                    }}
                    status={submitBackfillMutation.isError ? describeError(submitBackfillMutation.error) : undefined}
                    statusTone="negative"
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </SettingRow>
      ) : null}

      <SettingRow
        id="m-props"
        name="Properties"
        value={propertiesSummary.value}
        quiet={propertiesSummary.quiet}
        open={openRowId === 'm-props'}
        onToggle={next => onToggleRow('m-props', next)}
        buttonRef={el => { buttonRefs.current['m-props'] = el }}
      >
        <p>Measure several hotels, offices or parts of a site, each with its own queries.</p>
        {canWrite && !embed && !demo ? (
          <Saves
            cancel={false}
            primary={hasRouter ? (
              <Link
                to="/projects/$projectName/portfolio"
                params={{ projectName }}
                className={OUTLINE_BTN_CLASS}
              >
                {propertiesActionLabel}
              </Link>
            ) : (
              <a
                href={`/projects/${encodeURIComponent(projectName)}/portfolio`}
                className={OUTLINE_BTN_CLASS}
              >
                {propertiesActionLabel}
              </a>
            )}
          />
        ) : null}
      </SettingRow>
    </SettingSection>
  )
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

function pageBudgetForm(budget: number | null): PageBudgetForm {
  if (budget === null) return { choice: FULL_SITE_CHOICE, customText: '' }
  if (PAGE_BUDGET_PRESETS.some(preset => preset.value === budget)) return { choice: String(budget), customText: '' }
  return { choice: CUSTOM_CHOICE, customText: String(budget) }
}

function pageBudgetFromForm({ choice, customText }: PageBudgetForm): number | null | undefined {
  if (choice === FULL_SITE_CHOICE) return null
  if (choice !== CUSTOM_CHOICE) return Number(choice)
  const text = customText.trim()
  if (text === '') return undefined
  const parsed = siteAuditPageBudgetSchema.safeParse(Number(text))
  return parsed.success ? parsed.data : undefined
}

/**
 * Retained for existing callers (ProjectPage legacy view & tests) until ProjectPage switches to ProjectSettingsTabs.
 */
export function SiteHealthScanSettingsSection({
  project,
  onSave,
}: {
  project: Pick<ApiProject, 'siteAuditMaxPages'> & Partial<Pick<ApiProject, 'canonicalDomain' | 'ownedDomains' | 'siteAuditDomains'>>
  onSave: (settings: { siteAuditMaxPages: number | null; siteAuditDomains?: string[] }) => Promise<void>
}) {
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
  const [customTouched, setCustomTouched] = useState(false)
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
    if (saving || editing) return
    setSaved(storedBudget)
    setForm(pageBudgetForm(storedBudget))
  }, [storedBudget])

  useEffect(() => {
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
      await onSave({ siteAuditMaxPages: draft, ...(sitesChanged ? { siteAuditDomains: scannedSites } : {}) })
      setSaved(draft)
      setSavedSites(scannedSites)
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

  return (
    <section id="audit-scans" tabIndex={-1} className="project-engine-settings scroll-mt-24 focus-visible:outline-offset-4" aria-labelledby={headingId} aria-busy={saving}>
      <div className="section-head section-head-inline">
        <div className="flex items-center gap-1.5">
          <h2 id={headingId}>{SITE_HEALTH_SCAN_SETTINGS_COPY.heading}</h2>
          <InfoTooltip text={SITE_HEALTH_SCAN_SETTINGS_COPY.help} />
        </div>
      </div>
      {canEdit ? (
        <div className="grid min-w-0 items-start gap-4 [overflow-wrap:anywhere] @[38rem]/engine-settings:grid-cols-2">
          {siteChoices.main && siteChoices.owned.length === 0 && (
            <div className="grid min-w-0 gap-1">
              <p className="text-copy-14-strong text-primary">{SITE_HEALTH_SCAN_SETTINGS_COPY.sites}</p>
              <p className="font-mono text-copy-14 text-primary">{siteChoices.main}</p>
              <p className="text-copy-13 text-secondary">{SITE_HEALTH_SCAN_SETTINGS_COPY.addSites}</p>
            </div>
          )}
          {siteChoices.main && siteChoices.owned.length > 0 && (
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-2 text-copy-14-strong text-primary">{SITE_HEALTH_SCAN_SETTINGS_COPY.sites}</legend>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked disabled aria-describedby={mainSiteNoteId} className="size-4 shrink-0 rounded" />
                  <span className="font-mono text-copy-14 text-primary">{siteChoices.main}</span>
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
                    className="size-4 shrink-0 rounded"
                  />
                  <span className="font-mono text-copy-14 text-primary">{site}</span>
                </label>
              ))}
              <p className="text-copy-13 text-secondary">{SITE_HEALTH_SCAN_SETTINGS_COPY.addSites}</p>
            </fieldset>
          )}
          <div className="grid min-w-0 max-w-sm gap-1">
            <label htmlFor={selectId} className="text-copy-14-strong text-primary">{SITE_HEALTH_SCAN_SETTINGS_COPY.pageBudget}</label>
            <select
              id={selectId}
              value={form.choice}
              disabled={saving}
              onChange={event => choose(event.target.value)}
              className="h-10 w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary"
            >
              <option value={FULL_SITE_CHOICE}>{FULL_SITE_PAGE_BUDGET_LABEL}</option>
              {PAGE_BUDGET_PRESETS.map(preset => (
                <option key={preset.value} value={String(preset.value)}>{preset.label}</option>
              ))}
              <option value={CUSTOM_CHOICE}>{SITE_HEALTH_SCAN_SETTINGS_COPY.customOption}</option>
            </select>
            {form.choice === CUSTOM_CHOICE && (
              <>
                <label htmlFor={customId} className="mt-2 text-copy-14-strong text-primary">{SITE_HEALTH_SCAN_SETTINGS_COPY.customLabel}</label>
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
                  className="h-10 w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary"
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
              {SITE_HEALTH_SCAN_SETTINGS_COPY.sites}: <span className="text-primary">{[siteChoices.main, ...savedSites].join(', ')}</span>
            </p>
          )}
          <p className="text-copy-14 text-secondary">
            {SITE_HEALTH_SCAN_SETTINGS_COPY.pageBudget}: <span className="text-primary">{savedPageBudgetLabel(saved)}</span>
          </p>
        </div>
      )}
    </section>
  )
}

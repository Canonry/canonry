import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnswerMarkdown } from '../shared/AnswerMarkdown.js'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, Play, RefreshCw } from 'lucide-react'
import {
  answerCompletionLabel,
  answerCostBasisLabel,
  MAX_RESEARCH_BATCH_QUERIES,
  MAX_RESEARCH_BATCH_RUNS,
  ResearchQueryStatuses,
  ResearchRunStatuses,
  deduplicateResearchQueries,
  expandResearchTemplate,
  formatModelName,
  isOpenRouterRoute,
  openRouterRouteModel,
  researchTemplateBindings,
  type LocationContext,
  type ResearchRunQueryDto,
  type AnswerEvidence as AnswerEvidenceDto,
  type AnswerSource as AnswerSourceDto,
  type ResearchRunDetailDto,
  type ResearchRunStatus,
  type ResearchRunScope,
  type ResearchBatchDto,
  type ResearchBatchCreate,
  type ResearchTemplateSelection,
  type VisibilityReportScopeOption,
} from '@canonry/canonry-contracts'

import { heyClient, isEmbed, isPublicDemo, type ViewerResearchConfig } from '../../api.js'
import { catalogRouteFamilies, isAnswerServiceRouteFor, isRoutedConnection, RESEARCH_WORKFLOW } from '../../lib/provider-routes.js'
import {
  getApiV1ProjectsByNameOptions,
  getApiV1ProjectsByNameResearchRunsByRunIdOptions,
  getApiV1ProjectsByNameResearchRunsInfiniteOptions,
  getApiV1SettingsOptions,
  getApiV1ProjectsByNameMeasurementQueryTemplatesQueryKey,
  postApiV1ProjectsByNameResearchBatchesMutation,
  putApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateIdMutation,
} from '@canonry/canonry-api-client/react-query'
import { addToast } from '../../lib/toast-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { Fold } from '../shared/Fold.js'
import { SourceLink } from '../shared/SourceLink.js'
import { DataTableSearch, useClientTable } from '../shared/DataTableControls.js'
import { WriteButton } from '../shared/AccessControls.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import { useAccount } from '../../contexts/account-context.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { formatSweepInstant } from '../../lib/format-helpers.js'
import { cn } from '../../lib/utils.js'

const ACTIVE_RESEARCH_STATUSES = new Set<ResearchRunStatus>([
  ResearchRunStatuses.queued,
  ResearchRunStatuses.running,
])

/** Shared so assertions describe the shipped Research interface. */
export const RESEARCH_COPY = {
  queryPlaceholder: 'Write one research query per line',
  patternPlaceholder: 'best {market} apartments near transit',
  patternGuidance: 'Write one query pattern per line. For example, “best {market} apartments near transit”.',
  inheritedModel: 'Use AI Visibility model',
  runAction: 'Run queries',
  savedNote: 'Saved separately from tracked queries and AI Visibility metrics.',
  historyTitle: 'Research history',
  historyMore: 'Load older runs',
  historyLoading: 'Loading older runs…',
  historyMoreError: 'Could not load older research. Try again.',
  resultsTitle: 'Research results',
  filterResults: 'Search saved queries and answers',
  emptyHistory: 'No saved research.',
  resultsEmpty: 'Choose a saved run.',
  methodologySummary: 'How matching works',
  methodology: 'Brand-name matches use configured project names or domains in answer text. Project-domain citations use source links. Neither verifies property identity.',
  stalePreview: 'The plan or saved pattern changed after this preview. Your edits are preserved. Regenerate before starting research.',
  refreshPreview: 'Regenerate preview',
  templateProvenance: 'Query pattern details',
  brandedQuery: 'Branded',
  discoveryQuery: 'Discovery',
  unclassifiedQuery: 'Unclassified',
} as const

export type ResearchTemplateOption = { id: string; version: string; label: string; pattern: string; variables: readonly string[] }
export type ResearchScopeOption = ResearchRunScope & { expectedPlanRevision: number }

export type ResearchTrackingSource = { researchRunQueryId: string; scope?: ResearchRunScope | null }

function researchAccessAllowed(reported: boolean | undefined, canWrite: boolean, grantedViewer: boolean, historyError: boolean): boolean {
  if (historyError) return false
  return reported ?? (canWrite || grantedViewer)
}

export function ResearchQueriesSection({
  projectName,
  onReviewForTracking,
  scopeOptions,
  planRevision,
  selectedScope,
  scopePending,
  scopeError,
  onRetryScope,
  templates = [],
  viewerResearchConfig = null,
}: {
  projectName: string
  onReviewForTracking?: (source: ResearchTrackingSource) => void
  viewerResearchConfig?: ViewerResearchConfig | null
  scopeOptions?: VisibilityReportScopeOption[]
  planRevision?: number | null
  selectedScope?: ResearchScopeOption | null
  scopePending?: boolean
  scopeError?: boolean
  onRetryScope?: () => void
  templates?: readonly ResearchTemplateOption[]
}) {
  const queryClient = useQueryClient()
  const { account, canWrite } = useAccount()
  const isViewerResearch = account?.role === 'viewer' && viewerResearchConfig !== null
  const limitedAccess = !canWrite
  const publicDemo = isPublicDemo()
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [createdRuns, setCreatedRuns] = useState<ResearchRunDetailDto[]>([])
  const retryRequest = useRef<{ fingerprint: string; key: string } | null>(null)
  const submitInFlight = useRef(false)
  const [composerVersion, setComposerVersion] = useState(0)

  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: 60_000,
  })
  const settingsQuery = useQuery({
    ...getApiV1SettingsOptions({ client: heyClient }),
    enabled: !limitedAccess && !publicDemo,
    staleTime: 60_000,
  })
  const historyInput = { client: heyClient, path: { name: projectName }, query: { limit: 20 } }
  const runsQuery = useInfiniteQuery({
    ...getApiV1ProjectsByNameResearchRunsInfiniteOptions(historyInput),
    initialData: undefined,
    initialPageParam: historyInput,
    getNextPageParam: lastPage => lastPage.nextCursor
      ? { path: historyInput.path, query: { ...historyInput.query, cursor: lastPage.nextCursor } }
      : undefined,
    refetchInterval: query => query.state.data?.pages.some(page => page.runs.some(run => ACTIVE_RESEARCH_STATUSES.has(run.status))) ? 3000 : false,
  })
  // An older-page failure must leave loaded history and the selected answer usable.
  // Failed authoritative refreshes still close the Research admission UI.
  const historyError = runsQuery.isError && !runsQuery.isFetchNextPageError
  const historyPolicy = runsQuery.data?.pages.at(-1)
  const runs = historyError ? [] : [...new Map((runsQuery.data?.pages.flatMap(page => page.runs) ?? []).map(run => [run.id, run])).values()]
  const researchAllowed = researchAccessAllowed(historyPolicy?.access?.canRun, canWrite, isViewerResearch, historyError)
  const dailyRunLimit = historyPolicy?.access ? historyPolicy.access.dailyRunLimit : (isViewerResearch ? viewerResearchConfig.viewerDailyRunLimit : null)

  useEffect(() => {
    if (!selectedRunId && runs[0]) setSelectedRunId(runs[0].id)
  }, [runs, selectedRunId])

  const selectedRun = runs.find(run => run.id === selectedRunId) ?? null
  const detailQuery = useQuery({
    ...getApiV1ProjectsByNameResearchRunsByRunIdOptions({
      client: heyClient,
      path: { name: projectName, runId: selectedRunId ?? '' },
    }),
    enabled: !historyError && Boolean(selectedRunId),
    refetchInterval: selectedRun && ACTIVE_RESEARCH_STATUSES.has(selectedRun.status) ? 3000 : false,
  })
  const detail = historyError || detailQuery.isError ? null : detailQuery.data ?? null

  const locations = projectQuery.data?.locations ?? []
  const providerOptions = useMemo(() => {
    if (limitedAccess) {
      return (historyPolicy?.providers ?? [])
        .filter(item => item.name !== 'openrouter')
        .map(item => ({ ...item, catalog: item }))
    }
    const catalogEntries = settingsQuery.data?.providerCatalog ?? []
    const catalog = new Map(catalogEntries.map(item => [item.name, item]))
    const routeFamilies = catalogRouteFamilies(catalogEntries)
    const configured = new Map((settingsQuery.data?.providers ?? [])
      .filter(item => item.configured)
      .map(item => [item.name, item]))
    const direct = [...configured.values()]
      .filter(item => !isRoutedConnection(item.name, routeFamilies) && !isOpenRouterRoute(item.name) && catalog.get(item.name)?.mode === 'api')
      .map(item => ({ ...item, catalog: { ...catalog.get(item.name)!, defaultModel: item.model || catalog.get(item.name)!.defaultModel } }))
    // Each research profile of a connected answer service, offered for explicit choice only.
    const profiles = catalogEntries
      .filter(entry => isAnswerServiceRouteFor(entry, RESEARCH_WORKFLOW) && configured.has(entry.connection ?? entry.name))
      .map(entry => ({ name: entry.name, displayName: entry.displayName, configured: true, defaultModel: entry.defaultModel, kind: entry.kind, catalog: entry }))

    const openRouterCatalog = catalog.get('openrouter')
    const serverRoutes = new Map((historyPolicy?.providers ?? [])
      .filter(item => isOpenRouterRoute(item.name))
      .map(item => [item.name, item]))
    if (!configured.has('openrouter') && serverRoutes.size === 0) return [...direct, ...profiles]
    const routes = [...new Set([
      ...(projectQuery.data?.providers ?? []),
      ...serverRoutes.keys(),
    ])]
      .filter(isOpenRouterRoute)
      .flatMap(name => {
        const model = openRouterRouteModel(name)
        if (!model) return []
        const savedRoute = catalog.get(name)
        const serverRoute = serverRoutes.get(name)
        const routeCatalog = savedRoute ?? (openRouterCatalog ? {
          ...openRouterCatalog,
          name,
          displayName: providerDisplayName(name, [...catalogEntries, ...serverRoutes.values()]),
          modelConfigurable: false,
          defaultModel: model,
          knownModels: openRouterCatalog.knownModels.filter(candidate => candidate.id === model),
        } : serverRoute)
        return routeCatalog ? [{
          name,
          displayName: providerDisplayName(name, [...catalogEntries, ...serverRoutes.values()]),
          configured: true,
          defaultModel: model,
          catalog: routeCatalog,
        }] : []
      })
    return [...direct, ...routes, ...profiles]
  }, [historyPolicy?.providers, limitedAccess, projectQuery.data?.providers, settingsQuery.data])
  const noConfiguredApiProviders = !(limitedAccess ? runsQuery.isPending : settingsQuery.isPending) && providerOptions.length === 0
  const selectedProvider = providerOptions.find(item => item.name === provider) ?? null

  useEffect(() => {
    if (!provider && projectQuery.data && !projectQuery.isError && !settingsQuery.isError) {
      // The default never lands on an answer service; choosing one is always explicit.
      const defaults = providerOptions.filter(item => !('kind' in item) || item.kind !== 'answer-service')
      const preferred = projectQuery.data.providers.find(name => defaults.some(item => item.name === name))
      setProvider(preferred ?? defaults[0]?.name ?? '')
    }
  }, [provider, providerOptions, projectQuery.data, projectQuery.isError, settingsQuery.isError])

  const configurableModel = selectedProvider?.catalog.modelConfigurable ?? false
  const visibilityModel = limitedAccess
    ? selectedProvider?.catalog.defaultModel
    : (selectedProvider ? projectQuery.data?.providerModels[selectedProvider.name] : '') || selectedProvider?.catalog.defaultModel
  const resolvedModel = (configurableModel ? model.trim() : '') || visibilityModel
  const modelOptions = selectedProvider
    ? [...new Map([
        { id: selectedProvider.catalog.defaultModel, displayName: formatModelName(selectedProvider.catalog.defaultModel) },
        ...(model.trim() ? [{ id: model.trim(), displayName: formatModelName(model.trim()) }] : []),
        ...selectedProvider.catalog.knownModels,
      ].map(item => [item.id, item])).values()]
    : []
  const researchMutation = useMutation({
    ...postApiV1ProjectsByNameResearchBatchesMutation(),
    onSuccess: async (batch: ResearchBatchDto) => {
      retryRequest.current = null
      setComposerVersion(value => value + 1)
      setCreatedRuns(batch.runs)
      setSelectedRunId(batch.runs[0]?.id ?? null)
      await refreshResearch(queryClient)
      addToast({
        title: 'Research batch saved',
        detail: `${batch.runs.length} ${batch.runs.length === 1 ? 'run is' : 'runs are'} in research history. Nothing was added to tracked queries.`,
        tone: 'positive',
        dedupeKey: `research:start:${batch.runs.map(run => run.id).join(':')}`,
        dedupeMode: 'replace',
      })
    },
    onError: (error) => {
      addToast({
        title: 'Could not start research',
        detail: error instanceof Error ? error.message : 'Check the provider, model, and location, then try again.',
        tone: 'negative',
      })
    },
    onSettled: () => { submitInFlight.current = false },
  })

  return (
    <div className="grid min-w-0 grid-cols-1 gap-14">
      {publicDemo ? (
        <p className="text-copy-15 text-secondary">This public demo shows saved research results. Running research is unavailable.</p>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <ResearchBatchComposer
            key={`${projectName}:${composerVersion}`}
            projectName={projectName}
            canWrite={canWrite}
            researchAllowed={researchAllowed}
            limitedAccess={limitedAccess}
            isEmbed={isEmbed()}
            scopeOptions={scopeOptions ?? []}
            planRevision={planRevision ?? selectedScope?.planRevision ?? null}
            initialScope={selectedScope}
            scopePending={scopePending}
            scopeError={scopeError}
            onRetryScope={onRetryScope}
            templates={templates}
            locations={locations}
            defaultLocation={projectQuery.data?.defaultLocation ?? null}
            providerOptions={providerOptions}
            provider={provider}
            onProviderChange={(next) => { setProvider(next); setModel('') }}
            resolvedModel={resolvedModel}
            visibilityModel={visibilityModel}
            configurableModel={configurableModel}
            model={model}
            onModelChange={setModel}
            modelOptions={modelOptions}
            settingsReady={limitedAccess ? !runsQuery.isPending && !historyError : !settingsQuery.isPending && !settingsQuery.isError && !settingsQuery.isFetching}
            projectReady={!projectQuery.isPending && !projectQuery.isError && !projectQuery.isFetching}
            isPending={researchMutation.isPending}
            errorMessage={researchMutation.isError ? 'The request could not be confirmed.' : undefined}
            onSubmit={(body, fingerprint) => {
              if (!researchAllowed || isEmbed() || submitInFlight.current) return
              if (retryRequest.current?.fingerprint !== fingerprint) retryRequest.current = { fingerprint, key: crypto.randomUUID() }
              submitInFlight.current = true
              researchMutation.mutate({ client: heyClient, path: { name: projectName }, body: { ...body, idempotencyKey: retryRequest.current.key } })
            }}
          />
          {dailyRunLimit !== null && <p className="text-copy-14 text-secondary">Up to {dailyRunLimit} destination runs per project per day.</p>}
          {!limitedAccess && settingsQuery.isError ? <LoadFailure retryLabel="Retry providers" onRetry={() => { void settingsQuery.refetch() }}>Could not load API providers.</LoadFailure> : null}
          {projectQuery.isError ? <LoadFailure retryLabel="Retry locations" onRetry={() => { void projectQuery.refetch() }}>Could not load project locations.</LoadFailure> : null}
          {!(limitedAccess ? historyError : settingsQuery.isError) && noConfiguredApiProviders && (
            <p className="flex max-w-[664px] items-start gap-2 text-copy-14 text-primary">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden="true" />
              <span>{limitedAccess ? 'No research engines are available. Ask your Canonry team to configure one.' : 'Configure an API provider in Settings before starting research. Browser engines are not available for this workflow.'}</span>
            </p>
          )}
          {createdRuns.length > 0 && <p role="status" className="text-copy-14 text-secondary">Saved runs: {createdRuns.map((run, index) => <span key={run.id}>{index > 0 ? ', ' : ''}<a href={`#research-run-${run.id}`} className={LINK_CLASS} onClick={() => setSelectedRunId(run.id)}>{run.scope?.label ?? 'Whole site'}{run.location ? `, ${run.location.label}` : ', No location'}</a></span>)}</p>}
        </div>
      )}

      <section aria-labelledby="research-history-heading" className="min-w-0">
        <div className="mb-3 flex min-h-10 flex-wrap items-center gap-3">
          <h3 id="research-history-heading" className="text-heading-18 text-primary">{RESEARCH_COPY.historyTitle}</h3>
          {runsQuery.isFetching && <span className="text-copy-14 text-secondary">Loading</span>}
        </div>
        {historyError ? <LoadFailure retryLabel="Retry history" onRetry={() => { void runsQuery.refetch() }}>Could not load research history.</LoadFailure>
          : runsQuery.isPending ? <p role="status" className="text-copy-15 text-secondary">Loading research history…</p>
            : runs.length === 0 ? <p className="border-t border-(--line-control) py-10 text-copy-15 text-secondary">{RESEARCH_COPY.emptyHistory}</p> : (
              // The negative margin lets the chosen row's fill reach past its text, which stays on the page's edge.
              <div className="stack-table -mx-3 overflow-x-auto">
                <table className="w-full table-fixed border-collapse [overflow-wrap:anywhere]">
                  <thead>
                    <tr className={HEAD_ROW}>
                      <th scope="col" className={`w-[190px] pl-3 ${HEAD_CELL}`}>Run</th>
                      <th scope="col" className={HEAD_CELL}>Model</th>
                      <th scope="col" className={HEAD_CELL}>Destination</th>
                      <th scope="col" className={HEAD_CELL}>Location</th>
                      <th scope="col" className={`w-[100px] ${HEAD_CELL}`}>Progress</th>
                      <th scope="col" className="h-11 w-[160px] pr-3 font-normal">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map(run => {
                      const selected = selectedRunId === run.id
                      const runModel = run.requestedModel ?? run.resolvedModel
                      return (
                        // Stacked on a phone, the row itself carries the padding its cells drop.
                        <tr key={run.id} className={cn('group h-15 cursor-pointer border-b border-(--line-row) px-3! text-copy-15 text-primary', selected && 'bg-(--picked)')}
                          onClick={event => { if (!(event.target as HTMLElement).closest('button')) setSelectedRunId(run.id) }}>
                          <td className="py-2 pl-3 pr-4"><button type="button" aria-pressed={selected} className={ROW_BUTTON} onClick={() => setSelectedRunId(run.id)}>{formatResearchDate(run.createdAt)}</button></td>
                          <td data-label="Model" className="py-2 pr-4"><span className="block" title={run.provider}>{providerDisplayName(run.provider, settingsQuery.data?.providerCatalog)}</span>{runModel !== openRouterRouteModel(run.provider) && <span className="block text-copy-14 text-secondary" title={runModel}>{formatModelName(runModel)}</span>}</td>
                          <td data-label="Destination" className="py-2 pr-4 text-secondary">{run.scope?.label ?? 'Whole site'}</td>
                          <td data-label="Location" className="py-2 pr-4 text-secondary">{run.location?.label ?? 'No location'}</td>
                          <td data-label="Progress" className="py-2 pr-4 tabular-nums text-secondary">{run.completedQueries + run.failedQueries}/{run.totalQueries}</td>
                          <td data-label="Status" className="py-2 pr-3"><ToneBadge tone={toneForResearchRun(run.status)}>{statusLabel(run.status)}</ToneBadge></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
        {runsQuery.isFetchNextPageError && <p role="alert" className="mt-3 text-copy-14 text-negative">{RESEARCH_COPY.historyMoreError}</p>}
        {runsQuery.hasNextPage && <button type="button" className={cn('mt-5 disabled:opacity-50', LINK_CLASS)} disabled={runsQuery.isFetching} onClick={() => { void runsQuery.fetchNextPage() }}>{runsQuery.isFetchingNextPage ? RESEARCH_COPY.historyLoading : RESEARCH_COPY.historyMore}</button>}
      </section>

      {!historyError && detailQuery.isError ? <LoadFailure retryLabel="Retry results" onRetry={() => { void detailQuery.refetch() }}>Could not load saved research results.</LoadFailure>
        : !historyError && (detail || selectedRunId) ? <ResearchRunDetail key={selectedRunId} detail={detail} engineLabel={detail ? providerDisplayName(detail.provider, settingsQuery.data?.providerCatalog) : undefined} isLoading={detailQuery.isFetching} onReviewForTracking={publicDemo ? undefined : onReviewForTracking} /> : null}
    </div>
  )
}

function LoadFailure({ children, retryLabel, onRetry }: { children: ReactNode; retryLabel: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <p className="text-copy-15 text-negative">{children}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>{retryLabel}</Button>
    </div>
  )
}

type ResearchMode = 'once' | 'markets' | 'properties' | 'locations'
type PreviewRow = { id: string; query: string; scope: ResearchRunScope | null; location: LocationContext | null; template?: ResearchTemplateSelection }
type ResearchDestination = VisibilityReportScopeOption & { kind: 'market' | 'property' }
type ComposerProps = {
  projectName: string
  canWrite: boolean
  researchAllowed: boolean
  limitedAccess: boolean
  isEmbed: boolean
  scopeOptions: readonly VisibilityReportScopeOption[]
  planRevision: number | null
  initialScope?: ResearchScopeOption | null
  scopePending?: boolean
  scopeError?: boolean
  onRetryScope?: () => void
  templates: readonly ResearchTemplateOption[]
  locations: readonly LocationContext[]
  defaultLocation: string | null
  providerOptions: readonly { name: string; displayName?: string; catalog: { modelConfigurable: boolean; defaultModel: string; knownModels: readonly { id: string; displayName: string }[] } }[]
  provider: string
  onProviderChange: (provider: string) => void
  resolvedModel: string | undefined
  visibilityModel: string | undefined
  configurableModel: boolean
  model: string
  onModelChange: (model: string) => void
  modelOptions: readonly { id: string; displayName: string }[]
  settingsReady: boolean
  projectReady: boolean
  isPending: boolean
  errorMessage?: string
  onSubmit: (body: Omit<ResearchBatchCreate, 'idempotencyKey'>, fingerprint: string) => void
}
const FOCUS_RING = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'
const LINK_CLASS = `rounded-sm text-copy-14 font-medium text-link underline-offset-4 hover:underline ${FOCUS_RING}`
const CONTROL_CLASS = 'mt-1.5 block w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary placeholder:text-secondary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you) disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11'
const INPUT_CLASS = `h-10 ${CONTROL_CLASS}`
const TEXTAREA_CLASS = `resize-y py-2 ${CONTROL_CLASS}`
const LABEL_CLASS = 'text-copy-15-strong text-primary'
const HEAD_ROW = 'border-b border-(--line-control) text-left text-copy-14 text-secondary'
const HEAD_CELL = 'h-11 pr-4 font-normal'
const ROW_BUTTON = `rounded-sm text-left font-medium text-primary underline-offset-4 decoration-(--ds-gray-900) group-hover:underline ${FOCUS_RING}`
const ACTION_CLASS = 'h-10 rounded-lg px-4 text-copy-15-strong'
const NO_LOCATION = '__none__'

function canRunResearch(input: {
  allowed: boolean
  embedded: boolean
  pending: boolean
  settingsReady: boolean
  projectReady: boolean
  engineSelected: boolean
  setupErrors: number
  rowErrors: number
  repeat: boolean
  hasPreview: boolean
}): boolean {
  if (!input.allowed || input.embedded || input.pending) return false
  if (!input.settingsReady || !input.projectReady || !input.engineSelected) return false
  return input.setupErrors === 0 && input.rowErrors === 0 && (!input.repeat || input.hasPreview)
}

function ResearchBatchComposer(props: ComposerProps) {
  const { projectName, locations, provider, resolvedModel, planRevision } = props
  const providerCatalog = props.providerOptions.map(item => ({ ...item, knownModels: item.catalog.knownModels }))
  const pinnedModel = openRouterRouteModel(provider)
  const engineSummary = [
    provider ? providerDisplayName(provider, providerCatalog) : 'Choose an engine',
    resolvedModel && resolvedModel !== pinnedModel ? formatModelName(resolvedModel) : !resolvedModel ? 'Choose a model' : null,
  ].filter(Boolean).join(' · ')
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<ResearchMode>('once')
  const [queryText, setQueryText] = useState('')
  const [pattern, setPattern] = useState('')
  const [scopeKey, setScopeKey] = useState(props.initialScope ? `${props.initialScope.kind}:${props.initialScope.key}` : 'project')
  const [directLocation, setDirectLocation] = useState<string | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [destinationLocations, setDestinationLocations] = useState<Record<string, string>>({})
  const [selectedTemplate, setSelectedTemplate] = useState<ResearchTemplateOption | null>(null)
  const [localTemplates, setLocalTemplates] = useState<ResearchTemplateOption[]>([])
  const [preview, setPreview] = useState<{ signature: string; rows: PreviewRow[] } | null>(null)
  const [showErrors, setShowErrors] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveError, setSaveError] = useState('')
  const saveReceipt = useRef<{ fingerprint: string; id: string } | null>(null)
  const saveInFlight = useRef(false)
  const patternRef = useRef<HTMLTextAreaElement>(null)
  const initialScopeIdentity = props.initialScope ? `${props.initialScope.kind}:${props.initialScope.key}` : 'project'
  useEffect(() => { setScopeKey(initialScopeIdentity); setSelectedTemplate(null) }, [initialScopeIdentity])

  const allDestinations = props.scopeOptions.filter((option): option is ResearchDestination => option.kind === 'market' || option.kind === 'property')
  const destinationKind = mode === 'markets' ? 'market' : 'property'
  const destinations = allDestinations.filter(option => option.kind === destinationKind)
  const scopeFor = (option: ResearchDestination): ResearchRunScope => ({ kind: option.kind, key: option.id, label: option.label, planRevision: planRevision ?? props.initialScope?.planRevision ?? 0 })
  const locationFor = (label: string): LocationContext | null | undefined => label === NO_LOCATION ? null : locations.find(location => location.label === label)
  const directLocationLabel = directLocation ?? props.defaultLocation ?? NO_LOCATION
  const directScopeOption = allDestinations.find(option => `${option.kind}:${option.id}` === scopeKey)
  const directScope = directScopeOption ? scopeFor(directScopeOption) : null
  const contexts = mode === 'once'
    ? [{ scope: directScope, location: locationFor(directLocationLabel) }]
    : mode === 'locations'
      ? selectedKeys.map(label => ({ scope: null, location: locationFor(label) }))
      : selectedKeys.map(key => destinations.find(option => `${option.kind}:${option.id}` === key)).map(option => option
        ? { scope: scopeFor(option), location: locationFor(destinationLocations[`${option.kind}:${option.id}`] ?? NO_LOCATION) }
        : null)
  const templates = [...new Map([...localTemplates, ...props.templates].map(template => [template.id, template])).values()]
  const currentTemplate = selectedTemplate ? templates.find(template => template.id === selectedTemplate.id) : null
  const templateStale = selectedTemplate !== null && currentTemplate?.version !== selectedTemplate.version
  const source = mode === 'once' ? queryText : pattern
  const sourceLines = source.split(/\r?\n/).filter(line => line.trim())
  const directQueries = deduplicateResearchQueries(sourceLines)
  const patternVariables = [...new Set([...pattern.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]!))]
  const patternSyntaxError = /[{}]/.test(pattern.replace(/\{(?:market|submarket|property|propertyBrand|location)\}/g, ''))
  const setupErrors: string[] = []
  if (!sourceLines.length) setupErrors.push(mode === 'once' ? 'Enter at least one query.' : 'Enter at least one query pattern.')
  if (sourceLines.some(line => line.length > 4000)) setupErrors.push('Keep each query under 4,001 characters.')
  if (mode !== 'once' && patternSyntaxError) setupErrors.push('Use the name buttons to insert a supported variable. Remove unknown or incomplete braces.')
  if (!contexts.length) setupErrors.push(mode === 'locations' ? 'Select at least one location.' : 'Select at least one destination.')
  if (contexts.some(context => !context || context.location === undefined)) setupErrors.push('A selected destination or location is no longer available. Update your selection.')
  const requiresScope = (mode === 'once' && scopeKey !== 'project') || mode === 'markets' || mode === 'properties'
  if (requiresScope && (props.scopePending || props.scopeError || !planRevision || contexts.some(context => !context?.scope))) setupErrors.push('Load the current published markets and properties before running scoped research.')
  const total = (mode === 'once' ? directQueries.length : sourceLines.length) * contexts.length
  if (contexts.length > MAX_RESEARCH_BATCH_RUNS) setupErrors.push(`Select at most ${MAX_RESEARCH_BATCH_RUNS} destinations.`)
  if (total > MAX_RESEARCH_BATCH_QUERIES) setupErrors.push(`${total} queries selected. Reduce the selection to ${MAX_RESEARCH_BATCH_QUERIES} or fewer.`)
  if (templateStale) setupErrors.push('This saved pattern changed. Select its current version from Saved patterns.')
  if (mode !== 'once' && !patternSyntaxError) {
    for (const context of contexts) {
      if (!context || context.location === undefined) continue
      try { expandResearchTemplate(selectedTemplate ?? { pattern, variables: patternVariables }, context.scope, context.location) }
      catch { setupErrors.push(`Choose a location for {location}, or use only variables available for ${mode === 'markets' ? 'markets' : mode === 'properties' ? 'properties' : 'locations'}.`); break }
    }
  }
  const signature = JSON.stringify({ mode, source, contexts, provider, resolvedModel, template: selectedTemplate, ...(requiresScope ? { planRevision } : {}) })
  const previewStale = preview !== null && preview.signature !== signature
  const rows = mode === 'once'
    ? directQueries.map((query, index): PreviewRow => ({ id: String(index), query, scope: directScope, location: contexts[0]?.location ?? null }))
    : preview?.rows ?? []
  const groups = groupPreviewRows(rows)
  const rowErrors: string[] = []
  if (mode !== 'once' && preview) {
    if (previewStale) rowErrors.push('Setup changed. Your edited queries are preserved. Regenerate the preview to use the new setup.')
    if (rows.some(row => !row.query.trim() || row.query.length > 4000 || /\{(?:market|submarket|property|propertyBrand|location)\}/.test(row.query))) rowErrors.push('Every preview row needs a complete query of 1 to 4,000 characters, with no unresolved variables.')
    if (rows.some(row => row.location && !locations.some(location => JSON.stringify(location) === JSON.stringify(row.location)))) rowErrors.push('A preview location changed. Regenerate the preview.')
    if (groups.some(group => deduplicateResearchQueries(group.queries).length !== group.queries.length)) rowErrors.push('Remove duplicate queries within each destination and location.')
    if (groups.length > MAX_RESEARCH_BATCH_RUNS) rowErrors.push(`The preview exceeds ${MAX_RESEARCH_BATCH_RUNS} runs.`)
  }
  const canRun = canRunResearch({
    allowed: props.researchAllowed,
    embedded: props.isEmbed,
    pending: props.isPending,
    settingsReady: props.settingsReady,
    projectReady: props.projectReady,
    engineSelected: Boolean(provider && resolvedModel),
    setupErrors: setupErrors.length,
    rowErrors: rowErrors.length,
    repeat: mode !== 'once',
    hasPreview: preview !== null,
  })
  const buildRequest = (): Omit<ResearchBatchCreate, 'idempotencyKey'> => ({ runs: groups.map(group => ({
    queries: group.queries, provider, model: resolvedModel!, location: group.location,
    ...(group.scope ? { scope: { kind: group.scope.kind, key: group.scope.key, expectedPlanRevision: group.scope.planRevision } } : {}),
    ...(group.template ? { template: group.template } : {}),
  })) })
  const createPreview = () => {
    setShowErrors(true)
    if (setupErrors.length) return
    const nextRows = contexts.flatMap((context, contextIndex) => sourceLines.map((line, lineIndex): PreviewRow => ({
      id: `${contextIndex}:${lineIndex}`, scope: context!.scope, location: context!.location!,
      ...(selectedTemplate ? { template: { templateId: selectedTemplate.id, templateVersion: selectedTemplate.version, bindingLocation: context!.location! } } : {}),
      query: expandResearchTemplate({ pattern: line, variables: [...new Set([...line.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]!))] }, context!.scope, context!.location).output,
    })))
    setPreview({ signature, rows: nextRows })
  }
  const changeMode = (next: ResearchMode) => { setMode(next); setSelectedKeys([]); setSelectedTemplate(null); setSearch(''); setShowErrors(false) }
  const chooseTemplate = (template: ResearchTemplateOption) => {
    setSaveError('')
    if (mode === 'once') {
      try { setQueryText(expandResearchTemplate(template, directScope, locationFor(directLocationLabel)).output) }
      catch { setSaveError('Select a matching market, property, or location before using this pattern.'); return }
    } else setPattern(template.pattern)
    setSelectedTemplate(template)
  }
  const insertToken = (token: string) => {
    const editor = patternRef.current
    const start = editor?.selectionStart ?? pattern.length
    const end = editor?.selectionEnd ?? start
    setPattern(`${pattern.slice(0, start)}{${token}}${pattern.slice(end)}`)
    setSelectedTemplate(null)
    requestAnimationFrame(() => { editor?.focus(); editor?.setSelectionRange(start + token.length + 2, start + token.length + 2) })
  }
  const saveMutation = useMutation({
    ...putApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateIdMutation(),
    onSuccess: async saved => {
      const template = { id: saved.id, version: saved.updatedAt, label: saved.name, pattern: saved.pattern, variables: saved.variables }
      setLocalTemplates(current => [...current.filter(item => item.id !== saved.id), template])
      setSelectedTemplate(template)
      setSaveOpen(false); setSaveName(''); setSaveError(''); saveReceipt.current = null
      await queryClient.invalidateQueries({ queryKey: getApiV1ProjectsByNameMeasurementQueryTemplatesQueryKey({ client: heyClient, path: { name: projectName } }) })
      addToast({ title: 'Pattern saved', detail: 'Available in Saved patterns. Tracking was not changed.', tone: 'positive' })
    },
    onError: () => setSaveError('Could not save the pattern. Your text is preserved. Retry to save the same pattern.'),
    onSettled: () => { saveInFlight.current = false },
  })
  const savePattern = () => {
    if (!props.canWrite || props.isEmbed || saveInFlight.current) return
    const savedSource = mode === 'once' ? queryText : pattern
    const variables = mode === 'once' ? [] : patternVariables
    if (!saveName.trim() || !savedSource.trim() || savedSource.length > 4000 || (mode !== 'once' && patternSyntaxError)) {
      setSaveError('Enter a name and a valid pattern of 1 to 4,000 characters.'); return
    }
    const body = { name: saveName.trim(), pattern: savedSource, variables }
    const fingerprint = JSON.stringify(body)
    if (saveReceipt.current?.fingerprint !== fingerprint) saveReceipt.current = { fingerprint, id: crypto.randomUUID() }
    saveInFlight.current = true
    saveMutation.mutate({ client: heyClient, path: { name: projectName, templateId: saveReceipt.current.id }, body })
  }
  const visibleErrors = [...new Set([...(showErrors || source.trim() ? setupErrors : []), ...rowErrors])]
  const selectableTemplates = templates.filter(template => {
    const available = mode === 'once' ? researchTemplateBindings(directScope, locationFor(directLocationLabel))
      : researchTemplateBindings(mode === 'markets' ? { kind: 'market', label: 'Market' } : mode === 'properties' ? { kind: 'property', label: 'Property' } : null, { label: 'Location' })
    return template.variables.every(variable => available[variable] !== undefined)
  })

  return <section aria-labelledby="research-composer-heading" className="min-w-0">
    <h3 id="research-composer-heading" className="text-heading-18 text-primary">Test queries</h3>
    <p className="mt-1 max-w-[664px] text-copy-15 text-secondary">See how an answer engine responds. Results are saved separately from tracked queries and AI Visibility metrics.</p>
    <fieldset aria-label="Research setup" className="mt-6 grid min-w-0 max-w-[664px] grid-cols-1 gap-6" disabled={props.isPending || saveMutation.isPending}>
      <label className="block"><span className="text-copy-15-strong text-primary">Run mode</span>
        <select className={INPUT_CLASS} value={mode} disabled={props.isPending} onChange={event => changeMode(event.target.value as ResearchMode)}>
          <option value="once">Run once</option>
          <option value="markets" disabled={!allDestinations.some(item => item.kind === 'market')}>Repeat across markets</option>
          <option value="properties" disabled={!allDestinations.some(item => item.kind === 'property')}>Repeat across properties</option>
          <option value="locations" disabled={!locations.length}>Repeat across locations</option>
        </select>
      </label>
      {mode === 'once' && <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
        {(allDestinations.length > 0 || scopeKey !== 'project') && <label className="block"><span className="text-copy-15-strong text-primary">Save results under</span>
          <select className={INPUT_CLASS} value={scopeKey} onChange={event => { setScopeKey(event.target.value); setSelectedTemplate(null) }}>
            <option value="project">Whole site</option>
            {scopeKey !== 'project' && !directScopeOption && <option value={scopeKey} disabled>Selected destination unavailable</option>}
            {allDestinations.map(option => <option key={`${option.kind}:${option.id}`} value={`${option.kind}:${option.id}`}>{option.label} ({option.kind})</option>)}
          </select>
        </label>}
        <LocationSelect label="Answer engine location" value={directLocationLabel} locations={locations} onChange={value => { setDirectLocation(value); setSelectedTemplate(null) }} />
      </div>}
      {mode !== 'once' && <fieldset className="space-y-3">
        <legend className="text-copy-15-strong text-primary">{mode === 'locations' ? 'Select locations' : `Select ${mode}`}</legend>
        <p className="text-copy-14 text-secondary">Choose each destination explicitly. Each selected destination gets its own saved research run.</p>
        <input type="search" aria-label="Search destinations" className={INPUT_CLASS} placeholder={`Search ${mode}`} value={search} onChange={event => setSearch(event.target.value)} />
        <div className="max-h-72 overflow-y-auto border-t border-(--line-control)">
          {(mode === 'locations' ? locations.map(location => ({ key: location.label, label: location.label })) : destinations.map(option => ({ key: `${option.kind}:${option.id}`, label: option.label })))
            .filter(option => option.label.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(option => {
              const checked = selectedKeys.includes(option.key)
              return <div key={option.key} className="grid items-center gap-2 border-b border-(--line-row) py-2 sm:grid-cols-[minmax(0,1fr)_16rem]">
                <label className="flex min-h-11 items-center gap-3 text-copy-15 text-primary"><input type="checkbox" className="size-4 shrink-0 accent-(--you)" checked={checked} onChange={() => setSelectedKeys(current => checked ? current.filter(key => key !== option.key) : [...current, option.key])} />{option.label}</label>
                {checked && mode !== 'locations' && <LocationSelect label={`Answer engine location for ${option.label}`} value={destinationLocations[option.key] ?? NO_LOCATION} locations={locations} onChange={value => setDestinationLocations(current => ({ ...current, [option.key]: value }))} />}
              </div>
            })}
        </div>
        <p className="text-copy-14 text-secondary">{selectedKeys.length} selected. A market or property name changes query text, not the answer engine's location.</p>
      </fieldset>}
      {props.scopeError && <p className="text-copy-14 text-caution">Markets and properties could not load. Whole-site and location research remain available. <Button variant="outline" size="sm" onClick={props.onRetryScope}>Retry destinations</Button></p>}
      <div>
        <label className="block" htmlFor="research-query-editor"><span className="text-copy-15-strong text-primary">{mode === 'once' ? 'Queries' : 'Query pattern'}</span></label>
        <p id="research-query-guidance" className="mt-1 text-copy-14 text-secondary">{mode === 'once' ? 'Enter one query per line. The answer engine receives exactly this text.' : `Use {${mode === 'markets' ? 'market' : mode === 'properties' ? 'property' : 'location'}} where each name belongs. Preview the resolved queries before running.`}</p>
        <textarea id="research-query-editor" ref={patternRef} className={`min-h-32 ${TEXTAREA_CLASS}`} aria-describedby="research-query-guidance research-query-count" value={source} placeholder={mode === 'once' ? RESEARCH_COPY.queryPlaceholder : mode === 'markets' ? 'Best apartments in {market}' : mode === 'properties' ? 'What amenities does {property} offer?' : 'Best apartments in {location}'} onChange={event => {
          if (mode === 'once') setQueryText(event.target.value)
          else { setPattern(event.target.value); setSelectedTemplate(null) }
        }} />
        {mode !== 'once' && <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => insertToken(mode === 'markets' ? 'market' : mode === 'properties' ? 'property' : 'location')}>Insert {mode === 'markets' ? 'market' : mode === 'properties' ? 'property' : 'location'} name</Button>
          <span className="self-center text-copy-14 text-secondary">One pattern per line</span>
        </div>}
        <p id="research-query-count" className="mt-2 text-copy-14 text-secondary">{total} / {MAX_RESEARCH_BATCH_QUERIES} queries{mode === 'once' ? '' : ` across ${contexts.length} destinations`}</p>
      </div>
      {mode !== 'once' && <Fold strong className="border-t border-(--line-row) pt-4" summary={<>Saved patterns <span className="text-copy-14 text-secondary">(optional)</span></>}>
        <div className="space-y-3"><p className="text-copy-14 text-secondary">Reusable starting text, not active measurement templates. Saving a pattern does not run or track queries.</p>
          {!selectableTemplates.length ? <p className="text-copy-14 text-secondary">No saved patterns for this selection.</p> : <div className="flex flex-wrap gap-2">{selectableTemplates.map(template => <Button size="sm" variant="outline" key={template.id} onClick={() => chooseTemplate(template)}>{template.label}</Button>)}</div>}
          {selectedTemplate && <p className="text-copy-14 text-secondary">Using: {selectedTemplate.label}</p>}
          {props.canWrite && !props.isEmbed && <><Button size="sm" variant="outline" onClick={() => setSaveOpen(!saveOpen)}>{saveOpen ? 'Cancel save' : 'Save as a pattern'}</Button>
            {saveOpen && <div className="flex flex-wrap items-end gap-3"><label className={`min-w-48 flex-1 ${LABEL_CLASS}`}>Pattern name<input className={INPUT_CLASS} value={saveName} maxLength={120} onChange={event => setSaveName(event.target.value)} /></label><Button className={ACTION_CLASS} disabled={saveMutation.isPending || !saveName.trim() || !source.trim()} onClick={savePattern}>{saveMutation.isPending ? 'Saving…' : 'Save pattern'}</Button></div>}
          </>}
          {saveError && <p role="alert" className="text-copy-14 text-negative">{saveError}</p>}
        </div>
      </Fold>}
      <div className={cn('grid gap-x-6 gap-y-5', !pinnedModel && 'sm:grid-cols-2')}>
        <label className="block text-copy-15-strong text-primary">Answer engine<select className={INPUT_CLASS} value={provider} onChange={event => props.onProviderChange(event.target.value)}><option value="" disabled>Choose an answer engine</option>{props.providerOptions.map(item => <option key={item.name} value={item.name}>{providerDisplayName(item.name, providerCatalog)}</option>)}</select></label>
        {!pinnedModel && <label className="block text-copy-15-strong text-primary">Model
          {props.limitedAccess ? <select className={INPUT_CLASS} value={props.model} disabled={!provider || !props.configurableModel} onChange={event => props.onModelChange(event.target.value)}><option value="">Use AI Visibility model{props.visibilityModel ? ` · ${formatModelName(props.visibilityModel)}` : ''}</option>{props.modelOptions.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}</select>
            : <><input aria-label="Model" className={INPUT_CLASS} list="research-known-models" placeholder={resolvedModel ?? 'Choose an answer engine'} value={props.model} disabled={!provider || !props.configurableModel} onChange={event => props.onModelChange(event.target.value)} /><datalist id="research-known-models">{props.modelOptions.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}</datalist></>}
        </label>}
      </div>
      {visibleErrors.length > 0 && <InlineErrors errors={visibleErrors} />}
      {mode !== 'once' && <div className="space-y-4 border-t border-(--line-row) pt-5">
        <Button variant="outline" className={ACTION_CLASS} disabled={props.isPending || !props.projectReady} onClick={createPreview}><RefreshCw size={14} />{preview ? RESEARCH_COPY.refreshPreview : 'Preview queries'}</Button>
        {preview && <><h4 className={LABEL_CLASS}>Queries to run</h4><p className="text-copy-14 text-secondary">{rows.length} query executions in {groups.length} saved runs · {engineSummary}. Edit any query or location below.</p>
          <ConcretePreview rows={rows} locations={locations} onChange={(id, changes) => setPreview(current => current ? { ...current, rows: current.rows.map(row => row.id === id ? { ...row, ...changes } : row) } : current)} />
        </>}
      </div>}
      {props.errorMessage && <p role="alert" className="text-copy-14 text-negative">{props.errorMessage} Your entries are preserved. Retry unchanged entries to avoid duplicate work.</p>}
      <div className="flex flex-wrap items-center gap-3 border-t border-(--line-row) pt-5">
        {!props.isEmbed && <Button className={ACTION_CLASS} disabled={!canRun} onClick={() => { if (canRun) { const request = buildRequest(); props.onSubmit(request, JSON.stringify({ projectName, ...request })) } }}><Play size={14} />{props.isPending ? 'Starting…' : RESEARCH_COPY.runAction}</Button>}
        <p className="text-copy-14 text-secondary">{mode === 'once' ? `${directQueries.length} queries` : `${rows.length} reviewed queries`} · {engineSummary}</p>
      </div>
    </fieldset>
  </section>
}

function LocationSelect({ label, value, locations, onChange }: { label: string; value: string; locations: readonly LocationContext[]; onChange: (value: string) => void }) {
  return <label className="block"><span className={LABEL_CLASS}>{label}</span><select className={INPUT_CLASS} value={value} onChange={event => onChange(event.target.value)}><option value={NO_LOCATION}>No location context</option>{locations.map(location => <option key={location.label} value={location.label}>{location.label}</option>)}</select></label>
}
function ConcretePreview({ rows, locations, onChange }: { rows: readonly PreviewRow[]; locations: readonly LocationContext[]; onChange: (id: string, changes: Partial<Pick<PreviewRow, 'query' | 'location'>>) => void }) {
  return <ol className="divide-y divide-(--line-row) border-y border-(--line-row)">{rows.map((row, index) => <li key={row.id} className="grid gap-3 py-4 md:grid-cols-[10rem_minmax(0,1fr)_15rem]">
    <div className="text-copy-14"><span className="block text-secondary">Query {index + 1}</span><span className="font-medium text-primary">{row.scope?.label ?? row.location?.label ?? 'Whole site'}</span>{row.scope && <span className="block text-secondary">{row.scope.kind}</span>}</div>
    <label className={`block ${LABEL_CLASS}`}>Query<textarea className={`min-h-20 ${TEXTAREA_CLASS}`} aria-label={`Query ${index + 1} for ${row.scope?.label ?? row.location?.label ?? 'Whole site'}`} value={row.query} onChange={event => onChange(row.id, { query: event.target.value })} /></label>
    <LocationSelect label={`Location for query ${index + 1}`} value={row.location?.label ?? NO_LOCATION} locations={locations} onChange={value => onChange(row.id, { location: locations.find(location => location.label === value) ?? null })} />
  </li>)}</ol>
}
function InlineErrors({ errors }: { errors: readonly string[] }) {
  return <div role="alert" className="text-copy-14 text-negative"><ul className="list-disc space-y-1 pl-5">{errors.map(error => <li key={error}>{error}</li>)}</ul></div>
}
function groupPreviewRows(rows: readonly PreviewRow[]) {
  const groups = new Map<string, { scope: ResearchRunScope | null; location: LocationContext | null; queries: string[]; template?: ResearchTemplateSelection }>()
  for (const row of rows) {
    const key = JSON.stringify({ scope: row.scope, location: row.location, template: row.template })
    const group = groups.get(key) ?? { scope: row.scope, location: row.location, queries: [], ...(row.template ? { template: row.template } : {}) }
    group.queries.push(row.query)
    groups.set(key, group)
  }
  return [...groups.values()]
}
function ResearchRunDetail({
  detail,
  engineLabel,
  isLoading,
  onReviewForTracking,
}: {
  detail: ResearchRunDetailDto | null
  engineLabel?: string
  isLoading: boolean
  onReviewForTracking?: (source: ResearchTrackingSource) => void
}) {
  /** `undefined` opens the first result, so a run never reads as if it had no answers; `null` is a closed list. */
  const [openQueryId, setOpenQueryId] = useState<string | null>()
  const results = useClientTable({
    rows: detail?.queries ?? [],
    getSearchText: item => `${item.query} ${item.answerText ?? ''}`,
  })
  const open = openQueryId === null ? null : results.filteredRows.find(item => item.id === openQueryId) ?? results.filteredRows.at(0) ?? null
  if (!detail) {
    return (
      <section role="region" aria-label={RESEARCH_COPY.resultsTitle} className="min-w-0">
        <h3 className="text-heading-18 text-primary">{RESEARCH_COPY.resultsTitle}</h3>
        <p className="mt-2 text-copy-15 text-secondary">{isLoading ? 'Loading saved answers…' : RESEARCH_COPY.resultsEmpty}</p>
      </section>
    )
  }
  const requestedModel = detail.requestedModel ?? detail.resolvedModel
  return (
    <section id={`research-run-${detail.id}`} role="region" aria-label={RESEARCH_COPY.resultsTitle} className="min-w-0">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-heading-18 text-primary">Results from {formatResearchDate(detail.createdAt)}</h3>
        <ToneBadge tone={toneForResearchRun(detail.status)}>{statusLabel(detail.status)}</ToneBadge>
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-1 text-copy-14 text-primary [overflow-wrap:anywhere] [&>div]:flex [&>div]:gap-1.5 [&_dt]:shrink-0 [&_dt]:text-secondary">
        <div><dt>Answer engine</dt><dd title={detail.provider}>{engineLabel ?? providerDisplayName(detail.provider)}</dd></div>
        {requestedModel !== openRouterRouteModel(detail.provider) && <div><dt>Requested model</dt><dd title={requestedModel}>{formatModelName(requestedModel)}</dd></div>}
        <div><dt>Location</dt><dd>{detail.location?.label ?? 'No location'}</dd></div>
        <div><dt>Destination</dt><dd>{detail.scope?.label ?? 'Whole site'}</dd></div>
        <div><dt>Run</dt><dd title={detail.id}>{shortId(detail.id)}</dd></div>
      </dl>
      <div className="mt-4 grid gap-3 text-copy-14 text-secondary">
        {detail.template && <Fold summary={RESEARCH_COPY.templateProvenance}>
          <dl className="max-w-[640px] space-y-2 [&_dd]:text-primary">
            <div><dt>Saved pattern</dt><dd className="whitespace-pre-wrap">{detail.template.template}</dd></div>
            <div><dt>Names used</dt><dd>{Object.entries(detail.template.bindings).map(([key, value]) => `${key}: ${value}`).join(' · ') || 'No variables'}</dd></div>
            <div><dt>Original resolved text</dt><dd className="whitespace-pre-wrap">{detail.template.output}</dd></div>
          </dl>
          <p className="mt-2 max-w-[640px]">The queries below are the final text sent to the answer engine, including any edits.</p>
          <p className="mt-2 text-copy-13-mono">{detail.template.templateId} · {detail.template.templateVersion}</p>
        </Fold>}
        <Fold summary={RESEARCH_COPY.methodologySummary}>
          <p className="max-w-[640px]">{RESEARCH_COPY.methodology}</p>
        </Fold>
      </div>
      {detail.queries.length > 1 && <div className="mt-6 flex flex-wrap items-center gap-3">
        <DataTableSearch className="min-w-0 max-w-sm flex-auto" label={RESEARCH_COPY.filterResults} placeholder={RESEARCH_COPY.filterResults} value={results.query} onChange={results.setQuery} />
        <span role="status" className="text-copy-14 text-secondary">{results.totalRows} of {detail.queries.length} queries</span>
      </div>}
      {results.totalRows === 0 ? (
        <p className="mt-3 border-t border-(--line-control) py-10 text-copy-15 text-secondary">{results.hasQuery ? 'No matching results in this run.' : 'This run has no queries.'}</p>
      ) : (
        <div className="stack-table mt-3 overflow-x-auto">
          <table className="w-full table-fixed border-collapse [overflow-wrap:anywhere]">
            <thead>
              <tr className={HEAD_ROW}>
                <th scope="col" className={HEAD_CELL}>Query</th>
                <th scope="col" className={`w-[130px] ${HEAD_CELL}`}>Class</th>
                <th scope="col" className={`w-[150px] ${HEAD_CELL}`}>Status</th>
                <th scope="col" className={`w-[170px] ${HEAD_CELL}`}>Brand-name match</th>
                <th scope="col" className={`w-[180px] ${HEAD_CELL}`}>Project domain cited</th>
                <th scope="col" className="h-11 w-11"><span className="sr-only">Answer</span></th>
              </tr>
            </thead>
            <tbody>
              {results.filteredRows.map(item => {
                const isOpen = open?.id === item.id
                const mention = mentionOutcome(item)
                const citation = citationOutcome(item)
                return (
                  <Fragment key={item.id}>
                    <tr className={cn('group h-15 cursor-pointer border-b text-copy-15 text-primary', isOpen ? 'border-transparent' : 'border-(--line-row)')} onClick={() => setOpenQueryId(isOpen ? null : item.id)}>
                      {/* The row takes the click, so the button bubbles to it instead of answering twice. */}
                      <td className="py-2 pr-4"><button type="button" aria-expanded={isOpen} aria-controls={isOpen ? `research-answer-${item.id}` : undefined} className={ROW_BUTTON}>{item.query}</button></td>
                      <td data-label="Class" className="py-2 pr-4 text-secondary">{item.queryClass === 'branded' ? RESEARCH_COPY.brandedQuery : item.queryClass === 'non-brand' ? RESEARCH_COPY.discoveryQuery : RESEARCH_COPY.unclassifiedQuery}</td>
                      <td data-label="Status" className="py-2 pr-4"><ToneBadge tone={toneForResearchQuery(item.status)}>{statusLabel(item.status)}</ToneBadge></td>
                      <td data-label="Brand-name match" className={cn('py-2 pr-4', mention.className)}>{mention.label}</td>
                      <td data-label="Project domain cited" className={cn('py-2 pr-4', citation.className)}>{citation.label}</td>
                      <td className="w-11"><ChevronRight aria-hidden="true" className={cn('mx-auto size-4 text-secondary transition-transform duration-150 group-hover:text-primary', isOpen && 'rotate-90')} /></td>
                    </tr>
                    {isOpen && (
                      <tr id={`research-answer-${item.id}`} className="border-b border-(--line-row)">
                        <td colSpan={6} className="pb-7 pt-1 sm:pl-4">
                          <ResearchAnswer query={item} scope={detail.scope ?? null} onReviewForTracking={onReviewForTracking} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

/** A cell that says what a finished query found, and why one that did not finish found nothing. */
type ResearchOutcome = { label: string; className: string }
const unmeasured = (item: ResearchRunQueryDto): ResearchOutcome => item.status === ResearchQueryStatuses.failed
  ? { label: 'Unavailable', className: 'text-negative' }
  : { label: 'Pending', className: 'text-secondary' }

function mentionOutcome(item: ResearchRunQueryDto): ResearchOutcome {
  if (item.answerMentioned === null) return unmeasured(item)
  return item.answerMentioned ? { label: 'Matched', className: 'text-positive' } : { label: 'No match', className: 'text-secondary' }
}

function citationOutcome(item: ResearchRunQueryDto): ResearchOutcome {
  if (item.citationMeasured === false && item.status === ResearchQueryStatuses.completed) return { label: 'Not measured', className: 'text-secondary' }
  if (item.citationState === null) return unmeasured(item)
  return item.citationState === 'cited' ? { label: 'Cited', className: 'text-positive' } : { label: 'Not cited', className: 'text-secondary' }
}

function ResearchAnswer({
  query,
  scope,
  onReviewForTracking,
}: {
  query: ResearchRunQueryDto
  scope: ResearchRunScope | null
  onReviewForTracking?: (source: ResearchTrackingSource) => void
}) {
  return (
    <div className="min-w-0 max-w-[760px] space-y-5 text-copy-15 text-primary [overflow-wrap:anywhere]">
      {!isEmbed() && onReviewForTracking && (
        <div className="flex flex-wrap items-center gap-3">
          <WriteButton type="button" variant="outline" size="sm" onClick={() => onReviewForTracking({ researchRunQueryId: query.id, scope })}>
            Review for tracking
          </WriteButton>
          <p className="text-copy-14 text-secondary">Only this saved query text enters tracking review. Its answer remains research evidence.</p>
        </div>
      )}
      {query.error && <p className="flex items-start gap-2 text-copy-14 text-negative"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{query.error}</p>}
      {query.error && query.evidence && query.answerText ? (
        <div>
          <p className="text-copy-14 text-secondary">Partial answer, not measured</p>
          <div className="mt-1"><AnswerMarkdown headingLevel={4} copyable>{query.answerText}</AnswerMarkdown></div>
        </div>
      ) : query.error ? null : query.answerText ? (
        <div>
          <p className="text-copy-14 text-secondary">Answer</p>
          <div className="mt-1"><AnswerMarkdown headingLevel={4} copyable>{query.answerText}</AnswerMarkdown></div>
        </div>
      ) : (
        <p className="text-copy-15 text-secondary">{query.status === ResearchQueryStatuses.failed
          ? 'This query did not return an answer.'
          : query.status === ResearchQueryStatuses['waiting-upstream']
            ? `The service is still working on this query as an upstream job${query.upstreamJobId ? ` (${query.upstreamJobId})` : ''}. It is followed by that job and never sent again.`
            : 'The answer will appear here when this query finishes.'}</p>
      )}
      {query.namedCompetitors.length > 0 && (
        <div>
          <p className="text-copy-14 text-secondary">Named in answer</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {query.namedCompetitors.map(name => <span key={name} className="mention-chip mention-chip--competitor">{name}</span>)}
          </div>
        </div>
      )}
      {query.citedCompetitorDomains.length > 0 && (
        <div>
          <p className="text-copy-14 text-secondary">Cited competitor domains</p>
          <p className="text-copy-14 text-secondary">Cited as a source, not merely named in the answer.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {query.citedCompetitorDomains.map(domain => <span key={domain} className="mention-chip mention-chip--competitor">{domain.replace(/^www\./, '')}</span>)}
          </div>
        </div>
      )}
      {query.groundingSources.length > 0 && (
        <div>
          <p className="text-copy-14 text-secondary">Source links</p>
          <ul className="mt-2 space-y-3">
            {query.groundingSources.map((source, index) => (
              <li key={`${source.uri}-${index}`} className="min-w-0">
                <SourceLink url={source.uri} title={source.title} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {query.evidence && <AnswerServiceEvidence evidence={query.evidence} />}
    </div>
  )
}

const SOURCE_RELATIONSHIP_LABELS: Record<AnswerSourceDto['relationship'], string> = {
  'explicit-citation': 'Cited in the answer',
  'answer-support': 'Used for the answer',
  'search-result': 'Search result',
  'page-read': 'Page read',
}

/** What a search answer service returned beyond the answer: status, identity and every source with its relationship. */
function AnswerServiceEvidence({ evidence }: { evidence: AnswerEvidenceDto }) {
  const otherSources = evidence.sources.filter(source => source.relationship === 'search-result' || source.relationship === 'page-read')
  return (
    <div className="space-y-3">
      <p className="text-copy-14 text-secondary">Answer service evidence</p>
      <dl className="definition-list">
        <div><dt>Status</dt><dd>{answerCompletionLabel(evidence.completion.status)}</dd></div>
        <div><dt>Profile</dt><dd className="text-label-12-mono">{evidence.identity.route}</dd></div>
        <div><dt>Model</dt><dd>{evidence.identity.disclosedModel ? `${evidence.identity.disclosedModel}${evidence.identity.disclosedModelKind === 'service-tier' ? ' (service tier)' : ''}` : 'Not disclosed'}</dd></div>
        <div><dt>Cost</dt><dd>{answerCostBasisLabel(evidence.usage.cost)}</dd></div>
        {!evidence.citationMeasurable && <div><dt>Citations</dt><dd>Not measured: this service does not tie its sources to the answer.</dd></div>}
      </dl>
      {otherSources.length > 0 && (
        <ul className="space-y-3">
          {otherSources.map((source, index) => (
            <li key={`${source.url}-${index}`} className="min-w-0">
              <p className="text-copy-14 text-secondary">{SOURCE_RELATIONSHIP_LABELS[source.relationship]}</p>
              <SourceLink url={source.url} title={source.title ?? source.url} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function formatResearchDate(value: string): string {
  return formatSweepInstant(value)
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id
}

/** "waiting-upstream" reads "Waiting upstream". */
function statusLabel(status: string): string {
  const words = status.replaceAll('-', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function toneForResearchRun(status: ResearchRunStatus) {
  if (status === ResearchRunStatuses.completed) return 'positive'
  if (status === ResearchRunStatuses.partial || status === ResearchRunStatuses['waiting-upstream']) return 'caution'
  if (status === ResearchRunStatuses.failed) return 'negative'
  return 'neutral'
}

function toneForResearchQuery(status: ResearchRunQueryDto['status']) {
  if (status === ResearchQueryStatuses.completed) return 'positive'
  if (status === ResearchQueryStatuses.failed) return 'negative'
  if (status === ResearchQueryStatuses['waiting-upstream']) return 'caution'
  return 'neutral'
}

async function refreshResearch(queryClient: Pick<ReturnType<typeof useQueryClient>, 'invalidateQueries'>) {
  await invalidateProjectQueryDomain(queryClient, 'researchRuns')
}

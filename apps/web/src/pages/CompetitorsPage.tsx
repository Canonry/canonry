import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import {
  postApiV1ProjectsByNameCompetitors,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPinCompetitor,
  type CompetitorDto,
} from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameAnalyticsCompetitorsOptions,
  getApiV1ProjectsByNameAnalyticsSourcesOptions,
  getApiV1ProjectsByNameCitationsUrlsOptions,
  getApiV1ProjectsByNameCompetitorsOptions,
  getApiV1ProjectsByNameCompetitorsQueryKey,
  getApiV1ProjectsByNameMeasurementPlanOptions,
  getApiV1ProjectsByNameMeasurementSetupQueryKey,
  getApiV1ProjectsByNameOptions,
  getApiV1RunsByIdOptions,
} from '@canonry/canonry-api-client/react-query'
import {
  COMPETITOR_BULK_ADD_REFUSAL_REASON,
  COMPETITOR_BULK_ADD_WINDOW_HOURS,
  compileQueryClassifier,
  competitorLabelFromDomain,
  describeError,
  effectiveBrandNames,
  formatPercent,
  formatPointDelta,
  formatZonedInstant,
  LATEST_RUN_ID,
  normalizeCompetitorDomain,
  normalizeProjectDomain,
  normalizeQueryText,
  ownValue,
  ProviderNames,
  QueryClasses,
  RatioUnits,
  type CompetitorLandscapeRow,
} from '@canonry/canonry-contracts'
import { Bot, ChevronRight, Layers, Plus, X } from 'lucide-react'

import { heyClient, isEmbed, isPublicDemo, removeCompetitorById } from '../api.js'
import {
  CompetitorTrend,
  type CompetitorTrendBrandMeta,
  type CompetitorTrendMetric,
} from '../components/project/CompetitorTrend.js'
import { ConnectionMark } from '../components/settings/ConnectionMark.js'
import { ActionMenu, type ActionMenuItem } from '../components/shared/ActionMenu.js'
import { DataTableSearch, ShowMoreRows } from '../components/shared/DataTableControls.js'
import { FailedReads } from '../components/shared/FailedReads.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { PageHead } from '../components/project/page-head.js'
import { PeriodMenu, type PeriodRange } from '../components/shared/PeriodMenu.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../components/shared/SegmentedRadioGroup.js'
import { Field, Fields, Saves } from '../components/shared/SettingRows.js'
import { TrendCard, type TrendCardChange, type TrendCardFigure } from '../components/shared/TrendCard.js'
import { WorkspaceTabs } from '../components/shared/WorkspaceTabs.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../components/ui/sheet.js'
import { useAccount } from '../contexts/account-context.js'
import { useProjectNotes } from '../hooks/use-project-notes.js'
import { asyncHandler } from '../lib/async-handler.js'
import { extractApiErrorInfo } from '../lib/extract-error-message.js'
import { addToast } from '../lib/toast-store.js'
import { cn } from '../lib/utils.js'
import { resultsPerDay } from '../lib/visibility-checks.js'
import { citedRateBase, providerDisplayName } from '../lib/visibility-trend-helpers.js'
import { invalidateCompetitorLandscapes } from '../queries/competitor-landscape-refresh.js'

type CompetitorQueryClass = typeof QueryClasses['non-brand'] | typeof QueryClasses.branded
type CompetitorListTab = 'rows' | 'names' | 'sites'
type PeriodPreset = '30d' | '90d'

const EASTERN_TIME_ZONE = 'America/New_York'
const INITIAL_VISIBLE_ROWS = 10
const INITIAL_GAP_QUERIES = 8
const INITIAL_SITE_PATHS = 3
const UNDO_TOAST_DURATION_MS = 10_000

const QUERY_CLASS_OPTIONS: readonly SegmentedRadioOption<CompetitorQueryClass>[] = [
  { value: QueryClasses['non-brand'], label: 'Non-brand' },
  { value: QueryClasses.branded, label: 'Branded' },
]

function ordinalPlace(n: number): string {
  const mod100 = n % 100
  const mod10 = n % 10
  if (mod100 > 10 && mod100 < 14) return `${n}th`
  if (mod10 === 1) return `${n}st`
  if (mod10 === 2) return `${n}nd`
  if (mod10 === 3) return `${n}rd`
  return `${n}th`
}

function formatEasternDay(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const yearFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN_TIME_ZONE, year: 'numeric' })
  const sameYear = yearFmt.format(date) === yearFmt.format(now)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: EASTERN_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date)
}

function formatEasternInstantLabel(iso: string, now: Date = new Date()): string {
  return formatZonedInstant(iso, EASTERN_TIME_ZONE, now) ?? formatEasternDay(iso, now)
}

function calendarDaysAgo(days: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

function providerMarkId(provider: string): string {
  return provider === ProviderNames.cdpChatgpt ? 'browser-connection' : `provider-${provider}`
}

function normalizeMatchKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function displayBrandName(domain: string, rawLabel?: string): string {
  const trimmed = rawLabel?.trim()
  if (trimmed && trimmed.toLowerCase() !== domain.toLowerCase()) {
    const generated = competitorLabelFromDomain(domain)
    if (trimmed.toLowerCase() !== generated.toLowerCase()) {
      return trimmed
    }
    return trimmed
  }
  return competitorLabelFromDomain(domain) || domain
}

function urlPathDisplay(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const combined = `${parsed.pathname}${parsed.search}`
    return combined === '/' || combined === '' ? 'Home page' : combined
  } catch {
    return rawUrl
  }
}

function safeExternalHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null
  } catch {
    return null
  }
}

function isOwnDomain(domain: string, projectDomain: string, ownedDomains: readonly string[]): boolean {
  const target = normalizeProjectDomain(domain)
  const own = [projectDomain, ...ownedDomains].map(normalizeProjectDomain).filter(Boolean)
  return own.some(d => target === d || target.endsWith(`.${d}`))
}

/**
 * Where a new competitor is saved. A site with an Advanced plan keeps its
 * competitors per market, so an add goes to the picked market's draft and never
 * to the list every market shares. With all markets shown there is no one
 * market to add to, and until the plan is known nothing is written.
 */
function competitorAddTarget(canManage: boolean, planKnown: boolean, advanced: boolean, marketPicked: boolean): 'project' | 'market' | 'none' {
  if (!canManage || !planKnown) return 'none'
  if (!advanced) return 'project'
  return marketPicked ? 'market' : 'none'
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `competitor-draft-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/** The market an add is drafted for, at the plan revision the page shows. */
interface CompetitorMarket {
  groupKey: string
  label: string
  revision: number
}

interface RemovedCompetitorUndo {
  domain: string
  aliases: string[]
}

interface AddCompetitorSheetProps {
  projectName: string
  open: boolean
  initialNames: string
  /** Set on an Advanced site: the add is drafted for this market only. */
  market: CompetitorMarket | null
  onOpenChange: (open: boolean) => void
  onAdded: () => void
  /** The market changed after the page read it, so read it again. */
  onMarketChanged: () => Promise<unknown>
}

function AddCompetitorSheet({
  projectName,
  open,
  initialNames,
  market,
  onOpenChange,
  onAdded,
  onMarketChanged,
}: AddCompetitorSheetProps) {
  const [website, setWebsite] = useState('')
  const [namesText, setNamesText] = useState(initialNames)
  const [error, setError] = useState<string | null>(null)
  const [bulkConfirmDetail, setBulkConfirmDetail] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const websiteId = useId()
  const namesId = useId()
  const websiteInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setWebsite('')
    setNamesText(initialNames)
    setError(null)
    setBulkConfirmDetail(null)
    const timer = setTimeout(() => websiteInputRef.current?.focus(), 20)
    return () => clearTimeout(timer)
  }, [open, initialNames])

  async function submitCompetitor(acknowledgeBulkAdd?: boolean) {
    const normalized = normalizeCompetitorDomain(website.trim())
    if (!normalized || !normalized.includes('.')) {
      setError('Enter a competitor website such as example.com.')
      return
    }
    const aliases = namesText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)

    setSubmitting(true)
    setError(null)
    try {
      if (market) {
        const { data } = await postApiV1ProjectsByNameMeasurementPlanDraftActionsPinCompetitor({
          client: heyClient,
          path: { name: projectName },
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: {
            expectedActiveRevision: market.revision,
            groupKey: market.groupKey,
            domain: normalized,
            // Added, as on the shared list, so the names already saved for this site stay.
            ...(aliases.length > 0 ? { addAliases: aliases } : {}),
          },
          throwOnError: true,
        })
        addToast({
          title: data.draftCreated ? 'Competitor added to a market draft' : 'Market competitor updated',
          detail: `Publish the draft before ${normalized} counts in ${market.label}.`,
          tone: 'positive',
        })
        onOpenChange(false)
        onAdded()
        return
      }
      await postApiV1ProjectsByNameCompetitors({
        client: heyClient,
        path: { name: projectName },
        body: {
          competitors: [aliases.length > 0 ? { domain: normalized, aliases } : normalized],
          ...(acknowledgeBulkAdd ? { acknowledgeBulkAdd: true } : {}),
        },
        throwOnError: true,
      })
      addToast({ title: `Tracking ${normalized}`, tone: 'positive' })
      onOpenChange(false)
      onAdded()
    } catch (err) {
      const info = extractApiErrorInfo(err, describeError(err))
      if (info.code === 'MEASUREMENT_PLAN_REVISION_CONFLICT') {
        await onMarketChanged()
        setError('This market changed after the page loaded. Save again to add the competitor.')
        return
      }
      if (!acknowledgeBulkAdd && info.details?.reason === COMPETITOR_BULK_ADD_REFUSAL_REASON) {
        const before = typeof info.details.trackedBefore === 'number' ? info.details.trackedBefore : '?'
        const after = typeof info.details.trackedAfter === 'number' ? info.details.trackedAfter : '?'
        const hours = typeof info.details.windowHours === 'number'
          ? info.details.windowHours
          : COMPETITOR_BULK_ADD_WINDOW_HOURS
        setBulkConfirmDetail(
          `This grows tracked competitors from ${before} to ${after} within ${hours} hours.`,
        )
        return
      }
      setError(info.message)
    } finally {
      setSubmitting(false)
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void submitCompetitor(Boolean(bulkConfirmDetail))
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-label="Add competitor">
        <SheetHeader>
          <SheetTitle>Add competitor</SheetTitle>
          <SheetDescription>
            {market
              ? `Saved as a draft for ${market.label}. Checks count it there once the draft is published.`
              : 'Each check counts how often AI answers name and cite them.'}
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={handleSubmit} className="mt-6 flex flex-1 flex-col gap-6 overflow-y-auto pr-1">
          <Fields one>
            <Field label="Website" htmlFor={websiteId} size="wide">
              <input
                ref={websiteInputRef}
                id={websiteId}
                type="text"
                value={website}
                placeholder="example.com"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setWebsite(event.target.value)
                  if (error) setError(null)
                  if (bulkConfirmDetail) setBulkConfirmDetail(null)
                }}
                required
              />
            </Field>

            <Field
              label="Names"
              htmlFor={namesId}
              size="wide"
              help="An answer that says one of these counts as naming them"
            >
              <textarea
                id={namesId}
                rows={3}
                value={namesText}
                placeholder="One on each line"
                onChange={(event) => {
                  setNamesText(event.target.value)
                  if (error) setError(null)
                }}
              />
            </Field>
          </Fields>

          {bulkConfirmDetail ? (
            <p role="status" className="text-copy-14 text-caution">
              {bulkConfirmDetail} Press Track again to confirm.
            </p>
          ) : null}

          <Saves
            primaryLabel={market ? (submitting ? 'Saving…' : 'Save to draft') : submitting ? 'Tracking…' : 'Track'}
            primaryType="submit"
            saving={submitting}
            disabled={!website.trim()}
            onCancel={() => onOpenChange(false)}
            status={error}
            statusTone="negative"
            className="mt-auto pt-2"
          />
        </form>
      </SheetContent>
    </Sheet>
  )
}

interface TrackedBrandRow {
  domain: string
  label: string
  isYou: boolean
  competitor?: CompetitorDto
  latest?: CompetitorLandscapeRow
  mentionRate: number | null
  citationRate: number | null
  shareOfVoice: number | null
}

function buildRateDelta(
  prevNum: number,
  prevDen: number,
  currNum: number,
  currDen: number,
  basis: string,
): TrendCardChange | undefined {
  if (prevDen <= 0 || currDen <= 0) return undefined
  const prevRate = (prevNum / prevDen) * 100
  const currRate = (currNum / currDen) * 100
  const diff = currRate - prevRate
  const { direction, magnitude } = formatPointDelta(diff, RatioUnits.percent)
  if (direction === 'none') {
    return { kind: 'delta', amount: '0 pts', direction: 'flat', tone: 'neutral', basis }
  }
  return {
    kind: 'delta',
    amount: `${magnitude} pts`,
    direction,
    tone: direction === 'up' ? 'better' : 'worse',
    basis,
  }
}

function CompetitorsSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-8">
      <span className="sr-only">Loading competitors</span>
      <div className="flex flex-wrap gap-10">
        {[0, 1, 2, 3].map(index => <div key={index} className="h-[88px] w-44 rounded-lg bg-(--card) motion-safe:animate-pulse" />)}
      </div>
      <div className="h-[280px] w-full rounded-2xl bg-(--card) motion-safe:animate-pulse" />
    </div>
  )
}

export function CompetitorsPage(props: { projectName?: string; hasPageTitle?: boolean } = {}) {
  const hasPageTitle = Boolean(props.hasPageTitle)
  const params = useParams({ strict: false }) as { projectName?: string }
  const projectName = props.projectName ?? params.projectName ?? ''
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canWrite } = useAccount()

  const embedded = isEmbed()
  const canManage = canWrite && !embedded && !isPublicDemo()

  const initialQueryClass: CompetitorQueryClass = searchParams.queryClass === QueryClasses.branded
    ? QueryClasses.branded
    : QueryClasses['non-brand']

  const [queryClass, setQueryClass] = useState<CompetitorQueryClass>(initialQueryClass)
  const [selectedProvider, setSelectedProvider] = useState<string | null>(
    typeof searchParams.measurementProvider === 'string' && searchParams.measurementProvider.trim()
      ? searchParams.measurementProvider.trim()
      : null,
  )
  const [selectedModel, setSelectedModel] = useState<string | null>(
    typeof searchParams.measurementModel === 'string' && searchParams.measurementModel.trim()
      ? searchParams.measurementModel.trim()
      : null,
  )
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(
    searchParams.measurementScope === 'group' && typeof searchParams.measurementScopeKey === 'string'
      ? searchParams.measurementScopeKey
      : null,
  )
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset | null>('90d')
  const [customRange, setCustomRange] = useState<PeriodRange | null>(null)

  const [metric, setMetric] = useState<CompetitorTrendMetric>('share')
  const [activeTab, setActiveTab] = useState<CompetitorListTab>('rows')
  const [searchText, setSearchText] = useState('')
  const [visibleRowsLimit, setVisibleRowsLimit] = useState(INITIAL_VISIBLE_ROWS)

  const [expandedCompetitor, setExpandedCompetitor] = useState<string | null>(null)
  const [expandedGapLimit, setExpandedGapLimit] = useState(INITIAL_GAP_QUERIES)
  const [expandedSite, setExpandedSite] = useState<string | null>(null)
  const [expandedSiteLimit, setExpandedSiteLimit] = useState(INITIAL_SITE_PATHS)

  const [addSheetOpen, setAddSheetOpen] = useState(false)
  const [addSheetInitialNames, setAddSheetInitialNames] = useState('')
  const [removingDomain, setRemovingDomain] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [undoState, setUndoState] = useState<RemovedCompetitorUndo | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showMoreRef = useRef<HTMLButtonElement>(null)
  const listHeadingId = useId()
  const tabsId = useId()

  useEffect(() => {
    if (searchParams.queryClass === QueryClasses.branded) {
      setQueryClass(QueryClasses.branded)
    } else if (searchParams.queryClass === QueryClasses['non-brand']) {
      setQueryClass(QueryClasses['non-brand'])
    }
  }, [searchParams.queryClass])

  useEffect(() => () => {
    if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current)
  }, [])

  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(projectName) && !embedded,
  })

  const competitorsQuery = useQuery({
    ...getApiV1ProjectsByNameCompetitorsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(projectName) && !embedded,
  })

  const measurementPlanQuery = useQuery({
    ...getApiV1ProjectsByNameMeasurementPlanOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(projectName) && !embedded,
  })

  const activePlan = measurementPlanQuery.data?.active ?? null
  const isAdvancedV2 = activePlan?.plan.schemaVersion === 2
  const marketGroups = isAdvancedV2 ? activePlan.plan.groups : []
  const activeGroupKey = isAdvancedV2 && selectedGroupKey && marketGroups.some(g => g.stableKey === selectedGroupKey)
    ? selectedGroupKey
    : null
  // A plan that could not be read again is still known, so an open sheet keeps what was typed.
  const addTarget = competitorAddTarget(canManage, measurementPlanQuery.data !== undefined, isAdvancedV2, activeGroupKey !== null)
  const canAdd = addTarget !== 'none'
  // A market's own list changes in its plan, so only a project-wide list has Stop tracking.
  const canStop = addTarget === 'project'
  const addMarket: CompetitorMarket | null = addTarget === 'market' && activePlan && activeGroupKey
    ? { groupKey: activeGroupKey, label: marketGroups.find(group => group.stableKey === activeGroupKey)?.label ?? activeGroupKey, revision: activePlan.revision }
    : null

  const effectiveWindow: '30d' | '90d' | undefined = customRange ? undefined : (periodPreset ?? '90d')
  const notesSince = customRange?.from ?? calendarDaysAgo(periodPreset === '30d' ? 30 : 90)
  const notesUntil = customRange?.to

  const landscapeFilters = useMemo(() => ({
    ...(effectiveWindow ? { window: effectiveWindow } : {}),
    ...(customRange ? { from: customRange.from, to: customRange.to } : {}),
    queryClass,
    ...(selectedProvider ? { provider: selectedProvider } : {}),
    ...(selectedProvider && selectedModel ? { model: selectedModel } : {}),
    ...(isAdvancedV2
      ? activeGroupKey
        ? { groupKey: activeGroupKey }
        : { scope: 'all-markets' as const }
      : {}),
    groupBy: 'model' as const,
  }), [effectiveWindow, customRange, queryClass, selectedProvider, selectedModel, isAdvancedV2, activeGroupKey])

  const periodLandscapeQuery = useQuery({
    ...getApiV1ProjectsByNameAnalyticsCompetitorsOptions({
      client: heyClient,
      path: { name: projectName },
      query: landscapeFilters,
    }),
    enabled: Boolean(projectName) && !embedded,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })

  // Keep unfiltered modelComparison cached so the engine menu keeps every engine/model
  // even after narrowing to a single engine.
  const unfilteredEnginesQuery = useQuery({
    ...getApiV1ProjectsByNameAnalyticsCompetitorsOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        ...(effectiveWindow ? { window: effectiveWindow } : {}),
        ...(customRange ? { from: customRange.from, to: customRange.to } : {}),
        queryClass,
        ...(isAdvancedV2
          ? activeGroupKey
            ? { groupKey: activeGroupKey }
            : { scope: 'all-markets' as const }
          : {}),
        groupBy: 'model' as const,
      },
    }),
    enabled: Boolean(projectName) && !embedded && Boolean(selectedProvider),
    staleTime: 30_000,
  })

  const periodLandscape = periodLandscapeQuery.data
  const latestTrendPoint = periodLandscape?.trend?.points.at(-1)
  // The newest check in the period, with every location's run. Where nobody was named there is
  // no trend to say which runs that is.
  const latestCheck = latestTrendPoint
    ? (latestTrendPoint.runIds ?? [latestTrendPoint.runId]).join(',')
    : (customRange ? periodLandscape?.runIds?.[0] : periodLandscape?.runCount ? LATEST_RUN_ID : undefined) ?? null

  const latestLandscapeQuery = useQuery({
    ...getApiV1ProjectsByNameAnalyticsCompetitorsOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        ...(effectiveWindow ? { window: effectiveWindow } : {}),
        ...(customRange ? { from: customRange.from, to: customRange.to } : {}),
        queryClass,
        runId: latestCheck ?? undefined,
        ...(selectedProvider ? { provider: selectedProvider } : {}),
        ...(selectedProvider && selectedModel ? { model: selectedModel } : {}),
        ...(isAdvancedV2
          ? activeGroupKey
            ? { groupKey: activeGroupKey }
            : { scope: 'all-markets' as const }
          : {}),
      },
    }),
    enabled: Boolean(projectName) && !embedded && Boolean(latestCheck),
    staleTime: 0,
  })

  const sourcesQuery = useQuery({
    ...getApiV1ProjectsByNameAnalyticsSourcesOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        window: effectiveWindow ?? 'all',
        runId: latestCheck ?? undefined,
        queryClass,
        includeByQuery: 'false',
      },
    }),
    // It covers every market, so one market's sites come from that market's results.
    enabled: Boolean(projectName) && !embedded && Boolean(latestCheck) && activeGroupKey === null,
    staleTime: 0,
  })

  const citedUrlsQuery = useQuery({
    ...getApiV1ProjectsByNameCitationsUrlsOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        domain: expandedSite ?? undefined,
        window: effectiveWindow ?? 'all',
        queryClass,
        ...(selectedProvider ? { provider: selectedProvider } : {}),
        sort: 'answers',
        limit: '50',
      },
    }),
    enabled: Boolean(projectName) && !embedded && Boolean(expandedSite) && activeTab === 'sites',
  })

  const runDetailQueries = useQueries({
    queries: (latestLandscapeQuery.data?.runIds ?? []).map(id => ({
      ...getApiV1RunsByIdOptions({ client: heyClient, path: { id } }),
      enabled: Boolean(expandedCompetitor) && activeTab === 'rows' && !embedded,
      staleTime: 60_000,
    })),
  })

  const failedAnswers = runDetailQueries.filter(query => query.isError && !query.data)

  const notesQuery = useProjectNotes(projectName, {
    since: notesSince,
    until: notesUntil,
    enabled: Boolean(projectName) && !embedded,
  })

  const project = projectQuery.data
  const projectDomain = project?.canonicalDomain ?? periodLandscape?.project.domain ?? ''
  const projectLabel = (project?.displayName?.trim() || project?.name || periodLandscape?.project.label || projectName).trim()
  const trackedCompetitors = competitorsQuery.data ?? []
  // Every site a check counts here: the shared list, and on an Advanced site its markets' own.
  const listedSites = useMemo(() => {
    const sites = new Map<string, { domain: string; competitor?: CompetitorDto }>(
      trackedCompetitors.map(competitor => [competitor.domain.toLowerCase(), { domain: competitor.domain, competitor }]),
    )
    for (const group of marketGroups) {
      if (activeGroupKey !== null && group.stableKey !== activeGroupKey) continue
      for (const competitor of group.competitors ?? []) {
        const domain = typeof competitor === 'string' ? competitor : competitor.domain
        if (!sites.has(domain.toLowerCase())) sites.set(domain.toLowerCase(), { domain })
      }
    }
    return [...sites.values()]
  }, [trackedCompetitors, marketGroups, activeGroupKey])

  const brandClassifier = useMemo(
    () => (project ? compileQueryClassifier(effectiveBrandNames(project)) : null),
    [project],
  )
  const showQueryClassSwitch = isAdvancedV2 || brandClassifier !== null || queryClass === QueryClasses.branded

  const engineSourceLandscape = selectedProvider
    ? (unfilteredEnginesQuery.data ?? periodLandscape)
    : periodLandscape

  const engineMenuItems: ActionMenuItem[] = useMemo(() => {
    const groups = engineSourceLandscape?.modelComparison?.groups ?? []
    const byProvider = new Map<string, Set<string>>()
    for (const group of groups) {
      const models = byProvider.get(group.provider) ?? new Set<string>()
      if (group.model) models.add(group.model)
      byProvider.set(group.provider, models)
    }
    if (byProvider.size === 0 && project?.providers) {
      for (const provider of project.providers) {
        byProvider.set(provider, new Set())
      }
    }

    const items: ActionMenuItem[] = [
      {
        key: 'all-engines',
        label: 'All engines',
        selected: selectedProvider === null,
        onSelect: () => {
          setSelectedProvider(null)
          setSelectedModel(null)
        },
      },
    ]

    for (const [provider, models] of byProvider.entries()) {
      const display = providerDisplayName(provider)
      const isProviderSelected = selectedProvider === provider && selectedModel === null
      items.push({
        key: `provider:${provider}`,
        label: display,
        icon: <ConnectionMark id={providerMarkId(provider)} fallback={Bot} />,
        selected: isProviderSelected,
        onSelect: () => {
          setSelectedProvider(provider)
          setSelectedModel(null)
        },
      })
      if (models.size > 1) {
        for (const model of [...models].sort()) {
          items.push({
            key: `provider:${provider}:model:${model}`,
            label: `${display}, ${model}`,
            selected: selectedProvider === provider && selectedModel === model,
            onSelect: () => {
              setSelectedProvider(provider)
              setSelectedModel(model)
            },
          })
        }
      }
    }
    return items
  }, [engineSourceLandscape?.modelComparison?.groups, project?.providers, selectedProvider, selectedModel])

  const engineTriggerLabel = useMemo(() => {
    if (!selectedProvider) return 'All engines'
    const display = providerDisplayName(selectedProvider)
    return selectedModel ? `${display}, ${selectedModel}` : display
  }, [selectedProvider, selectedModel])

  const latestLandscape = latestLandscapeQuery.data
  const latestEvidence = latestLandscape?.evidence
  const latestAnswered = latestEvidence?.answeredResults ?? 0
  const latestCitedBase = latestEvidence ? citedRateBase(latestEvidence) : 0
  const latestMentionCredits = latestEvidence?.mentionCredits ?? 0

  const trend = periodLandscape?.trend
  const trendPoints = useMemo(() => resultsPerDay(trend?.points ?? []), [trend])
  const hasTrendChart = trendPoints.length >= 2

  // Numbers & changes for TrendCard (from latest check vs previous check in period)
  const latestPoint = trendPoints.at(-1)
  const prevPoint = trendPoints.length >= 2 ? trendPoints[trendPoints.length - 2] : undefined
  const comparable = Boolean(latestPoint && prevPoint && latestPoint.comparableToPrevious)

  const latestProjectRow = latestLandscape?.project ?? periodLandscape?.project
  const currTrendProject = latestPoint?.brands.find(b => b.domain === (latestProjectRow?.domain ?? projectDomain))
  const prevTrendProject = prevPoint?.brands.find(b => b.domain === (latestProjectRow?.domain ?? projectDomain))

  const latestShare = latestProjectRow?.shareOfVoice ?? null
  const latestMentionCount = latestProjectRow?.mentionCount ?? 0
  const latestCitationCount = latestProjectRow?.citationCount ?? 0

  const latestMentionRate = latestAnswered > 0 ? (latestMentionCount / latestAnswered) * 100 : null
  const latestCitationRate = latestCitedBase > 0 ? (latestCitationCount / latestCitedBase) * 100 : null

  const trackedRows: TrackedBrandRow[] = useMemo(() => {
    const latestPinnedMap = new Map<string, CompetitorLandscapeRow>()
    for (const row of latestLandscape?.pinned ?? []) {
      latestPinnedMap.set(row.domain.toLowerCase(), row)
    }

    const competitorByDomain = new Map<string, CompetitorDto>()
    for (const comp of trackedCompetitors) {
      competitorByDomain.set(comp.domain.toLowerCase(), comp)
    }

    const allDomains = new Set<string>()
    for (const comp of trackedCompetitors) allDomains.add(comp.domain)
    for (const row of latestLandscape?.pinned ?? []) allDomains.add(row.domain)

    const youMentionRate = latestAnswered > 0 ? (latestMentionCount / latestAnswered) * 100 : null
    const youCitationRate = latestCitedBase > 0 ? (latestCitationCount / latestCitedBase) * 100 : null

    const youRow: TrackedBrandRow = {
      domain: latestProjectRow?.domain ?? projectDomain,
      label: projectLabel,
      isYou: true,
      latest: latestProjectRow,
      mentionRate: youMentionRate,
      citationRate: youCitationRate,
      shareOfVoice: latestShare,
    }

    const rivalRows: TrackedBrandRow[] = [...allDomains].map((domain) => {
      const lower = domain.toLowerCase()
      const comp = competitorByDomain.get(lower)
      const latest = latestPinnedMap.get(lower)
      const mentionRate = latest && latestAnswered > 0 ? (latest.mentionCount / latestAnswered) * 100 : null
      const citationRate = latest && latestCitedBase > 0 ? (latest.citationCount / latestCitedBase) * 100 : null
      return {
        domain: comp?.domain ?? latest?.domain ?? domain,
        label: displayBrandName(domain, latest?.label),
        isYou: false,
        competitor: comp,
        latest,
        mentionRate,
        citationRate,
        shareOfVoice: latest?.shareOfVoice ?? null,
      }
    })

    const metricScore = (row: TrackedBrandRow): number => {
      if (metric === 'share') return row.shareOfVoice ?? -1
      if (metric === 'mentioned') return row.mentionRate ?? -1
      return row.citationRate ?? -1
    }

    return [youRow, ...rivalRows].sort((a, b) => (
      metricScore(b) - metricScore(a)
      || (b.mentionRate ?? -1) - (a.mentionRate ?? -1)
      || (b.citationRate ?? -1) - (a.citationRate ?? -1)
      || (a.isYou ? -1 : b.isYou ? 1 : a.label.localeCompare(b.label))
    ))
  }, [
    latestAnswered,
    latestCitationCount,
    latestLandscape?.pinned,
    latestMentionCount,
    latestProjectRow,
    latestShare,
    metric,
    projectDomain,
    projectLabel,
    trackedCompetitors,
  ])

  const placeStats = useMemo(() => {
    const pickVal = (row: TrackedBrandRow): number | null => {
      if (metric === 'share') return row.shareOfVoice
      if (metric === 'mentioned') return row.mentionRate
      return row.citationRate
    }
    const youRow = trackedRows.find(r => r.isYou)
    const yourVal = youRow ? pickVal(youRow) : null
    const rivalVals = trackedRows.filter(r => !r.isYou).map(pickVal).filter((v): v is number => v !== null)
    const totalBrands = 1 + trackedRows.filter(r => !r.isYou).length
    if (yourVal === null) {
      return { place: null as number | null, tie: false, totalBrands }
    }
    const higher = rivalVals.filter(v => v > yourVal + 1e-9).length
    const tie = rivalVals.some(v => Math.abs(v - yourVal) < 1e-9)
    return { place: 1 + higher, tie, totalBrands }
  }, [metric, trackedRows])

  const shareChange: TrendCardChange | undefined = comparable && prevPoint && latestPoint && prevTrendProject && currTrendProject
    && prevPoint.mentionCredits > 0 && latestPoint.mentionCredits > 0
    ? buildRateDelta(
        prevTrendProject.mentionCount,
        prevPoint.mentionCredits,
        currTrendProject.mentionCount,
        latestPoint.mentionCredits,
        `since ${formatEasternDay(prevPoint.createdAt)}`,
      )
    : undefined

  const mentionChange: TrendCardChange | undefined = comparable && prevPoint && latestPoint && prevTrendProject && currTrendProject
    ? buildRateDelta(
        prevTrendProject.mentionCount,
        prevPoint.answeredResults,
        currTrendProject.mentionCount,
        latestPoint.answeredResults,
        `since ${formatEasternDay(prevPoint.createdAt)}`,
      )
    : undefined

  const citationChange: TrendCardChange | undefined = comparable && prevPoint && latestPoint && prevTrendProject && currTrendProject
    ? buildRateDelta(
        prevTrendProject.citationCount,
        citedRateBase(prevPoint),
        currTrendProject.citationCount,
        citedRateBase(latestPoint),
        `since ${formatEasternDay(prevPoint.createdAt)}`,
      )
    : undefined

  const figures: TrendCardFigure[] = [
    {
      key: 'share',
      label: 'Share of voice',
      value: latestShare !== null ? formatPercent(latestShare, RatioUnits.percent) : 'None',
      soft: latestShare === null,
      detail: latestMentionCredits > 0
        ? `${latestMentionCount.toLocaleString('en-US')} of ${latestMentionCredits.toLocaleString('en-US')} brand mentions`
        : 'No brand was named',
      interactive: hasTrendChart,
      color: 'var(--you)',
      change: shareChange,
      ...(comparable && prevPoint && latestPoint && prevTrendProject && currTrendProject && prevPoint.mentionCredits > 0 && latestPoint.mentionCredits > 0
        ? {
            changeMeta: {
              kind: 'rate' as const,
              previous: { numerator: prevTrendProject.mentionCount, denominator: prevPoint.mentionCredits },
              current: { numerator: currTrendProject.mentionCount, denominator: latestPoint.mentionCredits },
              sameModels: true,
            },
          }
        : {}),
    },
    {
      key: 'mentioned',
      label: 'Mentioned',
      value: latestMentionRate !== null ? formatPercent(latestMentionRate, RatioUnits.percent) : 'Not measured',
      soft: latestMentionRate === null,
      detail: latestAnswered > 0 ? `${latestMentionCount.toLocaleString('en-US')} of ${latestAnswered.toLocaleString('en-US')} answers` : undefined,
      interactive: hasTrendChart,
      color: 'var(--you)',
      change: mentionChange,
      ...(comparable && prevPoint && latestPoint && prevTrendProject && currTrendProject
        ? {
            changeMeta: {
              kind: 'rate' as const,
              previous: { numerator: prevTrendProject.mentionCount, denominator: prevPoint.answeredResults },
              current: { numerator: currTrendProject.mentionCount, denominator: latestPoint.answeredResults },
              sameModels: true,
            },
          }
        : {}),
    },
    {
      key: 'cited',
      label: 'Cited',
      value: latestCitationRate !== null ? formatPercent(latestCitationRate, RatioUnits.percent) : 'Not measured',
      soft: latestCitationRate === null,
      detail: latestCitedBase > 0 ? `${latestCitationCount.toLocaleString('en-US')} of ${latestCitedBase.toLocaleString('en-US')} answers` : undefined,
      interactive: hasTrendChart,
      color: 'var(--you)',
      change: citationChange,
      ...(comparable && prevPoint && latestPoint && prevTrendProject && currTrendProject
        ? {
            changeMeta: {
              kind: 'rate' as const,
              previous: { numerator: prevTrendProject.citationCount, denominator: citedRateBase(prevPoint) },
              current: { numerator: currTrendProject.citationCount, denominator: citedRateBase(latestPoint) },
              sameModels: true,
            },
          }
        : {}),
    },
    {
      key: 'place',
      label: 'Place',
      value: placeStats.place !== null ? ordinalPlace(placeStats.place) : 'None',
      soft: placeStats.place === null,
      detail: `of ${placeStats.totalBrands.toLocaleString('en-US')} ${placeStats.totalBrands === 1 ? 'brand' : 'brands'}, by ${metric === 'share' ? 'share of voice' : metric === 'mentioned' ? 'mentions' : 'citations'}${placeStats.tie ? ', tied' : ''}`,
      interactive: false,
    },
  ]

  const asideNode = useMemo(() => {
    if (trendPoints.length < 2) {
      return periodPreset === '90d' ? 'First check' : 'One check in this period'
    }
    if (!comparable && prevPoint && latestPoint) {
      const tip = `Nothing comparable was asked on both ${formatEasternDay(prevPoint.createdAt)} and ${formatEasternDay(latestPoint.createdAt)}`
      return <InfoTooltip text={tip}>New setup, so no change is shown</InfoTooltip>
    }
    if (prevPoint) {
      return `Change since ${formatEasternDay(prevPoint.createdAt)}`
    }
    return undefined
  }, [comparable, latestPoint, periodPreset, prevPoint, trendPoints.length])

  // Also named list (observedNames minus already-tracked names/domains)
  const observedNamesData = useMemo(() => {
    const raw = latestLandscape?.observedNames ?? periodLandscape?.observedNames ?? []
    const totalRaw = latestLandscape?.observedNamesTotal ?? periodLandscape?.observedNamesTotal ?? raw.length
    const knownKeys = new Set<string>([
      normalizeMatchKey(projectLabel),
      normalizeMatchKey(projectDomain.split('.')[0] ?? ''),
      ...(project?.aliases ?? []).map(normalizeMatchKey),
      ...trackedCompetitors.flatMap(c => [
        normalizeMatchKey(competitorLabelFromDomain(c.domain)),
        normalizeMatchKey(c.domain.split('.')[0] ?? ''),
        ...(c.aliases).map(normalizeMatchKey),
        ...(c.autoAliases ?? []).map(alias => normalizeMatchKey(alias.name)),
      ]),
    ].filter(Boolean))
    const filtered = raw.filter(item => !knownKeys.has(normalizeMatchKey(item.name)))
    const removedCount = raw.length - filtered.length
    return {
      rows: filtered,
      totalCount: Math.max(filtered.length, totalRaw - removedCount),
    }
  }, [latestLandscape?.observedNames, latestLandscape?.observedNamesTotal, periodLandscape?.observedNames, periodLandscape?.observedNamesTotal, project?.aliases, projectDomain, projectLabel, trackedCompetitors])

  // Cited sites come from analytics/sources, or from the picked market's own results.
  const citedSitesData = useMemo(() => {
    let sites: { domain: string; count: number }[] = []
    let truncated = false
    let answerTotal = latestCitedBase
    if (activeGroupKey !== null) {
      if (latestLandscape) {
        sites = [latestLandscape.project, ...latestLandscape.pinned, ...latestLandscape.observed, ...latestLandscape.otherSources]
          .filter(row => row.citationCount > 0)
          .map(row => ({ domain: row.domain, count: row.citationCount }))
        truncated = latestLandscape.truncated
      }
    } else {
      const list = selectedProvider ? ownValue(sourcesQuery.data?.byProvider ?? {}, selectedProvider) : sourcesQuery.data?.ranked
      if (list) {
        sites = [...list.entries]
        truncated = list.truncatedDomainCount > 0 || list.domainTotal > sites.length
        // The picked engine's own answers, not every engine's.
        answerTotal = list.answerTotal ?? latestCitedBase
      }
    }
    const ownDomains = project?.ownedDomains ?? []
    sites.sort((a, b) => {
      const aOwn = isOwnDomain(a.domain, projectDomain, ownDomains)
      const bOwn = isOwnDomain(b.domain, projectDomain, ownDomains)
      if (aOwn !== bOwn) return aOwn ? -1 : 1
      return b.count - a.count || a.domain.localeCompare(b.domain)
    })
    return { rows: sites, truncated, answerTotal }
  }, [activeGroupKey, latestCitedBase, latestLandscape, project?.ownedDomains, projectDomain, selectedProvider, sourcesQuery.data])

  const tabOptions = useMemo(() => {
    const tabs: [CompetitorListTab, string][] = [
      ['rows', `Tracked ${listedSites.length.toLocaleString('en-US')}`],
    ]
    if (observedNamesData.rows.length > 0) {
      tabs.push(['names', `Also named ${observedNamesData.totalCount.toLocaleString('en-US')}`])
    }
    if (citedSitesData.rows.length > 0) {
      const suffix = citedSitesData.truncated ? '+' : ''
      tabs.push(['sites', `Cited sites ${citedSitesData.rows.length.toLocaleString('en-US')}${suffix}`])
    }
    return tabs
  }, [citedSitesData.rows.length, citedSitesData.truncated, observedNamesData.rows.length, observedNamesData.totalCount, listedSites.length])

  const effectiveTab: CompetitorListTab = tabOptions.some(([key]) => key === activeTab) ? activeTab : 'rows'

  // Search filtering for active list tab
  const needle = searchText.trim().toLowerCase()
  const filteredTrackedRows = useMemo(() => {
    if (!needle) return trackedRows
    return trackedRows.filter(row => (
      row.label.toLowerCase().includes(needle)
      || row.domain.toLowerCase().includes(needle)
    ))
  }, [needle, trackedRows])

  const filteredObservedNames = useMemo(() => {
    if (!needle) return observedNamesData.rows
    return observedNamesData.rows.filter(item => item.name.toLowerCase().includes(needle))
  }, [needle, observedNamesData.rows])

  const filteredCitedSites = useMemo(() => {
    if (!needle) return citedSitesData.rows
    const brandMap = new Map(trackedRows.map(r => [r.domain.toLowerCase(), r.label]))
    return citedSitesData.rows.filter((entry) => {
      const brandName = brandMap.get(entry.domain.toLowerCase()) ?? ''
      return entry.domain.toLowerCase().includes(needle) || brandName.toLowerCase().includes(needle)
    })
  }, [citedSitesData.rows, needle, trackedRows])

  // On an Advanced site the plan says which queries a market and a query class ask.
  const planQueries = useMemo(() => {
    if (activePlan?.plan.schemaVersion !== 2) return null
    const { assignments, groups, querySnapshots } = activePlan.plan
    const market = groups.find(group => group.stableKey === activeGroupKey)
    const targets = market && new Set(market.targetKeys)
    const asked = new Set(assignments
      .filter(assignment => assignment.queryClass === queryClass && (!targets || targets.has(assignment.targetKey)))
      .map(assignment => assignment.queryId))
    return new Set(querySnapshots.filter(query => asked.has(query.queryId)).map(query => normalizeQueryText(query.queryText)))
  }, [activeGroupKey, activePlan, queryClass])

  // "Named here and you were not" queries for the currently expanded competitor row
  const namedInsteadQueries = useMemo(() => {
    if (!expandedCompetitor) return []
    const targetLower = expandedCompetitor.toLowerCase()
    const byQuery = new Map<string, Set<string>>()

    for (const q of runDetailQueries) {
      const detail = q.data
      if (!detail) continue
      for (const snap of detail.snapshots ?? []) {
        if (selectedProvider && snap.provider !== selectedProvider) continue
        if (selectedModel && (snap.model ?? null) !== selectedModel) continue
        const queryText = snap.query?.trim()
        if (!queryText) continue
        if (planQueries ? !planQueries.has(normalizeQueryText(queryText)) : brandClassifier && brandClassifier.classify(queryText) !== queryClass) continue
        if (snap.answerMentioned !== false) continue
        const mentionedCompetitors = snap.mentionedCompetitorDomains
        if (!mentionedCompetitors.some(d => d.toLowerCase() === targetLower)) continue

        const providersSet = byQuery.get(queryText) ?? new Set<string>()
        providersSet.add(providerDisplayName(snap.provider))
        byQuery.set(queryText, providersSet)
      }
    }

    return [...byQuery.entries()].map(([query, engines]) => ({
      query,
      engines: [...engines].join(', '),
    }))
  }, [brandClassifier, expandedCompetitor, planQueries, queryClass, runDetailQueries, selectedModel, selectedProvider])

  const brandMetaList: CompetitorTrendBrandMeta[] = useMemo(() => {
    const labelByDomain = new Map((latestLandscape?.pinned ?? []).map(row => [row.domain.toLowerCase(), row.label]))
    return trackedCompetitors.map(c => ({
      domain: c.domain,
      label: displayBrandName(c.domain, labelByDomain.get(c.domain.toLowerCase())),
    }))
  }, [latestLandscape?.pinned, trackedCompetitors])

  async function refreshAfterCompetitorMutation() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsByNameCompetitorsQueryKey({ client: heyClient, path: { name: projectName } }),
      }),
      invalidateCompetitorLandscapes(queryClient, projectName),
      queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: projectName } }),
      }),
    ])
  }

  async function handleStopTracking(competitor: CompetitorDto) {
    if (!canStop || removingDomain) return
    setRemovingDomain(competitor.domain)
    setActionError(null)
    const snapshot: RemovedCompetitorUndo = {
      domain: competitor.domain,
      aliases: [...competitor.aliases],
    }
    try {
      await removeCompetitorById(projectName, competitor.id)
      if (expandedCompetitor === competitor.domain) {
        setExpandedCompetitor(null)
      }
      await refreshAfterCompetitorMutation()
      if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current)
      setUndoState(snapshot)
      undoTimerRef.current = setTimeout(() => {
        setUndoState(null)
        undoTimerRef.current = null
      }, UNDO_TOAST_DURATION_MS)
    } catch (err) {
      setActionError(extractApiErrorInfo(err, describeError(err)).message)
    } finally {
      setRemovingDomain(null)
    }
  }

  async function handleUndoRemove() {
    if (!undoState) return
    const payload = undoState
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setActionError(null)
    try {
      await postApiV1ProjectsByNameCompetitors({
        client: heyClient,
        path: { name: projectName },
        body: {
          competitors: [
            payload.aliases.length > 0
              ? { domain: payload.domain, aliases: payload.aliases }
              : payload.domain,
          ],
          acknowledgeBulkAdd: true,
        },
        throwOnError: true,
      })
      setUndoState(null)
      await refreshAfterCompetitorMutation()
      addToast({ title: `Restored ${payload.domain}`, tone: 'positive' })
    } catch (err) {
      setActionError(extractApiErrorInfo(err, describeError(err)).message)
    }
  }

  function openAddCompetitorSheet(prefillNames = '') {
    setAddSheetInitialNames(prefillNames)
    setAddSheetOpen(true)
  }

  function handleQueryClassChange(next: CompetitorQueryClass) {
    setQueryClass(next)
    setExpandedCompetitor(null)
    setExpandedSite(null)
    void navigate({
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        queryClass: next === QueryClasses['non-brand'] ? undefined : next,
      }),
      replace: true,
    } as never)
  }

  if (embedded) {
    return (
      <div className="page-room">
        <div className="mb-10">
          {hasPageTitle ? <h2 className="sr-only">Competitors</h2> : <h1 className="text-heading-30 text-primary">Competitors</h1>}
          <p className="mt-1.5 text-copy-15 text-secondary">
            Competitor tracking lives in AI Visibility in this view.
          </p>
        </div>
      </div>
    )
  }

  const isInitialLoading = projectQuery.isPending || competitorsQuery.isPending || measurementPlanQuery.isPending
  // Without the list and the plan, nothing here can say what is tracked.
  const failedLists = [competitorsQuery, measurementPlanQuery].filter(query => query.isError && !query.data)
  // An Advanced site can keep every competitor on its markets and none on the shared list.
  const hasCompetitors = trackedCompetitors.length > 0 || marketGroups.some(group => (group.competitors?.length ?? 0) > 0)
  // The trend comes from every check in the period and the numbers from the latest one, so
  // nothing here is a result until both reads are in.
  const hasResults = periodLandscape !== undefined && (latestCheck === null || latestLandscape !== undefined)
  const failedResults = [periodLandscapeQuery, latestLandscapeQuery].filter(query => query.isError)
  const hasChecksInPeriod = hasResults && (periodLandscape?.runCount ?? 0) > 0
  const latestCheckCreatedAt = latestPoint?.createdAt ?? null
  const isPeriodLatest = periodPreset === '90d'
  const checkVerb = isPeriodLatest ? 'Checked' : 'Latest check'

  const headerDates = !hasCompetitors
    ? null
    : hasResults && !hasChecksInPeriod
      ? `No AI checks in the ${periodPreset === '30d' ? 'last 30 days' : customRange ? 'selected dates' : 'last 90 days'}`
      : latestCheckCreatedAt
        ? `${checkVerb} ${formatEasternInstantLabel(latestCheckCreatedAt)}`
        : null

  const showHeaderAddButton = canAdd && hasCompetitors

  const activeRowCount = effectiveTab === 'rows'
    ? filteredTrackedRows.length
    : effectiveTab === 'names'
      ? filteredObservedNames.length
      : filteredCitedSites.length

  const showSearchInput = (
    (effectiveTab === 'rows' && trackedRows.length > INITIAL_VISIBLE_ROWS)
    || (effectiveTab === 'names' && observedNamesData.rows.length > INITIAL_VISIBLE_ROWS)
    || (effectiveTab === 'sites' && citedSitesData.rows.length > INITIAL_VISIBLE_ROWS)
    || searchText.trim().length > 0
  )

  const domainToBrandName = new Map(trackedRows.map(r => [r.domain.toLowerCase(), r.label]))

  return (
    <div className="page-room">
      <PageHead
        className="mb-10"
        heading={hasPageTitle ? <h2 className="sr-only">Competitors</h2> : <h1 className="mb-1.5 text-heading-30 text-primary">Competitors</h1>}
        line={[projectDomain, headerDates]}
        actions={showHeaderAddButton ? (
          <button
            type="button"
            onClick={() => openAddCompetitorSheet('')}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>Add competitor</span>
          </button>
        ) : null}
      />

      {isInitialLoading ? (
        <CompetitorsSkeleton />
      ) : failedLists.length > 0 ? (
        <FailedReads reads={failedLists}>Could not load the tracked competitors.</FailedReads>
      ) : !hasCompetitors ? (
        <div className="grid min-h-[360px] place-content-center justify-items-center gap-3 rounded-2xl bg-(--card) p-12 text-center">
          <h2 className="text-heading-18 text-primary">No competitors are tracked</h2>
          <p className="mb-2 max-w-[480px] text-copy-15 text-secondary">
            Add the brands your buyers compare you with. Each check then counts how often AI answers name them
          </p>
          {canAdd ? (
            <button
              type="button"
              onClick={() => openAddCompetitorSheet('')}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>Add competitor</span>
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="mb-10 flex flex-wrap items-center gap-3">
            {isAdvancedV2 && marketGroups.length > 0 ? (
              <ActionMenu
                label={activeGroupKey
                  ? (marketGroups.find(g => g.stableKey === activeGroupKey)?.label ?? activeGroupKey)
                  : 'All markets'}
                menuLabel="Market scope"
                icon={<Layers className="size-4" />}
                items={[
                  {
                    key: 'all-markets',
                    label: 'All markets',
                    selected: activeGroupKey === null,
                    onSelect: () => {
                      setSelectedGroupKey(null)
                      setExpandedCompetitor(null)
                    },
                  },
                  ...marketGroups.map(group => ({
                    key: group.stableKey,
                    label: group.label,
                    selected: activeGroupKey === group.stableKey,
                    onSelect: () => {
                      setSelectedGroupKey(group.stableKey)
                      setExpandedCompetitor(null)
                    },
                  })),
                ]}
              />
            ) : null}

            {showQueryClassSwitch ? (
              <SegmentedRadioGroup
                label="Query type"
                options={QUERY_CLASS_OPTIONS}
                value={queryClass}
                onChange={handleQueryClassChange}
              />
            ) : null}

            <ActionMenu
              label={engineTriggerLabel}
              menuLabel="AI engine"
              items={engineMenuItems}
            />

            <span className="flex-1" />

            <PeriodMenu
              presets={['30d', '90d'] as const}
              value={customRange ? null : periodPreset}
              onChange={(next) => {
                setPeriodPreset(next)
                setCustomRange(null)
              }}
              allowCustomRange
              from={customRange?.from}
              to={customRange?.to}
              onCustomRangeChange={(range) => {
                setPeriodPreset(null)
                setCustomRange(range)
              }}
              align="right"
            />
          </div>

          {actionError ? (
            <p role="alert" className="mb-6 text-copy-14 text-negative">
              {actionError}
            </p>
          ) : null}

          {failedResults.length > 0 ? (
            <FailedReads reads={failedResults}>
              {hasResults ? 'Could not refresh competitor results. These are the last ones read.' : 'Could not load competitor results.'}
            </FailedReads>
          ) : null}

          {!hasResults ? (failedResults.length > 0 ? null : <CompetitorsSkeleton />) : !hasChecksInPeriod ? (
            <section aria-label="Tracked competitors" className="mt-4">
              <div className="mb-3 flex min-h-10 flex-wrap items-center justify-between gap-4">
                <h2 className="text-heading-18 text-primary">
                  {listedSites.length.toLocaleString('en-US')} tracked {listedSites.length === 1 ? 'competitor' : 'competitors'}
                </h2>
                {listedSites.length > INITIAL_VISIBLE_ROWS || searchText.trim().length > 0 ? (
                  <DataTableSearch
                    label="Find a competitor"
                    placeholder="Find a competitor"
                    value={searchText}
                    onChange={(value) => {
                      setSearchText(value)
                      setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
                    }}
                  />
                ) : null}
              </div>

              <div className="stack-table overflow-x-auto">
                <table className="w-full table-fixed border-collapse">
                  <thead>
                    <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                      <th scope="col" className="h-11 pr-4 font-normal">Site</th>
                      {canStop ? <th scope="col" className="h-11 w-[160px] text-right font-normal"><span className="sr-only">Actions</span></th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {listedSites
                      .filter(site => !needle || site.domain.toLowerCase().includes(needle))
                      .slice(0, visibleRowsLimit)
                      .map(({ domain, competitor }) => (
                        <tr key={domain} className="border-b border-(--line-row)">
                          <td className="h-15 pr-4 text-copy-15 font-medium text-primary">
                            <span data-quote="" className="block truncate">{domain}</span>
                          </td>
                          {canStop && competitor ? (
                            <td className="h-15 text-right">
                              <button
                                type="button"
                                disabled={removingDomain === domain}
                                onClick={asyncHandler(() => handleStopTracking(competitor))}
                                className="link text-copy-15-strong text-negative disabled:opacity-50"
                              >
                                {removingDomain === domain ? 'Stopping…' : 'Stop tracking'}
                              </button>
                            </td>
                          ) : null}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            <>
              <TrendCard
                variant="v8"
                name="Competitor metrics"
                mode="compare"
                groups={[{ key: 'competitors', figures }]}
                selected={[metric]}
                onSelect={(key) => {
                  if (key === 'share' || key === 'mentioned' || key === 'cited') {
                    setMetric(key)
                  }
                }}
                aside={asideNode}
                refreshing={periodLandscapeQuery.isFetching || latestLandscapeQuery.isFetching}
                chart={
                  trend ? (
                    <CompetitorTrend
                      trend={trend}
                      metric={metric}
                      project={{ domain: projectDomain, label: projectLabel }}
                      competitors={brandMetaList}
                      focusedDomain={expandedCompetitor}
                      periodPreset={periodPreset}
                      notes={notesQuery.data?.notes}
                      ariaLabel={`${metric === 'share' ? 'Share of voice' : metric === 'mentioned' ? 'Mentioned' : 'Cited'} at each check, by brand`}
                    />
                  ) : (
                    <p className="solo grid min-h-[280px] place-items-center text-center text-copy-15 text-secondary">
                      {periodPreset === '90d' ? 'The trend starts with the next check' : 'One check in this period'}
                    </p>
                  )
                }
              />

              <section aria-labelledby={listHeadingId} className="mt-[72px]">
                <h2 id={listHeadingId} className="sr-only">Competitor breakdown</h2>
                <div className="mb-3 flex min-h-10 flex-wrap items-center gap-6">
                  <WorkspaceTabs
                    id={tabsId}
                    label="Competitor lists"
                    options={tabOptions}
                    value={effectiveTab}
                    onChange={(next) => {
                      setActiveTab(next)
                      setSearchText('')
                      setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
                      setExpandedCompetitor(null)
                      setExpandedSite(null)
                    }}
                    className="counts flex min-w-0 flex-wrap gap-0.5 whitespace-nowrap"
                    tabClassName="h-9 rounded-lg px-3 text-copy-15-strong transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                    activeTabClassName="bg-(--picked) text-primary"
                    inactiveTabClassName="text-secondary hover:text-primary"
                  />

                  {effectiveTab === 'names' && observedNamesData.totalCount > observedNamesData.rows.length ? (
                    <span className="text-copy-14 text-secondary">
                      The {observedNamesData.rows.length.toLocaleString('en-US')} named most of {observedNamesData.totalCount.toLocaleString('en-US')}
                    </span>
                  ) : null}

                  {effectiveTab === 'sites' && citedSitesData.truncated ? (
                    <span className="text-copy-14 text-secondary">
                      The {citedSitesData.rows.length.toLocaleString('en-US')} linked most
                    </span>
                  ) : null}

                  {effectiveTab === 'sites' && selectedProvider && selectedModel && activeGroupKey === null ? (
                    <span className="text-copy-14 text-secondary">Every model on {providerDisplayName(selectedProvider)}</span>
                  ) : null}

                  <span className="flex-1" />

                  {showSearchInput ? (
                    <DataTableSearch
                      label={effectiveTab === 'names' ? 'Find a name' : effectiveTab === 'sites' ? 'Find a site' : 'Find a competitor'}
                      placeholder={effectiveTab === 'names' ? 'Find a name' : effectiveTab === 'sites' ? 'Find a site' : 'Find a competitor'}
                      value={searchText}
                      onChange={(value) => {
                        setSearchText(value)
                        setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
                      }}
                    />
                  ) : null}
                </div>

                {activeRowCount === 0 ? (
                  <p className="border-t border-(--line-control) py-10 text-copy-15 text-secondary">
                    No matches
                  </p>
                ) : effectiveTab === 'rows' ? (
                  <div className="stack-table overflow-x-auto">
                    <table className="w-full table-fixed border-collapse" aria-label="Tracked competitors">
                      <thead>
                        <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                          <th scope="col" className="h-11 pr-4 font-normal">Brand</th>
                          <th scope="col" className="h-11 w-[220px] pr-4 font-normal">Mentioned</th>
                          <th scope="col" className="h-11 w-[220px] pr-4 font-normal">Cited</th>
                          <th scope="col" className="h-11 w-[150px] pr-4 font-normal">Share of voice</th>
                          <th scope="col" className="h-11 w-11 font-normal"><span className="sr-only">Details</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredTrackedRows.slice(0, visibleRowsLimit).map((row) => {
                          const isOpen = !row.isYou && expandedCompetitor === row.domain
                          const hasLatest = row.isYou || Boolean(row.latest)
                          const showDomainBeside = !row.isYou && row.label.toLowerCase() !== row.domain.toLowerCase()

                          const toggleRow = () => {
                            if (row.isYou) return
                            if (isOpen) {
                              setExpandedCompetitor(null)
                            } else {
                              setExpandedCompetitor(row.domain)
                              setExpandedGapLimit(INITIAL_GAP_QUERIES)
                            }
                          }

                          const addedAfterLatest = Boolean(
                            row.competitor?.createdAt
                            && latestCheckCreatedAt
                            && row.competitor.createdAt > latestCheckCreatedAt,
                          )

                          return (
                            <Fragment key={row.isYou ? `you:${row.domain}` : row.domain}>
                              <tr
                                className={cn(
                                  row.isYou ? 'font-semibold' : 'cursor-pointer transition-colors',
                                  isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)',
                                )}
                                onClick={row.isYou ? undefined : toggleRow}
                              >
                                <td className="h-15 pr-4">
                                  <div className="flex min-w-0 items-baseline gap-3">
                                    <span data-quote="" title={row.label} className={cn('truncate text-copy-15 text-primary', row.isYou ? 'font-semibold' : 'font-medium')}>
                                      {row.label}{row.isYou ? ', you' : ''}
                                    </span>
                                    {showDomainBeside ? (
                                      <span data-quote="" className="min-w-0 truncate text-copy-14 font-normal text-secondary">
                                        {row.domain}
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td data-label="Mentioned" className="h-15 pr-4 tabular-nums">
                                  {!hasLatest ? (
                                    <span className="text-copy-14 text-secondary">Not in the latest check</span>
                                  ) : row.mentionRate === null ? (
                                    <span className="text-copy-14 text-secondary">Not measured</span>
                                  ) : (
                                    <span className="inline-flex items-baseline gap-2.5 whitespace-nowrap text-copy-15 text-primary">
                                      <span className={row.isYou ? 'font-semibold' : 'font-medium'}>
                                        {formatPercent(row.mentionRate, RatioUnits.percent)}
                                      </span>
                                      <span className="text-copy-14 font-normal text-secondary">
                                        {(row.latest?.mentionCount ?? latestMentionCount).toLocaleString('en-US')} of {latestAnswered.toLocaleString('en-US')}
                                      </span>
                                    </span>
                                  )}
                                </td>
                                <td data-label="Cited" className="h-15 pr-4 tabular-nums">
                                  {latestCitedBase === 0 ? (
                                    <span className="text-copy-14 text-secondary">Not measured</span>
                                  ) : !hasLatest ? (
                                    <span className="text-copy-14 text-secondary">Not in the latest check</span>
                                  ) : row.citationRate === null ? (
                                    <span className="text-copy-14 text-secondary">Not measured</span>
                                  ) : (
                                    <span className="inline-flex items-baseline gap-2.5 whitespace-nowrap text-copy-15 text-primary">
                                      <span className={row.isYou ? 'font-semibold' : 'font-medium'}>
                                        {formatPercent(row.citationRate, RatioUnits.percent)}
                                      </span>
                                      <span className="text-copy-14 font-normal text-secondary">
                                        {(row.latest?.citationCount ?? latestCitationCount).toLocaleString('en-US')} of {latestCitedBase.toLocaleString('en-US')}
                                      </span>
                                    </span>
                                  )}
                                </td>
                                <td data-label="Share of voice" className="h-15 pr-4 tabular-nums text-copy-15 text-primary">
                                  {row.shareOfVoice !== null ? formatPercent(row.shareOfVoice, RatioUnits.percent) : ''}
                                </td>
                                <td className="h-15 w-11 text-right">
                                  {!row.isYou ? (
                                    <button
                                      type="button"
                                      aria-expanded={isOpen}
                                      aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${row.label}`}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        toggleRow()
                                      }}
                                      className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                    >
                                      <ChevronRight
                                        aria-hidden="true"
                                        className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')}
                                      />
                                    </button>
                                  ) : null}
                                </td>
                              </tr>

                              {isOpen ? (
                                <tr data-opened="" className="border-b border-(--line-row)">
                                  <td colSpan={5} className="pb-6 pt-1 pl-4">
                                    <div className="grid gap-4">
                                      {failedAnswers.length > 0 ? (
                                        <p role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-negative">
                                          <span>Could not load {namedInsteadQueries.length > 0 ? 'every answer' : 'the answers'}.</span>
                                          <button
                                            type="button"
                                            onClick={() => { for (const query of failedAnswers) void query.refetch() }}
                                            className="link text-copy-14"
                                          >
                                            Try again
                                          </button>
                                        </p>
                                      ) : null}
                                      {runDetailQueries.some(q => q.isPending) ? (
                                        <p className="text-copy-14 text-secondary">Loading answers…</p>
                                      ) : namedInsteadQueries.length > 0 ? (
                                        <>
                                          <h3 className="text-copy-15-strong text-primary">Named here and you were not</h3>
                                          <ul className="divide-y divide-(--line-row)">
                                            {namedInsteadQueries.slice(0, expandedGapLimit).map(item => (
                                              <li key={item.query} className="flex min-h-12 items-center justify-between gap-6 py-2">
                                                <span data-quote="" className="min-w-0 flex-1 text-copy-15 text-primary">
                                                  {item.query}
                                                </span>
                                                <span className="shrink-0 text-copy-14 text-secondary">
                                                  {item.engines}
                                                </span>
                                              </li>
                                            ))}
                                          </ul>
                                          {namedInsteadQueries.length > expandedGapLimit ? (
                                            <div className="flex items-center gap-4">
                                              <button
                                                type="button"
                                                onClick={() => setExpandedGapLimit(n => n + INITIAL_GAP_QUERIES)}
                                                className="link text-copy-15-strong"
                                              >
                                                Show {Math.min(INITIAL_GAP_QUERIES, namedInsteadQueries.length - expandedGapLimit)} more
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => setExpandedGapLimit(namedInsteadQueries.length)}
                                                className="link text-copy-15-strong"
                                              >
                                                Show all {namedInsteadQueries.length}
                                              </button>
                                            </div>
                                          ) : null}
                                        </>
                                      ) : failedAnswers.length > 0 ? null : (
                                        <p className="text-copy-15 text-secondary">
                                          {addedAfterLatest
                                            ? 'The next check looks for it'
                                            : 'Never named where you were missing'}
                                        </p>
                                      )}

                                      {canStop && row.competitor ? (
                                        <div className="flex items-center gap-3 pt-1">
                                          <button
                                            type="button"
                                            disabled={removingDomain === row.domain}
                                            onClick={asyncHandler(() => handleStopTracking(row.competitor!))}
                                            className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:opacity-50 pointer-coarse:min-h-11"
                                          >
                                            {removingDomain === row.domain ? 'Stopping…' : 'Stop tracking'}
                                          </button>
                                        </div>
                                      ) : null}
                                    </div>
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : effectiveTab === 'names' ? (
                  <div className="stack-table overflow-x-auto">
                    <table className="w-full table-fixed border-collapse" aria-label="Also named">
                      <thead>
                        <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                          <th scope="col" className="h-11 pr-4 font-normal">Name</th>
                          <th scope="col" className="h-11 w-[220px] pr-4 font-normal">Mentioned</th>
                          {canAdd ? <th scope="col" className="h-11 w-[120px] text-right font-normal"><span className="sr-only">Actions</span></th> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredObservedNames.slice(0, visibleRowsLimit).map((item) => {
                          const rate = latestAnswered > 0 ? (item.answerCount / latestAnswered) * 100 : null
                          return (
                            <tr key={item.name} className="border-b border-(--line-row)">
                              <td className="h-15 pr-4 text-copy-15 font-medium text-primary">
                                <span data-quote="" className="block truncate">{item.name}</span>
                              </td>
                              <td data-label="Mentioned" className="h-15 pr-4 tabular-nums">
                                {rate === null ? (
                                  <span className="text-copy-14 text-secondary">Not measured</span>
                                ) : (
                                  <span className="inline-flex items-baseline gap-2.5 whitespace-nowrap text-copy-15 text-primary">
                                    <span className="font-medium">{formatPercent(rate, RatioUnits.percent)}</span>
                                    <span className="text-copy-14 text-secondary">
                                      {item.answerCount.toLocaleString('en-US')} of {latestAnswered.toLocaleString('en-US')}
                                    </span>
                                  </span>
                                )}
                              </td>
                              {canAdd ? (
                                <td className="h-15 text-right">
                                  <button
                                    type="button"
                                    onClick={() => openAddCompetitorSheet(item.name)}
                                    className="link text-copy-15-strong"
                                  >
                                    Track
                                  </button>
                                </td>
                              ) : null}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="stack-table overflow-x-auto">
                    <table className="w-full table-fixed border-collapse" aria-label="Cited sites">
                      <thead>
                        <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                          <th scope="col" className="h-11 pr-4 font-normal">Site</th>
                          <th scope="col" className="h-11 w-[220px] pr-4 font-normal">Cited</th>
                          <th scope="col" className="h-11 w-11 font-normal"><span className="sr-only">Pages</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredCitedSites.slice(0, visibleRowsLimit).map((site) => {
                          const isOpen = expandedSite === site.domain
                          const own = isOwnDomain(site.domain, projectDomain, project?.ownedDomains ?? [])
                          const knownBrand = domainToBrandName.get(site.domain.toLowerCase())
                          const { answerTotal } = citedSitesData
                          const siteRate = answerTotal > 0 ? (site.count / answerTotal) * 100 : null

                          const toggleSite = () => {
                            if (isOpen) {
                              setExpandedSite(null)
                            } else {
                              setExpandedSite(site.domain)
                              setExpandedSiteLimit(INITIAL_SITE_PATHS)
                            }
                          }

                          return (
                            <Fragment key={site.domain}>
                              <tr
                                className={cn(
                                  'cursor-pointer transition-colors',
                                  own && 'font-semibold',
                                  isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)',
                                )}
                                onClick={toggleSite}
                              >
                                <td className="h-15 pr-4">
                                  <div className="flex min-w-0 items-baseline gap-3">
                                    <span data-quote="" className={cn('truncate text-copy-15 text-primary', own ? 'font-semibold' : 'font-medium')}>
                                      {site.domain}{own ? ', you' : ''}
                                    </span>
                                    {!own && knownBrand && knownBrand.toLowerCase() !== site.domain.toLowerCase() ? (
                                      <span data-quote="" className="min-w-0 truncate text-copy-14 font-normal text-secondary">
                                        {knownBrand}
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td data-label="Cited" className="h-15 pr-4 tabular-nums">
                                  {siteRate === null ? (
                                    <span className="text-copy-14 text-secondary">Not measured</span>
                                  ) : (
                                    <span className="inline-flex items-baseline gap-2.5 whitespace-nowrap text-copy-15 text-primary">
                                      <span className={own ? 'font-semibold' : 'font-medium'}>
                                        {formatPercent(siteRate, RatioUnits.percent)}
                                      </span>
                                      <span className="text-copy-14 font-normal text-secondary">
                                        {site.count.toLocaleString('en-US')} of {answerTotal.toLocaleString('en-US')}
                                      </span>
                                    </span>
                                  )}
                                </td>
                                <td className="h-15 w-11 text-right">
                                  <button
                                    type="button"
                                    aria-expanded={isOpen}
                                    aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${site.domain}`}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      toggleSite()
                                    }}
                                    className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                  >
                                    <ChevronRight
                                      aria-hidden="true"
                                      className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')}
                                    />
                                  </button>
                                </td>
                              </tr>

                              {isOpen ? (
                                <tr data-opened="" className="border-b border-(--line-row)">
                                  <td colSpan={3} className="pb-6 pt-1 pl-4">
                                    {citedUrlsQuery.isPending ? (
                                      <p className="text-copy-14 text-secondary">Loading linked pages…</p>
                                    ) : citedUrlsQuery.isError ? (
                                      <p className="text-copy-14 text-negative">
                                        {extractApiErrorInfo(citedUrlsQuery.error, describeError(citedUrlsQuery.error)).message}
                                      </p>
                                    ) : citedUrlsQuery.data.urls.length === 0 ? (
                                      <p className="text-copy-14 text-secondary">No captured page paths for this site.</p>
                                    ) : (
                                      <div className="grid gap-3">
                                        <p className="text-copy-13 text-secondary">
                                          {`Pages linked in ${customRange ? 'all saved checks' : 'the selected period'}${activeGroupKey === null ? '' : ', in every market'}`}
                                        </p>
                                        <ul className="divide-y divide-(--line-row)">
                                          {citedUrlsQuery.data.urls.slice(0, expandedSiteLimit).map((entry) => {
                                            const href = safeExternalHref(entry.url)
                                            const pathText = urlPathDisplay(entry.url)
                                            return (
                                              <li key={entry.url} className="flex min-h-12 items-center justify-between gap-6 py-2">
                                                {href ? (
                                                  <a
                                                    href={href}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    title={entry.url}
                                                    className="link min-w-0 truncate text-copy-15"
                                                  >
                                                    {pathText}
                                                  </a>
                                                ) : (
                                                  <span title={entry.url} className="min-w-0 truncate text-copy-15 text-primary">
                                                    {pathText}
                                                  </span>
                                                )}
                                                <span className="shrink-0 text-copy-14 tabular-nums text-secondary">
                                                  {entry.answers.toLocaleString('en-US')} {entry.answers === 1 ? 'answer' : 'answers'}
                                                </span>
                                              </li>
                                            )
                                          })}
                                        </ul>
                                        {citedUrlsQuery.data!.urls.length > expandedSiteLimit ? (
                                          <div className="flex items-center gap-4">
                                            <button
                                              type="button"
                                              onClick={() => setExpandedSiteLimit(n => n + INITIAL_SITE_PATHS)}
                                              className="link text-copy-15-strong"
                                            >
                                              Show {Math.min(INITIAL_SITE_PATHS, citedUrlsQuery.data!.urls.length - expandedSiteLimit)} more
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setExpandedSiteLimit(citedUrlsQuery.data!.urls.length)}
                                              className="link text-copy-15-strong"
                                            >
                                              Show all {citedUrlsQuery.data!.urls.length}
                                            </button>
                                          </div>
                                        ) : null}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <ShowMoreRows
                  visibleCount={Math.min(visibleRowsLimit, activeRowCount)}
                  totalCount={activeRowCount}
                  itemLabel={effectiveTab === 'names' ? 'names' : effectiveTab === 'sites' ? 'sites' : 'brands'}
                  initialLimit={INITIAL_VISIBLE_ROWS}
                  buttonRef={showMoreRef}
                  onShowMore={() => setVisibleRowsLimit(n => Math.min(activeRowCount, n + 100))}
                  onShowFewer={() => setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)}
                />
              </section>
            </>
          )}
        </>
      )}

      {canAdd ? (
        <AddCompetitorSheet
          projectName={projectName}
          open={addSheetOpen}
          initialNames={addSheetInitialNames}
          market={addMarket}
          onOpenChange={setAddSheetOpen}
          onAdded={() => void refreshAfterCompetitorMutation()}
          onMarketChanged={() => measurementPlanQuery.refetch()}
        />
      ) : null}

      {undoState ? (
        <div className="toast-viewport" aria-label="Competitor actions">
          <section role="status" aria-live="polite" data-state="open" className="toast-card toast-card-neutral">
            <div className="toast-copy">
              <p className="toast-title">Stopped tracking {undoState.domain}</p>
              <button
                type="button"
                className="toast-action"
                onClick={asyncHandler(handleUndoRemove)}
              >
                Undo
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                if (undoTimerRef.current !== null) {
                  clearTimeout(undoTimerRef.current)
                  undoTimerRef.current = null
                }
                setUndoState(null)
              }}
              className="toast-dismiss"
              aria-label="Dismiss"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </section>
        </div>
      ) : null}
    </div>
  )
}

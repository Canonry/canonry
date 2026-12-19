import { displayPagePath } from './site-health-paths.js'
import { ReportHeading, ReportPager, ReportSort, reportSelect, useReportTable, type ReportColumn } from './GscReportTable.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronDown, ChevronRight, LoaderCircle, Play, RefreshCw, ScanSearch } from 'lucide-react'
import type { MetricTone } from '../../view-models.js'
import { formatPercent, RatioUnits, RunKinds, SiteAuditFactorStatuses, TrendUnits, type SiteAuditFactorSummaryDto, type SiteAuditPageDto, type TrendsResponse } from '@canonry/canonry-contracts'

import { heyClient, isDashboardManagedRunKind, isEmbed, isPublicDemo } from '../../api.js'
import {
  getApiV1ProjectsByNameAgentReadinessOptions,
  getApiV1ProjectsByNameAgentReadinessPagesInfiniteOptions,
  getApiV1ProjectsByNameAgentReadinessTrendOptions,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameTrendsOptions,
} from '@canonry/canonry-api-client/react-query'
import {
  CartesianGrid,
  ComposedChart,
  Line,
  RechartsTooltip,
  ResponsiveContainer,
  XAxis,
  YAxis,
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_TOOLTIP_STYLE,
  CHART_TONE,
  formatObservedInstantLabel,
  formatObservedInstantTick,
  observedInstant,
} from '../shared/ChartPrimitives.js'
import { useAccount } from '../../contexts/account-context.js'
import { MANAGED_SCANS_COPY } from './ManagedSweepStatus.js'
import { addToast } from '../../lib/toast-store.js'
import { Button } from '../ui/button.js'
import { WriteButton } from '../shared/AccessControls.js'
import { Card } from '../ui/card.js'
import {
  DataTablePagination,
  DataTableSearch,
  MiddleTruncatedText,
  urlSearchText,
  useClientTable,
} from '../shared/DataTableControls.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { TrendCard, isTrendFigureInteractive, levelTrendChange, sharedLevelBasis, trendCardPoints, trendSpanLabel, type TrendCardFigure } from '../shared/TrendCard.js'
import { useTriggerSiteAudit } from '../../queries/mutations.js'
import { getRunTrackerState, subscribeRunTracker } from '../../lib/run-tracker-store.js'
import { factorShareOfScoreLabel } from './PageAuditEvidence.js'
import { SITE_HEALTH_CHECK_HELP } from './site-health-check-help.js'
import { formatSweepDay, formatSweepInstant } from '../../lib/format-helpers.js'

/** Read beside the dash in a scorecard row whose scan recorded no share of the score. */
export const FACTOR_SHARE_NOT_RECORDED = 'Not recorded by this scan'
/** Why a score shows no change from the previous scan when that scan scored other sites. */
export const SITES_CHANGED_HELP = 'Not compared with the previous scan, because it scored different sites.'

const PAGES_FETCH_LIMIT = 100
const FACTOR_DRILLDOWN_PAGE_CAP = 12
const EMPTY_SITE_AUDIT_PAGES: SiteAuditPageDto[] = []

function siteAuditPageSearchText(page: Pick<SiteAuditPageDto, 'url'>): string {
  return urlSearchText(page.url)
}

function scoreTone(score: number): MetricTone {
  if (score >= 70) return 'positive'
  if (score >= 40) return 'caution'
  return 'negative'
}

function scoreTextClass(score: number): string {
  return score >= 70 ? 'text-positive-400' : score >= 40 ? 'text-caution-400' : 'text-negative-400'
}

function factorTone(status: SiteAuditFactorSummaryDto['status']): MetricTone {
  return status === SiteAuditFactorStatuses.pass ? 'positive' : status === SiteAuditFactorStatuses.partial ? 'caution' : 'negative'
}

const FACTOR_STATUS_LABELS: Record<SiteAuditFactorSummaryDto['status'], string> = {
  [SiteAuditFactorStatuses.pass]: 'Pass',
  [SiteAuditFactorStatuses.partial]: 'Partial',
  [SiteAuditFactorStatuses.fail]: 'Fail',
}
/**
 * Help beside the Score view's findings table: what each column counts, then
 * the row order. "Worst page" is the API's `status`, the band of the check's
 * lowest-scoring page, which is why it can read Fail beside a passing average.
 */
const FACTOR_STATUS_HELP = 'Score is the check\'s average across scored pages. Worst page is the band of its lowest-scoring page: Fail below 40, Partial 40 to 69, Pass 70 or more. Pages affected counts pages below 70. Checks are listed worst first.'
/** The standalone scorecard's columns (Avg, Status, Share), which the dashboard no longer renders. */
const SCORECARD_STATUS_HELP = 'Score is the average across audited pages. Status reflects the worst page: fail if any page scores below 40, partial if any page scores 40–69, otherwise pass. Share is how much of the site score the factor controls; the shares add up to 100%, and a dash means the scan did not record them.'

const FACTOR_STATUS_RANK: Record<SiteAuditFactorSummaryDto['status'], number> = {
  [SiteAuditFactorStatuses.fail]: 0,
  [SiteAuditFactorStatuses.partial]: 1,
  [SiteAuditFactorStatuses.pass]: 2,
}

/** A check's "Pages affected": the pages scoring below pass (under 70) on it. */
function factorPagesBelowPass(factor: SiteAuditFactorSummaryDto): number {
  return factor.pagesPartial + factor.pagesFailing
}

/**
 * The findings table reads worst first: Fail, then Partial, then Pass; within
 * a band, more pages affected first, then the lower score. Presentation order
 * only, over the API's own rows and counts; ties keep the API's order.
 */
function worstFirst(factors: readonly SiteAuditFactorSummaryDto[]): SiteAuditFactorSummaryDto[] {
  return [...factors].sort((left, right) =>
    FACTOR_STATUS_RANK[left.status] - FACTOR_STATUS_RANK[right.status]
    || factorPagesBelowPass(right) - factorPagesBelowPass(left)
    || left.avgScore - right.avgScore)
}

// The audit engine is gradeless (since v3); canonry bands the 0–100 score into pass/partial/fail.
function statusLabel(score: number): string {
  return score >= 70 ? 'Pass' : score >= 40 ? 'Partial' : 'Fail'
}

/**
 * The x value on the site-score trend is a trend point's `auditedAt` — the
 * moment the audit ran (`new Date().toISOString()` when the snapshot is
 * written), not a day stamp. It is a real instant, so it localizes to the
 * viewer: an audit at 2026-07-20T01:52Z reads "Jul 19" in New York, the day
 * that viewer was actually on. Recharts hands its formatters the raw axis
 * value, so the brand is restored here, at the one place an `auditedAt` enters
 * a date formatter.
 */
function formatAuditedAtTick(value: string): string {
  return formatObservedInstantTick(observedInstant(String(value)))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatAuditedAtLabel(value: any): string {
  return formatObservedInstantLabel(observedInstant(String(value)))
}

const findingColumns: ReportColumn<SiteAuditFactorSummaryDto>[] = [
  { key: 'check', label: 'Check', value: factor => factor.name },
  { key: 'score', label: 'Score', right: true, first: 'asc', value: factor => factor.avgScore },
  { key: 'worst', label: 'Worst page', value: factor => FACTOR_STATUS_RANK[factor.status] },
  { key: 'affected', label: 'Pages affected', right: true, value: factorPagesBelowPass },
]

export function TechnicalAeoSection({
  projectName,
  projectId,
  runId,
  integrated = false,
  scanSummary,
  auditNodes,
  rootHost,
  onInspect,
}: {
  /** Exact addresses present in the parent scan's graph or loaded inventory. */
  rootHost?: string | null
  auditNodes?: ReadonlyMap<string, string>
  onInspect?: (nodeKey: string, factorId: string, url: string, trigger: HTMLButtonElement) => void
  projectName: string
  projectId: string
  /** When supplied, keep every scorecard read pinned to the parent Agent Readiness audit scan. */
  runId?: string | null
  /** Hide duplicate history and run controls when rendered inside Agent Readiness. */
  integrated?: boolean
  /** Omit the repeated numeric score only when this exact scan is already in the header. */
  scanSummary?: { runId: string; showsCoverage: boolean }
}) {
  const { isAdmin, canWrite } = useAccount()
  const managedScanForViewer = isPublicDemo() || (isDashboardManagedRunKind(RunKinds['site-audit']) && !isAdmin)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [expandedFactor, setExpandedFactor] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const effectiveRunId = runId === undefined ? selectedRunId : runId
  const [isManualRefreshing, setIsManualRefreshing] = useState(false)
  const lastAutoRefreshedRun = useRef<string | null>(null)

  const scoreQuery = useQuery(getApiV1ProjectsByNameAgentReadinessOptions({
    client: heyClient,
    path: { name: projectName },
    ...(effectiveRunId ? { query: { runId: effectiveRunId } } : {}),
  }))
  const trendQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessTrendOptions({
      client: heyClient,
      path: { name: projectName },
      query: { limit: 30 },
    }),
    enabled: !integrated,
  })
  // Agent Readiness leads with the score over every scan, from the shared trends read.
  const siteTrendQuery = useQuery({
    ...getApiV1ProjectsByNameTrendsOptions({ client: heyClient, path: { name: projectName }, query: { surface: 'site-health' } }),
    enabled: integrated,
  })
  // The API pages the complete population, not a specific check. Keep the
  // server order across batches so loading another batch cannot skip a URL.
  const pagesInput = {
    client: heyClient,
    path: { name: projectName },
    query: {
      limit: PAGES_FETCH_LIMIT,
      sort: 'score-asc' as const,
      ...(effectiveRunId ? { runId: effectiveRunId } : {}),
    },
  }
  const pagesQuery = useInfiniteQuery({
    ...getApiV1ProjectsByNameAgentReadinessPagesInfiniteOptions(pagesInput),
    initialPageParam: pagesInput,
    getNextPageParam: (last, batches) => {
      const offset = batches.reduce((count, batch) => count + batch.pages.length, 0)
      return last.pages.length && offset < last.total
        ? { path: pagesInput.path, query: { ...pagesInput.query, offset } }
        : undefined
    },
  })
  const auditRunsQuery = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { kind: RunKinds['site-audit'], limit: 10 },
    }),
    enabled: !integrated,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => {
      const hasActiveAudit = query.state.data?.some(
        (run) => run.status === 'queued' || run.status === 'running',
      )
      return hasActiveAudit ? 3000 : 10_000
    },
  })
  const runMutation = useTriggerSiteAudit()
  const trackerState = useSyncExternalStore(subscribeRunTracker, getRunTrackerState, getRunTrackerState)
  const trackedAudit = Object.values(trackerState.runs).find(
    (run) => run.kind === RunKinds['site-audit'] && run.projectId === projectId,
  )
  const auditRuns = auditRunsQuery.data ?? []
  const activeAudit = auditRuns.find((run) => run.status === 'queued' || run.status === 'running')
  const latestAudit = auditRuns.at(-1)
  const auditBusy = runMutation.isPending || Boolean(trackedAudit) || Boolean(activeAudit)
  const auditStatus = runMutation.isPending
    ? 'starting'
    : activeAudit?.status ?? trackedAudit?.lastAnnouncedStatus

  const refreshAll = useCallback(async () => {
    // The trend card is optional on Agent Readiness: refresh it, but a failed read
    // leaves the page working rather than failing the whole retry.
    if (integrated) void siteTrendQuery.refetch()
    const results = await Promise.all([
      scoreQuery.refetch(),
      pagesQuery.refetch(),
      ...(!integrated ? [trendQuery.refetch()] : []),
    ])
    const failed = results.find((result) => result.error)
    if (failed?.error) throw failed.error
    return results[0]
  }, [integrated, pagesQuery.refetch, scoreQuery.refetch, trendQuery.refetch, siteTrendQuery.refetch])

  useEffect(() => {
    if (integrated) return
    if (effectiveRunId) return
    if (!latestAudit || (latestAudit.status !== 'completed' && latestAudit.status !== 'partial')) return
    if (scoreQuery.data?.runId === latestAudit.id || lastAutoRefreshedRun.current === latestAudit.id) return
    lastAutoRefreshedRun.current = latestAudit.id
    void refreshAll().catch((error: unknown) => {
      addToast({
        title: 'Agent Readiness auto-refresh failed',
        detail: error instanceof Error ? error.message : 'Could not load the completed scan.',
        tone: 'negative',
        dedupeKey: `technical-aeo:auto-refresh:${projectName}`,
        dedupeMode: 'replace',
      })
    })
  }, [effectiveRunId, integrated, latestAudit?.id, latestAudit?.status, projectName, refreshAll, scoreQuery.data?.runId])

  const handleManualRefresh = async () => {
    setIsManualRefreshing(true)
    try {
      const scoreResult = await refreshAll()
      addToast({
        title: 'Agent Readiness refreshed',
        detail: auditBusy
          ? 'The scan is still running. This view will refresh again when it finishes.'
          : scoreResult.data?.hasData
            ? `Latest score is ${scoreResult.data.aggregateScore}/100 from ${scoreResult.data.pagesAudited} audited page${scoreResult.data.pagesAudited === 1 ? '' : 's'}.`
            : 'No scan data yet. Run a scan to crawl the sitemap.',
        tone: scoreResult.data?.hasData ? 'positive' : 'caution',
        dedupeKey: `technical-aeo:refresh:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (error) {
      addToast({
        title: 'Agent Readiness refresh failed',
        detail: error instanceof Error ? error.message : 'Could not reload Agent Readiness data.',
        tone: 'negative',
        dedupeKey: `technical-aeo:refresh:${projectName}`,
        dedupeMode: 'replace',
      })
    } finally {
      setIsManualRefreshing(false)
    }
  }

  const startAudit = () => {
    if (!canWrite || isEmbed() || isPublicDemo() || (isDashboardManagedRunKind(RunKinds['site-audit']) && !isAdmin)) return
    runMutation.mutate({ projectName, projectId })
  }
  const auditStatusLabel = auditStatus === 'running'
    ? 'Scan running'
    : auditStatus === 'queued'
      ? 'Scan queued'
      : 'Starting scan'

  const score = !effectiveRunId || scoreQuery.data?.runId === effectiveRunId ? scoreQuery.data : undefined
  const firstBatch = pagesQuery.data?.pages[0]
  const sameScan = integrated && effectiveRunId && score?.runId === effectiveRunId && firstBatch?.runId === effectiveRunId
  const allPages = useMemo(() => pagesQuery.data?.pages.flatMap(batch =>
    batch.runId === score?.runId ? batch.pages : []) ?? EMPTY_SITE_AUDIT_PAGES, [pagesQuery.data, score?.runId])
  // The API pages by overall score. Within the loaded sample, lead with
  // the lowest scores on the selected check, preserving scan order on ties.
  const affected = useMemo(() => expandedFactor ? allPages.flatMap(page => {
    const check = page.status === 'success' && page.factors.find(factor => factor.id === expandedFactor)
    return check && check.score < 70 ? [{ url: page.url, score: check.score }] : []
  }).sort((a, b) => a.score - b.score) : [], [expandedFactor, allPages])
  const examples = useClientTable({
    rows: affected,
    getSearchText: siteAuditPageSearchText,
    pageSize: FACTOR_DRILLDOWN_PAGE_CAP,
  })
  // A later scan batch can insert a worse result ahead of the current page.
  // Reset only when this check's matching pool changes, keeping its search.
  const setExamplesPage = examples.setPage
  useEffect(() => { setExamplesPage(1) }, [examples.totalRows, setExamplesPage])
  const findingsHeading = useRef<HTMLHeadingElement>(null)
  const examplesHeading = useRef<HTMLHeadingElement>(null)
  const findingsFilter = useRef<HTMLSelectElement>(null)
  const hasErrors = (score?.pagesErrored ?? 0) > 0
  const showErrorsOnly = errorsOnly && hasErrors
  const tableSourcePages = useMemo(
    () => showErrorsOnly ? allPages.filter((page) => page.status === 'error') : allPages,
    [allPages, showErrorsOnly],
  )
  const pagesTable = useClientTable({
    rows: tableSourcePages,
    getSearchText: siteAuditPageSearchText,
  })
  const pagesCapped = (firstBatch?.total ?? score?.pagesAudited ?? 0) > allPages.length
  const [band, setBand] = useState('all')
  const findings = useReportTable(worstFirst(score?.factors ?? []).filter(factor =>
    band === 'all' || (band === 'attention' ? factorPagesBelowPass(factor) > 0 : factor.status === band)),
  findingColumns, { search: factor => factor.name })
  function filterFindings(next: string) {
    setBand(next)
    findings.setPage(1)
    setExpandedFactor(null)
  }
  useEffect(() => {
    setErrorsOnly(false)
    // Every check begins closed. Its table row already gives the
    // score, status, and affected-page count needed to choose what to inspect.
    setExpandedFactor(null)
  }, [effectiveRunId, integrated])

  if (scoreQuery.isLoading) {
    return (
      <div className={`flex min-h-40 items-center justify-center gap-2 text-label-14 text-secondary ${integrated ? '' : 'mt-6'}`} role="status">
        <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
        Loading score…
      </div>
    )
  }

  if (scoreQuery.error && !score) {
    return (
      <section
        className={`flex flex-col gap-4 rounded-md border border-negative bg-negative-soft px-5 py-5 sm:flex-row sm:items-center sm:justify-between ${integrated ? '' : 'mt-6'}`}
        role="alert"
      >
        <div className="flex min-w-0 gap-3">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-negative" aria-hidden="true" />
          <div>
            {integrated ? (
              <h3 className="text-heading-14 text-negative">Score could not load</h3>
            ) : (
              <h2 className="text-heading-14 text-negative">Score could not load</h2>
            )}
            <p className="mt-1 text-copy-14 text-secondary">The saved scan could not be read. Try loading it again.</p>
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="shrink-0"
          onClick={() => void handleManualRefresh()}
          disabled={isManualRefreshing}
        >
          <RefreshCw className={`size-4 ${isManualRefreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
          {isManualRefreshing ? 'Trying again…' : 'Try again'}
        </Button>
      </section>
    )
  }

  // Onboarding / empty state — instructional copy is allowed here.
  if (!score || !score.hasData) {
    if (integrated) {
      return (
        <section className="material-base px-5 py-7 text-center">
          <ScanSearch className="mx-auto size-7 text-muted" aria-hidden="true" />
          <h2 className="mt-3 text-heading-16 text-heading">Score unavailable</h2>
          <p className="mx-auto mt-2 max-w-md text-copy-14 text-secondary">
            {managedScanForViewer ? MANAGED_SCANS_COPY : !canWrite || isEmbed()
              ? 'No score is available. Ask the project administrator about the next scan.'
              : 'Run a new Agent Readiness audit scan to calculate page-level findings.'}
          </p>
        </section>
      )
    }
    return (
      <Card className="surface-card mt-6 p-8 text-center">
        <ScanSearch className="mx-auto mb-3 h-8 w-8 text-muted" aria-hidden="true" />
        <h2 className="text-heading-16 text-heading">No Agent Readiness audit scan yet</h2>
        <p className="supporting-copy mx-auto mt-2 max-w-md">
          An Agent Readiness audit scan crawls your sitemap and scores every page for structured data, AI-readable content,
          crawler access, freshness, and more, then rolls it up into one Agent Readiness score.
        </p>
        {!isEmbed() && !managedScanForViewer && (
          <div className="mt-5 flex items-center justify-center gap-3">
            <WriteButton type="button" onClick={startAudit} disabled={auditBusy}>
              {auditBusy ? (
                <LoaderCircle className="mr-1.5 h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Play className="mr-1.5 h-4 w-4" aria-hidden="true" />
              )}
              {auditBusy ? auditStatusLabel : 'Run first scan'}
            </WriteButton>
          </div>
        )}
        {auditBusy ? (
          <p className="mt-3 text-copy-13 text-muted" role="status" aria-live="polite">
            The dashboard will refresh automatically when the scan finishes.
          </p>
        ) : null}
      </Card>
    )
  }

  const deltaLabel = score.deltaScore == null
    ? null
    : `${score.deltaScore >= 0 ? '+' : ''}${score.deltaScore} vs previous`
  const deltaTone: MetricTone = score.trend === 'up' ? 'positive' : score.trend === 'down' ? 'negative' : 'neutral'
  // A previous scan that scored other sites is not compared: say so instead of a change.
  const deltaBadge = deltaLabel
    ? <ToneBadge tone={deltaTone}>{deltaLabel}</ToneBadge>
    : score.deltaUnavailableReason === 'sites-changed'
      ? (
          <span className="inline-flex items-center gap-1">
            <ToneBadge tone="neutral">Sites changed</ToneBadge>
            <InfoTooltip text={SITES_CHANGED_HELP} />
          </span>
        )
      : null

  const scoreInHeader = scanSummary?.runId === score.runId
  const trendPoints = trendQuery.data?.points ?? []
  const trendRows = trendPoints.map((p) => ({ runId: p.runId, date: p.auditedAt, score: p.aggregateScore }))
  const viewingHistorical = runId === undefined && selectedRunId !== null
  const attentionFactorCount = score.factors.filter(
    (factor) => factorPagesBelowPass(factor) > 0,
  ).length
  // `partial` is what a run that hit any crawl budget lands as, which is the
  // normal outcome of a bounded first scan rather than an exceptional one.
  const partialScan = score.runStatus === 'partial'
  const hasAnyRecommendations = score.crossCuttingIssues.some(
    (issue) => issue.topRecommendations.length > 0,
  )
  return (
    <div className={integrated ? '' : 'mt-6'}>
      {/* Hero — aggregate score + sitemap provenance + action */}
      {integrated ? (
        <section className="flex flex-wrap items-center justify-between gap-3">
          <div>
            {/* A crawl that stopped at a budget scored the pages it reached, not
                the site. Labelling that "Agent Readiness score / Pass" is the same claim
                the agent instructions forbid ("never present a bounded first
                scan as a full-site result"), so the label carries the caveat
                rather than leaving it to a separate banner. */}
            {!scoreInHeader && <p className="mb-1 text-copy-14-strong text-secondary">{partialScan ? 'Score so far' : 'Agent Readiness score'}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {scoreInHeader ? <span className="text-label-13 text-secondary">Average page score</span> : <span
                aria-label={partialScan
                  ? `Score so far ${score.aggregateScore} out of 100, from a scan that did not cover the whole site`
                  : `Agent Readiness score ${score.aggregateScore} out of 100`}
                className={`inline-flex items-baseline gap-1 font-mono tabular-nums ${scoreTextClass(score.aggregateScore)}`}
              >
                <span className="text-heading-32">{score.aggregateScore}</span>
                <span className="text-label-14 text-muted">/100</span>
              </span>}
              <ToneBadge tone={scoreTone(score.aggregateScore)}>{statusLabel(score.aggregateScore)}</ToneBadge>
              {partialScan ? <ToneBadge tone="caution">Part of the site</ToneBadge> : null}
              {deltaBadge}
            </div>
            {/* Each site's score, only when the scan covered more than one site.
                The headline above stays the score over every page. */}
            {(score.sites?.length ?? 0) > 1 && (
              <details className="group mt-3">
                <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-button-14 text-secondary outline-none hover:text-heading focus-visible:ring-2 focus-visible:ring-mono-400">
                  <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                  By site
                </summary>
                <table className="mt-2 w-full max-w-xl text-left">
                  <thead>
                    <tr>
                      <th scope="col" className="py-1 pr-4 text-left text-label-12-strong text-muted">Site</th>
                      <th scope="col" className="py-1 pr-4 text-right text-label-12-strong text-muted">Score</th>
                      <th scope="col" className="py-1 text-right text-label-12-strong text-muted">Pages scored</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-default border-t border-default">
                    {(score.sites ?? []).map((site) => (
                      <tr key={site.host}>
                        <th scope="row" className="py-2 pr-4 text-left text-label-14-mono text-heading">{site.host}</th>
                        {site.aggregateScore === null
                          ? <td className="py-2 pr-4 text-right text-label-14 text-secondary">Not scored</td>
                          : <td className={`py-2 pr-4 text-right text-label-14-mono-strong tabular-nums ${scoreTextClass(site.aggregateScore)}`}>{site.aggregateScore}</td>}
                        <td className="py-2 text-right text-label-14 tabular-nums text-secondary">{site.pagesAudited.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </div>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-13 tabular-nums text-secondary">
            {/* "Scored", not "checked": the scan counts strip above already
                says "Pages checked" for every page the scan loaded, which is a
                different number. */}
            <span>{score.pagesAudited} page{score.pagesAudited === 1 ? '' : 's'} scored</span>
            {score.pagesSkipped > 0 && <span>· {score.pagesSkipped} skipped</span>}
            <span aria-hidden="true" className="text-faint">·</span>
            {/* This counts checks with at least one page below pass, while each
                check's Score column is its AVERAGE. Both are true, and "7 checks
                need attention" beside a passing average reads as a
                contradiction unless the unit is named. */}
            {attentionFactorCount > 0 ? (
              <button type="button" className="rounded-sm text-link underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-mono-400"
                onClick={() => {
                  filterFindings('attention')
                  findings.setQuery('')
                  findingsFilter.current?.focus()
                }}>
                {attentionFactorCount} check{attentionFactorCount === 1 ? '' : 's'} with pages below pass
              </button>
            ) : <span>0 checks with pages below pass</span>}
            <InfoTooltip text="The site score is an average. A check needs attention if even one page scores below 70. Worst page shows the lowest result for each check." />
            {score.pagesErrored > 0 && !(scoreInHeader && scanSummary?.showsCoverage) ? (
              <>
                <span aria-hidden="true" className="text-faint">·</span>
                <span className="text-negative">{score.pagesErrored} crawl error{score.pagesErrored === 1 ? '' : 's'}</span>
              </>
            ) : null}
          </p>
        </section>
      ) : (
        <section className="surface-card flex flex-wrap items-start justify-between gap-6 material-base p-6">
        <div className="min-w-0">
          <p className="eyebrow eyebrow-soft">{viewingHistorical ? 'Agent Readiness history' : 'Agent Readiness'}</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-3">
            <span className={`text-heading-40 tabular-nums ${scoreTextClass(score.aggregateScore)}`}>
              {score.aggregateScore}
            </span>
            <span className="text-label-18 text-muted">/ 100</span>
            <ToneBadge tone={scoreTone(score.aggregateScore)}>{statusLabel(score.aggregateScore)}</ToneBadge>
            {deltaBadge}
            {auditBusy ? <ToneBadge tone="neutral">{auditStatusLabel}</ToneBadge> : null}
          </div>
          <p className="supporting-copy mt-2 tabular-nums">
            {score.pagesDiscovered} URL{score.pagesDiscovered === 1 ? '' : 's'} in sitemap · {score.pagesAudited} audited · {score.pagesSkipped} skipped · {score.pagesErrored} errored
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-copy-13 text-muted">
            <span className="text-faint">Sitemap:</span>
            <a
              href={score.sitemapUrl ?? '#'}
              target="_blank"
              rel="noreferrer"
              className="max-w-[22rem] truncate text-secondary underline decoration-mono-700 underline-offset-2 hover:text-strong"
            >
              {score.sitemapUrl}
            </a>
            <InfoTooltip text="Every scan re-reads this sitemap, so pages you add or remove are picked up on the next run. Discovered/audited counts and the score reflect the sitemap at the time of the latest run. Override it with `canonry agent-readiness run <project> --sitemap-url <url>`." />
          </p>
          {score.auditedAt ? (
            <p className="mt-0.5 text-copy-13 text-faint">Scanned {formatSweepInstant(score.auditedAt)}</p>
          ) : null}
          {auditBusy ? (
            <p className="mt-1 text-copy-13 text-muted" role="status" aria-live="polite">
              Results refresh automatically when this scan finishes.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {runId === undefined && trendPoints.length > 1 ? (
            <select
              aria-label="View an Agent Readiness audit scan"
              value={selectedRunId ?? ''}
              onChange={(event) => setSelectedRunId(event.target.value || null)}
              className="min-h-11 rounded-md border border-base bg-bg px-3 text-label-14 text-strong focus:outline-none focus-visible:ring-1 focus-visible:ring-mono-600"
            >
              <option value="">Latest Agent Readiness audit scan</option>
              {[...trendPoints].reverse().slice(1).map((point) => (
                <option key={point.runId} value={point.runId}>
                  {formatSweepDay(point.auditedAt)} · {point.aggregateScore}/100
                </option>
              ))}
            </select>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={() => void handleManualRefresh()} disabled={isManualRefreshing}>
            <RefreshCw className={`mr-1.5 h-4 w-4 ${isManualRefreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
            {isManualRefreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
          {!isEmbed() && !managedScanForViewer && (
            <WriteButton type="button" size="sm" onClick={startAudit} disabled={auditBusy}>
              {auditBusy ? (
                <LoaderCircle className="mr-1.5 h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Play className="mr-1.5 h-4 w-4" aria-hidden="true" />
              )}
              {auditBusy ? auditStatusLabel : 'Re-run scan'}
            </WriteButton>
          )}
        </div>
      </section>
      )}

      {/* Trend */}
      {!integrated && trendRows.length >= 2 ? (
        <section className="page-section-divider">
          <div className="section-head">
            <p className="eyebrow eyebrow-soft">Trend</p>
            <h2>Agent Readiness score over time</h2>
          </div>
          <div className="mt-3 h-56">
            <p className="sr-only">
              Agent Readiness scores range from {Math.min(...trendRows.map((row) => row.score))} to {Math.max(...trendRows.map((row) => row.score))} across {trendRows.length} scans. Use the scan selector to inspect a previous scorecard.
            </p>
            <div className="h-full" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={trendRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={CHART_AXIS_TICK}
                  tickLine={false}
                  axisLine={{ stroke: CHART_AXIS_STROKE }}
                  tickFormatter={formatAuditedAtTick}
                  minTickGap={24}
                />
                <YAxis
                  domain={[0, 100]}
                  ticks={[0, 25, 50, 75, 100]}
                  tick={CHART_AXIS_TICK}
                  tickLine={false}
                  axisLine={false}
                  width={32}
                />
                <RechartsTooltip
                  {...CHART_TOOLTIP_STYLE}
                  cursor={{ stroke: CHART_AXIS_STROKE, strokeWidth: 1 }}
                  labelFormatter={formatAuditedAtLabel}
                  formatter={(value) => [`${value}/100`, 'Agent Readiness score']}
                />
                <Line
                  type="monotone"
                  dataKey="score"
                  name="score"
                  stroke={CHART_TONE.positive}
                  strokeWidth={2.5}
                  dot={{ r: 2.5, fill: CHART_TONE.positive, strokeWidth: 0 }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
            </div>
          </div>
        </section>
      ) : null}

      {/* Factor scorecard — expandable rows reveal which pages fail + how to fix */}
      <section className={integrated ? 'readiness-report pt-5' : 'page-section-divider'}>
        {integrated ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5">
                <h3 tabIndex={-1} ref={findingsHeading} className="scroll-mt-20 text-heading-16 text-heading">Findings</h3>
                <InfoTooltip text={FACTOR_STATUS_HELP} />
                <span className="text-label-13 text-secondary tabular-nums" role="status">
                  {findings.hasQuery || band !== 'all'
                    ? `${findings.totalRows} of ${score.factors.length}`
                    : `${findings.totalRows} ${findings.totalRows === 1 ? 'check' : 'checks'}`}
                </span>
              </div>
              <p className="mt-1 max-w-2xl text-copy-13 text-secondary">
                {hasAnyRecommendations
                  ? 'Select a check to see affected pages and recommended fixes.'
                  : 'Select a check to see affected pages and score details.'}
              </p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Filter findings">
              <DataTableSearch className="w-full sm:w-60" value={findings.query} label="Search checks" placeholder="Search checks"
                onChange={query => { findings.setQuery(query); setExpandedFactor(null) }} />
              <select ref={findingsFilter} aria-label="Filter checks by worst page" className={reportSelect} value={band}
                onChange={event => filterFindings(event.target.value)}>
                <option value="all">All checks</option>
                <option value="attention">Needs attention</option>
                {Object.entries(FACTOR_STATUS_LABELS).map(([value, label]) =>
                  <option key={value} value={value}>Worst page · {label}</option>)}
              </select>
              <ReportSort {...findings} className="readiness-sort" />
              {(band !== 'all' || findings.hasQuery || findings.order) && (
                <Button size="sm" variant="ghost" onClick={() => {
                  filterFindings('all')
                  findings.setQuery('')
                  findings.sort(undefined)
                }}>Reset</Button>
              )}
            </div>
          </div>
        ) : (
          <div className="section-head">
            <p className="eyebrow eyebrow-soft">Scorecard</p>
            <div className="flex items-center gap-1.5">
              <h2>Ranking factors</h2>
              <InfoTooltip text={SCORECARD_STATUS_HELP} />
            </div>
          </div>
        )}
        <div className={`evidence-table-wrap mt-3 ${integrated ? 'report-table-wrap' : ''}`}>
          <table className={`evidence-table ${integrated ? 'site-health-table readiness-table' : ''}`}>
            <thead>
              <tr>
                {integrated ? findingColumns.map(column => (
                  <ReportHeading column={column} key={column.key} {...findings} />
                )) : (
                  <>
                    <th>Factor</th>
                    <th className="text-right">Share</th>
                    <th className="text-right">Avg</th>
                    <th>Status</th>
                    <th>Pass / Partial / Fail</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {(integrated ? findings.rows : score.factors).map((f) => {
                const expanded = expandedFactor === f.id
                const issue = score.crossCuttingIssues.find((c) => c.factorId === f.id)
                const belowPass = expanded ? examples.rows : []
                const belowPassTotal = factorPagesBelowPass(f)
                const auditedFactorPages = f.pagesPassing + belowPassTotal
                const hasRecommendations = Boolean(issue?.topRecommendations.length)
                const hasTwoDetailColumns = hasRecommendations && belowPassTotal > 0
                return (
                  <Fragment key={f.id}>
                    <tr className={expanded ? 'bg-surface-subtle' : undefined}>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            className="flex min-h-8 w-full items-center gap-2 text-left text-copy-14-strong text-strong outline-none hover:text-primary focus-visible:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mono-400 pointer-coarse:min-h-11"
                            aria-expanded={expanded}
                            onClick={() => {
                              examples.setQuery('')
                              setExpandedFactor(expanded ? null : f.id)
                            }}
                          >
                            {expanded
                              ? <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden="true" />
                              : <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden="true" />}
                            {f.name}
                          </button>
                          {SITE_HEALTH_CHECK_HELP[f.id] && <InfoTooltip text={SITE_HEALTH_CHECK_HELP[f.id]!} placement="bottom" />}
                        </div>
                      </td>
                      {!integrated ? (
                        <td className="text-right tabular-nums text-muted">
                          {/* The recorded share of the site score, never the weight: weights are relative and add up to 111. */}
                          {typeof f.sharePct === 'number' ? formatPercent(f.sharePct, RatioUnits.percent) : (
                            <>
                              <span aria-hidden="true">{formatPercent(null)}</span>
                              <span className="sr-only">{FACTOR_SHARE_NOT_RECORDED}</span>
                            </>
                          )}
                        </td>
                      ) : null}
                      <td data-label="Score" className="text-right tabular-nums text-primary">
                        <span>{f.avgScore}{integrated ? <span className="text-label-13 text-secondary">/100</span> : null}</span>
                      </td>
                      <td data-label="Worst page"><ToneBadge tone={factorTone(f.status)}>{FACTOR_STATUS_LABELS[f.status]}</ToneBadge></td>
                      {integrated ? (
                        <td data-label="Pages affected" className={`text-right tabular-nums ${belowPassTotal > 0 ? 'text-strong' : 'text-muted'}`}>
                          <span>{belowPassTotal}<span className="text-label-13 text-secondary"> of {auditedFactorPages}</span></span>
                        </td>
                      ) : (
                        <td className="tabular-nums text-secondary">
                          <span className="text-positive-400">{f.pagesPassing}</span>
                          {' / '}
                          <span className="text-caution-400">{f.pagesPartial}</span>
                          {' / '}
                          <span className="text-negative-400">{f.pagesFailing}</span>
                        </td>
                      )}
                    </tr>
                    {expanded ? (
                      <tr className="bg-surface-subtle">
                        <td colSpan={integrated ? 4 : 5} className="px-4 pb-5 pt-0">
                          <div className={`grid gap-5 border-t border-subtle pt-4 ${hasTwoDetailColumns ? '@min-[52rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : ''}`}>
                            {hasRecommendations && issue ? (
                              <section aria-labelledby={`technical-finding-${f.id}-fixes`}>
                                <h4 id={`technical-finding-${f.id}-fixes`} className="text-heading-14 text-heading">
                                  Recommended fixes
                                </h4>
                                <ol className="mt-2 list-decimal space-y-1.5 pl-5 marker:text-muted">
                                  {issue.topRecommendations.map((rec, i) => (
                                    <li key={i} className="pl-1 text-label-14 text-secondary">{rec}</li>
                                  ))}
                                </ol>
                                {integrated && typeof f.sharePct === 'number' ? (
                                  <p className="mt-3 text-copy-13 text-muted">{factorShareOfScoreLabel(f.sharePct, 'site')}</p>
                                ) : null}
                              </section>
                            ) : belowPassTotal === 0 ? (
                              <p className="text-copy-14 text-secondary">Every audited page passes this check.</p>
                            ) : null}

                            {belowPassTotal > 0 ? (
                              <section aria-labelledby={`technical-finding-${f.id}-pages`}>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <h4 ref={examplesHeading} tabIndex={-1} id={`technical-finding-${f.id}-pages`} className="scroll-mt-20 text-heading-14 text-heading">
                                    Affected pages ({belowPassTotal})
                                  </h4>
                                  {integrated && (affected.length > 1 || examples.hasQuery) && (
                                    <DataTableSearch className="min-w-0 max-w-full sm:w-56" label="Search loaded affected pages"
                                      placeholder="Find a loaded URL" value={examples.query} onChange={examples.setQuery} />
                                  )}
                                </div>
                                {integrated && pagesQuery.isLoading ? (
                                  <div className="mt-3 flex items-center gap-2 text-label-14 text-secondary" role="status">
                                    <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                                    Loading affected pages…
                                  </div>
                                ) : integrated && pagesQuery.error && !pagesQuery.data ? (
                                  <div className="mt-3" role="alert">
                                    <p className="text-copy-14-strong text-negative">Affected pages could not load</p>
                                    <p className="mt-1 text-copy-14 text-secondary">Try loading the affected pages again.</p>
                                    <Button
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      className="mt-3"
                                      onClick={() => void pagesQuery.refetch()}
                                      disabled={pagesQuery.isFetching}
                                    >
                                      {pagesQuery.isFetching ? (
                                        <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                                      ) : (
                                        <RefreshCw className="size-4" aria-hidden="true" />
                                      )}
                                      {pagesQuery.isFetching ? 'Retrying affected pages…' : 'Retry affected pages'}
                                    </Button>
                                  </div>
                                ) : examples.hasQuery && examples.totalRows === 0 ? (
                                  <p role="status" className="mt-2 text-copy-14 text-secondary">No loaded pages match this search.</p>
                                ) : belowPass.length > 0 ? (
                                  <ul className="mt-2 space-y-1.5">
                                    {belowPass.map(row => {
                                      const node = sameScan ? auditNodes?.get(row.url) : undefined
                                      const url = safeExternalUrl(row.url)
                                      return (
                                        <li key={row.url} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-label-14">
                                          <span className={`w-6 shrink-0 text-right font-mono tabular-nums ${scoreTextClass(row.score)}`}>{row.score}</span>
                                          {url ? (
                                            <a href={url} target="_blank" rel="noreferrer" title={row.url} aria-label={row.url}
                                              className="min-w-0 flex-1 basis-40 text-link [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-mono-400">
                                              {displayPagePath(row.url, rootHost)}
                                            </a>
                                          ) : <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{row.url}</span>}
                                          {node && onInspect && (
                                            <button type="button" aria-label={`Inspect ${row.url} in this scan`} onClick={event => onInspect(node, f.id, row.url, event.currentTarget)}
                                              className="ml-auto min-h-8 rounded-sm text-button-14 text-primary underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-mono-400">
                                              Inspect
                                            </button>
                                          )}
                                        </li>
                                      )
                                    })}
                                  </ul>
                                ) : (
                                  <p className="mt-2 text-copy-14 text-secondary">Page details are not available in the loaded page sample.</p>
                                )}
                                {examples.totalRows > 0 && (examples.totalPages > 1 || examples.totalRows < belowPassTotal || examples.hasQuery) && (
                                  <DataTablePagination page={examples.page} pageSize={examples.pageSize} visibleRows={examples.rows.length}
                                    totalRows={examples.totalRows} itemLabel={examples.hasQuery ? 'matching pages' : 'loaded examples'} onPageChange={page => {
                                      examples.setPage(page)
                                      examplesHeading.current?.focus({ preventScroll: true })
                                      examplesHeading.current?.scrollIntoView?.({ block: 'start' })
                                    }} />
                                )}
                                {pagesCapped && firstBatch && (
                                  <p className="mt-2 text-copy-13 text-secondary">
                                    {allPages.length} of {firstBatch.total} scan records loaded. Lowest check scores first.
                                  </p>
                                )}
                                {sameScan && pagesQuery.hasNextPage && affected.length < belowPassTotal && (
                                  <div className="mt-2">
                                    {pagesQuery.isFetchNextPageError && <p role="alert" className="mb-2 text-copy-14 text-negative">Could not load the next pages. The current examples are still available.</p>}
                                    <Button size="sm" variant="secondary" disabled={pagesQuery.isFetchingNextPage} onClick={() => void pagesQuery.fetchNextPage()}>
                                      {pagesQuery.isFetchingNextPage ? 'Loading more pages…' : pagesQuery.isFetchNextPageError ? 'Retry more pages' : 'Load more scan pages'}
                                    </Button>
                                  </div>
                                )}
                              </section>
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
        {integrated && (findings.totalRows === 0 ? (
          <p role="status" className="report-empty">No checks match these filters.</p>
        ) : (
          <ReportPager {...findings} label="checks" visibleRows={findings.rows.length} setPage={page => {
            findings.setPage(page)
            findingsHeading.current?.focus({ preventScroll: true })
            findingsHeading.current?.scrollIntoView?.({ block: 'start' })
          }} />
        ))}
      </section>

      {integrated ? <SiteHealthTrend trend={siteTrendQuery.data} /> : null}

      {/* Opportunities — one structured block per cross-cutting factor */}
      {!integrated && score.crossCuttingIssues.length > 0 ? (
        <section className="page-section-divider">
          <div className="section-head">
            <p className="eyebrow eyebrow-soft">Opportunities</p>
            <div className="flex items-center gap-1.5">
              <h2>Prioritized fixes</h2>
              <InfoTooltip text="Factors scoring below pass across the most pages, ranked by site-wide impact. Fixing one of these typically lifts many pages at once." />
            </div>
          </div>
          <div className="mt-3 divide-y divide-mono-800/60 overflow-hidden material-base">
            {score.crossCuttingIssues.map((issue) => {
              return (
                <div key={issue.factorId} className="p-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-label-14-strong text-heading">{issue.factorName}</span>
                    <ToneBadge tone={scoreTone(issue.avgScore)}>{statusLabel(issue.avgScore)}</ToneBadge>
                    <span className="text-label-12 tabular-nums text-muted">
                      avg {issue.avgScore} · affects {issue.affectedPages} of {issue.totalPages} pages ({formatPercent(issue.affectedPct, RatioUnits.percent)})
                    </span>
                  </div>
                  {issue.topRecommendations.length > 0 ? (
                    <ul className="mt-2 space-y-1">
                      {issue.topRecommendations.map((rec, i) => (
                        <li key={i} className="flex gap-2 text-label-14 text-secondary">
                          <span className="select-none text-faint">→</span>
                          <span>{rec}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {/* Per-page breakdown */}
      {!integrated ? (
      <section className="page-section-divider">
        <div className="section-head section-head-inline">
          <div>
            <p className="eyebrow eyebrow-soft">Pages</p>
            <h2>Per-page breakdown</h2>
          </div>
          {hasErrors ? (
            <div className="segmented" role="group" aria-label="Filter pages">
              <button
                type="button"
                onClick={() => {
                  setErrorsOnly(false)
                  pagesTable.setPage(1)
                }}
                aria-pressed={!showErrorsOnly}
                className={`segmented-option min-h-11 tabular-nums ${!showErrorsOnly ? 'segmented-option-active' : ''}`}
              >
                All {score.pagesAudited}
              </button>
              <button
                type="button"
                onClick={() => {
                  setErrorsOnly(true)
                  pagesTable.setPage(1)
                }}
                aria-pressed={showErrorsOnly}
                className={`segmented-option min-h-11 tabular-nums ${showErrorsOnly ? 'segmented-option-active text-negative' : ''}`}
              >
                Errors {score.pagesErrored}
              </button>
            </div>
          ) : null}
        </div>
        {allPages.length > 0 ? (
          <DataTableSearch
            value={pagesTable.query}
            onChange={pagesTable.setQuery}
            label="Filter audited page URLs"
            placeholder="Filter page URL or query parameters"
            className="mt-3 max-w-md"
          />
        ) : null}
        {pagesTable.totalRows === 0 ? (
          <p className="report-empty">
            {pagesTable.hasQuery ? 'No pages match this filter.' : 'No pages recorded.'}
          </p>
        ) : (
          <>
            <div className="evidence-table-wrap mt-3">
              <table className="evidence-table">
                <thead>
                  <tr>
                    <th className="text-right">Score</th>
                    <th>Status</th>
                    <th className="w-full">URL</th>
                  </tr>
                </thead>
                <tbody>
                  {pagesTable.rows.map((p: SiteAuditPageDto) => (
                    <tr key={p.url}>
                      <td className="text-right tabular-nums">
                        {p.status === 'error'
                          ? <span className="inline-flex items-center gap-1 text-negative-400"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />err</span>
                          : <span className={scoreTextClass(p.overallScore)}>{p.overallScore}</span>}
                      </td>
                      <td>{p.status === 'error' ? <ToneBadge tone="negative">Error</ToneBadge> : <ToneBadge tone={scoreTone(p.overallScore)}>{statusLabel(p.overallScore)}</ToneBadge>}</td>
                      <td className="w-full max-w-0">
                        <a href={p.url} target="_blank" rel="noreferrer" className="block truncate text-neutral hover:text-heading" title={p.status === 'error' ? p.error ?? p.url : p.url}>
                          <MiddleTruncatedText
                            value={p.url}
                            headLength={54}
                            tailLength={20}
                            title={p.status === 'error' ? p.error ?? p.url : p.url}
                          />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <DataTablePagination
              page={pagesTable.page}
              pageSize={pagesTable.pageSize}
              visibleRows={pagesTable.rows.length}
              totalRows={pagesTable.totalRows}
              onPageChange={pagesTable.setPage}
              itemLabel={pagesTable.hasQuery ? 'matches' : 'rows'}
            />
            {pagesCapped ? (
              <p className="mt-2 text-copy-13 text-faint">Showing the worst {allPages.length} of {score.pagesAudited} audited pages.</p>
            ) : null}
          </>
        )}
      </section>
      ) : null}
    </div>
  )
}

/**
 * The Agent Readiness trend card: the score and pages checked over every
 * scan, each with its change since the first scan in the window. Shown once
 * there are two scans; with one there is no trend, and the score above
 * already says everything.
 */
function SiteHealthTrend({ trend }: { trend: TrendsResponse | undefined }) {
  const [selected, setSelected] = useState('score')
  const group = trend?.groups.find((g) => g.key === 'site-health')
  if (!group) return null
  const figures: TrendCardFigure[] = group.figures.map((figure) => ({
    key: figure.key,
    label: figure.label,
    value: figure.value === null ? '\u2014' : figure.value.toLocaleString(),
    detail: figure.unit === TrendUnits.score && figure.value !== null ? '/100' : undefined,
    change: levelTrendChange(figure.change, figure.unit),
    series: trendCardPoints(figure),
  }))
  const score = group.figures.find((figure) => figure.key === 'score')
  const first = score?.series[0]
  const last = score?.series.at(-1)
  if (!first || !last || !figures.some((figure) => figure.key === 'score' && isTrendFigureInteractive(figure))) return null
  return (
    <section aria-label="Agent Readiness over time" className="border-b border-default py-5">
      <TrendCard
        name="Agent Readiness figures"
        groups={[{ key: 'site-health', label: 'Every scan', basis: sharedLevelBasis(group.figures), figures }]}
        selected={[selected]}
        onSelect={setSelected}
        cadence="scan"
        instants
        span={trendSpanLabel(first, last)}
      />
    </section>
  )
}

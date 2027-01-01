import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronRight, Gauge, LoaderCircle } from 'lucide-react'
import {
  describeSiteCrawlTermination,
  formatPercent,
  RatioUnits,
  RunKinds,
  RunStatuses,
  SITE_AUDIT_MAX_PAGE_LIMIT,
  SITE_CRAWL_GRAPH_MAX_EDGES,
  SITE_CRAWL_GRAPH_MAX_NODES,
  type SiteAuditFactorSummaryDto,
  type SiteAuditIssueDto,
  type SiteAuditIssuePageDto,
  type SiteAuditIssuesResponseDto,
  type SiteAuditPageDto,
  type SiteCrawlDeadLinkDto,
  type SiteCrawlDeadLinksResponseDto,
  type SiteCrawlGraphEdgeDto,
  type SiteCrawlGraphNodeDto,
  type SiteCrawlPageDto,
  type SiteHealthReason,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameAgentReadinessChanges,
  getApiV1ProjectsByNameAgentReadinessDeadLinks,
  getApiV1ProjectsByNameAgentReadinessIssues,
  getApiV1ProjectsByNameAgentReadinessIssuesByIssueIdPages,
  getApiV1ProjectsByNameAgentReadinessPages,
} from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameAgentReadinessCrawlOptions,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesAuditOptions,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteOptions,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesOptions,
  getApiV1ProjectsByNameAgentReadinessGraphOptions,
  getApiV1ProjectsByNameAgentReadinessOptions,
  getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressOptions,
  getApiV1ProjectsByNameAgentReadinessRunsOptions,
  getApiV1ProjectsByNameAgentReadinessTrendOptions,
  getApiV1ProjectsByNameOptions,
} from '@canonry/canonry-api-client/react-query'

import { ApiError, heyClient, isDashboardManagedRunKind, isEmbed, isPublicDemo } from '../../api.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useAccount } from '../../contexts/account-context.js'
import { usePublishAeroView } from '../../contexts/aero-view-context.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { plainFactorName, UNASSIGNED_FACTOR_PLAIN_NAME } from '../../lib/audit-words.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { PAGE_BUDGET_PRESETS } from '../../lib/site-audit-page-budget.js'
import { scanSiteChoices, toggleSite } from '../../lib/site-audit-sites.js'
import { cn } from '../../lib/utils.js'
import { useTriggerSiteAudit } from '../../queries/mutations.js'
import { STATIC_VISIBILITY_STALE_MS } from '../../queries/query-client.js'
import { WriteButton } from '../shared/AccessControls.js'
import { formatObservedInstantLabel, observedInstant } from '../shared/ChartPrimitives.js'
import { DataTableSearch, ShowMoreRows } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PHONE_ROW, PHONE_ROW_ARROW, PHONE_ROW_FACT, PHONE_ROW_NAME, PHONE_ROW_NAME_BESIDE_ARROW } from '../shared/phone-rows.js'
import { PageHead } from './page-head.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { Field, Fields, Saves, Tick, Ticks } from '../shared/SettingRows.js'
import { CountTabs } from '../shared/CountTabs.js'
import { readinessFixes } from '../../lib/opportunities.js'
import { ReadinessFixesTable } from './ReadinessFixes.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { MANAGED_SCANS_COPY, ManagedSweepStatus } from './ManagedSweepStatus.js'
import { PageAuditEvidence } from './PageAuditEvidence.js'
import {
  siteGraphStatusDescription,
  siteGraphStatusLegendLabel,
  siteGraphVisualState,
  type SiteGraphVisualState,
} from './site-graph-sigma.js'
import { displayPagePath, otherSiteAddress, siteHostFromUrl, siteOfUrl } from './site-health-paths.js'
import { FACTOR_SHARE_NOT_RECORDED, SITES_CHANGED_HELP, TechnicalAeoSection } from './TechnicalAeoSection.js'

export const PAGE_INTERNAL_LINKS_HELP = 'Observed links to and from this page in the selected scan.'

export function emptyLinkCopy(
  direction: 'inbound' | 'outbound',
  hiddenTemplateCount: number,
  truncated: boolean,
): string {
  if (hiddenTemplateCount === 0) {
    return direction === 'inbound' ? 'Nothing links to this page.' : 'This page links to nothing.'
  }
  const lead = direction === 'inbound'
    ? 'No links in the page text point here.'
    : 'No links in the page text lead away from here.'
  const noun = `${numberFormatter.format(hiddenTemplateCount)} menu and footer link${hiddenTemplateCount === 1 ? '' : 's'}`
  const hidden = truncated
    ? `At least ${numberFormatter.format(hiddenTemplateCount)} menu and footer links hidden.`
    : `${noun} hidden.`
  return `${lead} ${hidden}`
}

type PrimaryView = 'score' | 'pages'
type ListTabId = 'fix' | 'look' | 'fixed' | 'checks' | 'pages' | 'out' | 'dead'

const INITIAL_LIST_ROWS = 10
const FIRST_FIXES = 5
const INITIAL_OPENED_PAGES = 8
const INITIAL_DEAD_LINK_SOURCES = 4
const MAX_CURSOR_PAGES = 60
const SCAN_HISTORY_LIMIT = 20
const INVENTORY_LIMIT = 200
const GRAPH_NODE_LIMIT = SITE_CRAWL_GRAPH_MAX_NODES
const GRAPH_EDGE_LIMIT = SITE_CRAWL_GRAPH_MAX_EDGES

const numberFormatter = new Intl.NumberFormat('en-US')

const PAGES_TO_READ_OPTIONS: readonly { value: string; label: string; numeric: number | null }[] = [
  { value: 'whole', label: 'The whole site', numeric: null },
  { value: '100', label: '100', numeric: 100 },
  { value: '500', label: '500', numeric: 500 },
  { value: '2500', label: '2,500', numeric: 2_500 },
  { value: '10000', label: '10,000', numeric: 10_000 },
]

const UNLISTED_REASON_LABELS: Record<SiteHealthReason, string> = {
  indexable: 'Indexable',
  noindex: 'The page asks to stay out',
  'canonical-to-other': 'It names another page as the original',
  'redirect-terminal': 'It sends visitors to another page',
  'robots-disallow': 'robots.txt blocks it',
  'non-html': 'Not a web page',
  'fetch-error': 'It could not be read',
  'not-fetched': 'It was not read',
  unknown: 'Not known',
}

function unlistedReasonLabel(reason: string | undefined): string {
  if (!reason) return UNLISTED_REASON_LABELS.unknown
  return UNLISTED_REASON_LABELS[reason as SiteHealthReason] ?? UNLISTED_REASON_LABELS.unknown
}

function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text
}

function metricValue(value: number | null | undefined): string {
  return value == null ? 'Not available' : numberFormatter.format(value)
}

function scoreBandLabel(score: number): 'Good' | 'Needs work' | 'Poor' {
  const rounded = Math.round(score)
  if (rounded >= 80) return 'Good'
  if (rounded >= 60) return 'Needs work'
  return 'Poor'
}

function formatIssueFinding(message: string): string {
  return message.replace(/\s+\u2014\s+/g, ': ').replace(/\.$/, '')
}

function issueIdentityKey(issue: Pick<SiteAuditIssueDto, 'source' | 'factorId' | 'code'>): string {
  return `${issue.source}\u001F${issue.factorId ?? ''}\u001F${issue.code}`
}

function formatMonDay(iso: string | null | undefined): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return formatObservedInstantLabel(observedInstant(parsed.toISOString()))
}

function pageDepthLabel(depth: number | null): string {
  if (depth === 0) return 'Home page'
  if (depth == null) return 'Not reached'
  return `${depth} ${depth === 1 ? 'click' : 'clicks'}`
}

function pageDisplayCell(
  url: string,
  fallbackPath: string,
  rootHost: string | null,
  siteHosts: readonly string[],
): string {
  const other = otherSiteAddress(url, rootHost, siteHosts)
  if (other) return `${other.site}${other.path}`
  return displayPagePath(url, rootHost) || fallbackPath || '/'
}

const SECTION_SINGLE_SEGMENTS = new Set(['blog', 'products', 'collections', 'pages'])

function pageSectionName(node: { url: string; path: string }, rootHost: string | null): string {
  const site = siteOfUrl(node.url)
  const rootBare = rootHost ? rootHost.replace(/^www\./i, '').toLowerCase() : null
  if (site && rootBare && site !== rootBare) {
    return site
  }
  const cleanPath = (node.path || '/').split('?')[0] ?? '/'
  const segments = cleanPath.split('/').filter(Boolean)
  if (segments.length === 0) return 'Top pages'
  if (segments.length > 1 || SECTION_SINGLE_SEGMENTS.has(segments[0]!.toLowerCase())) {
    return `/${segments[0]}`
  }
  return 'Top pages'
}

function queryErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as { code?: unknown; error?: unknown }
  if (typeof candidate.code === 'string') return candidate.code
  if (candidate.error && typeof candidate.error === 'object') {
    const nested = candidate.error as { code?: unknown }
    return typeof nested.code === 'string' ? nested.code : null
  }
  return null
}

function isForbiddenError(error: unknown): boolean {
  if (error instanceof ApiError && error.statusCode === 403) return true
  if (queryErrorCode(error) === 'FORBIDDEN') return true
  if (error && typeof error === 'object' && 'statusCode' in error && (error as { statusCode?: unknown }).statusCode === 403) {
    return true
  }
  return false
}

function isActiveSiteAuditPhase(phase: string | undefined): boolean {
  return phase === 'queued' || phase === 'discovering' || phase === 'checking' || phase === 'arranging-map'
}

function isTerminalSiteAuditPhase(phase: string | undefined): boolean {
  return phase === 'completed' || phase === 'partial' || phase === 'failed' || phase === 'cancelled'
}

function deferScanEvidence(input: {
  unpublished: boolean
  active: boolean
  pending: boolean
  needsAuthority: boolean
  failedRead: boolean
}): boolean {
  return input.unpublished || input.active || input.pending || (input.needsAuthority && input.failedRead)
}

function movedSiteHosts(requestedRootUrl: string | null, effectiveRootUrl: string | null): {
  requested: string
  effective: string
} | null {
  if (!requestedRootUrl || !effectiveRootUrl) return null
  try {
    const requestedUrl = new URL(requestedRootUrl)
    const effectiveUrl = new URL(effectiveRootUrl)
    const identity = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')
    return identity(requestedUrl) !== identity(effectiveUrl)
      ? { requested: requestedUrl.host, effective: effectiveUrl.host }
      : null
  } catch {
    return null
  }
}

function urlVersionsFound(summary: { urlVersions: number; urlVersionsNotFetched?: number } | null | undefined): number | null {
  if (!summary) return null
  return summary.urlVersions + (summary.urlVersionsNotFetched ?? 0)
}

const TERMINATION_REMEDY: Record<string, string> = {
  'max-pages': 'Raise Pages to read in Scan again.',
  'max-edges': 'Raise Pages to read in Scan again.',
  'max-fetches': 'Raise Pages to read in Scan again.',
  'max-duration': 'Try a smaller scan in Scan again.',
  'max-depth': 'Try scanning again with a smaller page limit.',
}

function terminationRemedy(termination: string | null): string | null {
  if (!termination) return null
  return TERMINATION_REMEDY[termination] ?? null
}

function scanPhaseCopy(phase: string | null | undefined): string {
  if (phase === 'discovering') return 'Discovering pages'
  if (phase === 'checking') return 'Checking pages'
  if (phase === 'arranging-map') return 'Arranging map'
  if (phase === 'queued') return 'Waiting to start'
  return 'Preparing scan'
}

function scanStepIndex(phase: string | null | undefined): number {
  if (phase === 'checking') return 1
  if (phase === 'arranging-map') return 2
  return 0
}

type SiteAuditProgressSnapshot = {
  phase: 'queued' | 'discovering' | 'checking' | 'arranging-map' | 'completed' | 'partial' | 'failed' | 'cancelled'
  attempt: {
    pagesDiscovered: number
    pagesFetched: number
    edgesDiscovered: number
    pagesErrored: number
    error: string | null
  } | null
  error: string | null
}

function ActiveScanState({
  status,
  progress,
  progressError,
  onRetryProgress,
}: {
  status: string
  progress?: SiteAuditProgressSnapshot | null
  progressError?: boolean
  onRetryProgress?: () => void
}) {
  const attempt = progress?.attempt ?? null
  const phase = progress?.phase ?? status
  const arrangingMap = phase === 'arranging-map'
  const current = scanStepIndex(phase)
  const uncounted = progressError ? 'Unavailable' : phase === 'queued' ? 'Not started' : 'Not counted yet'
  const labels = [
    'Find pages',
    current === 1 && attempt ? `Check pages · ${metricValue(attempt.pagesFetched)}` : 'Check pages',
    'Build map',
  ]

  return (
    <section aria-label="Current scan progress" className="border-t border-(--line-row) py-6">
      <h2 className="text-heading-18 text-primary">
        {arrangingMap ? 'Preparing site map' : 'Scanning site'}
      </h2>
      <p aria-atomic="true" aria-live="polite" role="status" className="sr-only">
        {arrangingMap
          ? 'Arranging map. The scan is complete and its map is being published.'
          : `${scanPhaseCopy(phase)}. The map appears after the scan finishes.`}
      </p>
      <div
        className="mt-4"
        role="progressbar"
        aria-label="Scan progress"
        aria-valuemin={0}
        aria-valuemax={3}
        aria-valuenow={current}
        aria-valuetext={labels[current]}
      >
        <div className="grid grid-cols-[1fr_2fr_1fr] gap-1.5" aria-hidden="true">
          {labels.map((label, index) => (
            <div key={label} className="h-2 overflow-hidden rounded-full bg-(--card)">
              {index < current ? (
                <div className="h-full w-full rounded-full bg-(--you)" />
              ) : index === current ? (
                <div className="h-full w-full rounded-full bg-(--you) opacity-50 motion-safe:animate-pulse" />
              ) : null}
            </div>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-[1fr_2fr_1fr] gap-1.5 text-copy-14" aria-hidden="true">
          {labels.map((label, index) => (
            <span
              key={label}
              className={cn(
                'truncate',
                index === current ? 'font-medium text-primary' : 'text-secondary',
              )}
            >
              {label}
            </span>
          ))}
        </div>
      </div>
      <dl aria-label="Live scan counters" className="mt-6 grid grid-cols-2 gap-6 border-t border-(--line-row) pt-4 sm:grid-cols-4">
        <div>
          <dt className="text-copy-14 text-secondary">Pages found</dt>
          <dd className="mt-1 text-heading-20 tabular-nums text-primary">{attempt ? metricValue(attempt.pagesDiscovered) : uncounted}</dd>
        </div>
        <div>
          <dt className="text-copy-14 text-secondary">Pages checked</dt>
          <dd className="mt-1 text-heading-20 tabular-nums text-primary">{attempt ? metricValue(attempt.pagesFetched) : uncounted}</dd>
        </div>
        <div>
          <dt className="text-copy-14 text-secondary">Links found</dt>
          <dd className="mt-1 text-heading-20 tabular-nums text-primary">{attempt ? metricValue(attempt.edgesDiscovered) : uncounted}</dd>
        </div>
        <div>
          <dt className="text-copy-14 text-secondary">Pages failed</dt>
          <dd className="mt-1 text-heading-20 tabular-nums text-primary">{attempt ? metricValue(attempt.pagesErrored) : uncounted}</dd>
        </div>
      </dl>
      {progressError && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-copy-14 text-secondary">
          <span>
            {arrangingMap
              ? 'Map publishing status could not load.'
              : 'Live scan counts could not load. The scan is still running.'}
          </span>
          {onRetryProgress && (
            <Button type="button" variant="outline" size="sm" onClick={onRetryProgress}>
              Retry progress
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

function ScanIssueNotice({
  projectName,
  runId,
  status,
  comparison,
  termination,
  canChangeSettings,
}: {
  projectName: string
  runId: string
  status: 'partial' | 'failed' | 'cancelled' | 'completed'
  comparison?: 'latest' | 'earlier'
  termination?: string | null
  canChangeSettings: boolean
}) {
  const query = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressOptions({
      client: heyClient,
      path: { name: projectName, runId },
    }),
    refetchInterval: q => (isActiveSiteAuditPhase(q.state.data?.phase) ? 3_000 : false),
  })
  const progress = query.data
  const error = progress?.error ?? progress?.attempt?.error
  const stopReason = termination ?? progress?.termination ?? null
  const partial = status === RunStatuses.partial
  const latest = comparison === 'latest'
  const stopReasonReady = !latest || (query.isSuccess && query.data.phase === RunStatuses.partial)
  const heading = {
    completed: null,
    partial: latest ? 'The latest scan was partial.' : 'The earlier scan was partial.',
    failed: 'The latest scan failed.',
    cancelled: 'The latest scan was cancelled.',
  }[status]

  return (
    <div
      role={status === RunStatuses.failed ? 'alert' : 'status'}
      className={cn(
        'border-y border-(--line-row) py-3 text-copy-14',
        status === RunStatuses.failed ? 'text-negative' : 'text-caution',
      )}
    >
      {comparison && partial && <p className="font-medium">{heading}</p>}
      {latest && !partial && <p>{heading} Showing results from an earlier scan.</p>}
      {error && <p className="mt-1 whitespace-pre-line">{error}</p>}
      {!error && query.isError && (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-secondary">
          <span>Scan details could not load.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => { void query.refetch() }}>
            Retry scan details
          </Button>
        </div>
      )}
      {!error && query.isSuccess && query.data.phase === RunStatuses.failed && (
        <p className="mt-1">This scan did not record a cause.</p>
      )}
      {!error && !query.isPending && status === RunStatuses.completed && (
        <p className="mt-1">This scan finished without a score.</p>
      )}
      {partial && stopReasonReady && (stopReason || !error) && (
        <p className="mt-1 text-secondary">
          {describeSiteCrawlTermination(stopReason)} {canChangeSettings ? terminationRemedy(stopReason) : null}
        </p>
      )}
      {latest && partial && <p className="mt-1 text-secondary">Showing results from an earlier scan.</p>}
    </div>
  )
}

function TerminalScanRecoveryState({
  phase,
  progress,
  onRetryDetails,
  onRunAgain,
}: {
  phase: 'failed' | 'cancelled'
  progress?: SiteAuditProgressSnapshot | null
  onRetryDetails?: () => void
  onRunAgain?: () => void
}) {
  const cancelled = phase === 'cancelled'
  const error = progress?.error ?? progress?.attempt?.error

  return (
    <section aria-label="Audit scan recovery" role="alert" className="border-t border-(--line-row) py-6">
      <h2 className="text-heading-18 text-negative">{cancelled ? 'Scan cancelled' : 'Scan failed'}</h2>
      <p className="mt-1 text-copy-14 text-secondary">
        {cancelled
          ? 'The scan was cancelled before Canonry could publish a site map.'
          : 'The scan did not complete, so there is no site map for this run.'}
      </p>
      {error && <p className="mt-3 whitespace-pre-line break-words text-copy-14 text-negative">{error}</p>}
      {!error && onRetryDetails && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-copy-14 text-secondary">
          <span>Scan details could not load.</span>
          <Button type="button" variant="outline" size="sm" onClick={onRetryDetails}>Retry scan details</Button>
        </div>
      )}
      {!error && !onRetryDetails && progress?.phase === RunStatuses.failed && (
        <p className="mt-3 text-copy-14 text-secondary">This scan did not record a cause.</p>
      )}
      {onRunAgain && (
        <WriteButton type="button" variant="outline" className="mt-4" onClick={onRunAgain}>
          Run scan again
        </WriteButton>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// 6-state site map (AR-13, AR-14)
// ---------------------------------------------------------------------------

const MAP_HEIGHT = 420
const MAP_PAD = 18

const MAP_PAINT_ORDER: readonly SiteGraphVisualState[] = [
  'eligible',
  'unchecked',
  'resource',
  'redirect',
  'hidden',
  'failed',
]

function mapStateColorVar(state: SiteGraphVisualState): string {
  switch (state) {
    case 'eligible': return 'var(--you)'
    case 'failed': return 'var(--ds-amber-900)'
    case 'hidden':
    case 'resource':
    case 'redirect':
    case 'unchecked':
      return 'var(--map-gray)'
  }
}

function isStrokedMapState(state: SiteGraphVisualState): boolean {
  return state === 'redirect' || state === 'unchecked'
}

function fCoord(value: number): string {
  return Number(value.toFixed(1)).toString()
}

function appendShapePath(state: SiteGraphVisualState, x: number, y: number, s: number): string {
  if (state === 'hidden') {
    const d = s * 1.25
    return `M${fCoord(x)} ${fCoord(y - d)}L${fCoord(x + d)} ${fCoord(y)}L${fCoord(x)} ${fCoord(y + d)}L${fCoord(x - d)} ${fCoord(y)}Z`
  }
  if (state === 'resource') {
    const h = s * 0.886
    const w = 2 * h
    return `M${fCoord(x - h)} ${fCoord(y - h)}h${fCoord(w)}v${fCoord(w)}h${fCoord(-w)}Z`
  }
  if (state === 'failed') {
    const topY = y - s * 1.556
    const baseY = y + s * 0.778
    const halfX = s * 1.347
    return `M${fCoord(x)} ${fCoord(topY)}L${fCoord(x + halfX)} ${fCoord(baseY)}L${fCoord(x - halfX)} ${fCoord(baseY)}Z`
  }
  if (state === 'redirect') {
    const d = s * 0.9
    return `M${fCoord(x - d)} ${fCoord(y + d)}L${fCoord(x + d)} ${fCoord(y - d)}M${fCoord(x - d * 0.15)} ${fCoord(y - d)}H${fCoord(x + d)}V${fCoord(y + d * 0.15)}`
  }
  const r = state === 'unchecked' ? Math.max(1, s - 0.75) : s
  return `M${fCoord(x - r)} ${fCoord(y)}a${fCoord(r)} ${fCoord(r)} 0 1 0 ${fCoord(2 * r)} 0a${fCoord(r)} ${fCoord(r)} 0 1 0 ${fCoord(-2 * r)} 0`
}

function MapLegendGlyph({ state }: { state: SiteGraphVisualState }) {
  const color = mapStateColorVar(state)
  const d = appendShapePath(state, 7, 7, 4.2)
  const stroked = isStrokedMapState(state)
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="shrink-0">
      <path
        d={d}
        fill={stroked ? 'none' : color}
        stroke={stroked ? color : undefined}
        strokeWidth={state === 'redirect' ? 1.75 : state === 'unchecked' ? 1.5 : undefined}
        strokeLinecap={state === 'redirect' ? 'round' : undefined}
        strokeLinejoin={state === 'redirect' ? 'round' : undefined}
      />
    </svg>
  )
}

function mapTipStateCopy(
  state: SiteGraphVisualState,
  healthReason: string | undefined,
  httpStatus: number | null | undefined,
): string {
  switch (state) {
    case 'hidden':
      return `Hidden: ${lowerFirst(unlistedReasonLabel(healthReason))}`
    case 'failed':
      return httpStatus != null ? `Broken: error ${httpStatus}` : 'Broken: it could not be read'
    case 'redirect':
      return 'Moved: it sends visitors to another page'
    case 'eligible':
    case 'resource':
    case 'unchecked':
      return siteGraphStatusLegendLabel(state)
  }
}

interface ProjectedMapNode {
  index: number
  node: SiteCrawlGraphNodeDto
  state: SiteGraphVisualState
  section: string
  px: number
  py: number
  s: number
}

function SiteAtlasMap({
  nodes,
  edges,
  rootHost,
  internalLinksCount,
  sampledInfo,
  failedStatusByKey,
}: {
  nodes: readonly SiteCrawlGraphNodeDto[]
  edges: readonly SiteCrawlGraphEdgeDto[]
  rootHost: string | null
  internalLinksCount: number | null
  sampledInfo: { nodesShown: number; totalNodes: number; edgesShown: number; totalEdges: number } | null
  failedStatusByKey: ReadonlyMap<string, number | null>
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const sectionsHeadingId = useId()
  const [boxWidth, setBoxWidth] = useState(720)
  const [pickedSection, setPickedSection] = useState<string | null>(null)
  const [showAllSections, setShowAllSections] = useState(false)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [orderPos, setOrderPos] = useState(0)

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const updateWidth = () => {
      const next = Math.max(240, Math.round(element.clientWidth))
      setBoxWidth(current => (current === next ? current : next))
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const sectionCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of nodes) {
      const section = pageSectionName(node, rootHost)
      counts.set(section, (counts.get(section) ?? 0) + 1)
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  }, [nodes, rootHost])

  const effectivePickedSection = pickedSection && sectionCounts.some(([name]) => name === pickedSection)
    ? pickedSection
    : null

  const visibleSections = useMemo(() => {
    if (showAllSections || sectionCounts.length <= 6) return sectionCounts
    const topSix = sectionCounts.slice(0, 6)
    if (!effectivePickedSection || topSix.some(([name]) => name === effectivePickedSection)) return topSix
    const pickedEntry = sectionCounts.find(([name]) => name === effectivePickedSection)
    return pickedEntry ? [...topSix.slice(0, 5), pickedEntry] : topSix
  }, [effectivePickedSection, sectionCounts, showAllSections])

  const sectionItems: RankedListItem[] = useMemo(() => {
    const maxCount = sectionCounts[0]?.[1] ?? 1
    return visibleSections.map(([name, count]) => ({
      key: name,
      label: name,
      value: count.toLocaleString('en-US'),
      ratio: count / Math.max(1, maxCount),
      selected: effectivePickedSection === name,
      interactive: sectionCounts.length > 1,
    }))
  }, [effectivePickedSection, sectionCounts, visibleSections])

  const { projected, presentStates, inboundOrder, neighborsByIndex, statePaths, dimmedFillPath, dimmedStrokePath } = useMemo(() => {
    const finiteNodes = nodes.filter(node => Number.isFinite(node.x) && Number.isFinite(node.y))
    let minX = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    let mostInbound = 1

    for (const node of finiteNodes) {
      if (node.x < minX) minX = node.x
      if (node.x > maxX) maxX = node.x
      if (node.y < minY) minY = node.y
      if (node.y > maxY) maxY = node.y
      if (node.inboundUniqueEdges > mostInbound) mostInbound = node.inboundUniqueEdges
    }

    const spanX = maxX > minX ? maxX - minX : 1
    const spanY = maxY > minY ? maxY - minY : 1
    const drawW = Math.max(1, boxWidth - 2 * MAP_PAD)
    const drawH = Math.max(1, MAP_HEIGHT - 2 * MAP_PAD)

    const items: ProjectedMapNode[] = finiteNodes.map((node, index) => {
      const state = siteGraphVisualState(node)
      const baseR = 2.5 + 6.5 * Math.sqrt(Math.max(0, node.inboundUniqueEdges) / mostInbound)
      const s = state === 'eligible' ? baseR : Math.max(baseR, 3.5)
      return {
        index,
        node,
        state,
        section: pageSectionName(node, rootHost),
        px: MAP_PAD + ((node.x - minX) / spanX) * drawW,
        py: MAP_PAD + ((node.y - minY) / spanY) * drawH,
        s,
      }
    })

    const indexByNodeKey = new Map<string, number>()
    const seenStateSet = new Set<SiteGraphVisualState>()
    const stateBuckets = new Map<SiteGraphVisualState, string[]>()
    const dimmedFill: string[] = []
    const dimmedStroke: string[] = []

    for (const item of items) {
      indexByNodeKey.set(item.node.nodeKey, item.index)
      seenStateSet.add(item.state)
      const segment = appendShapePath(item.state, item.px, item.py, item.s)
      const isDimmed = effectivePickedSection !== null && item.section !== effectivePickedSection
      if (isDimmed) {
        if (isStrokedMapState(item.state)) dimmedStroke.push(segment)
        else dimmedFill.push(segment)
      } else {
        const list = stateBuckets.get(item.state)
        if (list) list.push(segment)
        else stateBuckets.set(item.state, [segment])
      }
    }

    const neighbors: number[][] = Array.from({ length: items.length }, () => [])
    for (const edge of edges) {
      const from = indexByNodeKey.get(edge.sourceNodeKey)
      const to = indexByNodeKey.get(edge.targetNodeKey)
      if (from === undefined || to === undefined || from === to) continue
      neighbors[from]!.push(to)
      neighbors[to]!.push(from)
    }

    const sortedOrder = items
      .map(item => item.index)
      .sort((left, right) => items[right]!.node.inboundUniqueEdges - items[left]!.node.inboundUniqueEdges)

    const paths = MAP_PAINT_ORDER
      .filter(state => stateBuckets.has(state))
      .map(state => ({ state, d: stateBuckets.get(state)!.join('') }))

    return {
      projected: items,
      presentStates: MAP_PAINT_ORDER.filter(state => seenStateSet.has(state)),
      inboundOrder: sortedOrder,
      neighborsByIndex: neighbors,
      statePaths: paths,
      dimmedFillPath: dimmedFill.join(''),
      dimmedStrokePath: dimmedStroke.join(''),
    }
  }, [boxWidth, edges, effectivePickedSection, nodes, rootHost])

  const activeNode = activeIndex !== null ? projected[activeIndex] ?? null : null
  const activeNeighborLines = useMemo(() => {
    if (!activeNode) return []
    const neighborIndices = neighborsByIndex[activeNode.index] ?? []
    return neighborIndices.slice(0, 80).map((neighborIndex, lineIdx) => {
      const neighbor = projected[neighborIndex]
      if (!neighbor) return null
      return (
        <line
          key={`${activeNode.index}-${neighborIndex}-${lineIdx}`}
          x1={fCoord(activeNode.px)}
          y1={fCoord(activeNode.py)}
          x2={fCoord(neighbor.px)}
          y2={fCoord(neighbor.py)}
          stroke="var(--ds-gray-900)"
          strokeOpacity={0.35}
        />
      )
    })
  }, [activeNode, neighborsByIndex, projected])

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const svg = event.currentTarget.querySelector('svg')
    if (!svg || projected.length === 0) return
    const rect = svg.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const x = ((event.clientX - rect.left) * boxWidth) / rect.width
    const y = ((event.clientY - rect.top) * MAP_HEIGHT) / rect.height
    if (y > MAP_HEIGHT || y < 0) {
      setActiveIndex(null)
      return
    }
    let best = -1
    let bestDistSq = 900
    for (let i = 0; i < projected.length; i += 1) {
      const p = projected[i]!
      const dx = p.px - x
      const dy = p.py - y
      const distSq = dx * dx + dy * dy
      if (distSq < bestDistSq) {
        bestDistSq = distSq
        best = i
      }
    }
    setActiveIndex(best >= 0 ? best : null)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (inboundOrder.length === 0) return
    if (event.key === 'Escape') {
      setActiveIndex(null)
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const delta = event.key === 'ArrowLeft' ? -1 : 1
      const nextPos = Math.max(0, Math.min(inboundOrder.length - 1, orderPos + delta))
      setOrderPos(nextPos)
      setActiveIndex(inboundOrder[nextPos] ?? null)
    }
  }

  const tipLeft = activeNode
    ? activeNode.px + 20 + 260 > boxWidth
      ? Math.max(0, activeNode.px - 280)
      : activeNode.px + 20
    : 0
  const tipTop = activeNode ? Math.min(MAP_HEIGHT - 132, Math.max(0, activeNode.py - 24)) : 0

  return (
    <div className="space-y-3">
      {sampledInfo && (
        <p className="text-copy-13 text-secondary">
          Map limited to {metricValue(sampledInfo.nodesShown)} of {metricValue(sampledInfo.totalNodes)} pages and{' '}
          {metricValue(sampledInfo.edgesShown)} of {metricValue(sampledInfo.totalEdges)} links
        </p>
      )}

      <div className="grid grid-cols-1 items-start gap-8 min-[960px]:grid-cols-[minmax(0,1fr)_320px] wide:grid-cols-[minmax(0,1fr)_360px]">
        <div
          ref={containerRef}
          tabIndex={0}
          role="region"
          aria-label="How the pages link to each other"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setActiveIndex(null)}
          onBlur={() => setActiveIndex(null)}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible') && inboundOrder.length > 0) {
              setOrderPos(0)
              setActiveIndex(inboundOrder[0] ?? null)
            }
          }}
          onKeyDown={handleKeyDown}
          className="relative min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-(--you) rounded-lg"
        >
          <svg
            width={boxWidth}
            height={MAP_HEIGHT}
            viewBox={`0 0 ${boxWidth} ${MAP_HEIGHT}`}
            aria-hidden="true"
            className="block h-[420px] w-full"
          >
            {activeNeighborLines.length > 0 ? <g>{activeNeighborLines}</g> : null}
            {dimmedFillPath ? <path d={dimmedFillPath} fill="var(--line-row)" /> : null}
            {dimmedStrokePath ? (
              <path
                d={dimmedStrokePath}
                fill="none"
                stroke="var(--line-row)"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null}
            {statePaths.map(({ state, d }) => {
              const color = mapStateColorVar(state)
              const stroked = isStrokedMapState(state)
              const opacity = state === 'failed' ? 1 : 0.85
              return (
                <path
                  key={state}
                  d={d}
                  fill={stroked ? 'none' : color}
                  fillOpacity={stroked ? undefined : opacity}
                  stroke={stroked ? color : undefined}
                  strokeOpacity={stroked ? opacity : undefined}
                  strokeWidth={state === 'redirect' ? 1.75 : state === 'unchecked' ? 1.5 : undefined}
                  strokeLinecap={state === 'redirect' ? 'round' : undefined}
                  strokeLinejoin={state === 'redirect' ? 'round' : undefined}
                />
              )
            })}
            {activeNode && (
              <circle
                cx={fCoord(activeNode.px)}
                cy={fCoord(activeNode.py)}
                r={fCoord(activeNode.s + 4)}
                fill="none"
                stroke="var(--ds-gray-1000)"
                strokeWidth={2}
              />
            )}
          </svg>

          {presentStates.length > 0 && (
            <div className="mapkey mt-4 flex flex-wrap gap-x-5 gap-y-2 text-copy-14 text-secondary">
              {presentStates.map(state => (
                <span key={state} title={siteGraphStatusDescription(state)} className="inline-flex items-center gap-2">
                  <MapLegendGlyph state={state} />
                  <span>{siteGraphStatusLegendLabel(state)}</span>
                </span>
              ))}
            </div>
          )}

          {activeNode && (
            <div
              ref={tipRef}
              className="tip pointer-events-none absolute z-20 min-w-[208px] max-w-[min(360px,calc(100vw-32px))] rounded-xl border border-(--line-control) bg-bg px-4 py-3.5 text-copy-14 text-primary shadow-xl"
              style={{ left: tipLeft, top: tipTop }}
            >
              <b data-quote="" className="mb-1.5 block truncate font-semibold text-primary">
                {activeNode.node.path || '/'}
              </b>
              <span className="state mb-2 flex items-center gap-2 text-copy-14 text-secondary">
                <MapLegendGlyph state={activeNode.state} />
                <span>
                  {mapTipStateCopy(
                    activeNode.state,
                    activeNode.node.healthReason,
                    failedStatusByKey.get(activeNode.node.nodeKey),
                  )}
                </span>
              </span>
              <div className="flex justify-between gap-6 text-secondary">
                <span>Score</span>
                <span className="tabular-nums text-primary">
                  {activeNode.node.auditScore == null ? 'None' : Math.round(activeNode.node.auditScore)}
                </span>
              </div>
              <div className="flex justify-between gap-6 text-secondary">
                <span>Pages that link to it</span>
                <span className="tabular-nums text-primary">
                  {activeNode.node.inboundUniqueEdges.toLocaleString('en-US')}
                </span>
              </div>
            </div>
          )}
        </div>

        <section aria-labelledby={sectionsHeadingId}>
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 id={sectionsHeadingId} className="text-heading-18 text-primary">
              Sections
            </h2>
            {effectivePickedSection ? (
              <button
                type="button"
                onClick={() => setPickedSection(null)}
                className="link text-copy-14 font-medium text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
              >
                Clear
              </button>
            ) : sectionCounts.length > 1 ? (
              <span className="text-copy-14 text-secondary">Pick to find</span>
            ) : null}
          </div>

          <RankedList
            items={sectionItems}
            ariaLabelledBy={sectionsHeadingId}
            onSelect={item => {
              const key = item.key ?? item.label
              setPickedSection(current => (current === key ? null : key))
            }}
            footer={
              <div className="space-y-2">
                {sectionCounts.length > 6 && (
                  <p>
                    <button
                      type="button"
                      onClick={() => setShowAllSections(current => !current)}
                      className="link text-copy-15-strong text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                    >
                      {showAllSections ? 'Show fewer' : `All ${sectionCounts.length} sections`}
                    </button>
                  </p>
                )}
                <p>
                  Pages in each.{' '}
                  {internalLinksCount != null ? `${numberFormatter.format(internalLinksCount)} links join them. ` : ''}
                  A bigger dot has more links to it
                </p>
              </div>
            }
          />
        </section>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Complete cursor fetch helpers
// ---------------------------------------------------------------------------

async function fetchAllIssuesForRun(
  projectName: string,
  runId: string | null,
  signal?: AbortSignal,
): Promise<{ data: SiteAuditIssuesResponseDto | null; forbidden: boolean }> {
  let cursor: string | undefined
  let first: SiteAuditIssuesResponseDto | null = null
  const allIssues: SiteAuditIssueDto[] = []

  for (let page = 0; page < MAX_CURSOR_PAGES; page += 1) {
    try {
      const response = await getApiV1ProjectsByNameAgentReadinessIssues({
        client: heyClient,
        path: { name: projectName },
        query: {
          limit: 100,
          ...(runId ? { runId } : {}),
          ...(cursor ? { cursor } : {}),
        },
        signal,
        throwOnError: true,
      })
      if (!first) first = response.data
      allIssues.push(...response.data.issues)
      if (!response.data.nextCursor) break
      cursor = response.data.nextCursor
    } catch (error) {
      if (isForbiddenError(error)) {
        return { data: null, forbidden: true }
      }
      throw error
    }
  }

  return {
    data: first ? { ...first, issues: allIssues, nextCursor: null } : null,
    forbidden: false,
  }
}

async function fetchAllDeadLinksForRun(
  projectName: string,
  runId: string | null,
  signal?: AbortSignal,
): Promise<SiteCrawlDeadLinksResponseDto | null> {
  let cursor: string | undefined
  let first: SiteCrawlDeadLinksResponseDto | null = null
  const rows: SiteCrawlDeadLinkDto[] = []

  for (let page = 0; page < MAX_CURSOR_PAGES; page += 1) {
    const response = await getApiV1ProjectsByNameAgentReadinessDeadLinks({
      client: heyClient,
      path: { name: projectName },
      query: {
        limit: 200,
        ...(runId ? { runId } : {}),
        ...(cursor ? { cursor } : {}),
      },
      signal,
      throwOnError: true,
    })
    const payload = response.data
    if (!first) first = payload
    if (payload.state !== 'complete' && payload.state !== 'partial') return payload
    rows.push(...payload.deadLinks)
    if (!payload.nextCursor) break
    cursor = payload.nextCursor
  }

  if (!first) return null
  if (first.state === 'complete' || first.state === 'partial') {
    return { ...first, deadLinks: rows, nextCursor: null }
  }
  return first
}

async function fetchAllFactorPagesForRun(
  projectName: string,
  runId: string | null,
  signal?: AbortSignal,
): Promise<SiteAuditPageDto[]> {
  const pages: SiteAuditPageDto[] = []
  let offset = 0
  const limit = 500
  for (let batch = 0; batch < MAX_CURSOR_PAGES; batch += 1) {
    const response = await getApiV1ProjectsByNameAgentReadinessPages({
      client: heyClient,
      path: { name: projectName },
      query: {
        limit,
        offset,
        sort: 'score-asc',
        ...(runId ? { runId } : {}),
      },
      signal,
      throwOnError: true,
    })
    pages.push(...response.data.pages)
    offset += response.data.pages.length
    if (response.data.pages.length === 0 || offset >= response.data.total) break
  }
  return pages
}

async function fetchPreviousScoresMap(
  projectName: string,
  toRunId: string | null,
  signal?: AbortSignal,
): Promise<Map<string, number>> {
  const previousScores = new Map<string, number>()
  let cursor: string | undefined

  for (let page = 0; page < MAX_CURSOR_PAGES; page += 1) {
    const response = await getApiV1ProjectsByNameAgentReadinessChanges({
      client: heyClient,
      path: { name: projectName },
      query: {
        scope: 'pages',
        change: 'changed',
        limit: 100,
        ...(toRunId ? { toRunId } : {}),
        ...(cursor ? { cursor } : {}),
      },
      signal,
      throwOnError: true,
    })
    const payload = response.data
    if (payload.state !== 'ready') break
    for (const record of payload.changes) {
      if (record.entity !== 'page') continue
      if (!record.changedFields.includes('auditScore')) continue
      if (record.before?.auditScore == null) continue
      const url = record.after?.url ?? record.before.url
      if (url) previousScores.set(url, record.before.auditScore)
      if (record.after?.nodeKey) previousScores.set(record.after.nodeKey, record.before.auditScore)
    }
    if (!payload.nextCursor) break
    cursor = payload.nextCursor
  }

  return previousScores
}

// ---------------------------------------------------------------------------
// Issue pages opened panel (AR-7)
// ---------------------------------------------------------------------------

function IssueDetailPanel({
  projectName,
  runId,
  issue,
  pageScoresByKeyOrUrl,
  rootHost,
  siteHosts,
  embedded,
  onOpenPage,
}: {
  projectName: string
  runId: string | null
  issue: SiteAuditIssueDto
  pageScoresByKeyOrUrl: ReadonlyMap<string, number>
  rootHost: string | null
  siteHosts: readonly string[]
  embedded: boolean
  onOpenPage: (url: string) => void
}) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_OPENED_PAGES)

  const issuePagesQuery = useQuery({
    queryKey: ['agent-readiness-issue-pages', projectName, runId, issue.id],
    queryFn: async ({ signal }) => {
      let cursor: string | undefined
      const pages: SiteAuditIssuePageDto[] = []
      for (let batch = 0; batch < MAX_CURSOR_PAGES; batch += 1) {
        try {
          const response = await getApiV1ProjectsByNameAgentReadinessIssuesByIssueIdPages({
            client: heyClient,
            path: { name: projectName, issueId: issue.id },
            query: {
              limit: 100,
              ...(runId ? { runId } : {}),
              ...(cursor ? { cursor } : {}),
            },
            signal,
            throwOnError: true,
          })
          pages.push(...response.data.pages)
          if (!response.data.nextCursor) break
          cursor = response.data.nextCursor
        } catch (error) {
          if (isForbiddenError(error)) return { pages: issue.examples, forbidden: true }
          throw error
        }
      }
      return { pages, forbidden: false }
    },
  })

  const recommendations = useMemo(() => {
    const seen = new Set<string>()
    const sourcePages = issuePagesQuery.data?.pages.length ? issuePagesQuery.data.pages : issue.examples
    for (const page of sourcePages) {
      for (const rec of page.recommendations) {
        const trimmed = rec.trim()
        if (trimmed) seen.add(trimmed)
      }
    }
    return [...seen]
  }, [issue.examples, issuePagesQuery.data])

  const sortedPages = useMemo(() => {
    const source = issuePagesQuery.data?.pages.length ? issuePagesQuery.data.pages : issue.examples
    return source
      .map(page => {
        const score = (page.nodeKey ? pageScoresByKeyOrUrl.get(page.nodeKey) : undefined)
          ?? pageScoresByKeyOrUrl.get(page.url)
          ?? null
        return { page, score }
      })
      .sort((left, right) => (left.score ?? 101) - (right.score ?? 101))
  }, [issue.examples, issuePagesQuery.data, pageScoresByKeyOrUrl])

  const visiblePages = sortedPages.slice(0, visibleCount)

  return (
    <div className="space-y-4">
      {recommendations.length > 0 && (
        <div>
          <h3 className="mb-2 text-copy-15-strong text-primary">What to do</h3>
          <ul className="space-y-1.5 text-copy-14 text-primary">
            {recommendations.map((rec, index) => (
              <li key={`${index}-${rec}`} className="relative pl-4 [overflow-wrap:anywhere]">
                <span aria-hidden="true" className="absolute left-0 top-[0.55em] size-[5px] rounded-full bg-current opacity-65" />
                {rec}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="mb-2 text-copy-15-strong text-primary">Pages</h3>
        {issuePagesQuery.isLoading && sortedPages.length === 0 ? (
          <p className="text-copy-14 text-secondary" role="status">Loading pages…</p>
        ) : issuePagesQuery.isError && sortedPages.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3 text-copy-14" role="alert">
            <span className="text-negative">Pages could not be loaded.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => { void issuePagesQuery.refetch() }}>
              Try again
            </Button>
          </div>
        ) : visiblePages.length === 0 ? (
          <p className="text-copy-14 text-secondary">No pages recorded for this finding.</p>
        ) : (
          <>
            <ul className="divide-y divide-(--line-row)">
              {visiblePages.map(({ page, score }) => {
                const label = pageDisplayCell(page.url, page.url, rootHost, siteHosts)
                const safeHref = safeExternalUrl(page.url)
                return (
                  <li key={`${page.nodeKey ?? ''}-${page.url}`} className="flex min-h-12 items-center justify-between gap-4 py-2">
                    <div className="min-w-0 flex-1">
                      {embedded ? (
                        safeHref ? (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noreferrer"
                            title={page.url}
                            className="link block truncate text-copy-14 text-link [overflow-wrap:anywhere]"
                          >
                            {label}
                          </a>
                        ) : (
                          <span title={page.url} className="block truncate text-copy-14 text-primary">{label}</span>
                        )
                      ) : (
                        <button
                          type="button"
                          title={page.url}
                          onClick={() => onOpenPage(page.url)}
                          className="link block max-w-full truncate text-left text-copy-14 text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                        >
                          {label}
                        </button>
                      )}
                    </div>
                    {score !== null && (
                      <span className="shrink-0 text-copy-14 tabular-nums text-secondary">
                        {Math.round(score)} of 100
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
            <ShowMoreRows
              visibleCount={visiblePages.length}
              totalCount={sortedPages.length}
              itemLabel="pages"
              initialLimit={INITIAL_OPENED_PAGES}
              onShowMore={() => setVisibleCount(count => count + 100)}
              onShowFewer={() => setVisibleCount(INITIAL_OPENED_PAGES)}
            />
          </>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Check opened panel (AR-9)
// ---------------------------------------------------------------------------

function CheckDetailPanel({
  factor,
  recommendations,
  weakestPages,
  pagesAudited,
  factorIssues,
  rootHost,
  siteHosts,
  embedded,
  onOpenPage,
  onSeeFindings,
}: {
  factor: SiteAuditFactorSummaryDto
  recommendations: readonly string[]
  weakestPages: readonly { url: string; score: number }[]
  pagesAudited: number
  factorIssues: readonly SiteAuditIssueDto[]
  rootHost: string | null
  siteHosts: readonly string[]
  embedded: boolean
  onOpenPage: (url: string) => void
  onSeeFindings: (targetTab: 'fix' | 'look', searchLabel: string) => void
}) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_OPENED_PAGES)
  const visiblePages = weakestPages.slice(0, visibleCount)

  const shareText = typeof factor.sharePct === 'number'
    ? factor.sharePct > 0
      ? `Worth ${formatPercent(factor.sharePct, RatioUnits.percent)} of the score`
      : 'Does not count toward the score here'
    : FACTOR_SHARE_NOT_RECORDED
  const allPassSuffix = factor.pagesPartial + factor.pagesFailing === 0 ? '. Every page passes' : ''

  const firstFindingTab: 'fix' | 'look' = factorIssues.some(issue => issue.disposition === 'actionable') ? 'fix' : 'look'
  const plainName = plainFactorName(factor.id, factor.name)

  return (
    <div className="space-y-4">
      <p className="text-copy-14 text-secondary">
        {shareText}
        {allPassSuffix}
      </p>

      {recommendations.length > 0 && (
        <div>
          <h3 className="mb-2 text-copy-15-strong text-primary">What to do</h3>
          <ul className="space-y-1.5 text-copy-14 text-primary">
            {recommendations.map((rec, index) => (
              <li key={`${index}-${rec}`} className="relative pl-4 [overflow-wrap:anywhere]">
                <span aria-hidden="true" className="absolute left-0 top-[0.55em] size-[5px] rounded-full bg-current opacity-65" />
                {rec}
              </li>
            ))}
          </ul>
        </div>
      )}

      {embedded && factorIssues.length > 0 && (
        <div>
          <h3 className="mb-2 text-copy-15-strong text-primary">
            {factorIssues.length > 1 ? 'Its findings' : 'Its finding'}
          </h3>
          <ul className="divide-y divide-(--line-row)">
            {factorIssues.map(issue => (
              <li key={issue.id} className="flex min-h-12 items-center justify-between gap-4 py-2 text-copy-14">
                <span data-quote="" className="min-w-0 flex-1 text-primary [overflow-wrap:anywhere]">
                  {formatIssueFinding(issue.message)}
                </span>
                <span className="shrink-0 tabular-nums text-secondary">
                  {issue.affectedPages.toLocaleString('en-US')} of {pagesAudited.toLocaleString('en-US')} pages
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {visiblePages.length > 0 && (
        <div>
          <h3 className="mb-2 text-copy-15-strong text-primary">Weakest pages</h3>
          <ul className="divide-y divide-(--line-row)">
            {visiblePages.map(page => {
              const label = pageDisplayCell(page.url, page.url, rootHost, siteHosts)
              const safeHref = safeExternalUrl(page.url)
              return (
                <li key={page.url} className="flex min-h-12 items-center justify-between gap-4 py-2">
                  <div className="min-w-0 flex-1">
                    {embedded ? (
                      safeHref ? (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noreferrer"
                          title={page.url}
                          className="link block truncate text-copy-14 text-link [overflow-wrap:anywhere]"
                        >
                          {label}
                        </a>
                      ) : (
                        <span title={page.url} className="block truncate text-copy-14 text-primary">{label}</span>
                      )
                    ) : (
                      <button
                        type="button"
                        title={page.url}
                        onClick={() => onOpenPage(page.url)}
                        className="link block max-w-full truncate text-left text-copy-14 text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                      >
                        {label}
                      </button>
                    )}
                  </div>
                  <span className="shrink-0 text-copy-14 tabular-nums text-secondary">
                    {Math.round(page.score)} of 100
                  </span>
                </li>
              )
            })}
          </ul>
          <ShowMoreRows
            visibleCount={visiblePages.length}
            totalCount={weakestPages.length}
            itemLabel="pages"
            initialLimit={INITIAL_OPENED_PAGES}
            onShowMore={() => setVisibleCount(count => count + 100)}
            onShowFewer={() => setVisibleCount(INITIAL_OPENED_PAGES)}
          />
        </div>
      )}

      {!embedded && factorIssues.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            onClick={() => onSeeFindings(firstFindingTab, plainName)}
            className="link text-copy-15-strong text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
          >
            {factorIssues.length > 1 ? `See its ${factorIssues.length} findings` : 'See its finding'}
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Page audit opened panel (AR-10)
// ---------------------------------------------------------------------------

function PageAuditRowPanel({
  projectName,
  runId,
  page,
}: {
  projectName: string
  runId: string | null
  page: SiteCrawlPageDto
}) {
  const auditQuery = useQuery(
    getApiV1ProjectsByNameAgentReadinessCrawlPagesAuditOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        ...(runId ? { runId } : {}),
        nodeKey: page.nodeKey,
      },
    }),
  )

  return (
    <PageAuditEvidence
      audit={auditQuery.data}
      isLoading={auditQuery.isLoading}
      error={auditQuery.error}
      onRetry={() => { void auditQuery.refetch() }}
      pageUrl={page.url}
    />
  )
}

// ---------------------------------------------------------------------------
// Broken link opened panel (AR-12)
// ---------------------------------------------------------------------------

interface GroupedDeadLink {
  targetUrl: string
  statusCode: number | null
  sources: string[]
}

function DeadLinkDetailPanel({
  item,
  rootHost,
  siteHosts,
  embedded,
  onOpenPage,
}: {
  item: GroupedDeadLink
  rootHost: string | null
  siteHosts: readonly string[]
  embedded: boolean
  onOpenPage: (url: string) => void
}) {
  const [visibleCount, setVisibleCount] = useState(INITIAL_DEAD_LINK_SOURCES)
  const visibleSources = item.sources.slice(0, visibleCount)

  return (
    <div>
      <ul className="divide-y divide-(--line-row)">
        {visibleSources.map(sourceUrl => {
          const label = pageDisplayCell(sourceUrl, sourceUrl, rootHost, siteHosts)
          const safeHref = safeExternalUrl(sourceUrl)
          return (
            <li key={sourceUrl} className="flex min-h-12 items-center py-2">
              {embedded ? (
                safeHref ? (
                  <a
                    href={safeHref}
                    target="_blank"
                    rel="noreferrer"
                    title={sourceUrl}
                    className="link block truncate text-copy-14 text-link [overflow-wrap:anywhere]"
                  >
                    {label}
                  </a>
                ) : (
                  <span title={sourceUrl} className="block truncate text-copy-14 text-primary">{label}</span>
                )
              ) : (
                <button
                  type="button"
                  title={sourceUrl}
                  onClick={() => onOpenPage(sourceUrl)}
                  className="link block max-w-full truncate text-left text-copy-14 text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                >
                  {label}
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <ShowMoreRows
        visibleCount={visibleSources.length}
        totalCount={item.sources.length}
        itemLabel="pages"
        initialLimit={INITIAL_DEAD_LINK_SOURCES}
        onShowMore={() => setVisibleCount(count => count + 100)}
        onShowFewer={() => setVisibleCount(INITIAL_DEAD_LINK_SOURCES)}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main SiteHealthSection (Agent Readiness report)
// ---------------------------------------------------------------------------

export function SiteHealthSection({
  projectName,
  projectId,
  initialRunId,
  onRunChange,
}: {
  projectName: string
  projectId: string
  /** The durable route handoff wins over a derived latest scan after reload. */
  initialRunId?: string
  /** Push the selected scan into browser history. Undefined means Latest. */
  onRunChange?: (runId?: string) => void
}) {
  const listTabsId = useId()
  const metricTabsId = useId()
  const budgetFieldId = useId()
  const firstFixesId = useId()
  const listHeadingRef = useRef<HTMLDivElement>(null)
  const pinnedPageButtonRef = useRef<HTMLButtonElement>(null)
  const showMoreRef = useRef<HTMLButtonElement>(null)

  const embedded = isEmbed()
  const { isAdmin, canWrite } = useAccount()
  const publicDemo = isPublicDemo()
  const managedScanForViewer = publicDemo || (isDashboardManagedRunKind(RunKinds['site-audit']) && !isAdmin)
  const scanControlsVisible = canWrite && !embedded && !managedScanForViewer

  const [selectedRunId, setSelectedRunId] = useState<string | null>(() => initialRunId ?? null)
  const [releasedRescanRunId, setReleasedRescanRunId] = useState<string | null>(null)
  const previousInitialRunId = useRef(initialRunId)

  const [primaryView, setPrimaryView] = usePageChoice<PrimaryView>('readinessShow', 'score', ['score', 'pages'])
  const [requestedTab, setRequestedTab] = usePageChoice<ListTabId | ''>('readinessList', '')
  const [searchByTab, setSearchByTab] = useState<Partial<Record<ListTabId, string>>>({})
  const [visibleRowsByTab, setVisibleRowsByTab] = useState<Partial<Record<ListTabId, number>>>({})
  const [openRowKey, setOpenRowKey] = useState<string | null>(null)
  const [pinnedPageUrl, setPinnedPageUrl] = useState<string | null>(null)

  // Scan again sheet state
  const [scanSheetOpen, setScanSheetOpen] = useState(false)
  const [pageBudgetOverride, setPageBudgetOverride] = useState<string | null>(null)
  const [checkDeadLinksOverride, setCheckDeadLinksOverride] = useState<boolean | null>(null)
  const [includeGeo, setIncludeGeo] = useState(false)
  const [includeAgentSkills, setIncludeAgentSkills] = useState(true)
  const [nextScanSiteTicks, setNextScanSiteTicks] = useState<string[] | null>(null)

  const runMutation = useTriggerSiteAudit()

  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    enabled: scanControlsVisible || !embedded,
    staleTime: STATIC_VISIBILITY_STALE_MS,
  })

  useEffect(() => {
    const previous = previousInitialRunId.current
    if (previous === initialRunId) return
    previousInitialRunId.current = initialRunId
    setSelectedRunId(initialRunId ?? null)
    setOpenRowKey(null)
    setPinnedPageUrl(null)
  }, [initialRunId])

  const auditRunsQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessRunsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { limit: SCAN_HISTORY_LIMIT },
    }),
    refetchOnWindowFocus: 'always',
    refetchInterval: q => (
      q.state.data?.scans.some(scan => scan.status === 'queued' || scan.status === 'running') ? 3_000 : 15_000
    ),
  })

  const auditScans = auditRunsQuery.data?.scans ?? []
  const latestScan = auditScans.at(0)
  const activeAudit = auditScans.find(scan => scan.status === 'queued' || scan.status === 'running')
  const latestTerminalAudit = auditScans.find(
    scan => scan.status === 'completed' || scan.status === 'partial',
  )

  const rescanRunId = runMutation.data?.runId ?? null
  const finishedRescanRunId = rescanRunId && rescanRunId !== releasedRescanRunId && auditScans.some(
    scan => scan.runId === rescanRunId && (scan.status === 'completed' || scan.status === 'partial'),
  )
    ? rescanRunId
    : null

  useEffect(() => {
    if (!finishedRescanRunId || selectedRunId || initialRunId || !onRunChange) return
    setSelectedRunId(finishedRescanRunId)
    setReleasedRescanRunId(finishedRescanRunId)
    onRunChange(finishedRescanRunId)
  }, [finishedRescanRunId, initialRunId, onRunChange, selectedRunId])

  const requestedRunId = selectedRunId
    ?? finishedRescanRunId
    ?? auditRunsQuery.data?.preferredRunId
    ?? latestTerminalAudit?.runId
    ?? activeAudit?.runId
    ?? latestScan?.runId
    ?? null

  const activeRequestedRun = activeAudit?.runId === requestedRunId ? activeAudit : null
  const requestedAuditRun = requestedRunId
    ? auditScans.find(scan => scan.runId === requestedRunId)
    : undefined
  const isInitialRunSelection = Boolean(initialRunId && requestedRunId === initialRunId)
  const unsuccessfulStatus = requestedAuditRun?.status === RunStatuses.failed || requestedAuditRun?.status === RunStatuses.cancelled
    ? requestedAuditRun.status
    : null
  const exactProgressRunId = activeRequestedRun?.runId
    ?? (isInitialRunSelection || unsuccessfulStatus ? requestedRunId : null)

  const activeProgressQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressOptions({
      client: heyClient,
      path: { name: projectName, runId: exactProgressRunId ?? '' },
    }),
    enabled: Boolean(exactProgressRunId),
    refetchInterval: q => (
      queryErrorCode(q.state.error) !== 'NOT_FOUND' && !isTerminalSiteAuditPhase(q.state.data?.phase)
        ? 3_000
        : false
    ),
    refetchIntervalInBackground: true,
  })

  const missingPin = isInitialRunSelection && queryErrorCode(activeProgressQuery.error) === 'NOT_FOUND'
  const exactProgressActive = !unsuccessfulStatus && isActiveSiteAuditPhase(activeProgressQuery.data?.phase)
  const exactProgressTerminal = isTerminalSiteAuditPhase(activeProgressQuery.data?.phase)
  const activeRunWithoutPublishedMap = exactProgressTerminal ? null : activeRequestedRun
  const exactProgressPending = Boolean(exactProgressRunId && activeProgressQuery.isPending)
  const exactProgressNeedsAuthority = Boolean(isInitialRunSelection && !requestedAuditRun)
  const exactProgressFailedRead = activeProgressQuery.isError && !activeProgressQuery.data
  const exactProgressUnavailable = missingPin || (exactProgressNeedsAuthority && exactProgressFailedRead)
  const deferTerminalEvidence = missingPin || deferScanEvidence({
    unpublished: Boolean(activeRunWithoutPublishedMap),
    active: exactProgressActive,
    pending: exactProgressPending,
    needsAuthority: exactProgressNeedsAuthority,
    failedRead: exactProgressFailedRead,
  })
  const recoveryPhase = activeProgressQuery.data?.phase === 'failed' || activeProgressQuery.data?.phase === 'cancelled'
    ? activeProgressQuery.data.phase
    : unsuccessfulStatus

  const crawlQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessCrawlOptions({
      client: heyClient,
      path: { name: projectName },
      ...(requestedRunId ? { query: { runId: requestedRunId } } : {}),
    }),
    enabled: !deferTerminalEvidence && !recoveryPhase,
  })
  const crawl = exactProgressUnavailable ? undefined : crawlQuery.data
  const resolvedRunId = requestedRunId ?? crawl?.runId ?? null
  const scopedRunQuery = resolvedRunId ? { runId: resolvedRunId } : {}

  usePublishAeroView(projectName, {
    view: 'site-health',
    page: resolvedRunId ? { runId: resolvedRunId } : {},
  })

  const selectedRun = resolvedRunId ? requestedAuditRun : undefined
  const status = activeRunWithoutPublishedMap
    ? activeRunWithoutPublishedMap.status
    : exactProgressActive
      ? activeProgressQuery.data?.status ?? null
      : recoveryPhase ?? crawl?.runStatus ?? selectedRun?.status ?? null

  const scoreReadable = Boolean(resolvedRunId)
    && !exactProgressUnavailable
    && !deferTerminalEvidence
    && !recoveryPhase
    && (status === RunStatuses.completed || status === RunStatuses.partial)

  const scoreQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessOptions({
      client: heyClient,
      path: { name: projectName },
      ...(resolvedRunId ? { query: { runId: resolvedRunId } } : {}),
    }),
    enabled: scoreReadable,
  })
  const score = scoreReadable && scoreQuery.data?.runId === resolvedRunId ? scoreQuery.data : undefined

  const detailsEnabled = Boolean(
    resolvedRunId
    && crawl?.runId === resolvedRunId
    && crawl.hasCrawlData
    && crawl.detailsAvailable
    && !deferTerminalEvidence
    && !recoveryPhase,
  )

  const graphQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessGraphOptions({
      client: heyClient,
      path: { name: projectName },
      query: { ...scopedRunQuery, maxNodes: GRAPH_NODE_LIMIT, maxEdges: GRAPH_EDGE_LIMIT },
    }),
    enabled: detailsEnabled,
  })

  const issuesQuery = useQuery({
    queryKey: ['agent-readiness-issues-all', projectName, resolvedRunId],
    queryFn: ({ signal }) => fetchAllIssuesForRun(projectName, resolvedRunId, signal),
    enabled: Boolean(resolvedRunId && score?.hasData && !deferTerminalEvidence && !recoveryPhase),
  })

  const deadLinkDetailsEnabled = detailsEnabled
    && (crawl?.deadLinks.state === 'complete' || crawl?.deadLinks.state === 'partial')

  const deadLinksQuery = useQuery({
    queryKey: ['agent-readiness-dead-links-all', projectName, resolvedRunId],
    queryFn: ({ signal }) => fetchAllDeadLinksForRun(projectName, resolvedRunId, signal),
    enabled: deadLinkDetailsEnabled,
  })

  const scoredPagesInput = {
    client: heyClient,
    path: { name: projectName },
    query: {
      ...scopedRunQuery,
      auditState: 'success',
      urlVersions: 'exclude' as const,
      sort: 'score-asc' as const,
      limit: INVENTORY_LIMIT,
    },
  }
  const scoredPagesQuery = useInfiniteQuery({
    ...getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteOptions(scoredPagesInput),
    enabled: detailsEnabled,
    initialPageParam: scoredPagesInput,
    getNextPageParam: lastPage => (
      lastPage.nextCursor
        ? { path: scoredPagesInput.path, query: { ...scoredPagesInput.query, cursor: lastPage.nextCursor } }
        : undefined
    ),
  })

  const unlistedPagesInput = {
    client: heyClient,
    path: { name: projectName },
    query: {
      ...scopedRunQuery,
      inventoryEligible: false,
      urlVersions: 'exclude' as const,
      sort: 'path' as const,
      limit: INVENTORY_LIMIT,
    },
  }
  const unlistedPagesQuery = useInfiniteQuery({
    ...getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteOptions(unlistedPagesInput),
    enabled: detailsEnabled,
    initialPageParam: unlistedPagesInput,
    getNextPageParam: lastPage => (
      lastPage.nextCursor
        ? { path: unlistedPagesInput.path, query: { ...unlistedPagesInput.query, cursor: lastPage.nextCursor } }
        : undefined
    ),
  })

  const factorPagesQuery = useQuery({
    queryKey: ['agent-readiness-factor-pages-all', projectName, resolvedRunId],
    queryFn: ({ signal }) => fetchAllFactorPagesForRun(projectName, resolvedRunId, signal),
    enabled: Boolean(score?.hasData && resolvedRunId && !deferTerminalEvidence && !recoveryPhase),
  })

  // Trend history for Fixed tab baseline & previous scan detection
  const trendHistoryQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessTrendOptions({
      client: heyClient,
      path: { name: projectName },
      query: { limit: 365 },
    }),
    enabled: Boolean(score?.hasData && score.previousAuditedAt),
  })

  const previousTrendPoint = useMemo(() => {
    if (!score?.previousAuditedAt || !resolvedRunId) return null
    const points = trendHistoryQuery.data?.points ?? []
    const match = points.find(
      point => point.auditedAt === score.previousAuditedAt && point.runId !== resolvedRunId,
    )
    return match ?? null
  }, [resolvedRunId, score?.previousAuditedAt, trendHistoryQuery.data?.points])

  const fixedComparisonEligible = Boolean(
    score?.hasData
    && score.runStatus === RunStatuses.completed
    && crawl?.complete === true
    && score.deltaUnavailableReason !== 'sites-changed'
    && previousTrendPoint
    && issuesQuery.data?.data?.state === 'available'
    && !issuesQuery.data.forbidden
    && (trendHistoryQuery.data?.points.length ?? 0) >= 2,
  )

  const previousIssuesQuery = useQuery({
    queryKey: ['agent-readiness-issues-all', projectName, previousTrendPoint?.runId ?? null],
    queryFn: ({ signal }) => fetchAllIssuesForRun(projectName, previousTrendPoint?.runId ?? null, signal),
    enabled: fixedComparisonEligible && Boolean(previousTrendPoint?.runId),
  })

  const hasMultipleScans = (trendHistoryQuery.data?.points.length ?? 0) >= 2
    || auditScans.filter(scan => scan.status === 'completed' || scan.status === 'partial').length >= 2

  const pageChangesQuery = useQuery({
    queryKey: ['agent-readiness-page-changes', projectName, resolvedRunId],
    queryFn: ({ signal }) => fetchPreviousScoresMap(projectName, resolvedRunId, signal),
    enabled: Boolean(detailsEnabled && hasMultipleScans && score?.hasData),
  })

  const graphPages = graphQuery.data?.runId === resolvedRunId ? graphQuery.data.nodes ?? [] : []
  const graphEdges = graphQuery.data?.runId === resolvedRunId ? graphQuery.data.edges ?? [] : []
  const graphReady = graphQuery.data?.runId === resolvedRunId && graphQuery.data.layout.state === 'ready'
  const effectiveView: PrimaryView = primaryView === 'pages' && graphReady ? 'pages' : 'score'

  const hasFailedGraphNodes = useMemo(
    () => graphPages.some(node => siteGraphVisualState(node) === 'failed'),
    [graphPages],
  )
  const failedPagesQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessCrawlPagesOptions({
      client: heyClient,
      path: { name: projectName },
      query: { ...scopedRunQuery, healthState: 'failed', urlVersions: 'exclude', limit: INVENTORY_LIMIT },
    }),
    enabled: Boolean(detailsEnabled && effectiveView === 'pages' && hasFailedGraphNodes),
  })
  const failedStatusByKey = useMemo(() => {
    const map = new Map<string, number | null>()
    for (const page of failedPagesQuery.data?.pages ?? []) {
      map.set(page.nodeKey, page.httpStatus ?? null)
    }
    return map
  }, [failedPagesQuery.data?.pages])

  // Data derivations
  const crawlSites = crawl?.sites ?? []
  const crawlSiteHosts = useMemo(() => crawlSites.map(site => site.host), [crawlSites])
  const rootHost = siteHostFromUrl(crawl?.rootUrl ?? null)
  const movedSite = movedSiteHosts(crawl?.requestedRootUrl ?? null, crawl?.rootUrl ?? null)

  const issuesPayload = issuesQuery.data?.data ?? null
  const issuesForbidden = Boolean(issuesQuery.data?.forbidden)
  const issuesUsable = Boolean(
    !issuesForbidden
    && issuesPayload
    && (issuesPayload.state === 'available' || issuesPayload.state === 'partial'),
  )
  const allIssues = useMemo(
    () => (issuesUsable ? [...(issuesPayload?.issues ?? [])].sort((a, b) => b.affectedPages - a.affectedPages) : []),
    [issuesPayload?.issues, issuesUsable],
  )
  const actionableIssues = useMemo(
    () => allIssues.filter(issue => issue.disposition === 'actionable'),
    [allIssues],
  )
  const worthALookIssues = useMemo(
    () => allIssues.filter(issue => issue.disposition !== 'actionable'),
    [allIssues],
  )

  const fixedIssues = useMemo(() => {
    if (!fixedComparisonEligible) return []
    const prevPayload = previousIssuesQuery.data?.data
    if (!prevPayload || previousIssuesQuery.data?.forbidden) return []
    if (prevPayload.state !== 'available' || !prevPayload.complete) return []
    const currentKeys = new Set(
      allIssues.filter(issue => issue.stableIdentity).map(issue => issueIdentityKey(issue)),
    )
    return prevPayload.issues
      .filter(issue => issue.stableIdentity && !currentKeys.has(issueIdentityKey(issue)))
      .sort((left, right) => right.affectedPages - left.affectedPages)
  }, [allIssues, fixedComparisonEligible, previousIssuesQuery.data])

  const groupedDeadLinks = useMemo<GroupedDeadLink[]>(() => {
    const payload = deadLinksQuery.data
    if (!payload || (payload.state !== 'complete' && payload.state !== 'partial')) return []
    const byTarget = new Map<string, { statusCode: number | null; sources: Set<string> }>()
    for (const row of payload.deadLinks) {
      if (!row.targetUrl) continue
      let entry = byTarget.get(row.targetUrl)
      if (!entry) {
        entry = {
          statusCode: typeof row.evidence.statusCode === 'number' ? row.evidence.statusCode : null,
          sources: new Set(),
        }
        byTarget.set(row.targetUrl, entry)
      } else if (entry.statusCode === null && typeof row.evidence.statusCode === 'number') {
        entry.statusCode = row.evidence.statusCode
      }
      if (row.sourceUrl) entry.sources.add(row.sourceUrl)
    }
    return [...byTarget.entries()]
      .map(([targetUrl, info]) => ({
        targetUrl,
        statusCode: info.statusCode,
        sources: [...info.sources].sort(),
      }))
      .sort((left, right) => right.sources.length - left.sources.length || left.targetUrl.localeCompare(right.targetUrl))
  }, [deadLinksQuery.data])

  const scoredPages = useMemo(
    () => scoredPagesQuery.data?.pages.flatMap(batch => (batch.runId === resolvedRunId ? batch.pages : [])) ?? [],
    [resolvedRunId, scoredPagesQuery.data?.pages],
  )
  const scoredPagesTotal = scoredPagesQuery.data?.pages[0]?.total ?? scoredPages.length
  const skippedUrlVersions = urlVersionsFound(scoredPagesQuery.data?.pages[0]?.inventorySummary)

  const unlistedPages = useMemo(
    () => unlistedPagesQuery.data?.pages.flatMap(batch => (batch.runId === resolvedRunId ? batch.pages : [])) ?? [],
    [resolvedRunId, unlistedPagesQuery.data?.pages],
  )
  const unlistedPagesTotal = unlistedPagesQuery.data?.pages[0]?.total ?? unlistedPages.length

  const factorPages = factorPagesQuery.data ?? []
  const weakCheckCountByUrl = useMemo(() => {
    const map = new Map<string, number>()
    for (const page of factorPages) {
      if (page.status !== 'success') continue
      const weakCount = page.factors.filter(factor => factor.score < 70).length
      map.set(page.url, weakCount)
    }
    return map
  }, [factorPages])

  const pageScoresByKeyOrUrl = useMemo(() => {
    const map = new Map<string, number>()
    for (const page of scoredPages) {
      if (page.auditScore != null) {
        map.set(page.nodeKey, page.auditScore)
        map.set(page.url, page.auditScore)
      }
    }
    for (const page of factorPages) {
      if (page.status === 'success' && !map.has(page.url)) {
        map.set(page.url, page.overallScore)
      }
    }
    for (const node of graphPages) {
      if (node.auditScore != null && !map.has(node.nodeKey)) {
        map.set(node.nodeKey, node.auditScore)
      }
      if (node.auditScore != null && !map.has(node.url)) {
        map.set(node.url, node.auditScore)
      }
    }
    return map
  }, [factorPages, graphPages, scoredPages])

  // The same order as "Fix these first". Scans without points fall back to the weakest score.
  const factorsByPoints = useMemo<SiteAuditFactorSummaryDto[]>(
    () => [...(score?.factors ?? [])].sort((left, right) => (right.potentialPoints ?? -1) - (left.potentialPoints ?? -1) || left.avgScore - right.avgScore),
    [score?.factors],
  )
  const hasPoints = factorsByPoints.some(factor => factor.potentialPoints != null)
  const firstFixes = useMemo(() => score && hasPoints ? readinessFixes(score).slice(0, FIRST_FIXES) : [], [hasPoints, score])

  const factorNameMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const factor of score?.factors ?? []) {
      map.set(factor.id, factor.name)
    }
    return map
  }, [score?.factors])

  // List tabs (AR-7)
  const availableTabs = useMemo<readonly [ListTabId, string, number][]>(() => {
    const tabs: [ListTabId, string, number][] = []
    if (issuesUsable && actionableIssues.length > 0) {
      tabs.push(['fix', 'To fix', actionableIssues.length])
    }
    if (issuesUsable && worthALookIssues.length > 0) {
      tabs.push(['look', 'Worth a look', worthALookIssues.length])
    }
    if (fixedIssues.length > 0) {
      tabs.push(['fixed', 'Fixed', fixedIssues.length])
    }
    if (factorsByPoints.length > 0) {
      tabs.push(['checks', 'Checks', factorsByPoints.length])
    }
    if (detailsEnabled && scoredPagesTotal > 0) {
      tabs.push(['pages', 'Pages', scoredPagesTotal])
    }
    if (detailsEnabled && unlistedPagesTotal > 0) {
      tabs.push(['out', 'Left out of search', unlistedPagesTotal])
    }
    if (deadLinkDetailsEnabled && groupedDeadLinks.length > 0) {
      tabs.push(['dead', 'Broken links', groupedDeadLinks.length])
    }
    return tabs
  }, [
    actionableIssues.length,
    deadLinkDetailsEnabled,
    detailsEnabled,
    factorsByPoints.length,
    fixedIssues.length,
    groupedDeadLinks.length,
    issuesUsable,
    scoredPagesTotal,
    unlistedPagesTotal,
    worthALookIssues.length,
  ])

  const activeTab: ListTabId | null = useMemo(() => {
    if (availableTabs.length === 0) return null
    if (requestedTab && availableTabs.some(([id]) => id === requestedTab)) return requestedTab
    return availableTabs[0]![0]
  }, [availableTabs, requestedTab])

  const selectListTab = useCallback((nextTab: ListTabId) => {
    setRequestedTab(nextTab)
    setOpenRowKey(null)
    if (nextTab !== 'pages') setPinnedPageUrl(null)
  }, [])

  useEffect(() => {
    if (
      activeTab !== 'pages'
      || !pinnedPageUrl
      || scoredPages.some(page => page.url === pinnedPageUrl)
      || !scoredPagesQuery.hasNextPage
      || scoredPagesQuery.isFetchingNextPage
    ) return
    void scoredPagesQuery.fetchNextPage()
  }, [
    activeTab,
    pinnedPageUrl,
    scoredPages,
    scoredPagesQuery.fetchNextPage,
    scoredPagesQuery.hasNextPage,
    scoredPagesQuery.isFetchingNextPage,
  ])

  const openPageInPagesTab = useCallback((url: string) => {
    const displayPath = displayPagePath(url, rootHost) || url
    const find = displayPath.length > 1 ? displayPath : ''
    setRequestedTab('pages')
    setSearchByTab(prev => ({ ...prev, pages: find }))
    setPinnedPageUrl(url)
    setOpenRowKey(url)
    queueMicrotask(() => {
      pinnedPageButtonRef.current?.focus({ preventScroll: false })
      listHeadingRef.current?.scrollIntoView?.({ block: 'nearest' })
    })
  }, [rootHost])

  const showChecks = useCallback((factorId: string | null) => {
    setRequestedTab('checks')
    setSearchByTab(prev => ({ ...prev, checks: '' }))
    setOpenRowKey(factorId)
    setPinnedPageUrl(null)
    queueMicrotask(() => {
      listHeadingRef.current?.scrollIntoView?.({ block: 'start' })
    })
  }, [setRequestedTab])

  const openFindingsFromCheck = useCallback((targetTab: 'fix' | 'look', searchLabel: string) => {
    setRequestedTab(targetTab)
    setSearchByTab(prev => ({ ...prev, [targetTab]: searchLabel }))
    setOpenRowKey(null)
    setPinnedPageUrl(null)
    queueMicrotask(() => {
      listHeadingRef.current?.scrollIntoView?.({ block: 'nearest' })
    })
  }, [])

  // Scan again sheet defaults & submit
  const scanShownDeadLinksDefault = crawl?.deadLinks?.state === 'complete' || crawl?.deadLinks?.state === 'partial'
  const effectiveCheckDeadLinks = checkDeadLinksOverride ?? scanShownDeadLinksDefault

  const savedMaxPages = projectQuery.data?.siteAuditMaxPages ?? null
  const defaultBudgetValue = savedMaxPages === null ? 'whole' : String(savedMaxPages)
  const pageBudgetValue = pageBudgetOverride ?? defaultBudgetValue
  const budgetOptions = useMemo(() => {
    if (savedMaxPages === null) return PAGES_TO_READ_OPTIONS
    if (PAGES_TO_READ_OPTIONS.some(option => option.numeric === savedMaxPages)) return PAGES_TO_READ_OPTIONS
    return [
      ...PAGES_TO_READ_OPTIONS,
      { value: String(savedMaxPages), label: PAGE_BUDGET_PRESETS.find(p => p.value === savedMaxPages)?.label ?? savedMaxPages.toLocaleString('en-US'), numeric: savedMaxPages },
    ]
  }, [savedMaxPages])

  const nextScanSiteChoices = scanSiteChoices(projectQuery.data)
  const nextScanSites = (nextScanSiteTicks ?? projectQuery.data?.siteAuditDomains ?? [])
    .filter(site => nextScanSiteChoices.owned.includes(site))
  const expectedMainDomain = projectQuery.data?.canonicalDomain

  const conflictingActiveAudit = activeAudit && activeAudit.runId !== requestedRunId ? activeAudit : null
  const scanBusy = runMutation.isPending
    || Boolean(activeRunWithoutPublishedMap)
    || Boolean(conflictingActiveAudit)
    || exactProgressActive
    || exactProgressPending

  const startScan = () => {
    if (!scanControlsVisible || !expectedMainDomain || scanBusy) return
    setScanSheetOpen(false)
    setSelectedRunId(null)
    setOpenRowKey(null)
    setPinnedPageUrl(null)
    if (initialRunId) onRunChange?.(undefined)

    const chosenOption = budgetOptions.find(option => option.value === pageBudgetValue) ?? PAGES_TO_READ_OPTIONS[0]!
    const maxPagesPayload = chosenOption.numeric === null
      ? (savedMaxPages === null ? undefined : SITE_AUDIT_MAX_PAGE_LIMIT)
      : chosenOption.numeric

    runMutation.mutate({
      projectName,
      projectId,
      projectLabel: projectQuery.data?.displayName || projectName,
      body: {
        checkDeadLinks: effectiveCheckDeadLinks,
        ...(includeGeo ? { includeGeo: true } : {}),
        ...(!includeAgentSkills ? { includeAgentSkills: false } : {}),
        ...(maxPagesPayload !== undefined ? { maxPages: maxPagesPayload } : {}),
        expectedMainDomain,
        sites: nextScanSites,
      },
    })
    setNextScanSiteTicks(null)
  }

  const selectRun = (runId: string) => {
    setSelectedRunId(runId || null)
    setReleasedRescanRunId(rescanRunId)
    setOpenRowKey(null)
    setPinnedPageUrl(null)
    onRunChange?.(runId || undefined)
  }

  // Numbers row derivations (AR-3, AR-4)
  const deadLinksState = deadLinksQuery.data?.state ?? crawl?.deadLinks?.state ?? 'unavailable'
  const scanDetailsFailed = crawlQuery.isError && !crawl
  const scanDetailsLoading = !crawl && crawlQuery.isLoading
  const deadLinksDisabledOrUnavailable = !scanDetailsFailed && !scanDetailsLoading && (deadLinksState === 'disabled' || deadLinksState === 'unavailable')
  const deadLinksChecked = deadLinksQuery.data && (deadLinksQuery.data.state === 'complete' || deadLinksQuery.data.state === 'partial')
    ? deadLinksQuery.data.checked
    : crawl?.deadLinks && 'checked' in crawl.deadLinks
      ? crawl.deadLinks.checked
      : 0
  const deadLinksUnverified = deadLinksQuery.data && (deadLinksQuery.data.state === 'complete' || deadLinksQuery.data.state === 'partial')
    ? deadLinksQuery.data.unverified
    : crawl?.deadLinks && 'unverified' in crawl.deadLinks
      ? crawl.deadLinks.unverified
      : 0

  const latestStatus = latestScan?.status
  const showingEarlier = !selectedRunId
    && !finishedRescanRunId
    && latestScan
    && latestScan.runId !== requestedRunId
    && (latestStatus === RunStatuses.failed || latestStatus === RunStatuses.cancelled || latestStatus === RunStatuses.partial)

  const scannedDateLabel = formatMonDay(score?.auditedAt)
  const domainLabel = projectQuery.data?.canonicalDomain ?? crawl?.requestedRootUrl ?? null

  const scanAgainButton = scanControlsVisible ? (
    <WriteButton
      type="button"
      variant={score?.hasData ? 'outline' : 'default'}
      size="default"
      disabled={scanBusy}
      onClick={() => setScanSheetOpen(true)}
      className="h-10 rounded-lg text-copy-15-strong"
    >
      <Gauge className="size-4" aria-hidden="true" />
      {activeAudit?.status === 'running'
        ? 'Scan running'
        : activeAudit?.status === 'queued'
          ? 'Scan queued'
          : score?.hasData
            ? 'Scan again'
            : 'Scan the site'}
    </WriteButton>
  ) : null

  const scanSheet = scanControlsVisible ? (
    <Sheet open={scanSheetOpen} onOpenChange={setScanSheetOpen}>
      <SheetContent aria-label={score?.hasData ? 'Scan again' : 'Scan the site'}>
        <SheetHeader>
          <SheetTitle>{score?.hasData ? 'Scan again' : 'Scan the site'}</SheetTitle>
          <SheetDescription>
            Reads {expectedMainDomain ?? 'this site'} the way an AI agent does. It costs nothing and takes a few minutes
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 flex flex-1 flex-col gap-6 overflow-y-auto pr-1">
          <Fields one>
            <Field label="Pages to read" htmlFor={budgetFieldId}>
              <select
                id={budgetFieldId}
                value={pageBudgetValue}
                disabled={scanBusy || projectQuery.isPending}
                onChange={event => setPageBudgetOverride(event.target.value)}
              >
                {budgetOptions.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          </Fields>

          {nextScanSiteChoices.main && nextScanSiteChoices.owned.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-copy-15-strong text-primary">Sites</h3>
              <Ticks rows label="Sites">
                <Tick
                  label={nextScanSiteChoices.main}
                  checked
                  disabled
                  quiet="Main domain"
                  onChange={() => {}}
                />
                {nextScanSiteChoices.owned.map(site => (
                  <Tick
                    key={site}
                    label={site}
                    checked={nextScanSites.includes(site)}
                    disabled={scanBusy}
                    onChange={checked => setNextScanSiteTicks(toggleSite(nextScanSiteChoices.owned, nextScanSites, site, checked))}
                  />
                ))}
              </Ticks>
            </div>
          )}

          <div className="space-y-2">
            <h3 className="text-copy-15-strong text-primary">Also check</h3>
            <Ticks rows label="Also check">
              <Tick
                label="Broken links"
                quiet="Slower on a large site"
                checked={effectiveCheckDeadLinks}
                disabled={scanBusy}
                onChange={checked => setCheckDeadLinksOverride(checked)}
              />
              <Tick
                label="Places you serve"
                quiet="For local businesses"
                checked={includeGeo}
                disabled={scanBusy}
                onChange={setIncludeGeo}
              />
              <Tick
                label="Forms and agent tools"
                quiet="What an agent can do here"
                checked={includeAgentSkills}
                disabled={scanBusy}
                onChange={setIncludeAgentSkills}
              />
            </Ticks>
          </div>

          <Saves
            className="mt-auto pt-2"
            primary={
              <WriteButton
                type="button"
                disabled={scanBusy || projectQuery.isPending || !expectedMainDomain}
                onClick={startScan}
                className="h-10 rounded-lg text-copy-15-strong"
              >
                Start scan
              </WriteButton>
            }
            onCancel={() => setScanSheetOpen(false)}
          />
        </div>
      </SheetContent>
    </Sheet>
  ) : null

  // Top loading / recovery / active / empty states
  if (auditRunsQuery.isLoading && !requestedRunId) {
    return (
      <div className="py-8 text-copy-14 text-secondary" role="status">
        Loading Agent Readiness…
      </div>
    )
  }

  if (exactProgressUnavailable) {
    return (
      <div className="space-y-6">
        {scanSheet}
        <section role="alert" className="border-t border-(--line-row) py-6">
          <h2 className="text-heading-18 text-primary">Selected scan unavailable</h2>
          <p className="mt-1 text-copy-14 text-secondary">
            {missingPin ? 'The linked scan was not found in this project.' : 'The selected scan could not be loaded.'}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => selectRun('')}>View latest scan</Button>
            <Button size="sm" variant="outline" disabled={activeProgressQuery.isFetching} onClick={() => { void activeProgressQuery.refetch() }}>
              Retry scan
            </Button>
          </div>
        </section>
      </div>
    )
  }

  if (recoveryPhase) {
    return (
      <div className="space-y-6">
        {scanSheet}
        <TerminalScanRecoveryState
          phase={recoveryPhase}
          progress={activeProgressQuery.data}
          onRetryDetails={activeProgressQuery.isError ? () => { void activeProgressQuery.refetch() } : undefined}
          onRunAgain={scanControlsVisible && !scanBusy ? () => setScanSheetOpen(true) : undefined}
        />
      </div>
    )
  }

  if (deferTerminalEvidence) {
    return (
      <div className="space-y-6">
        {scanSheet}
        <ActiveScanState
          status={activeProgressQuery.data?.phase ?? (activeRunWithoutPublishedMap?.status === 'running' ? 'running' : 'queued')}
          progress={activeProgressQuery.data}
          progressError={activeProgressQuery.isError}
          onRetryProgress={() => { void activeProgressQuery.refetch() }}
        />
      </div>
    )
  }

  if (!scoreReadable || (scoreQuery.isLoading && !score)) {
    if (!requestedRunId || (crawlQuery.isSuccess && !crawlQuery.data?.hasCrawlData && (!scoreQuery.data || !scoreQuery.data.hasData))) {
      return (
        <div className="space-y-6">
          {scanSheet}
          <section className="py-8">
            <h2 className="text-heading-18 text-primary">This site has not been scanned</h2>
            <p className="mt-2 max-w-md text-copy-14 text-secondary">
              {embedded
                ? 'The results appear here after the first scan'
                : managedScanForViewer
                  ? MANAGED_SCANS_COPY
                  : 'A scan reads the site the way an AI agent does and lists what to fix'}
            </p>
            {!embedded && scanAgainButton && <div className="mt-5">{scanAgainButton}</div>}
            {managedScanForViewer && (
              <div className="mt-4">
                <ManagedSweepStatus projectName={projectName} kind={RunKinds['site-audit']} loadSchedule={!publicDemo} />
              </div>
            )}
          </section>
        </div>
      )
    }

    return (
      <div className="flex min-h-40 items-center gap-2 py-8 text-copy-14 text-secondary" role="status">
        <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
        Loading Agent Readiness…
      </div>
    )
  }

  if (scoreQuery.error && !score) {
    return (
      <div className="space-y-6">
        {scanSheet}
        <section className="border-t border-(--line-row) py-6" role="alert">
          <h2 className="text-heading-18 text-negative">Agent Readiness could not load</h2>
          <p className="mt-1 text-copy-14 text-secondary">{extractErrorMessage(scoreQuery.error)}</p>
          <Button type="button" variant="outline" size="sm" className="mt-4" onClick={() => { void scoreQuery.refetch() }}>
            Try again
          </Button>
        </section>
      </div>
    )
  }

  const hasScoreData = Boolean(score?.hasData)
  if (!hasScoreData && !crawl?.hasCrawlData) {
    return (
      <div className="space-y-6">
        {scanSheet}
        <section className="py-8">
          <h2 className="text-heading-18 text-primary">This site has not been scanned</h2>
          <p className="mt-2 max-w-md text-copy-14 text-secondary">
            {embedded
              ? 'The results appear here after the first scan'
              : managedScanForViewer
                ? MANAGED_SCANS_COPY
                : 'A scan reads the site the way an AI agent does and lists what to fix'}
          </p>
          {!embedded && scanAgainButton && <div className="mt-5">{scanAgainButton}</div>}
        </section>
      </div>
    )
  }

  // Score base line (AR-3)
  const roundedScore = hasScoreData && score ? Math.round(score.aggregateScore) : null
  const prevRounded = hasScoreData && score?.previousScore != null ? Math.round(score.previousScore) : null
  const scoreBase = !hasScoreData || !score
    ? ''
    : score.deltaUnavailableReason === 'sites-changed'
      ? 'out of 100'
      : prevRounded === null
        ? 'out of 100, first scan'
        : prevRounded === roundedScore
          ? `out of 100, same as ${formatMonDay(score.previousAuditedAt) ?? 'last scan'}`
          : `out of 100, was ${prevRounded}`
  const displayedPagesAudited = hasScoreData && score ? score.pagesAudited : (crawl?.counts.pagesFetched ?? 0)
  const displayedPagesDiscovered = hasScoreData && score ? score.pagesDiscovered : (crawl?.counts.pagesDiscovered ?? 0)

  const pagesCheckedText = [
    ...(crawl?.counts.pagesFetched != null ? [`Pages checked: ${metricValue(crawl.counts.pagesFetched)}.`] : []),
    'How many of the pages it found this scan actually loaded.',
    ...(crawl?.linksRemovedAt ? ['The map is kept for recent scans only.'] : []),
  ].join(' ')

  const handleMetricKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: PrimaryView) => {
    if (!graphReady) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const next: PrimaryView = event.key === 'Home'
        ? 'score'
        : event.key === 'End'
          ? 'pages'
          : current === 'score'
            ? 'pages'
            : 'score'
      setPrimaryView(next)
      document.getElementById(`${metricTabsId}-${next}`)?.focus()
    }
  }

  // Active tab list data
  const currentTabSearch = activeTab ? (searchByTab[activeTab] ?? '') : ''
  const setCurrentTabSearch = (value: string) => {
    if (!activeTab) return
    setSearchByTab(prev => ({ ...prev, [activeTab]: value }))
    setVisibleRowsByTab(prev => ({ ...prev, [activeTab]: INITIAL_LIST_ROWS }))
    setOpenRowKey(null)
  }
  const normalizedSearch = currentTabSearch.trim().toLocaleLowerCase()
  const currentVisibleLimit = activeTab ? (visibleRowsByTab[activeTab] ?? INITIAL_LIST_ROWS) : INITIAL_LIST_ROWS

  const renderIssueRows = (list: readonly SiteAuditIssueDto[]) => {
    const filtered = normalizedSearch
      ? list.filter(issue => {
          const factorRaw = issue.factorId ? (factorNameMap.get(issue.factorId) ?? '') : ''
          const factorPlain = issue.factorId ? plainFactorName(issue.factorId, factorRaw) : UNASSIGNED_FACTOR_PLAIN_NAME
          return `${issue.message} ${factorPlain} ${factorRaw}`.toLocaleLowerCase().includes(normalizedSearch)
        })
      : list
    const visible = filtered.slice(0, currentVisibleLimit)
    const checkColWidth = embedded ? 'min-[1100px]:w-[352px]' : 'w-[240px]'

    return (
      <>
        {visible.length === 0 ? (
          <p className="border-t border-(--line-row) py-8 text-copy-14 text-secondary">
            {normalizedSearch ? 'No matches' : 'Nothing to show.'}
          </p>
        ) : (
          <div className="overflow-x-hidden border-t border-(--line-control)">
            <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
              <thead className="max-md:sr-only">
                <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                  <th scope="col" className="pr-4 font-medium">Finding</th>
                  <th scope="col" className={cn('pr-4 font-medium', checkColWidth)}>Check</th>
                  <th scope="col" className="w-[130px] pr-4 font-medium">Pages</th>
                  <th scope="col" className="w-12"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {visible.map(issue => {
                  const isOpen = openRowKey === issue.id
                  const factorRaw = issue.factorId ? (factorNameMap.get(issue.factorId) ?? issue.factorId) : UNASSIGNED_FACTOR_PLAIN_NAME
                  const factorPlain = issue.factorId ? plainFactorName(issue.factorId, factorRaw) : UNASSIGNED_FACTOR_PLAIN_NAME
                  const findingLabel = formatIssueFinding(issue.message)
                  return (
                    <Fragment key={issue.id}>
                      <tr className={cn('min-h-15 border-b border-(--line-row)', PHONE_ROW)}>
                        <td className={cn('py-4 pr-4 text-copy-15-strong text-primary', PHONE_ROW_NAME_BESIDE_ARROW)}>
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            onClick={() => setOpenRowKey(isOpen ? null : issue.id)}
                            className="text-left text-copy-15-strong text-primary transition-colors hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                          >
                            <span data-quote="">{findingLabel}</span>
                          </button>
                        </td>
                        <td className={cn('py-4 pr-4 text-copy-14 text-secondary', checkColWidth, PHONE_ROW_FACT)}>
                          <span title={factorRaw} className="block truncate">{factorPlain}</span>
                        </td>
                        <td className={cn('w-[130px] py-4 pr-4 text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                          {issue.affectedPages.toLocaleString('en-US')} of {displayedPagesAudited.toLocaleString('en-US')}
                          <span className="md:hidden"> pages</span>
                        </td>
                        <td className={cn('py-4 text-right', PHONE_ROW_ARROW)}>
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Hide' : 'Show'} details for ${findingLabel}`}
                            onClick={() => setOpenRowKey(isOpen ? null : issue.id)}
                            className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                          >
                            <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')} />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr data-opened="" className="border-b border-(--line-row) max-md:block">
                          <td colSpan={4} className="pb-5 pt-2 max-md:block">
                            <IssueDetailPanel
                              projectName={projectName}
                              runId={resolvedRunId}
                              issue={issue}
                              pageScoresByKeyOrUrl={pageScoresByKeyOrUrl}
                              rootHost={rootHost}
                              siteHosts={crawlSiteHosts}
                              embedded={embedded}
                              onOpenPage={openPageInPagesTab}
                            />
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
        <ShowMoreRows
          buttonRef={showMoreRef}
          visibleCount={visible.length}
          totalCount={filtered.length}
          itemLabel="findings"
          initialLimit={INITIAL_LIST_ROWS}
          onShowMore={() => setVisibleRowsByTab(prev => ({ ...prev, [activeTab!]: currentVisibleLimit + 100 }))}
          onShowFewer={() => setVisibleRowsByTab(prev => ({ ...prev, [activeTab!]: INITIAL_LIST_ROWS }))}
        />
      </>
    )
  }

  const renderFixedRows = () => {
    const visible = fixedIssues.slice(0, currentVisibleLimit)
    const prevDate = formatMonDay(score?.previousAuditedAt)
    return (
      <>
        {prevDate && (
          <p className="mb-3 text-copy-14 text-secondary">Since the scan on {prevDate}</p>
        )}
        <div className="overflow-x-hidden border-t border-(--line-control)">
          <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
            <thead className="max-md:sr-only">
              <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                <th scope="col" className="pr-4 font-medium">Finding</th>
                <th scope="col" className="w-[240px] pr-4 font-medium">Check</th>
                <th scope="col" className="w-[150px] text-right font-medium">Pages fixed</th>
              </tr>
            </thead>
            <tbody className="max-md:block">
              {visible.map(issue => {
                const factorRaw = issue.factorId ? (factorNameMap.get(issue.factorId) ?? issue.factorId) : UNASSIGNED_FACTOR_PLAIN_NAME
                const factorPlain = issue.factorId ? plainFactorName(issue.factorId, factorRaw) : UNASSIGNED_FACTOR_PLAIN_NAME
                return (
                  <tr key={issue.id} className={cn('min-h-15 border-b border-(--line-row)', PHONE_ROW)}>
                    <td className={cn('py-4 pr-4 text-copy-15-strong text-primary', PHONE_ROW_NAME)}>
                      <span data-quote="">{formatIssueFinding(issue.message)}</span>
                    </td>
                    <td className={cn('w-[240px] py-4 pr-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>
                      <span title={factorRaw} className="block truncate">{factorPlain}</span>
                    </td>
                    <td className={cn('w-[150px] py-4 text-right text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                      {issue.affectedPages.toLocaleString('en-US')}
                      <span className="md:hidden"> {issue.affectedPages === 1 ? 'page' : 'pages'} fixed</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <ShowMoreRows
          buttonRef={showMoreRef}
          visibleCount={visible.length}
          totalCount={fixedIssues.length}
          itemLabel="findings"
          initialLimit={INITIAL_LIST_ROWS}
          onShowMore={() => setVisibleRowsByTab(prev => ({ ...prev, fixed: currentVisibleLimit + 100 }))}
          onShowFewer={() => setVisibleRowsByTab(prev => ({ ...prev, fixed: INITIAL_LIST_ROWS }))}
        />
      </>
    )
  }

  const renderChecksRows = () => {
    const filtered = normalizedSearch
      ? factorsByPoints.filter(factor =>
          `${plainFactorName(factor.id, factor.name)} ${factor.name}`.toLocaleLowerCase().includes(normalizedSearch),
        )
      : factorsByPoints
    const visible = filtered.slice(0, currentVisibleLimit)

    return (
      <>
        {visible.length === 0 ? (
          <p className="border-t border-(--line-row) py-8 text-copy-14 text-secondary">No matches</p>
        ) : (
          <div className="overflow-x-hidden border-t border-(--line-control)">
            <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
              <thead className="max-md:sr-only">
                <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                  <th scope="col" className="pr-4 font-medium">Check</th>
                  <th scope="col" className="w-[120px] pr-4 text-right font-medium">Score</th>
                  <th scope="col" className="w-[160px] pr-4 text-right font-medium">Pages that pass</th>
                  <th scope="col" className="w-[130px] pr-4 text-right font-medium">Partly pass</th>
                  <th scope="col" className="w-[120px] pr-4 text-right font-medium">Fail</th>
                  {hasPoints && <th scope="col" className="w-[150px] pr-4 text-right font-medium">Points to gain</th>}
                  <th scope="col" className="w-12"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {visible.map(factor => {
                  const isOpen = openRowKey === factor.id
                  const plainName = plainFactorName(factor.id, factor.name)
                  const crossCutting = score?.crossCuttingIssues.find(item => item.factorId === factor.id)
                  const factorWeakPages = isOpen
                    ? factorPages
                        .flatMap(page => {
                          if (page.status !== 'success') return []
                          const hit = page.factors.find(item => item.id === factor.id)
                          return hit && hit.score < 70 ? [{ url: page.url, score: hit.score }] : []
                        })
                        .sort((left, right) => left.score - right.score)
                    : []
                  const factorIssues = isOpen ? allIssues.filter(issue => issue.factorId === factor.id) : []

                  return (
                    <Fragment key={factor.id}>
                      <tr className={cn('min-h-15 border-b border-(--line-row)', PHONE_ROW)}>
                        <td className={cn('py-4 pr-4 text-copy-15-strong text-primary', PHONE_ROW_NAME_BESIDE_ARROW)}>
                          <button
                            type="button"
                            title={factor.name}
                            aria-expanded={isOpen}
                            onClick={() => setOpenRowKey(isOpen ? null : factor.id)}
                            className="text-left text-copy-15-strong text-primary transition-colors hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                          >
                            {plainName}
                          </button>
                        </td>
                        <td className={cn('w-[120px] py-4 pr-4 text-right text-copy-14 tabular-nums text-primary', PHONE_ROW_FACT)}>
                          <span className="md:hidden text-secondary">Score </span>
                          {Math.round(factor.avgScore)}
                        </td>
                        <td className={cn('w-[160px] py-4 pr-4 text-right text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                          {factor.pagesPassing.toLocaleString('en-US')}
                          <span className="md:hidden"> pass</span>
                        </td>
                        <td className={cn('w-[130px] py-4 pr-4 text-right text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                          {factor.pagesPartial.toLocaleString('en-US')}
                          <span className="md:hidden"> partly pass</span>
                        </td>
                        <td className={cn('w-[120px] py-4 pr-4 text-right text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                          {factor.pagesFailing.toLocaleString('en-US')}
                          <span className="md:hidden"> fail</span>
                        </td>
                        {hasPoints && (
                          <td className={cn('w-[150px] py-4 pr-4 text-right text-copy-14 tabular-nums text-primary', PHONE_ROW_FACT)}>
                            {factor.potentialPoints == null ? <span className="text-secondary">Not known</span> : factor.potentialPoints.toFixed(1)}
                            <span className="md:hidden text-secondary"> points to gain</span>
                          </td>
                        )}
                        <td className={cn('py-4 text-right', PHONE_ROW_ARROW)}>
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Hide' : 'Show'} details for ${plainName}`}
                            onClick={() => setOpenRowKey(isOpen ? null : factor.id)}
                            className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                          >
                            <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')} />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr data-opened="" className="border-b border-(--line-row) max-md:block">
                          <td colSpan={hasPoints ? 7 : 6} className="pb-5 pt-2 max-md:block">
                            <CheckDetailPanel
                              factor={factor}
                              recommendations={crossCutting?.topRecommendations ?? []}
                              weakestPages={factorWeakPages}
                              pagesAudited={displayedPagesAudited}
                              factorIssues={factorIssues}
                              rootHost={rootHost}
                              siteHosts={crawlSiteHosts}
                              embedded={embedded}
                              onOpenPage={openPageInPagesTab}
                              onSeeFindings={openFindingsFromCheck}
                            />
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
        <ShowMoreRows
          buttonRef={showMoreRef}
          visibleCount={visible.length}
          totalCount={filtered.length}
          itemLabel="checks"
          initialLimit={INITIAL_LIST_ROWS}
          onShowMore={() => setVisibleRowsByTab(prev => ({ ...prev, checks: currentVisibleLimit + 100 }))}
          onShowFewer={() => setVisibleRowsByTab(prev => ({ ...prev, checks: INITIAL_LIST_ROWS }))}
        />
      </>
    )
  }

  const renderPagesRows = () => {
    const filtered = normalizedSearch
      ? scoredPages.filter(page =>
          `${pageDisplayCell(page.url, page.path, rootHost, crawlSiteHosts)} ${page.url}`
            .toLocaleLowerCase()
            .includes(normalizedSearch),
        )
      : scoredPages

    let ordered = filtered
    if (pinnedPageUrl) {
      const pinnedIndex = filtered.findIndex(page => page.url === pinnedPageUrl)
      if (pinnedIndex > 0) {
        ordered = [filtered[pinnedIndex]!, ...filtered.filter((_, index) => index !== pinnedIndex)]
      }
    }
    const visible = ordered.slice(0, currentVisibleLimit)
    const previousScores = pageChangesQuery.data

    const handleShowMorePages = () => {
      const nextLimit = currentVisibleLimit + 100
      setVisibleRowsByTab(prev => ({ ...prev, pages: nextLimit }))
      if (nextLimit > scoredPages.length && scoredPagesQuery.hasNextPage && !scoredPagesQuery.isFetchingNextPage) {
        void scoredPagesQuery.fetchNextPage()
      }
    }

    const versionNote = skippedUrlVersions && skippedUrlVersions > 0
      ? `${numberFormatter.format(skippedUrlVersions)} URL ${skippedUrlVersions === 1 ? 'version' : 'versions'} skipped`
      : undefined

    return (
      <>
        {scoredPagesQuery.isLoading ? (
          <p className="border-t border-(--line-row) py-8 text-copy-14 text-secondary" role="status">
            Loading pages…
          </p>
        ) : scoredPagesQuery.error ? (
          <div className="border-t border-(--line-row) py-6" role="alert">
            <p className="text-copy-14 text-negative">Pages could not load.</p>
            <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => { void scoredPagesQuery.refetch() }}>
              Try again
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <p className="border-t border-(--line-row) py-8 text-copy-14 text-secondary">
            {normalizedSearch ? 'No matches' : 'No pages recorded.'}
          </p>
        ) : (
          <div className="overflow-x-hidden border-t border-(--line-control)">
            <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
              <thead className="max-md:sr-only">
                <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                  <th scope="col" className="pr-4 font-medium">Page</th>
                  <th scope="col" className="w-[110px] pr-4 text-right font-medium">Score</th>
                  <th scope="col" className="w-[130px] pr-4 text-right font-medium">Links to it</th>
                  <th scope="col" className="w-[190px] pr-4 font-medium">From the home page</th>
                  <th scope="col" className="w-[140px] pr-4 text-right font-medium">Weak checks</th>
                  <th scope="col" className="w-12"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {visible.map(page => {
                  const isOpen = openRowKey === page.url || openRowKey === page.nodeKey
                  const display = pageDisplayCell(page.url, page.path, rootHost, crawlSiteHosts)
                  const roundedPageScore = page.auditScore != null ? Math.round(page.auditScore) : null
                  const prevRaw = previousScores?.get(page.url) ?? previousScores?.get(page.nodeKey) ?? null
                  const prevScore = prevRaw != null ? Math.round(prevRaw) : null
                  const weakCount = weakCheckCountByUrl.get(page.url)

                  return (
                    <Fragment key={page.nodeKey}>
                      <tr className={cn('min-h-15 border-b border-(--line-row)', PHONE_ROW)}>
                        <td className={cn('py-4 pr-4 text-copy-15-strong text-primary', PHONE_ROW_NAME_BESIDE_ARROW)}>
                          <button
                            ref={pinnedPageUrl === page.url ? pinnedPageButtonRef : undefined}
                            type="button"
                            title={page.url}
                            aria-expanded={isOpen}
                            onClick={() => setOpenRowKey(isOpen ? null : page.url)}
                            className="block max-w-full truncate text-left text-copy-15-strong text-primary transition-colors hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) max-md:whitespace-normal"
                          >
                            <span data-quote="">{display}</span>
                          </button>
                        </td>
                        <td className={cn('w-[110px] py-4 pr-4 text-right text-copy-14 tabular-nums text-primary', PHONE_ROW_FACT)}>
                          <span className="md:hidden text-secondary">Score </span>
                          {roundedPageScore ?? '—'}
                          {hasMultipleScans && roundedPageScore !== null && prevScore !== null && prevScore !== roundedPageScore && (
                            <span
                              title={`${prevScore} at the scan before`}
                              className="ml-2 text-copy-13 text-secondary"
                            >
                              was {prevScore}
                            </span>
                          )}
                        </td>
                        <td
                          className={cn('w-[130px] py-4 pr-4 text-right text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}
                          title={`${page.inboundUniqueEdges.toLocaleString('en-US')} ${page.inboundUniqueEdges === 1 ? 'link' : 'links'} to it`}
                        >
                          {page.inboundUniqueEdges.toLocaleString('en-US')}
                          <span className="md:hidden"> {page.inboundUniqueEdges === 1 ? 'link' : 'links'} to it</span>
                        </td>
                        <td className={cn('w-[190px] py-4 pr-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>
                          {pageDepthLabel(page.depth)}
                        </td>
                        <td className={cn('w-[140px] py-4 pr-4 text-right text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                          {weakCount !== undefined ? (
                            <>
                              {weakCount.toLocaleString('en-US')}
                              <span className="md:hidden"> weak {weakCount === 1 ? 'check' : 'checks'}</span>
                            </>
                          ) : '—'}
                        </td>
                        <td className={cn('py-4 text-right', PHONE_ROW_ARROW)}>
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Hide' : 'Show'} audit for ${display}`}
                            onClick={() => setOpenRowKey(isOpen ? null : page.url)}
                            className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                          >
                            <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')} />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr data-opened="" className="border-b border-(--line-row) max-md:block">
                          <td colSpan={6} className="pb-5 pt-2 max-md:block">
                            <PageAuditRowPanel projectName={projectName} runId={resolvedRunId} page={page} />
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
        <ShowMoreRows
          buttonRef={showMoreRef}
          visibleCount={visible.length}
          totalCount={normalizedSearch ? ordered.length : Math.max(ordered.length, scoredPagesTotal)}
          itemLabel="pages"
          initialLimit={INITIAL_LIST_ROWS}
          hasMore={!normalizedSearch && Boolean(scoredPagesQuery.hasNextPage)}
          disabled={scoredPagesQuery.isFetchingNextPage}
          note={versionNote}
          onShowMore={handleShowMorePages}
          onShowFewer={() => setVisibleRowsByTab(prev => ({ ...prev, pages: INITIAL_LIST_ROWS }))}
        />
      </>
    )
  }

  const renderUnlistedRows = () => {
    const filtered = normalizedSearch
      ? unlistedPages.filter(page =>
          `${pageDisplayCell(page.url, page.path, rootHost, crawlSiteHosts)} ${page.url}`
            .toLocaleLowerCase()
            .includes(normalizedSearch),
        )
      : unlistedPages
    const visible = filtered.slice(0, currentVisibleLimit)

    const handleShowMoreUnlisted = () => {
      const nextLimit = currentVisibleLimit + 100
      setVisibleRowsByTab(prev => ({ ...prev, out: nextLimit }))
      if (nextLimit > unlistedPages.length && unlistedPagesQuery.hasNextPage && !unlistedPagesQuery.isFetchingNextPage) {
        void unlistedPagesQuery.fetchNextPage()
      }
    }

    return (
      <>
        <p className="mb-3 text-copy-14 text-secondary">
          What the scan read on each page, not what Google reports
        </p>
        {visible.length === 0 ? (
          <p className="border-t border-(--line-row) py-8 text-copy-14 text-secondary">
            {normalizedSearch ? 'No matches' : 'No pages recorded.'}
          </p>
        ) : (
          <div className="overflow-x-hidden border-t border-(--line-control)">
            <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
              <thead className="max-md:sr-only">
                <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                  <th scope="col" className="pr-4 font-medium">Page</th>
                  <th scope="col" className="w-[360px] font-medium">Why</th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {visible.map(page => {
                  const display = pageDisplayCell(page.url, page.path, rootHost, crawlSiteHosts)
                  return (
                    <tr key={page.nodeKey} className={cn('min-h-15 border-b border-(--line-row)', PHONE_ROW)}>
                      <td className={cn('py-4 pr-4 text-copy-15-strong text-primary', PHONE_ROW_NAME)}>
                        <span data-quote="" title={page.url} className="block truncate max-md:whitespace-normal">{display}</span>
                      </td>
                      <td className={cn('w-[360px] py-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>
                        {unlistedReasonLabel(page.healthReason)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <ShowMoreRows
          buttonRef={showMoreRef}
          visibleCount={visible.length}
          totalCount={normalizedSearch ? filtered.length : Math.max(filtered.length, unlistedPagesTotal)}
          itemLabel="pages"
          initialLimit={INITIAL_LIST_ROWS}
          hasMore={!normalizedSearch && Boolean(unlistedPagesQuery.hasNextPage)}
          disabled={unlistedPagesQuery.isFetchingNextPage}
          onShowMore={handleShowMoreUnlisted}
          onShowFewer={() => setVisibleRowsByTab(prev => ({ ...prev, out: INITIAL_LIST_ROWS }))}
        />
      </>
    )
  }

  const renderDeadLinksRows = () => {
    const filtered = normalizedSearch
      ? groupedDeadLinks.filter(item =>
          `${pageDisplayCell(item.targetUrl, item.targetUrl, rootHost, crawlSiteHosts)} ${item.targetUrl}`
            .toLocaleLowerCase()
            .includes(normalizedSearch),
        )
      : groupedDeadLinks
    const visible = filtered.slice(0, currentVisibleLimit)

    return (
      <>
        {deadLinksUnverified > 0 && (
          <p className="mb-3 text-copy-14 text-secondary">
            {deadLinksUnverified.toLocaleString('en-US')} more {deadLinksUnverified === 1 ? 'link' : 'links'} did not answer
          </p>
        )}
        {visible.length === 0 ? (
          <p className="border-t border-(--line-row) py-8 text-copy-14 text-secondary">
            {normalizedSearch ? 'No matches' : 'No broken links recorded.'}
          </p>
        ) : (
          <div className="overflow-x-hidden border-t border-(--line-control)">
            <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
              <thead className="max-md:sr-only">
                <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                  <th scope="col" className="pr-4 font-medium">Address</th>
                  <th scope="col" className="w-[150px] pr-4 font-medium">Answer</th>
                  <th scope="col" className="w-[150px] pr-4 font-medium">Linked from</th>
                  <th scope="col" className="w-12"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {visible.map(item => {
                  const isOpen = openRowKey === item.targetUrl
                  const display = pageDisplayCell(item.targetUrl, item.targetUrl, rootHost, crawlSiteHosts)
                  const countText = `${item.sources.length.toLocaleString('en-US')} ${item.sources.length === 1 ? 'page' : 'pages'}`
                  return (
                    <Fragment key={item.targetUrl}>
                      <tr className={cn('min-h-15 border-b border-(--line-row)', PHONE_ROW)}>
                        <td className={cn('py-4 pr-4 text-copy-15-strong text-primary', PHONE_ROW_NAME_BESIDE_ARROW)}>
                          <button
                            type="button"
                            title={item.targetUrl}
                            aria-expanded={isOpen}
                            onClick={() => setOpenRowKey(isOpen ? null : item.targetUrl)}
                            className="block max-w-full truncate text-left text-copy-15-strong text-primary transition-colors hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) max-md:whitespace-normal"
                          >
                            <span data-quote="">{display}</span>
                          </button>
                        </td>
                        <td className={cn('w-[150px] py-4 pr-4 text-copy-14 text-secondary', PHONE_ROW_FACT)}>
                          {item.statusCode !== null ? `Error ${item.statusCode}` : 'Not known'}
                        </td>
                        <td className={cn('w-[150px] py-4 pr-4 text-copy-14 tabular-nums text-secondary', PHONE_ROW_FACT)}>
                          <span className="md:hidden">Linked from </span>
                          {countText}
                        </td>
                        <td className={cn('py-4 text-right', PHONE_ROW_ARROW)}>
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Hide' : 'Show'} linking pages for ${display}`}
                            onClick={() => setOpenRowKey(isOpen ? null : item.targetUrl)}
                            className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                          >
                            <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')} />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr data-opened="" className="border-b border-(--line-row) max-md:block">
                          <td colSpan={4} className="pb-5 pt-2 max-md:block">
                            <DeadLinkDetailPanel
                              item={item}
                              rootHost={rootHost}
                              siteHosts={crawlSiteHosts}
                              embedded={embedded}
                              onOpenPage={openPageInPagesTab}
                            />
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
        <ShowMoreRows
          buttonRef={showMoreRef}
          visibleCount={visible.length}
          totalCount={filtered.length}
          itemLabel="links"
          initialLimit={INITIAL_LIST_ROWS}
          onShowMore={() => setVisibleRowsByTab(prev => ({ ...prev, dead: currentVisibleLimit + 100 }))}
          onShowFewer={() => setVisibleRowsByTab(prev => ({ ...prev, dead: INITIAL_LIST_ROWS }))}
        />
      </>
    )
  }

  const searchPlaceholder: Record<ListTabId, string> = {
    fix: 'Search findings',
    look: 'Search findings',
    fixed: 'Search findings',
    checks: 'Find a check',
    pages: 'Find a page',
    out: 'Find a page',
    dead: 'Find a link',
  }

  return (
    <div className="readiness-workspace space-y-10">
      {scanSheet}

      {(scannedDateLabel || scanAgainButton || managedScanForViewer) && (
        <PageHead
          line={[domainLabel, scannedDateLabel && `Scanned ${scannedDateLabel}`]}
          actions={managedScanForViewer || scanAgainButton ? (
            <div className="flex flex-wrap items-center gap-3">
              {managedScanForViewer && (
                <ManagedSweepStatus projectName={projectName} kind={RunKinds['site-audit']} loadSchedule={!publicDemo} />
              )}
              {scanAgainButton}
            </div>
          ) : null}
        />
      )}

      {/* Non-intrusive notices for partial/moved/running scans */}
      <div className="space-y-3 empty:hidden">
        {scanDetailsFailed && (
          <div role="alert" className="flex flex-wrap items-center gap-3 border-y border-(--line-row) py-3 text-copy-14 text-negative">
            <span>Pages and links from this scan could not load: {extractErrorMessage(crawlQuery.error)}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => { void crawlQuery.refetch() }}>Try again</Button>
          </div>
        )}
        {!selectedRunId && activeAudit && !activeRunWithoutPublishedMap && (
          <div className="border-y border-(--line-row) py-3 text-copy-14 text-caution" role="status">
            A newer scan is running. The latest published result remains available until it finishes.
          </div>
        )}
        {movedSite && (
          <div className="border-y border-(--line-row) py-3 text-copy-14 text-secondary" role="status">
            <span className="font-medium text-primary">Site address changed during this scan.</span>{' '}
            The scan started at <span className="font-mono text-primary">{movedSite.requested}</span> and continued at{' '}
            <span className="font-mono text-primary">{movedSite.effective}</span>.
          </div>
        )}
        {showingEarlier && (
          <ScanIssueNotice
            projectName={projectName}
            runId={latestScan.runId}
            status={latestStatus}
            canChangeSettings={scanControlsVisible}
            comparison="latest"
          />
        )}
        {crawl?.hasCrawlData && resolvedRunId && (!crawl.complete || status === RunStatuses.partial) && (
          <ScanIssueNotice
            projectName={projectName}
            runId={resolvedRunId}
            status="partial"
            comparison={showingEarlier ? 'earlier' : undefined}
            termination={crawl.termination}
            canChangeSettings={scanControlsVisible}
          />
        )}
        {!hasScoreData && crawl?.hasCrawlData && resolvedRunId && status === RunStatuses.completed && (
          <ScanIssueNotice
            projectName={projectName}
            runId={resolvedRunId}
            status="completed"
            comparison={showingEarlier ? 'earlier' : undefined}
            canChangeSettings={scanControlsVisible}
          />
        )}
      </div>

      {/* 4-number frameless row (AR-3, AR-4) */}
      <div>
        <div
          data-numbers=""
          className="tabs flex flex-col border-b border-(--line-row) min-[960px]:flex-row min-[960px]:items-end"
        >
          <div
            role={graphReady ? 'tablist' : undefined}
            aria-label={graphReady ? 'Agent Readiness views' : undefined}
            className="flex flex-wrap items-stretch gap-x-6 gap-y-3 wide:gap-x-10"
          >
            {/* 1. Score (tab) */}
            <div
              className={cn(
                'tab relative flex min-w-[136px] wide:min-w-[176px] flex-col pb-6 pr-2 wide:pr-6',
                "after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150",
                effectiveView === 'score' ? 'after:bg-(--color-text-primary)' : 'after:bg-transparent hover:after:bg-(--line-control)',
              )}
            >
              {graphReady ? (
                <button
                  type="button"
                  id={`${metricTabsId}-score`}
                  role="tab"
                  aria-selected={effectiveView === 'score'}
                  aria-controls={`${metricTabsId}-panel`}
                  tabIndex={effectiveView === 'score' ? 0 : -1}
                  onClick={() => setPrimaryView('score')}
                  onKeyDown={event => handleMetricKeyDown(event, 'score')}
                  aria-label={`Score: ${roundedScore === null ? 'No score' : `${roundedScore}, ${scoreBandLabel(roundedScore)}`}${scoreBase ? `, ${scoreBase}` : ''}`}
                  className="block w-full cursor-pointer text-left focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)"
                >
                  <span className={cn('flex min-h-6 items-center text-copy-15 font-medium', effectiveView === 'score' ? 'text-primary' : 'text-secondary')}>
                    Score
                  </span>
                  <span className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline gap-x-2 wide:gap-x-3 whitespace-nowrap">
                    {roundedScore === null ? (
                      <span className="soft text-copy-15 text-secondary">No score</span>
                    ) : (
                      <>
                        <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">{roundedScore}</span>
                        <span
                          className="delta text-copy-14 wide:text-copy-15 text-secondary"
                          title="80 and up is Good, 60 to 79 Needs work, under 60 Poor"
                        >
                          {scoreBandLabel(roundedScore)}
                        </span>
                      </>
                    )}
                  </span>
                  <span
                    className="b mt-1 block min-h-6 whitespace-nowrap text-copy-14 text-secondary"
                    title={score?.deltaUnavailableReason === 'sites-changed' ? SITES_CHANGED_HELP : undefined}
                  >
                    {scoreBase}
                  </span>
                </button>
              ) : (
                <>
                  <div className="flex min-h-6 items-center text-copy-15 font-medium text-primary">Score</div>
                  <div className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline gap-x-2 wide:gap-x-3 whitespace-nowrap">
                    {roundedScore === null ? (
                      <span className="soft text-copy-15 text-secondary">No score</span>
                    ) : (
                      <>
                        <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">{roundedScore}</span>
                        <span
                          className="delta text-copy-14 wide:text-copy-15 text-secondary"
                          title="80 and up is Good, 60 to 79 Needs work, under 60 Poor"
                        >
                          {scoreBandLabel(roundedScore)}
                        </span>
                      </>
                    )}
                  </div>
                  <div
                    className="b mt-1 block min-h-6 whitespace-nowrap text-copy-14 text-secondary"
                    title={score?.deltaUnavailableReason === 'sites-changed' ? SITES_CHANGED_HELP : undefined}
                  >
                    {scoreBase}
                  </div>
                </>
              )}
            </div>

            {/* 2. Pages scanned (tab when graph layout ready) */}
            <div
              className={cn(
                'tab relative flex min-w-[136px] wide:min-w-[176px] flex-col pb-6 pr-2 wide:pr-6',
                graphReady && "after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150",
                graphReady && (effectiveView === 'pages' ? 'after:bg-(--color-text-primary)' : 'after:bg-transparent hover:after:bg-(--line-control)'),
              )}
            >
              <div className={cn('flex min-h-6 items-center text-copy-15 font-medium', effectiveView === 'pages' ? 'text-primary' : 'text-secondary')}>
                <InfoTooltip trigger="word" text={pagesCheckedText}>
                  Pages scanned
                </InfoTooltip>
              </div>
              {graphReady ? (
                <button
                  type="button"
                  id={`${metricTabsId}-pages`}
                  role="tab"
                  aria-selected={effectiveView === 'pages'}
                  aria-controls={`${metricTabsId}-panel`}
                  tabIndex={effectiveView === 'pages' ? 0 : -1}
                  onClick={() => setPrimaryView('pages')}
                  onKeyDown={event => handleMetricKeyDown(event, 'pages')}
                  aria-label={`Pages scanned: ${metricValue(displayedPagesAudited)} of ${metricValue(displayedPagesDiscovered)} found`}
                  className="block w-full cursor-pointer text-left focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)"
                >
                  <span className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline whitespace-nowrap">
                    <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">
                      {metricValue(displayedPagesAudited)}
                    </span>
                  </span>
                  <span className="b mt-1 block min-h-6 whitespace-nowrap text-copy-14 text-secondary">
                    of {metricValue(displayedPagesDiscovered)} found
                  </span>
                </button>
              ) : (
                <>
                  <div className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline whitespace-nowrap">
                    <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">
                      {metricValue(displayedPagesAudited)}
                    </span>
                  </div>
                  <div className="b mt-1 block min-h-6 whitespace-nowrap text-copy-14 text-secondary">
                    of {metricValue(displayedPagesDiscovered)} found
                  </div>
                </>
              )}
            </div>

            {/* 3. Things to fix (plain number when issues read is usable) */}
            {issuesUsable && (
              <div className="tab relative flex min-w-[136px] wide:min-w-[176px] flex-col pb-6 pr-2 wide:pr-6">
                <div className="flex min-h-6 items-center text-copy-15 font-medium text-secondary">
                  Things to fix
                </div>
                <div className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline whitespace-nowrap">
                  <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">
                    {actionableIssues.length.toLocaleString('en-US')}
                  </span>
                </div>
                <div className="b mt-1 block min-h-6 whitespace-nowrap text-copy-14 text-secondary">
                  {worthALookIssues.length > 0 ? `${worthALookIssues.length.toLocaleString('en-US')} more worth a look` : null}
                </div>
              </div>
            )}

            {/* 4. Broken links (distinct targetUrl) */}
            <div
              className="tab relative flex min-w-[136px] wide:min-w-[176px] flex-col pb-6 pr-2 wide:pr-6"
              title={deadLinksUnverified > 0 ? `${deadLinksUnverified.toLocaleString('en-US')} links did not answer` : undefined}
            >
              <div className="flex min-h-6 items-center text-copy-15 font-medium text-secondary">
                Broken links
              </div>
              <div className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline whitespace-nowrap">
                {deadLinksDisabledOrUnavailable ? (
                  <span className="v8-soft self-center text-copy-15 font-medium text-secondary">Not checked</span>
                ) : scanDetailsFailed || deadLinksQuery.isError ? (
                  <span className="v8-soft self-center text-copy-15 font-medium text-secondary">Unavailable</span>
                ) : (
                  <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">
                    {scanDetailsLoading || deadLinksQuery.isLoading ? '…' : groupedDeadLinks.length.toLocaleString('en-US')}
                  </span>
                )}
              </div>
              <div className="b mt-1 block min-h-6 whitespace-nowrap text-copy-14 text-secondary">
                {scanDetailsFailed ? 'did not load' : scanDetailsLoading ? 'loading' : deadLinksDisabledOrUnavailable ? '' : `of ${metricValue(deadLinksChecked)} checked`}
              </div>
            </div>
          </div>
        </div>

        {/* Chart / Map view panel */}
        <div
          id={`${metricTabsId}-panel`}
          role={graphReady ? 'tabpanel' : 'region'}
          aria-labelledby={graphReady ? `${metricTabsId}-${effectiveView}` : undefined}
          className="pt-8"
        >
          {effectiveView === 'pages' ? (
            graphQuery.error && !graphQuery.data ? (
              <div className="border-y border-(--line-row) py-8" role="alert">
                <p className="text-copy-15-strong text-negative">The interactive map could not be loaded.</p>
                <p className="mt-1 text-copy-14 text-secondary">The page inventory and findings remain available.</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" disabled={graphQuery.isFetching} onClick={() => { void graphQuery.refetch() }}>
                    Retry map
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => selectListTab('pages')}>
                    Open page inventory
                  </Button>
                </div>
              </div>
            ) : (
              <SiteAtlasMap
                nodes={graphPages}
                edges={graphEdges}
                rootHost={rootHost}
                internalLinksCount={crawl?.counts.internalLinks ?? null}
                sampledInfo={graphQuery.data?.sampled ? {
                  nodesShown: graphQuery.data.nodes.length,
                  totalNodes: graphQuery.data.totalNodes,
                  edgesShown: graphQuery.data.edges.length,
                  totalEdges: graphQuery.data.totalEdges,
                } : null}
                failedStatusByKey={failedStatusByKey}
              />
            )
          ) : hasScoreData && score ? (
            <TechnicalAeoSection
              projectName={projectName}
              projectId={projectId}
              runId={resolvedRunId}
              score={score}
              onOpenChecksTab={() => selectListTab('checks')}
              showWeakest={firstFixes.length === 0}
              integrated
            />
          ) : (
            <p className="py-8 text-copy-14 text-secondary">This scan did not produce a score.</p>
          )}
        </div>
      </div>

      {firstFixes.length > 0 && (
        <section aria-labelledby={firstFixesId}>
          <div className="mb-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
            <div>
              <h2 id={firstFixesId} className="text-heading-18 text-primary">Fix these first</h2>
              <p className="mt-1 text-copy-14 text-secondary">About how many points each could add to the site score if every page passed in full</p>
            </div>
            <button
              type="button"
              onClick={() => showChecks(null)}
              className="text-copy-14 text-(--you) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
            >
              All {factorsByPoints.length} checks
            </button>
          </div>
          <ReadinessFixesTable headingId={firstFixesId} fixes={firstFixes} onOpen={showChecks} />
        </section>
      )}

      {/* 7-tab unified list (AR-7..12) */}
      {availableTabs.length > 0 && activeTab && (
        <section ref={listHeadingRef} aria-label="Agent Readiness details" className="pt-4">
          <div className="listhead mb-3 flex flex-wrap items-center justify-between gap-4">
            <CountTabs
              id={listTabsId}
              label="Agent Readiness lists"
              tabs={availableTabs.map(([key, label, count]) => ({ key, label, count }))}
              value={activeTab}
              onChange={selectListTab}
              menuOnPhone
            />

            {activeTab !== 'fixed' && (
              <DataTableSearch
                value={currentTabSearch}
                onChange={setCurrentTabSearch}
                label={searchPlaceholder[activeTab]}
                placeholder={searchPlaceholder[activeTab]}
              />
            )}
          </div>

          <div
            id={`${listTabsId}-panel`}
            role="tabpanel"
            aria-labelledby={`${listTabsId}-${activeTab}`}
          >
            {activeTab === 'fix' && renderIssueRows(actionableIssues)}
            {activeTab === 'look' && renderIssueRows(worthALookIssues)}
            {activeTab === 'fixed' && renderFixedRows()}
            {activeTab === 'checks' && renderChecksRows()}
            {activeTab === 'pages' && renderPagesRows()}
            {activeTab === 'out' && renderUnlistedRows()}
            {activeTab === 'dead' && renderDeadLinksRows()}
          </div>
        </section>
      )}
    </div>
  )
}

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  AlertTriangle,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  Copy,
} from 'lucide-react'
import {
  formatModelName,
  formatRunErrorOneLine,
  formatZonedInstant,
  groupSimpleSweeps,
  IntegrationScheduleStates,
  IntegrationStates,
  isScheduleEnabled,
  openRouterRouteModel,
  parseRunError,
  RunKinds,
  RunPreviewBlockedReasons,
  RunStatuses,
  RunTriggers,
  SchedulableRunKinds,
  type IntegrationStatusRow,
  type ProjectDto,
  type ProjectSetupDto,
  type RunDto,
  type RunKind,
  type RunPreviewDto,
  type RunStatus,
  type ScheduleDto,
  type SiteAuditRunProgressDto,
  type SiteAuditTrendResponseDto,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressOptions,
  getApiV1ProjectsByNameAgentReadinessTrendOptions,
  getApiV1ProjectsByNameRunPreviewOptions,
  getApiV1ProjectsByNameRunPreviewQueryKey,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameRunsQueryKey,
  getApiV1ProjectsByNameSchedulesOptions,
  getApiV1ProjectsByNameSetupOptions,
  getApiV1ProjectsOptions,
  getApiV1RunsByIdOptions,
  getApiV1StatusOptions,
  postApiV1RunsByIdCancelMutation,
} from '@canonry/canonry-api-client/react-query'

import {
  heyClient,
  isDashboardManagedSweeps,
  isEmbed,
  isPublicDemo,
  triggerRun,
  type ApiRun,
  type ApiTriggerAllRunsResult,
} from '../api.js'
import { sourceUpdates, type SourceUpdates } from '../lib/source-updates.js'
import { MANAGED_SWEEPS_COPY } from '../components/project/ManagedSweepStatus.js'
import { useRunPreview } from '../components/project/RunAdmissionNotice.js'
import { DataTableSearch } from '../components/shared/DataTableControls.js'
import { FailedReads } from '../components/shared/FailedReads.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../components/shared/SegmentedRadioGroup.js'
import { Tick, Ticks } from '../components/shared/SettingRows.js'
import { StoppedUpdates } from '../components/shared/StoppedUpdates.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { Button } from '../components/ui/button.js'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../components/ui/sheet.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import { serviceStatusTooltip } from '../lib/health-helpers.js'
import { toneFromService } from '../lib/tone-helpers.js'
import { useHealth } from '../queries/use-health.js'
import { asyncHandler } from '../lib/async-handler.js'
import { extractApiErrorInfo, extractErrorMessage } from '../lib/extract-error-message.js'
import { cronRepeatLabel, parsePreset } from '../lib/format-helpers.js'
import { trackRun } from '../lib/run-tracker-store.js'
import { addToast } from '../lib/toast-store.js'
import { cn } from '../lib/utils.js'
import { providerDisplayName } from '../lib/visibility-trend-helpers.js'
import { useTriggerAllRuns, useTriggerSiteAudit } from '../queries/mutations.js'
import { RUNS_STALE_MS } from '../queries/query-client.js'

type RunsView = 'checks' | 'scans' | 'updates'

type RunsSearchParams = {
  runId?: string
  runsView?: string
  runsOpen?: string
  runKind?: string
}

const EASTERN_TIME_ZONE = 'America/New_York'
const MAX_EXPANDED_RUNS = 6
const ACTIVE_POLL_MS = 3000

const VIEW_OPTIONS: readonly SegmentedRadioOption<RunsView>[] = [
  { value: 'checks', label: 'AI checks' },
  { value: 'scans', label: 'Agent Readiness' },
  { value: 'updates', label: 'Data updates' },
]

const UPDATE_EXCLUDED_KINDS: RunKind[] = [
  RunKinds['answer-visibility'],
  RunKinds['site-audit'],
  RunKinds['aeo-discover-seed'],
  RunKinds['aeo-discover-probe'],
]

const PREVIEW_BLOCKED_COPY: Record<keyof typeof RunPreviewBlockedReasons, string> = {
  [RunPreviewBlockedReasons['unpublished-plan']]: 'Publish the measurement plan before running a check.',
  [RunPreviewBlockedReasons['no-queries']]: 'Add at least one query before starting a check.',
  [RunPreviewBlockedReasons['no-provider']]: 'Connect an AI engine for this project.',
  [RunPreviewBlockedReasons['providers-failing']]: 'Repair a failing AI engine before retrying.',
  [RunPreviewBlockedReasons['run-in-progress']]: 'A check is already running.',
}

function isRunsView(value: unknown): value is RunsView {
  return value === 'checks' || value === 'scans' || value === 'updates'
}

function viewFromRunKind(kind: RunKind): RunsView {
  if (kind === RunKinds['site-audit']) return 'scans'
  if (
    kind === RunKinds['answer-visibility']
    || kind === RunKinds['aeo-discover-seed']
    || kind === RunKinds['aeo-discover-probe']
  ) {
    return 'checks'
  }
  return 'updates'
}

function resolveInitialView(search: RunsSearchParams): RunsView {
  if (isRunsView(search.runsView)) return search.runsView
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('runsView')
    if (isRunsView(param)) return param
  }
  if (search.runKind === RunKinds['site-audit']) return 'scans'
  if (search.runKind && Object.values(RunKinds).includes(search.runKind as RunKind)) {
    return viewFromRunKind(search.runKind as RunKind)
  }
  return 'checks'
}

function isActiveStatus(status: RunStatus | null | undefined): boolean {
  return status === RunStatuses.queued || status === RunStatuses.running
}

function pollInterval(runs: readonly { status: RunStatus }[] | undefined): number {
  const safeRuns: readonly { status: RunStatus }[] = Array.isArray(runs) ? runs : []
  return safeRuns.some(run => isActiveStatus(run.status)) ? ACTIVE_POLL_MS : RUNS_STALE_MS
}

function easternYear(date: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: EASTERN_TIME_ZONE, year: 'numeric' }).format(date)
}

function formatEasternDay(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  const sameYear = easternYear(date) === easternYear(now)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: EASTERN_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date)
}

function formatEasternInstant(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—'
  return formatZonedInstant(iso, EASTERN_TIME_ZONE, now) ?? iso
}

function formatDurationWords(startedAt: string | null | undefined, finishedAt: string | null | undefined): string {
  if (!startedAt || !finishedAt) return '—'
  const startMs = Date.parse(startedAt)
  const finishMs = Date.parse(finishedAt)
  if (!Number.isFinite(startMs) || !Number.isFinite(finishMs)) return '—'
  const seconds = Math.max(0, Math.round((finishMs - startMs) / 1000))
  if (seconds < 90) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
  if (seconds < 5400) {
    const minutes = Math.max(1, Math.round(seconds / 60))
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  }
  return `${(seconds / 3600).toFixed(1)} hours`
}

function formatTriggerOrigin(trigger: string | null | undefined): string {
  return trigger === RunTriggers.scheduled ? 'On schedule' : 'By hand'
}

function extractRunErrorOneLine(rawError: RunDto['error'] | string | null | undefined): string | null {
  if (!rawError) return null
  if (typeof rawError === 'string') {
    const parsed = parseRunError(rawError)
    return parsed ? formatRunErrorOneLine(parsed) : rawError
  }
  return formatRunErrorOneLine(rawError)
}

function formatShortSchedule(schedule: ScheduleDto | undefined): string | null {
  if (!schedule || !isScheduleEnabled(schedule)) return null
  if (schedule.recurrence) {
    if (schedule.recurrence.everyDays === 14) return 'Every 2 weeks'
    if (schedule.recurrence.everyDays === 1) return 'Every day'
    if (schedule.recurrence.everyDays === 7) return 'Every week'
    return `Every ${schedule.recurrence.everyDays} days`
  }
  const parsed = parsePreset(schedule.preset ?? null, schedule.cronExpr)
  if (parsed.freq === 'twice-daily') return 'Twice a day'
  if (parsed.freq === 'daily') return 'Every day'
  if (parsed.freq.startsWith('weekly@')) return 'Every week'
  const cron = schedule.cronExpr.trim()
  if (cron === '*/10 * * * *') return 'Every 10 minutes'
  if (cron === '*/30 * * * *') return 'Every 30 minutes'
  if (cron === '0 * * * *') return 'Every hour'
  if (cron === '0 */6 * * *') return 'Every 6 hours'
  return cronRepeatLabel(cron) ?? 'Custom'
}

/** The source whose last update failed. One that was switched off is left out: nothing tries it again, and nobody waits for it. */
function latestFailed(integrations: readonly IntegrationStatusRow[]): IntegrationStatusRow | undefined {
  return integrations.find(row => row.schedule !== IntegrationScheduleStates.off && row.latestStatus === RunStatuses.failed)
}

function formatNameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function formatPreviewWords(preview: RunPreviewDto): string {
  const q = preview.queryCount
  const e = preview.engines.length
  const l = preview.locations.length
  const base = `${q.toLocaleString('en-US')} ${q === 1 ? 'query' : 'queries'} on ${e.toLocaleString('en-US')} ${e === 1 ? 'AI engine' : 'AI engines'}`
  return l > 1 ? `${base} in ${l.toLocaleString('en-US')} places` : base
}

function formatEngineCounts(byProvider: Record<string, number>): { summary: string | null; title: string | undefined } {
  const entries = Object.entries(byProvider).filter(([, count]) => count > 0)
  if (entries.length === 0) return { summary: null, title: undefined }
  const title = entries.map(([provider, count]) => `${providerDisplayName(provider)} ${count.toLocaleString('en-US')}`).join(', ')
  if (entries.length > 1 && entries.every(([, count]) => count === entries[0]![1])) {
    return {
      summary: `${entries.length.toLocaleString('en-US')} AI engines, ${entries[0]![1].toLocaleString('en-US')} each`,
      title,
    }
  }
  return { summary: title, title }
}

function scrollHighlightIntoView(el: HTMLDivElement | null) {
  if (el && typeof (el as { scrollIntoView?: unknown }).scrollIntoView === 'function') {
    el.scrollIntoView({ block: 'nearest' })
  }
}

interface CheckGroup {
  key: string
  createdAt: string
  primaryRun: RunDto
  runs: RunDto[]
  activeRunIds: string[]
  status: RunStatus
  answerCount: number | undefined
  plannedAnswers: number | undefined
  answersByProvider: Record<string, number>
  startedAt: string | null
  finishedAt: string | null
  trigger: RunDto['trigger']
  errorSummary: string | null
}

function groupRunsIntoChecks(runs: readonly RunDto[]): CheckGroup[] {
  const safeRuns: readonly RunDto[] = Array.isArray(runs) ? runs : []
  const ordered = [...safeRuns].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const sweeps = groupSimpleSweeps(ordered)
  const checks: CheckGroup[] = sweeps.map((members) => {
    const primaryRun = members[0]!
    const activeRunIds = members.filter(run => isActiveStatus(run.status)).map(run => run.id)
    let status: RunStatus
    if (members.some(run => run.status === RunStatuses.running)) status = RunStatuses.running
    else if (members.some(run => run.status === RunStatuses.queued)) status = RunStatuses.queued
    else if (members.every(run => run.status === RunStatuses.completed)) status = RunStatuses.completed
    else if (members.some(run => run.status === RunStatuses.completed || run.status === RunStatuses.partial)) status = RunStatuses.partial
    else if (members.every(run => run.status === RunStatuses.cancelled)) status = RunStatuses.cancelled
    else if (members.some(run => run.status === RunStatuses.failed)) status = RunStatuses.failed
    else status = RunStatuses.cancelled

    let answerSum = 0
    let hasAnswerCount = false
    let plannedSum = 0
    let hasPlanned = false
    const byProvider: Record<string, number> = Object.create(null) as Record<string, number>
    let earliestStart: string | null = null
    let latestFinish: string | null = null
    let errorSummary: string | null = null

    for (const run of members) {
      if (run.answerCount !== undefined) {
        hasAnswerCount = true
        answerSum += run.answerCount
      }
      if (run.plannedAnswers !== undefined) {
        hasPlanned = true
        plannedSum += run.plannedAnswers
      }
      if (run.answersByProvider) {
        for (const [provider, count] of Object.entries(run.answersByProvider)) {
          byProvider[provider] = (byProvider[provider] ?? 0) + count
        }
      }
      const start = run.startedAt ?? run.createdAt
      if (!earliestStart || start < earliestStart) earliestStart = start
      if (run.finishedAt && (!latestFinish || run.finishedAt > latestFinish)) latestFinish = run.finishedAt
      if (!errorSummary) {
        errorSummary = extractRunErrorOneLine(run.error)
      }
    }

    return {
      key: `${primaryRun.id}:${primaryRun.createdAt}`,
      createdAt: primaryRun.createdAt,
      primaryRun,
      runs: members,
      activeRunIds,
      status,
      answerCount: hasAnswerCount ? answerSum : undefined,
      plannedAnswers: hasPlanned ? plannedSum : undefined,
      answersByProvider: byProvider,
      startedAt: earliestStart,
      finishedAt: activeRunIds.length > 0 ? null : latestFinish,
      trigger: primaryRun.trigger,
      errorSummary,
    }
  })

  return checks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

function StatusWord({
  status,
  reason,
}: {
  status: RunStatus
  reason?: string | null
}) {
  if (status === RunStatuses.completed) {
    return (
      <span className="inline-flex items-center gap-2 text-copy-14 text-primary">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-(--ds-green-900)" />
        <span>Finished</span>
      </span>
    )
  }
  if (status === RunStatuses.running || status === RunStatuses.queued) {
    return (
      <span className="inline-flex items-center gap-2 text-copy-14 text-primary">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-(--you)" />
        <span>{status === RunStatuses.queued ? 'Queued' : 'Running'}</span>
      </span>
    )
  }
  const label = status === RunStatuses.partial
    ? 'Partly finished'
    : status === RunStatuses.failed
      ? 'Failed'
      : 'Stopped early'
  const detail = reason?.trim() ? `${label}. ${reason.trim()}` : `${label}. Some answers are missing.`
  return (
    <InfoTooltip text={detail} tone="caution" label={label}>
      <span className="inline-flex items-center gap-1.5 text-copy-14 font-medium text-caution">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    </InfoTooltip>
  )
}

function RunIdCopy({ runId }: { runId: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
  }, [])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(runId)
      setCopied(true)
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1800)
    } catch (err) {
      addToast({
        title: err instanceof TypeError ? 'Copy unavailable. Select and copy manually.' : extractErrorMessage(err),
        tone: 'negative',
      })
    }
  }

  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <code className="max-w-[14rem] truncate font-mono text-copy-13 text-secondary" title={runId}>
        {runId}
      </code>
      <button
        type="button"
        onClick={asyncHandler(handleCopy)}
        aria-label={`Copy run ID ${runId}`}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-(--line-control) bg-transparent px-2 text-copy-13 font-medium text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
      >
        {copied ? <Check className="size-3.5 text-positive" aria-hidden="true" /> : <Copy className="size-3.5 text-secondary" aria-hidden="true" />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </span>
  )
}

/** Why a value is missing from a row: its read is still going, or it failed. `null` once it is read. */
type Unread = 'loading' | 'failed' | null

function unreadState(reads: readonly ({ data?: unknown; isError: boolean } | undefined)[]): Unread {
  const unread = reads.filter(read => read?.data === undefined)
  if (unread.length === 0) return null
  return unread.some(read => read?.isError) ? 'failed' : 'loading'
}

/** A read that has not answered is not an empty answer, so no row says "Never" or "Not scheduled" for it. */
function UnreadValue({ state }: { state: 'loading' | 'failed' }) {
  return state === 'failed'
    ? <span className="text-copy-14 text-caution">Could not load</span>
    : <span className="text-copy-14 text-secondary">Loading…</span>
}

function ScheduleCells({
  schedule,
  unread,
  projectName,
  hash,
  canEdit,
}: {
  schedule: ScheduleDto | undefined
  unread: Unread
  projectName: string
  hash: string
  canEdit: boolean
}) {
  const label = formatShortSchedule(schedule)
  const nextDate = label && schedule?.nextRunAt ? formatEasternDay(schedule.nextRunAt) : null

  return (
    <>
      <td data-label="Schedule" className="py-3 pr-4">
        {unread ? <UnreadValue state={unread} /> : label ? (
          <span className="text-copy-14 text-primary">{label}</span>
        ) : (
          <span className="grid gap-0.5">
            <span className="text-copy-14 text-secondary">Not scheduled</span>
            {canEdit ? (
              <Link
                to="/projects/$projectName/settings"
                params={{ projectName }}
                hash={hash}
                onClick={event => event.stopPropagation()}
                className="link w-fit text-copy-14"
              >
                Set a schedule
              </Link>
            ) : null}
          </span>
        )}
      </td>
      <td data-label="Next" className="py-3 pr-4 text-copy-14 text-secondary tabular-nums">
        {nextDate ?? ''}
      </td>
    </>
  )
}

function ProjectCell({ project }: { project: ProjectDto }) {
  const displayName = project.displayName || project.name
  return (
    <td className="py-3 pr-4">
      <div className="flex min-w-0 items-baseline gap-3">
        <span data-quote="" className="truncate text-copy-15-strong text-primary" title={displayName}>
          {displayName}
        </span>
        {project.canonicalDomain ? (
          <span
            data-quote=""
            className="hidden min-w-[96px] truncate text-copy-14 text-secondary md:inline"
            title={project.canonicalDomain}
          >
            {project.canonicalDomain}
          </span>
        ) : null}
      </div>
    </td>
  )
}

function ExpandButton({
  isOpen,
  displayName,
  onToggle,
}: {
  isOpen: boolean
  displayName: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      aria-expanded={isOpen}
      aria-label={`${isOpen ? 'Close' : 'Open'} ${displayName}`}
      onClick={event => {
        event.stopPropagation()
        onToggle()
      }}
      className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
    >
      <ChevronRight
        aria-hidden="true"
        className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90 text-primary')}
      />
    </button>
  )
}

function ChecksProjectRow({
  project,
  displayName,
  runsUnread,
  schedulesUnread,
  checks,
  schedule,
  setup,
  isOpen,
  canOperate,
  highlightedRunId,
  cancellingKey,
  onToggle,
  onStopRuns,
  onRetryProject,
}: {
  project: ProjectDto
  displayName: string
  runsUnread: Unread
  schedulesUnread: Unread
  checks: readonly CheckGroup[]
  schedule: ScheduleDto | undefined
  setup: ProjectSetupDto | undefined
  isOpen: boolean
  canOperate: boolean
  highlightedRunId: string | null
  cancellingKey: string | null
  onToggle: () => void
  onStopRuns: (key: string, projectName: string, runIds: readonly string[]) => Promise<void>
  onRetryProject: (project: ProjectDto) => void
}) {
  const latest = checks.at(0)
  const isActive = Boolean(latest && isActiveStatus(latest.status))
  const canExpand = checks.length > 0
  const liveProgress = setup?.tracks.aiVisibility.progress
  const savedCount = isActive && liveProgress ? liveProgress.answersSaved : latest?.answerCount
  const plannedCount = isActive && liveProgress?.answersPlanned != null
    ? liveProgress.answersPlanned
    : latest?.plannedAnswers

  return (
    <Fragment>
      <tr
        onClick={canExpand ? onToggle : undefined}
        className={cn(
          'h-15 border-b border-(--line-row) transition-colors',
          canExpand && 'cursor-pointer hover:bg-(--card)/50',
          isOpen && 'border-b-transparent',
        )}
      >
        <ProjectCell project={project} />
        <td data-label="Latest check" className="py-3 pr-4 text-copy-14 whitespace-nowrap">
          {runsUnread ? <UnreadValue state={runsUnread} /> : !latest ? (
            <span className="text-secondary">Never</span>
          ) : isActive ? (
            <span className="text-primary">Now</span>
          ) : (
            <span className="text-primary" title={formatEasternInstant(latest.createdAt)}>
              {formatEasternDay(latest.createdAt)}
            </span>
          )}
        </td>
        <td data-label="Status" className="py-3 pr-4 whitespace-nowrap">
          {latest ? <StatusWord status={latest.status} reason={latest.errorSummary} /> : null}
        </td>
        <td data-label="Answers" className="py-3 pr-4 whitespace-nowrap">
          {!latest ? null : isActive ? (
            <span className="inline-flex items-center gap-3">
              <span className="text-copy-14 font-medium text-primary tabular-nums">
                {savedCount !== undefined && plannedCount !== undefined
                  ? `${savedCount.toLocaleString('en-US')} of ${Math.max(plannedCount, savedCount).toLocaleString('en-US')}`
                  : savedCount !== undefined
                    ? savedCount.toLocaleString('en-US')
                    : '0'}
              </span>
              {canOperate ? (
                <button
                  type="button"
                  disabled={cancellingKey === latest.key}
                  onClick={event => {
                    event.stopPropagation()
                    void onStopRuns(latest.key, project.name, latest.activeRunIds)
                  }}
                  className="link text-copy-14 disabled:opacity-50"
                >
                  {cancellingKey === latest.key ? 'Stopping…' : 'Stop'}
                </button>
              ) : null}
            </span>
          ) : latest.answerCount !== undefined ? (
            <span className="text-copy-14 text-primary tabular-nums">
              {latest.plannedAnswers !== undefined
                ? `${latest.answerCount.toLocaleString('en-US')} of ${Math.max(latest.plannedAnswers, latest.answerCount).toLocaleString('en-US')}`
                : latest.answerCount.toLocaleString('en-US')}
            </span>
          ) : (
            <span className="text-copy-14 text-secondary" title="This check saved no count of its answers">
              No count saved
            </span>
          )}
        </td>
        <ScheduleCells schedule={schedule} unread={schedulesUnread} projectName={project.name} hash="alerts" canEdit={canOperate} />
        <td className="py-3 text-right">
          {canExpand ? <ExpandButton isOpen={isOpen} displayName={displayName} onToggle={onToggle} /> : null}
        </td>
      </tr>

      {isOpen && canExpand ? (
        <tr data-opened="" className="border-b border-(--line-row)">
          <td colSpan={7} className="pb-5 pt-1">
            <div className="grid gap-2 pl-4">
              {checks.slice(0, MAX_EXPANDED_RUNS).map((check, checkIndex) => {
                const checkActive = isActiveStatus(check.status)
                const canRetryCheck = check.status === RunStatuses.failed || check.status === RunStatuses.cancelled
                const matchedRun = highlightedRunId ? check.runs.find(item => item.id === highlightedRunId) : undefined
                const displayRunId = matchedRun?.id ?? check.primaryRun.id
                const isHighlighted = Boolean(matchedRun)
                const engineBreakdown = formatEngineCounts(check.answersByProvider)
                const durationText = checkActive
                  ? (check.status === RunStatuses.queued ? 'Queued' : 'Running')
                  : formatDurationWords(check.startedAt, check.finishedAt)
                const stateSuffix = check.status === RunStatuses.completed
                  ? ''
                  : check.status === RunStatuses.partial
                    ? ', partly finished'
                    : check.status === RunStatuses.failed
                      ? ', failed'
                      : check.status === RunStatuses.cancelled
                        ? ', stopped early'
                        : check.status === RunStatuses.queued
                          ? ', queued'
                          : ', running'
                const answerLabel = check.answerCount === undefined
                  ? 'Answers not counted'
                  : `${check.answerCount.toLocaleString('en-US')} ${check.answerCount === 1 ? 'answer' : 'answers'}${stateSuffix}`
                const detailLine = check.status === RunStatuses.completed
                  ? engineBreakdown.summary
                  : check.errorSummary ?? engineBreakdown.summary

                return (
                  <div
                    key={check.key}
                    ref={isHighlighted ? scrollHighlightIntoView : undefined}
                    data-highlighted={isHighlighted ? 'true' : undefined}
                    className={cn(
                      'grid grid-cols-1 items-center gap-x-6 gap-y-2 rounded-lg bg-(--card) px-4 py-3 lg:grid-cols-[minmax(190px,1.2fr)_minmax(140px,1fr)_minmax(180px,1.4fr)_minmax(150px,1fr)_auto]',
                      isHighlighted && 'bg-(--picked) ring-1 ring-(--you)',
                    )}
                  >
                    <div className="min-w-0">
                      {check.status === RunStatuses.failed ? (
                        <span className="text-copy-14 font-medium text-primary">
                          {formatEasternInstant(check.createdAt)}
                        </span>
                      ) : (
                        <Link
                          to="/projects/$projectName"
                          params={{ projectName: project.name }}
                          search={checkIndex === 0 ? undefined : { measurementRunId: check.primaryRun.id }}
                          className="link text-copy-14"
                        >
                          {formatEasternInstant(check.createdAt)}
                        </Link>
                      )}
                    </div>

                    <div className="min-w-0 truncate text-copy-14 text-secondary" title={engineBreakdown.title}>
                      {answerLabel}
                    </div>

                    <div
                      className={cn(
                        'min-w-0 truncate text-copy-14',
                        check.status === RunStatuses.failed ? 'text-caution' : 'text-secondary',
                      )}
                      title={detailLine ?? undefined}
                    >
                      {detailLine ?? '—'}
                    </div>

                    <div className="min-w-0 truncate text-copy-14 text-secondary">
                      {durationText !== '—'
                        ? `${formatTriggerOrigin(check.trigger)}, ${durationText}`
                        : formatTriggerOrigin(check.trigger)}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-3">
                      <RunIdCopy runId={displayRunId} />
                      {canOperate && checkActive ? (
                        <button
                          type="button"
                          disabled={cancellingKey === check.key}
                          onClick={() => void onStopRuns(check.key, project.name, check.activeRunIds)}
                          className="link text-copy-14 disabled:opacity-50"
                        >
                          {cancellingKey === check.key ? 'Stopping…' : 'Stop'}
                        </button>
                      ) : null}
                      {canOperate && canRetryCheck ? (
                        <button
                          type="button"
                          onClick={() => onRetryProject(project)}
                          className="link text-copy-14"
                        >
                          Run again
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}

              <div className="mt-1 flex flex-wrap items-center gap-6">
                <Link
                  to="/projects/$projectName"
                  params={{ projectName: project.name }}
                  className="link text-copy-14"
                >
                  Open AI Visibility
                </Link>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </Fragment>
  )
}

function ScansProjectRow({
  project,
  displayName,
  runsUnread,
  schedulesUnread,
  scans,
  schedule,
  trend,
  progress,
  isOpen,
  canOperate,
  highlightedRunId,
  cancellingKey,
  retryingScanProject,
  onToggle,
  onStopRuns,
  onRetryScan,
}: {
  project: ProjectDto
  displayName: string
  runsUnread: Unread
  schedulesUnread: Unread
  scans: readonly RunDto[]
  schedule: ScheduleDto | undefined
  trend: SiteAuditTrendResponseDto | undefined
  progress: SiteAuditRunProgressDto | undefined
  isOpen: boolean
  canOperate: boolean
  highlightedRunId: string | null
  cancellingKey: string | null
  retryingScanProject: string | null
  onToggle: () => void
  onStopRuns: (key: string, projectName: string, runIds: readonly string[]) => Promise<void>
  onRetryScan: (project: ProjectDto) => Promise<void>
}) {
  const latest = scans.at(0)
  const isActive = Boolean(latest && isActiveStatus(latest.status))
  const canExpand = scans.length > 0
  const pointsByRunId = new Map((trend?.points ?? []).map(point => [point.runId, point]))
  const latestPoint = latest ? pointsByRunId.get(latest.id) : undefined
  const pagesRead = isActive && progress?.attempt ? progress.attempt.pagesFetched : latestPoint?.pagesAudited
  const pagesFound = progress?.attempt?.pagesDiscovered

  return (
    <Fragment>
      <tr
        onClick={canExpand ? onToggle : undefined}
        className={cn(
          'h-15 border-b border-(--line-row) transition-colors',
          canExpand && 'cursor-pointer hover:bg-(--card)/50',
          isOpen && 'border-b-transparent',
        )}
      >
        <ProjectCell project={project} />
        <td data-label="Latest scan" className="py-3 pr-4 text-copy-14 whitespace-nowrap">
          {runsUnread ? <UnreadValue state={runsUnread} /> : !latest ? (
            <span className="text-secondary">Never</span>
          ) : isActive ? (
            <span className="text-primary">Now</span>
          ) : (
            <span className="text-primary" title={formatEasternInstant(latest.createdAt)}>
              {formatEasternDay(latest.createdAt)}
            </span>
          )}
        </td>
        <td data-label="Pages read" className="py-3 pr-4 text-copy-14 text-primary tabular-nums whitespace-nowrap">
          {!latest ? null : pagesRead !== undefined ? (
            pagesFound !== undefined && pagesFound > 0
              ? `${pagesRead.toLocaleString('en-US')} of ${Math.max(pagesFound, pagesRead).toLocaleString('en-US')}`
              : pagesRead.toLocaleString('en-US')
          ) : null}
        </td>
        <td data-label="Score" className="py-3 pr-4 whitespace-nowrap">
          {!latest ? null : isActive ? (
            <span className="inline-flex items-center gap-3">
              <StatusWord status={latest.status} />
              {canOperate ? (
                <button
                  type="button"
                  disabled={cancellingKey === latest.id}
                  onClick={event => {
                    event.stopPropagation()
                    void onStopRuns(latest.id, project.name, [latest.id])
                  }}
                  className="link text-copy-14 disabled:opacity-50"
                >
                  {cancellingKey === latest.id ? 'Stopping…' : 'Stop'}
                </button>
              ) : null}
            </span>
          ) : latestPoint ? (
            <span className="text-copy-14 font-medium text-primary tabular-nums">
              {Math.round(latestPoint.aggregateScore)}
            </span>
          ) : (
            <StatusWord status={latest.status} reason={extractRunErrorOneLine(latest.error)} />
          )}
        </td>
        <ScheduleCells schedule={schedule} unread={schedulesUnread} projectName={project.name} hash="audit-scans" canEdit={canOperate} />
        <td className="py-3 text-right">
          {canExpand ? <ExpandButton isOpen={isOpen} displayName={displayName} onToggle={onToggle} /> : null}
        </td>
      </tr>

      {isOpen && canExpand ? (
        <tr data-opened="" className="border-b border-(--line-row)">
          <td colSpan={7} className="pb-5 pt-1">
            <div className="grid gap-2 pl-4">
              {scans.slice(0, MAX_EXPANDED_RUNS).map(scan => {
                const scanActive = isActiveStatus(scan.status)
                const canRetryScan = scan.status === RunStatuses.failed || scan.status === RunStatuses.cancelled
                const point = pointsByRunId.get(scan.id)
                const errorOneLine = extractRunErrorOneLine(scan.error)
                const isHighlighted = highlightedRunId === scan.id
                const durationText = scanActive
                  ? (scan.status === RunStatuses.queued ? 'Queued' : 'Running')
                  : formatDurationWords(scan.startedAt, scan.finishedAt)
                const summaryText = scanActive
                  ? (scan.status === RunStatuses.queued ? 'Queued' : 'Running')
                  : point
                    ? `Score ${Math.round(point.aggregateScore)}`
                    : scan.status === RunStatuses.failed
                      ? `Failed${errorOneLine ? `. ${errorOneLine}` : ''}`
                      : scan.status === RunStatuses.cancelled
                        ? 'Stopped early'
                        : 'No score'

                return (
                  <div
                    key={scan.id}
                    ref={isHighlighted ? scrollHighlightIntoView : undefined}
                    data-highlighted={isHighlighted ? 'true' : undefined}
                    className={cn(
                      'grid grid-cols-1 items-center gap-x-6 gap-y-2 rounded-lg bg-(--card) px-4 py-3 lg:grid-cols-[minmax(190px,1.2fr)_minmax(200px,1.6fr)_minmax(150px,1fr)_auto]',
                      isHighlighted && 'bg-(--picked) ring-1 ring-(--you)',
                    )}
                  >
                    <div className="min-w-0 text-copy-14 font-medium text-primary">
                      {formatEasternInstant(scan.createdAt)}
                    </div>

                    <div
                      className={cn(
                        'min-w-0 truncate text-copy-14',
                        scan.status === RunStatuses.failed ? 'text-caution' : 'text-secondary',
                      )}
                      title={summaryText}
                    >
                      {summaryText}
                    </div>

                    <div className="min-w-0 truncate text-copy-14 text-secondary">
                      {durationText !== '—'
                        ? `${formatTriggerOrigin(scan.trigger)}, ${durationText}`
                        : formatTriggerOrigin(scan.trigger)}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-3">
                      <RunIdCopy runId={scan.id} />
                      {canOperate && scanActive ? (
                        <button
                          type="button"
                          disabled={cancellingKey === scan.id}
                          onClick={() => void onStopRuns(scan.id, project.name, [scan.id])}
                          className="link text-copy-14 disabled:opacity-50"
                        >
                          {cancellingKey === scan.id ? 'Stopping…' : 'Stop'}
                        </button>
                      ) : null}
                      {canOperate && canRetryScan ? (
                        <button
                          type="button"
                          disabled={retryingScanProject === project.name}
                          onClick={() => void onRetryScan(project)}
                          className="link text-copy-14 disabled:opacity-50"
                        >
                          {retryingScanProject === project.name ? 'Starting…' : 'Run again'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}

              <div className="mt-1 flex flex-wrap items-center gap-6">
                <Link
                  to="/projects/$projectName/agent-readiness"
                  params={{ projectName: project.name }}
                  className="link text-copy-14"
                >
                  Open Agent Readiness
                </Link>
              </div>
            </div>
          </td>
        </tr>
      ) : null}
    </Fragment>
  )
}

function UpdatesProjectRow({
  project,
  displayName,
  runsUnread,
  schedulesUnread,
  integrations,
  syncRuns,
  schedules,
  schedule,
  isOpen,
  canOperate,
  highlightedRunId,
  cancellingKey,
  onToggle,
  onStopRuns,
}: {
  project: ProjectDto
  displayName: string
  runsUnread: Unread
  schedulesUnread: Unread
  integrations: readonly IntegrationStatusRow[]
  syncRuns: readonly RunDto[]
  schedules: readonly ScheduleDto[]
  schedule: ScheduleDto | undefined
  isOpen: boolean
  canOperate: boolean
  highlightedRunId: string | null
  cancellingKey: string | null
  onToggle: () => void
  onStopRuns: (key: string, projectName: string, runIds: readonly string[]) => Promise<void>
}) {
  const updatesOf = (state: SourceUpdates['state']) => integrations.filter(item => sourceUpdates(item).state === state)
  const [working, waiting, paused, stopped] = [updatesOf('working'), updatesOf('waiting'), updatesOf('paused'), updatesOf('stopped')]
  const failed = latestFailed(integrations)
  const activeSync = syncRuns.find(run => isActiveStatus(run.status))
  const hasAnyData = integrations.length > 0 || syncRuns.length > 0
  const latestSyncRun = syncRuns.at(0)

  let lastUpdatedIso: string | null = null
  for (const item of integrations) {
    const candidate = item.lastSuccessAt ?? item.latestRunAt
    if (candidate && (!lastUpdatedIso || candidate > lastUpdatedIso)) lastUpdatedIso = candidate
  }
  if (!lastUpdatedIso && latestSyncRun) lastUpdatedIso = latestSyncRun.createdAt

  const lastDayOf = (rows: readonly IntegrationStatusRow[]): string | null => {
    const latest = rows.flatMap(item => item.lastSuccessAt ?? item.latestRunAt ?? []).sort().at(-1)
    return latest ? formatEasternDay(latest) : null
  }

  let sourcesNode: ReactNode = null
  if (stopped.length > 0) {
    const day = lastDayOf(stopped)
    const labels = [...new Set(stopped.map(item => item.label || item.integration))]
    const reason = `${formatNameList(labels)} ${labels.length > 1 ? 'have' : 'has'} no new data.`
    const label = day ? `Stopped ${day}` : 'Stopped'
    sourcesNode = (
      <InfoTooltip text={`${label}. ${reason}`} tone="caution" label={label}>
        <span className="inline-flex items-center gap-1.5 text-copy-14 font-medium text-caution">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      </InfoTooltip>
    )
  } else if (activeSync) {
    sourcesNode = <StatusWord status={activeSync.status} />
  } else if (failed) {
    const label = failed.label || failed.integration
    sourcesNode = (
      <span className="inline-flex items-center gap-2 text-copy-14 text-caution">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{label} {failed.schedule === IntegrationScheduleStates.on ? 'will try again' : 'did not update'}</span>
      </span>
    )
  } else if (working.length > 0) {
    const rest = [
      ...(waiting.length > 0 ? [`${waiting.length.toLocaleString('en-US')} not updated yet`] : []),
      ...(paused.length > 0 ? [`${paused.length.toLocaleString('en-US')} paused`] : []),
    ]
    sourcesNode = (
      <span className="inline-flex items-center gap-2 text-copy-14 text-primary">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-(--ds-green-900)" />
        <span>
          {working.length.toLocaleString('en-US')} working
          {rest.length > 0 ? <span className="text-secondary">, {rest.join(', ')}</span> : null}
        </span>
      </span>
    )
  } else if (paused.length > 0) {
    const day = lastDayOf(paused)
    sourcesNode = <span className="text-copy-14 text-secondary">{day ? `Paused since ${day}` : 'Paused'}</span>
  } else if (waiting.length > 0) {
    sourcesNode = <span className="text-copy-14 text-secondary">Not updated yet</span>
  } else if (latestSyncRun) {
    sourcesNode = <StatusWord status={latestSyncRun.status} reason={extractRunErrorOneLine(latestSyncRun.error)} />
  }

  const highlightedSyncRun = highlightedRunId ? syncRuns.find(run => run.id === highlightedRunId) : undefined
  const matchedIntegrationRun = highlightedRunId
    ? integrations.some(item => item.latestRunId === highlightedRunId)
    : false

  return (
    <Fragment>
      <tr
        onClick={hasAnyData ? onToggle : undefined}
        className={cn(
          'h-15 border-b border-(--line-row) transition-colors',
          hasAnyData && 'cursor-pointer hover:bg-(--card)/50',
          isOpen && 'border-b-transparent',
        )}
      >
        <ProjectCell project={project} />
        <td data-label="Last updated" className="py-3 pr-4 text-copy-14 whitespace-nowrap">
          {runsUnread && !lastUpdatedIso ? <UnreadValue state={runsUnread} /> : !lastUpdatedIso ? (
            <span className="text-secondary">Never</span>
          ) : (
            <span className="text-primary" title={formatEasternInstant(lastUpdatedIso)}>
              {formatEasternDay(lastUpdatedIso)}
            </span>
          )}
        </td>
        <td data-label="Sources" className="py-3 pr-4 whitespace-nowrap">{sourcesNode}</td>
        <ScheduleCells schedule={schedule} unread={schedulesUnread} projectName={project.name} hash="alerts" canEdit={canOperate} />
        <td className="py-3 text-right">
          {hasAnyData ? <ExpandButton isOpen={isOpen} displayName={displayName} onToggle={onToggle} /> : null}
        </td>
      </tr>

      {isOpen && hasAnyData ? (
        <tr data-opened="" className="border-b border-(--line-row)">
          <td colSpan={6} className="pb-5 pt-1">
            <div className="grid gap-2 pl-4">
              {integrations.length > 0 ? (
                integrations.map(item => {
                  const matchingRuns = syncRuns.filter(run =>
                    run.kind === item.runKind && (!item.sourceId || !run.sourceId || run.sourceId === item.sourceId),
                  )
                  const recentRuns = matchingRuns.slice(0, 10)
                  const latestRun = matchingRuns.at(0)
                  const itemRunId = item.latestRunId ?? latestRun?.id ?? null
                  const isActive = isActiveStatus(item.latestStatus) || isActiveStatus(latestRun?.status)
                  const isFailed = item.state === IntegrationStates.failing
                    || item.latestStatus === RunStatuses.failed
                    || item.latestStatus === RunStatuses.cancelled
                  const failedStamp = item.latestRunAt ?? latestRun?.createdAt ?? null
                  const updatedStamp = item.lastSuccessAt ?? item.latestRunAt ?? latestRun?.createdAt ?? null
                  const errorText = item.latestError ?? extractRunErrorOneLine(latestRun?.error)
                  const statusText = isActive
                    ? (item.latestStatus === RunStatuses.queued ? 'Queued' : 'Running')
                    : isFailed
                      ? `Failed ${formatEasternInstant(failedStamp)}${errorText ? `. ${errorText}` : ''}`
                      : updatedStamp
                        ? `Updated ${formatEasternInstant(updatedStamp)}`
                        : 'Never updated'
                  const finishedCount = recentRuns.filter(run => run.status === RunStatuses.completed).length
                  const historyText = recentRuns.length > 1
                    ? `${finishedCount} of the last ${recentRuns.length} finished`
                    : recentRuns.length === 1
                      ? 'One update so far'
                      : item.schedule === IntegrationScheduleStates.off
                        ? 'Switched off'
                        : ''
                  const matchingSchedule = schedules.find(s =>
                    s.kind === item.runKind && (!item.sourceId || !s.sourceId || s.sourceId === item.sourceId),
                  ) ?? schedule
                  const scheduleText = formatShortSchedule(matchingSchedule) ?? 'Not scheduled'
                  const durationText = latestRun && !isActive
                    ? formatDurationWords(latestRun.startedAt, latestRun.finishedAt)
                    : null
                  const isHighlighted = Boolean(highlightedRunId && itemRunId === highlightedRunId)
                  const activeIds = matchingRuns.filter(r => isActiveStatus(r.status)).map(r => r.id)
                  if (activeIds.length === 0 && isActive && itemRunId) activeIds.push(itemRunId)

                  return (
                    <div
                      key={`${item.integration}:${item.sourceId ?? ''}:${item.label}`}
                      ref={isHighlighted ? scrollHighlightIntoView : undefined}
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      className={cn(
                        'grid grid-cols-1 items-center gap-x-6 gap-y-2 rounded-lg bg-(--card) px-4 py-3 lg:grid-cols-[minmax(160px,1fr)_minmax(210px,1.5fr)_minmax(150px,1fr)_minmax(110px,0.8fr)_auto]',
                        isHighlighted && 'bg-(--picked) ring-1 ring-(--you)',
                      )}
                    >
                      <div className="min-w-0 truncate text-copy-14 font-medium text-primary" title={item.label}>
                        {item.label}
                      </div>

                      <div
                        className={cn('min-w-0 truncate text-copy-14', isFailed ? 'text-caution' : 'text-secondary')}
                        title={statusText}
                      >
                        {statusText}
                      </div>

                      <div className="min-w-0 truncate text-copy-14 text-secondary">
                        {durationText && durationText !== '—'
                          ? `${historyText ? `${historyText} · ` : ''}${durationText}`
                          : historyText || '—'}
                      </div>

                      <div className="min-w-0 truncate text-copy-14 text-secondary">{scheduleText}</div>

                      <div className="flex flex-wrap items-center justify-end gap-3">
                        {itemRunId ? <RunIdCopy runId={itemRunId} /> : null}
                        {canOperate && isActive && activeIds.length > 0 ? (
                          <button
                            type="button"
                            disabled={cancellingKey === (itemRunId ?? item.label)}
                            onClick={() => void onStopRuns(itemRunId ?? item.label, project.name, activeIds)}
                            className="link text-copy-14 disabled:opacity-50"
                          >
                            {cancellingKey === (itemRunId ?? item.label) ? 'Stopping…' : 'Stop'}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )
                })
              ) : (
                syncRuns.slice(0, MAX_EXPANDED_RUNS).map(run => {
                  const runActive = isActiveStatus(run.status)
                  const errorOneLine = extractRunErrorOneLine(run.error)
                  const isHighlighted = highlightedRunId === run.id
                  const durationText = runActive
                    ? (run.status === RunStatuses.queued ? 'Queued' : 'Running')
                    : formatDurationWords(run.startedAt, run.finishedAt)
                  return (
                    <div
                      key={run.id}
                      ref={isHighlighted ? scrollHighlightIntoView : undefined}
                      data-highlighted={isHighlighted ? 'true' : undefined}
                      className={cn(
                        'grid grid-cols-1 items-center gap-x-6 gap-y-2 rounded-lg bg-(--card) px-4 py-3 lg:grid-cols-[minmax(190px,1.2fr)_minmax(200px,1.5fr)_minmax(150px,1fr)_auto]',
                        isHighlighted && 'bg-(--picked) ring-1 ring-(--you)',
                      )}
                    >
                      <div className="min-w-0 text-copy-14 font-medium text-primary">
                        {formatEasternInstant(run.createdAt)}
                      </div>
                      <div
                        className={cn('min-w-0 truncate text-copy-14', run.status === RunStatuses.failed ? 'text-caution' : 'text-secondary')}
                        title={errorOneLine ?? undefined}
                      >
                        {runActive
                          ? (run.status === RunStatuses.queued ? 'Queued' : 'Running')
                          : run.status === RunStatuses.failed
                            ? `Failed${errorOneLine ? `. ${errorOneLine}` : ''}`
                            : run.status === RunStatuses.cancelled
                              ? 'Stopped early'
                              : 'Updated'}
                      </div>
                      <div className="min-w-0 truncate text-copy-14 text-secondary">
                        {durationText !== '—'
                          ? `${formatTriggerOrigin(run.trigger)}, ${durationText}`
                          : formatTriggerOrigin(run.trigger)}
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-3">
                        <RunIdCopy runId={run.id} />
                        {canOperate && runActive ? (
                          <button
                            type="button"
                            disabled={cancellingKey === run.id}
                            onClick={() => void onStopRuns(run.id, project.name, [run.id])}
                            className="link text-copy-14 disabled:opacity-50"
                          >
                            {cancellingKey === run.id ? 'Stopping…' : 'Stop'}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )
                })
              )}

              {integrations.length > 0 && highlightedSyncRun && !matchedIntegrationRun ? (
                <div
                  ref={scrollHighlightIntoView}
                  data-highlighted="true"
                  className="grid grid-cols-1 items-center gap-x-6 gap-y-2 rounded-lg bg-(--picked) px-4 py-3 ring-1 ring-(--you) lg:grid-cols-[minmax(190px,1.2fr)_minmax(200px,1.5fr)_minmax(150px,1fr)_auto]"
                >
                  <div className="min-w-0 text-copy-14 font-medium text-primary">
                    {formatEasternInstant(highlightedSyncRun.createdAt)}
                  </div>
                  <div className="min-w-0 truncate text-copy-14 text-secondary">
                    {extractRunErrorOneLine(highlightedSyncRun.error) ?? highlightedSyncRun.status}
                  </div>
                  <div className="min-w-0 truncate text-copy-14 text-secondary">
                    {formatTriggerOrigin(highlightedSyncRun.trigger)}, {formatDurationWords(highlightedSyncRun.startedAt, highlightedSyncRun.finishedAt)}
                  </div>
                  <div className="flex items-center justify-end gap-3">
                    <RunIdCopy runId={highlightedSyncRun.id} />
                  </div>
                </div>
              ) : null}

              {canOperate ? (
                <div className="mt-1 flex flex-wrap items-center gap-6">
                  <Link
                    to="/projects/$projectName/settings"
                    params={{ projectName: project.name }}
                    hash="connections"
                    className="link text-copy-14"
                  >
                    Open connections
                  </Link>
                </div>
              ) : null}
            </div>
          </td>
        </tr>
      ) : null}
    </Fragment>
  )
}

function RunCheckSheet({
  open,
  mode,
  singleProject,
  projects,
  onOpenChange,
  onQueued,
}: {
  open: boolean
  mode: 'all' | 'single'
  singleProject: ProjectDto | null
  projects: readonly ProjectDto[]
  onOpenChange: (nextOpen: boolean) => void
  onQueued: (affectedProjects: readonly string[]) => void
}) {
  const queryClient = useQueryClient()
  const triggerAllMutation = useTriggerAllRuns()
  const [deselected, setDeselected] = useState<Set<string>>(() => new Set())
  const [submitErrors, setSubmitErrors] = useState<string[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submitInFlightRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setDeselected(new Set())
    setSubmitErrors([])
  }, [open, mode, singleProject?.name])

  const multiPreviewQueries = useQueries({
    queries: projects.map(project => ({
      ...getApiV1ProjectsByNameRunPreviewOptions({ client: heyClient, path: { name: project.name } }),
      enabled: open && mode === 'all',
      staleTime: 0,
      retry: false,
    })),
  })

  const singlePreviewQuery = useRunPreview(
    singleProject?.name ?? null,
    open && mode === 'single' && Boolean(singleProject),
  )

  const multiEntries = useMemo(() => {
    return projects.map((project, index) => {
      const query = multiPreviewQueries.at(index)
      const preview = query?.data
      const eligible = Boolean(preview?.canStart && preview.previewToken)
      return {
        project,
        displayName: project.displayName || project.name,
        isLoading: query?.isLoading ?? true,
        isError: query?.isError ?? false,
        error: query?.error,
        preview,
        eligible,
      }
    })
  }, [multiPreviewQueries, projects])

  const anyMultiLoading = mode === 'all' && multiEntries.some(entry => entry.isLoading)
  const eligibleEntries = multiEntries.filter(entry => entry.eligible)
  const selectedEntries = eligibleEntries.filter(entry => !deselected.has(entry.project.name))
  const totalAnswers = selectedEntries.reduce((sum, entry) => sum + (entry.preview?.requestCount ?? 0), 0)
  const allEligibleSelected = eligibleEntries.length > 0 && selectedEntries.length === eligibleEntries.length

  const toggleProject = (projectName: string, checked: boolean) => {
    setDeselected(prev => {
      const next = new Set(prev)
      if (checked) next.delete(projectName)
      else next.add(projectName)
      return next
    })
  }

  const handleMultiSubmit = async () => {
    if (submitInFlightRef.current || isSubmitting || selectedEntries.length === 0 || anyMultiLoading) return
    submitInFlightRef.current = true
    setIsSubmitting(true)
    setSubmitErrors([])

    try {
      if (allEligibleSelected && eligibleEntries.length === projects.length) {
        const results = await triggerAllMutation.mutateAsync(undefined)
        const failures = results
          .filter((item): item is Extract<ApiTriggerAllRunsResult, { status: 'conflict' | 'error' }> =>
            item.status === 'conflict' || item.status === 'error',
          )
          .map(item => `${item.projectName}: ${item.error}`)
        const queuedProjects = results
          .filter((item): item is ApiRun & { projectName: string } => item.status !== 'conflict' && item.status !== 'error')
          .map(item => item.projectName)

        if (queuedProjects.length > 0) onQueued(queuedProjects)
        if (failures.length > 0 && queuedProjects.length === 0) {
          setSubmitErrors(failures)
          return
        }
        onOpenChange(false)
        return
      }

      const outcomes = await Promise.allSettled(
        selectedEntries.map(async entry => {
          const run = await triggerRun(entry.project.name, { previewToken: entry.preview!.previewToken })
          trackRun({
            id: run.id,
            projectId: run.projectId,
            kind: run.kind,
            projectLabel: entry.displayName,
            sourceAction: 'run-all',
            lastAnnouncedStatus: run.status,
          })
          return { entry, run }
        }),
      )

      const succeeded: string[] = []
      const failures: string[] = []
      outcomes.forEach((outcome, index) => {
        const entry = selectedEntries[index]!
        if (outcome.status === 'fulfilled') {
          succeeded.push(entry.project.name)
        } else {
          const info = extractApiErrorInfo(outcome.reason)
          failures.push(`${entry.displayName}: ${info.message || extractErrorMessage(outcome.reason)}`)
          void queryClient.invalidateQueries({
            queryKey: getApiV1ProjectsByNameRunPreviewQueryKey({ client: heyClient, path: { name: entry.project.name } }),
          })
        }
      })

      if (succeeded.length > 0) {
        onQueued(succeeded)
        addToast({
          title: succeeded.length === 1 ? 'AI check queued' : `${succeeded.length} AI checks queued`,
          detail: failures.length > 0 ? `${failures.length} could not start.` : undefined,
          tone: failures.length > 0 ? 'caution' : 'neutral',
        })
      }
      if (failures.length > 0) {
        setSubmitErrors(failures)
        return
      }
      onOpenChange(false)
    } catch (error) {
      setSubmitErrors([extractErrorMessage(error)])
    } finally {
      submitInFlightRef.current = false
      setIsSubmitting(false)
    }
  }

  const handleSingleSubmit = async () => {
    if (!singleProject || submitInFlightRef.current || isSubmitting) return
    const preview = singlePreviewQuery.data
    if (!preview?.canStart || !preview.previewToken) return

    submitInFlightRef.current = true
    setIsSubmitting(true)
    setSubmitErrors([])
    try {
      const displayName = singleProject.displayName || singleProject.name
      const run = await triggerRun(singleProject.name, { previewToken: preview.previewToken })
      trackRun({
        id: run.id,
        projectId: run.projectId,
        kind: run.kind,
        projectLabel: displayName,
        sourceAction: 'project-run',
        lastAnnouncedStatus: run.status,
      })
      addToast({
        title: run.status === RunStatuses.running ? 'AI check already running' : 'AI check queued',
        detail: `${displayName} will update when the check finishes.`,
        tone: 'neutral',
        dedupeKey: `run:${run.id}`,
        dedupeMode: 'replace',
      })
      onQueued([singleProject.name])
      onOpenChange(false)
    } catch (error) {
      const info = extractApiErrorInfo(error)
      setSubmitErrors([info.message || extractErrorMessage(error)])
      void singlePreviewQuery.refetch()
    } finally {
      submitInFlightRef.current = false
      setIsSubmitting(false)
    }
  }

  const singlePreview = singlePreviewQuery.data
  const singleDisplayName = singleProject ? (singleProject.displayName || singleProject.name) : ''

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!isSubmitting) onOpenChange(next) }}>
      <SheetContent className="sheet p-0">
        <SheetHeader className="border-b border-(--line-row) px-10 py-4 pr-14">
          <SheetTitle className="text-heading-18 text-primary">
            {mode === 'all' ? 'Run AI checks' : 'Run an AI check'}
          </SheetTitle>
          <SheetDescription className={mode === 'all' ? 'sr-only' : 'text-copy-14 text-secondary'}>
            {mode === 'all'
              ? 'Pick the projects to check. The AI engines bill you for each answer'
              : singleDisplayName}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-10 py-8">
          {mode === 'all' ? (
            <>
              <p className="text-copy-15 text-secondary">
                Pick the projects to check. The AI engines bill you for each answer
              </p>

              {anyMultiLoading ? (
                <div className="space-y-3" role="status" aria-label="Loading check details">
                  {projects.map(project => (
                    <div key={project.id} className="flex min-h-[52px] items-center justify-between border-b border-(--line-row) py-3">
                      <span className="skeleton-text w-40" />
                      <span className="skeleton-text-sm w-36" />
                    </div>
                  ))}
                </div>
              ) : (
                <Ticks rows label="Projects to check">
                  {multiEntries.map(entry => {
                    if (entry.eligible && entry.preview) {
                      return (
                        <Tick
                          key={entry.project.id}
                          label={<span data-quote="">{entry.displayName}</span>}
                          checked={!deselected.has(entry.project.name)}
                          disabled={isSubmitting}
                          onChange={checked => toggleProject(entry.project.name, checked)}
                          quiet={formatPreviewWords(entry.preview)}
                        />
                      )
                    }
                    const reason = entry.isError
                      ? extractErrorMessage(entry.error)
                      : entry.preview?.blockedReason
                        ? PREVIEW_BLOCKED_COPY[entry.preview.blockedReason]
                        : 'Not ready to check'
                    return (
                      <div
                        key={entry.project.id}
                        className="flex min-h-[52px] items-center justify-between gap-4 border-b border-(--line-row) py-3 last:border-b-0"
                      >
                        <span data-quote="" className="min-w-0 truncate text-copy-15-strong text-secondary">
                          {entry.displayName}
                        </span>
                        <span className="text-right text-copy-14 text-secondary">{reason}</span>
                      </div>
                    )
                  })}
                </Ticks>
              )}
            </>
          ) : (
            <>
              {singlePreviewQuery.isLoading ? (
                <p className="text-copy-14 text-secondary" role="status">Loading check details…</p>
              ) : singlePreviewQuery.isError ? (
                <div role="alert" className="space-y-3">
                  <p className="text-copy-14 text-negative">{extractErrorMessage(singlePreviewQuery.error)}</p>
                  <Button type="button" variant="outline" size="sm" onClick={() => void singlePreviewQuery.refetch()}>
                    Try again
                  </Button>
                </div>
              ) : singlePreview && singlePreview.canStart ? (
                <>
                  <div>
                    <p className="text-heading-28 text-primary tabular-nums">
                      {singlePreview.requestCount.toLocaleString('en-US')} {singlePreview.requestCount === 1 ? 'answer' : 'answers'}
                    </p>
                    <p className="mt-1 text-copy-15 text-secondary">
                      {formatPreviewWords(singlePreview)}. It takes a few minutes, and the AI engines bill you for each answer
                    </p>
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-copy-15-strong text-primary">AI engines</h3>
                    <ul className="divide-y divide-(--line-row)">
                      {singlePreview.engines.map(engine => {
                        const routed = openRouterRouteModel(engine.provider)
                        const models = engine.models
                          .filter(model => model !== routed)
                          .map(model => (routed ? formatModelName(model) : model))
                        return (
                          <li key={engine.provider} className="flex min-h-12 items-center justify-between gap-6 py-2">
                            <span className="text-copy-15 text-primary">{providerDisplayName(engine.provider)}</span>
                            <span className="text-copy-14 text-secondary">
                              {models.length > 0 ? models.join(', ') : 'Default model'}
                            </span>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                </>
              ) : singlePreview ? (
                <p className="text-copy-15 text-secondary">
                  {singlePreview.blockedReason
                    ? PREVIEW_BLOCKED_COPY[singlePreview.blockedReason]
                    : 'Add queries and pick an AI engine first'}
                </p>
              ) : null}
            </>
          )}

          {submitErrors.length > 0 ? (
            <div role="alert" className="space-y-1 rounded-lg bg-(--card) px-4 py-3 text-copy-14 text-negative">
              {submitErrors.map((msg, index) => (
                <p key={index}>{msg}</p>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-(--line-row) px-10 py-4">
          {mode === 'all' ? (
            <>
              <Button
                type="button"
                className="h-10 rounded-lg text-copy-15-strong"
                disabled={isSubmitting || anyMultiLoading || selectedEntries.length === 0}
                onClick={asyncHandler(handleMultiSubmit)}
              >
                {isSubmitting
                  ? 'Queueing…'
                  : selectedEntries.length > 1
                    ? `Run ${selectedEntries.length} checks`
                    : 'Run check'}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-10 rounded-lg text-copy-15-strong"
                disabled={isSubmitting}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <span className="flex-1" />
              <span className="text-copy-14 text-secondary tabular-nums">
                {selectedEntries.length > 0
                  ? `${totalAnswers.toLocaleString('en-US')} ${totalAnswers === 1 ? 'answer' : 'answers'}`
                  : 'None picked'}
              </span>
            </>
          ) : (
            <>
              <Button
                type="button"
                className="h-10 rounded-lg text-copy-15-strong"
                disabled={isSubmitting || !singlePreview?.canStart || !singlePreview.previewToken}
                onClick={asyncHandler(handleSingleSubmit)}
              >
                {isSubmitting ? 'Queueing…' : 'Run check'}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-10 rounded-lg text-copy-15-strong"
                disabled={isSubmitting}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

export function RunsPage() {
  const initialContext = useInitialDashboard()
  const initialDashboard = initialContext?.dashboard
  const healthQuery = useHealth(!initialContext?.health, initialContext?.health)
  const health = initialContext?.health ?? healthQuery.data
  const search = useSearch({ strict: false }) as RunsSearchParams
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canWrite } = useAccount()

  const embed = isEmbed()
  const demo = isPublicDemo()
  const canOperate = canWrite && !embed && !demo
  // Where the Canonry team runs the AI checks, no role here can start or stop one.
  const managedChecks = isDashboardManagedSweeps()
  const canRunChecks = canOperate && !managedChecks

  const [view, setView] = useState<RunsView>(() => resolveInitialView(search))
  const [searchQuery, setSearchQuery] = useState('')
  const [expandedProjectIds, setExpandedProjectIds] = useState<Set<string>>(() => {
    const initial = new Set<string>()
    if (search.runsOpen) initial.add(search.runsOpen)
    return initial
  })
  const [highlightedRunId, setHighlightedRunId] = useState<string | null>(() => search.runId ?? null)
  const handledRunIdRef = useRef<string | null>(null)
  const lastSearchRunsViewRef = useRef<string | undefined>(search.runsView)

  const [sheetOpen, setSheetOpen] = useState(false)
  const [sheetMode, setSheetMode] = useState<'all' | 'single'>('all')
  const [sheetProject, setSheetProject] = useState<ProjectDto | null>(null)

  const [cancellingKey, setCancellingKey] = useState<string | null>(null)
  const cancelInFlightRef = useRef<Set<string>>(new Set())
  const [retryingScanProject, setRetryingScanProject] = useState<string | null>(null)
  const scanRetryInFlightRef = useRef<Set<string>>(new Set())

  const cancelMutation = useMutation({
    ...postApiV1RunsByIdCancelMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const triggerSiteAuditMutation = useTriggerSiteAudit()

  useEffect(() => {
    if (search.runsView !== lastSearchRunsViewRef.current) {
      lastSearchRunsViewRef.current = search.runsView
      if (isRunsView(search.runsView)) {
        setView(search.runsView)
      }
    }
  }, [search.runsView])

  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    initialData: initialDashboard?.projects.map(({ project }) => project),
    initialDataUpdatedAt: 0,
  })
  const projects = projectsQuery.data ?? []

  const statusQuery = useQuery({
    ...getApiV1StatusOptions({ client: heyClient }),
    enabled: !demo,
    retry: false,
  })

  const runIdLookupQuery = useQuery({
    ...getApiV1RunsByIdOptions({ client: heyClient, path: { id: search.runId ?? '' } }),
    enabled: Boolean(search.runId),
    retry: false,
  })

  useEffect(() => {
    const requestedId = search.runId
    if (!requestedId) {
      handledRunIdRef.current = null
      setHighlightedRunId(null)
      return
    }
    setHighlightedRunId(requestedId)
    const resolvedRun = runIdLookupQuery.data
    if (!resolvedRun || handledRunIdRef.current === requestedId) return
    handledRunIdRef.current = requestedId
    setView(viewFromRunKind(resolvedRun.kind))
    setExpandedProjectIds(prev => {
      if (prev.has(resolvedRun.projectId)) return prev
      const next = new Set(prev)
      next.add(resolvedRun.projectId)
      return next
    })
  }, [runIdLookupQuery.data, search.runId])

  const schedulesQueries = useQueries({
    queries: projects.map(project => ({
      ...getApiV1ProjectsByNameSchedulesOptions({ client: heyClient, path: { name: project.name } }),
      enabled: projects.length > 0,
      retry: false,
    })),
  })

  const runsQueries = useQueries({
    queries: projects.map(project => {
      const query = view === 'checks'
        ? { kind: RunKinds['answer-visibility'], includeProbe: 'false', limit: 40 }
        : view === 'scans'
          ? { kind: RunKinds['site-audit'], includeProbe: 'false', limit: 6 }
          : { excludeKinds: UPDATE_EXCLUDED_KINDS, includeProbe: 'false', limit: 60 }

      return {
        ...getApiV1ProjectsByNameRunsOptions({
          client: heyClient,
          path: { name: project.name },
          query,
        }),
        enabled: projects.length > 0,
        staleTime: RUNS_STALE_MS,
        refetchInterval: (q: { state: { data?: readonly RunDto[] } }) => pollInterval(q.state.data),
      }
    }),
  })

  const checksByProject = useMemo(() => {
    const map = new Map<string, CheckGroup[]>()
    if (view !== 'checks') return map
    projects.forEach((project, index) => {
      const rows = runsQueries.at(index)?.data ?? []
      map.set(project.id, groupRunsIntoChecks(rows))
    })
    return map
  }, [projects, runsQueries, view])

  const activeCheckProjectNames = useMemo(() => {
    if (view !== 'checks' || demo) return new Set<string>()
    const set = new Set<string>()
    for (const project of projects) {
      const latest = checksByProject.get(project.id)?.at(0)
      if (latest && isActiveStatus(latest.status)) set.add(project.name)
    }
    return set
  }, [checksByProject, demo, projects, view])

  const setupQueries = useQueries({
    queries: projects.map(project => ({
      ...getApiV1ProjectsByNameSetupOptions({ client: heyClient, path: { name: project.name } }),
      enabled: activeCheckProjectNames.has(project.name),
      refetchInterval: activeCheckProjectNames.has(project.name) ? ACTIVE_POLL_MS : false,
      retry: false,
    })),
  })

  const scansByProject = useMemo(() => {
    const map = new Map<string, RunDto[]>()
    if (view !== 'scans') return map
    projects.forEach((project, index) => {
      const rows = runsQueries.at(index)?.data ?? []
      map.set(project.id, [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    })
    return map
  }, [projects, runsQueries, view])

  const readinessTrendQueries = useQueries({
    queries: projects.map(project => {
      const hasScans = view === 'scans' && (scansByProject.get(project.id)?.length ?? 0) > 0
      return {
        ...getApiV1ProjectsByNameAgentReadinessTrendOptions({
          client: heyClient,
          path: { name: project.name },
          query: { limit: MAX_EXPANDED_RUNS },
        }),
        enabled: hasScans,
        retry: false,
      }
    }),
  })

  const readinessProgressQueries = useQueries({
    queries: projects.map(project => {
      const latestScan = view === 'scans' ? scansByProject.get(project.id)?.at(0) : undefined
      return {
        ...getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressOptions({
          client: heyClient,
          path: { name: project.name, runId: latestScan?.id ?? '' },
        }),
        enabled: view === 'scans' && !demo && Boolean(latestScan),
        refetchInterval: latestScan && isActiveStatus(latestScan.status) ? ACTIVE_POLL_MS : false,
        retry: false,
      }
    }),
  })

  const statusByProjectName = useMemo(() => {
    const map = new Map<string, readonly IntegrationStatusRow[]>()
    for (const item of statusQuery.data?.projects ?? []) {
      map.set(item.project, item.integrations)
    }
    return map
  }, [statusQuery.data])

  const handleViewChange = (nextView: RunsView) => {
    setView(nextView)
    void navigate({
      to: '/runs',
      search: (previous) => ({
        ...previous,
        ...(nextView === 'checks' ? { runsView: undefined } : { runsView: nextView }),
      }) as never,
      replace: true,
    })
  }

  const toggleProjectRow = (projectId: string) => {
    setExpandedProjectIds(prev => {
      const next = new Set(prev)
      if (next.has(projectId)) next.delete(projectId)
      else next.add(projectId)
      return next
    })
  }

  const invalidateProjectRuns = useCallback((projectName: string) => {
    void queryClient.invalidateQueries({
      queryKey: getApiV1ProjectsByNameRunsQueryKey({ client: heyClient, path: { name: projectName } }),
    })
  }, [queryClient])

  const handleStopRuns = async (key: string, projectName: string, runIds: readonly string[]) => {
    if (runIds.length === 0 || cancelInFlightRef.current.has(key)) return
    cancelInFlightRef.current.add(key)
    setCancellingKey(key)
    try {
      const outcomes = await Promise.allSettled(
        runIds.map(id => cancelMutation.mutateAsync({ path: { id } })),
      )
      const failure = outcomes.find((outcome): outcome is PromiseRejectedResult =>
        outcome.status === 'rejected' && extractApiErrorInfo(outcome.reason).code !== 'RUN_NOT_CANCELLABLE',
      )
      if (failure) {
        addToast({ title: `Could not stop: ${extractErrorMessage(failure.reason)}`, tone: 'negative' })
      } else {
        addToast({ title: 'Stopping run', tone: 'neutral' })
      }
      invalidateProjectRuns(projectName)
    } finally {
      cancelInFlightRef.current.delete(key)
      setCancellingKey(current => (current === key ? null : current))
    }
  }

  const handleRetryScan = async (project: ProjectDto) => {
    if (scanRetryInFlightRef.current.has(project.name)) return
    scanRetryInFlightRef.current.add(project.name)
    setRetryingScanProject(project.name)
    try {
      await triggerSiteAuditMutation.mutateAsync({
        projectName: project.name,
        projectId: project.id,
        projectLabel: project.displayName || project.name,
      })
      invalidateProjectRuns(project.name)
    } catch {
      // useTriggerSiteAudit surfaces error toasts
    } finally {
      scanRetryInFlightRef.current.delete(project.name)
      setRetryingScanProject(current => (current === project.name ? null : current))
    }
  }

  const openMultiCheckSheet = () => {
    setSheetMode('all')
    setSheetProject(null)
    setSheetOpen(true)
  }

  const openSingleCheckSheet = (project: ProjectDto) => {
    setSheetMode('single')
    setSheetProject(project)
    setSheetOpen(true)
  }

  const normalizedFilter = searchQuery.trim().toLowerCase()

  const rows = useMemo(() => {
    return projects
      .map((project, index) => {
        const rawSchedules = schedulesQueries.at(index)?.data
        const schedules = Array.isArray(rawSchedules) ? rawSchedules : []
        const runsQuery = runsQueries.at(index)
        const rawRuns = runsQuery?.data
        const runs = Array.isArray(rawRuns) ? rawRuns : []
        const displayName = project.displayName || project.name
        const integrations = statusByProjectName.get(project.name) ?? []
        const unread = {
          runsUnread: unreadState(view === 'updates' && !demo ? [runsQuery, statusQuery] : [runsQuery]),
          schedulesUnread: unreadState([schedulesQueries.at(index)]),
        }

        if (view === 'checks') {
          const checks = checksByProject.get(project.id) ?? []
          const latest = checks.at(0)
          const latestActive = latest ? isActiveStatus(latest.status) : false
          const needsAttention = Boolean(latest && !latestActive && latest.status !== RunStatuses.completed)
          const latestMs = latest ? Date.parse(latest.createdAt) : Number.NEGATIVE_INFINITY
          const schedule = schedules.find(s => s.kind === SchedulableRunKinds['answer-visibility'])
          const setup = setupQueries.at(index)?.data
          return {
            project,
            displayName,
            ...unread,
            schedules,
            schedule,
            needsAttention,
            latestMs: Number.isFinite(latestMs) ? latestMs : Number.NEGATIVE_INFINITY,
            checks,
            setup,
            scans: [] as RunDto[],
            trend: undefined as SiteAuditTrendResponseDto | undefined,
            progress: undefined as SiteAuditRunProgressDto | undefined,
            integrations,
            syncRuns: [] as RunDto[],
          }
        }

        if (view === 'scans') {
          const scans = scansByProject.get(project.id) ?? []
          const latest = scans.at(0)
          const latestActive = latest ? isActiveStatus(latest.status) : false
          const needsAttention = Boolean(
            latest
            && !latestActive
            && (latest.status === RunStatuses.failed || latest.status === RunStatuses.partial || latest.status === RunStatuses.cancelled),
          )
          const latestMs = latest ? Date.parse(latest.createdAt) : Number.NEGATIVE_INFINITY
          const schedule = schedules.find(s => s.kind === SchedulableRunKinds['site-audit'])
          return {
            project,
            displayName,
            ...unread,
            schedules,
            schedule,
            needsAttention,
            latestMs: Number.isFinite(latestMs) ? latestMs : Number.NEGATIVE_INFINITY,
            checks: [] as CheckGroup[],
            setup: undefined,
            scans,
            trend: readinessTrendQueries.at(index)?.data,
            progress: readinessProgressQueries.at(index)?.data,
            integrations,
            syncRuns: [] as RunDto[],
          }
        }

        const syncRuns = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        const stoppedIntegrations = integrations.filter(row => sourceUpdates(row).state === 'stopped')
        const latestSync = syncRuns.at(0)
        const needsAttention = stoppedIntegrations.length > 0
          || latestFailed(integrations) !== undefined
          || Boolean(latestSync && latestSync.status === RunStatuses.failed && !integrations.some(row => (
            row.schedule === IntegrationScheduleStates.off && row.runKind === latestSync.kind
          )))

        let latestMs = Number.NEGATIVE_INFINITY
        for (const row of integrations) {
          const stamp = row.lastSuccessAt ?? row.latestRunAt
          if (!stamp) continue
          const ms = Date.parse(stamp)
          if (Number.isFinite(ms) && ms > latestMs) latestMs = ms
        }
        if (latestSync) {
          const ms = Date.parse(latestSync.createdAt)
          if (Number.isFinite(ms) && ms > latestMs) latestMs = ms
        }

        const schedule = schedules.find(s => s.kind === SchedulableRunKinds['data-refresh'])
        return {
          project,
          displayName,
          ...unread,
          schedules,
          schedule,
          needsAttention,
          latestMs,
          checks: [] as CheckGroup[],
          setup: undefined,
          scans: [] as RunDto[],
          trend: undefined,
          progress: undefined,
          integrations,
          syncRuns,
        }
      })
      .filter(row => {
        if (!normalizedFilter) return true
        return row.displayName.toLowerCase().includes(normalizedFilter)
          || row.project.name.toLowerCase().includes(normalizedFilter)
          || row.project.canonicalDomain.toLowerCase().includes(normalizedFilter)
      })
      .sort((a, b) => {
        const badDiff = Number(b.needsAttention) - Number(a.needsAttention)
        if (badDiff !== 0) return badDiff
        if (b.latestMs !== a.latestMs) return b.latestMs - a.latestMs
        return a.displayName.localeCompare(b.displayName)
      })
  }, [
    checksByProject,
    demo,
    normalizedFilter,
    projects,
    readinessProgressQueries,
    readinessTrendQueries,
    runsQueries,
    scansByProject,
    schedulesQueries,
    setupQueries,
    statusByProjectName,
    statusQuery,
    view,
  ])

  // A failed refresh keeps the last runs it read on screen.
  const refreshFailed = projects.length > 0 && runsQueries.every(q => q.isError)
  const allRunsFailed = refreshFailed && runsQueries.every(q => !q.data)
  const firstRunError = runsQueries.find(q => q.isError)?.error
  const showSearch = projects.length > 10 || searchQuery.trim().length > 0

  if (projectsQuery.isLoading) {
    return (
      <div className="page-room" aria-busy="true">
        <div className="mb-10 flex items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="skeleton-text h-8 w-24" />
            <div className="skeleton-text-sm w-40" />
          </div>
          <div className="skeleton h-10 w-32 rounded-lg" />
        </div>
        <div className="space-y-2">
          {[1, 2, 3, 4].map(item => (
            <div key={item} className="flex h-15 items-center justify-between border-b border-(--line-row)">
              <div className="skeleton-text w-48" />
              <div className="skeleton-text-sm w-32" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (projectsQuery.isError && !projectsQuery.data) {
    return (
      <div className="page-room" role="alert">
        <h1 className="text-heading-30 text-primary">Runs</h1>
        <p className="mt-3 text-copy-15 text-primary">Runs could not be loaded.</p>
        <p className="mt-1 text-copy-14 text-secondary">{extractErrorMessage(projectsQuery.error)}</p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 h-10 rounded-lg text-copy-15-strong"
          onClick={() => void projectsQuery.refetch()}
        >
          Try again
        </Button>
      </div>
    )
  }

  return (
    <div className="page-room">
      <header className="mb-10 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-heading-30 text-primary">Runs</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-copy-15 text-secondary">
            <span>
              {projects.length.toLocaleString('en-US')} {projects.length === 1 ? 'project' : 'projects'}
            </span>
            <StoppedUpdates prefix={<span aria-hidden="true">·</span>} />
          </div>
        </div>

        {canOperate ? (
          managedChecks ? (
            <p className="text-copy-14 text-secondary">{MANAGED_SWEEPS_COPY}</p>
          ) : projects.length > 0 ? (
            <Button
              type="button"
              className="h-10 rounded-lg text-copy-15-strong"
              onClick={openMultiCheckSheet}
            >
              <ChartNoAxesColumn className="size-4" aria-hidden="true" />
              <span>Run a check</span>
            </Button>
          ) : null
        ) : null}
      </header>

      {health && [health.apiStatus, health.workerStatus].map(status =>
        status.state !== 'ok' && status.state !== 'checking' && status.state !== 'disabled' && (
          <div key={status.label} className="mb-4 flex flex-wrap items-baseline gap-2 text-copy-14 text-secondary">
            <ToneBadge tone={toneFromService(status)} title={serviceStatusTooltip(status)}>{status.label}</ToneBadge>
            <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{serviceStatusTooltip(status)}</span>
          </div>
        ),
      )}

      {projects.length === 0 ? (
        <div className="grid min-h-[320px] place-items-center rounded-2xl bg-(--card) p-12 text-center">
          <div className="space-y-3">
            <h2 className="text-heading-18 text-primary">No projects yet</h2>
            <p className="max-w-[480px] text-copy-15 text-secondary">
              Add a project to run AI checks, Agent Readiness audit scans, and data updates.
            </p>
            {canOperate ? (
              <div className="pt-2">
                <Button asChild className="h-10 rounded-lg text-copy-15-strong">
                  <Link to="/setup" search={{ experience: 'platform' }}>Add project</Link>
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="mb-10 flex flex-wrap items-center gap-3">
            <SegmentedRadioGroup
              label="Kind"
              options={VIEW_OPTIONS}
              value={view}
              onChange={handleViewChange}
            />
            <div className="flex-1" />
            {showSearch ? (
              <DataTableSearch
                label="Find a project"
                placeholder="Find a project"
                value={searchQuery}
                onChange={setSearchQuery}
              />
            ) : null}
          </div>

          {refreshFailed && !allRunsFailed ? (
            <FailedReads reads={runsQueries}>Could not refresh runs. These are the last ones read.</FailedReads>
          ) : null}

          {allRunsFailed ? (
            <div role="alert" className="border-t border-(--line-control) py-8">
              <p className="text-copy-15-strong text-primary">Runs could not be loaded</p>
              <p className="mt-1 text-copy-14 text-secondary">{extractErrorMessage(firstRunError)}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-4 h-10 rounded-lg text-copy-15-strong"
                onClick={() => {
                  for (const q of runsQueries) void q.refetch()
                }}
              >
                Try again
              </Button>
            </div>
          ) : (
            <div className="stack-table overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  {view === 'checks' ? (
                    <tr className="h-11 border-b border-(--line-control) text-copy-14 text-secondary">
                      <th scope="col" className="pr-4 font-normal">Project</th>
                      <th scope="col" className="w-[150px] pr-4 font-normal">Latest check</th>
                      <th scope="col" className="w-[180px] pr-4 font-normal">Status</th>
                      <th scope="col" className="w-[160px] pr-4 font-normal">Answers</th>
                      <th scope="col" className="w-[160px] pr-4 font-normal">Schedule</th>
                      <th scope="col" className="w-[100px] pr-4 font-normal">Next</th>
                      <th scope="col" className="w-11"><span className="sr-only">Expand</span></th>
                    </tr>
                  ) : view === 'scans' ? (
                    <tr className="h-11 border-b border-(--line-control) text-copy-14 text-secondary">
                      <th scope="col" className="pr-4 font-normal">Project</th>
                      <th scope="col" className="w-[150px] pr-4 font-normal">Latest scan</th>
                      <th scope="col" className="w-[150px] pr-4 font-normal">Pages read</th>
                      <th scope="col" className="w-[120px] pr-4 font-normal">Score</th>
                      <th scope="col" className="w-[160px] pr-4 font-normal">Schedule</th>
                      <th scope="col" className="w-[100px] pr-4 font-normal">Next</th>
                      <th scope="col" className="w-11"><span className="sr-only">Expand</span></th>
                    </tr>
                  ) : (
                    <tr className="h-11 border-b border-(--line-control) text-copy-14 text-secondary">
                      <th scope="col" className="pr-4 font-normal">Project</th>
                      <th scope="col" className="w-[150px] pr-4 font-normal">Last updated</th>
                      <th scope="col" className="w-[300px] pr-4 font-normal">Sources</th>
                      <th scope="col" className="w-[160px] pr-4 font-normal">Schedule</th>
                      <th scope="col" className="w-[100px] pr-4 font-normal">Next</th>
                      <th scope="col" className="w-11"><span className="sr-only">Expand</span></th>
                    </tr>
                  )}
                </thead>

                <tbody>
                  {rows.length === 0 ? (
                    <tr className="h-15 border-b border-(--line-row)">
                      <td colSpan={view === 'updates' ? 6 : 7} className="py-4 text-copy-14 text-secondary">
                        No matches
                      </td>
                    </tr>
                  ) : rows.map(row => {
                    const isOpen = expandedProjectIds.has(row.project.id)
                    if (view === 'checks') {
                      return (
                        <ChecksProjectRow
                          key={row.project.id}
                          project={row.project}
                          displayName={row.displayName}
                          runsUnread={row.runsUnread}
                          schedulesUnread={row.schedulesUnread}
                          checks={row.checks}
                          schedule={row.schedule}
                          setup={row.setup}
                          isOpen={isOpen}
                          canOperate={canRunChecks}
                          highlightedRunId={highlightedRunId}
                          cancellingKey={cancellingKey}
                          onToggle={() => toggleProjectRow(row.project.id)}
                          onStopRuns={handleStopRuns}
                          onRetryProject={openSingleCheckSheet}
                        />
                      )
                    }
                    if (view === 'scans') {
                      return (
                        <ScansProjectRow
                          key={row.project.id}
                          project={row.project}
                          displayName={row.displayName}
                          runsUnread={row.runsUnread}
                          schedulesUnread={row.schedulesUnread}
                          scans={row.scans}
                          schedule={row.schedule}
                          trend={row.trend}
                          progress={row.progress}
                          isOpen={isOpen}
                          canOperate={canOperate}
                          highlightedRunId={highlightedRunId}
                          cancellingKey={cancellingKey}
                          retryingScanProject={retryingScanProject}
                          onToggle={() => toggleProjectRow(row.project.id)}
                          onStopRuns={handleStopRuns}
                          onRetryScan={handleRetryScan}
                        />
                      )
                    }
                    return (
                      <UpdatesProjectRow
                        key={row.project.id}
                        project={row.project}
                        displayName={row.displayName}
                        runsUnread={row.runsUnread}
                        schedulesUnread={row.schedulesUnread}
                        integrations={row.integrations}
                        syncRuns={row.syncRuns}
                        schedules={row.schedules}
                        schedule={row.schedule}
                        isOpen={isOpen}
                        canOperate={canOperate}
                        highlightedRunId={highlightedRunId}
                        cancellingKey={cancellingKey}
                        onToggle={() => toggleProjectRow(row.project.id)}
                        onStopRuns={handleStopRuns}
                      />
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {canRunChecks ? (
        <RunCheckSheet
          open={sheetOpen}
          mode={sheetMode}
          singleProject={sheetProject}
          projects={projects}
          onOpenChange={setSheetOpen}
          onQueued={affectedProjects => {
            for (const name of affectedProjects) {
              invalidateProjectRuns(name)
            }
          }}
        />
      ) : null}
    </div>
  )
}

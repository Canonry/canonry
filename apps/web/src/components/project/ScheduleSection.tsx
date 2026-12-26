import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  isScheduleEnabled,
  refreshKinds,
  RunKinds,
  SchedulableRunKinds,
  siteAuditPageBudgetSchema,
  type RefreshKind,
  type SchedulableRunKind,
  type SchedulePreviewRequest,
} from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import {
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsByNameSchedulesOptions,
  getApiV1ProjectsByNameSchedulesQueryKey,
  getApiV1ProjectsQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { patchApiV1ProjectsByName } from '@canonry/canonry-api-client'

import {
  ApiError,
  heyClient,
  invokeWeb,
  isDashboardManagedRunKind,
  isEmbed,
  isPublicDemo,
  previewSchedule,
  removeSchedule,
  saveSchedule,
  triggerSiteAudit,
  type ApiProject,
  type ApiSchedule,
  type ProjectSettingsPatch,
} from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { cronRepeatLabel, formatSweepDay } from '../../lib/format-helpers.js'
import { formatTrackedRunKind } from '../../lib/run-labels.js'
import { PAGE_BUDGET_PRESETS } from '../../lib/site-audit-page-budget.js'
import { scanSiteChoices } from '../../lib/site-audit-sites.js'
import { trackRun } from '../../lib/run-tracker-store.js'
import { addToast } from '../../lib/toast-store.js'
import { useTriggerRun } from '../../queries/mutations.js'
import { Drawer } from '../layout/Drawer.js'
import { Field, Fields, Saves, SettingRow, SettingSection } from '../shared/SettingRows.js'
import { MANAGED_SCANS_COPY, MANAGED_SWEEPS_COPY } from './ManagedSweepStatus.js'
import { RunPreviewSummary, useRunPreview } from './RunAdmissionNotice.js'

export const SCHEDULE_COPY = { edit: 'Edit schedule', pause: 'Pause', resume: 'Resume', save: 'Save schedule' } as const

const OUTLINE_BTN_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

type RepeatChoice =
  | 'none'
  | '10m'
  | '30m'
  | '1h'
  | '6h'
  | 'daily'
  | 'twice-daily'
  | 'weekly'
  | 'biweekly'
  | 'every-few'
  | 'monthly'
  | 'custom'

const REPEAT_LABELS: Record<RepeatChoice, string> = {
  none: 'Not scheduled',
  '10m': 'Every 10 minutes',
  '30m': 'Every 30 minutes',
  '1h': 'Every hour',
  '6h': 'Every 6 hours',
  daily: 'Every day',
  'twice-daily': 'Twice a day',
  weekly: 'Every week',
  biweekly: 'Every 2 weeks',
  'every-few': 'Every few days',
  monthly: 'Every month',
  custom: 'Custom',
}

const WEEKDAYS = [
  { key: 'sun', label: 'Sunday' },
  { key: 'mon', label: 'Monday' },
  { key: 'tue', label: 'Tuesday' },
  { key: 'wed', label: 'Wednesday' },
  { key: 'thu', label: 'Thursday' },
  { key: 'fri', label: 'Friday' },
  { key: 'sat', label: 'Saturday' },
] as const

const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Athens',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const

const FREQUENT_KINDS = new Set<SchedulableRunKind>([
  SchedulableRunKinds['traffic-sync'],
  SchedulableRunKinds.doctor,
])

function rowTitleForKind(kind: SchedulableRunKind): string {
  switch (kind) {
    case SchedulableRunKinds['answer-visibility']: return 'AI checks'
    case SchedulableRunKinds['site-audit']: return 'Agent Readiness'
    case SchedulableRunKinds['data-refresh']: return 'Data updates'
    case SchedulableRunKinds['traffic-sync']: return 'Server logs'
    case SchedulableRunKinds['seo-sync']: return 'Search rankings'
    case SchedulableRunKinds['backlinks-sync']: return 'Backlinks'
    case SchedulableRunKinds.doctor: return 'Health check'
    default: return formatTrackedRunKind(kind as never)
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function todayInZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

interface ParsedScheduleState {
  repeat: RepeatChoice
  weekday: string
  everyDays: number
  monthDay: number
  startDate: string
  time: string
  customCron: string
  timezone: string
}

function parseScheduleState(schedule: ApiSchedule | null): ParsedScheduleState {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const fallbackTz = (COMMON_TIMEZONES as readonly string[]).includes(localTz) ? localTz : 'UTC'
  if (!schedule) {
    return {
      repeat: 'none',
      weekday: 'mon',
      everyDays: 3,
      monthDay: 1,
      startDate: todayInZone(fallbackTz),
      time: '06:00',
      customCron: '0 6 * * 1',
      timezone: fallbackTz,
    }
  }

  const tz = schedule.timezone || 'UTC'
  if (schedule.recurrence) {
    const isBiweekly = schedule.recurrence.everyDays === 14
    return {
      repeat: isBiweekly ? 'biweekly' : 'every-few',
      weekday: 'mon',
      everyDays: schedule.recurrence.everyDays,
      monthDay: 1,
      startDate: schedule.recurrence.startDate,
      time: schedule.recurrence.time,
      customCron: '',
      timezone: tz,
    }
  }

  const preset = schedule.preset ?? null
  const cron = schedule.cronExpr.trim()

  if (preset === 'twice-daily') {
    return { repeat: 'twice-daily', weekday: 'mon', everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: '06:00', customCron: '', timezone: tz }
  }
  const dailyMatch = preset?.match(/^daily(?:@(\d+))?$/)
  if (dailyMatch) {
    const hour = dailyMatch[1] ? Number(dailyMatch[1]) : 6
    return { repeat: 'daily', weekday: 'mon', everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: `${pad2(hour)}:00`, customCron: '', timezone: tz }
  }
  const weeklyMatch = preset?.match(/^weekly@(mon|tue|wed|thu|fri|sat|sun)(?:@(\d+))?$/)
  if (weeklyMatch) {
    const hour = weeklyMatch[2] ? Number(weeklyMatch[2]) : 6
    return { repeat: 'weekly', weekday: weeklyMatch[1]!, everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: `${pad2(hour)}:00`, customCron: '', timezone: tz }
  }

  if (cron === '*/10 * * * *') return { repeat: '10m', weekday: 'mon', everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: '06:00', customCron: cron, timezone: tz }
  if (cron === '*/30 * * * *') return { repeat: '30m', weekday: 'mon', everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: '06:00', customCron: cron, timezone: tz }
  if (cron === '0 * * * *') return { repeat: '1h', weekday: 'mon', everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: '06:00', customCron: cron, timezone: tz }
  if (cron === '0 */6 * * *') return { repeat: '6h', weekday: 'mon', everyDays: 3, monthDay: 1, startDate: todayInZone(tz), time: '06:00', customCron: cron, timezone: tz }

  const monthlyMatch = cron.match(/^0\s+(\d{1,2})\s+(\d{1,2})\s+\*\s+\*$/)
  if (monthlyMatch) {
    const hour = Math.min(23, Math.max(0, Number(monthlyMatch[1])))
    const day = Math.min(28, Math.max(1, Number(monthlyMatch[2])))
    return { repeat: 'monthly', weekday: 'mon', everyDays: 3, monthDay: day, startDate: todayInZone(tz), time: `${pad2(hour)}:00`, customCron: cron, timezone: tz }
  }

  return {
    repeat: 'custom',
    weekday: 'mon',
    everyDays: 3,
    monthDay: 1,
    startDate: todayInZone(tz),
    time: '06:00',
    customCron: cron || '0 6 * * 1',
    timezone: tz,
  }
}

function summarizeRepeat(schedule: ApiSchedule): string {
  const parsed = parseScheduleState(schedule)
  if (parsed.repeat === 'every-few') return `Every ${parsed.everyDays} days`
  if (parsed.repeat === 'custom') return cronRepeatLabel(schedule.cronExpr) ?? `Custom (${schedule.cronExpr})`
  return REPEAT_LABELS[parsed.repeat]
}

function buildTimingRequest(state: ParsedScheduleState): SchedulePreviewRequest | null {
  if (state.repeat === 'none') return null
  const tz = state.timezone.trim()
  if (!tz) return null
  const [hourRaw] = state.time.split(':')
  const hour = Number.isInteger(Number(hourRaw)) ? Math.min(23, Math.max(0, Number(hourRaw))) : 6

  switch (state.repeat) {
    case '10m': return { timezone: tz, cron: '*/10 * * * *' }
    case '30m': return { timezone: tz, cron: '*/30 * * * *' }
    case '1h': return { timezone: tz, cron: '0 * * * *' }
    case '6h': return { timezone: tz, cron: '0 */6 * * *' }
    case 'daily': return { timezone: tz, preset: `daily@${hour}` }
    case 'twice-daily': return { timezone: tz, preset: 'twice-daily' }
    case 'weekly': return { timezone: tz, preset: `weekly@${state.weekday}@${hour}` }
    case 'biweekly':
      if (!state.startDate || !state.time) return null
      return { timezone: tz, recurrence: { everyDays: 14, startDate: state.startDate, time: state.time } }
    case 'every-few':
      if (!Number.isInteger(state.everyDays) || state.everyDays < 1 || state.everyDays > 3650 || !state.startDate || !state.time) return null
      return { timezone: tz, recurrence: { everyDays: state.everyDays, startDate: state.startDate, time: state.time } }
    case 'monthly': {
      const dom = Math.min(28, Math.max(1, Math.round(state.monthDay || 1)))
      return { timezone: tz, cron: `0 ${hour} ${dom} * *` }
    }
    case 'custom':
      if (!state.customCron.trim()) return null
      return { timezone: tz, cron: state.customCron.trim() }
  }
}

function nextThreeDates(firstIso: string | null | undefined, state: ParsedScheduleState): string[] {
  if (!firstIso) return []
  const base = new Date(firstIso)
  if (Number.isNaN(base.getTime())) return []
  const stepDays = state.repeat === 'daily'
    ? 1
    : state.repeat === 'weekly'
      ? 7
      : state.repeat === 'biweekly'
        ? 14
        : state.repeat === 'every-few'
          ? state.everyDays
          : null

  const out: string[] = []
  for (let i = 0; i < 3; i += 1) {
    const next = new Date(base)
    if (state.repeat === 'monthly') next.setUTCMonth(next.getUTCMonth() + i)
    else if (stepDays !== null) next.setUTCDate(next.getUTCDate() + i * stepDays)
    else if (i > 0) break
    out.push(formatSweepDay(next.toISOString()))
  }
  return out
}

export interface ScheduleSectionProps {
  projectName: string
  project?: Pick<ApiProject, 'name' | 'configRevision' | 'canonicalDomain' | 'ownedDomains' | 'siteAuditMaxPages' | 'siteAuditDomains'>
  onUpdateProject?: (projectName: string, updates: ProjectSettingsPatch) => Promise<void>
  openRowId?: string | null
  onOpenRowChange?: (rowId: string | null) => void
}

export function ScheduleSection({
  projectName,
  project,
  onUpdateProject,
  openRowId,
  onOpenRowChange,
}: ScheduleSectionProps) {
  const { canWrite } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const fieldId = useId()

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const [trackedProject, setTrackedProject] = useState(projectName)
  if (trackedProject !== projectName) {
    setTrackedProject(projectName)
    setLocalOpen(null)
  }
  const currentOpen = openRowId !== undefined ? openRowId : localOpen
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const [addedRefreshKinds, setAddedRefreshKinds] = useState<RefreshKind[]>([])
  const [selectedExtraKind, setSelectedExtraKind] = useState<string>('')
  const [runAiDialogOpen, setRunAiDialogOpen] = useState(false)
  const [runningSiteAudit, setRunningSiteAudit] = useState(false)

  const setRowOpen = (rowId: string, nextOpen: boolean, restoreFocus = false) => {
    const next = nextOpen ? rowId : null
    if (!nextOpen && restoreFocus) {
      queueMicrotask(() => buttonRefs.current[rowId]?.focus())
    }
    if (openRowId === undefined) setLocalOpen(next)
    onOpenRowChange?.(next)
  }

  const schedulesQuery = useQuery({
    ...getApiV1ProjectsByNameSchedulesOptions({
      client: heyClient,
      path: { name: projectName },
    }),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    retry: false,
  })

  const schedules = schedulesQuery.data ?? []
  const savedRefreshKinds = useMemo(
    () => refreshKinds.filter(kind => schedules.some(s => s.kind === kind)),
    [schedules],
  )
  const visibleRefreshKinds = useMemo(
    () => [...new Set([...savedRefreshKinds, ...addedRefreshKinds])],
    [savedRefreshKinds, addedRefreshKinds],
  )
  const unscheduledRefreshKinds = useMemo(
    () => refreshKinds.filter(kind => !visibleRefreshKinds.includes(kind)),
    [visibleRefreshKinds],
  )

  const triggerRunMutation = useTriggerRun()
  const runPreviewQuery = useRunPreview(projectName, runAiDialogOpen && !embed && !demo)

  const orderedKinds: SchedulableRunKind[] = useMemo(() => [
    SchedulableRunKinds['answer-visibility'],
    SchedulableRunKinds['site-audit'],
    SchedulableRunKinds['data-refresh'],
    ...visibleRefreshKinds,
    SchedulableRunKinds['traffic-sync'],
    SchedulableRunKinds['seo-sync'],
    SchedulableRunKinds['backlinks-sync'],
    SchedulableRunKinds.doctor,
  ], [visibleRefreshKinds])

  async function handleRunSiteAuditNow() {
    if (!canWrite || embed || demo || runningSiteAudit) return
    setRunningSiteAudit(true)
    try {
      const res = await triggerSiteAudit(projectName, {
        ...(project?.siteAuditMaxPages ? { maxPages: project.siteAuditMaxPages } : {}),
        ...(project?.siteAuditDomains?.length ? { sites: project.siteAuditDomains } : {}),
      })
      trackRun({
        id: res.runId,
        projectId: projectName,
        kind: RunKinds['site-audit'],
        projectLabel: projectName,
        sourceAction: 'site-audit',
      })
      addToast({ title: 'Agent Readiness audit scan started', tone: 'neutral' })
    } catch (err) {
      addToast({ title: 'Could not start scan', detail: extractErrorMessage(err), tone: 'negative' })
    } finally {
      setRunningSiteAudit(false)
    }
  }

  return (
    <>
      <SettingSection id="scheduled-runs" title="What repeats">
        {schedulesQuery.isError ? (
          <div className="grid gap-3 py-4">
            <p role="alert" className="text-copy-14 text-negative">Canonry could not verify schedules.</p>
            <div>
              <button type="button" onClick={() => void schedulesQuery.refetch()} className={OUTLINE_BTN_CLASS}>
                Retry
              </button>
            </div>
          </div>
        ) : (
          orderedKinds.map(kind => {
            const rowId = `t-${kind}`
            const schedule = schedules.find(item => item.kind === kind) ?? null
            return (
              <ScheduleKindRow
                key={`${projectName}:${kind}`}
                rowId={rowId}
                projectName={projectName}
                kind={kind}
                schedule={schedule}
                schedulesLoading={schedulesQuery.isPending || schedulesQuery.isFetching}
                refetchSchedules={async () => {
                  const res = await schedulesQuery.refetch()
                  return res.data
                }}
                open={currentOpen === rowId}
                onToggle={(nextOpen, restoreFocus) => setRowOpen(rowId, nextOpen, restoreFocus)}
                buttonRef={el => { buttonRefs.current[rowId] = el }}
                project={project}
                onUpdateProject={onUpdateProject}
                onRunNow={
                  kind === SchedulableRunKinds['answer-visibility']
                    ? () => setRunAiDialogOpen(true)
                    : kind === SchedulableRunKinds['site-audit']
                      ? () => void handleRunSiteAuditNow()
                      : undefined
                }
                runningNow={kind === SchedulableRunKinds['site-audit'] ? runningSiteAudit : false}
                dataRefreshExtras={
                  kind === SchedulableRunKinds['data-refresh'] && unscheduledRefreshKinds.length > 0 && canWrite && !embed && !demo ? (
                    <Fields>
                      <Field label="Separate schedule for an integration" htmlFor={`${fieldId}-add-refresh-kind`}>
                        <select
                          id={`${fieldId}-add-refresh-kind`}
                          value={selectedExtraKind}
                          onChange={event => {
                            const val = event.target.value as RefreshKind | ''
                            if (!val) return
                            setAddedRefreshKinds(prev => [...new Set([...prev, val])])
                            setSelectedExtraKind('')
                            setRowOpen(`t-${val}`, true)
                          }}
                        >
                          <option value="">Add separate schedule…</option>
                          {unscheduledRefreshKinds.map(k => (
                            <option key={k} value={k}>{formatTrackedRunKind(k)}</option>
                          ))}
                        </select>
                      </Field>
                    </Fields>
                  ) : null
                }
              />
            )
          })
        )}
      </SettingSection>

      <Drawer
        title="Run AI check"
        subtitle={projectName}
        open={runAiDialogOpen}
        onClose={() => setRunAiDialogOpen(false)}
      >
        <div className="grid gap-5">
          <RunPreviewSummary
            preview={runPreviewQuery.data}
            pending={runPreviewQuery.isFetching}
            failed={runPreviewQuery.isError}
            onRetry={() => { void runPreviewQuery.refetch() }}
          />
          <Saves
            primaryLabel={triggerRunMutation.isPending ? 'Starting…' : 'Run check'}
            saving={triggerRunMutation.isPending}
            disabled={!runPreviewQuery.data?.canStart || !runPreviewQuery.data?.previewToken}
            onSave={asyncHandler(async () => {
              const token = runPreviewQuery.data?.previewToken
              if (!token) return
              await triggerRunMutation.mutateAsync({
                projectName,
                opts: { previewToken: token },
                sourceAction: 'project-run',
              })
              setRunAiDialogOpen(false)
            })}
            onCancel={() => setRunAiDialogOpen(false)}
          />
        </div>
      </Drawer>
    </>
  )
}

function ScheduleKindRow({
  rowId,
  projectName,
  kind,
  schedule,
  schedulesLoading,
  refetchSchedules,
  open,
  onToggle,
  buttonRef,
  project,
  onUpdateProject,
  onRunNow,
  runningNow,
  dataRefreshExtras,
}: {
  rowId: string
  projectName: string
  kind: SchedulableRunKind
  schedule: ApiSchedule | null
  schedulesLoading: boolean
  refetchSchedules: () => Promise<ApiSchedule[] | undefined>
  open: boolean
  onToggle: (nextOpen: boolean, restoreFocus?: boolean) => void
  buttonRef: (el: HTMLButtonElement | null) => void
  project?: ScheduleSectionProps['project']
  onUpdateProject?: ScheduleSectionProps['onUpdateProject']
  onRunNow?: () => void
  runningNow?: boolean
  dataRefreshExtras?: React.ReactNode
}) {
  const { canWrite } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const managed = isDashboardManagedRunKind(kind)
  const canManageSchedule = canWrite && !embed && !demo && !managed
  const queryClient = useQueryClient()
  const fieldId = useId()

  const schedulesQueryKey = getApiV1ProjectsByNameSchedulesQueryKey({
    client: heyClient,
    path: { name: projectName },
  })

  const [draft, setDraft] = useState<ParsedScheduleState>(() => parseScheduleState(schedule))
  const [editingVersion, setEditingVersion] = useState<string | null | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Site audit 'Pages to read' state when kind === 'site-audit'
  const isSiteAudit = kind === SchedulableRunKinds['site-audit']
  const storedPages = project?.siteAuditMaxPages ?? null
  const [pagesDraft, setPagesDraft] = useState<string>(storedPages === null ? 'full' : String(storedPages))
  useEffect(() => {
    if (!open) setPagesDraft(storedPages === null ? 'full' : String(storedPages))
  }, [storedPages, open])

  useEffect(() => {
    if (!open) {
      setDraft(parseScheduleState(schedule))
      setEditingVersion(undefined)
      setError(null)
    } else if (editingVersion === undefined) {
      setEditingVersion(schedule?.updatedAt ?? null)
    }
  }, [schedule, open, editingVersion])

  const timing = useMemo(() => buildTimingRequest(draft), [draft])
  const previewQuery = useQuery({
    queryKey: ['schedule-preview', projectName, kind, timing],
    queryFn: () => previewSchedule(projectName, timing!),
    enabled: canManageSchedule && open && timing !== null,
    retry: false,
    staleTime: 0,
  })

  const scheduleChangedElsewhere = open
    && editingVersion !== undefined
    && (schedule?.updatedAt ?? null) !== editingVersion

  const updateScheduleCache = (nextSchedule: ApiSchedule | null) => {
    queryClient.setQueryData<ApiSchedule[]>(schedulesQueryKey, currentSchedules => {
      const others = (currentSchedules ?? []).filter(item => item.kind !== kind)
      return nextSchedule ? [...others, nextSchedule] : others
    })
  }

  const enabledNow = schedule ? isScheduleEnabled(schedule) : false
  const summary = schedulesLoading
    ? { quiet: 'Loading…' }
    : !schedule
      ? { quiet: 'Not scheduled' }
      : enabledNow
        ? {
            value: summarizeRepeat(schedule),
            quiet: schedule.nextRunAt ? `Next ${formatSweepDay(schedule.nextRunAt)}` : undefined,
          }
        : { quiet: 'Paused' }

  const pagesValueNow = pagesDraft === 'full' ? null : Number(pagesDraft)
  const pagesChanged = isSiteAudit && project && onUpdateProject && pagesValueNow !== storedPages

  const allowFrequent = FREQUENT_KINDS.has(kind)
  const repeatOptions: RepeatChoice[] = [
    'none',
    ...(allowFrequent ? (['10m', '30m', '1h', '6h'] as const) : []),
    'daily',
    'twice-daily',
    'weekly',
    'biweekly',
    'every-few',
    'monthly',
    'custom',
  ]

  const timedChoices = new Set<RepeatChoice>(['daily', 'weekly', 'biweekly', 'every-few', 'monthly'])
  const showTimeField = timedChoices.has(draft.repeat)
  const showZoneField = draft.repeat !== 'none' && !['10m', '30m', '1h', '6h'].includes(draft.repeat)
  const isCustomTz = !(COMMON_TIMEZONES as readonly string[]).includes(draft.timezone)

  const datesPreview = previewQuery.data?.nextRunAt ? nextThreeDates(previewQuery.data.nextRunAt, draft) : []

  async function handleSave() {
    if (!canManageSchedule || saving) return
    setSaving(true)
    setError(null)
    try {
      let latestForSave: ApiSchedule | null = null
      const expectedForSave: string | null = editingVersion !== undefined ? editingVersion : (schedule?.updatedAt ?? null)

      if (draft.repeat !== 'none') {
        if (!timing || !previewQuery.data?.nextRunAt) {
          setError('Check the schedule timing before saving.')
          return
        }
        const latestList = await refetchSchedules()
        latestForSave = latestList?.find(item => item.kind === kind) ?? null
        if ((latestForSave?.updatedAt ?? null) !== expectedForSave) {
          setError('This schedule changed elsewhere. Reload the row and try again.')
          return
        }
      }

      if (isSiteAudit && pagesChanged && project) {
        const parsed = pagesValueNow === null ? null : siteAuditPageBudgetSchema.parse(pagesValueNow)
        const updated = await invokeWeb<ApiProject>(() =>
          patchApiV1ProjectsByName({
            client: heyClient,
            path: { name: project.name },
            body: {
              expectedConfigRevision: project.configRevision,
              siteAuditMaxPages: parsed,
            },
          }),
        )
        queryClient.setQueryData(
          getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: project.name } }),
          updated,
        )
        queryClient.setQueryData<ApiProject[]>(
          getApiV1ProjectsQueryKey({ client: heyClient }),
          items => items?.map(item => (item.name === updated.name ? updated : item)),
        )
      }

      if (draft.repeat === 'none') {
        if (schedule) {
          await removeSchedule(projectName, editingVersion ?? schedule.updatedAt, kind)
          updateScheduleCache(null)
          setEditingVersion(null)
        }
        onToggle(false, true)
        addToast({ title: 'Saved', detail: `${rowTitleForKind(kind)} schedule removed.`, tone: 'positive' })
        return
      }

      const result = await saveSchedule(projectName, {
        ...timing!,
        kind,
        enabled: latestForSave ? isScheduleEnabled(latestForSave) : true,
        providers: latestForSave?.providers ?? [],
        expectedUpdatedAt: expectedForSave,
      })
      updateScheduleCache(result)
      setEditingVersion(result.updatedAt)
      onToggle(false, true)
      addToast({ title: 'Saved', detail: `${rowTitleForKind(kind)} schedule updated.`, tone: 'positive' })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SCHEDULE_VERSION_CONFLICT') {
        await refetchSchedules()
        setError('This schedule changed elsewhere. Review the latest schedule and try again.')
      } else {
        setError(extractErrorMessage(err))
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleTogglePause() {
    if (!canManageSchedule || !schedule || saving) return
    setSaving(true)
    setError(null)
    try {
      const latestList = await refetchSchedules()
      const latest = latestList?.find(item => item.kind === kind) ?? null
      const expected = editingVersion !== undefined ? editingVersion : schedule.updatedAt
      if (!latest || latest.updatedAt !== expected) {
        setError('This schedule changed elsewhere. Review the latest version and try again.')
        return
      }
      const nextEnabled = !isScheduleEnabled(latest)
      const body: Parameters<typeof saveSchedule>[1] = {
        kind,
        timezone: latest.timezone,
        enabled: nextEnabled,
        providers: latest.providers,
        expectedUpdatedAt: latest.updatedAt,
      }
      if (latest.recurrence) body.recurrence = latest.recurrence
      else if (latest.preset) body.preset = latest.preset
      else body.cron = latest.cronExpr

      const updated = await saveSchedule(projectName, body)
      updateScheduleCache(updated)
      setEditingVersion(updated.updatedAt)
      addToast({
        title: nextEnabled ? 'Schedule turned on' : 'Schedule paused',
        tone: 'positive',
      })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SCHEDULE_VERSION_CONFLICT') {
        await refetchSchedules()
        setError('This schedule changed elsewhere. Review the latest schedule and try again.')
      } else {
        setError(extractErrorMessage(err))
      }
    } finally {
      setSaving(false)
    }
  }

  const siteChoices = scanSiteChoices(project)
  const siteCount = (siteChoices.main ? 1 : 0) + (project?.siteAuditDomains?.length ?? 0)
  const pageOptions = useMemo(() => {
    const base = [
      { value: 'full', label: 'The whole site' },
      ...PAGE_BUDGET_PRESETS.map(p => ({ value: String(p.value), label: p.value.toLocaleString('en-US') })),
    ]
    if (storedPages !== null && !base.some(opt => opt.value === String(storedPages))) {
      base.push({ value: String(storedPages), label: storedPages.toLocaleString('en-US') })
    }
    return base
  }, [storedPages])

  return (
    <SettingRow
      id={rowId}
      name={rowTitleForKind(kind)}
      value={summary.value}
      quiet={summary.quiet}
      open={open}
      onToggle={nextOpen => {
        if (nextOpen) {
          setDraft(parseScheduleState(schedule))
          setEditingVersion(schedule?.updatedAt ?? null)
          setError(null)
        }
        onToggle(nextOpen)
      }}
      buttonRef={buttonRef}
    >
      {managed ? (
        <p>{kind === SchedulableRunKinds['site-audit'] ? MANAGED_SCANS_COPY : MANAGED_SWEEPS_COPY}</p>
      ) : null}

      {kind === SchedulableRunKinds['data-refresh'] ? (
        <p>Refreshes connected integrations. New individual schedules take over their jobs while active.</p>
      ) : null}

      {scheduleChangedElsewhere && !saving ? (
        <p role="alert" className="text-copy-14 text-caution">
          This schedule changed elsewhere. Close and reopen to load the latest version.
        </p>
      ) : null}

      {canManageSchedule ? (
        <>
          <Fields>
            <Field label="Repeats" htmlFor={`${fieldId}-repeats`}>
              <select
                id={`${fieldId}-repeats`}
                disabled={saving}
                value={draft.repeat}
                onChange={event => {
                  const nextRepeat = event.target.value as RepeatChoice
                  setDraft(current => ({ ...current, repeat: nextRepeat }))
                  setError(null)
                }}
              >
                {repeatOptions.map(choice => (
                  <option key={choice} value={choice}>{REPEAT_LABELS[choice]}</option>
                ))}
              </select>
            </Field>
          </Fields>

          {draft.repeat !== 'none' && !['10m', '30m', '1h', '6h'].includes(draft.repeat) ? (
            <Fields>
              {draft.repeat === 'weekly' ? (
                <Field label="Day" third htmlFor={`${fieldId}-day`}>
                  <select
                    id={`${fieldId}-day`}
                    disabled={saving}
                    value={draft.weekday}
                    onChange={event => setDraft(current => ({ ...current, weekday: event.target.value }))}
                  >
                    {WEEKDAYS.map(d => (
                      <option key={d.key} value={d.key}>{d.label}</option>
                    ))}
                  </select>
                </Field>
              ) : null}

              {draft.repeat === 'every-few' ? (
                <Field label="Days between" third htmlFor={`${fieldId}-every-days`}>
                  <input
                    id={`${fieldId}-every-days`}
                    type="number"
                    min={1}
                    max={3650}
                    disabled={saving}
                    value={draft.everyDays}
                    onChange={event => setDraft(current => ({ ...current, everyDays: Number(event.target.value) }))}
                  />
                </Field>
              ) : null}

              {draft.repeat === 'monthly' ? (
                <Field label="Day of the month" third htmlFor={`${fieldId}-month-day`}>
                  <input
                    id={`${fieldId}-month-day`}
                    type="number"
                    min={1}
                    max={28}
                    disabled={saving}
                    value={draft.monthDay}
                    onChange={event => setDraft(current => ({ ...current, monthDay: Number(event.target.value) }))}
                  />
                </Field>
              ) : null}

              {draft.repeat === 'biweekly' || draft.repeat === 'every-few' ? (
                <Field label="Starts" third htmlFor={`${fieldId}-starts`}>
                  <input
                    id={`${fieldId}-starts`}
                    type="date"
                    disabled={saving}
                    value={draft.startDate}
                    onChange={event => setDraft(current => ({ ...current, startDate: event.target.value }))}
                  />
                </Field>
              ) : null}

              {draft.repeat === 'custom' ? (
                <Field label="Minute, hour, day, month, weekday" third htmlFor={`${fieldId}-cron`}>
                  <input
                    id={`${fieldId}-cron`}
                    type="text"
                    disabled={saving}
                    placeholder="0 6 * * 1"
                    value={draft.customCron}
                    onChange={event => setDraft(current => ({ ...current, customCron: event.target.value }))}
                  />
                </Field>
              ) : null}

              {showTimeField ? (
                <Field label="Time" third htmlFor={`${fieldId}-time`}>
                  <input
                    id={`${fieldId}-time`}
                    type="time"
                    disabled={saving}
                    value={draft.time}
                    onChange={event => setDraft(current => ({ ...current, time: event.target.value }))}
                  />
                </Field>
              ) : null}

              {showZoneField ? (
                <Field label="Time zone" third htmlFor={`${fieldId}-tz`}>
                  <select
                    id={`${fieldId}-tz`}
                    disabled={saving}
                    value={isCustomTz ? 'Other' : draft.timezone}
                    onChange={event => {
                      const val = event.target.value
                      if (val !== 'Other') setDraft(current => ({ ...current, timezone: val }))
                    }}
                  >
                    {COMMON_TIMEZONES.map(tz => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                    {isCustomTz ? <option value="Other">{draft.timezone}</option> : null}
                  </select>
                </Field>
              ) : null}
            </Fields>
          ) : null}

          {draft.repeat === 'twice-daily' ? (
            <p className="text-copy-14 text-secondary">At 6 in the morning and 6 in the evening</p>
          ) : draft.repeat === 'custom' ? (
            <p className="text-copy-14 text-secondary">A star means every. This one is Monday at 6 in the morning</p>
          ) : timedChoices.has(draft.repeat) && datesPreview.length > 0 ? (
            <p className="text-copy-14 text-secondary">
              Next {datesPreview.length === 3 ? `${datesPreview[0]}, ${datesPreview[1]} and ${datesPreview[2]}` : datesPreview.join(', ')}
            </p>
          ) : previewQuery.isError ? (
            <p role="alert" className="text-copy-14 text-negative">{extractErrorMessage(previewQuery.error)}</p>
          ) : null}

          {isSiteAudit && project && onUpdateProject ? (
            <Fields>
              <Field
                label="Pages to read"
                htmlFor={`${fieldId}-pages`}
                help={siteCount > 1 ? `Shared by ${siteCount} sites. Pick them under Project, Other sites you own` : undefined}
              >
                <select
                  id={`${fieldId}-pages`}
                  disabled={saving}
                  value={pagesDraft}
                  onChange={event => setPagesDraft(event.target.value)}
                >
                  {pageOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </Field>
            </Fields>
          ) : null}

          {dataRefreshExtras}

          <Saves
            saving={saving}
            disabled={
              scheduleChangedElsewhere
              || (draft.repeat !== 'none' && (!timing || previewQuery.isPending || previewQuery.isError))
            }
            onSave={() => void handleSave()}
            onCancel={() => onToggle(false, true)}
            status={error}
            statusTone="negative"
            extras={
              <>
                {onRunNow ? (
                  <button
                    type="button"
                    disabled={saving || runningNow}
                    onClick={onRunNow}
                    className={OUTLINE_BTN_CLASS}
                  >
                    {runningNow ? 'Starting…' : 'Run now'}
                  </button>
                ) : null}
                {schedule ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={asyncHandler(handleTogglePause)}
                    className={OUTLINE_BTN_CLASS}
                  >
                    {enabledNow ? 'Pause' : 'Turn on'}
                  </button>
                ) : null}
              </>
            }
          />
        </>
      ) : null}
    </SettingRow>
  )
}

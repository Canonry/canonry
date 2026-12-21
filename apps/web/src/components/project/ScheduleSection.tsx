import { useEffect, useId, useState } from 'react'
import { describeError, formatZonedTimestamp, refreshKinds, SchedulableRunKinds, type RefreshKind, type SchedulePreviewRequest } from '@canonry/canonry-contracts'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiV1ProjectsByNameSchedulesOptions, getApiV1ProjectsByNameSchedulesQueryKey } from '@canonry/canonry-api-client/react-query'

import { Button } from '../ui/button.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { useHashAnchorScroll } from '../../hooks/use-hash-anchor-scroll.js'
import { formatHour, buildPreset, parsePreset, scheduleLabel } from '../../lib/format-helpers.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { ApiError, heyClient, saveSchedule, previewSchedule, removeSchedule, isEmbed, isPublicDemo, isDashboardManagedRunKind, type ApiSchedule } from '../../api.js'
import { formatTrackedRunKind } from '../../lib/run-labels.js'
import { useAccount } from '../../contexts/account-context.js'
import { MANAGED_SCANS_COPY, MANAGED_SWEEPS_COPY } from './ManagedSweepStatus.js'

export const SCHEDULE_COPY = { edit: 'Edit schedule', pause: 'Pause', resume: 'Resume', save: 'Save schedule' } as const

// --- Schedule helpers ---
const FREQ_OPTIONS = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekly@mon', label: 'Every Monday' },
  { value: 'weekly@tue', label: 'Every Tuesday' },
  { value: 'weekly@wed', label: 'Every Wednesday' },
  { value: 'weekly@thu', label: 'Every Thursday' },
  { value: 'weekly@fri', label: 'Every Friday' },
  { value: 'weekly@sat', label: 'Every Saturday' },
  { value: 'weekly@sun', label: 'Every Sunday' },
  { value: 'twice-daily', label: 'Twice a day (6am & 6pm)' },
  { value: 'calendar', label: 'Every N days' },
  { value: 'custom', label: 'Custom cron expression' },
] as const

const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Vancouver',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Australia/Sydney',
] as const

type CalendarRecurrence = NonNullable<ApiSchedule['recurrence']>

function calendarRecurrenceLabel(recurrence: CalendarRecurrence, timezone: string): string {
  const tzShort = timezone === 'UTC' ? 'UTC' : (timezone.split('/').pop()?.replace(/_/g, ' ') ?? timezone)
  const date = new Date(`${recurrence.startDate}T00:00:00Z`)
  const startDate = Number.isNaN(date.getTime())
    ? recurrence.startDate
    : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date)
  const [hours, minutes] = recurrence.time.split(':').map(Number)
  const time = Number.isInteger(hours) && Number.isInteger(minutes)
    ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(1970, 0, 1, hours, minutes)))
    : recurrence.time
  return `Every ${recurrence.everyDays} days starting ${startDate} at ${time} · ${tzShort}`
}

function initialScheduleKind(requestedKind?: 'answer-visibility' | 'site-audit'): EditableScheduleKind {
  if (requestedKind === SchedulableRunKinds['site-audit']) return SchedulableRunKinds['site-audit']
  if (requestedKind === SchedulableRunKinds['answer-visibility']) return SchedulableRunKinds['answer-visibility']
  if (typeof window === 'undefined') return SchedulableRunKinds['answer-visibility']
  const requested = new URLSearchParams(window.location.search).get('scheduleKind')
  if (requested === SchedulableRunKinds['site-audit']) return SchedulableRunKinds['site-audit']
  return SchedulableRunKinds['answer-visibility']
}

export function ScheduleSection({
  projectName,
  initialKind,
}: {
  projectName: string
  initialKind?: 'answer-visibility' | 'site-audit'
}) {
  const [kind, setKind] = useState<EditableScheduleKind>(() => initialScheduleKind(initialKind))
  const id = useId()
  useEffect(() => {
    if (initialKind === undefined) return
    setKind(initialScheduleKind(initialKind))
  }, [initialKind])
  useHashAnchorScroll('scheduled-runs')
  return (
    <section id="scheduled-runs" className="page-section-divider scroll-mt-24">
      <div className="section-head section-head-inline">
        <h2>Scheduled runs</h2>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!isEmbed() && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-label-13-strong text-secondary" htmlFor={`${id}-kind`}>Scheduled job</label>
            <select id={`${id}-kind`} className="max-w-full rounded border border-strong bg-bg-elevated px-2 py-1.5 text-label-14 text-strong"
              value={kind} onChange={event => setKind(event.target.value as EditableScheduleKind)}>
              {editableKinds.map(value => <option key={value} value={value}>{scheduleKindLabel(value)}</option>)}
            </select>
          </div>
        )}
        <ScheduleEditor key={`${projectName}:${kind}`} projectName={projectName} kind={kind} />
      </div>
    </section>
  )
}

type EditableScheduleKind = 'answer-visibility' | 'site-audit' | 'data-refresh' | RefreshKind
const editableKinds = [SchedulableRunKinds['answer-visibility'], SchedulableRunKinds['site-audit'], SchedulableRunKinds['data-refresh'], ...refreshKinds] as const

function scheduleKindLabel(kind: EditableScheduleKind): string {
  return kind === SchedulableRunKinds['data-refresh'] ? 'Combined data refresh' : formatTrackedRunKind(kind)
}

/** Managed sweeps stay read-only for everyone; managed audit scans stay editable for administrators. */
export function isManagedScheduleReadOnly(managed: boolean, isSiteAudit: boolean, isAdmin: boolean): boolean {
  return managed && !(isSiteAudit && isAdmin)
}

function ScheduleEditor({ projectName, kind }: {
  projectName: string
  kind: EditableScheduleKind
}) {
  const id = useId()
  const { canWrite, isAdmin } = useAccount()
  const managed = isDashboardManagedRunKind(kind)
  const managedReadOnly = isManagedScheduleReadOnly(managed, kind === SchedulableRunKinds['site-audit'], isAdmin)
  const canManageSchedule = canWrite && !isEmbed() && !isPublicDemo() && !managedReadOnly
  const emptyMessage = kind === SchedulableRunKinds['answer-visibility']
    ? managedReadOnly ? MANAGED_SWEEPS_COPY : 'No schedule configured. Set one to automatically trigger AI Visibility checks.'
    : kind === SchedulableRunKinds['site-audit']
      ? managedReadOnly ? MANAGED_SCANS_COPY : 'No schedule configured. Set one to automatically re-run the Agent Readiness audit scan.'
      : 'No schedule configured.'
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [enableOnSave, setEnableOnSave] = useState(false)
  const [freq, setFreq] = useState('daily')
  const [hour, setHour] = useState(6)
  const [customCron, setCustomCron] = useState('')
  const [recurrenceEveryDays, setRecurrenceEveryDays] = useState(14)
  const [recurrenceStartDate, setRecurrenceStartDate] = useState('')
  const [recurrenceTime, setRecurrenceTime] = useState('00:00')
  const [timezone, setTimezone] = useState('UTC')
  const [tzOther, setTzOther] = useState(false)
  const [tzOtherValue, setTzOtherValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingVersion, setEditingVersion] = useState<string | null | undefined>(undefined)

  const schedulesQueryKey = getApiV1ProjectsByNameSchedulesQueryKey({
    client: heyClient,
    path: { name: projectName },
  })
  const schedulesQuery = useQuery({
    ...getApiV1ProjectsByNameSchedulesOptions({
      client: heyClient,
      path: { name: projectName },
    }),
    // The settings form can overwrite this server state, so an old cache entry
    // is never authoritative enough to unlock editing on mount or after the
    // operator returns from another tab or the CLI.
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    retry: false,
  })
  const scheduleLoading = schedulesQuery.isPending || schedulesQuery.isFetching
  const loadFailed = schedulesQuery.isError
  const schedule = schedulesQuery.data?.find(item => item.kind === kind) ?? null
  const scheduleChangedElsewhere = editing
    && editingVersion !== undefined
    && (schedule?.updatedAt ?? null) !== editingVersion

  const effectiveTimezone = tzOther ? tzOtherValue.trim() : timezone
  const timing: SchedulePreviewRequest = {
    timezone: effectiveTimezone,
    ...(freq === 'calendar'
      ? { recurrence: { everyDays: recurrenceEveryDays, startDate: recurrenceStartDate, time: recurrenceTime } }
      : freq === 'custom' ? { cron: customCron.trim() } : { preset: buildPreset(freq, hour) }),
  }
  const timingComplete = Boolean(effectiveTimezone)
    && (freq !== 'custom' || Boolean(customCron.trim()))
    && (freq !== 'calendar' || (Number.isInteger(recurrenceEveryDays) && recurrenceEveryDays >= 1 && recurrenceEveryDays <= 3650 && Boolean(recurrenceStartDate) && Boolean(recurrenceTime)))
  const preview = useQuery({
    queryKey: ['schedule-preview', projectName, kind, timing],
    queryFn: () => previewSchedule(projectName, timing),
    enabled: canManageSchedule && editing && timingComplete,
    retry: false,
    staleTime: 0,
  })
  const previewReady = timingComplete && preview.isSuccess && !preview.isFetching && Boolean(preview.data.nextRunAt)

  const updateScheduleCache = (nextSchedule: ApiSchedule | null) => {
    queryClient.setQueryData<ApiSchedule[]>(schedulesQueryKey, currentSchedules => {
      const otherSchedules = (currentSchedules ?? []).filter(item => item.kind !== kind)
      return nextSchedule ? [...otherSchedules, nextSchedule] : otherSchedules
    })
  }

  const loadScheduleIntoEditor = (nextSchedule: ApiSchedule | null) => {
    if (nextSchedule) {
      if (nextSchedule.recurrence) {
        setFreq('calendar')
        setRecurrenceEveryDays(nextSchedule.recurrence.everyDays)
        setRecurrenceStartDate(nextSchedule.recurrence.startDate)
        setRecurrenceTime(nextSchedule.recurrence.time)
      } else {
        const parsed = parsePreset(nextSchedule.preset ?? null, nextSchedule.cronExpr)
        setFreq(parsed.freq)
        setHour(parsed.hour)
        setCustomCron(parsed.customCron)
      }
      const isKnownTz = (COMMON_TIMEZONES as readonly string[]).includes(nextSchedule.timezone)
      setTimezone(isKnownTz ? nextSchedule.timezone : 'Other')
      setTzOther(!isKnownTz)
      setTzOtherValue(isKnownTz ? '' : nextSchedule.timezone)
    } else {
      setFreq('daily')
      setHour(6)
      setCustomCron('')
      setRecurrenceEveryDays(14)
      setRecurrenceStartDate('')
      setRecurrenceTime('00:00')
      const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const isKnownTz = (COMMON_TIMEZONES as readonly string[]).includes(localTimezone)
      setTimezone(isKnownTz ? localTimezone : 'Other')
      setTzOther(!isKnownTz)
      setTzOtherValue(isKnownTz ? '' : localTimezone)
    }
    setEditingVersion(nextSchedule?.updatedAt ?? null)
  }

  const startEditing = () => {
    if (!canManageSchedule) return
    loadScheduleIntoEditor(schedule)
    setEnableOnSave(false)
    setError(null)
    setEditing(true)
  }

  const loadLatestSchedule = () => {
    loadScheduleIntoEditor(schedule)
    setError(null)
  }

  const recoverFromConflict = async () => {
    const latest = await schedulesQuery.refetch()
    if (latest.isError) {
      setError('The schedule changed, but Canonry could not load the latest version. Retry the schedule check.')
    } else if (!editing) {
      setError('This schedule changed elsewhere. The latest version is now shown; review it and try again.')
    } else {
      setError(null)
    }
  }

  const handleMutationError = async (caught: unknown, fallback: string) => {
    if (caught instanceof ApiError && caught.code === 'SCHEDULE_VERSION_CONFLICT') {
      await recoverFromConflict()
      return
    }
    setError(caught instanceof Error ? caught.message : fallback)
  }

  const handleSave = async () => {
    if (!canManageSchedule) return
    if (scheduleChangedElsewhere || editingVersion === undefined || !previewReady) return
    setSaving(true)
    setError(null)
    try {
      // Revalidate immediately before the write as well as on focus. This
      // catches an external update made after this editor opened; the server
      // remains authoritative if a still-later write races this request.
      const latestResult = await schedulesQuery.refetch()
      if (latestResult.isError || latestResult.data === undefined) {
        setError('Canonry could not verify the latest schedule. Try again before saving.')
        return
      }
      const latestSchedule = latestResult.data.find(item => item.kind === kind) ?? null
      if ((latestSchedule?.updatedAt ?? null) !== editingVersion) return

      const body: Parameters<typeof saveSchedule>[1] = {
        ...timing,
        kind,
        enabled: enableOnSave || (latestSchedule?.enabled ?? true),
        providers: latestSchedule?.providers ?? [],
        expectedUpdatedAt: editingVersion,
      }
      const result = await saveSchedule(projectName, body)
      setEditing(false)
      setEditingVersion(undefined)
      updateScheduleCache(result)
      addToast({
        title: 'Schedule saved',
        detail: result.recurrence ? calendarRecurrenceLabel(result.recurrence, result.timezone) : scheduleLabel(result.preset ?? null, result.cronExpr, result.timezone),
        tone: 'positive',
        dedupeKey: `schedule:${projectName}:${kind}`,
        dedupeMode: 'replace',
      })
    } catch (e) {
      await handleMutationError(e, 'Failed to save schedule')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleEnabled = async () => {
    if (!canManageSchedule || !schedule) return
    if (!schedule.enabled) {
      loadScheduleIntoEditor(schedule)
      setEnableOnSave(true)
      setError(null)
      setEditing(true)
      return
    }
    const editingScheduleVersion = schedule.updatedAt
    setSaving(true)
    setError(null)
    try {
      const latestResult = await schedulesQuery.refetch()
      if (latestResult.isError || latestResult.data === undefined) {
        setError('Canonry could not verify the latest schedule. Try again before updating it.')
        return
      }
      const latestSchedule = latestResult.data.find(item => item.kind === kind) ?? null
      if (!latestSchedule || latestSchedule.updatedAt !== editingScheduleVersion) {
        setError('This schedule changed elsewhere. Review the latest version and try again.')
        return
      }
      const body: Parameters<typeof saveSchedule>[1] = {
        kind,
        timezone: latestSchedule.timezone,
        enabled: !latestSchedule.enabled,
        providers: latestSchedule.providers,
        expectedUpdatedAt: editingScheduleVersion,
      }
      if (latestSchedule.recurrence) body.recurrence = latestSchedule.recurrence
      else if (latestSchedule.preset) body.preset = latestSchedule.preset
      else body.cron = latestSchedule.cronExpr
      const nextSchedule = await saveSchedule(projectName, body)
      updateScheduleCache(nextSchedule)
      addToast({
        title: nextSchedule.enabled ? 'Schedule resumed' : 'Schedule paused',
        detail: nextSchedule.recurrence ? calendarRecurrenceLabel(nextSchedule.recurrence, nextSchedule.timezone) : scheduleLabel(nextSchedule.preset ?? null, nextSchedule.cronExpr, nextSchedule.timezone),
        tone: 'positive',
        dedupeKey: `schedule:toggle:${projectName}:${kind}`,
        dedupeMode: 'replace',
      })
    } catch (e) {
      await handleMutationError(e, 'Failed to update schedule')
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async () => {
    if (!canManageSchedule || !schedule) return
    const removingScheduleVersion = schedule.updatedAt
    setRemoving(true)
    setError(null)
    try {
      await removeSchedule(projectName, removingScheduleVersion, kind)
      updateScheduleCache(null)
      setEditing(false)
      setEditingVersion(undefined)
      addToast({
        title: 'Schedule removed',
        detail: `${scheduleKindLabel(kind)} · ${projectName}`,
        tone: 'positive',
        dedupeKey: `schedule:remove:${projectName}:${kind}`,
        dedupeMode: 'drop',
      })
    } catch (e) {
      await handleMutationError(e, 'Failed to remove schedule')
    } finally {
      setRemoving(false)
    }
  }

  const details = (
    <div className="min-w-0 basis-full">
      {kind !== SchedulableRunKinds['answer-visibility'] && !(kind === SchedulableRunKinds['site-audit'] && managedReadOnly) && <p className="supporting-copy mb-3">{kind === SchedulableRunKinds['site-audit']
        ? 'An active schedule re-runs the Agent Readiness audit scan for this project.'
        : kind === SchedulableRunKinds['data-refresh']
          ? 'Refreshes connected integrations. New individual schedules take over their jobs while active.'
          : kind === SchedulableRunKinds['gbp-sync'] || kind === SchedulableRunKinds['ads-sync']
            ? 'If both schedules existed before the upgrade, both times still run. A shared time runs once.'
            : 'An active schedule runs this job independently. Pausing or removing it lets the combined data refresh include it again.'}</p>}

      {scheduleLoading && <p className="supporting-copy">Loading…</p>}

      {error && !editing && <p className="mt-2 text-copy-14 text-negative" role="alert">{error}</p>}

      {!scheduleLoading && loadFailed && (
        <div>
          <p className="supporting-copy">Canonry could not verify this schedule.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => { void schedulesQuery.refetch() }}
          >
            Retry
          </Button>
        </div>
      )}

      {!scheduleLoading && !loadFailed && !editing && schedule === null && (
        <div>
          <p className="supporting-copy">{emptyMessage}</p>
        </div>
      )}

      {!scheduleLoading && !loadFailed && !editing && schedule !== null && (
        <div>
          <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
            <div className="space-y-1">
              {managedReadOnly && kind === SchedulableRunKinds['answer-visibility'] && <p className="text-copy-14 text-secondary">{MANAGED_SWEEPS_COPY}</p>}
              {managedReadOnly && kind === SchedulableRunKinds['site-audit'] && <p className="text-copy-14 text-secondary">{MANAGED_SCANS_COPY}</p>}
              <p className="text-copy-14-strong text-strong">{schedule.recurrence
                ? calendarRecurrenceLabel(schedule.recurrence, schedule.timezone)
                : scheduleLabel(schedule.preset ?? null, schedule.cronExpr, schedule.timezone)}</p>

              {!schedule.recurrence && <details className="text-copy-13 text-muted"><summary className="cursor-pointer">Schedule details</summary><p>Cron: <span className="font-mono">{schedule.cronExpr}</span></p></details>}
              {schedule.enabled && schedule.nextRunAt && (
                <p className="text-copy-13 text-muted">Next run: {formatZonedTimestamp(schedule.nextRunAt, schedule.timezone)}</p>
              )}
              {schedule.lastRunAt && (
                <p className="text-copy-13 text-muted">Last run: {new Date(schedule.lastRunAt).toLocaleString()}</p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <ToneBadge tone={schedule.enabled ? 'positive' : 'neutral'}>
                {schedule.enabled ? 'Active' : 'Paused'}
              </ToneBadge>
              {canManageSchedule && (
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={asyncHandler(handleToggleEnabled)}>
                  {schedule.enabled ? SCHEDULE_COPY.pause : SCHEDULE_COPY.resume}
                </Button>
              )}
              {canManageSchedule && (
                <Button type="button" variant="ghost" size="sm" disabled={removing} onClick={asyncHandler(handleRemove)}>
                  {removing ? 'Removing…' : 'Remove'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {canManageSchedule && editing && (
        <div className="space-y-3">
          {scheduleChangedElsewhere && !saving && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-caution bg-caution-soft px-3 py-2 text-label-14 text-caution" role="alert">
              <p>This schedule changed elsewhere. Load the latest version before saving.</p>
              <Button type="button" variant="outline" size="sm" onClick={loadLatestSchedule}>
                Load latest schedule
              </Button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-label-12-strong text-secondary">Frequency</label>
              <select
                className="w-full rounded border border-strong bg-bg-elevated px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none"
                aria-label="Frequency"
                value={freq}
                onChange={(e) => setFreq(e.target.value)}
              >
                {FREQ_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            {freq !== 'calendar' && (
              <div className="space-y-1.5">
                <label className="text-label-13-strong text-secondary" htmlFor={`${id}-hour`}>Time · {effectiveTimezone || 'choose timezone'}</label>
                <select
                  id={`${id}-hour`}
                  className="w-full rounded border border-strong bg-bg-elevated px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none disabled:opacity-40"
                  value={hour}
                  disabled={freq === 'twice-daily' || freq === 'custom'}
                  onChange={(e) => setHour(parseInt(e.target.value))}
                >
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={i}>{formatHour(i)}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {freq === 'custom' && (
            <div className="space-y-1.5">
              <label className="text-label-13-strong text-secondary" htmlFor={`${id}-cron`}>Cron expression</label>
              <input
                id={`${id}-cron`}
                className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14-mono text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                type="text"
                placeholder="0 9 * * 1-5"
                value={customCron}
                onChange={(e) => setCustomCron(e.target.value)}
              />
            </div>
          )}
          {freq === 'calendar' && (
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <label className="text-label-12-strong text-secondary">Repeat every</label>
                <input className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none" aria-label="Repeat every days" type="number" min="1" max="3650" value={recurrenceEveryDays} onChange={(e) => setRecurrenceEveryDays(Number(e.target.value))} />
                <p className="text-copy-13 text-muted">days</p>
              </div>
              <div className="space-y-1.5">
                <label className="text-label-12-strong text-secondary">Start date</label>
                <input className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none" aria-label="Start date" type="date" value={recurrenceStartDate} onChange={(e) => setRecurrenceStartDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label className="text-label-12-strong text-secondary">Time</label>
                <input className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none" aria-label="Recurrence time" type="time" value={recurrenceTime} onChange={(e) => setRecurrenceTime(e.target.value)} />
              </div>
            </div>
          )}
          <div className="space-y-1.5">
            <label className="text-label-12-strong text-secondary">Timezone</label>
            <select
              className="w-full rounded border border-strong bg-bg-elevated px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none"
              aria-label="Timezone"
              value={tzOther ? 'Other' : timezone}
              onChange={(e) => {
                if (e.target.value === 'Other') { setTzOther(true); setTimezone('Other') }
                else { setTzOther(false); setTimezone(e.target.value) }
              }}
            >
              {COMMON_TIMEZONES.map(tz => (
                <option key={tz} value={tz}>{tz}</option>
              ))}
              <option value="Other">Other (enter manually){'\u2026'}</option>
            </select>
            {tzOther && (
              <input
                className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                type="text"
                aria-label="Custom timezone"
                placeholder="e.g. America/New_York"
                value={tzOtherValue}
                onChange={(e) => setTzOtherValue(e.target.value)}
              />
            )}
          </div>
          {timingComplete && <div aria-live="polite" className="text-copy-14">
            {preview.isFetching || preview.isPending ? <p role="status" className="text-secondary">Checking next run…</p>
              : preview.isError ? <div><p role="alert" className="text-negative">{describeError(preview.error)}</p><Button type="button" variant="ghost" size="sm" onClick={() => { void preview.refetch() }}>Retry preview</Button></div>
              : <p className="text-heading">Next run: {preview.data.nextRunAt ? <time dateTime={preview.data.nextRunAt}>{formatZonedTimestamp(preview.data.nextRunAt, preview.data.timezone)}</time> : 'No future occurrence'}</p>}
          </div>}
          {error && <p className="text-negative-400 text-copy-14" role="alert">{error}</p>}
          <div className="flex gap-2 justify-end">
            <Button type="button" variant="outline" size="sm" onClick={() => { setEditing(false); setEditingVersion(undefined); setError(null) }}>Cancel</Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || schedulesQuery.isFetching || loadFailed || scheduleChangedElsewhere || !previewReady}
              onClick={asyncHandler(handleSave)}
            >
              {saving ? 'Saving…' : enableOnSave ? 'Enable schedule' : SCHEDULE_COPY.save}
            </Button>
          </div>
        </div>
      )}
    </div>
  )

  return (
    <>
      {canManageSchedule && !scheduleLoading && !loadFailed && !editing && (
        <Button type="button" variant="outline" size="sm" onClick={startEditing}>
          {schedule ? SCHEDULE_COPY.edit : '+ Set schedule'}
        </Button>
      )}
      {details}
    </>
  )
}

import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import {
  getApiV1ProjectsByNameSchedulesQueryKey,
  getApiV1StatusOptions,
  getApiV1StatusQueryKey,
} from '@canonry/canonry-api-client/react-query'
import {
  formatCalendarDay,
  IntegrationScheduleStates,
  IntegrationStates,
  isRefreshKind,
  SchedulableRunKinds,
  type IntegrationStatusRow,
} from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { AlertTriangle, ChevronDown } from 'lucide-react'

import { heyClient, isEmbed, isPublicDemo, saveSchedule } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useKeepInWindow } from '../../hooks/use-keep-in-window.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { sourceUpdates } from '../../lib/source-updates.js'
import { addToast } from '../../lib/toast-store.js'
import { cn } from '../../lib/utils.js'
import { assertCanWrite } from '../../lib/write-guard.js'

interface StoppedProjectEntry {
  project: string
  displayName: string
  labels: string[]
  lastUpdated: string | null
  /** Nothing is scheduled, so a daily update fixes it. Otherwise the fix is in the project's connections. */
  unscheduled: boolean
}

export interface StoppedUpdatesProps {
  /** Optional prefix rendered immediately before the warning line when stopped projects exist (e.g. a middot separator). */
  prefix?: ReactNode
  /** Optional project slug filter when scoping to a single project. */
  project?: string
  className?: string
}

/** The button or link that fixes one stopped project. */
const FIX_CLASS = 'inline-flex h-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-(--line-control) px-4 text-copy-14 font-medium text-primary whitespace-nowrap transition-colors hover:bg-(--picked) disabled:cursor-default disabled:opacity-50 pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'

function formatNameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function pickLatestUpdatedDate(rows: readonly IntegrationStatusRow[]): string | null {
  let latestInstant: string | null = null
  let latestInstantMs = Number.NEGATIVE_INFINITY
  for (const row of rows) {
    if (!row.lastSuccessAt) continue
    const ms = Date.parse(row.lastSuccessAt)
    if (Number.isFinite(ms) && ms > latestInstantMs) {
      latestInstantMs = ms
      latestInstant = row.lastSuccessAt
    }
  }
  if (latestInstant) return formatSweepDay(latestInstant)

  let latestDay: string | null = null
  for (const row of rows) {
    if (!row.dataThrough) continue
    if (!latestDay || row.dataThrough > latestDay) {
      latestDay = row.dataThrough
    }
  }
  return latestDay ? formatCalendarDay(latestDay) : null
}

/**
 * Single amber warning line in the Overview / Runs header naming the projects
 * with a source that stopped updating, and in its popover what fixes each one:
 * daily `data-refresh` updates where nothing is scheduled, and the project's
 * connections where updates are scheduled and still do not arrive. Updates
 * someone switched off need no fix, so the pages say those in gray.
 */
export function StoppedUpdates({ prefix, project: projectFilter, className }: StoppedUpdatesProps) {
  const disabledSurface = isEmbed() || isPublicDemo()
  const account = useAccount()
  const canEnable = account.canWrite && !disabledSurface
  const queryClient = useQueryClient()
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const popoverId = useId()
  const containerRef = useRef<HTMLSpanElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  useKeepInWindow(popoverRef, open)

  const statusQuery = useQuery({
    ...getApiV1StatusOptions({ client: heyClient }),
    enabled: !disabledSurface,
    retry: false,
  })

  const stoppedProjects = useMemo<StoppedProjectEntry[]>(() => {
    const projects = statusQuery.data?.projects ?? []
    const entries: StoppedProjectEntry[] = []
    for (const item of projects) {
      if (projectFilter && item.project !== projectFilter) continue
      const stopped = item.integrations.filter(row => sourceUpdates(row).state === 'stopped')
      if (stopped.length === 0) continue
      const labels = [...new Set(stopped.map(row => row.label || row.integration))]
      entries.push({
        project: item.project,
        displayName: item.displayName || item.project,
        labels,
        lastUpdated: pickLatestUpdatedDate(stopped),
        unscheduled: stopped.some(row => (
          row.schedule === IntegrationScheduleStates.none && row.state === IntegrationStates.stale && isRefreshKind(row.runKind)
        )),
      })
    }
    return entries
  }, [statusQuery.data, projectFilter])

  const turnOnMutation = useMutation({
    onMutate: () => {
      assertCanWrite(account)
    },
    meta: { skipGlobalErrorToast: true },
    mutationFn: (entry: StoppedProjectEntry) => {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      return saveSchedule(entry.project, {
        kind: SchedulableRunKinds['data-refresh'],
        preset: 'daily',
        timezone,
        enabled: true,
      })
    },
    onSuccess: (_saved, entry) => {
      addToast({
        title: `Daily updates turned on for ${entry.displayName}`,
        tone: 'positive',
      })
      if (stoppedProjects.length <= 1) setOpen(false)
      void queryClient.invalidateQueries({ queryKey: getApiV1StatusQueryKey({ client: heyClient }) })
      void queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: entry.project } }),
      })
    },
    onError: (error) => {
      addToast({
        title: extractErrorMessage(error),
        tone: 'negative',
      })
    },
  })

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (disabledSurface || !statusQuery.data || stoppedProjects.length === 0) {
    return null
  }

  const summaryText = stoppedProjects.length < 4
    ? `${formatNameList(stoppedProjects.map(entry => entry.displayName))} stopped updating`
    : `${stoppedProjects.length} projects stopped updating`

  const handleContainerBlur = (event: FocusEvent<HTMLSpanElement>) => {
    if (event.relatedTarget && !containerRef.current?.contains(event.relatedTarget as Node)) {
      setOpen(false)
    }
  }

  return (
    <>
      {prefix}
      <span
        ref={containerRef}
        onBlur={handleContainerBlur}
        className={cn('relative inline-flex items-center', className)}
      >
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={() => setOpen(current => !current)}
          className="inline-flex cursor-pointer items-start gap-1.5 rounded-lg text-left text-copy-14 text-caution transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
        >
          <AlertTriangle className="mt-[3px] size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere">{summaryText}</span>
          <ChevronDown
            className={cn(
              'mt-[3px] -ml-0.5 size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none',
              open && 'rotate-180',
            )}
            aria-hidden="true"
          />
        </button>

        {open && (
          <div
            ref={popoverRef}
            id={popoverId}
            role="region"
            aria-label="Stopped updates"
            className="absolute left-0 top-[calc(100%+0.75rem)] z-30 w-[min(37.5rem,calc(100vw-2rem))] rounded-xl border border-(--line-control) bg-bg p-2 shadow-(--ds-shadow-menu)"
          >
            {stoppedProjects.map((entry, index) => {
              const sourceSummary = formatNameList(entry.labels)
              const detailText = entry.lastUpdated
                ? `${sourceSummary}, last updated ${entry.lastUpdated}`
                : sourceSummary
              const isSaving = turnOnMutation.isPending && turnOnMutation.variables.project === entry.project
              const linkClass = 'grid min-w-0 gap-0.5 rounded-lg px-3 py-2.5 text-left whitespace-normal transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'

              return (
                <div
                  key={entry.project}
                  className={cn(
                    'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-1 pr-2',
                    index > 0 && 'mt-1 border-t border-(--line-control) pt-2',
                  )}
                >
                  {hasRouter ? (
                    <Link
                      to="/projects/$projectName/activity"
                      params={{ projectName: entry.project }}
                      className={linkClass}
                      onClick={() => setOpen(false)}
                    >
                      <span data-quote="" className="truncate text-copy-15 font-medium text-primary">
                        {entry.displayName}
                      </span>
                      <span className="text-copy-14 text-secondary">{detailText}</span>
                    </Link>
                  ) : (
                    <a
                      href={`/projects/${encodeURIComponent(entry.project)}/activity`}
                      className={linkClass}
                      onClick={() => setOpen(false)}
                    >
                      <span data-quote="" className="truncate text-copy-15 font-medium text-primary">
                        {entry.displayName}
                      </span>
                      <span className="text-copy-14 text-secondary">{detailText}</span>
                    </a>
                  )}

                  {!canEnable ? null : entry.unscheduled ? (
                    <button
                      type="button"
                      disabled={turnOnMutation.isPending}
                      onClick={() => turnOnMutation.mutate(entry)}
                      className={FIX_CLASS}
                    >
                      {isSaving ? 'Turning on…' : 'Turn on daily updates'}
                    </button>
                  ) : hasRouter ? (
                    <Link
                      to="/projects/$projectName/settings"
                      params={{ projectName: entry.project }}
                      hash="connections"
                      className={FIX_CLASS}
                      onClick={() => setOpen(false)}
                    >
                      Open connections
                    </Link>
                  ) : (
                    <a href={`/projects/${encodeURIComponent(entry.project)}/settings#connections`} className={FIX_CLASS}>
                      Open connections
                    </a>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </span>
    </>
  )
}

import { Fragment, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { asRecord, type AuditLogEntry } from '@canonry/canonry-contracts'
import type { ProjectHistorySummaryDto } from '@canonry/canonry-api-client'
import {
  getApiV1HistoryOptions,
  getApiV1ProjectsOptions,
  getApiV1ProjectsByNameHistoryOptions,
} from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../../api.js'
import { DataTableSearch, ShowMoreRows } from './DataTableControls.js'
import { PeriodMenu } from './PeriodMenu.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay, formatTimestamp } from '../../lib/format-helpers.js'
import { cn } from '../../lib/utils.js'

const PAGE_SIZE = 100
const INITIAL_VISIBLE_ROWS = 10
const AUTO_REFETCH_INTERVAL_MS = 60_000

export type HistoryWindow = '30d' | '90d' | '365d' | 'all'
export type HistoryActorClass = 'person' | 'automatic' | 'all'
export type HistoryAutomaticDay = ProjectHistorySummaryDto['automaticDays'][number]

export const HISTORY_WINDOW_PRESETS: readonly HistoryWindow[] = ['30d', '90d', '365d', 'all']

export function formatHistoryWindowPreset(window: HistoryWindow): string {
  switch (window) {
    case '30d': return 'Last 30 days'
    case '90d': return 'Last 90 days'
    case '365d': return 'Last year'
    case 'all': return 'Everything saved'
  }
}

export function sinceForHistoryWindow(window: HistoryWindow): string | undefined {
  if (window === 'all') return undefined
  const days = Number.parseInt(window, 10)
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
}

const ACTION_PLAIN_LABELS: Readonly<Record<string, string>> = {
  'api-key.created': 'Created an API key',
  'api-key.revoked': 'Revoked an API key',
  'note.created': 'Added a team note',
  'note.updated': 'Updated a team note',
  'note.deleted': 'Removed a team note',
  'project.created': 'Created the project',
  'project.updated': 'Updated project settings',
  'project.deleted': 'Deleted a project',
  'provider.updated': 'Changed an AI engine',
  'provider.configured': 'Changed an AI engine',
  'provider.disconnected': 'Disconnected an AI engine',
  'settings.provider.updated': 'Changed an AI engine',
  'settings.provider.disconnected': 'Disconnected an AI engine',
  'settings.providers.reloaded': 'Reloaded connections from config file',
  'notification.created': 'Added an alert',
  'notification.updated': 'Changed an alert',
  'notification.deleted': 'Removed an alert',
  'schedule.updated': 'Changed a schedule',
  'schedule.deleted': 'Removed a schedule',
  'gsc.sitemap.submitted': 'Sent the sitemap to Google',
  // A disconnect or another property put saved history away, or brought it back.
  'gsc.history-moved': 'Moved saved Search Console history',
  'bing.history-moved': 'Moved saved Bing history',
  'ga4.history-moved': 'Moved saved Google Analytics history',
  'run.started': 'Started an AI check',
  'run.triggered': 'Started an AI check',
  'sentiment.updated': 'Changed sentiment settings',
  'sentiment.settings.updated': 'Changed sentiment settings',
  'sentiment.job-admitted': 'Rated answers for sentiment',
  'traffic.cloudflare.queue-synced': 'Server logs read',
  'traffic.cloud-run.synced': 'Server logs read',
  'traffic.vercel.synced': 'Server logs read',
  'traffic.wordpress.synced': 'Server logs read',
  'traffic.source.connected': 'Connected server logs',
  'queries.added': 'Added tracked queries',
  'queries.updated': 'Updated tracked queries',
  'queries.deleted': 'Removed tracked queries',
  'competitors.added': 'Added tracked competitors',
  'competitors.updated': 'Updated tracked competitors',
  'competitors.deleted': 'Stopped tracking a competitor',
  'results.cleared': 'Cleared saved answers',
  'demo.seeded': 'Demo project created',
  'demo.site-health.snapshot': 'Agent Readiness results saved',
}

function clientLabel(entry: AuditLogEntry): string {
  const userAgent = entry.userAgent?.toLowerCase() ?? ''
  if (userAgent.includes('canonry-mcp') || entry.actor === 'agent' || entry.actor === 'mcp') return 'AI agent'
  if (userAgent.includes('canonry-cli') || entry.actor === 'cli') return 'Command line'
  if (userAgent.includes('mozilla/')) return 'Dashboard'
  if (entry.actor === 'sample-data') return 'Sample data'
  if (entry.actor === 'scheduler') return 'Scheduler'
  if (entry.actor === 'api' || entry.actor.startsWith('api-key:') || entry.actor.startsWith('user:')) return 'API'
  return entry.actor
}

function actionLabel(action: string): string {
  const mapped = ACTION_PLAIN_LABELS[action]
  if (mapped) return mapped
  const words = action
    .replace(/[._-]+/g, ' ')
    .replace(/\b(api|ga4|gbp|gtm|seo|gsc|mcp|cdp)\b/gi, word => word.toUpperCase())
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function automaticKindLabel(action: string): string {
  if (action.startsWith('notification.')) return 'Alerts sent'
  if (action.endsWith('.sync.requested') || action.endsWith('.sync-requested')) return 'Updates started'
  if (action === 'sentiment.job-admitted') return 'Answers rated'
  if (action === 'competitors.auto-aliases-updated') return 'Competitor names updated'
  if (action === 'queries.merged') return 'Queries merged'
  if (action === 'gtm.workspace-followed') return 'Tag Manager container followed'
  if (action.startsWith('demo.')) return 'Sample data added'
  return actionLabel(action)
}

/** What ran in a day, most often first. Actions with the same words are one entry, such as the logs of several sources. */
function automaticKindsText(kinds: HistoryAutomaticDay['kinds']): string {
  const counts = new Map<string, number>()
  for (const { action, count } of kinds) {
    const label = automaticKindLabel(action)
    counts.set(label, (counts.get(label) ?? 0) + count)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([label, count]) => `${label}, ${count.toLocaleString('en-US')}`).join('. ')
}

const DIFF_FIELD_LABELS: Readonly<Record<string, string>> = {
  displayName: 'Name',
  canonicalDomain: 'Website',
  ownedDomains: 'Other sites',
  ownedUrlPrefixes: 'Other pages',
  siteAuditDomains: 'Scanned sites',
  siteAuditMaxPages: 'Scan size',
  aliases: 'Other names',
  defaultLocation: 'Default place',
  negativeReviewMaxStars: 'Bad review threshold',
  occurredOn: 'Date',
  body: 'Note',
  clientVisible: 'Visible to client',
}

function formatDiffField(key: string): string {
  const mapped = DIFF_FIELD_LABELS[key]
  if (mapped) return mapped
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase()
}

function formatDiffValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return value.toLocaleString('en-US')
  if (typeof value === 'string') return value.length > 120 ? `${value.slice(0, 117)}…` : value
  if (Array.isArray(value)) {
    if (value.length === 0) return 'none'
    const joined = value
      .map(item => (typeof item === 'string' || typeof item === 'number' ? String(item) : JSON.stringify(item)))
      .join(', ')
    return joined.length > 120 ? `${joined.slice(0, 117)}…` : joined
  }
  const serialized = JSON.stringify(value)
  return serialized.length > 120 ? `${serialized.slice(0, 117)}…` : serialized
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  return JSON.stringify(a) === JSON.stringify(b)
}

function extractDiffLines(diff: unknown): { lines: string[]; overflowCount: number } {
  const record = asRecord(diff)
  if (!record) return { lines: [], overflowCount: 0 }

  const lines: string[] = []
  const beforeObj = asRecord(record.before)
  const afterObj = asRecord(record.after)

  if (beforeObj && afterObj) {
    const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)])
    for (const key of keys) {
      if (valuesEqual(beforeObj[key], afterObj[key])) continue
      lines.push(`${formatDiffField(key)}: ${formatDiffValue(beforeObj[key])} → ${formatDiffValue(afterObj[key])}`)
    }
  } else {
    for (const [key, value] of Object.entries(record)) {
      const nested = asRecord(value)
      if (nested && ('before' in nested || 'after' in nested)) {
        if (!valuesEqual(nested.before, nested.after)) {
          lines.push(`${formatDiffField(key)}: ${formatDiffValue(nested.before)} → ${formatDiffValue(nested.after)}`)
        }
      } else {
        lines.push(`${formatDiffField(key)}: ${formatDiffValue(value)}`)
      }
    }
  }

  return {
    lines: lines.slice(0, 12),
    overflowCount: Math.max(0, lines.length - 12),
  }
}

function formatDayOnly(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim())
  if (!match) return day
  const localNoon = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
  return Number.isNaN(localNoon.getTime()) ? day : formatSweepDay(localNoon.toISOString())
}

function emptyRangeCopy(window: HistoryWindow, actorClass?: HistoryActorClass): string {
  const prefix = actorClass === 'automatic' ? 'No automatic changes' : 'No changes'
  switch (window) {
    case '30d': return `${prefix} in the last 30 days`
    case '90d': return `${prefix} in the last 90 days`
    case '365d': return `${prefix} in the last year`
    case 'all': return `${prefix} saved`
  }
}

function searchableEntry(entry: AuditLogEntry, project?: string): string {
  return [
    actionLabel(entry.action),
    clientLabel(entry),
    project,
    entry.project,
    entry.action,
    entry.actor,
  ].filter(Boolean).join(' ').toLowerCase()
}

export interface AuditHistoryPanelProps {
  projectName?: string
  /** Optional origin filter forwarded to the history API (`person` | `automatic` | `all`). */
  actorClass?: HistoryActorClass
  /** Controlled period window when hosted inside a tabbed view. */
  window?: HistoryWindow
  onWindowChange?: (next: HistoryWindow) => void
  /** Show the built-in PeriodMenu (default true unless controlled without handler). */
  showPeriodControl?: boolean
  /** Optional total row count from `/history/summary` for progressive `"Show all N changes"` copy. */
  totalCount?: number
  /** Optional per-day automatic summary rows from `/history/summary`. */
  automaticDays?: readonly HistoryAutomaticDay[]
}

export function AuditHistoryPanel({
  projectName,
  actorClass,
  window: controlledWindow,
  onWindowChange,
  showPeriodControl,
  totalCount,
  automaticDays,
}: AuditHistoryPanelProps) {
  const [uncontrolledWindow, setUncontrolledWindow] = useState<HistoryWindow>('90d')
  const [fetchLimit, setFetchLimit] = useState(PAGE_SIZE)
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_ROWS)
  const [search, setSearch] = useState('')
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())

  const window = controlledWindow ?? uncontrolledWindow
  const handleWindowChange = (next: HistoryWindow) => {
    setVisibleLimit(INITIAL_VISIBLE_ROWS)
    setFetchLimit(PAGE_SIZE)
    if (onWindowChange) onWindowChange(next)
    else setUncontrolledWindow(next)
  }

  const displayPeriodControl = showPeriodControl ?? (controlledWindow === undefined || onWindowChange !== undefined)
  const since = useMemo(() => sinceForHistoryWindow(window), [window])

  const query = useMemo(() => ({
    limit: fetchLimit,
    offset: 0,
    since,
    ...(actorClass ? { actorClass } : {}),
  }), [actorClass, fetchLimit, since])

  const projectHistoryQuery = useQuery({
    ...getApiV1ProjectsByNameHistoryOptions({ client: heyClient, path: { name: projectName ?? '' }, query }),
    enabled: Boolean(projectName),
    refetchInterval: AUTO_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })
  const globalHistoryQuery = useQuery({
    ...getApiV1HistoryOptions({ client: heyClient, query }),
    enabled: !projectName,
    refetchInterval: AUTO_REFETCH_INTERVAL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })
  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: !projectName,
  })

  const historyQuery = projectName ? projectHistoryQuery : globalHistoryQuery
  const entries = historyQuery.data ?? []
  const projectLabels = useMemo(
    () => new Map((projectsQuery.data ?? []).map((project) => [project.id, project.displayName || project.name])),
    [projectsQuery.data],
  )

  const normalizedSearch = search.trim().toLowerCase()
  const useAutomaticDailySummary = actorClass === 'automatic' && Boolean(automaticDays && automaticDays.length > 0)

  const filteredAutoDays = useMemo(() => {
    if (!useAutomaticDailySummary || !automaticDays) return []
    if (!normalizedSearch) return automaticDays
    return automaticDays.filter(dayRow => {
      const dayLabel = formatDayOnly(dayRow.day).toLowerCase()
      const kindsText = dayRow.kinds.map(kind => automaticKindLabel(kind.action).toLowerCase()).join(' ')
      return dayLabel.includes(normalizedSearch) || dayRow.day.includes(normalizedSearch) || kindsText.includes(normalizedSearch)
    })
  }, [automaticDays, normalizedSearch, useAutomaticDailySummary])

  const visibleEntries = useMemo(
    () => normalizedSearch ? entries.filter((entry) => searchableEntry(entry, projectLabels.get(entry.projectId ?? '')).includes(normalizedSearch)) : entries,
    [entries, normalizedSearch, projectLabels],
  )

  const shownEntries = visibleEntries.slice(0, visibleLimit)
  const shownAutoDays = filteredAutoDays.slice(0, visibleLimit)

  function toggleRow(id: string) {
    setExpandedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const effectiveTotal = normalizedSearch
    ? visibleEntries.length
    : Math.max(visibleEntries.length, totalCount ?? visibleEntries.length)
  const hasServerMore = !normalizedSearch && entries.length >= fetchLimit && (totalCount === undefined || entries.length < totalCount)

  const showSearch = useAutomaticDailySummary
    ? (automaticDays?.length ?? 0) > 0 || normalizedSearch.length > 0
    : entries.length > 0 || normalizedSearch.length > 0

  return (
    <section className="mt-5" aria-label="Change history">
      {(showSearch || displayPeriodControl || useAutomaticDailySummary) ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3" role="group" aria-label="Change history controls">
          <div className="flex items-center gap-3">
            {useAutomaticDailySummary ? (
              <span className="text-copy-14 text-secondary">One row a day</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {showSearch ? (
              <DataTableSearch
                label="Find a change"
                value={search}
                onChange={value => {
                  setSearch(value)
                  setVisibleLimit(INITIAL_VISIBLE_ROWS)
                }}
                placeholder="Find a change"
              />
            ) : null}
            {displayPeriodControl ? (
              <PeriodMenu
                presets={HISTORY_WINDOW_PRESETS}
                value={window}
                onChange={handleWindowChange}
                formatPreset={formatHistoryWindowPreset}
                label="History period"
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {historyQuery.isLoading && !useAutomaticDailySummary ? (
        <p className="py-8 text-copy-14 text-secondary" role="status">
          Loading change history…
        </p>
      ) : historyQuery.isError && !useAutomaticDailySummary ? (
        <div role="alert" className="border-t border-(--line-control) py-8">
          <p className="text-copy-15-strong text-primary">Change history unavailable</p>
          <p className="mt-1 text-copy-14 text-secondary">{extractErrorMessage(historyQuery.error)}</p>
          <button
            type="button"
            disabled={historyQuery.isFetching}
            onClick={() => void historyQuery.refetch()}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:opacity-50"
          >
            Try again
          </button>
        </div>
      ) : useAutomaticDailySummary ? (
        filteredAutoDays.length === 0 ? (
          <div className="border-t border-(--line-control) py-10">
            <p className="text-copy-15-strong text-primary">
              {normalizedSearch ? 'No matches' : emptyRangeCopy(window, 'automatic')}
            </p>
            <p className="mt-1 text-copy-14 text-secondary">
              {normalizedSearch
                ? 'No automatic updates match your search.'
                : 'Scheduled checks, log syncs, and alerts show here.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto border-t border-(--line-control)">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                    <th scope="col" className="w-[220px] pr-4 font-medium">Day</th>
                    <th scope="col" className="pr-4 font-medium">What ran</th>
                    <th scope="col" className="w-[120px] text-right font-medium">Times</th>
                  </tr>
                </thead>
                <tbody>
                  {shownAutoDays.map(dayRow => {
                    const summary = automaticKindsText(dayRow.kinds)
                    return (
                      <tr key={dayRow.day} className="min-h-15 border-b border-(--line-row)">
                        <td className="py-4 pr-4 text-copy-14 tabular-nums text-secondary">
                          {formatDayOnly(dayRow.day)}
                        </td>
                        <td className="py-4 pr-4 text-copy-15 text-primary">
                          {summary}
                        </td>
                        <td className="py-4 text-right text-copy-14 tabular-nums text-secondary">
                          {dayRow.total.toLocaleString('en-US')}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <ShowMoreRows
              visibleCount={shownAutoDays.length}
              totalCount={filteredAutoDays.length}
              itemLabel="days"
              initialLimit={INITIAL_VISIBLE_ROWS}
              onShowMore={() => setVisibleLimit(current => Math.min(filteredAutoDays.length, current + PAGE_SIZE))}
              onShowFewer={() => setVisibleLimit(INITIAL_VISIBLE_ROWS)}
            />
          </>
        )
      ) : visibleEntries.length === 0 ? (
        <div className="border-t border-(--line-control) py-10">
          <p className="text-copy-15-strong text-primary">
            {normalizedSearch ? 'No matches' : emptyRangeCopy(window, actorClass)}
          </p>
          <p className="mt-1 max-w-[640px] text-copy-14 text-secondary">
            {normalizedSearch
              ? 'No changes match your search.'
              : actorClass === 'automatic'
                ? 'Scheduled checks, log syncs, and alerts show here.'
                : 'What people and agents change shows here, with who did it and when.'}
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto border-t border-(--line-control)">
            <table className="w-full border-collapse text-left wrap-anywhere max-md:block">
              <thead className="max-md:sr-only">
                <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                  <th scope="col" className="pr-4 font-medium">Change</th>
                  {!projectName ? <th scope="col" className="w-[220px] pr-4 font-medium">Project</th> : null}
                  <th scope="col" className="w-[170px] pr-4 font-medium">By</th>
                  <th scope="col" className="w-[190px] pr-4 font-medium">When</th>
                  <th scope="col" className="w-14"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {shownEntries.map(entry => {
                  const project = entry.projectId ? projectLabels.get(entry.projectId) ?? entry.project : null
                  const deleted = Boolean(entry.projectId) && !project && projectsQuery.isSuccess
                  const { lines: diffLines, overflowCount } = extractDiffLines(entry.diff)
                  const expandable = diffLines.length > 0
                  const isOpen = expandable && expandedIds.has(entry.id)
                  const columnCount = projectName ? 4 : 5

                  return (
                    <Fragment key={entry.id}>
                      <tr className="min-h-15 border-b border-(--line-row) max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-4 max-md:gap-y-1 max-md:py-3">
                        <td className="py-4 pr-4 text-copy-15-strong text-primary max-md:w-full max-md:py-0 max-md:pr-0">
                          {expandable ? (
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={() => toggleRow(entry.id)}
                              className="inline-flex items-center gap-2 rounded-sm text-left text-copy-15-strong text-primary transition-colors hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                            >
                              <span>{actionLabel(entry.action)}</span>
                            </button>
                          ) : (
                            <span>{actionLabel(entry.action)}</span>
                          )}
                        </td>
                        {!projectName ? (
                          <td className="py-4 pr-4 text-copy-14 text-secondary max-md:py-0 max-md:pr-0">
                            {entry.projectId
                              ? project ?? (deleted ? 'Deleted project' : 'Project unavailable')
                              : 'All projects'}
                          </td>
                        ) : null}
                        <td className="py-4 pr-4 text-copy-14 text-secondary max-md:py-0 max-md:pr-0">
                          {clientLabel(entry)}
                        </td>
                        <td className="py-4 pr-4 text-copy-14 tabular-nums text-secondary max-md:py-0 max-md:pr-0">
                          {formatTimestamp(entry.createdAt)}
                        </td>
                        <td className="py-4 text-right max-md:ml-auto max-md:py-0">
                          {expandable ? (
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-label={`${isOpen ? 'Hide' : 'Show'} details for ${actionLabel(entry.action)}`}
                              onClick={() => toggleRow(entry.id)}
                              className="inline-flex size-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
                        <tr data-opened="" className="border-b border-(--line-row) max-md:block">
                          <td colSpan={columnCount} className="pb-4 pt-1 max-md:block">
                            <ul className="grid gap-1 text-copy-14 text-secondary">
                              {diffLines.map((line, index) => (
                                <li key={index} className="flex min-h-8 items-center">
                                  {line}
                                </li>
                              ))}
                              {overflowCount > 0 ? (
                                <li className="text-copy-13 text-secondary">
                                  and {overflowCount.toLocaleString('en-US')} more
                                </li>
                              ) : null}
                            </ul>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>

          <ShowMoreRows
            visibleCount={shownEntries.length}
            totalCount={effectiveTotal}
            itemLabel="changes"
            initialLimit={INITIAL_VISIBLE_ROWS}
            hasMore={hasServerMore}
            onShowMore={() => {
              const nextLimit = visibleLimit + PAGE_SIZE
              setVisibleLimit(nextLimit)
              if (nextLimit > fetchLimit && entries.length >= fetchLimit) {
                setFetchLimit(current => Math.min(500, current + PAGE_SIZE))
              }
            }}
            onShowFewer={() => setVisibleLimit(INITIAL_VISIBLE_ROWS)}
          />
        </>
      )}
    </section>
  )
}

import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { useId, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameGaPagesOptions } from '@canonry/canonry-api-client/react-query'
import {
  formatDurationSeconds,
  formatGaOverviewValue,
  formatNumber,
  formatPercent,
  RatioUnits,
  GA_OVERVIEW_WINDOW_DAYS,
  GA_PAGE_LOW_TRAFFIC_THRESHOLD,
  type GaOverviewResponse,
  type GaOverviewWindow,
  type GaPageMetric,
} from '@canonry/canonry-contracts'
import { heyClient } from '../../api.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
import { DataTableSearch, MiddleTruncatedText, ShowMoreRows, urlSearchText } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { SortableHeader } from '../shared/SortableHeader.js'
import { TrendCard, type TrendCardFigure } from '../shared/TrendCard.js'
import type { ReportColumn } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'
import {
  activityDailyCountChange,
  ActivityErrorState,
  activityPageLabel,
  activityRelativeRatioChange,
  formatDateSpan,
} from './ActivityParts.js'

export type ActivityPagesMetric = 'views' | 'averageEngagementTimeSeconds' | 'pagesPerVisit'
export type ActivityPagesSortKey = 'views' | 'visitors' | 'time' | 'time-asc' | 'page'

const PAGES_SORT_KEYS: ReadonlySet<string> = new Set<ActivityPagesSortKey>([
  'views',
  'visitors',
  'time',
  'time-asc',
  'page',
])

export function parseActivityPagesSort(value: unknown): ActivityPagesSortKey {
  return typeof value === 'string' && PAGES_SORT_KEYS.has(value) ? (value as ActivityPagesSortKey) : 'views'
}

function isLowTrafficPage(row: GaPageMetric, threshold: number): boolean {
  return row.lowTraffic || row.sessions < threshold || row.averageEngagementSeconds === null
}

function sortGaPages(rows: readonly GaPageMetric[], sort: ActivityPagesSortKey, threshold: number): GaPageMetric[] {
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'page':
        return a.pagePath.localeCompare(b.pagePath)
      case 'visitors':
        return b.activeUsers - a.activeUsers || b.screenPageViews - a.screenPageViews || a.pagePath.localeCompare(b.pagePath)
      case 'time':
      case 'time-asc': {
        const aLow = isLowTrafficPage(a, threshold)
        const bLow = isLowTrafficPage(b, threshold)
        if (aLow !== bLow) return Number(aLow) - Number(bLow)
        if (aLow && bLow) {
          return b.screenPageViews - a.screenPageViews || a.pagePath.localeCompare(b.pagePath)
        }
        const aTime = a.averageEngagementSeconds ?? 0
        const bTime = b.averageEngagementSeconds ?? 0
        const diff = sort === 'time-asc' ? aTime - bTime : bTime - aTime
        return diff || b.screenPageViews - a.screenPageViews || a.pagePath.localeCompare(b.pagePath)
      }
      case 'views':
        return b.screenPageViews - a.screenPageViews || a.pagePath.localeCompare(b.pagePath)
    }
  })
}

const PAGE_COLUMNS: readonly ReportColumn<GaPageMetric>[] = [
  { key: 'page', label: 'Page', value: row => row.pagePath },
  { key: 'views', label: 'Views', value: row => row.screenPageViews },
  { key: 'visitors', label: 'Visitors', value: row => row.activeUsers },
  { key: 'time', label: 'Average time', value: row => row.averageEngagementSeconds, csv: row => row.averageEngagementSeconds === null ? '' : Math.round(row.averageEngagementSeconds) },
  { key: 'visits', label: 'Visits', more: true, value: row => row.sessions, render: row => row.sessions.toLocaleString('en-US') },
  { key: 'share', label: 'Share of views', more: true, value: row => row.viewShare, render: row => row.viewShare === null ? '' : formatPercent(row.viewShare, RatioUnits.fraction) },
]

const INITIAL_PAGE_ROWS = 10
const SHOW_MORE_PAGE_STEP = 100

/**
 * Activity > Pages report (`ACT-4` / `ACT-5`):
 * three site-wide numbers (`Page views`, `Average time`, `Pages per visit`)
 * above one daily chart, followed by the per-page table backed by `/ga/pages`.
 */
export function ActivityPagesReport({
  projectName,
  window,
  overview,
  overviewError = null,
  onRetryOverview,
  refreshing = false,
  pagesBy,
  onPagesByChange,
}: {
  projectName: string
  window: GaOverviewWindow
  overview: GaOverviewResponse | null
  /** Why the site-wide numbers did not load. The pages below have a read of their own. */
  overviewError?: string | null
  onRetryOverview: () => void
  refreshing?: boolean
  pagesBy?: unknown
  onPagesByChange?: (next: ActivityPagesSortKey) => void
}) {
  const headingId = useId()
  const [selectedMetric, setSelectedMetric] = useState<ActivityPagesMetric>('views')
  const [localSort, setLocalSort] = useState<ActivityPagesSortKey>(() => parseActivityPagesSort(pagesBy))
  const [searchQuery, setSearchQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_PAGE_ROWS)
  const moreButtonRef = useRef<HTMLButtonElement>(null)

  const activeSort = onPagesByChange ? parseActivityPagesSort(pagesBy) : localSort
  const setSort = (next: ActivityPagesSortKey) => {
    setLocalSort(next)
    setVisibleLimit(INITIAL_PAGE_ROWS)
    onPagesByChange?.(next)
  }

  const pagesQuery = useQuery({
    ...getApiV1ProjectsByNameGaPagesOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window },
    }),
    staleTime: TRAFFIC_STALE_MS,
    placeholderData: keepPreviousData,
  })

  const columns = useReportColumns('activity-pages', PAGE_COLUMNS)
  const picked = columns.shown.filter(column => column.more)

  const windowDays = GA_OVERVIEW_WINDOW_DAYS[window]
  const totals = overview?.totals
  const previousTotals = overview?.previousTotals
  const previousSpan = overview?.previous.startDate && overview.previous.endDate
    ? formatDateSpan(overview.previous.startDate, overview.previous.endDate)
    : `prior ${windowDays} days`
  const changeBasis = `from ${previousSpan}`

  const pagesData = pagesQuery.data
  const threshold = pagesData?.lowTrafficThreshold ?? GA_PAGE_LOW_TRAFFIC_THRESHOLD

  const filteredPages = useMemo(() => {
    const raw = pagesData?.pages ?? []
    const tokens = searchQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    const matching = tokens.length === 0
      ? raw
      : raw.filter(row => {
          const text = urlSearchText(activityPageLabel(row.pagePath)).toLocaleLowerCase()
          return tokens.every(token => text.includes(token))
        })
    return sortGaPages(matching, activeSort, threshold)
  }, [pagesData?.pages, searchQuery, activeSort, threshold])

  if (overview && totals?.views === 0) {
    return (
      <EmptyState title="No page views in these days">Google Analytics recorded no visits to this site</EmptyState>
    )
  }

  const currentViews = totals?.views ?? null
  const previousViews = previousTotals?.views ?? null
  const currentTime = totals?.averageEngagementTimeSeconds ?? null
  const previousTime = previousTotals?.averageEngagementTimeSeconds ?? null
  const currentPagesPerVisit = totals && totals.views !== null && totals.sessions !== null && totals.sessions > 0
    ? totals.views / totals.sessions
    : null
  const previousPagesPerVisit = previousTotals && previousTotals.views !== null && previousTotals.sessions !== null && previousTotals.sessions > 0
    ? previousTotals.views / previousTotals.sessions
    : null

  const days = overview?.days ?? []
  const hasPreviousData = Boolean(
    previousTotals && (
      previousTotals.views !== null
      || previousTotals.sessions !== null
      || previousTotals.averageEngagementTimeSeconds !== null
    ),
  )

  const figures: TrendCardFigure[] = [
    {
      key: 'views',
      label: 'Page views',
      value: currentViews === null ? 'Not recorded' : formatGaOverviewValue('views', currentViews, { compact: true }),
      exactValue: currentViews === null ? undefined : formatGaOverviewValue('views', currentViews),
      soft: currentViews === null,
      interactive: true,
      change: activityDailyCountChange(currentViews, previousViews, changeBasis),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.views,
        previous: day.previousValues.views,
      })),
      formatValue: value => formatNumber(value),
      formatExact: value => Math.round(value).toLocaleString('en-US'),
      allowDecimals: false,
    },
    {
      key: 'averageEngagementTimeSeconds',
      label: 'Average time',
      help: 'Average engagement time per active user, as Google Analytics counts it: how long pages were open and in view',
      value: currentTime === null ? 'Not recorded' : formatDurationSeconds(currentTime),
      soft: currentTime === null,
      interactive: true,
      change: activityRelativeRatioChange(
        currentTime,
        previousTime,
        previousTotals?.activeUsers ?? null,
        changeBasis,
        formatDurationSeconds,
      ),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.sessions === 0 ? 0 : day.values.averageEngagementTimeSeconds,
        previous: day.previousValues.sessions === 0 ? 0 : day.previousValues.averageEngagementTimeSeconds,
      })),
      formatValue: value => formatDurationSeconds(value),
      formatExact: value => formatDurationSeconds(value),
      allowDecimals: false,
    },
    {
      key: 'pagesPerVisit',
      label: 'Pages per visit',
      help: 'Views per session, as Google Analytics counts it',
      value: currentPagesPerVisit === null ? 'Not recorded' : currentPagesPerVisit.toFixed(1),
      soft: currentPagesPerVisit === null,
      interactive: true,
      change: activityRelativeRatioChange(
        currentPagesPerVisit,
        previousPagesPerVisit,
        previousTotals?.sessions ?? null,
        changeBasis,
        value => value.toFixed(1),
      ),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.sessions === 0
          ? 0
          : day.values.views !== null && day.values.sessions !== null && day.values.sessions > 0
            ? day.values.views / day.values.sessions
            : null,
        previous: day.previousValues.sessions === 0
          ? 0
          : day.previousValues.views !== null && day.previousValues.sessions !== null && day.previousValues.sessions > 0
            ? day.previousValues.views / day.previousValues.sessions
            : null,
      })),
      formatValue: value => value.toFixed(1),
      formatExact: value => value.toFixed(1),
      allowDecimals: true,
    },
  ]

  const visibleRows = filteredPages.slice(0, visibleLimit)
  const showSearch = (pagesData?.pages.length ?? 0) > INITIAL_PAGE_ROWS || searchQuery.trim().length > 0

  const toggleTimeSort = () => setSort(activeSort === 'time' ? 'time-asc' : 'time')

  const pagesNoteParts: string[] = []
  if (pagesData?.rowsCapped && pagesData.reportRowCount !== null) {
    pagesNoteParts.push(
      `The ${pagesData.pages.length.toLocaleString('en-US')} most viewed of ${pagesData.reportRowCount.toLocaleString('en-US')}`,
    )
  }
  if (pagesData?.subjectToThresholding) {
    pagesNoteParts.push('Google Analytics withheld small counts.')
  }
  const pagesNote = pagesNoteParts.length > 0 ? pagesNoteParts.join(' · ') : undefined

  return (
    <div>
      {overview === null && overviewError ? (
        <ActivityErrorState title="Could not load the page totals" message={overviewError} onRetry={onRetryOverview} />
      ) : (
        <TrendCard
          name="Site page activity"
          variant="v8"
          frame="none"
          mode="single"
          showChartData={false}
          groups={[{ key: 'pages', figures }]}
          selected={[selectedMetric]}
          onSelect={key => {
            if (key === 'views' || key === 'averageEngagementTimeSeconds' || key === 'pagesPerVisit') {
              setSelectedMetric(key)
            }
          }}
          aside={hasPreviousData ? `Compared with the ${windowDays} days before` : undefined}
          currentLabel="This period"
          previous={{ label: `${windowDays} days before`, available: true }}
          emptyChartMessage="No daily page readings yet."
          refreshing={refreshing}
        />
      )}

      <section aria-labelledby={headingId} className="mt-16">
        <div className="mb-3 flex min-h-10 flex-wrap items-center justify-between gap-4">
          <h2 id={headingId} className="text-heading-18 text-primary">Pages</h2>
          {showSearch ? (
            <DataTableSearch
              label="Find a page"
              placeholder="Find a page"
              value={searchQuery}
              onChange={value => {
                setSearchQuery(value)
                setVisibleLimit(INITIAL_PAGE_ROWS)
              }}
            />
          ) : null}
          <div className={`flex flex-wrap items-center gap-3 ${showSearch ? '' : 'ml-auto'}`}>
            <ColumnsMenu columns={columns} />
            <ExportRows project={projectName} name="pages" columns={PAGE_COLUMNS} rows={filteredPages} />
          </div>
        </div>

        {pagesQuery.isPending ? (
          <p role="status" className="py-6 text-copy-14 text-secondary">Loading pages…</p>
        ) : pagesQuery.isError ? (
          <ActivityErrorState
            title="Could not load pages"
            message={extractErrorMessage(pagesQuery.error)}
            onRetry={() => { void pagesQuery.refetch() }}
          />
        ) : !pagesData || pagesData.syncedAt === null ? (
          <p className="border-t border-(--line-row) py-6 text-copy-14 text-secondary">
            Each page’s views and time come with the next Google Analytics update.
          </p>
        ) : filteredPages.length === 0 ? (
          <p className="border-t border-(--line-row) py-6 text-copy-14 text-secondary">
            {searchQuery.trim() ? 'No matches' : 'No pages recorded in this period.'}
          </p>
        ) : (
          <>
            <div className={`overflow-x-auto transition-opacity ${pagesQuery.isPlaceholderData ? 'opacity-60' : ''}`}>
              <table className="w-full table-fixed border-collapse" aria-labelledby={headingId}>
                <colgroup>
                  <col />
                  <col className="w-[140px]" />
                  <col className="w-[140px]" />
                  <col className="w-[160px]" />
                  {picked.map(column => <col key={column.key} className="w-[140px]" />)}
                </colgroup>
                <thead>
                  <tr>
                    <SortableHeader
                      label="Page"
                      dir={activeSort === 'page' ? 'asc' : null}
                      onClick={() => setSort('page')}
                      title="Sort by page, A to Z"
                    />
                    <SortableHeader
                      label="Views"
                      dir={activeSort === 'views' ? 'desc' : null}
                      onClick={() => setSort('views')}
                      align="right"
                      title="Sort by views"
                    />
                    <SortableHeader
                      label="Visitors"
                      dir={activeSort === 'visitors' ? 'desc' : null}
                      onClick={() => setSort('visitors')}
                      align="right"
                      title="Sort by visitors"
                    />
                    <SortableHeader
                      label="Average time"
                      dir={activeSort === 'time-asc' ? 'asc' : activeSort === 'time' ? 'desc' : null}
                      onClick={toggleTimeSort}
                      align="right"
                      title={activeSort === 'time' ? 'Sort by time, shortest first' : 'Sort by time, longest first'}
                    />
                    {picked.map(column => <th key={column.key} scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">{column.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map(row => {
                    const label = activityPageLabel(row.pagePath)
                    const lowTraffic = isLowTrafficPage(row, threshold)
                    return (
                      <tr key={row.pagePath} className="border-b border-(--line-row)">
                        <td className="h-15 pr-4 text-copy-15 font-medium text-primary">
                          <MiddleTruncatedText value={label} title={row.pagePath} className="block truncate" />
                        </td>
                        <td className="h-15 pl-4 text-right text-copy-15 tabular-nums text-primary">
                          {row.screenPageViews.toLocaleString('en-US')}
                        </td>
                        <td className="h-15 pl-4 text-right text-copy-15 tabular-nums text-secondary">
                          {row.activeUsers.toLocaleString('en-US')}
                        </td>
                        <td className="h-15 pl-4 text-right text-copy-15 tabular-nums text-primary">
                          {lowTraffic ? (
                            <span
                              className="text-copy-14 text-secondary"
                              title={`Fewer than ${threshold} visitors, too few to say`}
                            >
                              Too few visitors
                            </span>
                          ) : (
                            formatDurationSeconds(row.averageEngagementSeconds!)
                          )}
                        </td>
                        {picked.map(column => (
                          <td key={column.key} className="h-15 pl-4 text-right text-copy-15 tabular-nums text-secondary">{column.render?.(row)}</td>
                        ))}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <ShowMoreRows
              visibleCount={visibleRows.length}
              totalCount={filteredPages.length}
              itemLabel="pages"
              initialLimit={INITIAL_PAGE_ROWS}
              step={SHOW_MORE_PAGE_STEP}
              note={pagesNote}
              buttonRef={moreButtonRef}
              onShowMore={() => setVisibleLimit(current => Math.min(filteredPages.length, current + SHOW_MORE_PAGE_STEP))}
              onShowFewer={() => {
                setVisibleLimit(INITIAL_PAGE_ROWS)
                queueMicrotask(() => moreButtonRef.current?.focus())
              }}
            />
          </>
        )}
      </section>
    </div>
  )
}

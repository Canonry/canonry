/**
 * Daily server-side machine activity and daily or monthly AI arrivals from
 * independent server and GA4 counts.
 *
 * Rendered as a sibling of the GA4 panel rather than inside it: that panel
 * early-returns a connect prompt when no property is bound. Server history
 * needs no GA4, and GA4 arrivals remain available without a server source.
 *
 * "Pages crawled" reads `crawlerContentHits`, not `crawlerHits`. The latter
 * counts robots.txt and sitemap re-fetches, which are not pages an engine read.
 */
import { useMemo, useState, type Key, type ReactNode } from 'react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  Legend,
  RechartsTooltip,
  ResponsiveContainer,
  XAxis,
  YAxis,
  CHART_AXIS_TICK,
  CHART_AXIS_STROKE,
  CHART_GRID_STROKE,
  CHART_TOOLTIP_STYLE,
  ReferenceArea,
  ReferenceLine,
  CHART_SERIES_COLORS,
  formatChartDateLabel,
  formatChartDateTick,
} from '../shared/ChartPrimitives.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { MetricsWindowPicker } from '../shared/MetricsWindowPicker.js'
import { Button } from '../ui/button.js'
import { KpiRow } from './ActivityParts.js'
import { useServerTrafficEvents, useServerTrafficSources } from '../../queries/server-traffic.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
// The canonical compact formatter, from contracts. A local copy with a different
// threshold made the same magnitude read "5,000" in one tile and "5.0K" in the
// next. ActivitySection and TrafficPage still carry their own `formatCompact`
// with identical behaviour; folding those into this import is a separate change.
import { formatAxisNumber, formatNumber, formatPercent, RatioUnits } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameGaAiReferralDailyOptions, getApiV1ProjectsByNameGaStatusOptions } from '@canonry/canonry-api-client/react-query'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { heyClient } from '../../api.js'
import type { GA4AiReferralDailyDto } from '../../api.js'

const CRAWLER_COLOR = CHART_SERIES_COLORS[0]
const FETCH_COLOR = CHART_SERIES_COLORS[1]
const VISIT_COLOR = CHART_SERIES_COLORS[2]
const GA4_COLOR = CHART_SERIES_COLORS[3]
// The measurement-change marker colour the visibility trend uses for setup changes.
const COUNT_CHANGE_COLOR = CHART_SERIES_COLORS[4]

// The shared segmented control is not window-specific; it takes any token
// list. Hand-rolling it again is how the control drifted between tabs before.
const VISIT_SOURCES = ['both', 'server', 'ga4'] as const
type VisitSource = (typeof VISIT_SOURCES)[number]

// Months read the long view (the last year and its trend); days keep the
// selected window.
const VISIT_GRAINS = ['days', 'months'] as const
type VisitGrain = (typeof VISIT_GRAINS)[number]
const MONTHS_SHOWN = 12

const AI_VISITS_HISTORY_COPY = {
  serverLoading: 'Loading monthly server visits…',
  gaLoading: 'Loading monthly GA4 visits…',
  gaStatusLoading: 'Checking the GA4 connection…',
  serverError: 'Could not load monthly server visits.',
  gaError: 'Could not load monthly GA4 visits.',
  gaStatusError: 'Could not check the GA4 connection.',
  retryServer: 'Retry monthly server visits',
  retryGa: 'Retry monthly GA4 visits',
  retryGaStatus: 'Retry GA4 connection check',
  connectGa: 'Connect Google Analytics 4 to see monthly visits.',
  emptyMonths: 'No monthly visits recorded yet.',
} as const

const monthDate = (month: string) => new Date(`${month}-01T00:00:00.000Z`)
const formatMonthTick = (month: string) => monthDate(month).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
const formatMonthLabel = (month: unknown) =>
  monthDate(String(month)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7))

/**
 * Every numeric field is optional on the wire even though the schema requires
 * it. A deploy can put a newer client in front of an older API for minutes, and
 * this panel crashed exactly that way: the running API had no
 * `crawlerContentHits` on the series and `.toLocaleString()` on undefined took
 * the whole page down. A chart missing a series is a degraded chart; a chart
 * that throws is a blank page.
 */
interface Point {
  bucket: string
  measured?: boolean
  crawlerContentHits?: number
  aiUserFetchHits?: number
  aiReferralLandedHits?: number
}

const LEGEND_STYLE = { fontSize: 12, paddingTop: 6 } as const

/**
 * A fixed gutter for compact y labels. A negative left margin once pulled the
 * plot to the card edge and cut "4,000" down to "000".
 */
const CHART_MARGIN = { top: 4, right: 8, left: 0, bottom: 0 } as const
const Y_AXIS_WIDTH = 44

/** Server visits counted by the older rule are drawn faded: they can read high. */
const OLDER_COUNT_OPACITY = 0.4

/** Stacked visit panels hover together, so one bucket reads across both counts. */
const VISITS_SYNC_ID = 'ai-visits'

/** Trend series carry tooltipType="none": a fitted line's per-point value is
 *  an interpolation ("46.928533333333334"), not a reading, so it has no place
 *  in the tooltip. This formatter guards the remaining series - all counts -
 *  so any future float series still renders as a whole number. */
const formatTooltipValue = (value: unknown) =>
  typeof value === 'number' ? formatNumber(Math.round(value)) : String(value)

const PAGE_FETCHES_NAME = 'Page fetches'

/** The totals strip and the machines chart's page fetch labels. */
export const AI_TRAFFIC_HISTORY_COPY = {
  /**
   * The content-crawl total counts every known crawler, search engines
   * included (on a busy site Googlebot is most of it), so it is never named
   * "AI crawlers". Landing pages, All crawlers lists the paths they fetched most,
   * robots.txt and sitemaps included, so its rows are not this total's requests.
   */
  crawlers: 'All crawlers',
  crawlersTooltip: 'Requests for a real content page from every known crawler, AI and search engines alike: Googlebot and Bingbot count here. Robots.txt and sitemap re-fetches are excluded, because they are not a page an engine read. Landing pages, All crawlers, lists the paths they fetched most, robots.txt and sitemaps included.',
  pageFetches: 'AI page fetches',
  pageFetchesDetail: 'pages fetched for users',
  pageFetchesOlderDetail: 'older days counted differently',
  /** Help for the page fetches total; `olderThrough` is the last day counted under the older rules. */
  pageFetchesTooltip: (olderThrough: string | null) =>
    'An AI assistant fetching a page for someone. For browser agents such as Google-Agent and Claude-Agent, only page loads count. Files and background requests are excluded. Grok Bot requires a verified signature. Unsigned visits may be missed.'
    + (olderThrough === null
      ? ''
      : ` Days through ${formatChartDateLabel(olderThrough)} were counted under older rules, which counted some of those files and missed some page loads, so they can read high or low. They were not recounted.`),
  pageFetchesSeries: PAGE_FETCHES_NAME,
  /** Hover label for page fetches counted before browser agents counted page loads only. */
  olderPageFetchesSeries: `${PAGE_FETCHES_NAME} (older count)`,
  visitors: 'AI visitors',
  visitorsDetail: 'arrived from an AI answer',
  visitorsOlderDetail: 'older days may read high',
} as const

const SERVER_VISITS_NAME = 'Visits, server'
const GA4_VISITS_NAME = 'Visits, GA4'
/** Hover label for a server visit counted under the older arrival rule. */
const OLDER_SERVER_VISITS_NAME = `${SERVER_VISITS_NAME} (older count)`
/** Hover labels for a month only partly recorded: drawn hollow, off the line. */
const PART_MONTH_SERVER_NAME = `${SERVER_VISITS_NAME} (part month)`
const OLDER_PART_MONTH_SERVER_NAME = `${SERVER_VISITS_NAME} (part month, older count)`
const PART_MONTH_GA4_NAME = 'Visits, GA4 (part month)'

/** Coerce a wire number that an older API may not send at all. */
const num = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

interface Trend { start: number; end: number; startIndex: number; endIndex: number }

/**
 * Two endpoints of a server-fitted line, expanded to a per-point series so
 * Recharts can draw it. The fit itself is NOT computed here: a regression in a
 * chart component is invisible to the CLI and breaks UI/CLI parity.
 */
function trendSeries(trend: Trend | null | undefined, length: number): (number | null)[] {
  if (!trend || length < 2) return Array<number | null>(length).fill(null)
  const span = trend.endIndex - trend.startIndex
  if (span <= 0) return Array<number | null>(length).fill(null)
  const perStep = (trend.end - trend.start) / span
  return Array.from({ length }, (_, i) =>
    i < trend.startIndex || i > trend.endIndex
      ? null
      : trend.start + (i - trend.startIndex) * perStep)
}

/** The GA4 monthly fit's value in a month, or null outside the fitted span. */
function monthlyTrendAt(trend: { startMonth: string; endMonth: string; start: number; end: number } | null | undefined, month: string): number | null {
  if (!trend || month < trend.startMonth || month > trend.endMonth) return null
  const span = monthIndex(trend.endMonth) - monthIndex(trend.startMonth)
  if (span <= 0) return null
  return trend.start + (trend.end - trend.start) * ((monthIndex(month) - monthIndex(trend.startMonth)) / span)
}

/**
 * The GA4 fit's value on a calendar day, or null outside the fitted span. Its
 * ends carry dates rather than chart indices, so it lines up with any window.
 */
function ga4TrendAt(trend: { startDate: string; endDate: string; start: number; end: number } | null, day: string): number | null {
  if (!trend || day < trend.startDate || day > trend.endDate) return null
  const startMs = Date.parse(`${trend.startDate}T00:00:00.000Z`)
  const spanMs = Date.parse(`${trend.endDate}T00:00:00.000Z`) - startMs
  if (spanMs <= 0) return null
  return trend.start + (trend.end - trend.start) * ((Date.parse(`${day}T00:00:00.000Z`) - startMs) / spanMs)
}

interface BucketSpan { from: string; to: string }

/**
 * Each run of buckets nothing was recording, as a band: the stretch before
 * recording began, and the stretch after the last sync when a source stops
 * reporting (its syncs keep failing). Both read 0 on the wire; neither is a
 * reading of zero.
 */
function unmeasuredSpans(points: readonly Point[]): BucketSpan[] {
  // An API that predates `measured` sends undefined; treat that as measured,
  // otherwise the whole chart paints as a "not measured" band.
  const spans: BucketSpan[] = []
  let from: string | null = null
  points.forEach((pt, i) => {
    if (pt.measured !== false) return
    from ??= pt.bucket
    if (points[i + 1]?.measured !== false) {
      spans.push({ from, to: pt.bucket })
      from = null
    }
  })
  return spans
}

/** One shaded band per span. A one-bucket span has no width to shade, and its label would spill off the plot. */
function unmeasuredBands(spans: readonly BucketSpan[]) {
  return spans.filter((span) => span.from !== span.to).map((span) => (
    <ReferenceArea key={span.from} x1={span.from} x2={span.to} fill="var(--color-overlay-hover)"
                   fillOpacity={0.5} stroke="none"
                   label={{ value: 'not measured', position: 'insideTop', fontSize: 12, fill: 'var(--chart-neutral-text-dim, #a2a9b3)' }} />
  ))
}

/**
 * Buckets whose server visits were counted by the older arrival rule: from the
 * first measured bucket through the one holding the change (`changedKey`, a day
 * or a month to match the buckets). Never overlaps the "not measured" band.
 */
function olderCountSpan(points: readonly Point[], changedKey: string | undefined): { from: string; to: string } | null {
  if (!changedKey) return null
  const firstMeasured = points.find((pt) => pt.measured !== false)
  const last = points[points.length - 1]?.bucket
  if (!firstMeasured || !last || changedKey < firstMeasured.bucket) return null
  return { from: firstMeasured.bucket, to: changedKey < last ? changedKey : last }
}

/**
 * The UTC day holding the last instant before `end`, an exclusive end, or
 * undefined without one. A count that changed at midnight leaves the day that
 * begins there wholly counted the new way, as the server's fit reads it.
 */
function lastDayBefore(end: string | null): string | undefined {
  const endMs = end === null ? Number.NaN : Date.parse(end)
  return Number.isFinite(endMs) ? new Date(endMs - 1).toISOString().slice(0, 10) : undefined
}

/**
 * A LONE reading has no neighbour to draw a segment to. With
 * `connectNulls={false}` and `dot={false}`, Recharts therefore renders it as
 * NOTHING, so a day's visits vanish from a chart whose whole job is visits.
 * This is not an edge case for GA4: days with no referrals are ABSENT rather
 * than zero, so isolated readings are the ordinary shape of a quiet week.
 *
 * Draw a marker exactly where a point stands alone. Two or more in a row still
 * render as a line, so a dense window is not speckled with dots.
 */
function isolatedPointDot(values: readonly (number | null)[], fill: string, hollow = false, opacity = 1) {
  return (props: { cx?: number; cy?: number; index?: number; key?: Key | null }) => {
    const { cx, cy, index, key } = props
    const i = index ?? -1
    const alone = values[i] != null && values[i - 1] == null && values[i + 1] == null
    if (values[i] == null || (!hollow && !alone) || cx === undefined || cy === undefined) return <g key={key} />
    // Hollow: a part-period reading, drawn apart from the full ones it would otherwise dent.
    return hollow
      ? <circle key={key} cx={cx} cy={cy} r={3.2} fill="none" stroke={fill} strokeOpacity={opacity} strokeWidth={1.6} />
      : <circle key={key} cx={cx} cy={cy} r={2.6} fill={fill} fillOpacity={opacity} stroke="none" />
  }
}

type VisitPanelSource = Exclude<VisitSource, 'both'>
type VisitRow = { bucket: string } & Record<string, unknown>

/** A short line sample in a panel's key, drawn the way its series is. */
function SeriesKey({ color, opacity = 1 }: { color: string; opacity?: number }) {
  return (
    <svg width="14" height="8" aria-hidden="true" className="shrink-0">
      <line x1="1" y1="4" x2="13" y2="4" stroke={color} strokeOpacity={opacity} strokeWidth={2} strokeLinecap="round" />
    </svg>
  )
}

/**
 * One count of AI visits on its own scale. The server count and GA4's differ
 * many times over, so on one axis the smaller flattened onto zero and its trend
 * vanished. Both stacks the two panels on one bucket axis, hovering together.
 */
function VisitsPanel({ source, rows, monthly, height, showXAxis, showTrend, unmeasured, older }: {
  source: VisitPanelSource
  rows: readonly VisitRow[]
  monthly: boolean
  height: number
  showXAxis: boolean
  showTrend: boolean
  /** Server buckets nothing was recording: banded rather than drawn as zero. */
  unmeasured: readonly BucketSpan[]
  /** Server buckets counted by the older rule, through the one holding the change. */
  older: { from: string; to: string } | null
}) {
  const server = source === 'server'
  const color = server ? VISIT_COLOR : GA4_COLOR
  const valuesOf = (key: string) => rows.map((row) => (row[key] as number | null | undefined) ?? null)
  const olderDrawn = server && older !== null && rows.some((row) => row.serverOlder != null || row.serverOlderPartial != null)
  return (
    <div role="group" aria-label={server ? SERVER_VISITS_NAME : GA4_VISITS_NAME}>
      <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-label-12 text-secondary">
        <span className="flex items-center gap-1.5"><SeriesKey color={color} />{server ? SERVER_VISITS_NAME : GA4_VISITS_NAME}</span>
        {olderDrawn && (
          <span className="flex items-center gap-1.5"><SeriesKey color={color} opacity={OLDER_COUNT_OPACITY} />Older count, may read high</span>
        )}
      </div>
      <ResponsiveContainer width="100%" height={height}>
        {/* Without an x-axis band under it, the 0 label would hang off the
            bottom edge and Recharts would drop it. */}
        <ComposedChart data={rows as VisitRow[]} syncId={VISITS_SYNC_ID}
                       margin={showXAxis ? CHART_MARGIN : { ...CHART_MARGIN, bottom: 10 }}>
          <CartesianGrid stroke={CHART_GRID_STROKE} vertical={false} />
          {/* Hidden, not removed: the stacked panels share this scale, so their buckets line up. */}
          <XAxis dataKey="bucket" hide={!showXAxis} tick={CHART_AXIS_TICK} stroke={CHART_AXIS_STROKE}
                 tickFormatter={monthly ? formatMonthTick : formatChartDateTick} minTickGap={monthly ? 8 : 28} />
          {/* Three ticks on a short stacked panel: Recharts otherwise drops the
              labels that collide and leaves an uneven 0, 45, 90, 180. */}
          <YAxis tick={CHART_AXIS_TICK} stroke={CHART_AXIS_STROKE} width={Y_AXIS_WIDTH} allowDecimals={false}
                 tickFormatter={formatAxisNumber} tickCount={height < 150 ? 3 : 5} />
          <RechartsTooltip contentStyle={CHART_TOOLTIP_STYLE.contentStyle}
                           labelStyle={CHART_TOOLTIP_STYLE.labelStyle}
                           itemStyle={CHART_TOOLTIP_STYLE.itemStyle}
                           labelFormatter={monthly ? formatMonthLabel : formatChartDateLabel}
                           formatter={formatTooltipValue} />
          {unmeasuredBands(unmeasured)}
          {/* Only on the server count: GA4 never used this rule. The dashed line
              marks the bucket the count changed in, so the boundary reads even
              where the shading is faint. */}
          {older && (
            <ReferenceArea x1={older.from} x2={older.to} fill="var(--color-overlay-hover)"
                           fillOpacity={0.3} stroke="none" />
          )}
          {older && (
            <ReferenceLine x={older.to} stroke={COUNT_CHANGE_COLOR} strokeDasharray="4 4" strokeWidth={1.5} />
          )}
          {/* Lone readings draw as dots in Days too: either side of a count
              change can hold a single day, with no neighbour to join. */}
          {server && (
            <Line type="monotone" dataKey="aiReferralLandedHits" name={SERVER_VISITS_NAME}
                  stroke={color} strokeWidth={2} connectNulls={false}
                  dot={isolatedPointDot(valuesOf('aiReferralLandedHits'), color)} />
          )}
          {/* Its own series, never joined to the newer count: a line across the
              change of rule would draw the change as a change in visits. */}
          {olderDrawn && (
            <Line type="monotone" dataKey="serverOlder" name={OLDER_SERVER_VISITS_NAME}
                  stroke={color} strokeOpacity={OLDER_COUNT_OPACITY} strokeWidth={2} connectNulls={false}
                  dot={isolatedPointDot(valuesOf('serverOlder'), color, false, OLDER_COUNT_OPACITY)} />
          )}
          {server && monthly && (
            <Line type="monotone" dataKey="serverPartial" name={PART_MONTH_SERVER_NAME} legendType="none" connectNulls={false}
                  stroke={color} strokeWidth={0} activeDot={false}
                  dot={isolatedPointDot(valuesOf('serverPartial'), color, true)} />
          )}
          {/* A part month counted the older way: hollow like any part month, faded like the older count. */}
          {olderDrawn && monthly && (
            <Line type="monotone" dataKey="serverOlderPartial" name={OLDER_PART_MONTH_SERVER_NAME} legendType="none" connectNulls={false}
                  stroke={color} strokeWidth={0} activeDot={false}
                  dot={isolatedPointDot(valuesOf('serverOlderPartial'), color, true, OLDER_COUNT_OPACITY)} />
          )}
          {server && showTrend && (
            <Line type="linear" dataKey="visitTrend" legendType="none" name="Visits trend" dot={false} tooltipType="none"
                  stroke={color} strokeWidth={1.3} strokeDasharray="5 4" connectNulls />
          )}
          {!server && (
            <Line type="monotone" dataKey="ga4Visits" name={GA4_VISITS_NAME} connectNulls
                  stroke={color} strokeWidth={2}
                  dot={isolatedPointDot(valuesOf('ga4Visits'), color)} />
          )}
          {!server && monthly && (
            <Line type="monotone" dataKey="ga4Partial" name={PART_MONTH_GA4_NAME} legendType="none" connectNulls={false}
                  stroke={color} strokeWidth={0} activeDot={false}
                  dot={isolatedPointDot(valuesOf('ga4Partial'), color, true)} />
          )}
          {!server && showTrend && (
            <Line type="linear" dataKey="ga4Trend" legendType="none" name="GA4 visits trend" dot={false} tooltipType="none"
                  stroke={color} strokeWidth={1.3} strokeDasharray="5 4" connectNulls />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

export function AiTrafficHistoryPanel({
  projectName,
  sinceMinutes,
  serverOnly = false,
}: {
  serverOnly?: boolean
  projectName: string
  sinceMinutes: number
}) {
  const [showFetches, setShowFetches] = useState(true)
  const [showTrend, setShowTrend] = useState(true)
  const [selectedVisits, setVisitSource] = useState<VisitSource>('both')
  const visitSource = serverOnly ? 'server' : selectedVisits
  const [visitGrain, setVisitGrain] = useState<VisitGrain>('days')
  const monthly = visitGrain === 'months'
  // The last 12 calendar months, this one included. Fixed at mount so the
  // query key stays stable (see useServerTrafficEvents).
  const monthsRange = useMemo(() => {
    const now = new Date()
    return {
      since: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (MONTHS_SHOWN - 1), 1)).toISOString(),
      until: now.toISOString(),
    }
  }, [])
  const monthlyEvents = useServerTrafficEvents(
    projectName,
    { range: monthsRange, granularity: 'month', limit: 1 },
    { enabled: monthly },
  )
  // limit: 1 because this panel reads `series` and never `events`. The default
  // 500 built and shipped ~1,500 event objects per lane that are discarded.
  const events = useServerTrafficEvents(projectName, { sinceMinutes, granularity: 'day', limit: 1 }, { keepPreviousData: true })
  // Connection state is a FACT about configuration, not something to infer from
  // the absence of recorded events. Only the empty state reads it; the query is
  // shared with the sibling traffic panels under the same key.
  const sources = useServerTrafficSources(projectName)
  // The route requires a bound GA4 property and throws without one, so firing
  // unconditionally guaranteed a failed request on every mount for every
  // project with no GA4. `staleTime` matches the sibling panel's, which fetches
  // the same operation under the same key: without it this remounted straight
  // through the shared cache entry.
  const gaStatus = useQuery({
    ...getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !serverOnly && Boolean(projectName),
    staleTime: TRAFFIC_STALE_MS,
  })
  const gaConnected = !serverOnly && (gaStatus.data as { connected?: boolean } | undefined)?.connected === true
  const gaDaily = useQuery({
    ...getApiV1ProjectsByNameGaAiReferralDailyOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: sinceMinutes >= 180 * 24 * 60 ? '180d' : sinceMinutes >= 90 * 24 * 60 ? '90d' : sinceMinutes >= 30 * 24 * 60 ? '30d' : '7d' },
    }),
    enabled: Boolean(projectName) && gaConnected,
    staleTime: TRAFFIC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const gaMonthly = useQuery({
    ...getApiV1ProjectsByNameGaAiReferralDailyOptions({
      client: heyClient,
      path: { name: projectName },
      query: { startDate: monthsRange.since.slice(0, 10) },
    }),
    enabled: Boolean(projectName) && gaConnected && monthly,
    staleTime: TRAFFIC_STALE_MS,
  })

  const points: Point[] = useMemo(() => {
    const raw = (events.data as { series?: { points?: Point[] } } | undefined)?.series?.points
    return raw ?? []
  }, [events.data])

  // GA4 lists only days with referrals. The API names the absent days it
  // measured as zero, which read 0. Any other absent day was not measured: it
  // gets no point, and the line runs on past it (a trend line never breaks).
  const gaByDate = useMemo(() => {
    const dto = gaConnected ? gaDaily.data as GA4AiReferralDailyDto | undefined : undefined
    return new Map([
      ...(dto?.measuredZeroDates ?? []).map((date) => [date, 0] as const),
      ...(dto?.days ?? []).map((d) => [d.date, d.sessions] as const),
    ])
  }, [gaConnected, gaDaily.data])
  // Fitted server side over complete GA4 days. GA4 counted the same way the
  // whole time, so its line can span days the server count cannot.
  const gaTrend = gaConnected ? (gaDaily.data as GA4AiReferralDailyDto | undefined)?.trend ?? null : null

  // The stretches nothing was recording: before recording began, and after the
  // last sync once a source stops reporting. Charted as bands rather than left
  // to read as a flat zero, which is what an unmeasured day looks like otherwise.
  const unmeasured = useMemo(() => unmeasuredSpans(points), [points])

  const coverageStart = (events.data as { series?: { coverageStart?: string | null } } | undefined)?.series?.coverageStart ?? null
  // Where the selected sources' last sync reached. When the newest day lies past
  // it, recording has stopped (a source whose syncs keep failing), and the
  // latest-day figures are not a reading of zero.
  const recordedThrough = (events.data as { series?: { recordedThrough?: string | null } } | undefined)?.series?.recordedThrough ?? null
  const stoppedSince = recordedThrough !== null && points.at(-1)?.measured === false
    ? formatChartDateLabel(recordedThrough.slice(0, 10))
    : null

  // Server visits on days before the API's `aiReferralCountingChangedAt` were
  // counted by an older rule that also counted a visitor's later pages, assets
  // and API calls, so they can read high and cannot be recounted. The day the rule
  // changed is included: part of it was counted the old way. Banded from the
  // first measured day, so it never overlaps the "not measured" band. The
  // server-fitted trend already starts after it.
  const countingChangedAt = (events.data as { series?: { aiReferralCountingChangedAt?: string | null } } | undefined)
    ?.series?.aiReferralCountingChangedAt ?? null
  const olderCount = useMemo(() => olderCountSpan(points, countingChangedAt?.slice(0, 10)), [countingChangedAt, points])
  // Page fetches before `aiUserFetchCountingChangedAt`, the end of the last hour
  // a browser agent's requests (Google-Agent, Claude-Agent) were counted under
  // older rules, were counted differently: every file its pages loaded, or none
  // of a visit judged likely fake, so they can read high or low. Marked through
  // the day holding that last hour. The server-fitted fetch trend already
  // starts after it.
  const fetchCountingChangedAt = (events.data as { series?: { aiUserFetchCountingChangedAt?: string | null } } | undefined)
    ?.series?.aiUserFetchCountingChangedAt ?? null
  const olderFetchCount = useMemo(() => olderCountSpan(points, lastDayBefore(fetchCountingChangedAt)), [fetchCountingChangedAt, points])
  const machinesTooltipFormatter = (value: unknown, name: unknown, item: { payload?: { bucket?: string } }) => {
    const bucket = item.payload?.bucket
    if (olderFetchCount && name === PAGE_FETCHES_NAME && bucket !== undefined && bucket <= olderFetchCount.to) {
      return [formatTooltipValue(value), AI_TRAFFIC_HISTORY_COPY.olderPageFetchesSeries] as [string, string]
    }
    return formatTooltipValue(value)
  }

  const trends = (events.data as { series?: { trends?: Record<string, Trend | null> } } | undefined)?.series?.trends

  const chartRows = useMemo(() => {
    const crawlTrend = trendSeries(trends?.crawlerContentHits, points.length)
    const fetchTrend = trendSeries(trends?.aiUserFetchHits, points.length)
    const visitTrend = trendSeries(trends?.aiReferralLandedHits, points.length)
    return points.map((pt, i) => ({
      ...pt,
      // Null, not the stored 0. An unmeasured day is the absence of a reading,
      // and spreading `...pt` unchanged drew a solid area flat on zero across
      // the whole pre-coverage band — the exact thing `measured` exists to stop.
      crawlerContentHits: pt.measured !== false ? num(pt.crawlerContentHits) : null,
      aiUserFetchHits: pt.measured !== false ? num(pt.aiUserFetchHits) : null,
      aiReferralLandedHits: pt.measured !== false ? num(pt.aiReferralLandedHits) : null,
      ga4Visits: gaByDate.get(pt.bucket) ?? null,
      ga4Trend: ga4TrendAt(gaTrend, pt.bucket),
      crawlTrend: crawlTrend[i],
      fetchTrend: fetchTrend[i],
      visitTrend: visitTrend[i],
    }))
  }, [points, gaByDate, gaTrend, trends])

  // Months: the same visits by calendar month over the last year. Part-month
  // readings (recording began inside the month, or it is still running) are
  // kept off the line and drawn hollow, as the API names them.
  const monthSeries = (monthlyEvents.data as {
    series?: { points?: Point[]; trends?: Record<string, Trend | null>; partialBuckets?: string[]; aiReferralCountingChangedAt?: string | null }
  } | undefined)?.series
  const gaMonthsDto = gaMonthly.data as GA4AiReferralDailyDto | undefined
  const monthPoints = useMemo(() => monthSeries?.points ?? [], [monthSeries])
  const monthRows = useMemo(() => {
    const partial = new Set(monthSeries?.partialBuckets ?? [])
    const gaMonths = new Map((gaMonthsDto?.months ?? []).map((m) => [m.month, m]))
    const visitTrend = trendSeries(monthSeries?.trends?.aiReferralLandedHits, monthPoints.length)
    const serverMonths = new Map(monthPoints.map((point, i) => [point.bucket, { point, trend: visitTrend[i] }]))
    // Either source can supply the calendar axis, so an unavailable server
    // read cannot hide GA4 history.
    const buckets = [...new Set([...serverMonths.keys(), ...gaMonths.keys()])].sort()
    const rows = buckets.map((bucket) => {
      const entry = serverMonths.get(bucket)
      const pt = entry?.point
      const server = pt && pt.measured !== false ? num(pt.aiReferralLandedHits) : null
      const ga = gaMonths.get(bucket)
      return {
        bucket,
        aiReferralLandedHits: partial.has(bucket) ? null : server,
        serverPartial: partial.has(bucket) ? server : null,
        ga4Visits: ga?.complete ? ga.sessions : null,
        ga4Partial: ga && !ga.complete ? ga.sessions : null,
        visitTrend: entry?.trend ?? null,
        ga4Trend: monthlyTrendAt(gaMonthsDto?.monthlyTrend, bucket),
        recorded: server !== null || (ga?.sessions ?? null) !== null,
      }
    })
    // Start at the first month either count recorded, as a year of empty
    // months before a new project's first reading says nothing.
    const first = rows.findIndex((row) => row.recorded)
    return first > 0 ? rows.slice(first) : rows
  }, [monthPoints, monthSeries, gaMonthsDto])

  // Server recording only: the GA4 view has its own readings inside that span.
  const visitUnmeasured = useMemo((): BucketSpan[] => {
    if (visitSource === 'ga4') return []
    if (!monthly) return unmeasured
    const shown = new Set(monthRows.map((row) => row.bucket))
    return unmeasuredSpans(monthPoints.filter((pt) => shown.has(pt.bucket)))
  }, [visitSource, monthly, monthPoints, monthRows, unmeasured])
  const visitOlder = useMemo(
    () => (monthly ? olderCountSpan(monthPoints, monthSeries?.aiReferralCountingChangedAt?.slice(0, 7)) : olderCount),
    [monthly, monthPoints, monthSeries, olderCount],
  )
  const olderCountShown = visitOlder !== null && visitSource !== 'ga4'
  // Server visits counted by the older rule move to their own series, part
  // months included.
  const visitRows: VisitRow[] = useMemo(() => (monthly ? monthRows : chartRows).map((row) => {
    const visits = (row.aiReferralLandedHits as number | null | undefined) ?? null
    const partial = 'serverPartial' in row ? row.serverPartial : null
    const older = visitOlder !== null && row.bucket <= visitOlder.to
    return {
      ...row,
      aiReferralLandedHits: older ? null : visits,
      serverOlder: older ? visits : null,
      serverPartial: older ? null : partial,
      serverOlderPartial: older ? partial : null,
    }
  }), [monthly, monthRows, chartRows, visitOlder])

  // Both draws one panel per count that has a reading, each on its own scale.
  // A single source keeps its one panel even when empty.
  const panelHasReadings = (source: VisitPanelSource) => visitRows.some((row) => (source === 'server'
    ? row.aiReferralLandedHits != null || row.serverOlder != null || row.serverPartial != null || row.serverOlderPartial != null
    : row.ga4Visits != null || row.ga4Partial != null))
  const bothPanels = (['server', 'ga4'] as const).filter(panelHasReadings)
  const visitPanels: readonly VisitPanelSource[] = visitSource !== 'both'
    ? [visitSource]
    : bothPanels.length > 0 ? bothPanels : ['server', 'ga4']

  // The months strip: the newest complete month's figures, as the API reports them.
  const lastGaMonth = (gaMonthsDto?.months ?? []).filter((m) => m.complete && m.sessions !== null).at(-1) ?? null
  const lastServerMonth = monthRows.filter((r) => r.aiReferralLandedHits !== null).at(-1) ?? null
  const stripMonth = visitSource === 'server'
    ? lastServerMonth?.bucket ?? null
    : visitSource === 'ga4'
      ? lastGaMonth?.month ?? null
      : lastGaMonth?.month ?? lastServerMonth?.bucket ?? null
  const stripServer = stripMonth ? monthRows.find((r) => r.bucket === stripMonth)?.aiReferralLandedHits ?? null : null
  const monthlyTrend = gaMonthsDto?.monthlyTrend ?? null
  const showMonthlyServer = monthly && visitSource !== 'ga4'
  const wantsMonthlyGa = monthly && visitSource !== 'server'
  const showMonthlyGa = wantsMonthlyGa && gaConnected
  const monthlyReady = (showMonthlyServer && monthlyEvents.isSuccess) || (showMonthlyGa && gaMonthly.isSuccess)
  const monthlySettled = (!showMonthlyServer || monthlyEvents.isSuccess)
    && (!wantsMonthlyGa || (gaStatus.isSuccess && (!gaConnected || gaMonthly.isSuccess)))
  const monthlyHasReadings = monthRows.some(row =>
    (showMonthlyServer && (row.aiReferralLandedHits !== null || row.serverPartial !== null))
    || (showMonthlyGa && (row.ga4Visits !== null || row.ga4Partial !== null)))
  const currentMonth = monthRows.find(row => row.bucket === monthsRange.until.slice(0, 7))
  const currentGaVisits = showMonthlyGa ? currentMonth?.ga4Partial ?? null : null
  const currentServerVisits = showMonthlyServer ? currentMonth?.serverPartial ?? null : null
  const showCurrentMonth = currentGaVisits !== null || currentServerVisits !== null

  // Read from the response rather than re-summed here. AGENTS.md UI/CLI parity:
  // a component must not aggregate. The two also disagree — `totals` covers the
  // exact [since, until] instants while a sum of buckets is UTC-day-floored.
  const apiTotals = (events.data as { totals?: Record<string, number> } | undefined)?.totals
  const totalsFromApi = apiTotals && {
    crawlers: num(apiTotals.crawlerContentHits),
    fetches: num(apiTotals.aiUserFetchHits),
    visits: num(apiTotals.aiReferralLandedHits),
  }
  const summed = useMemo(() => points.reduce(
    (acc, p) => ({
      crawlers: acc.crawlers + num(p.crawlerContentHits),
      fetches: acc.fetches + num(p.aiUserFetchHits),
      visits: acc.visits + num(p.aiReferralLandedHits),
    }),
    { crawlers: 0, fetches: 0, visits: 0 },
  ), [points])
  // An API predating `totals.crawlerContentHits` falls back to the sum.
  const totals = totalsFromApi ?? summed

  // A failed request and a quiet window are different facts and must not share a
  // message. The API densifies the window, so a successful empty range returns
  // zero-valued points rather than none: "no activity" is an all-zero series,
  // NOT an absent one. Reading `points.length === 0` as "no activity" showed a
  // request error as a calm "nothing happened".
  const measuredAnything = totals.crawlers > 0 || totals.fetches > 0 || totals.visits > 0

  let dailyNotice: ReactNode = null
  if (events.isLoading) {
    dailyNotice = <p className="text-copy-14 text-secondary">Loading AI traffic history…</p>
  } else if (events.isError) {
    dailyNotice = (
      <div className="flex items-center gap-1.5">
        <p role="alert" className="text-copy-14 text-negative">Could not load AI traffic history.</p>
        <InfoTooltip text="The request failed, so this is not a reading of zero activity. Retry, or check the traffic source." />
      </div>
    )
  } else if (!measuredAnything) {
    // "Nothing connected" and "nothing recorded" are DIFFERENT states, and
    // `coverageStart === null` cannot tell them apart: it is equally true of a
    // source connected an hour ago that has not reported yet. Reading it as the
    // former told an operator to connect a source while the connected badge sat
    // directly above this panel saying one already was. Take the connection fact
    // from the source list; absence of evidence is not evidence of absence.
    // Until that list resolves, claim nothing about connection state.
    const sourceList = sources.data?.sources
    const noSourceConnected = sourceList !== undefined && sourceList.length === 0
    const connectedButSilent = !noSourceConnected && coverageStart === null
    dailyNotice = (
      <div className="flex items-center gap-1.5">
        <p className="text-copy-14 text-secondary">
          {noSourceConnected
            ? 'No server-side traffic source connected yet.'
            : connectedButSilent
              ? 'No AI activity recorded yet.'
              : stoppedSince
                ? `No AI activity recorded, and no new data since ${stoppedSince}.`
                : 'No AI activity recorded in this period.'}
        </p>
        <InfoTooltip
          text={noSourceConnected
            ? 'Connect a traffic source to see how AI engines read this site over time.'
            : connectedButSilent
              ? 'The source is connected but has not reported anything yet. A new source can take a few hours to appear.'
              : stoppedSince
                ? `The traffic source has not synced since ${stoppedSince}, so the days after it were not measured. They are not a reading of zero. Check the source.`
                : 'The window was measured and nothing was recorded. Try a longer range.'}
        />
      </div>
    )
  }

  const updatingWindow = events.isPlaceholderData || gaDaily.isPlaceholderData
  return (
    <div className={updatingWindow ? 'opacity-60 transition-opacity' : undefined} aria-busy={updatingWindow}>
      {dailyNotice ?? <>
      <div className="mb-5">
        <KpiRow
          label="AI traffic totals"
          items={[
            {
              label: AI_TRAFFIC_HISTORY_COPY.crawlers,
              value: formatNumber(totals.crawlers),
              detail: 'pages crawled',
              tooltip: AI_TRAFFIC_HISTORY_COPY.crawlersTooltip,
            },
            {
              label: AI_TRAFFIC_HISTORY_COPY.pageFetches,
              value: formatNumber(totals.fetches),
              detail: olderFetchCount ? AI_TRAFFIC_HISTORY_COPY.pageFetchesOlderDetail : AI_TRAFFIC_HISTORY_COPY.pageFetchesDetail,
              tooltip: AI_TRAFFIC_HISTORY_COPY.pageFetchesTooltip(olderFetchCount?.to ?? null),
            },
            {
              label: AI_TRAFFIC_HISTORY_COPY.visitors,
              value: formatNumber(totals.visits),
              detail: olderCount ? AI_TRAFFIC_HISTORY_COPY.visitorsOlderDetail : AI_TRAFFIC_HISTORY_COPY.visitorsDetail,
              tooltip: 'Visits your server answered that came from an AI engine. Requests answered with a redirect are excluded: a redirect is a hop, not an arrival.'
                + (olderCount
                  ? ` Days through ${formatChartDateLabel(olderCount.to)} were counted by an older rule that also counted a visitor's later pages, so they can read high and cannot be recounted.`
                  : ''),
            },
          ]}
        />
      </div>

      {/* The newest bucket, which is the current UTC day SO FAR, not a rolling
          24 hours. It was labelled "Last 24h" and read near-zero for anyone west
          of UTC during their afternoon, contradicting the chart directly below.
          Labelled for what it actually is, and marked when still filling. */}
      {points.length > 0 && stoppedSince && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pb-3 mb-4 border-b border-default text-label-12 text-muted">
          <span className="text-secondary text-label-12-strong">Latest day (UTC)</span>
          {/* A state, not metadata: readable contrast, unlike the figures' muted labels. */}
          <span className="flex items-center gap-1.5 text-label-13 text-secondary">
            <span className="text-heading text-label-13-strong">Not measured.</span>
            No new data since {stoppedSince}.
            <InfoTooltip text={`The traffic source has not synced since ${stoppedSince}, so the days after it are shaded as not measured rather than drawn as zero. Check the source; a backfill can recover the missing days while the provider still keeps them.`} />
          </span>
        </div>
      )}
      {points.length > 0 && !stoppedSince && (
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 pb-3 mb-4 border-b border-default text-label-12 text-muted">
          <span className="text-secondary text-label-12-strong">Latest day (UTC)</span>
          <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
            {num(points[points.length - 1]!.crawlerContentHits).toLocaleString()}</span>pages crawled</span>
          <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
            {num(points[points.length - 1]!.aiUserFetchHits).toLocaleString()}</span>page fetches</span>
          <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
            {num(points[points.length - 1]!.aiReferralLandedHits).toLocaleString()}</span>visits, server</span>
          {!serverOnly && (gaByDate.has(points[points.length - 1]!.bucket) ? <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
            {gaByDate.get(points[points.length - 1]!.bucket)?.toLocaleString()}</span>visits, GA4</span> : <span>{gaStatus.isSuccess && !gaConnected ? 'GA4 not connected' : 'GA4 not read yet'}</span>)}
          <span className="text-faint">still filling</span>
        </div>
      )}

      <div className="mb-2 flex items-center justify-between gap-3">
        {/* Tooltip is a SIBLING of the heading: nesting an interactive button
            inside <h3> changes the heading's accessible name. */}
        <div className="flex items-center gap-1.5">
          <h3 className="text-heading-14 text-heading">Machines reading your site</h3>
          <InfoTooltip text="Crawlers index pages for later. Page fetches happen while an engine is answering someone. Both are machines, not people." />
        </div>
        <div className="flex items-center gap-4">
        <label className="flex items-center gap-1.5 text-label-12 text-secondary cursor-pointer">
          <input
            type="checkbox"
            checked={showFetches}
            onChange={(e) => setShowFetches(e.target.checked)}
            className="accent-current"
          />
          {AI_TRAFFIC_HISTORY_COPY.pageFetchesSeries}
        </label>
        <label className="flex items-center gap-1.5 text-label-12 text-secondary cursor-pointer">
          <input
            type="checkbox"
            checked={showTrend}
            onChange={(e) => setShowTrend(e.target.checked)}
            className="accent-current"
          />
          Trend line
        </label>
        </div>
      </div>
      <ResponsiveContainer width="100%" height={206}>
        <ComposedChart data={chartRows} margin={CHART_MARGIN}>
          <CartesianGrid stroke={CHART_GRID_STROKE} vertical={false} />
          <XAxis dataKey="bucket" tick={CHART_AXIS_TICK} stroke={CHART_AXIS_STROKE}
                 tickFormatter={formatChartDateTick} minTickGap={28} />
          <YAxis tick={CHART_AXIS_TICK} stroke={CHART_AXIS_STROKE} width={Y_AXIS_WIDTH} allowDecimals={false}
                 tickFormatter={formatAxisNumber} />
          <RechartsTooltip contentStyle={CHART_TOOLTIP_STYLE.contentStyle}
                           labelStyle={CHART_TOOLTIP_STYLE.labelStyle}
                           itemStyle={CHART_TOOLTIP_STYLE.itemStyle}
                           labelFormatter={formatChartDateLabel}
                           formatter={machinesTooltipFormatter} />
          {unmeasuredBands(unmeasured)}
          {/* The last day a browser agent's requests were counted under the older
              rules. A line, not a band: the crawler series beside it never changed. */}
          {showFetches && olderFetchCount && (
            <ReferenceLine x={olderFetchCount.to} stroke={COUNT_CHANGE_COLOR} strokeDasharray="4 4" strokeWidth={1.5} />
          )}
          <Legend wrapperStyle={LEGEND_STYLE} iconType="plainline" iconSize={14} />
          <Area type="monotone" dataKey="crawlerContentHits" name="Pages crawled"
                stroke={CRAWLER_COLOR} fill={CRAWLER_COLOR} fillOpacity={0.22} strokeWidth={1.8} />
          {showFetches && (
            <Area type="monotone" dataKey="aiUserFetchHits" name={PAGE_FETCHES_NAME}
                  stroke={FETCH_COLOR} fill={FETCH_COLOR} fillOpacity={0.18} strokeWidth={1.6} />
          )}
          {showTrend && (
            <Line type="linear" dataKey="crawlTrend" legendType="none" name="Pages crawled trend" dot={false} tooltipType="none"
                  stroke={CRAWLER_COLOR} strokeWidth={1.4} strokeDasharray="5 4" connectNulls />
          )}
          {showTrend && showFetches && (
            <Line type="linear" dataKey="fetchTrend" legendType="none" name="Page fetches trend" dot={false} tooltipType="none"
                  stroke={FETCH_COLOR} strokeWidth={1.3} strokeDasharray="5 4" connectNulls />
          )}
        </ComposedChart>
      </ResponsiveContainer>
      </>}

      <div className="flex flex-wrap items-center justify-between gap-3 mt-5 mb-2">
        <div className="flex items-center gap-1.5">
          <h3 className="text-heading-14 text-heading">People arriving from AI</h3>
          <InfoTooltip text={serverOnly ? 'Visits from AI referrals recorded in your server logs.' : 'Two independent counts of the same thing. Server reads your own logs and misses nothing a browser blocks, but cannot see a page served from cache. GA4 needs the browser to run a tag. They rarely match, and neither is the correction of the other.'} />
          {monthly && <span className="ml-1 text-label-12 text-secondary tabular-nums">Last 12 months</span>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <MetricsWindowPicker
            windows={VISIT_GRAINS}
            value={visitGrain}
            onChange={setVisitGrain}
            label="Visits by day or month"
            formatOption={(grain) => (grain === 'months' ? 'Months' : 'Days')}
          />
          {!serverOnly && <MetricsWindowPicker
            windows={VISIT_SOURCES}
            value={visitSource}
            onChange={setVisitSource}
            label="Visit measurement source"
            formatOption={(src) => (src === 'ga4' ? 'GA4' : src === 'both' ? 'Both' : 'Server')}
          />}
        </div>
      </div>
      {showMonthlyServer && monthlyEvents.isLoading && (
        <p role="status" className="text-copy-14 text-secondary">{AI_VISITS_HISTORY_COPY.serverLoading}</p>
      )}
      {showMonthlyGa && gaMonthly.isLoading && (
        <p role="status" className="text-copy-14 text-secondary">{AI_VISITS_HISTORY_COPY.gaLoading}</p>
      )}
      {wantsMonthlyGa && gaStatus.isLoading && (
        <p role="status" className="text-copy-14 text-secondary">{AI_VISITS_HISTORY_COPY.gaStatusLoading}</p>
      )}
      {wantsMonthlyGa && gaStatus.isError && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-copy-14 text-negative">{AI_VISITS_HISTORY_COPY.gaStatusError}</p>
          <Button variant="outline" size="sm" aria-label={AI_VISITS_HISTORY_COPY.retryGaStatus} disabled={gaStatus.isFetching}
                  onClick={() => { void gaStatus.refetch() }}>Retry</Button>
        </div>
      )}
      {showMonthlyServer && monthlyEvents.isError && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-copy-14 text-negative">{AI_VISITS_HISTORY_COPY.serverError}</p>
          <Button variant="outline" size="sm" aria-label={AI_VISITS_HISTORY_COPY.retryServer} disabled={monthlyEvents.isFetching}
                  onClick={() => { void monthlyEvents.refetch() }}>Retry</Button>
        </div>
      )}
      {showMonthlyGa && gaMonthly.isError && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-copy-14 text-negative">{AI_VISITS_HISTORY_COPY.gaError}</p>
          <Button variant="outline" size="sm" aria-label={AI_VISITS_HISTORY_COPY.retryGa} disabled={gaMonthly.isFetching}
                  onClick={() => { void gaMonthly.refetch() }}>Retry</Button>
        </div>
      )}
      {monthly && visitSource === 'ga4' && gaStatus.isSuccess && !gaConnected && (
        <p className="text-copy-14 text-secondary">{AI_VISITS_HISTORY_COPY.connectGa}</p>
      )}
      {monthlyReady && monthlySettled && !monthlyHasReadings && (
        <p className="text-copy-14 text-secondary">{AI_VISITS_HISTORY_COPY.emptyMonths}</p>
      )}
      {monthly && stripMonth && (
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 pb-3 mb-3 text-label-12 text-muted">
          <span className="text-secondary text-label-12-strong">{formatMonthLabel(stripMonth)}</span>
          {visitSource !== 'server' && lastGaMonth?.month === stripMonth && (
            <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
              {formatNumber(lastGaMonth.sessions ?? 0)}</span>visits, GA4</span>
          )}
          {visitSource !== 'ga4' && stripServer !== null && (
            <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
              {formatNumber(stripServer)}</span>visits, server</span>
          )}
          {visitSource !== 'server' && monthlyTrend?.changePct != null && (
            <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
              {monthlyTrend.changePct > 0 ? '▲' : monthlyTrend.changePct < 0 ? '▼' : ''}{formatPercent(Math.abs(monthlyTrend.changePct), RatioUnits.percent)}</span>
              trend since {formatMonthTick(monthlyTrend.startMonth)}</span>
          )}
          {visitSource !== 'server' && lastGaMonth?.month === stripMonth && lastGaMonth.engines[0] && (
            <span><span className="text-heading text-label-12-strong tabular-nums mr-1">
              {formatNumber(lastGaMonth.engines[0].sessions)}</span>from {lastGaMonth.engines[0].label}</span>
          )}
        </div>
      )}
      {showCurrentMonth && currentMonth && (
        <div role="group" aria-label="Month so far" className="flex flex-wrap items-center gap-x-5 gap-y-1 mb-3 text-label-13 text-secondary">
          <span className="text-label-13-strong">{formatMonthLabel(currentMonth.bucket)} so far</span>
          {currentGaVisits !== null && (
            <span><span className="text-heading text-label-13-strong tabular-nums mr-1">
              {formatNumber(currentGaVisits)}</span>visits, GA4</span>
          )}
          {currentServerVisits !== null && (
            <span><span className="text-heading text-label-13-strong tabular-nums mr-1">
              {formatNumber(currentServerVisits)}</span>visits, server</span>
          )}
          <span className="flex items-center gap-1.5">
            Hollow dots: partial months
            <InfoTooltip text="Hollow dots show part-month totals. The current month is still filling; earlier partial months have incomplete coverage. Partial months are kept off the connecting line and out of the trend." />
          </span>
        </div>
      )}
      {(monthly ? monthlyReady && monthlyHasReadings : !dailyNotice) && (
        <div className="flex flex-col gap-3">
          {visitPanels.map((source, index) => {
            const last = index === visitPanels.length - 1
            return (
              <VisitsPanel
                key={source}
                source={source}
                rows={visitRows}
                monthly={monthly}
                // Two stacked panels share one bucket axis, drawn under the lower.
                height={visitPanels.length === 1 ? 176 : last ? 134 : 104}
                showXAxis={last}
                showTrend={showTrend}
                unmeasured={source === 'server' ? visitUnmeasured : []}
                older={source === 'server' && olderCountShown ? visitOlder : null}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

import { useCallback, useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import {
  GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, GscReportDimensions, GscReportScopes, GscReportTypes,
  calendarDateRange, formatPercent, gscAiReportTypeSchema, gscPlatformLabel, gscReportTypeSchema,
  gscReportValidationError, isGscPlatformProperty, isoDateDaysBeforeInTimeZone, shiftIsoCalendarDate,
  type GscAiPerformanceDto, type GscReportDimension, type GscReportDto, type GscReportScope, type GscReportType, type MetricsWindow,
} from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameGoogleGscAiPerformanceOptions } from '@canonry/canonry-api-client/react-query'
import { fetchGoogleProperties, heyClient, isPublicDemo } from '../../api.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { cn } from '../../lib/utils.js'
import { GSC_STALE_MS } from '../../queries/query-client.js'
import { MultiAxisTrendChart, formatChartDateLabel, formatChartDateTick } from '../shared/ChartPrimitives.js'
import { ChoiceMenu } from '../shared/ChoiceMenu.js'
import { CountTabs, type CountTab } from '../shared/CountTabs.js'
import { DataTableSearch, matchesSearch, MiddleTruncatedText, urlSearchText } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { FailedReads } from '../shared/FailedReads.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PeriodMenu, formatPeriodPresetLabel, type PeriodRange } from '../shared/PeriodMenu.js'
import { ReportFacts } from '../shared/ReportFacts.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { TrendCard, trendSpanLabel, type TrendCardGroup } from '../shared/TrendCard.js'
import { Button } from '../ui/button.js'
import { LiveRows, PropertyComparison, liveQuery, readLiveReport, type LiveRequest, type Property } from './GscLiveReport.js'
import { PageAddress, ReportRows, TrendToggle, useReportTable, type ReportColumn } from './GscReportTable.js'
import { GSC_CHART_METRICS } from './gsc-chart-metrics.js'

const TYPE_LABELS: Record<GscReportType, string> = {
  web: 'Web', webMultimodal: 'Multimodal search', discover: 'Discover',
  googleNews: 'Google News', news: 'News tab', video: 'Videos', image: 'Images',
}
/** The tabs of the list in their order, and the name of one row. */
const BREAKDOWNS: Record<GscReportDimension, { tab: string; row: string }> = {
  page: { tab: 'Pages', row: 'Page' }, country: { tab: 'Countries', row: 'Country' },
  device: { tab: 'Devices', row: 'Device' }, query: { tab: 'Queries', row: 'Query' },
  date: { tab: 'Dates', row: 'Date' }, total: { tab: 'Total', row: 'Period' },
}
const PERIODS = ['7d', '30d', '90d', 'all'] as const satisfies readonly MetricsWindow[]
type Preset = (typeof PERIODS)[number]
/** How many rows each breakdown loads. Its search and its column order cover these. */
const LIST_LIMIT = 500
const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

type Choice = {
  /** A social or video account. Empty for the connected website. */
  siteUrl: string
  scope: GscReportScope
  type: GscReportType
  preset: Preset
  /** Dates of the reader's own, in place of the preset. */
  range: PeriodRange | null
}
type Breakdown = GscReportDimension | 'properties'
type Report = GscAiPerformanceDto | GscReportDto
type Dashboard = GscAiPerformanceDto['dashboard']
type Dates = { startDate: string; endDate: string }

/** The last day Google calls final. It runs three days behind. */
const lastFinalDay = () => isoDateDaysBeforeInTimeZone(new Date().toISOString(), 3, 'America/Los_Angeles')

/** The dates to ask Google for. Saved figures take a preset from the last day with search data instead. */
function liveDates({ preset, range }: Choice, finalDay: string): Dates {
  if (range) return { startDate: range.from, endDate: range.to }
  return { startDate: preset === 'all' ? GSC_AI_START_DATE : shiftIsoCalendarDate(finalDay, 1 - Number.parseInt(preset, 10)), endDate: finalDay }
}

/**
 * Everything the AI performance report reads and remembers. The tabs call it, so a choice outlives a look
 * at another report. Each Search Console sync saves the website's figures, and the report reads those.
 * Only an administrator can go past them to Google itself: for a social or video account, a search type
 * without AI figures, days before Google counted AI, or a website no sync has read yet.
 */
export function useGscAiPerformance({ projectName, website, connection, canAskGoogle, open }: {
  projectName: string
  website: string | undefined
  /** Names the site and the grant, so an answer from Google never shows under another one. */
  connection: string
  canAskGoogle: boolean
  /** The report is on screen. Nothing is read before. */
  open: boolean
}) {
  const [choice, setChoice] = useState<Choice>({
    siteUrl: '', scope: GscReportScopes.generativeAi, type: GscReportTypes.web, preset: '30d', range: null,
  })
  const [breakdown, setBreakdown] = useState<Breakdown>(GscReportDimensions.page)
  const [asked, setAsked] = useState({ finalDay: lastFinalDay(), times: 0 })
  const [wantsAccounts, setWantsAccounts] = useState(false)
  const onPropertyMenu = useCallback((opened: boolean) => { if (opened) setWantsAccounts(true) }, [])
  const { siteUrl, scope, type, range } = choice

  const savedType = gscAiReportTypeSchema.safeParse(type)
  const saves = !siteUrl && savedType.success && !(range && range.from < GSC_AI_START_DATE)
  // The figures arrive with the pages, and dates and totals are in the figures. The other breakdowns are reads of their own.
  const listed = breakdown === GscReportDimensions.country || breakdown === GscReportDimensions.device || breakdown === GscReportDimensions.query
    ? breakdown : GscReportDimensions.page
  const savedRead = (dimension: GscReportDimension) => ({
    ...getApiV1ProjectsByNameGoogleGscAiPerformanceOptions({
      client: heyClient, path: { name: projectName }, query: {
        ...(range ? { startDate: range.from, endDate: range.to } : { window: choice.preset }),
        scope, type: savedType.data, dimension, limit: LIST_LIMIT,
      },
    }),
    staleTime: GSC_STALE_MS, enabled: open && saves,
    placeholderData: (previous: GscAiPerformanceDto | undefined) => previous?.saved ? previous : undefined,
  })
  const saved = useQuery(savedRead(GscReportDimensions.page))
  const savedRows = useQuery(savedRead(listed))
  const asksGoogle = canAskGoogle && (!saves || saved.data?.saved === null)

  const request: LiveRequest = { ...(siteUrl && { siteUrl }), scope, type, ...liveDates(choice, asked.finalDay) }
  const needsProperty = asksGoogle && !siteUrl && !website
  const liveRead = (dimension: GscReportDimension) => ({
    ...liveQuery, queryKey: ['gsc-live-report', connection, asked.times, request, dimension],
    enabled: open && asksGoogle && !needsProperty,
    queryFn: () => readLiveReport(projectName, website, {
      ...request, dimension, ...(dimension === GscReportDimensions.page && { view: 'dashboard' as const }),
    }),
  })
  const live = useQuery(liveRead(GscReportDimensions.page))
  const liveRows = useQuery(liveRead(listed))
  const accounts = useQuery({
    ...liveQuery, queryKey: ['gsc-live-accounts', connection], enabled: open && wantsAccounts,
    queryFn: async () => (await fetchGoogleProperties(projectName)).sites
      .filter(site => isGscPlatformProperty(site.siteUrl))
      .map(({ siteUrl, platformProperty }) => ({
        id: siteUrl, label: platformProperty ? [gscPlatformLabel(platformProperty.platform), platformProperty.handle || siteUrl].join(' · ') : siteUrl,
      })),
  })
  const site = website ?? saved.data?.siteUrl
  const properties: Property[] = [...(site ? [{ id: '', label: site.replace(/^sc-domain:/, '') }] : []), ...(accounts.data ?? [])]

  /** Fixes the last day of the presets. Google adds one a day, so a new choice looks again. */
  function ask(again = false) {
    setAsked(({ times }) => ({ finalDay: lastFinalDay(), times: again ? times + 1 : times }))
  }
  function pick(change: Partial<Choice>) {
    const next = { ...choice, ...change }
    if (gscReportValidationError({ ...next, dimension: GscReportDimensions.page })) next.type = GscReportTypes.web
    if (next.range && next.range.from < GSC_AI_START_DATE && (next.scope === GscReportScopes.generativeAi || !canAskGoogle)) next.range = null
    if (breakdown !== 'properties' && gscReportValidationError({ ...next, dimension: breakdown })) setBreakdown(GscReportDimensions.page)
    setChoice(next)
    ask()
  }

  return {
    projectName, website, canAskGoogle, asksGoogle, needsProperty, properties, accounts, onPropertyMenu,
    choice, pick, breakdown, setBreakdown, request,
    figures: asksGoogle ? live : saved, rows: asksGoogle ? liveRows : savedRows,
    /** Runs when the report opens. Without a website only an account can be shown, so their list is read at once. */
    start() {
      ask()
      if (canAskGoogle && !website) setWantsAccounts(true)
    },
    refresh: () => ask(true),
  }
}
type GscAiPerformanceState = ReturnType<typeof useGscAiPerformance>

/** Said of figures that Google answered for just now, and of the demo's made-up ones in their place. */
const liveLabel = () => isPublicDemo() ? 'Sample' : 'Live'

/** The dates on screen, for the line under the page title. */
export function gscAiPerformanceLine({ asksGoogle, figures, request }: GscAiPerformanceState): (string | false | null)[] {
  const dates = figures.data ?? (asksGoogle ? request : null)
  return [
    asksGoogle && liveLabel(),
    dates?.startDate && dates.endDate ? trendSpanLabel({ date: dates.startDate }, { date: dates.endDate }) : null,
  ]
}

const presetLabel = (preset: string) => preset === 'all' ? `Since ${formatChartDateLabel(GSC_AI_START_DATE)}` : formatPeriodPresetLabel(preset)

export function GscAiPerformanceTools({ report }: { report: GscAiPerformanceState }) {
  const { choice, pick, canAskGoogle, asksGoogle, needsProperty, figures } = report
  return <>
    {asksGoogle && (
      <Button type="button" variant="outline" size="icon" className="size-10 rounded-lg" aria-label="Refresh report" title="Refresh report"
        disabled={needsProperty || figures.isFetching} onClick={report.refresh}>
        <RefreshCw className="size-4" aria-hidden="true" />
      </Button>
    )}
    <PeriodMenu presets={PERIODS} value={choice.range ? null : choice.preset} label="AI performance time period" formatPreset={presetLabel}
      onChange={preset => pick({ preset, range: null })}
      allowCustomRange from={choice.range?.from} to={choice.range?.to}
      minDate={choice.scope === GscReportScopes.generativeAi || !canAskGoogle ? GSC_AI_START_DATE : undefined}
      onCustomRangeChange={range => pick({ range })} />
  </>
}

export function GscAiPerformance({ connected, report }: {
  /** Search Console is connected, so the next sync can bring figures. */
  connected: boolean
  report: GscAiPerformanceState
}) {
  const { choice, pick, canAskGoogle, asksGoogle, needsProperty, properties, accounts, figures } = report
  const [metric, setMetric] = useState('clicks')
  const [showTrend, setShowTrend] = useState(true)
  const types = canAskGoogle ? gscReportTypeSchema.options : gscAiReportTypeSchema.options
  const accountsNote = accounts.isFetching ? 'Loading social and video accounts…'
    : accounts.data?.length === 0 ? 'No social or video accounts in Search Console.' : undefined
  const { data } = figures
  const dates = data?.startDate && data.endDate ? { startDate: data.startDate, endDate: data.endDate } : null
  return (
    <div className="space-y-10">
      <h2 className="sr-only">AI performance</h2>
      <div className="flex flex-wrap items-center gap-3">
        {canAskGoogle && (
          <ChoiceMenu label={needsProperty && accounts.isPending ? 'Loading properties…' : 'Choose a property'} value={needsProperty ? 'none' : choice.siteUrl}
            options={properties.map(property => ({ value: property.id, label: property.label }))} onChange={siteUrl => pick({ siteUrl })}
            onOpenChange={report.onPropertyMenu} note={accountsNote} />
        )}
        {/* A screen reader moves between the choices of a menu and passes over its note. */}
        {canAskGoogle && <p role="status" className="sr-only">{accountsNote}</p>}
        <SegmentedRadioGroup label="Traffic" value={choice.scope} onChange={scope => pick({ scope })}
          options={[{ value: GscReportScopes.generativeAi, label: 'Generative AI' }, { value: GscReportScopes.overall, label: 'Overall traffic' }]} />
        <ChoiceMenu label="Search type" value={choice.type} onChange={type => pick({ type })}
          options={types.filter(type => !gscReportValidationError({ scope: choice.scope, type, dimension: GscReportDimensions.page }))
            .map(type => ({ value: type, label: TYPE_LABELS[type] }))} />
      </div>
      {accounts.isError && <FailedReads reads={[accounts]}>Could not load platform properties.</FailedReads>}
      {needsProperty ? accounts.isSuccess && (
        <EmptyState as="h3" title={properties.length ? 'Choose a property' : 'No property to show'}>
          {properties.length ? 'Pick a social or video account above to see its performance.' : 'Choose the website of this project first, or verify a social or video account in Search Console.'}
        </EmptyState>
      ) : figures.isPending ? <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading Google performance…</p> : null}
      {figures.isError && <FailedReads reads={[figures]}>{asksGoogle ? extractErrorMessage(figures.error) : 'Could not load AI performance.'}</FailedReads>}
      {!data ? null
        : 'saved' in data && !data.saved ? (
          <EmptyState as="h3" title="No AI performance yet">
            {connected ? 'Google’s figures arrive with the next Google sync.' : 'Google’s figures arrive once Search Console is connected.'}
          </EmptyState>
        ) : !dates ? <EmptyState as="h3" title="No readings in this period">Choose a longer period or other dates.</EmptyState>
        : <>
          {data.dashboard
            ? <PerformanceChart dashboard={data.dashboard} report={data} dates={dates} metric={metric} onMetricChange={setMetric}
                help={[
                  isPublicDemo() ? 'Fictional sample data for the whole property.'
                    : 'Google’s final figures for the whole property, in Pacific time. A day appears two to three days later.',
                  'Web combines AI Overviews and AI Mode. Google gives no queries and no position for AI.',
                  choice.siteUrl && 'An account starts on the day Search Console verified it.',
                ].filter(Boolean).join(' ')}
                open={showTrend} setOpen={setShowTrend} refreshing={figures.isPlaceholderData} />
            : <p role="status" className="text-copy-15 text-secondary">The dashboard summary is unavailable. Breakdown results are shown below.</p>}
          <Breakdowns report={report} dashboard={data.dashboard} dates={dates} />
        </>}
    </div>
  )
}

function PerformanceChart({ dashboard, report, dates, help, metric: picked, onMetricChange, open, setOpen, refreshing }: {
  dashboard: Dashboard
  report: Pick<Report, 'scope' | 'type'>
  /** The first and the last day of the chart. A day Google left out stays a gap. */
  dates: Dates
  /** Where the figures come from, beside their name. */
  help: string
  /** One figure at a time, so the chart keeps one scale. */
  metric: string
  onMetricChange: (metric: string) => void
  /** The chart is unfolded. */
  open: boolean
  setOpen: (open: boolean) => void
  refreshing: boolean
}) {
  const { totals, daily, overall, clickShare, impressionShare } = dashboard
  if (!totals && !daily.length) return <EmptyState as="h3" title="No performance data">Google returned nothing for these choices. Try a longer period or another search type.</EmptyState>
  const ai = report.scope === GscReportScopes.generativeAi
  const hasPosition = !ai && (totals?.position != null || daily.some(day => day.position !== null))
  const metrics = GSC_CHART_METRICS.filter(m => m.key !== 'position' || hasPosition)
  const available = metrics.filter(m => daily.some(day => day[m.key] !== null))
  const shown = available.find(m => m.key === picked) ?? available[0]
  const groups: TrendCardGroup[] = [{
    key: 'traffic', label: ai ? 'Generative AI' : 'Overall traffic', help,
    figures: metrics.map(m => {
      const value = totals?.[m.key]
      const exact = value == null ? 'Not recorded' : m.format(value)
      const compact = value != null && (m.key === 'clicks' || m.key === 'impressions') && value >= 100_000
      return {
        key: m.key, label: m.label, value: compact ? compactCount.format(value) : exact,
        exactValue: exact, spokenValue: exact, stateValue: value == null,
        interactive: daily.length > 1, disabled: !available.includes(m),
      }
    }),
  }]
  const shareLabel = `AI share of ${TYPE_LABELS[report.type]} traffic`
  const byDate = new Map(daily.map(day => [day.date, day]))
  const chartRows = calendarDateRange(dates.startDate, dates.endDate, Math.max(GSC_DASHBOARD_MAX_DAYS, daily.length)).map(date => byDate.get(date) ?? { date })
  return (
    <div className={ai ? 'grid gap-10 wide:grid-cols-[minmax(0,1fr)_280px]' : undefined}>
      <TrendCard variant="v8" name="Google performance" mode="compare" selected={shown ? [shown.key] : []} groups={groups}
        onSelect={onMetricChange} refreshing={refreshing}
        controls={<TrendToggle expanded={open} onChange={setOpen} />}
        chart={!open ? null : daily.length < 2 || !shown
          ? <p className="grid min-h-[280px] place-items-center text-center text-copy-15 text-secondary">{daily.length ? `Only ${formatChartDateLabel(daily[0]!.date)} has data. Choose a longer period to see a trend.` : 'Daily readings are unavailable for this period.'}</p>
          : <MultiAxisTrendChart height={336} data={chartRows} xKey="date" xTickFormatter={formatChartDateTick} labelFormatter={formatChartDateLabel}
              ariaLabel="Daily Google performance" series={[{
                dataKey: shown.key, label: shown.label, color: 'var(--you)', axisId: shown.key, inverted: shown.inverted, formatValue: shown.format,
                formatTick: shown.key === 'clicks' || shown.key === 'impressions' ? value => value >= 1_000 ? compactCount.format(value) : shown.format(value) : undefined,
                showPoints: daily.length < chartRows.length || daily.some(day => day[shown.key] === null),
              }]} />}
      />
      {ai && (
        <div className={cn('space-y-4 transition-opacity', refreshing && 'opacity-60')}>
          <div className="flex items-center gap-1.5">
            <h3 className="text-heading-18 text-primary">{shareLabel}</h3>
            <InfoTooltip text="Overall traffic includes AI. Each share compares AI with all traffic for this property, search type and period." />
          </div>
          <ReportFacts label={shareLabel} items={[
            {
              label: 'Click share', fraction: clickShare,
              value: clickShare == null ? 'Unavailable' : formatPercent(clickShare, 'fraction'),
              detail: clickShare != null && overall ? `of ${overall.clicks.toLocaleString()} clicks` : 'No comparable total',
            },
            {
              label: 'Impression share', fraction: impressionShare,
              value: impressionShare == null ? 'Unavailable' : formatPercent(impressionShare, 'fraction'),
              detail: impressionShare != null && overall ? `of ${overall.impressions.toLocaleString()} impressions` : 'No comparable total',
            },
          ]} />
        </div>
      )}
    </div>
  )
}

/** The same traffic by page, country, device, query or day, and beside the reader's other properties. */
function Breakdowns({ report, dashboard, dates }: { report: GscAiPerformanceState; dashboard: Dashboard | undefined; dates: Dates }) {
  const id = useId()
  const [find, setFind] = useState('')
  const { projectName, website, asksGoogle, properties, choice, request, breakdown, setBreakdown, rows } = report
  const tabs: CountTab<Breakdown>[] = (Object.keys(BREAKDOWNS) as GscReportDimension[])
    .filter(dimension => !gscReportValidationError({ ...choice, dimension }))
    .map(dimension => ({ key: dimension, label: BREAKDOWNS[dimension].tab }))
  if (properties.length > 1) tabs.push({ key: 'properties', label: 'Compare properties' })
  // Days and the total are in the figures above, so the two can never disagree.
  const inFigures = breakdown === GscReportDimensions.date ? dashboard?.daily.map(day => ({ ...day, key: day.date })) ?? []
    : breakdown === GscReportDimensions.total ? (dashboard?.totals ? [{ ...dashboard.totals, key: null }] : []) : null
  // The rows of the last breakdown stay loaded until those of this one arrive.
  const loaded = rows.data?.dimension === breakdown ? rows.data : undefined
  const label = [asksGoogle && liveLabel(), 'Search Console report'].filter(Boolean).join(' ')
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CountTabs id={id} label="Performance breakdown" tabs={tabs} value={breakdown} menuOnPhone
          onChange={next => { setBreakdown(next); setFind('') }} />
        {breakdown !== 'properties' && breakdown !== GscReportDimensions.total && (
          <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
            {find && <Button type="button" size="lg" variant="ghost" onClick={() => setFind('')}>Clear filters</Button>}
            <DataTableSearch label="Search loaded results" placeholder={`Find a ${BREAKDOWNS[breakdown].row.toLowerCase()}`} value={find} onChange={setFind} />
          </div>
        )}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${breakdown}`}>
        {properties.length > 1 && <PropertyComparison project={projectName} website={website} request={{ ...request, ...dates }}
          properties={properties} totals={dashboard?.totals ?? null} hidden={breakdown !== 'properties'} />}
        {breakdown === 'properties' ? null
          : inFigures ? <BreakdownRows key={breakdown} rows={inFigures} dimension={breakdown} find={find} label={label} />
          : !loaded ? rows.isError
            ? <FailedReads reads={[rows]}>{asksGoogle ? extractErrorMessage(rows.error) : 'Could not load these rows.'}</FailedReads>
            : <p role="status" className="py-6 text-copy-15 text-secondary">Loading results…</p>
          : 'saved' in loaded ? (
            <div className={cn('transition-opacity', rows.isPlaceholderData && 'opacity-60')}>
              <BreakdownRows key={breakdown} rows={loaded.rows} dimension={breakdown} find={find} label={label}
                itemLabel={BREAKDOWNS[breakdown].tab.toLowerCase()} note={savedRowsNote(loaded)} />
            </div>
          ) : (
            <LiveRows key={`${breakdown} ${rows.dataUpdatedAt}`} project={projectName} website={website} request={request} dimension={breakdown} initial={loaded}>
              {live => <BreakdownRows rows={live} dimension={breakdown} find={find} label={label} />}
            </LiveRows>
          )}
      </div>
    </div>
  )
}

/** Says what the rows leave out: those past the most clicked, and the days before queries were collected. */
function savedRowsNote({ dimension, rows, totalRows, rowsFrom, startDate }: GscAiPerformanceDto): string {
  return [
    totalRows > rows.length && `The ${rows.length} ${BREAKDOWNS[dimension].tab.toLowerCase()} with the most clicks of ${totalRows.toLocaleString('en-US')}. Search and sorting cover these.`,
    rowsFrom && startDate && rowsFrom > startDate && `Queries start ${formatChartDateLabel(rowsFrom)}.`,
  ].filter(Boolean).join(' ')
}

type Row = Report['rows'][number]
function BreakdownRows({ rows, dimension, find, label, itemLabel = 'rows', note }: {
  rows: Row[]
  dimension: GscReportDimension
  /** What the reader typed into the search beside the tabs. */
  find: string
  label: string
  itemLabel?: string
  note?: string
}) {
  const columns: ReportColumn<Row>[] = [
    {
      key: 'key', label: BREAKDOWNS[dimension].row, value: row => row.key,
      render: row => {
        const href = dimension === GscReportDimensions.page && safeExternalUrl(row.key)
        return href
          ? <a className="underline-offset-4 hover:underline" href={href} target="_blank" rel="noopener noreferrer"><PageAddress url={href} /></a>
          : <MiddleTruncatedText value={row.key ?? 'Total'} />
      },
    },
    ...GSC_CHART_METRICS.filter(metric => metric.key !== 'position' || rows.some(row => row.position != null)).map((metric): ReportColumn<Row> => ({
      key: metric.key, label: metric.label, title: metric.title, number: true, first: metric.inverted ? 'asc' : 'desc', width: 'w-[124px]', value: row => row[metric.key],
      render: row => {
        const value = row[metric.key]
        return value == null ? 'Unavailable' : metric.format(value)
      },
    })),
  ]
  const table = useReportTable(rows.filter(row => matchesSearch(urlSearchText(row.key ?? ''), find)), columns)
  if (!table.totalRows) return <p role="status" className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{rows.length ? 'No matching results.' : 'No results for this breakdown.'}</p>
  return <ReportRows table={table} label={label} itemLabel={itemLabel} rowKey={(row, index) => JSON.stringify([row.key, index])} note={note || undefined} />
}

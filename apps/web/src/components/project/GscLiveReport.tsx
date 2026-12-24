import { useId, useRef, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import {
  GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, GscReportDimensions, GscReportScopes, GscReportTypes,
  calendarDateRange, formatPercent, gscPlatformLabel, gscReportTypeSchema,
  gscReportValidationError, isGscPlatformProperty, isoDateDaysBeforeInTimeZone, shiftIsoCalendarDate,
  type GscReportDimension, type GscReportDto, type GscReportParams, type GscReportType,
} from '@canonry/canonry-contracts'
import { fetchGoogleProperties, fetchGscReport, isPublicDemo } from '../../api.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { MultiAxisTrendChart, formatChartDateLabel, formatChartDateTick } from '../shared/ChartPrimitives.js'
import { ChoiceMenu } from '../shared/ChoiceMenu.js'
import { DataTableSearch, DEFAULT_TABLE_PAGE_SIZE, matchesSearch, MiddleTruncatedText, urlSearchText } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { FailedReads } from '../shared/FailedReads.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { TrendCard, trendSpanLabel, type TrendCardGroup } from '../shared/TrendCard.js'
import { CountTabs, type CountTab } from '../shared/CountTabs.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Button } from '../ui/button.js'
import { ReportFacts } from '../shared/ReportFacts.js'
import { PageHead } from './page-head.js'
import { PageAddress, ReportRows, TrendToggle, useReportTable, type ReportColumn } from './GscReportTable.js'
import { GSC_CHART_METRICS } from './gsc-chart-metrics.js'

const TYPE_LABELS: Record<GscReportType, string> = {
  web: 'Web', webMultimodal: 'Multimodal search', discover: 'Discover',
  googleNews: 'Google News', news: 'News tab', video: 'Videos', image: 'Images',
}
const DIMENSIONS = [
  [GscReportDimensions.page, 'Pages'], [GscReportDimensions.country, 'Countries'],
  [GscReportDimensions.device, 'Devices'], [GscReportDimensions.query, 'Queries'],
  [GscReportDimensions.date, 'Dates'], [GscReportDimensions.total, 'Total'],
] as const
const HEADINGS: Record<GscReportDimension, string> = {
  page: 'Page', country: 'Country', device: 'Device', query: 'Query', date: 'Date', total: 'Period',
}
const PERIODS = ['7d', '28d', '90d'] as const
type Period = (typeof PERIODS)[number]
type Selection = Required<Pick<GscReportParams, 'scope' | 'type' | 'startDate' | 'endDate'>> & { siteUrl: string }
type Property = { id: string; label: string }
type Dashboard = NonNullable<GscReportDto['dashboard']>
type BreakdownDimension = GscReportDimension | 'properties'
type DashboardRequest = Selection & { dimension: GscReportDimension }
const liveRead = { networkMode: 'always', retry: false, gcTime: 1_000, meta: { skipGlobalErrorToast: true } } as const
// One figure at a time, so the chart keeps one scale.
const DEFAULT_METRICS = ['clicks']
const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

function dates(period: Period) {
  const endDate = isoDateDaysBeforeInTimeZone(new Date().toISOString(), 3, 'America/Los_Angeles')
  return { startDate: shiftIsoCalendarDate(endDate, 1 - Number.parseInt(period, 10)), endDate }
}

function requestFor({ siteUrl, ...filters }: Selection): GscReportParams {
  return { ...filters, ...(siteUrl ? { siteUrl } : {}), limit: DEFAULT_TABLE_PAGE_SIZE, offset: 0 }
}

// A website can be reconnected in another tab. Never label its new readings with
// the property selected when this dashboard opened.
async function readReport(project: string, params: GscReportParams, website?: string | null) {
  const result = await fetchGscReport(project, params)
  if (result.siteUrl !== (params.siteUrl || website)) throw new Error('The connected property changed. Reload this page.')
  return result
}

type GoogleReport = 'performance' | 'coverage' | 'sitemaps' | 'inspections' | 'ai'

export function GscLiveReport({ projectName, website, domain, enabled, tools, children }: {
  projectName: string
  website?: string | null
  /** The connected site, named under the page title. */
  domain?: string
  enabled: boolean
  /** The period menu of the report on screen, at the end of the row of reports. */
  tools?: (tab: GoogleReport) => ReactNode
  children: (tab: GoogleReport) => ReactNode
}) {
  const id = useId()
  const [tab, setTab] = useState<GoogleReport>('performance')
  const [showTrend, setShowTrend] = useState(true)
  const reports: [GoogleReport, string][] = [['performance', 'Performance']]
  if (enabled) reports.push(['ai', 'AI performance'])
  reports.push(['coverage', 'Index coverage'])
  if (!isPublicDemo()) reports.push(['sitemaps', 'Sitemaps'])
  reports.push(['inspections', 'Inspections'])
  // `null` for dates of the reader's own.
  const [period, setPeriod] = useState<Period | null>('28d')
  const [filters, setFilters] = useState<Selection>(() => ({
    ...dates('28d'), scope: GscReportScopes.generativeAi, type: GscReportTypes.web, siteUrl: '',
  }))
  const [metrics, setMetrics] = useState(DEFAULT_METRICS)
  const [dimension, setDimension] = useState<BreakdownDimension>(GscReportDimensions.page)
  const platforms = useMutation({
    ...liveRead,
    mutationFn: async () => (await fetchGoogleProperties(projectName)).sites
      .filter(site => isGscPlatformProperty(site.siteUrl))
      .map(({ siteUrl, platformProperty }) => ({
        id: siteUrl, label: platformProperty ? [gscPlatformLabel(platformProperty.platform), platformProperty.handle || siteUrl].join(' · ') : siteUrl,
      })),
  })
  const report = useMutation({
    ...liveRead,
    mutationFn: ({ dimension, ...selection }: DashboardRequest) => readReport(projectName, {
      ...requestFor(selection), dimension, view: 'dashboard',
    }, website),
  })

  const properties = [
    ...(website ? [{ id: '', label: website.replace(/^sc-domain:/, '') }] : []),
    ...(platforms.data ?? []),
  ]
  const result = report.data
  function load(change: Partial<Selection> = {}) {
    const next = { ...filters, ...(period ? dates(period) : {}), ...change }
    if (gscReportValidationError({ ...next, dimension: GscReportDimensions.page })) next.type = GscReportTypes.web
    if (next.scope === GscReportScopes.generativeAi && next.startDate < GSC_AI_START_DATE) {
      Object.assign(next, dates('28d'))
      setPeriod('28d')
    }
    const nextDimension = dimension === 'properties' && properties.length > 1 ? dimension
      : dimension === 'properties' || gscReportValidationError({ ...next, dimension }) ? GscReportDimensions.page
        : dimension
    setDimension(nextDimension)
    setFilters(next)
    // A new mutation detaches the previous observer, including on a rapid A → B → A switch.
    if (next.siteUrl || website) report.mutate({
      ...next, dimension: nextDimension === 'properties' ? GscReportDimensions.page : nextDimension,
    })
  }

  function selectReport(next: GoogleReport) {
    setTab(next)
    if (next === 'ai' && enabled) {
      if (platforms.isIdle) platforms.mutate()
      if (report.isIdle && website) load()
    }
  }

  const ai = tab === 'ai'
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <WorkspaceTabs id={id} label="Google reports" options={reports} value={tab} onChange={selectReport} menuOnPhone />
        <div className="flex flex-wrap items-center gap-3">
          {ai ? <>
            <Button type="button" variant="outline" size="icon" className="size-10 rounded-lg" aria-label="Refresh report" title="Refresh report"
              disabled={report.isPending || (!website && !filters.siteUrl)} onClick={() => load()}>
              <RefreshCw className="size-4" aria-hidden="true" />
            </Button>
            <PeriodMenu presets={PERIODS} value={period} label="AI performance time period"
              onChange={next => { setPeriod(next); load(dates(next)) }}
              allowCustomRange from={period ? undefined : filters.startDate} to={period ? undefined : filters.endDate}
              minDate={filters.scope === GscReportScopes.generativeAi ? GSC_AI_START_DATE : undefined}
              onCustomRangeChange={range => { setPeriod(null); load({ startDate: range.from, endDate: range.to }) }} />
          </> : tools?.(tab)}
        </div>
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`}>
        {ai && <PageHead line={[domain, 'Google Search Console', isPublicDemo() ? 'Sample' : 'Live', trendSpanLabel({ date: filters.startDate }, { date: filters.endDate })]} />}
        {children(tab)}
        {enabled && !platforms.isIdle && <div hidden={!ai} className="space-y-10">
          <h2 className="sr-only">AI performance</h2>
          <div className="flex flex-wrap items-center gap-3">
            <ChoiceMenu label={platforms.isPending ? 'Loading properties…' : 'Choose a property'} value={!website && !filters.siteUrl ? 'none' : filters.siteUrl}
              options={properties.map(p => ({ value: p.id, label: p.label }))} onChange={siteUrl => load({ siteUrl })} />
            <SegmentedRadioGroup label="Traffic" value={filters.scope} onChange={scope => load({ scope })}
              options={[{ value: GscReportScopes.generativeAi, label: 'Generative AI' }, { value: GscReportScopes.overall, label: 'Overall traffic' }]} />
            <ChoiceMenu label="Search type" value={filters.type} onChange={type => load({ type })}
              options={gscReportTypeSchema.options.filter(type => !gscReportValidationError({ scope: filters.scope, type, dimension: GscReportDimensions.page }))
                .map(type => ({ value: type, label: TYPE_LABELS[type] }))} />
            <InfoTooltip text={isPublicDemo()
              ? 'Fictional sample data for the whole property. Presets end three days ago. AI Overviews and AI Mode are combined in Web. AI reports omit queries and position.'
              : 'Finalized Google data for the whole property, in Pacific time. Presets end three days ago. AI Overviews and AI Mode are combined in Web. Google omits queries and position for AI. Platform history starts at verification.'} />
          </div>
          {platforms.isError && <FailedReads reads={[{ refetch: () => platforms.mutate() }]}>Could not load platform properties.</FailedReads>}
          {!website && !filters.siteUrl && platforms.isSuccess && <EmptyState as="h3" title={properties.length ? 'Choose a property' : 'No property to show'}>
            {properties.length ? 'Pick a social or video account above to see its performance.' : 'Select a website in Setup below, or verify a social or video account in Search Console.'}
          </EmptyState>}
          {report.isPending && <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading Google performance…</p>}
          {report.isError && <FailedReads reads={[{ refetch: () => load() }]}>{extractErrorMessage(report.error)}</FailedReads>}
          {result && <>
            {result.dashboard
              ? <PerformanceChart dashboard={result.dashboard} report={result} selection={metrics} onSelectionChange={setMetrics} open={showTrend} setOpen={setShowTrend} />
              : <p role="status" className="text-copy-15 text-secondary">The dashboard summary is unavailable. Breakdown results are shown below.</p>}
            <Breakdown project={projectName} website={website} properties={properties} filters={filters}
              initial={result} dimension={dimension} setDimension={setDimension} />
          </>}
        </div>}
      </div>
    </>
  )
}

function PerformanceChart({ dashboard, report, selection, onSelectionChange, open, setOpen }: {
  dashboard: Dashboard
  report: GscReportDto
  selection: string[]
  onSelectionChange: (metrics: string[]) => void
  /** The chart is unfolded. */
  open: boolean
  setOpen: (open: boolean) => void
}) {
  const { totals, daily, overall, clickShare, impressionShare } = dashboard
  if (!totals && !daily.length) return <EmptyState as="h3" title="No performance data">Google returned nothing for these choices. Try a longer period or another search type.</EmptyState>
  const ai = report.scope === GscReportScopes.generativeAi
  const hasPosition = !ai && (totals?.position != null || daily.some(day => day.position !== null))
  const metrics = GSC_CHART_METRICS.filter(m => m.key !== 'position' || hasPosition)
  const available = metrics.filter(metric => daily.some(day => day[metric.key] !== null))
  const visibleSelection = selection.filter(key => available.some(metric => metric.key === key)).slice(0, 1)
  const selected = visibleSelection.length || !available.length ? visibleSelection : [available[0]!.key]
  const groups: TrendCardGroup[] = [{
    key: 'traffic', label: ai ? 'Generative AI' : 'Overall traffic',
    figures: metrics.map(m => {
      const value = totals?.[m.key]
      const exact = value == null ? 'Not recorded' : m.format(value)
      const compact = value != null && (m.key === 'clicks' || m.key === 'impressions') && value >= 100_000
      return {
        key: m.key, label: m.label, value: compact ? compactCount.format(value) : exact,
        exactValue: exact, spokenValue: exact, stateValue: value == null,
        interactive: daily.length > 1, disabled: !daily.some(day => day[m.key] !== null),
      }
    }),
  }]
  const shareLabel = `AI share of ${TYPE_LABELS[report.type]} traffic`
  const byDate = new Map(daily.map(day => [day.date, day]))
  const chartRows = calendarDateRange(report.startDate, report.endDate, GSC_DASHBOARD_MAX_DAYS).map(date => byDate.get(date) ?? { date })
  return (
    <div className={ai ? 'grid gap-10 wide:grid-cols-[minmax(0,1fr)_280px]' : undefined}>
      <TrendCard variant="v8" name="Google performance" mode="compare" selected={selected} groups={groups}
        onSelect={key => onSelectionChange([key])}
        controls={<TrendToggle expanded={open} onChange={setOpen} />}
        chart={!open ? null : daily.length < 2
          ? <p className="grid min-h-[280px] place-items-center text-center text-copy-15 text-secondary">{daily.length ? `Only ${formatChartDateLabel(daily[0]!.date)} has data. Choose a longer period to see a trend.` : 'Daily readings are unavailable for this period.'}</p>
          : <MultiAxisTrendChart height={336} data={chartRows} xKey="date" xTickFormatter={formatChartDateTick} labelFormatter={formatChartDateLabel}
              ariaLabel="Daily Google performance" series={metrics.filter(m => selected.includes(m.key)).map(m => ({
                dataKey: m.key, label: m.label, color: 'var(--you)', axisId: m.key, inverted: m.inverted, formatValue: m.format,
                formatTick: m.key === 'clicks' || m.key === 'impressions' ? value => value >= 1_000 ? compactCount.format(value) : m.format(value) : undefined,
                showPoints: daily.length < chartRows.length || daily.some(day => day[m.key] === null),
              }))} />}
      />
      {ai && (
        <div className="space-y-4">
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

type BreakdownProps = { project: string; website?: string | null; filters: Selection }
function Breakdown({ project, website, filters, properties, initial, dimension, setDimension }: BreakdownProps & {
  properties: Property[]
  initial: GscReportDto
  dimension: BreakdownDimension
  setDimension: (dimension: BreakdownDimension) => void
}) {
  const id = useId()
  const [find, setFind] = useState('')
  const rows = useMutation({
    ...liveRead, mutationFn: (params: GscReportParams) => readReport(project, params, website),
  })
  const options: CountTab<GscReportDimension | 'properties'>[] = DIMENSIONS
    .filter(([key]) => !gscReportValidationError({ ...filters, dimension: key }))
    .map(([key, label]) => ({ key, label }))
  if (properties.length > 1) options.push({ key: 'properties', label: 'Compare properties' })

  // The date and total tabs are exact views of the chart response. Reuse
  // them so an intervening Google update cannot make the two disagree.
  const { dashboard } = initial
  function show(next: typeof dimension) {
    setDimension(next)
    setFind('')
    if (next === 'properties' || next === initial.dimension || (dashboard && (next === GscReportDimensions.date || next === GscReportDimensions.total))) {
      rows.reset()
    } else {
      rows.mutate({ ...requestFor(filters), dimension: next })
    }
  }
  const result = dimension === GscReportDimensions.date && dashboard
    ? { rows: dashboard.daily.map(day => ({ ...day, key: day.date })), nextOffset: null }
    : dimension === GscReportDimensions.total && dashboard
      ? { rows: dashboard.totals ? [{ ...dashboard.totals, key: null }] : [], nextOffset: null }
      : rows.isIdle ? initial : rows.data
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CountTabs id={id} label="Performance breakdown" tabs={options} value={dimension} menuOnPhone
          onChange={next => { if (next !== dimension) show(next) }} />
        {dimension !== 'properties' && dimension !== GscReportDimensions.total && (
          <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
            {find && <Button type="button" size="lg" variant="ghost" onClick={() => setFind('')}>Clear filters</Button>}
            <DataTableSearch className="max-sm:w-full" label="Search loaded results" placeholder={`Find a ${HEADINGS[dimension].toLowerCase()}`} value={find} onChange={setFind} />
          </div>
        )}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${dimension}`}>
        {properties.length > 1 && (
          <div className="stack-table overflow-x-auto" hidden={dimension !== 'properties'}>
            <table aria-label="Property comparison" className="w-full table-fixed border-collapse text-copy-15">
              <thead><tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary [&_th]:h-11 [&_th]:pr-4 [&_th]:font-normal">
                <th scope="col">Property</th>
                <th scope="col" className="w-[124px]">Clicks</th>
                <th scope="col" className="w-[124px]" title="Impressions in Search Console">Times shown</th>
                <th scope="col" className="w-[124px]" title="CTR: clicks out of times shown">Click rate</th>
              </tr></thead>
              <tbody>{properties.map(property => <ComparisonRow key={property.id} property={property} project={project}
                website={website} filters={filters} dashboard={initial.dashboard} />)}</tbody>
            </table>
          </div>
        )}
        {dimension === 'properties' ? null : rows.isPending ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading results…</p>
          : rows.isError ? <FailedReads reads={[{ refetch: () => show(dimension) }]}>{extractErrorMessage(rows.error)}</FailedReads>
          : result && <LiveRows key={dimension} project={project} website={website} filters={filters} initial={result} dimension={dimension} find={find} />}
      </div>
    </div>
  )
}

// Google returns a cursor without a result count. Load additional rows only on
// request, then sort and paginate the entire loaded set without another read.
function LiveRows({ project, website, filters, initial, dimension, find }: BreakdownProps & {
  initial: Pick<GscReportDto, 'rows' | 'nextOffset'>
  dimension: GscReportDimension
  /** What the reader typed into the search beside the tabs. */
  find: string
}) {
  const [loaded, setLoaded] = useState(initial)
  const more = useMutation({
    ...liveRead,
    mutationFn: (offset: number) => readReport(project, { ...requestFor(filters), dimension, offset }, website),
    onSuccess: result => setLoaded(current => ({ rows: [...current.rows, ...result.rows], nextOffset: result.nextOffset })),
  })
  type Row = GscReportDto['rows'][number]
  const columns: ReportColumn<Row>[] = [
    {
      key: 'key', label: HEADINGS[dimension], value: row => row.key,
      render: row => {
        const href = dimension === GscReportDimensions.page && safeExternalUrl(row.key)
        return href
          ? <a className="underline-offset-4 hover:underline" href={href} target="_blank" rel="noopener noreferrer"><PageAddress url={href} /></a>
          : <MiddleTruncatedText value={row.key ?? 'Total'} />
      },
    },
    ...GSC_CHART_METRICS.filter(metric => metric.key !== 'position' || loaded.rows.some(row => row.position != null)).map((metric): ReportColumn<Row> => ({
      key: metric.key, label: metric.label, title: metric.title, number: true, first: metric.inverted ? 'asc' : 'desc', width: 'w-[124px]', value: row => row[metric.key],
      render: row => {
        const value = row[metric.key]
        return value == null ? 'Unavailable' : metric.format(value)
      },
    })),
  ]
  const table = useReportTable(loaded.rows.filter(row => matchesSearch(urlSearchText(row.key ?? ''), find)), columns)
  if (!loaded.rows.length) return <p role="status" className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">No results for this breakdown.</p>
  const partial = loaded.nextOffset != null
  return (
    <div className="space-y-4">
      {table.totalRows ? <div>
        <ReportRows table={table} label={isPublicDemo() ? 'Sample Search Console report' : 'Live Search Console report'} itemLabel="rows"
          rowKey={(row, index) => JSON.stringify([row.key, index])} />
      </div> : <p role="status" className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">No matching results.</p>}
      {partial && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" size="lg" disabled={more.isPending}
            onClick={() => { if (loaded.nextOffset != null) more.mutate(loaded.nextOffset) }}>
            {more.isPending ? 'Loading…' : more.isError ? 'Retry' : 'Load more from Google'}
          </Button>
          <span className="text-copy-14 tabular-nums text-secondary">Search and sorting cover the {loaded.rows.length.toLocaleString()} loaded rows. Google has more.</span>
        </div>
      )}
      {more.isError && <p role="alert" className="text-copy-14 text-negative">{extractErrorMessage(more.error)}</p>}
    </div>
  )
}

function MetricCells({ values }: { values: NonNullable<Dashboard['totals']> }) {
  return <>
    <td data-label="Clicks" className="pr-4 tabular-nums">{values.clicks.toLocaleString()}</td>
    <td data-label="Times shown" className="pr-4 tabular-nums">{values.impressions.toLocaleString()}</td>
    <td data-label="Click rate" className="pr-4 tabular-nums">{formatPercent(values.ctr, 'fraction')}</td>
  </>
}

// Each additional property needs its own explicit read. Accounts can have many
// unrelated profiles, so opening the comparison never fans out across them.
function ComparisonRow({ property, project, website, filters, dashboard }: BreakdownProps & {
  property: Property; dashboard: Dashboard | undefined
}) {
  const label = useRef<HTMLTableCellElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const comparison = useMutation({
    ...liveRead, mutationFn: () => readReport(project, {
      ...requestFor({ ...filters, siteUrl: property.id }), dimension: GscReportDimensions.total, limit: 1,
    }, website),
    onSuccess: () => {
      if (trigger.current?.ownerDocument.activeElement === trigger.current) label.current?.focus()
    },
  })
  const current = property.id === filters.siteUrl
  const values = current ? dashboard?.totals : comparison.data?.rows[0]
  return (
    <tr className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)">
      <td ref={label} tabIndex={-1} className="py-2 pr-4 font-medium text-primary [overflow-wrap:anywhere]">
        <MiddleTruncatedText value={property.label} />
        <span role="status" className="sr-only">{comparison.isSuccess && 'Comparison loaded'}</span>
      </td>
      {values ? <MetricCells values={values} /> : (
        <td className="text-copy-14 text-secondary" colSpan={3}>
          {current || comparison.isSuccess ? 'No data' : <>
            {comparison.isError && <span role="alert" className="mr-2 text-negative">{extractErrorMessage(comparison.error)}</span>}
            <Button ref={trigger} type="button" size="sm" variant="outline" aria-disabled={comparison.isPending}
              onClick={() => { if (!comparison.isPending) comparison.mutate() }}
              aria-label={`Compare ${property.label}`}>{comparison.isPending ? 'Loading…' : comparison.isError ? 'Retry' : 'Compare'}</Button>
          </>}
        </td>
      )}
    </tr>
  )
}

import { useId, useRef, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import {
  GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, GscReportDimensions, GscReportScopes, GscReportTypes,
  calendarDateRange, formatPercent, gscPlatformLabel, gscReportScopeSchema, gscReportTypeSchema,
  gscReportValidationError, isGscPlatformProperty, isoDateDaysBeforeInTimeZone, shiftIsoCalendarDate,
  type GscReportDimension, type GscReportDto, type GscReportParams, type GscReportType,
} from '@canonry/canonry-contracts'
import { fetchGoogleProperties, fetchGscReport, isPublicDemo } from '../../api.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { MultiAxisTrendChart, formatChartDateLabel, formatChartDateTick } from '../shared/ChartPrimitives.js'
import { DataTableSearch, DEFAULT_TABLE_PAGE_SIZE, MiddleTruncatedText, urlSearchText } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { MetricsWindowPicker } from '../shared/MetricsWindowPicker.js'
import { TrendCard, trendSpanLabel, type TrendCardGroup } from '../shared/TrendCard.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Button } from '../ui/button.js'
import { ReportFrame } from '../shared/ReportFrame.js'
import { ReportFacts } from '../shared/ReportFacts.js'
import { ReportRows, ReportPager, ReportSort, TrendToggle, useReportTable, type ReportColumn } from './GscReportTable.js'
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
const WINDOWS = ['7d', '28d', '90d', 'custom'] as const
type Period = (typeof WINDOWS)[number]
type Selection = Required<Pick<GscReportParams, 'scope' | 'type' | 'startDate' | 'endDate'>> & { siteUrl: string }
type Property = { id: string; label: string }
type Dashboard = NonNullable<GscReportDto['dashboard']>
type BreakdownDimension = GscReportDimension | 'properties'
type DashboardRequest = Selection & { dimension: GscReportDimension }
const liveRead = { networkMode: 'always', retry: false, gcTime: 1_000, meta: { skipGlobalErrorToast: true } } as const
// One figure at a time, so the chart keeps one scale.
const DEFAULT_METRICS = ['clicks']
const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const tabs = {
  className: 'flex flex-wrap gap-x-1 border-b border-default',
  tabClassName: 'project-subnav-link', activeTabClassName: 'project-subnav-link-active',
}
const select = 'setup-input h-10 min-w-0 max-w-full py-1 sm:h-9'

function dates(period: Exclude<Period, 'custom'>) {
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

export function GscLiveReport({ projectName, website, enabled, children }: {
  projectName: string; website?: string | null; enabled: boolean; children: (tab: GoogleReport) => ReactNode
}) {
  const id = useId()
  const [tab, setTab] = useState<GoogleReport>('performance')
  const [showTrend, setShowTrend] = useState(true)
  const reports: [GoogleReport, string][] = [['performance', 'Performance']]
  if (enabled) reports.push(['ai', 'AI performance'])
  reports.push(['coverage', 'Index coverage'])
  if (!isPublicDemo()) reports.push(['sitemaps', 'Sitemaps'])
  reports.push(['inspections', 'Inspections'])
  const [period, setPeriod] = useState<Period>('28d')
  const [filters, setFilters] = useState<Selection>(() => ({
    ...dates('28d'), scope: GscReportScopes.generativeAi, type: GscReportTypes.web, siteUrl: '',
  }))
  const [custom, setCustom] = useState(false)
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
    const next = { ...filters, ...(period === 'custom' ? {} : dates(period)), ...change }
    if (gscReportValidationError({ ...next, dimension: GscReportDimensions.page })) next.type = GscReportTypes.web
    if (next.scope === GscReportScopes.generativeAi && next.startDate < GSC_AI_START_DATE) {
      Object.assign(next, dates('28d'))
      setPeriod('28d')
    }
    const nextDimension = dimension === 'properties' && properties.length > 1 ? dimension
      : dimension === 'properties' || gscReportValidationError({ ...next, dimension }) ? GscReportDimensions.page
        : dimension
    setDimension(nextDimension)
    setCustom(false)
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

  return (
    <>
      <WorkspaceTabs {...tabs} className="hidden gap-x-2 border-b border-default md:flex md:flex-wrap"
        id={id} label="Google reports" options={reports} value={tab} onChange={selectReport} />
      <label className="flex items-center gap-3 text-label-13 text-secondary md:hidden">
        Report
        <select className={`${select} grow`} value={tab} onChange={event => {
          const choice = reports.find(([key]) => key === event.target.value)
          if (choice) selectReport(choice[0])
        }}>
          {reports.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`}>
        {children(tab)}
        {enabled && !platforms.isIdle && <div hidden={tab !== 'ai'}>
          <div className="min-w-0 pt-3" data-gsc-report>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="grid w-full min-w-0 items-center gap-2 min-[400px]:grid-cols-2 sm:flex sm:w-auto sm:flex-wrap">
                <select aria-label="Report property" className={`${select} min-[400px]:col-span-2 sm:max-w-xs`} value={filters.siteUrl}
                  onChange={event => load({ siteUrl: event.target.value })}>
                  {!website && <option disabled value="">{platforms.isPending ? 'Loading platforms…' : 'Select a platform'}</option>}
                  {properties.map(p => <option value={p.id} key={p.id}>{p.label}</option>)}
                </select>
                <select aria-label="Performance" className={select} value={filters.scope}
                  onChange={event => load({ scope: gscReportScopeSchema.parse(event.target.value) })}>
                  <option value={GscReportScopes.generativeAi}>Generative AI</option>
                  <option value={GscReportScopes.overall}>Overall traffic</option>
                </select>
                <select aria-label="Search type" className={select} value={filters.type}
                  onChange={event => load({ type: gscReportTypeSchema.parse(event.target.value) })}>
                  {gscReportTypeSchema.options.filter(type => !gscReportValidationError({ scope: filters.scope, type, dimension: GscReportDimensions.page }))
                    .map(type => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}
                </select>
              </div>
              <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto">
                <MetricsWindowPicker windows={WINDOWS} value={custom ? 'custom' : period} label="AI performance time period"
                  formatOption={w => w === 'custom' ? 'Custom' : w}
                  onChange={w => {
                    if (w === 'custom') { setCustom(!custom); return }
                    setPeriod(w)
                    load(dates(w))
                  }} />
                <Button type="button" variant="outline" size="sm" aria-label="Refresh report" title="Refresh report"
                  disabled={report.isPending || (!website && !filters.siteUrl)} onClick={() => load()}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
            {custom && <GscCustomPeriod range={filters} min={filters.scope === GscReportScopes.generativeAi ? GSC_AI_START_DATE : undefined} apply={range => { setPeriod('custom'); load(range) }} />}
            <div className="mt-2 flex flex-wrap items-center gap-1 text-label-13 text-secondary">
              {isPublicDemo() ? 'Sample' : 'Live'} · Property-wide · {trendSpanLabel({ date: filters.startDate }, { date: filters.endDate })}
              <InfoTooltip text={isPublicDemo()
                ? 'Fictional sample data. Presets end three days ago. AI Overviews and AI Mode are combined in Web. AI reports omit queries and position.'
                : 'Finalized Google data in Pacific time. Presets end three days ago. AI Overviews and AI Mode are combined in Web. Google omits queries and position for AI. Platform history starts at verification.'} />
              {result?.dashboard && <TrendToggle expanded={showTrend} onChange={setShowTrend} />}
            </div>
            {platforms.isError && <p role="alert" className="mt-3 text-copy-14 text-secondary">
              Could not load platform properties. <button className="text-link hover:underline" onClick={() => platforms.mutate()}>Retry platforms</button>
            </p>}
            {!website && !filters.siteUrl && platforms.isSuccess && <p role="status" className="mt-4 text-copy-14 text-secondary">
              {properties.length ? 'Choose a platform above to see its performance.' : 'Select a website in setup or verify a social or video account in Search Console.'}
            </p>}
            {report.isPending && <div role="status" className="mt-4 flex h-72 items-center justify-center rounded-md bg-surface-inset text-copy-14 text-secondary">Loading Google performance…</div>}
            {report.isError && <p role="alert" className="mt-4 text-copy-14 text-negative">{extractErrorMessage(report.error)} <button className="text-link hover:underline" onClick={() => load()}>Retry</button></p>}
            {result && <>
              {result.dashboard
                ? showTrend && <PerformanceChart dashboard={result.dashboard} report={result} selection={metrics} onSelectionChange={setMetrics} />
                : <p role="status" className="my-4 text-copy-14 text-secondary">The dashboard summary is unavailable. Breakdown results are shown below.</p>}
              <Breakdown project={projectName} website={website} properties={properties} filters={filters}
                initial={result} dimension={dimension} setDimension={setDimension} />
            </>}
          </div>
        </div>}
      </div>
    </>
  )
}

type DateRange = Pick<Selection, 'startDate' | 'endDate'>

export function GscCustomPeriod({ range, min, allowOpenRange = false, apply }: {
  range: DateRange
  min?: string
  allowOpenRange?: boolean
  apply: (range: DateRange) => void
}) {
  const [startDate, start] = useState(range.startDate)
  const [endDate, end] = useState(range.endDate)
  return (
    <form className="mt-3 flex flex-wrap items-end justify-end gap-2" onSubmit={event => { event.preventDefault(); apply({ startDate, endDate }) }}>
      <label className="grid gap-1 text-label-13 text-secondary">From
        <input type="date" className={select} required={!allowOpenRange} value={startDate} min={min} max={endDate} onChange={event => start(event.target.value)} />
      </label>
      <label className="grid gap-1 text-label-13 text-secondary">Through
        <input type="date" className={select} required={!allowOpenRange} value={endDate} min={startDate || min} onChange={event => end(event.target.value)} />
      </label>
      <Button type="submit">Apply dates</Button>
    </form>
  )
}

function PerformanceChart({ dashboard, report, selection, onSelectionChange }: {
  dashboard: Dashboard
  report: GscReportDto
  selection: string[]
  onSelectionChange: (metrics: string[]) => void
}) {
  const { totals, daily, overall, clickShare, impressionShare } = dashboard
  if (!totals && !daily.length) return <p role="status" className="report-empty">Google returned no performance data. Try a longer period or another search type.</p>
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
        key: m.key, label: m.label, color: m.color, value: compact ? compactCount.format(value) : exact,
        exactValue: exact, spokenValue: exact, stateValue: value == null,
        interactive: daily.length > 1, disabled: !daily.some(day => day[m.key] !== null),
      }
    }),
  }]
  const shareLabel = `AI share of ${TYPE_LABELS[report.type]} traffic`
  const comparison = ai ? (
    <div className="space-y-5">
      <div className="flex items-center gap-1.5">
        <h3 className="text-heading-16 text-primary">{shareLabel}</h3>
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
  ) : undefined
  const byDate = new Map(daily.map(day => [day.date, day]))
  const chartRows = calendarDateRange(report.startDate, report.endDate, GSC_DASHBOARD_MAX_DAYS).map(date => byDate.get(date) ?? { date })
  return (
    <ReportFrame className="mt-3 mb-5" comparison={comparison}>
      <TrendCard compact frame="none" name="Google performance" mode="compare" selected={selected} groups={groups}
        onSelect={key => onSelectionChange([key])}
        chart={daily.length < 2
          ? <p className="text-copy-14 text-secondary">{daily.length ? `Only ${formatChartDateLabel(daily[0]!.date)} has data. Choose a longer period to see a trend.` : 'Daily readings are unavailable for this period.'}</p>
          : <MultiAxisTrendChart height={200} data={chartRows} xKey="date" xTickFormatter={formatChartDateTick} labelFormatter={formatChartDateLabel}
              ariaLabel="Daily Google performance" series={metrics.filter(m => selected.includes(m.key)).map(m => ({
                dataKey: m.key, label: m.label, color: m.color, axisId: m.key, inverted: m.inverted, formatValue: m.format,
                formatTick: m.key === 'clicks' || m.key === 'impressions' ? value => value >= 1_000 ? compactCount.format(value) : m.format(value) : undefined,
                showPoints: daily.length < chartRows.length || daily.some(day => day[m.key] === null),
              }))} />}
      />
    </ReportFrame>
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
  const rows = useMutation({
    ...liveRead, mutationFn: (params: GscReportParams) => readReport(project, params, website),
  })
  const options: [GscReportDimension | 'properties', string][] = DIMENSIONS
    .filter(([key]) => !gscReportValidationError({ ...filters, dimension: key }))
    .map(([key, label]) => [key, label])
  if (properties.length > 1) options.push(['properties', 'Compare properties'])

  // The date and total tabs are exact views of the chart response. Reuse
  // them so an intervening Google update cannot make the two disagree.
  const { dashboard } = initial
  function show(next: typeof dimension) {
    setDimension(next)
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
    <div className="mt-3">
      <WorkspaceTabs {...tabs} id={id} label="Performance breakdown" options={options} value={dimension}
        onChange={next => { if (next !== dimension) show(next) }} />
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${dimension}`} className="pt-3">
        {properties.length > 1 && (
          <div className="overflow-x-auto" hidden={dimension !== 'properties'}>
            <table role="table" aria-label="Property comparison" className="data-table gsc-report-table tabular-nums">
              <thead role="rowgroup"><tr role="row">
                <th role="columnheader" scope="col">Property</th>
                <th role="columnheader" scope="col" className="text-right">Clicks</th>
                <th role="columnheader" scope="col" className="text-right" title="Impressions in Search Console">Times shown</th>
                <th role="columnheader" scope="col" className="text-right" title="CTR: clicks out of times shown">Click rate</th>
              </tr></thead>
              <tbody role="rowgroup">{properties.map(property => <ComparisonRow key={property.id} property={property} project={project}
                website={website} filters={filters} dashboard={initial.dashboard} />)}</tbody>
            </table>
          </div>
        )}
        {dimension === 'properties' ? null : rows.isPending ? <p role="status" className="py-3 text-copy-14 text-secondary">Loading results…</p>
          : rows.isError ? <p role="alert" className="py-3 text-copy-14 text-negative">{extractErrorMessage(rows.error)} <button className="text-link hover:underline" onClick={() => show(dimension)}>Retry</button></p>
          : result && <LiveRows key={dimension} project={project} website={website} filters={filters} initial={result} dimension={dimension} />}
      </div>
    </div>
  )
}

// Google returns a cursor without a result count. Load additional rows only on
// request, then sort and paginate the entire loaded set without another read.
function LiveRows({ project, website, filters, initial, dimension }: BreakdownProps & {
  initial: Pick<GscReportDto, 'rows' | 'nextOffset'>
  dimension: GscReportDimension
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
          ? <a className="text-link hover:underline" href={href} target="_blank" rel="noopener noreferrer"><MiddleTruncatedText value={href} /></a>
          : <MiddleTruncatedText value={row.key ?? 'Total'} />
      },
    },
    ...GSC_CHART_METRICS.filter(metric => metric.key !== 'position' || loaded.rows.some(row => row.position != null)).map((metric): ReportColumn<Row> => ({
      key: metric.key, label: metric.label, right: true, value: row => row[metric.key],
      render: row => {
        const value = row[metric.key]
        return value == null ? 'Unavailable' : metric.format(value)
      },
    })),
  ]
  const table = useReportTable(loaded.rows, columns, { search: row => urlSearchText(row.key ?? ''), size: DEFAULT_TABLE_PAGE_SIZE })
  if (!loaded.rows.length) return <p role="status" className="report-empty">No results for this breakdown.</p>
  return (
    <>
      {dimension !== GscReportDimensions.total && (
        <div className="flex flex-wrap items-center gap-2">
          <DataTableSearch className="min-w-0 max-w-full" label="Search loaded results" placeholder="Search loaded results" value={table.query} onChange={table.setQuery} />
          <ReportSort {...table} />
          {table.hasQuery && <Button size="sm" variant="ghost" onClick={() => table.setQuery('')}>Clear filters</Button>}
          <span className="ml-auto text-label-13 text-secondary tabular-nums">
            {table.totalRows.toLocaleString()} {table.totalRows === 1 ? 'result' : 'results'}
            {loaded.nextOffset != null && ` · Search and sort cover ${loaded.rows.length.toLocaleString()} loaded rows`}
          </span>
          {loaded.nextOffset != null && (
            <Button type="button" variant="outline" size="sm" disabled={more.isPending}
              onClick={() => { if (loaded.nextOffset != null) more.mutate(loaded.nextOffset) }}>
              {more.isPending ? 'Loading…' : more.isError ? 'Retry' : 'Load more'}
            </Button>
          )}
        </div>
      )}
      {more.isError && <p role="alert" className="text-copy-14 text-negative">{extractErrorMessage(more.error)}</p>}
      {table.totalRows ? <ReportRows table={table} label={isPublicDemo() ? 'Sample Search Console report' : 'Live Search Console report'}
        rowKey={(row, index) => JSON.stringify([row.key, index])} />
        : <p role="status" className="report-empty">No matching results.</p>}
      {dimension !== GscReportDimensions.total && <ReportPager {...table} visibleRows={table.rows.length} label="rows" />}
    </>
  )
}

function MetricCells({ values }: { values: NonNullable<Dashboard['totals']> }) {
  return <>
    <td role="cell" data-label="Clicks" className="text-right">{values.clicks.toLocaleString()}</td>
    <td role="cell" data-label="Times shown" className="text-right">{values.impressions.toLocaleString()}</td>
    <td role="cell" data-label="Click rate" className="text-right">{formatPercent(values.ctr, 'fraction')}</td>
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
    <tr role="row">
      <td role="cell" ref={label} tabIndex={-1} className="max-w-xs break-words">
        <MiddleTruncatedText value={property.label} />
        <span role="status" className="sr-only">{comparison.isSuccess && 'Comparison loaded'}</span>
      </td>
      {values ? <MetricCells values={values} /> : (
        <td role="cell" className="text-right" colSpan={3}>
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

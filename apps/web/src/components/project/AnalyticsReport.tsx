import { useId, useState } from 'react'
import {
  RatioUnits, WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE,
  WebAnalyticsAttributions, WebAnalyticsCountUnits, WebAnalyticsSignals,
  aiReferralEngineLabel, formatAxisNumber, formatCalendarDay, formatPercent,
  type WebAnalyticsAiReferralsResponse, type WebAnalyticsLandingPage,
} from '@canonry/canonry-contracts'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { CHART_SERIES_COLORS, MultiAxisTrendChart } from '../shared/ChartPrimitives.js'
import { DataTableSearch } from '../shared/DataTableControls.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { ReportPager, ReportRows, ReportSort, TrendToggle, useReportTable, type ReportColumn } from './GscReportTable.js'

const UNITS = {
  [WebAnalyticsCountUnits.page_views]: 'Page views',
  [WebAnalyticsCountUnits.sessions]: 'Sessions',
  [WebAnalyticsCountUnits.visits]: 'Visits',
}
const SIGNALS = {
  [WebAnalyticsSignals.referrer]: 'Referring website',
  [WebAnalyticsSignals.utm]: 'Campaign tag',
  [WebAnalyticsSignals.source]: 'Provider attribution',
}
const VIEWS = [['engines', 'Engines'], ['sources', 'Sources'], ['pages', 'Landing pages'], ['days', 'Days']] as const
const number = new Intl.NumberFormat('en-US')
const count = (value: number | null) => value === null ? 'Unavailable' : number.format(value)

function pageLabel({ host, landingPage }: WebAnalyticsLandingPage) {
  if (landingPage === WEB_ANALYTICS_OTHER_LANDING_PAGES) return 'Other pages (grouped by provider)'
  if (landingPage === WEB_ANALYTICS_UNKNOWN_LANDING_PAGE) return 'Page not recorded'
  return `${host ?? ''}${landingPage}`
}

function AnalyticsEvidence<Row>({ rows, columns, label, rowKey, search }: {
  rows: Row[]
  columns: ReportColumn<Row>[]
  label: string
  rowKey: (row: Row) => string
  search?: (row: Row) => string
}) {
  const table = useReportTable(rows, columns, { search })
  if (!rows.length) return <p className="report-empty">No {label.toLowerCase()} in this period.</p>
  return <>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {search && <DataTableSearch label={`Search ${label.toLowerCase()}`} value={table.query} onChange={table.setQuery} className="min-w-0 grow sm:max-w-sm" />}
      <ReportSort columns={columns} order={table.order} sort={table.sort} />
    </div>
    {table.rows.length ? <>
      <ReportRows table={table} rowKey={rowKey} label={label} />
      <ReportPager {...table} visibleRows={table.rows.length} label={label.toLowerCase()} />
    </> : <p role="status" className="report-empty">No matches. Clear the search to see all rows.</p>}
  </>
}

export function AnalyticsReport({ report, property }: { report: WebAnalyticsAiReferralsResponse; property?: string }) {
  const id = useId()
  const [view, setView] = useState<typeof VIEWS[number][0]>(report.measuredDays > 0 ? 'engines' : 'days')
  const [expanded, setExpanded] = useState(true)
  const { range, totals, measuredDays, incompleteDays, unattributedAiReferrals, days } = report
  const matched = report.attribution === WebAnalyticsAttributions['url-matchers']
  const lowerBound = matched && Boolean(unattributedAiReferrals)
  const unit = UNITS[report.countUnit]
  const metric = `AI-referred ${unit.toLowerCase()}`
  const amount: ReportColumn<{ count: number }> = { key: 'count', label: metric, right: true, value: row => row.count, render: row => count(row.count) }
  const share: ReportColumn<{ share: number }> = { key: 'share', label: 'Share of AI referrals', right: true, value: row => row.share, render: row => formatPercent(row.share, RatioUnits.fraction) }
  const scope = report.targetKey ? `Property · ${property ?? report.targetKey}` : 'Project-wide'
  return <section aria-label={`${report.displayName} AI referrals`} className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-heading-16 text-heading">{report.displayName} · {scope}</h3>
        <p className="mt-1 text-copy-13 text-secondary">
          {range.startDate && range.endDate ? `${formatCalendarDay(range.startDate)} to ${formatCalendarDay(range.endDate)}` : 'No stored dates'}
          {report.lastSyncedAt && ` · Last sync ${formatSweepDay(report.lastSyncedAt)}`}
        </p>
      </div>
      {measuredDays > 0 && <TrendToggle expanded={expanded} onChange={setExpanded} />}
    </div>
    <div className="space-y-1 text-copy-13 text-secondary">
      {matched && <p>Matched by landing page. Site totals and share are unavailable for this Property.</p>}
      {lowerBound && <p>The Property count is a minimum. {count(unattributedAiReferrals)} AI referrals could not be assigned to a Property.</p>}
      {measuredDays === 0 ? <p>No complete days in this period. Check the sync or choose another period.</p>
        : <p>Totals cover {count(measuredDays)} complete {measuredDays === 1 ? 'day' : 'days'}.</p>}
      {incompleteDays > 0 && <p>{count(incompleteDays)} {incompleteDays === 1 ? 'day excluded' : 'days excluded'} because source data was missing or incomplete.</p>}
      {days.some(day => !day.measured) && <p>Missing days have no recorded site total.</p>}
    </div>
    {measuredDays > 0 && <>
      <dl className="flex flex-wrap gap-x-8 gap-y-3 text-label-13 text-secondary [&_dd]:mt-1 [&_dd]:text-heading-20 [&_dd]:text-heading [&_dd]:tabular-nums">
        <div><dt>{metric}</dt><dd>{lowerBound && 'At least '}{count(totals.aiReferrals)}</dd></div>
        {!matched && <>
          <div><dt>Site {unit.toLowerCase()}</dt><dd>{count(totals.siteTotal)}</dd></div>
          <div><dt>AI share</dt><dd>{totals.aiShare === null ? 'Unavailable' : formatPercent(totals.aiShare, RatioUnits.fraction)}</dd></div>
        </>}
      </dl>
      {expanded && <MultiAxisTrendChart data={days} xKey="date" xTickFormatter={day => formatCalendarDay(day)} labelFormatter={day => formatCalendarDay(day)}
        ariaLabel={`Daily ${metric}. Exact values in Days.`} height={220}
        series={[{ dataKey: 'aiReferrals', axisId: 'count', label: metric, color: CHART_SERIES_COLORS[0], formatValue: count, formatTick: formatAxisNumber, showPoints: true }]} />}
    </>}
    <WorkspaceTabs id={id} label="AI referral evidence" options={VIEWS} value={view} onChange={setView}
      className="flex flex-wrap gap-x-3 border-b border-default" tabClassName="project-subnav-link" activeTabClassName="project-subnav-link-active" />
    <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${view}`}>
      {view === 'engines' && <AnalyticsEvidence<WebAnalyticsAiReferralsResponse['engines'][number]> rows={report.engines} label="Engines" rowKey={row => row.engine}
        columns={[{ key: 'label', label: 'Engine', value: row => row.label }, amount, share]} />}
      {view === 'sources' && <AnalyticsEvidence<WebAnalyticsAiReferralsResponse['sources'][number]> rows={report.sources} label="Sources" rowKey={row => JSON.stringify([row.engine, row.signal, row.source])}
        search={row => `${row.source} ${aiReferralEngineLabel(row.engine)}`} columns={[
          { key: 'source', label: 'Source', value: row => row.source },
          { key: 'signal', label: 'Attribution', value: row => SIGNALS[row.signal] },
          { key: 'engine', label: 'Engine', value: row => aiReferralEngineLabel(row.engine) }, amount,
        ]} />}
      {view === 'pages' && <>
        {report.landingPagesTotal > report.landingPages.length && <p className="text-copy-13 text-secondary">Showing the top {count(report.landingPages.length)} of {count(report.landingPagesTotal)} pages. Search and sorting cover these rows.</p>}
        <AnalyticsEvidence<WebAnalyticsAiReferralsResponse['landingPages'][number]> rows={report.landingPages} label="Landing pages" rowKey={pageLabel} search={pageLabel} columns={[
          { key: 'page', label: 'Landing page', value: pageLabel }, amount, share,
          { key: 'engines', label: 'Engines', value: row => row.engines.map(item => `${aiReferralEngineLabel(item.engine)} ${count(item.count)}`).join(' · ') },
        ]} />
      </>}
      {view === 'days' && <AnalyticsEvidence rows={days} label="Days" rowKey={row => row.date} columns={[
        { key: 'date', label: 'Date', value: row => row.date, render: row => formatCalendarDay(row.date) },
        { key: 'coverage', label: 'Coverage', value: row => row.complete ? 'Complete' : row.measured ? 'Partial' : 'Missing' },
        { key: 'ai', label: metric, right: true, value: row => row.aiReferrals, render: row => count(row.aiReferrals) },
        { key: 'total', label: `Site ${unit.toLowerCase()}`, right: true, value: row => row.siteTotal, render: row => count(row.siteTotal) },
        { key: 'engines', label: 'Engines', value: row => row.complete ? report.engines.filter(item => item.engine in row.byEngine).map(item => `${item.label} ${count(row.byEngine[item.engine]!)}`).join(' · ') || 'None' : 'Unavailable' },
      ]} />}
    </div>
  </section>
}

import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { calendarDateRange, formatPercent, RatioUnits, TrafficEventKinds, TrafficSeriesGranularities } from '@canonry/canonry-contracts'
import { isEmbed, isPublicDemo, type ApiGaTraffic } from '../../api.js'
import { useServerTrafficEvents } from '../../queries/server-traffic.js'
import { CHART_SERIES_COLORS, formatChartDateLabel, formatChartDateTick, MultiAxisTrendChart } from '../shared/ChartPrimitives.js'
import { DataTableSearch, matchesSearch, urlSearchText } from '../shared/DataTableControls.js'
import { FailedReads } from '../shared/FailedReads.js'
import { Fold } from '../shared/Fold.js'
import { activityPageLabel } from './ActivityParts.js'
import { REPORT_ROWS, ReportRows, useReportTable, type ReportColumn } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'

const count = (value: number) => Math.round(value).toLocaleString('en-US')

interface LandingPage {
  page: string
  visits: number
  search: number
  direct: number
  ai: number
  searchShare: number | null
}

const LANDING_COLUMNS: readonly ReportColumn<LandingPage>[] = [
  { key: 'page', label: 'Page', value: row => activityPageLabel(row.page), csv: row => row.page, render: row => <span title={row.page}>{activityPageLabel(row.page)}</span> },
  { key: 'visits', label: 'Visits', width: 'w-[112px]', number: true, align: 'right', value: row => row.visits },
  { key: 'search', label: 'From search', width: 'w-[136px]', number: true, align: 'right', value: row => row.search },
  { key: 'direct', label: 'Direct', width: 'w-[112px]', number: true, align: 'right', help: 'Visits with no source: typed addresses, bookmarks, untagged email. AI visits that name no source land here too', value: row => row.direct },
  { key: 'ai', label: 'From AI', width: 'w-[112px]', number: true, align: 'right', value: row => row.ai },
  {
    key: 'searchShare', label: 'Search share', width: 'w-[136px]', number: true, align: 'right', more: true, value: row => row.searchShare,
    render: row => row.searchShare === null ? '' : formatPercent(row.searchShare, RatioUnits.fraction),
  },
]

/** Where people arrive, and what sent them: search, no source, or an AI assistant. */
export function LandingPagesBySource({ projectName, traffic, dates }: { projectName: string; traffic: ApiGaTraffic; dates: string | null }) {
  const [search, setSearch] = useState('')
  const pages = useMemo((): LandingPage[] => {
    const ai = new Map<string, number>()
    for (const row of traffic.aiReferralLandingPages) ai.set(row.landingPage, (ai.get(row.landingPage) ?? 0) + row.sessions)
    return traffic.topPages.map(row => ({
      page: row.landingPage, visits: row.sessions, search: row.organicSessions, direct: row.directSessions,
      ai: ai.get(row.landingPage) ?? 0, searchShare: row.organicShare,
    }))
  }, [traffic.topPages, traffic.aiReferralLandingPages])
  const rows = pages.filter(row => matchesSearch(urlSearchText(activityPageLabel(row.page)), search))
  const columns = useReportColumns('landing-pages', LANDING_COLUMNS)
  const table = useReportTable(rows, columns.shown, { initialOrder: { key: 'visits', dir: 'desc' } })
  if (pages.length === 0) return null
  return (
    <Fold strong lazy summary="Landing pages by source">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {dates && <p className="text-copy-14 text-secondary">Visits, {dates}. {pages.length > REPORT_ROWS && `The ${count(pages.length)} most visited pages.`}</p>}
        <div className="ml-auto flex flex-wrap items-center gap-3 max-sm:ml-0">
          {(pages.length > REPORT_ROWS || search) && <DataTableSearch value={search} onChange={setSearch} label="Find a landing page" placeholder="Find a page" />}
          <ColumnsMenu columns={columns} />
          <ExportRows project={projectName} name="landing-pages" columns={LANDING_COLUMNS} rows={rows} />
        </div>
      </div>
      {rows.length ? <ReportRows table={table} label="Landing pages by source" itemLabel="pages" rowKey={row => row.page} />
        : <p className="border-t border-(--line-row) py-6 text-copy-14 text-secondary">No matches</p>}
    </Fold>
  )
}

const GOOGLE = CHART_SERIES_COLORS[1]!
const SERVER = CHART_SERIES_COLORS[2]!

/**
 * AI visits as Google Analytics counts them beside the arrivals the site's own server saw.
 * They never add up to one number: Analytics misses visitors who block its script, the server sees every arrival.
 */
export function AiVisitsTwoWays({ projectName, start, end, google, googleVisits }: {
  projectName: string
  start: string
  end: string
  /** Visits a day in Google Analytics; null on a day it has no reading. */
  google: readonly { date: string; current: number | null }[]
  googleVisits: number
}) {
  // An embed reads only its own page.
  if (isEmbed() || isPublicDemo()) return null
  return (
    <Fold strong lazy summary="AI visits, counted two ways">
      <TwoCounts projectName={projectName} start={start} end={end} google={google} googleVisits={googleVisits} />
    </Fold>
  )
}

function TwoCounts({ projectName, start, end, google, googleVisits }: Parameters<typeof AiVisitsTwoWays>[0]) {
  const until = new Date(Date.parse(`${end}T00:00:00.000Z`) + 86_400_000).toISOString()
  const read = useServerTrafficEvents(projectName, {
    kind: TrafficEventKinds['ai-referral'], range: { since: `${start}T00:00:00.000Z`, until }, granularity: TrafficSeriesGranularities.day, limit: 1,
  }, { keepPreviousData: true })
  if (read.isPending) return <p role="status" className="grid h-[260px] place-items-center text-copy-15 text-secondary">Loading server visits…</p>
  if (read.isError) return <FailedReads reads={[read]}>Could not load the server visits.</FailedReads>
  const { series, totals } = read.data
  if (series.coverageStart === null) {
    return (
      <p className="py-4 text-copy-15 text-secondary">
        <Link to="/projects/$projectName/traffic" params={{ projectName }} className="link underline-offset-4 hover:underline">Connect your server logs</Link> to compare Google Analytics with the visits your own server sees.
      </p>
    )
  }
  const googleByDay = new Map(google.map(point => [point.date, point.current]))
  const serverByDay = new Map(series.points.map(point => [point.bucket, point.measured === false ? null : point.aiReferralLandedHits]))
  const rows = calendarDateRange(start, end).map(date => ({ date, google: googleByDay.get(date) ?? null, server: serverByDay.get(date) ?? null }))
  const from = series.coverageStart.slice(0, 10)
  return (
    <>
      <dl className="mb-4 flex flex-wrap gap-x-10 gap-y-3">
        {[
          { name: 'Google Analytics', value: googleVisits, color: GOOGLE },
          { name: 'Your server', value: totals.aiReferralLandedHits, color: SERVER },
        ].map(entry => (
          <div key={entry.name}>
            <dt className="flex items-center gap-2 text-copy-15 text-secondary"><span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: entry.color }} />{entry.name}</dt>
            <dd className="mt-1 text-heading-24 tabular-nums text-primary">{count(entry.value)}</dd>
          </div>
        ))}
      </dl>
      <MultiAxisTrendChart height={260} ariaLabel="AI visits by day in Google Analytics and on your server" data={rows} xKey="date"
        xTickFormatter={formatChartDateTick} labelFormatter={formatChartDateLabel}
        series={[
          { dataKey: 'google', label: 'Google Analytics', color: GOOGLE, axisId: 'visits', formatValue: count },
          { dataKey: 'server', label: 'Your server', color: SERVER, axisId: 'visits', formatValue: count },
        ]} />
      <p className="mt-3 max-w-[72ch] text-copy-14 text-secondary">
        Google Analytics misses people who block it or leave before it loads. Your server sees every arrival that names an AI assistant, so the two differ and are never added up.
        {from > start && ` Server visits start ${formatChartDateLabel(from)}.`}
      </p>
    </>
  )
}

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameTrafficEventsOptions } from '@canonry/canonry-api-client/react-query'
import {
  TrafficEventGroupFields, TrafficEventKinds, TrafficSeriesGranularities,
  formatAxisNumber, formatCalendarDay, formatDate, formatZonedTimestamp, socialPlatformLabel, socialPlatformSchema,
} from '@canonry/canonry-contracts'
import { heyClient } from '../../api.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
import { CHART_SERIES_COLORS, MultiAxisTrendChart } from '../shared/ChartPrimitives.js'
import { Button } from '../ui/button.js'
import { DisclosureRow, KpiRow, PlainHeader, SectionHeading } from './ActivityParts.js'

const SOCIAL = TrafficEventKinds['social-referral']

export function ServerSocial({ projectName, sinceMinutes }: { projectName: string; sinceMinutes: number }) {
  // Keep the rolling range stable between renders, as in useServerTrafficEvents.
  // Group by platform on the server. Detail rows are capped and cannot supply totals.
  const since = useMemo(() => new Date(Date.now() - sinceMinutes * 60_000).toISOString(), [projectName, sinceMinutes])
  const query = useQuery({
    ...getApiV1ProjectsByNameTrafficEventsOptions({
      client: heyClient, path: { name: projectName },
      query: { since, kind: SOCIAL, granularity: TrafficSeriesGranularities.day, groupBy: TrafficEventGroupFields.agent, limit: '25' },
    }),
    staleTime: TRAFFIC_STALE_MS,
  })
  if (query.isPending) return <p role="status" className="text-copy-14 text-secondary">Loading server social traffic…</p>
  if (query.isError) return <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-negative">
    Could not load social referrals from the server.
    <Button type="button" size="sm" variant="outline" onClick={() => { void query.refetch() }}>Retry</Button>
  </div>

  const { series, totals, groups, windowStart, windowEnd } = query.data
  const coverage = series.socialReferralCoverageStart
  if (coverage === undefined) return <p role="status" className="text-copy-14 text-secondary">This server does not report social referrals.</p>
  if (!coverage || totals.socialReferralLandedHits == null) return <p role="status" className="text-copy-14 text-secondary">
    No server social coverage for this period. {coverage ? 'Choose a different period or check the latest server sync.' : 'Check the source in Server traffic.'}
  </p>

  const partial = new Set(series.partialBuckets)
  const days = series.points.map(point => ({
    day: point.bucket,
    arrivals: point.measured ? point.socialReferralLandedHits ?? null : null,
    requests: point.measured ? point.socialReferralHits ?? null : null,
  }))
  const platforms = groups?.entries.filter(entry => entry.kind === SOCIAL)
  return <section aria-labelledby="server-social-heading" aria-busy={query.isFetching} className="min-w-0">
    <SectionHeading id="server-social-heading" title="Social traffic"
      tooltip="Server logs count social arrivals across this project. A redirect, a page asset or another request during the same visit can add requests without adding arrivals."
      meta={<>Server · {formatCalendarDay(windowStart.slice(0, 10))} to {formatCalendarDay(windowEnd.slice(0, 10))} UTC</>} />
    <KpiRow label="Server social arrivals" items={[
      { label: 'Social arrivals', value: totals.socialReferralLandedHits.toLocaleString() },
      { label: 'Paid', value: totals.socialReferralPaidHits?.toLocaleString() ?? 'Unavailable', tooltip: 'Arrivals with a paid campaign tag or an ad click identifier.' },
      { label: 'No paid signal', value: totals.socialReferralOrganicHits?.toLocaleString() ?? 'Unavailable', tooltip: 'An arrival can come from an ad even when no paid tag or click identifier reached the server.' },
      { label: 'Unknown', value: totals.socialReferralUnknownHits?.toLocaleString() ?? 'Unavailable', tooltip: 'The server could not classify these arrivals.' },
    ]} />
    <div className="material-base my-4 min-w-0 p-3 sm:px-5">
      <h3 className="text-heading-14 text-primary">Daily social arrivals</h3>
      <p className="mt-1 text-copy-13 text-secondary">
        Social tracking started {formatZonedTimestamp(coverage)}.
        {series.recordedThrough && <> Latest server data through {formatZonedTimestamp(series.recordedThrough)}.</>}
      </p>
      <p className="mb-2 text-copy-13 text-secondary">Dots are measured days, and the line joins across days with no server data. {partial.size > 0 && 'Totals include partial days.'}</p>
      <MultiAxisTrendChart data={days} xKey="day" height={175} ariaLabel="Daily social arrivals from server logs"
        xTickFormatter={day => formatCalendarDay(day)} labelFormatter={day => formatDate(day) + (partial.has(day) ? ' · Partial' : '')}
        series={[{ dataKey: 'arrivals', label: 'Social arrivals', color: CHART_SERIES_COLORS[0], axisId: 'arrivals', formatTick: formatAxisNumber, showPoints: true }]} />
    </div>
    <DisclosureRow label="Daily readings" meta="UTC">
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-copy-13 tabular-nums text-primary">
          <caption className="sr-only">Social arrivals and requests by UTC day</caption>
          <thead><tr><PlainHeader label="Day" align="left" /><PlainHeader label="Arrivals" align="right" /><PlainHeader label="Requests" align="right" /></tr></thead>
          <tbody>{days.map(row => <tr key={row.day} className="border-t border-subtle">
            <th scope="row" className="py-2 text-left text-label-13">{formatCalendarDay(row.day)}{partial.has(row.day) && ' · Partial'}</th>
            <td className="pl-4 text-right">{row.arrivals?.toLocaleString() ?? 'Not measured'}</td>
            <td className="pl-4 text-right">{row.requests?.toLocaleString() ?? 'Not measured'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </DisclosureRow>
    <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-heading-14 text-primary">Requests by platform</h3>
      <p className="text-copy-13 text-secondary">
        {totals.socialReferralHits?.toLocaleString() ?? 'Unavailable'} requests
        {totals.socialReferralRedirectedHits != null && <> · {totals.socialReferralRedirectedHits.toLocaleString()} redirects</>}
      </p>
    </div>
    {platforms?.length ? <>
      {groups?.truncated && <p className="text-copy-13 text-secondary">Showing {groups.returned} of {groups.total} platforms by requests.</p>}
      <table className="w-full text-copy-14 text-primary">
        <caption className="sr-only">Server social requests by platform, including redirects and follow-up requests</caption>
        <thead><tr><PlainHeader label="Platform" align="left" /><PlainHeader label="Requests" align="right" /></tr></thead>
        <tbody>{platforms.map(row => {
          const platform = socialPlatformSchema.safeParse(row.agent)
          return <tr key={row.agent} className="border-t border-subtle">
            <th scope="row" className="py-2 text-left text-label-14">{platform.success ? socialPlatformLabel(platform.data) : row.agent ?? 'Unknown'}</th>
            <td className="pl-4 text-right tabular-nums">{row.hits.toLocaleString()}</td>
          </tr>
        })}</tbody>
      </table>
    </> : <p className="mt-2 text-copy-14 text-secondary">
      {totals.socialReferralHits === 0 ? 'No social requests recorded in this period.' : 'Platform breakdown unavailable.'}
    </p>}
  </section>
}

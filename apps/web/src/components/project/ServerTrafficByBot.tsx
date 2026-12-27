import { useQueries } from '@tanstack/react-query'
import { formatAxisNumber, TrafficSeriesGranularities, type TrafficSeriesGranularity } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameTrafficEventsOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { formatSweepHour } from '../../lib/format-helpers.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
import { CHART_SERIES_COLORS, formatChartDateLabel, formatChartDateTick, MultiAxisTrendChart } from '../shared/ChartPrimitives.js'
import { FailedReads } from '../shared/FailedReads.js'
import type { ServerTrafficMetricKey } from './ServerTrafficReport.js'

/** More lines than this would run into one another. */
export const BOT_LINES = 4

/** One line for each of the busiest bots, drawn from the server's own daily series of that bot. */
export function ServerTrafficByBot({ project, kind, metric, bots, range, granularity, title, partialBuckets }: {
  project: string
  kind: string
  metric: ServerTrafficMetricKey
  /** Busiest first, with the count of the whole period. */
  bots: readonly (readonly [name: string, count: number])[]
  range: { since: string; until: string }
  granularity: TrafficSeriesGranularity
  title: string
  partialBuckets: ReadonlySet<string>
}) {
  const drawn = bots.slice(0, BOT_LINES)
  const reads = useQueries({
    queries: drawn.map(([agent]) => ({
      ...getApiV1ProjectsByNameTrafficEventsOptions({ client: heyClient, path: { name: project }, query: { kind, agent, ...range, granularity, limit: '1' } }),
      staleTime: TRAFFIC_STALE_MS,
    })),
  })
  if (reads.some(read => read.isError)) return <FailedReads reads={reads}>Could not load the bots.</FailedReads>
  if (reads.some(read => read.isPending)) return <p role="status" className="grid h-[336px] place-items-center text-copy-15 text-secondary">Loading bots…</p>
  const buckets = reads[0]?.data?.series.points.map(point => point.bucket) ?? []
  const rows = buckets.map((bucket, index) => Object.fromEntries([
    ['bucket', bucket],
    ...reads.map((read, bot) => {
      const point = read.data?.series.points[index]
      return [`bot${bot}`, !point || point.measured === false ? null : point[metric]]
    }),
  ]) as Record<string, unknown>)
  const label = (bucket: string) => `${granularity === TrafficSeriesGranularities.hour ? formatSweepHour(bucket) : formatChartDateLabel(bucket)}${partialBuckets.has(bucket) ? ' · Partial' : ''}`
  return (
    <>
      <MultiAxisTrendChart data={rows} xKey="bucket" height={336} ariaLabel={`${title}, by bot`}
        xTickFormatter={granularity === TrafficSeriesGranularities.hour ? bucket => new Date(bucket).toLocaleTimeString('en-US', { hour: 'numeric' }) : formatChartDateTick}
        labelFormatter={label}
        series={drawn.map(([name], bot) => ({
          dataKey: `bot${bot}`, label: name, color: CHART_SERIES_COLORS[bot]!, axisId: 'hits',
          formatValue: (value: number) => value.toLocaleString('en-US'), formatTick: formatAxisNumber,
        }))} />
      <ul aria-label="Bots in the chart" className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-copy-14 text-secondary">
        {drawn.map(([name, count], bot) => (
          <li key={name} className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: CHART_SERIES_COLORS[bot] }} />
            <span className="text-primary">{name}</span>
            <span className="tabular-nums">{count.toLocaleString('en-US')}</span>
          </li>
        ))}
        {bots.length > BOT_LINES && <li>The {BOT_LINES} busiest of {bots.length.toLocaleString('en-US')}</li>}
      </ul>
    </>
  )
}

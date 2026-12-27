import { useMemo } from 'react'
import { formatAxisNumber, type SeoPositionBands, type SeoTrends } from '@canonry/canonry-contracts'
import { dailyReadings, seoTrendSeries, type DomainTrendMetricKey } from '../../lib/seo-trend-series.js'
import {
  Area, CartesianGrid, CHART_AXIS_STROKE, CHART_AXIS_TICK, CHART_GRID_STROKE, CHART_NEUTRAL, chartDayTime, ComposedChart, dayTimeAxis, formatChartDateLabel, formatChartDateTick,
  MultiAxisTrendChart, RechartsTooltip, ResponsiveContainer, v8TooltipClassName, XAxis, YAxis,
} from '../shared/ChartPrimitives.js'

const count = (value: number) => Math.round(value).toLocaleString('en-US')
const CHART_HEIGHT = 240
const MONTH_TICK = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
const MONTH_LABEL = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const monthTick = (day: string) => MONTH_TICK.format(Date.parse(day))
const monthLabel = (day: string) => MONTH_LABEL.format(Date.parse(day))

/** The numbers behind a chart, for readers who cannot see it. */
function ChartTable({ label, first, columns, rows, dayLabel = formatChartDateLabel }: {
  label: string
  first: string
  columns: readonly string[]
  dayLabel?: (day: string) => string
  rows: readonly { day: string; values: readonly (number | null)[] }[]
}) {
  return (
    <div className="sr-only">
      <table aria-label={label}>
        <thead><tr><th scope="col">{first}</th>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map(row => (
          <tr key={row.day}>
            <th scope="row">{dayLabel(row.day)}</th>
            {row.values.map((value, index) => <td key={columns[index]}>{value === null ? 'Not recorded' : count(value)}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

/** One figure over time. Months stand evenly; anything else is spaced by date. */
export function OneLineChart({ label, first, data, monthly = false }: { label: string; first: string; monthly?: boolean; data: readonly { day: string; value: number | null }[] }) {
  return (
    <>
      <MultiAxisTrendChart
        height={CHART_HEIGHT}
        ariaLabel={label}
        data={data}
        xKey="day"
        byDate={!monthly}
        series={[{ dataKey: 'value', label, color: 'var(--you)', axisId: 'count', formatValue: count, formatTick: formatAxisNumber }]}
        xTickFormatter={monthly ? monthTick : formatChartDateTick}
        labelFormatter={monthly ? monthLabel : formatChartDateLabel}
      />
      <ChartTable label={label} first={first} columns={[label]} dayLabel={monthly ? monthLabel : undefined} rows={data.map(row => ({ day: row.day, values: [row.value] }))} />
    </>
  )
}

/**
 * One of the site's totals at every update. An earlier source is a dashed line of its own: two sources count
 * differently, so the lines never join and no change is stated between them.
 */
export function SiteTotalChart({ label, trends, metric }: { label: string; trends: SeoTrends; metric: DomainTrendMetricKey }) {
  const earlier = trends.earlierSources?.[0]
  const rows = useMemo(
    () => seoTrendSeries(trends.points, earlier?.points ?? [], metric).map(point => ({ day: point.date, now: point.current ?? null, before: point.previous ?? null })),
    [earlier?.points, metric, trends.points],
  )
  if (!earlier) return <OneLineChart label={label} first="Update" data={rows.map(row => ({ day: row.day, value: row.now }))} />
  const names = [trends.source?.label ?? 'Current source', earlier.label ?? 'Removed source']
  return (
    <>
      <ul aria-label="Sources in the chart" className="mb-3 flex flex-wrap gap-x-6 gap-y-2 text-copy-14 text-secondary">
        <li className="flex items-center gap-2"><span aria-hidden="true" className="w-4 border-t-2 border-(--you)" />{names[0]}</li>
        <li className="flex items-center gap-2"><span aria-hidden="true" className="w-4 border-t-2 border-dashed border-(--rival)" />{names[1]}</li>
      </ul>
      <MultiAxisTrendChart
        height={CHART_HEIGHT}
        ariaLabel={label}
        data={rows}
        xKey="day"
        byDate
        series={[
          { dataKey: 'now', label: names[0]!, color: 'var(--you)', axisId: 'count', formatValue: count, formatTick: formatAxisNumber },
          { dataKey: 'before', label: names[1]!, color: 'var(--rival)', axisId: 'count', dashed: true, formatValue: count, formatTick: formatAxisNumber },
        ]}
        xTickFormatter={formatChartDateTick}
        labelFormatter={formatChartDateLabel}
      />
      <ChartTable label={label} first="Update" columns={names} rows={rows.map(row => ({ day: row.day, values: [row.now, row.before] }))} />
    </>
  )
}

/** Best positions first: the strongest color stands at the bottom, where a stacked chart reads most exactly. */
const BANDS: readonly { key: keyof SeoPositionBands; label: string; color: string }[] = [
  { key: 'top3', label: 'Top 3', color: 'var(--you)' },
  { key: 'pos4To10', label: '4 to 10', color: 'color-mix(in srgb, var(--you) 72%, var(--color-bg))' },
  { key: 'pos11To20', label: '11 to 20', color: 'color-mix(in srgb, var(--you) 48%, var(--color-bg))' },
  { key: 'pos21Plus', label: '21 and lower', color: 'color-mix(in srgb, var(--you) 26%, var(--color-bg))' },
]

/** The updates that split the ranked searches by position. */
export function positionReadings(trends: SeoTrends | undefined): { day: string; bands: SeoPositionBands }[] {
  return dailyReadings(trends?.points ?? []).flatMap(({ day, pt }) => pt.positionBands ? [{ day, bands: pt.positionBands }] : [])
}

/** How many searches the site ranks for, stacked by position. */
export function PositionsChart({ label, readings }: { label: string; readings: readonly { day: string; bands: SeoPositionBands }[] }) {
  const rows = readings.map(({ day, bands }) => ({ day, time: chartDayTime(day), ...bands }))
  return (
    <>
      <ul aria-label="Positions in the chart" className="mb-3 flex flex-wrap gap-x-6 gap-y-2 text-copy-14 text-secondary">
        {BANDS.map(band => (
          <li key={band.key} className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ backgroundColor: band.color }} />{band.label}
          </li>
        ))}
      </ul>
      <ResponsiveContainer width="100%" height={CHART_HEIGHT}>
        <ComposedChart data={rows} accessibilityLayer aria-label={label} margin={{ top: 8, right: 0, bottom: 0, left: 4 }}>
          <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
          <XAxis dataKey="time" {...dayTimeAxis(rows.map(row => row.day))} tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_AXIS_STROKE }} minTickGap={32} tickMargin={8} height={36} padding={{ left: 20, right: 20 }} />
          <YAxis orientation="right" tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} width={52} allowDecimals={false} tickFormatter={formatAxisNumber} />
          <RechartsTooltip
            cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
            wrapperStyle={{ outline: 'none' }}
            content={({ active, label: time }) => {
              const row = active ? rows.find(item => item.time === time) : undefined
              if (!row) return null
              return (
                <div className={v8TooltipClassName}>
                  <p className="mb-1.5 font-semibold text-primary">{formatChartDateLabel(row.day)}</p>
                  {BANDS.map(band => (
                    <p key={band.key} className="flex items-center justify-between gap-6">
                      <span className="flex items-center gap-2 text-secondary"><span aria-hidden="true" className="size-2 rounded-[2px]" style={{ backgroundColor: band.color }} />{band.label}</span>
                      <span className="tabular-nums text-primary">{count(row[band.key])}</span>
                    </p>
                  ))}
                </div>
              )
            }}
          />
          {BANDS.map(band => (
            <Area key={band.key} dataKey={band.key} name={band.label} type="linear" stackId="positions" stroke="var(--color-bg)" strokeWidth={1.5} fill={band.color} fillOpacity={1}
              dot={false} activeDot={false} isAnimationActive={false} />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
      <ChartTable label={label} first="Update" columns={BANDS.map(band => band.label)} rows={rows.map(row => ({ day: row.day, values: BANDS.map(band => row[band.key]) }))} />
    </>
  )
}

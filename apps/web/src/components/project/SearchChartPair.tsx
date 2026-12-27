import { MultiAxisTrendChart, formatChartDateLabel, formatChartDateTick, type TrendChartSeries } from '../shared/ChartPrimitives.js'

const PAIR = [
  { key: 'clicks' as const, label: 'Clicks' },
  { key: 'impressions' as const, label: 'Times shown' },
]
const count = (value: number) => value.toLocaleString('en-US')

/** Swaps the one chart for clicks and times shown beside each other. */
export function SideBySideSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-copy-14 pointer-coarse:min-h-11">
      <input type="checkbox" checked={on} onChange={event => onChange(event.target.checked)}
        className="size-4 accent-(--you) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)" />
      Clicks beside times shown
    </label>
  )
}

/** Clicks and times shown by day, each on its own scale, so a drop in one can be read against the other. */
export function SideBySideCharts({ engine, data, trends, selectedX, onSelectX }: {
  engine: string
  data: Record<string, unknown>[]
  trends?: Partial<Record<'clicks' | 'impressions', TrendChartSeries['trend']>> | null
  selectedX?: string | null
  onSelectX?: (date: string) => void
}) {
  return (
    <div className="grid gap-x-10 gap-y-8 min-[960px]:grid-cols-2">
      {PAIR.map(({ key, label }) => (
        <section key={key} aria-label={`${label} per day`} className="min-w-0">
          <h3 className="mb-2 text-copy-15-strong text-primary">{label} per day</h3>
          <MultiAxisTrendChart height={260} ariaLabel={`${label} on ${engine} by day`} data={data} xKey="date"
            series={[{ dataKey: key, label, color: 'var(--you)', axisId: key, formatValue: count, trend: trends?.[key] ?? null }]}
            xTickFormatter={formatChartDateTick} labelFormatter={formatChartDateLabel} selectedX={selectedX} onSelectX={onSelectX} />
        </section>
      ))}
    </div>
  )
}

import { formatPercent, RatioUnits, type CompetitorLandscapeResponse } from '@canonry/canonry-contracts'
import { ChartLine, Table2 } from 'lucide-react'
import { useState } from 'react'

import { formatObservedInstantMonthDay, observedInstant, ProjectTrendPlot } from '../shared/ChartPrimitives.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { formatSweepInstant } from '../../lib/format-helpers.js'

type History = NonNullable<CompetitorLandscapeResponse['trend']>
type Brand = { domain: string; label: string; color?: string }

const views = [
  { value: 'chart', label: 'Line chart', icon: <ChartLine size={16} /> },
  { value: 'table', label: 'Check values', icon: <Table2 size={16} /> },
] as const

export function CompetitorTrend({ trend, brands, scope, highlighted }: {
  trend: History
  brands: Brand[]
  scope: string
  highlighted?: string
}) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const points = trend.points
  const series = brands.map(({ domain, color, label }, slot) => ({
    label, slot, color,
    points: points.map(point => ({
      time: Date.parse(point.createdAt),
      rate: point.brands.find(brand => brand.domain === domain)?.shareOfVoice ?? null,
      continuity: point.comparableToPrevious ? 'comparable' : 'break',
    })),
  }))
  const first = points[0]!
  const last = points[points.length - 1]!
  const date = (value: string) => formatObservedInstantMonthDay(observedInstant(value))
  const highlight = brands.findIndex(brand => brand.domain === highlighted)
  const label = `Share of voice over time, ${scope}, ${brands.map(brand => brand.label).join(', ')}`
  return (
    <div className="competitor-trend">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-heading-16 text-heading">Share of voice over time</h3>
          <p className="av-card-meta mt-1">{trend.truncated ? 'Last ' : ''}{points.length} checks · {date(first.createdAt)} – {date(last.createdAt)}</p>
        </div>
        <SegmentedRadioGroup label="Share history view" options={views} value={view} onChange={setView} />
      </div>
      {view === 'chart' ? (
        <ProjectTrendPlot series={series} unit={RatioUnits.percent} highlight={highlight < 0 ? undefined : highlight} label={label} />
      ) : (
        <div className="competitor-values" tabIndex={0} role="region" aria-label="Check values">
          <table className="engine-comparison" aria-label={label}>
            <thead><tr><th scope="col">Check</th>{brands.map(brand => <th scope="col" key={brand.domain}>{brand.label}</th>)}</tr></thead>
            <tbody>{points.map((point, index) => (
              <tr key={point.runId}>
                <th scope="row">{formatSweepInstant(point.createdAt)}</th>
                {series.map(line => {
                  const share = line.points[index]!.rate
                  return <td key={line.slot}>{share === null ? 'Not measured' : formatPercent(share, RatioUnits.percent)}</td>
                })}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {trend.truncated && <p className="av-card-meta">History is limited to the latest 50 checks and 100 competitors. Shares include the full comparison set.</p>}
      {points.some((point, index) => index > 0 && !point.comparableToPrevious) && <p className="av-card-meta">Gaps separate checks that can’t be compared.</p>}
    </div>
  )
}

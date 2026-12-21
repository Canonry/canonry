import { formatPercent } from '@canonry/canonry-contracts'
import { CHART_SERIES_COLORS, CHART_TONE } from '../shared/ChartPrimitives.js'

/**
 * The four Search Console metrics, each on its OWN axis.
 *
 * Sharing one axis is what made the previous chart unreadable: 29 clicks
 * against 1,174 impressions rendered as a flat line on the baseline. Per-metric
 * axes let each series use the full plot height, which is why the same data
 * reads as a trend here and as nothing on a shared scale.
 *
 * `inverted` on position is not styling — rank 1 beats rank 13, so the axis
 * has to run the other way for "up" to keep meaning "better" across all four.
 */
export const GSC_CHART_METRICS = [
  {
    key: 'clicks' as const,
    label: 'Clicks',
    color: CHART_SERIES_COLORS[1],
    format: (v: number) => v.toLocaleString(),
  },
  {
    key: 'impressions' as const,
    label: 'Times shown',
    title: 'Impressions in Search Console',
    color: CHART_SERIES_COLORS[4],
    format: (v: number) => v.toLocaleString(),
  },
  {
    key: 'ctr' as const,
    label: 'Click rate',
    title: 'CTR: clicks out of times shown',
    color: CHART_TONE.caution,
    format: (v: number) => formatPercent(v, 'fraction'),
  },
  {
    key: 'position' as const,
    label: 'Avg position',
    color: CHART_SERIES_COLORS[2],
    inverted: true,
    format: (v: number) => v.toFixed(1),
  },
]

export type GscChartMetric = (typeof GSC_CHART_METRICS)[number]['key']

import { competitorLabelFromDomain } from '@canonry/canonry-contracts'
import { CHART_SERIES_COLORS } from '../shared/ChartPrimitives.js'

const slots = [1, 5, 4, 0, 2] as const
export const BRAND_COLOR_LIMIT = slots.length

/** Keep the project blue, and the same domains in sync when ranking order changes. */
export function brandColors(competitors: readonly string[]) {
  const sorted = [...new Set(competitors)].sort()
  const colors = new Map(sorted.map((domain, i) => [domain, CHART_SERIES_COLORS[slots[1 + i % (slots.length - 1)]!]]))
  return (domain: string | null) => domain === null ? CHART_SERIES_COLORS[slots[0]] : colors.get(domain)
}

/** Use domains when the short labels would be indistinguishable. */
export function brandLabels(rows: readonly { domain: string; label?: string }[], projectLabel: string) {
  const seen = new Set([projectLabel.toLowerCase()])
  const collisions = new Set<string>()
  const labels = new Map<string, string>()
  for (const row of rows) {
    const label = row.label?.trim() || competitorLabelFromDomain(row.domain)
    const key = label.toLowerCase()
    if (seen.has(key)) collisions.add(key)
    seen.add(key)
    labels.set(row.domain, label)
  }
  return (domain: string) => {
    const label = labels.get(domain)
    return !label || collisions.has(label.toLowerCase()) ? domain : label
  }
}

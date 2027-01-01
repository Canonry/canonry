import type { CSSProperties } from 'react'

const series = [5, 2, 1, 6, 3, 7, 4, 8]

/** Use the project's position in the unfiltered portfolio, never the sorted row. */
export function projectMarkColor(index: number) {
  return `var(--chart-series-${series[index % series.length]})`
}

export function ProjectMark({ label, index, compact }: { label: string; index: number; compact?: boolean }) {
  const initials = label.trim().split(/\s+/, 2).map(part => Array.from(part)[0]).join('')
  return <span aria-hidden="true" className={compact ? 'project-monogram project-monogram-compact' : 'project-monogram'}
    style={{ '--project-color': projectMarkColor(index) } as CSSProperties}>{initials}</span>
}

import { InfoTooltip } from './InfoTooltip.js'

export type ReportFact = {
  label: string
  value: string
  detail?: string
  tooltip?: string
  /** A server-supplied fraction of a measured total, if applicable. */
  fraction?: number | null
}

/** A short comparison beside a report trend. Keep each figure with its own base. */
export function ReportFacts({ label, items }: { label: string; items: readonly ReportFact[] }) {
  return (
    <div role="group" aria-label={label}>
      <dl className="divide-y divide-subtle">
        {items.map(item => (
          <div key={item.label} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0">
            <dt className="flex min-w-0 items-center gap-1 text-copy-14 text-secondary">
              {item.label}
              {item.tooltip && <InfoTooltip text={item.tooltip} />}
            </dt>
            <dd className="contents">
              <span className="text-right text-heading-16 text-primary tabular-nums [overflow-wrap:anywhere]">{item.value}</span>
              {item.fraction != null && <span className="col-span-2 my-1 h-1.5 overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
                <span className="block h-full origin-left bg-link" style={{ transform: `scaleX(${item.fraction})` }} />
              </span>}
              {item.detail && <span className="col-span-2 text-right text-copy-13 text-secondary tabular-nums">{item.detail}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

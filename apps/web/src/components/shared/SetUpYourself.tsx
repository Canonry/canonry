import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { Button } from '../ui/button.js'

/** The ways to connect other than the one-click sign-in, closed until someone asks for them. */
export function SetUpYourselfList({ summary, startOpen, children }: { summary: string; startOpen: boolean; children: ReactNode }) {
  return (
    <details className="group mt-3" open={startOpen || undefined}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 text-label-14 text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        {summary}
      </summary>
      <ul className="mt-2 divide-y divide-default border-t border-default">{children}</ul>
    </details>
  )
}

/** One of those ways: what it is for, and a button that opens its form. */
export function ManualOption({ title, detail, action, badge, open, onToggle, children }: {
  title: string; detail: string; action: string; badge?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode
}) {
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-52">
          <p className="text-label-14 text-heading">{title}</p>
          <p className="mt-0.5 max-w-prose text-copy-14 text-secondary">{detail}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {badge}
          <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={onToggle}>{open ? 'Cancel' : action}</Button>
        </div>
      </div>
      {open && <div className="mt-3">{children}</div>}
    </li>
  )
}

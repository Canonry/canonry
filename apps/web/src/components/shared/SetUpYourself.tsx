import type { ReactNode } from 'react'

import { DisclosureRow } from './DisclosureRow.js'
import { Button } from '../ui/button.js'

/** The ways to connect other than the one-click sign-in, closed until someone asks for them. */
export function SetUpYourselfList({ summary, startOpen, children }: { summary: string; startOpen: boolean; children: ReactNode }) {
  return (
    <div className="mt-3">
      <DisclosureRow summary={summary} startOpen={startOpen}>
        <ul className="divide-y divide-default border-t border-default">{children}</ul>
      </DisclosureRow>
    </div>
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

import type { ReactNode } from 'react'

import { Button } from '../ui/button.js'
import { Fold } from './Fold.js'

/** The ways to connect other than the one-click sign-in, closed until someone asks for them. */
export function SetUpYourselfList({ summary, startOpen, children }: { summary: string; startOpen: boolean; children: ReactNode }) {
  return (
    <Fold summary={summary} open={startOpen || undefined} className="mt-4">
      <ul className="divide-y divide-(--line-row) border-y border-(--line-row)">{children}</ul>
    </Fold>
  )
}

/** One of those ways: what it is for, and a button that opens its form. */
export function ManualOption({ title, detail, action, badge, open, onToggle, children }: {
  title: string; detail: string; action: string; badge?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode
}) {
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 grow basis-52">
          <p className="text-copy-15-strong text-primary">{title}</p>
          <p className="max-w-[560px] text-copy-14 text-secondary">{detail}</p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {badge}
          <Button type="button" variant="outline" size="lg" aria-expanded={open} onClick={onToggle}>{open ? 'Cancel' : action}</Button>
        </div>
      </div>
      {open && <div className="mt-4">{children}</div>}
    </li>
  )
}

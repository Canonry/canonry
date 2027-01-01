import { useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '../../lib/utils.js'

const SUMMARY = 'cursor-pointer list-none items-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden'
const CHEVRON = 'size-4 shrink-0 transition-transform duration-150 group-open/fold:rotate-90'

/** A line of text that opens more under it: fine print, or controls few people need. */
export function Fold({ summary, open, strong = false, lazy = false, className, children }: {
  summary: ReactNode
  open?: boolean
  /** Sets the line as a label rather than as fine print. */
  strong?: boolean
  /** Leaves what is under it out of the page until it is first opened, for long lists. */
  lazy?: boolean
  className?: string
  children: ReactNode
}) {
  const [opened, setOpened] = useState(open ?? false)
  return (
    <details open={open} onToggle={lazy ? event => { if (event.currentTarget.open) setOpened(true) } : undefined} className={cn('group/fold', !strong && 'text-copy-14 text-secondary', className)}>
      <summary className={cn(SUMMARY, 'inline-flex w-fit gap-1.5', strong ? 'text-copy-15-strong text-primary' : 'font-medium hover:text-primary')}>
        <ChevronRight className={cn(CHEVRON, strong && 'text-secondary')} aria-hidden="true" />{summary}
      </summary>
      {(!lazy || opened) && <div className="mt-3">{children}</div>}
    </details>
  )
}

/** The same as a full-width row between hairlines, for optional parts of a form. Wrap rows in `FoldRows`. */
export function FoldRow({ summary, open, children }: { summary: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group/fold border-b border-(--line-row)">
      <summary className={cn(SUMMARY, 'flex min-h-15 justify-between gap-3 text-copy-15-strong text-primary')}>
        {summary}<ChevronRight className={cn(CHEVRON, 'mx-2 text-secondary')} aria-hidden="true" />
      </summary>
      <div className="max-w-[920px] pt-2 pb-8">{children}</div>
    </details>
  )
}

export function FoldRows({ children }: { children: ReactNode }) {
  return <div className="border-t border-(--line-control)">{children}</div>
}

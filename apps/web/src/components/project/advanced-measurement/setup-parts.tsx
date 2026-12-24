import { useContext, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'

import { cn } from '../../../lib/utils.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { PageHead, PageHeadTarget } from '../page-head.js'

/** The size of a step's own buttons. Buttons inside a row stay `size="sm"`. */
export const ACTION = 'h-10 rounded-lg px-4 text-copy-15-strong'

export const TABLE = 'w-full table-fixed border-collapse'
export const HEAD_ROW = 'border-b border-(--line-control) text-left text-copy-14 text-secondary'
export const HEAD_CELL = 'h-11 pr-4 font-normal'
export const ROW = 'h-15 border-b border-(--line-row) text-copy-15 text-primary'
export const CELL = 'py-2 pr-4 wrap-anywhere'

/**
 * The setup's own line in the page header, with its buttons as children. The page title names this surface.
 * Where there is no page header to do it, the surface names itself.
 */
export function SetupHead({ children }: { children?: ReactNode }) {
  const pageHead = useContext(PageHeadTarget)
  return (
    <PageHead
      heading={pageHead ? null : <h2 className="text-heading-24 text-primary">Advanced measurement setup</h2>}
      line={[]}
      actions={children}
    />
  )
}

export function StepHeading({ id, description, children }: { id: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <h2 id={id} className="text-heading-24 text-primary outline-none">{children}</h2>
      {description ? <p className="mt-1.5 max-w-[640px] text-copy-15 text-secondary">{description}</p> : null}
    </div>
  )
}

export function ViewerNotice() {
  return (
    <div className="flex flex-wrap items-center gap-2 text-copy-15 text-secondary">
      <ToneBadge tone="neutral">Viewer access</ToneBadge>
      <span>You can inspect this setup.</span>
    </div>
  )
}

/** A message about the whole step, with an icon in place of a tinted band. */
export function Notice({ tone, role = 'status', action, children }: {
  tone: 'caution' | 'negative'
  role?: 'status' | 'alert'
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div role={role} className="flex items-start gap-3 text-copy-15 text-primary">
      <AlertTriangle className={cn('mt-1 size-4 shrink-0', tone === 'negative' ? 'text-negative' : 'text-caution')} aria-hidden="true" />
      <div className="min-w-0 max-w-[640px]">
        {children}
        {action ? <div className="mt-3">{action}</div> : null}
      </div>
    </div>
  )
}

/** What a run of a list shows, and the button for the rest of it. */
export function ListFoot({ children }: { children: ReactNode }) {
  return <div className="mt-4 flex flex-wrap items-center gap-3 text-copy-14 text-secondary">{children}</div>
}

/** A step's last row: back at one side, the way on at the other. */
export function StepActions({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('flex flex-wrap items-center gap-3 [&>:last-child]:ml-auto', className)}>{children}</div>
}

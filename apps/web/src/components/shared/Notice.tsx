import type { ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'

import { cn } from '../../lib/utils.js'

/** A message about the whole page or step, with an icon in place of a tinted band. */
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

import { createContext, Fragment, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/utils.js'

/** The places in the project page's one header that the open report fills in. */
export const PageHeadTarget = createContext<{ line: HTMLElement | null; actions: HTMLElement | null } | null>(null)

/**
 * A report's own line ("canonry.ai · Scanned Dec 17") and its main button. On a
 * project page they stand under and beside the page title, so the site is named
 * once. Where the page has no such header (an embed), they open the report.
 */
export function PageHead({ heading, line, actions, className }: {
  heading?: ReactNode
  /** Joined with a middot. Empty parts are left out. */
  line: readonly ReactNode[]
  actions?: ReactNode
  className?: string
}) {
  const target = useContext(PageHeadTarget)
  const parts = line.filter(Boolean).map((part, index) => (
    <Fragment key={index}>
      {index === 0 ? null : typeof part === 'string' ? ' · ' : <span aria-hidden="true"> · </span>}
      {part}
    </Fragment>
  ))
  if (target) {
    return (
      <>
        {heading}
        {target.line ? createPortal(parts, target.line) : null}
        {target.actions && actions ? createPortal(actions, target.actions) : null}
      </>
    )
  }
  return (
    <header className={cn('flex flex-wrap items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        {heading}
        {parts.length > 0 ? <p className="text-copy-14 text-secondary wrap-anywhere">{parts}</p> : null}
      </div>
      {actions}
    </header>
  )
}

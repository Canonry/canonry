import type { ReactNode } from 'react'

/**
 * What a page shows when it has nothing to report: what is missing, what it would bring, and the one step
 * that helps. Every page wears this one, so a page without data looks the same everywhere.
 */
export function EmptyState({ id, as: Heading = 'h2', title, children, action }: {
  /** The heading's id, for a section that is named by it. */
  id?: string
  /** `h1` when the page is nothing but this. */
  as?: 'h1' | 'h2' | 'h3'
  title: string
  children?: ReactNode
  /** The one step that helps: a `size="lg"` button or link. Leave it out for a reader who cannot take it. */
  action?: ReactNode
}) {
  return (
    <div className="grid min-h-[360px] place-content-center justify-items-center gap-3 rounded-2xl bg-(--card) px-6 py-12 text-center sm:px-12">
      <Heading id={id} className="text-heading-18 text-primary">{title}</Heading>
      {children ? <p className="max-w-[480px] text-balance text-copy-15 text-secondary">{children}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}

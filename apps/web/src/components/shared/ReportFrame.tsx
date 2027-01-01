import type { ReactNode } from 'react'

/** One surface for the primary finding and its optional, scope-matched context. */
export function ReportFrame({ children, comparison, className = '' }: {
  children: ReactNode
  comparison?: ReactNode
  className?: string
}) {
  const split = comparison != null && comparison !== false
  return (
    <div className={`report-frame material-base min-w-0 ${className}`}>
      <div className={split ? 'grid min-w-0 @min-[58rem]:grid-cols-[minmax(0,63fr)_minmax(0,37fr)]' : 'min-w-0'}>
        <div className="min-w-0 p-4 sm:p-5">{children}</div>
        {split && (
          <div className="min-w-0 border-t border-default p-4 sm:p-5 @min-[58rem]:border-l @min-[58rem]:border-t-0">
            {comparison}
          </div>
        )}
      </div>
    </div>
  )
}

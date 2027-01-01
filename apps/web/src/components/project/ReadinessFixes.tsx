import type { ReadinessFix } from '../../lib/opportunities.js'
import { cn } from '../../lib/utils.js'
import { PHONE_ROW, PHONE_ROW_FACT, PHONE_ROW_NAME } from '../shared/phone-rows.js'

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const ONE_DECIMAL = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** Agent Readiness checks with what to do, how many pages need it and about how many points it could add. */
export function ReadinessFixesTable({ headingId, label, fixes, onOpen }: {
  headingId?: string
  label?: string
  fixes: readonly ReadinessFix[]
  /** Opens one check. Without it the names are plain text. */
  onOpen?: (factorId: string) => void
}) {
  const most = Math.max(0, ...fixes.map(fix => fix.points ?? 0))
  const withPoints = most > 0
  return (
    <table aria-labelledby={headingId} aria-label={label} className="w-full border-collapse text-left text-copy-15 wrap-anywhere max-md:block">
      <thead className="max-md:sr-only">
        <tr className="h-11 border-b border-(--line-control) text-copy-14 text-secondary">
          <th scope="col" className="pr-4 font-normal">Check</th>
          <th scope="col" className="w-[42%] pr-4 font-normal">What to do</th>
          <th scope="col" className="w-[140px] pr-4 font-normal">Pages</th>
          {withPoints && <th scope="col" className="w-[190px] font-normal">Points it could add</th>}
        </tr>
      </thead>
      <tbody className="max-md:block">
        {fixes.map(fix => (
          <tr key={fix.factorId} className={cn('md:h-12 border-b border-(--line-row)', PHONE_ROW)}>
            <td className={cn('py-3 pr-4 font-medium text-primary', PHONE_ROW_NAME)}>
              {onOpen
                ? <button type="button" onClick={() => onOpen(fix.factorId)} className="text-left hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)">{fix.name}</button>
                : fix.name}
            </td>
            <td className={cn('py-3 pr-4 text-copy-14 text-secondary max-md:w-full max-md:py-0 max-md:pr-0')}>{fix.action ?? 'See the pages it affects'}</td>
            <td className={cn('py-3 pr-4 tabular-nums text-primary', PHONE_ROW_FACT)}>
              {fix.pages === null
                ? <span className="text-copy-14 text-secondary">Not counted</span>
                : <>{INTEGER.format(fix.pages)} <span className="text-secondary">of {INTEGER.format(fix.pagesAudited)}<span className="md:hidden"> pages</span></span></>}
            </td>
            {withPoints && (
              <td className={cn('py-3 tabular-nums text-primary', PHONE_ROW_FACT)}>
                {fix.points === null ? <span className="text-copy-14 text-secondary">Not known</span> : (
                  <span className="inline-flex items-center gap-1 md:gap-3">
                    <span className="md:min-w-7">{ONE_DECIMAL.format(fix.points)}</span>
                    <span className="md:hidden text-secondary">points</span>
                    <span aria-hidden="true" className="h-1.5 w-24 overflow-hidden rounded-full bg-(--picked) max-md:hidden">
                      <span className="block h-full rounded-full bg-(--you)" style={{ width: `${fix.points / most * 100}%` }} />
                    </span>
                  </span>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

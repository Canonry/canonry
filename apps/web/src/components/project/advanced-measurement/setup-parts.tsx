import { useContext, type ComponentProps, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'

import { cn } from '../../../lib/utils.js'
import { ActionMenu } from '../../shared/ActionMenu.js'
import { CountTabLabel, countTabClass } from '../../shared/CountTabs.js'
import { DataTableSearch } from '../../shared/DataTableControls.js'
import { TickBox } from '../../shared/SettingRows.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { PageHead, PageHeadTarget } from '../page-head.js'
import type { SetupStepStatus } from './setup-steps.js'

export type AdvancedMeasurementAccess = 'editor' | 'viewer'

/** The size of a step's own buttons. Buttons inside a row stay `size="sm"`. */
export const ACTION = 'h-10 rounded-lg px-4 text-copy-15-strong'

/** A form that opens above the list it adds to. */
export const PANEL = 'rounded-xl border border-(--line-control) bg-(--card) p-5 sm:p-6'

export const TABLE = 'w-full table-fixed border-collapse'
export const HEAD_ROW = 'border-b border-(--line-control) text-left text-copy-14 text-secondary'
export const HEAD_CELL = 'h-11 pr-4 font-normal'
export const ROW = 'h-15 border-b border-(--line-row) text-copy-15 text-primary'
export const CELL = 'py-2 pr-4 wrap-anywhere'
/** A choice that stands in a line of its own, outside a labelled `Field`. */
export const SELECT = 'h-10 min-w-0 max-w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you) disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11'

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

/** A step's name and one line on what to do in it, with the step's own actions beside them. */
export function StepHeading({ id, description, actions, children }: { id: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div>
        <h2 id={id} className="text-heading-24 text-primary outline-none">{children}</h2>
        {description ? <p className="mt-1.5 max-w-[640px] text-copy-15 text-secondary">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
    </div>
  )
}

const MARK = 'grid size-5 shrink-0 place-items-center rounded-full text-label-12 font-semibold tabular-nums'

/** How a step stands: a tick, an exclamation mark, or its number. The words for it go beside the mark. */
export function StepMark({ state, number, current = false }: { state: SetupStepStatus['state']; number?: number; current?: boolean }) {
  if (current) return <span aria-hidden="true" className={cn(MARK, 'bg-accent text-on-inverse')}>{number}</span>
  if (state === 'done') return <span aria-hidden="true" className={cn(MARK, 'bg-positive-fill text-bg')}><Check className="size-3" strokeWidth={3.5} /></span>
  // The amber is the same in both themes, so the mark on it is dark in both.
  if (state === 'fix') return <span aria-hidden="true" className={cn(MARK, 'bg-caution-fill text-black')}>!</span>
  return <span aria-hidden="true" className={cn(MARK, 'border border-(--ds-gray-700) text-secondary')}>{number}</span>
}

/** One line under a list about what is still open in it. */
export function OpenPoint({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2 text-copy-15 text-primary">
      <span aria-hidden="true" className="mt-1 grid size-4 shrink-0 place-items-center rounded-full bg-caution-fill text-label-12 font-semibold text-black">!</span>
      <span>{children}</span>
    </p>
  )
}

/** The choices of a list's own filter, with how many rows each one holds. */
export function CountedFilter<Id extends string>({ label, options, value, onChange }: {
  label: string
  options: readonly { id: Id; label: string; count: number }[]
  value: Id
  onChange: (id: Id) => void
}) {
  // A row of choices stops being quick to read once a setup has more than a few groups.
  if (options.length > 6) {
    const shown = options.find(option => option.id === value)
    return (
      <ActionMenu menuLabel={label} label={shown ? `${shown.label} ${shown.count.toLocaleString('en-US')}` : label}
        items={options.map(option => ({ key: option.id, label: `${option.label} ${option.count.toLocaleString('en-US')}`, selected: option.id === value, onSelect: () => onChange(option.id) }))} />
    )
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" role="group" aria-label={label}>
      {options.map(option => (
        <button key={option.id} type="button" aria-pressed={option.id === value} onClick={() => onChange(option.id)} className={countTabClass(option.id === value)}>
          <CountTabLabel label={option.label} count={option.count} />
        </button>
      ))}
    </div>
  )
}

/** The search of a list inside a form. The list follows the typing, so Enter there must not send the form. */
export function FormSearch(props: ComponentProps<typeof DataTableSearch>) {
  return (
    <div className="contents" onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}>
      <DataTableSearch {...props} />
    </div>
  )
}

/** A row's tick. Stacked on a phone, it stands beside the row's name instead of on a line of its own. */
export function TickCell({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <td className="@max-[760px]:absolute @max-[760px]:top-1 @max-[760px]:left-0 @max-[760px]:p-0!">
      <label className="-ml-3 flex size-11 cursor-pointer items-center justify-center">
        <TickBox aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
      </label>
    </td>
  )
}
/** The name cell beside a `TickCell`. On a phone it keeps clear of the tick, and of the row's button at the other end. */
export const TICKED_CELL = '@max-[760px]:col-span-full! @max-[760px]:pr-20! @max-[760px]:pl-9!'

/** The head cell over a column of ticks, which ticks every row that is shown. */
export function TickAllHead({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <th scope="col" className="h-11 w-15 text-left font-normal">
      <label className="-ml-3 flex size-11 cursor-pointer items-center justify-center">
        <TickBox aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
      </label>
    </th>
  )
}
/** The same as a line of its own, for a phone, where a stacked table has no head. */
export function TickAllLine({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="hidden min-h-11 cursor-pointer items-center gap-[18px] border-b border-(--line-control) text-copy-14 text-secondary @max-[760px]:flex">
      <TickBox checked={checked} disabled={disabled} onChange={onChange} />{label}
    </label>
  )
}

/** The first line in a `SelectionBar`: on a phone it stands alone, beside the button that clears the selection. */
export const BAR_FIRST_LINE = 'max-sm:w-full max-sm:pr-9'

/** A list with a bar over its end: a control that takes the focus scrolls clear of the bar. */
export const LIST_UNDER_BAR = '[&_:is(a,button,input,textarea)]:scroll-mb-28'

/** What to do with the ticked rows. It stays in view while the list scrolls under it. */
export function SelectionBar({ label, wide = false, onClear, children }: { label: string; wide?: boolean; onClear: () => void; children: ReactNode }) {
  return (
    <div className="pointer-events-none sticky bottom-5 z-10 mt-6 flex justify-center">
      <div
        role="region"
        aria-label={label}
        className={cn(
          'pointer-events-auto relative flex max-w-full flex-wrap items-center gap-x-3 gap-y-2.5 rounded-[14px] border border-(--line-control) bg-(--card) px-5 py-4 shadow-xl sm:pr-12',
          wide ? 'w-full' : 'max-sm:w-full sm:py-2.5',
        )}
      >
        {children}
        <button
          type="button"
          aria-label="Clear selection"
          onClick={onClear}
          className={cn(
            'absolute right-2 grid size-9 place-items-center rounded-lg text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--you) pointer-coarse:size-11',
            // On a phone the button stands with the first line, which keeps clear of it with `BAR_FIRST_LINE`.
            // A wide bar can hold more than one line on a computer too. There the button stands with the last one.
            'max-sm:top-2',
            wide ? 'sm:bottom-[18px]' : 'sm:top-1/2 sm:-translate-y-1/2',
          )}
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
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

/** What a run of a list shows, and the button for the rest of it. */
export function ListFoot({ children }: { children: ReactNode }) {
  return <div className="mt-4 flex flex-wrap items-center gap-3 text-copy-14 text-secondary">{children}</div>
}

/**
 * A step's last row: back at one side, the way on at the other. It stays at the bottom of the window while a long list
 * scrolls behind it. A selection or an open form has buttons of its own, and then this row waits under the list.
 */
export function StepActions({ pinned = true, children }: { pinned?: boolean; children: ReactNode }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-3 border-t border-(--line-row) bg-bg py-4 [&>:last-child]:ml-auto', pinned && 'sticky bottom-0 z-10')}>
      {children}
    </div>
  )
}

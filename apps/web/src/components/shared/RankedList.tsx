import type { ReactNode } from 'react'
import { cn } from '../../lib/utils.js'

export interface RankedListItem {
  /** Stable identifier for React keys and `selectedKey` matching. Defaults to `label`. */
  key?: string
  /** Primary display label for the row. */
  label: string
  /** Full label shown on hover when clipped; defaults to `label`. */
  title?: string
  /** Optional leading rank index (e.g., 1, 2, 3). */
  rank?: number | string
  /** Optional leading icon or logo (sized to 18x18). */
  icon?: ReactNode
  /** Right-aligned display value. */
  value: ReactNode
  /** Optional screen-reader-only suffix appended after `value`. */
  valueSrText?: string
  /** Fill bar width as a 0..1 fraction. Values <= 0 or non-finite omit the fill bar. */
  ratio?: number
  /** Marks this row as the tracked site ("you"), using `--you-fill` and semibold weight. */
  isYou?: boolean
  /** Marks this row as picked/selected (renders `--rival` inset outline and `aria-pressed`). */
  selected?: boolean
  /** Forces interactive button mode (`true`) or static row mode (`false`). */
  interactive?: boolean
  /** Row-level click handler; enables interactive button mode when set. */
  onClick?: () => void
  /** Disables the button in interactive mode. */
  disabled?: boolean
}

export interface RankedListProps {
  items: readonly RankedListItem[]
  /** Optional handler making rows interactive buttons unless an item sets `interactive: false`. */
  onSelect?: (item: RankedListItem) => void
  /** Key of the currently selected item (matched against `item.key ?? item.label`). */
  selectedKey?: string | null
  /** Accessible label for the list. */
  ariaLabel?: string
  /** ID of the heading labelling the list. */
  ariaLabelledBy?: string
  /** Shown when `items` is empty. */
  empty?: ReactNode
  /** Optional footer slot below the list (e.g., "All 9 brands" link or base note). */
  footer?: ReactNode
  className?: string
}

function clampRatio(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return 0
  return Math.min(1, ratio)
}

/**
 * Frameless ranked list where the horizontal bar is the row itself (`.rank .row`).
 * Supports static display rows and interactive rival-picker buttons with `aria-pressed`.
 */
export function RankedList({
  items,
  onSelect,
  selectedKey,
  ariaLabel,
  ariaLabelledBy,
  empty,
  footer,
  className,
}: RankedListProps) {
  return (
    <div className={className}>
      {items.length === 0 ? (
        empty !== undefined && empty !== null ? (
          <div className="px-3.5 py-3 text-copy-14 text-secondary">{empty}</div>
        ) : null
      ) : (
        <ul
          data-rank=""
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className="grid grid-cols-[minmax(0,1fr)] gap-1"
        >
          {items.map((item, index) => {
            const matchKey = item.key ?? item.label
            const reactKey = item.key ?? `${item.label}-${index}`
            const fillRatio = clampRatio(item.ratio)
            const isSelected = Boolean(item.selected ?? (selectedKey != null && matchKey === selectedKey))
            const isInteractive = item.interactive ?? Boolean(item.onClick || onSelect)
            const handleClick = () => {
              item.onClick?.()
              onSelect?.(item)
            }

            const rowClass = cn(
              'relative z-0 flex h-11 w-full items-center gap-4 rounded-lg px-3.5 text-left text-copy-15 text-primary',
              item.isYou && 'font-semibold',
              isInteractive && 'cursor-pointer transition-colors duration-150 motion-reduce:transition-none hover:bg-(--row-fill) disabled:cursor-default disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
              isInteractive && isSelected && 'shadow-[inset_0_0_0_1.5px_var(--rival)]',
            )

            const content = (
              <>
                {fillRatio > 0 && (
                  <i
                    aria-hidden="true"
                    className={cn(
                      'pointer-events-none absolute inset-y-0 left-0 -z-10 min-w-[3px] rounded-lg',
                      item.isYou ? 'bg-(--you-fill)' : 'bg-(--row-fill)',
                    )}
                    style={{ width: `${fillRatio * 100}%` }}
                  />
                )}
                <span className="flex min-w-0 flex-1 items-center gap-3">
                  {item.rank !== undefined && (
                    <em className={cn('w-5 shrink-0 not-italic tabular-nums', item.isYou ? 'text-inherit' : 'text-secondary')}>
                      {item.rank}
                    </em>
                  )}
                  {item.icon !== undefined && item.icon !== null && (
                    <span
                      aria-hidden="true"
                      className="flex size-[18px] shrink-0 items-center justify-center [&>img]:size-[18px] [&>svg]:size-[18px]"
                    >
                      {item.icon}
                    </span>
                  )}
                  <span data-quote="" title={item.title ?? item.label} className="min-w-0 truncate">
                    {item.label}
                  </span>
                </span>
                <span className={cn('shrink-0 text-right tabular-nums', item.isYou ? 'font-semibold' : 'font-medium')}>
                  {item.value}
                  {item.valueSrText ? <span className="sr-only"> {item.valueSrText}</span> : null}
                </span>
              </>
            )

            return (
              <li key={reactKey}>
                {isInteractive ? (
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    disabled={item.disabled}
                    className={rowClass}
                    onClick={handleClick}
                  >
                    {content}
                  </button>
                ) : (
                  <div className={rowClass}>
                    {content}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {footer !== undefined && footer !== null && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 px-3.5 text-copy-14 text-secondary">
          {footer}
        </div>
      )}
    </div>
  )
}

import { ChevronDown } from 'lucide-react'
import { cn } from '../../lib/utils.js'

export type SortDir = 'asc' | 'desc'

export interface TableSort<K extends string> {
  key: K
  dir: SortDir
}

/** The sorted column turns around. Another column starts in its own first direction. */
export function nextSort<K extends string>(current: TableSort<K>, key: K, firstDir: SortDir = 'desc'): TableSort<K> {
  if (current.key === key) return { key, dir: current.dir === 'desc' ? 'asc' : 'desc' }
  return { key, dir: firstDir }
}

/** Order by a value the API sent; a missing value sorts last in either direction. */
export function compareNullsLast<T>(valueOf: (item: T) => number | null, dir: SortDir) {
  return (a: T, b: T): number => {
    const av = valueOf(a)
    const bv = valueOf(b)
    if (av === null || bv === null) return Number(av === null) - Number(bv === null)
    return dir === 'asc' ? av - bv : bv - av
  }
}

/**
 * A column name that sorts its table: the one header every sortable table uses.
 * The arrow stands beside the sorted column only, and `aria-sort` says the same.
 */
export function SortableHeader({
  label,
  dir,
  onClick,
  align = 'left',
  title,
  className,
}: {
  label: string
  /** The direction this column is sorted in, or `null` when another column is. */
  dir: SortDir | null
  onClick: () => void
  align?: 'left' | 'right'
  title?: string
  className?: string
}) {
  return (
    <th
      scope="col"
      aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
      className={cn(
        'h-11 border-b border-(--line-control) text-copy-14 font-normal text-secondary',
        align === 'right' ? 'pl-4 text-right' : 'pr-4 text-left',
        className,
      )}
    >
      <button
        type="button"
        title={title}
        onClick={onClick}
        className={cn(
          'inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-sm transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11',
          align === 'right' && 'flex-row-reverse',
          dir ? 'text-primary' : 'text-secondary',
        )}
      >
        <span>{label}</span>
        {dir ? <ChevronDown aria-hidden="true" className={cn('size-3.5 shrink-0', dir === 'asc' && 'rotate-180')} /> : null}
      </button>
    </th>
  )
}

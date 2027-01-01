import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { useRowRevealFocus } from '../../hooks/use-row-reveal-focus.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { cn } from '../../lib/utils.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { DEFAULT_SHOW_MORE_STEP, MiddleTruncatedText, ShowMoreRows, useClientTable } from '../shared/DataTableControls.js'
import { SortableHeader, nextSort, type SortDir, type TableSort } from '../shared/SortableHeader.js'

/** Rows a report's list shows at first, and rows on one page of a list read page by page. */
export const REPORT_ROWS = 10

/** Folds the chart away and brings it back. The figures above it stay. */
export function TrendToggle({ expanded, onChange }: { expanded: boolean; onChange: (expanded: boolean) => void }) {
  return (
    <button type="button" aria-expanded={expanded} onClick={() => onChange(!expanded)}
      className="min-h-8 rounded-sm text-copy-14 font-medium text-secondary transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11">
      {expanded ? 'Hide trend' : 'Show trend'}
    </button>
  )
}

export type ReportOrder = TableSort<string>
export type ReportColumn<Row> = {
  key: string
  label: string
  /** The name the search engine's own tool gives it. */
  title?: string
  /** A count, share or rank: sorts from the largest first. */
  number?: boolean
  /** The direction a first click sorts in, where that is not the usual one. */
  first?: SortDir
  /** A width class. The columns without one share the space that is left. */
  width?: string
  /** Stands behind the Columns menu until someone picks it. */
  more?: boolean
  align?: 'right'
  /** Says what the column counts, on its name. */
  help?: string
  /** `false` where the rows on screen are only the newest of many, so an order of their own would mislead. */
  sortable?: boolean
  value: (row: Row) => number | string | null | undefined
  render?: (row: Row) => ReactNode
  /** What a CSV file holds, where that is not `value`. */
  csv?: (row: Row) => number | string | null | undefined
}

/**
 * The rows of one report list: searched, sorted and cut to what is on screen. A list with a pager
 * hands over its own `order` and `sort`, and the page of `rows` to show; any other list grows.
 */
export function useReportTable<Row>(rows: readonly Row[], columns: readonly ReportColumn<Row>[], {
  search, initialOrder, external,
}: {
  search?: (row: Row) => string
  initialOrder?: ReportOrder
  external?: { order: ReportOrder; sort: (order: ReportOrder) => void; page: number }
} = {}) {
  const [localOrder, setOrder] = useState<ReportOrder | undefined>(initialOrder)
  const [shown, setShown] = useState(REPORT_ROWS)
  const order = external ? external.order : localOrder
  const active = columns.find(column => column.key === order?.key)
  // Preserve the API order for ties. Missing readings stay last either way.
  const sorted = active && order ? [...rows].sort((left, right) => {
    const a = active.value(left)
    const b = active.value(right)
    if (a == null || b == null) return Number(a == null) - Number(b == null)
    const comparison = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })
    return order.dir === 'asc' ? comparison : -comparison
  }) : rows
  const local = useClientTable({ rows: sorted, pageSize: shown, getSearchText: search })
  const table = external ? { ...local, rows: sorted.slice((external.page - 1) * REPORT_ROWS, external.page * REPORT_ROWS) } : local
  const { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus } = useRowRevealFocus(table.rows.length)

  function sortBy(column: ReportColumn<Row>) {
    const first = column.first ?? (column.number ? 'desc' : 'asc')
    const next = order ? nextSort(order, column.key, first) : { key: column.key, dir: first }
    if (external) external.sort(next)
    else setOrder(next)
    table.setPage(1)
  }
  function showMore() {
    expectRevealAt(table.rows.length)
    setShown(table.rows.length + DEFAULT_SHOW_MORE_STEP)
  }
  function showFewer() {
    setShown(REPORT_ROWS)
    restoreControlFocus()
  }
  return { ...table, columns, order, sortBy, tbodyRef, buttonRef, showMore, showFewer }
}

/** The column names of a report list, each of which sorts it. */
export function ReportHeadings<Row>({ columns, order, sortBy }: Pick<ReturnType<typeof useReportTable<Row>>, 'columns' | 'order' | 'sortBy'>) {
  return columns.map(column => column.sortable === false ? (
    <th key={column.key} scope="col" title={column.help ?? column.title}
      className={cn('h-11 border-b border-(--line-control) text-copy-14 font-normal whitespace-nowrap text-secondary', column.align === 'right' ? 'pl-4 text-right' : 'pr-4 text-left', column.width)}>
      {column.label}
    </th>
  ) : (
    <SortableHeader key={column.key} label={column.label} title={column.help ?? column.title} className={column.width} align={column.align}
      dir={order?.key === column.key ? order.dir : null} onClick={() => sortBy(column)} />
  ))
}

const plainCell = (value: number | string | null | undefined) => typeof value === 'number' ? value.toLocaleString('en-US') : value ?? 'Unknown'

/** One report list: sortable columns, one line a row, cards on a phone. With `itemLabel` it grows in steps below its rows. */
export function ReportRows<Row>({ table, label, itemLabel, rowKey, actions, note, further }: {
  table: ReturnType<typeof useReportTable<Row>>
  label: string
  /** Plural, for "Show all 24 pages". Leave it out where the caller pages the rows. */
  itemLabel?: string
  rowKey: (row: Row, index: number) => string
  actions?: (row: Row) => ReactNode
  /** Says what the rows leave out ("The 500 queries with the most clicks of 2,340"). */
  note?: ReactNode
  /** Rows the server still holds: Show more reads on once the loaded ones run out. */
  further?: { loading: boolean; load: () => void }
}) {
  // Columns with a set width would press the first one flat, so a wide table scrolls inside its own frame.
  const wide = table.columns.length > 6
  function showMore() {
    if (further && table.rows.length + DEFAULT_SHOW_MORE_STEP > table.totalRows) further.load()
    table.showMore()
  }
  return (
    <>
      <div className={cn('stack-table overflow-x-auto', wide && 'wide')}>
        <table aria-label={label} className="w-full table-fixed border-collapse text-copy-15">
          <thead>
            <tr className="border-b border-(--line-control)">
              <ReportHeadings {...table} />
              {actions && <th scope="col" className="h-11 w-[116px]"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody ref={table.tbodyRef}>{table.rows.map((row, index) => (
            <tr key={rowKey(row, index)} className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked) focus-within:bg-(--picked)">
              {table.columns.map((column, position) => (
                <td key={column.key} data-label={position === 0 ? undefined : column.label}
                  className={cn('py-2 [overflow-wrap:anywhere]', column.align === 'right' ? 'pl-4 text-right max-sm:pl-0 max-sm:text-left' : 'pr-4', position === 0 ? 'font-medium text-primary' : column.number ? 'tabular-nums text-primary' : 'text-copy-14 text-secondary')}>
                  {column.render ? column.render(row) : plainCell(column.value(row))}
                </td>
              ))}
              {actions && <td className="text-right">{actions(row)}</td>}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {itemLabel && <ShowMoreRows visibleCount={table.rows.length} totalCount={table.totalRows} itemLabel={itemLabel} initialLimit={REPORT_ROWS}
        buttonRef={table.buttonRef} hasMore={Boolean(further)} disabled={further?.loading} onShowMore={showMore} onShowFewer={table.showFewer} note={note} />}
    </>
  )
}

/** A page's address as a list shows it. The scheme is the same on every row, and the whole address is the title. */
export function PageAddress({ url, ...text }: { url: string } & Pick<ComponentProps<typeof MiddleTruncatedText>, 'className' | 'headLength' | 'tailLength'>) {
  return <MiddleTruncatedText value={url.replace(/^https?:\/\//, '')} title={url} {...text} />
}

/** The words of a row that open everything known about it. */
export function RowSheet({ label, title, description, children }: { label: ReactNode; title: string; description?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <button type="button" ref={trigger} onClick={() => setOpen(true)} aria-haspopup="dialog"
        className="group/row flex max-w-full items-center gap-1 rounded-sm text-left underline-offset-4 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)">
        <span className="min-w-0 [overflow-wrap:anywhere] group-hover/row:underline">{label}</span>
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
      </button>
      <SheetContent onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <SheetHeader>
          <SheetTitle className="[overflow-wrap:anywhere]">{title}</SheetTitle>
          {description && <SheetDescription className="[overflow-wrap:anywhere]">{description}</SheetDescription>}
        </SheetHeader>
        <div className="mt-5 min-h-0 overflow-y-auto">{children}</div>
      </SheetContent>
    </Sheet>
  )
}

/** Names and values in a row's sheet, one under the other. */
export function RowFacts({ facts }: { facts: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="divide-y divide-(--line-row) text-copy-14">
      {facts.map(([name, value]) => (
        <div className="grid items-baseline gap-1 py-3 sm:grid-cols-[10rem_minmax(0,1fr)]" key={name}>
          <dt className="text-secondary">{name}</dt>
          <dd className="tabular-nums text-primary [overflow-wrap:anywhere] sm:text-right">{value ?? 'Unknown'}</dd>
        </div>
      ))}
    </dl>
  )
}

/** A page's address that opens everything known about its row. */
export function ReportUrl({ url, path, title, facts }: {
  url: string
  /** The path alone, where the page names the site. */
  path?: string
  title: string
  facts: readonly (readonly [string, ReactNode])[]
}) {
  const href = safeExternalUrl(url)
  return (
    <RowSheet title={title}
      label={path ? <MiddleTruncatedText value={path} title={url} headLength={25} tailLength={13} /> : <PageAddress url={url} headLength={25} tailLength={13} />}
      description={href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{url}</a> : url}>
      <RowFacts facts={facts} />
    </RowSheet>
  )
}

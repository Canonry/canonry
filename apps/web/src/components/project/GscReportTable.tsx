import { useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { DataTablePagination, MiddleTruncatedText, useClientTable } from '../shared/DataTableControls.js'

export const reportSelect = 'setup-input h-9 min-w-0 max-w-full py-1 text-label-13'

export function TrendToggle({ expanded, onChange }: { expanded: boolean; onChange: (expanded: boolean) => void }) {
  const Icon = expanded ? ChevronUp : ChevronDown
  return (
    <Button size="sm" type="button" variant="ghost" aria-expanded={expanded} onClick={() => onChange(!expanded)}>
      {expanded ? 'Hide trend' : 'Show trend'} <Icon aria-hidden="true" className="size-4" />
    </Button>
  )
}

export type ReportOrder = { key: string; dir: 'asc' | 'desc' }
type Column = { key: string; label: string; right?: boolean; first?: ReportOrder['dir'] }
export type ReportColumn<Row> = Column & {
  value: (row: Row) => number | string | null | undefined
  render?: (row: Row) => ReactNode
}

export function useReportTable<Row>(rows: readonly Row[], columns: readonly ReportColumn<Row>[], {
  search, initialOrder, size = 10, external,
}: {
  search?: (row: Row) => string
  initialOrder?: ReportOrder
  size?: number
  external?: { order?: ReportOrder; sort: (value?: ReportOrder) => void; resize: (size: number) => void }
} = {}) {
  const [localOrder, setOrder] = useState<ReportOrder | undefined>(initialOrder)
  const [localSize, setPageSize] = useState(size)
  const order = external ? external.order : localOrder
  const pageSize = external ? size : localSize
  const active = columns.find(column => column.key === order?.key)
  // Preserve the API order for ties. Missing readings stay last either way.
  const sorted = active && order ? [...rows].sort((left, right) => {
    const a = active.value(left)
    const b = active.value(right)
    if (a == null || b == null) return Number(a == null) - Number(b == null)
    const comparison = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true })
    return order.dir === 'asc' ? comparison : -comparison
  }) : rows
  const table = useClientTable({ rows: sorted, pageSize, getSearchText: search })
  function sort(next: ReportOrder | undefined) {
    if (external) external.sort(next)
    else setOrder(next)
    table.setPage(1)
  }
  function resize(next: number) {
    if (external) external.resize(next)
    else setPageSize(next)
    table.setPage(1)
  }
  return { ...table, order, sort, resize, columns }
}

type SortProps = { order?: ReportOrder; sort: (order: ReportOrder | undefined) => void }

export function ReportHeading({ column, order, sort, children }: SortProps & { column: Column; children?: ReactNode }) {
  const direction = order?.key === column.key ? order.dir : undefined
  const Indicator = direction === 'asc' ? ArrowUp : direction ? ArrowDown : ArrowUpDown
  return (
    <th scope="col" className={column.right ? 'text-right' : 'text-left'} aria-sort={!direction ? 'none' : direction === 'asc' ? 'ascending' : 'descending'}>
      <button type="button" className={`group inline-flex items-center gap-1 rounded hover:text-primary focus-visible:ring-2 focus-visible:ring-mono-400 ${column.right ? 'flex-row-reverse text-right' : 'text-left'} ${direction ? 'text-primary' : 'text-inherit'}`}
        onClick={() => sort({ key: column.key, dir: direction ? direction === 'asc' ? 'desc' : 'asc' : column.first ?? (column.right ? 'desc' : 'asc') })}>
        {column.label}
        <Indicator aria-hidden="true" className={direction ? 'size-3.5 shrink-0 text-primary' : 'size-3.5 shrink-0 text-muted opacity-60 group-hover:opacity-100 group-focus-visible:opacity-100'} />
      </button>
      {children}
    </th>
  )
}

export function ReportSort({ columns, order, sort, className = 'sm:hidden' }: SortProps & { columns: readonly Column[]; className?: string }) {
  return (
    <select aria-label="Sort results" className={`${reportSelect} ${className}`}
      value={order ? `${order.key}-${order.dir}` : ''}
      onChange={event => {
        const option = event.target.selectedOptions.item(0)
        sort(option?.dataset.key ? { key: option.dataset.key, dir: option.dataset.dir === 'desc' ? 'desc' : 'asc' } : undefined)
      }}>
      <option value="">Default order</option>
      {columns.flatMap(column => ['asc', 'desc'].map(dir =>
        <option key={column.key + dir} data-key={column.key} data-dir={dir} value={`${column.key}-${dir}`}>
          {column.label} {dir === 'asc' ? 'ascending' : 'descending'}
        </option>))}
    </select>
  )
}

const REPORT_PAGE_SIZES = [5, 10, 25, 50] as const

export function ReportPager({ page, pageSize, setPage, resize, totalRows, visibleRows, label, disabled }: {
  page: number
  pageSize: number
  setPage: (page: number) => void
  resize: (size: number) => void
  visibleRows: number
  totalRows: number
  label: string
  disabled?: boolean
}) {
  if (!visibleRows || (totalRows <= REPORT_PAGE_SIZES[0] && totalRows === visibleRows)) return null
  const pages = Math.ceil(totalRows / pageSize)
  const jump = pages > 1 ? (
    <form className="flex items-center gap-1.5 whitespace-nowrap tabular-nums" onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.reset()
    }} onSubmit={event => {
      event.preventDefault()
      const input = event.currentTarget.elements.namedItem('page')
      if (input instanceof HTMLInputElement && input.validity.valid) setPage(input.valueAsNumber)
    }}>
      Page
      <input type="number" key={`${page}-${pages}`} name="page" min="1" max={pages} required disabled={disabled} defaultValue={page}
        aria-label="Go to page" className="setup-input h-8 w-16 px-1 py-1 text-center text-label-13" />
      of {pages.toLocaleString('en-US')}
      <Button size="sm" type="submit" variant="ghost" className="px-2" disabled={disabled}>Go</Button>
    </form>
  ) : undefined
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <DataTablePagination className="mt-0! min-w-0 grow" page={page} pageSize={pageSize} visibleRows={visibleRows} totalRows={totalRows}
        disabled={disabled} onPageChange={setPage} itemLabel={label} pageControl={jump} />
      <select className="setup-input ml-auto h-8 min-w-0 py-1 text-label-13" aria-label="Rows per page" disabled={disabled}
        value={pageSize} onChange={event => resize(Number(event.target.value))}>
        {REPORT_PAGE_SIZES.map(size => <option key={size} value={size}>{size} rows</option>)}
      </select>
    </div>
  )
}

export function ReportRows<Row>({ table, label, rowKey, actions }: {
  table: ReturnType<typeof useReportTable<Row>>
  label: string
  rowKey: (row: Row, index: number) => string
  actions?: (row: Row) => ReactNode
}) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table role="table" aria-label={label} className="data-table gsc-report-table tabular-nums [&_tbody_tr]:border-subtle [&_tbody_tr]:focus-within:bg-surface">
        <thead role="rowgroup" className="max-sm:hidden"><tr role="row">
          {table.columns.map(column => <ReportHeading key={column.key} column={column} order={table.order} sort={table.sort} />)}
          {actions && <th scope="col"><span className="sr-only">Actions</span></th>}
        </tr></thead>
        <tbody role="rowgroup">{table.rows.map((row, index) => (
          <tr key={rowKey(row, index)} role="row">
            {table.columns.map(column => (
              <td role="cell" key={column.key} data-label={column.label} className={column.right ? 'text-primary sm:text-right' : 'max-w-xs [overflow-wrap:anywhere] text-copy-13 text-secondary first:text-copy-14-strong first:text-primary'}>
                {column.render ? column.render(row) : column.value(row) ?? 'Unknown'}
              </td>
            ))}
            {actions && <td role="cell" className="text-right">{actions(row)}</td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

export function ReportUrl({ url, title, facts }: { url: string; title: string; facts: readonly (readonly [string, ReactNode])[] }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const href = safeExternalUrl(url)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <button type="button" ref={trigger} onClick={() => setOpen(true)} aria-haspopup="dialog"
        className="flex max-w-full items-center gap-1 rounded text-left hover:text-link hover:underline focus-visible:text-link focus-visible:ring-2 focus-visible:ring-mono-400">
        <MiddleTruncatedText className="min-w-0 [overflow-wrap:anywhere]" value={url} headLength={25} tailLength={13} />
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
      </button>
      <SheetContent onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">
            {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">{url}</a> : url}
          </SheetDescription>
        </SheetHeader>
        <dl className="mt-5 divide-y divide-default overflow-y-auto text-copy-14">
          {facts.map(([name, value]) => (
            <div className="grid items-baseline gap-1 py-3 sm:grid-cols-[10rem_minmax(0,1fr)]" key={name}>
              <dt className="text-secondary">{name}</dt>
              <dd className="tabular-nums text-primary [overflow-wrap:anywhere] sm:text-right">{value ?? 'Unknown'}</dd>
            </div>
          ))}
        </dl>
      </SheetContent>
    </Sheet>
  )
}

import { useCallback, useMemo, useState, type ReactNode, type Ref } from 'react'
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react'
import { trackUiSearchInput } from '../../lib/ui-telemetry.js'
import { cn } from '../../lib/utils.js'

export const DEFAULT_TABLE_PAGE_SIZE = 25
export const DEFAULT_SHOW_MORE_STEP = 100

function queryTokens(query: string): string[] {
  return query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
}

export function urlSearchText(value: string): string {
  let decoded = value
  try {
    decoded = decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    // Keep malformed URLs searchable by their raw value.
  }

  let parameters = ''
  const queryStart = value.indexOf('?')
  if (queryStart >= 0) {
    const params = new URLSearchParams(value.slice(queryStart + 1))
    params.forEach((parameterValue, key) => {
      parameters += ` ${key} ${parameterValue}`
    })
  }

  return `${value} ${decoded}${parameters}`
}

export function truncateMiddleText(value: string, headLength = 36, tailLength = 18): string {
  const characters = [...value]
  if (characters.length <= headLength + tailLength + 1) return value
  return `${characters.slice(0, headLength).join('')}…${characters.slice(-tailLength).join('')}`
}

export function MiddleTruncatedText({
  value,
  headLength,
  tailLength,
  className,
  title,
}: {
  value: string
  headLength?: number
  tailLength?: number
  className?: string
  title?: string
}) {
  const displayValue = truncateMiddleText(value, headLength, tailLength)

  return (
    <span className={className} title={title ?? value}>
      {displayValue === value ? value : (
        <>
          <span className="sr-only">{value}</span>
          <span aria-hidden="true">{displayValue}</span>
        </>
      )}
    </span>
  )
}

export function useClientTable<T>({
  rows,
  getSearchText,
  pageSize = DEFAULT_TABLE_PAGE_SIZE,
}: {
  rows: readonly T[]
  getSearchText?: (row: T) => string
  pageSize?: number
}) {
  const [query, setQueryValue] = useState('')
  const [pageValue, setPageValue] = useState(1)
  const tokens = useMemo(() => queryTokens(query), [query])

  const filteredRows = useMemo(() => {
    if (tokens.length === 0 || !getSearchText) return rows
    return rows.filter((row) => {
      const searchableText = getSearchText(row).toLocaleLowerCase()
      return tokens.every((token) => searchableText.includes(token))
    })
  }, [getSearchText, rows, tokens])

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize))
  const page = Math.min(Math.max(1, pageValue), totalPages)
  const pageStart = (page - 1) * pageSize
  const pageRows = useMemo(
    () => filteredRows.slice(pageStart, pageStart + pageSize),
    [filteredRows, pageSize, pageStart],
  )

  const setQuery = useCallback((value: string) => {
    setQueryValue(value)
    setPageValue(1)
  }, [])

  const setPage = useCallback((value: number) => {
    setPageValue(Math.max(1, value))
  }, [])

  return {
    query,
    setQuery,
    page,
    setPage,
    rows: pageRows,
    filteredRows,
    totalRows: filteredRows.length,
    totalPages,
    pageSize,
    rangeStart: filteredRows.length === 0 ? 0 : pageStart + 1,
    rangeEnd: pageStart + pageRows.length,
    hasQuery: query.trim().length > 0,
  }
}

export function DataTableSearch({
  value,
  onChange,
  label,
  placeholder = 'Filter rows',
  disabled = false,
  className,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder?: string
  disabled?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        'relative flex h-10 w-[248px] max-w-full items-center rounded-lg border border-(--line-control) bg-bg text-secondary transition-colors focus-within:border-(--you) focus-within:ring-1 focus-within:ring-(--you) pointer-coarse:min-h-11',
        className,
      )}
    >
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-secondary"
      />
      <input
        type="search"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          trackUiSearchInput(event.target.value)
          onChange(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          // The list follows the typing already. Enter must not send a form that the list is part of.
          event.preventDefault()
          trackUiSearchInput(event.currentTarget.value, true)
        }}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        className="h-full w-full truncate bg-transparent pl-10 pr-9 text-copy-15 text-primary placeholder:text-secondary placeholder:opacity-100 outline-none disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value.trim().length > 0 && !disabled ? (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={`Clear ${label.toLocaleLowerCase()}`}
          className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--you)"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}

export interface ShowMoreRowsProps {
  /** Number of rows currently visible. */
  visibleCount: number
  /** Total number of rows in the list (after filtering). */
  totalCount: number
  /** Plural noun for rows, e.g. `"queries"`, `"pages"`, `"campaigns"`. */
  itemLabel?: string
  /** Batch increment shown when more than `step` rows remain. Defaults to `100`. */
  step?: number
  /** Initial collapsed row count used to decide when `"Show fewer"` appears. Defaults to `10`. */
  initialLimit?: number
  /** Server-cursor mode when additional rows exist beyond `totalCount`. */
  hasMore?: boolean
  /** Reveals the next batch or all remaining rows. */
  onShowMore?: () => void
  /** Collapses back to the initial row count (`"Show fewer"`). */
  onShowFewer?: () => void
  /** Optional subset/cap note beside the control, e.g. `"The 200 most clicked of 5,240"`. */
  note?: ReactNode
  disabled?: boolean
  /** Ref attached to the active action button for focus restoration. */
  buttonRef?: Ref<HTMLButtonElement>
  className?: string
}

/**
 * Progressive list footer matching v8 `.more-rows` (`Show N of M` + `Show all M`
 * or `Show 100 more` link button) to replace numbered pagination on v8 lists.
 */
export function ShowMoreRows({
  visibleCount,
  totalCount,
  itemLabel,
  step = DEFAULT_SHOW_MORE_STEP,
  initialLimit = 10,
  hasMore = false,
  onShowMore,
  onShowFewer,
  note,
  disabled = false,
  buttonRef,
  className,
}: ShowMoreRowsProps) {
  const remaining = Math.max(0, totalCount - visibleCount)
  const canShowMore = Boolean(onShowMore) && (remaining > 0 || hasMore)
  const canShowFewer = Boolean(onShowFewer) && visibleCount > initialLimit

  if (totalCount === 0 && !hasMore && !note) return null
  if (!canShowMore && !canShowFewer && !note) return null

  const moreLabel = remaining > step || hasMore
    ? `Show ${step.toLocaleString('en-US')} more`
    : `Show all ${totalCount.toLocaleString('en-US')}${itemLabel ? ` ${itemLabel}` : ''}`

  const linkClass = 'rounded-sm text-copy-15-strong text-link underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--you) focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11'

  return (
    <div className={cn('flex flex-wrap items-center gap-4 pt-5 text-secondary', className)}>
      {canShowMore ? (
        <button
          ref={buttonRef}
          type="button"
          disabled={disabled}
          onClick={onShowMore}
          className={linkClass}
        >
          {moreLabel}
        </button>
      ) : null}
      {canShowFewer ? (
        <button
          ref={canShowMore ? undefined : buttonRef}
          type="button"
          disabled={disabled}
          onClick={onShowFewer}
          className={linkClass}
        >
          Show fewer
        </button>
      ) : null}
      {note ? (
        <span className="text-copy-14 text-secondary">{note}</span>
      ) : remaining > 0 ? (
        <span className="text-copy-14 text-secondary tabular-nums">
          Showing {visibleCount.toLocaleString('en-US')} of {totalCount.toLocaleString('en-US')}
        </span>
      ) : null}
    </div>
  )
}

export function DataTablePagination({
  page,
  pageSize = DEFAULT_TABLE_PAGE_SIZE,
  visibleRows,
  totalRows,
  hasNextPage,
  onPageChange,
  itemLabel = 'rows',
  className,
  disabled = false,
  pageControl,
}: {
  page: number
  pageSize?: number
  visibleRows: number
  totalRows?: number
  hasNextPage?: boolean
  onPageChange: (page: number) => void
  itemLabel?: string
  className?: string
  disabled?: boolean
  pageControl?: ReactNode
}) {
  if (visibleRows === 0) return null

  const rangeStart = (page - 1) * pageSize + 1
  const rangeEnd = rangeStart + visibleRows - 1
  const totalPages = totalRows === undefined ? undefined : Math.max(1, Math.ceil(totalRows / pageSize))
  const canGoNext = hasNextPage ?? (totalPages !== undefined && page < totalPages)
  const showPageControls = page > 1 || canGoNext

  return (
    <div className={`mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-label-12 text-secondary ${className ?? ''}`}>
      <p className="tabular-nums">
        {rangeStart.toLocaleString('en-US')} to {rangeEnd.toLocaleString('en-US')}
        {totalRows === undefined
          ? `${canGoNext ? '+' : ''} ${itemLabel}`
          : ` of ${totalRows.toLocaleString('en-US')} ${itemLabel}`}
      </p>
      {showPageControls ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            title={pageControl ? 'Previous' : undefined}
            onClick={() => onPageChange(page - 1)}
            disabled={disabled || page <= 1}
            className="inline-flex items-center gap-1 rounded-md border border-base bg-bg px-2.5 py-1.5 text-strong transition hover:border-strong hover:text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-base disabled:hover:text-strong"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" />
            {pageControl ? <span className="sr-only">Previous</span> : 'Previous'}
          </button>
          {pageControl ?? <span className="tabular-nums">
            {totalPages === undefined ? `Page ${page}` : `Page ${page} of ${totalPages}`}
          </span>}
          <button
            type="button"
            title={pageControl ? 'Next' : undefined}
            onClick={() => onPageChange(page + 1)}
            disabled={disabled || !canGoNext}
            className="inline-flex items-center gap-1 rounded-md border border-base bg-bg px-2.5 py-1.5 text-strong transition hover:border-strong hover:text-primary disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-base disabled:hover:text-strong"
          >
            {pageControl ? <span className="sr-only">Next</span> : 'Next'}
            <ChevronRight aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  )
}

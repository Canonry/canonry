import { Fragment, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { ReportHeadings, type useReportTable } from './GscReportTable.js'
import { MiddleTruncatedText } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { formatChartDateLabel } from '../shared/ChartPrimitives.js'
import { cn } from '../../lib/utils.js'

/**
 * One sitemap as both search engine tabs show it. Google's and Bing's lists
 * share this table so the two read the same way: the path, one status, the URL
 * count, when it was submitted and last read, and its actions on hover.
 */
export interface SitemapRowView {
  url: string
  /** The path on the site, shown in place of the full URL. */
  label: string
  isIndex: boolean
  /** A feed type other than a sitemap (RSS, Atom), shown beside the path. */
  kind?: string
  status: { label: string; tone: 'positive' | 'caution' | 'negative' | 'neutral'; detail?: string }
  urls: number | null
  submittedAt: string | null
  lastReadAt: string | null
  /** Canonry's default sitemap for this engine. */
  isDefault?: boolean
  /** The files an index lists; undefined until they are loaded. */
  files?: readonly SitemapRowView[]
  /** The engine does not list it; the site or the other engine does. Its action stays visible. */
  missing?: boolean
}

export const SITEMAP_DEFAULT_HELP = 'Canonry uses this sitemap when a command names none.'

function day(value: string | null): string {
  return value ? formatChartDateLabel(value.slice(0, 10)) : 'Not yet'
}

/** A quiet text action inside a row. */
export function SitemapRowAction({ children, onClick, disabled, title }: { children: ReactNode; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="rounded-md px-2 py-1 text-button-14 text-secondary transition-colors hover:bg-(--card) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11"
    >
      {children}
    </button>
  )
}

export function SitemapTable({ table, expanded, loading, onToggle, actions, empty }: {
  /** The rows on screen, their order, and the columns that sort them. */
  table: Pick<ReturnType<typeof useReportTable<SitemapRowView>>, 'rows' | 'columns' | 'order' | 'sortBy' | 'tbodyRef'>
  /** Index URLs whose files are open. */
  expanded: ReadonlySet<string>
  /** Index URLs whose files are loading. */
  loading?: ReadonlySet<string>
  onToggle: (url: string) => void
  /** The row's actions, shown on hover or focus (always on touch screens). Omit for none. */
  actions?: (row: SitemapRowView, parent: SitemapRowView | null) => ReactNode
  empty: ReactNode
}) {
  const renderRow = (row: SitemapRowView, parent: SitemapRowView | null) => {
    const open = expanded.has(row.url)
    const busy = loading?.has(row.url) ?? false
    return (
      <tr key={`${parent?.url ?? ''}|${row.url}`} className="group h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)">
        <td className={cn('py-2 pr-4', parent && 'pl-9')}>
          <div className="flex items-center gap-1">
            {row.isIndex && !parent && (
              <button
                type="button"
                aria-expanded={open}
                aria-label={`${open ? 'Hide' : 'Show'} the sitemaps in ${row.label}`}
                className="-ml-1.5 grid size-7 shrink-0 place-items-center rounded-md text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:size-11"
                onClick={() => onToggle(row.url)}
              >
                {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
              </button>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <MiddleTruncatedText value={row.label} title={row.url} className="min-w-0 font-medium text-primary [overflow-wrap:anywhere]" />
              {row.isIndex && (
                <span className="shrink-0 text-copy-14 text-secondary">
                  {busy ? 'Loading…' : row.files ? `Index · ${row.files.length} ${row.files.length === 1 ? 'sitemap' : 'sitemaps'}` : 'Index'}
                </span>
              )}
              {row.kind && <span className="shrink-0 text-copy-14 text-secondary">{row.kind}</span>}
              {row.isDefault && (
                <span className="flex shrink-0 items-center gap-1 text-copy-14 text-secondary">
                  Default
                  <InfoTooltip text={SITEMAP_DEFAULT_HELP} />
                </span>
              )}
            </div>
          </div>
        </td>
        <td data-label="Status" className="py-2 pr-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <ToneBadge tone={row.status.tone}>{row.status.label}</ToneBadge>
            {row.status.detail && <span className="text-copy-14 text-secondary">{row.status.detail}</span>}
          </div>
        </td>
        <td data-label="URLs" className="py-2 pr-4 tabular-nums text-primary">{row.urls === null ? (row.missing ? 'Not listed' : 'Not reported') : row.urls.toLocaleString()}</td>
        <td data-label="Submitted" className="py-2 pr-4 text-copy-14 tabular-nums text-secondary">{row.missing ? 'Not listed' : row.submittedAt ? day(row.submittedAt) : parent ? <span title="Submitted through its sitemap index.">Via index</span> : <span title="Nobody submitted it: the engine found it on its own.">Not submitted</span>}</td>
        <td data-label="Last read" className="py-2 pr-4 text-copy-14 tabular-nums text-secondary">{row.missing ? 'Not listed' : row.lastReadAt ? day(row.lastReadAt) : 'Not yet'}</td>
        {actions && (
          <td data-label="" className="py-2 @max-[760px]:col-span-full">
            <div className={cn('flex flex-wrap justify-end gap-0.5 whitespace-nowrap @max-[760px]:justify-start @max-[760px]:-ml-2', !row.missing && 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 @max-[760px]:opacity-100 pointer-coarse:opacity-100')}>
              {actions(row, parent)}
            </div>
          </td>
        )}
      </tr>
    )
  }

  return (
    <div className="stack-table overflow-x-auto">
      <table className="w-full table-fixed border-collapse text-copy-15">
        <caption className="sr-only">Sitemaps</caption>
        <thead>
          <tr className="border-b border-(--line-control)">
            <ReportHeadings {...table} />
            {actions && <th scope="col" className="h-11 w-[260px]"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody ref={table.tbodyRef}>
          {table.rows.length === 0 && (
            <tr className="h-15 border-b border-(--line-row)"><td colSpan={table.columns.length + (actions ? 1 : 0)} className="text-copy-14 text-secondary">{empty}</td></tr>
          )}
          {table.rows.map((row) => (
            <Fragment key={row.url}>
              {renderRow(row, null)}
              {row.isIndex && expanded.has(row.url) && (row.files ?? []).map((file) => renderRow(file, row))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

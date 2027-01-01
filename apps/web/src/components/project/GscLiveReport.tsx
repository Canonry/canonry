import { useRef, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { formatPercent, GscReportDimensions, type GscReportDimension, type GscReportDto, type GscReportParams } from '@canonry/canonry-contracts'
import { fetchGscReport } from '../../api.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { DEFAULT_TABLE_PAGE_SIZE, MiddleTruncatedText } from '../shared/DataTableControls.js'
import { Button } from '../ui/button.js'

/** What the reader asks Google for. Without `siteUrl` it is the connected website. */
export type LiveRequest = Pick<GscReportParams, 'siteUrl' | 'scope' | 'type' | 'startDate' | 'endDate'>
type LiveRow = GscReportDto['rows'][number]
type Figures = Pick<LiveRow, 'clicks' | 'impressions' | 'ctr'>

/** Google answers these reads, so only the reader starts one: no retry, and none on a new focus or connection. */
export const liveQuery = { networkMode: 'always', retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false } as const
const onDemand = { networkMode: 'always', retry: false, gcTime: 1_000, meta: { skipGlobalErrorToast: true } } as const

// A website can be reconnected in another tab. Never label its new readings with
// the property selected when this dashboard opened.
export async function readLiveReport(project: string, website: string | undefined, request: GscReportParams) {
  const result = await fetchGscReport(project, { limit: DEFAULT_TABLE_PAGE_SIZE, offset: 0, ...request })
  if (result.siteUrl !== (request.siteUrl || website)) throw new Error('The connected property changed. Reload this page.')
  return result
}

type LiveReadProps = { project: string; website: string | undefined; request: LiveRequest }

// Google returns a cursor without a result count. Load additional rows only on
// request, then sort and paginate the entire loaded set without another read.
export function LiveRows({ project, website, request, dimension, initial, children }: LiveReadProps & {
  dimension: GscReportDimension
  initial: Pick<GscReportDto, 'rows' | 'nextOffset'>
  children: (rows: LiveRow[]) => ReactNode
}) {
  const [loaded, setLoaded] = useState(initial)
  const more = useMutation({
    ...onDemand,
    mutationFn: (offset: number) => readLiveReport(project, website, { ...request, dimension, offset }),
    onSuccess: result => setLoaded(current => ({ rows: [...current.rows, ...result.rows], nextOffset: result.nextOffset })),
  })
  const { rows, nextOffset } = loaded
  return (
    <div className="space-y-4">
      {children(rows)}
      {nextOffset != null && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" size="lg" disabled={more.isPending} onClick={() => more.mutate(nextOffset)}>
            {more.isPending ? 'Loading…' : more.isError ? 'Retry' : 'Load more from Google'}
          </Button>
          <span className="text-copy-14 tabular-nums text-secondary">Search and sorting cover the {rows.length.toLocaleString()} loaded rows. Google has more.</span>
        </div>
      )}
      {more.isError && <p role="alert" className="text-copy-14 text-negative">{extractErrorMessage(more.error)}</p>}
    </div>
  )
}

export type Property = { id: string; label: string }

/** The figures on screen beside those of the reader's other properties, over the same days. */
export function PropertyComparison({ properties, totals, hidden, ...read }: LiveReadProps & {
  properties: Property[]
  /** Figures of the property on screen, which are already read. */
  totals: Figures | null
  hidden: boolean
}) {
  return (
    <div className="stack-table overflow-x-auto" hidden={hidden}>
      <table aria-label="Property comparison" className="w-full table-fixed border-collapse text-copy-15">
        <thead><tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary [&_th]:h-11 [&_th]:pr-4 [&_th]:font-normal">
          <th scope="col">Property</th>
          <th scope="col" className="w-[124px]">Clicks</th>
          <th scope="col" className="w-[124px]" title="How often Google showed the site">Impressions</th>
          <th scope="col" className="w-[124px]" title="CTR: clicks out of impressions">Click rate</th>
        </tr></thead>
        <tbody>{properties.map(property => (
          <ComparisonRow key={JSON.stringify([property.id, read.request])} property={property} {...read}
            current={property.id === (read.request.siteUrl ?? '')} totals={totals} />
        ))}</tbody>
      </table>
    </div>
  )
}

// Each additional property needs its own explicit read. Accounts can have many
// unrelated profiles, so opening the comparison never fans out across them.
function ComparisonRow({ property, project, website, request, current, totals }: LiveReadProps & {
  property: Property
  current: boolean
  totals: Figures | null
}) {
  const label = useRef<HTMLTableCellElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const comparison = useMutation({
    ...onDemand,
    mutationFn: () => readLiveReport(project, website, {
      ...request, siteUrl: property.id || undefined, dimension: GscReportDimensions.total, limit: 1,
    }),
    onSuccess: () => {
      if (trigger.current?.ownerDocument.activeElement === trigger.current) label.current?.focus()
    },
  })
  const figures = current ? totals : comparison.data?.rows[0]
  return (
    <tr className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)">
      <td ref={label} tabIndex={-1} className="py-2 pr-4 font-medium text-primary [overflow-wrap:anywhere]">
        <MiddleTruncatedText value={property.label} />
        <span role="status" className="sr-only">{comparison.isSuccess && 'Comparison loaded'}</span>
      </td>
      {figures ? <>
        <td data-label="Clicks" className="pr-4 tabular-nums">{figures.clicks.toLocaleString()}</td>
        <td data-label="Impressions" className="pr-4 tabular-nums">{figures.impressions.toLocaleString()}</td>
        <td data-label="Click rate" className="pr-4 tabular-nums">{formatPercent(figures.ctr, 'fraction')}</td>
      </> : (
        <td className="text-copy-14 text-secondary" colSpan={3}>
          {current || comparison.isSuccess ? 'No data' : <>
            {comparison.isError && <span role="alert" className="mr-2 text-negative">{extractErrorMessage(comparison.error)}</span>}
            <Button ref={trigger} type="button" size="sm" variant="outline" aria-disabled={comparison.isPending}
              onClick={() => { if (!comparison.isPending) comparison.mutate() }}
              aria-label={`Compare ${property.label}`}>{comparison.isPending ? 'Loading…' : comparison.isError ? 'Retry' : 'Compare'}</Button>
          </>}
        </td>
      )}
    </tr>
  )
}

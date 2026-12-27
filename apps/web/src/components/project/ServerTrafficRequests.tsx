import { useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { TrafficEventGroupFields, TrafficEventKinds, VerificationStatuses, type TrafficEventEntry } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameTrafficEventsOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { formatSweepHour } from '../../lib/format-helpers.js'
import { eventKindLabel, filterTrafficEvents, identityOf, pathOf, statusCodeLabel, trafficResultLabel, verificationLabel, verificationOf } from '../../lib/traffic-event-filter.js'
import { useServerTrafficEvents, useServerTrafficEventsInfinite, type ServerTrafficEventsFilters } from '../../queries/server-traffic.js'
import { ChoiceMenu, type Choice } from '../shared/ChoiceMenu.js'
import { DataTableSearch } from '../shared/DataTableControls.js'
import { FailedReads } from '../shared/FailedReads.js'
import { Button } from '../ui/button.js'
import { REPORT_ROWS, ReportRows, useReportTable, type ReportColumn } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'
import { missingPathLabel } from './ServerTrafficMissingPages.js'

const PAGE_SIZE = 100
/** The most rows one file holds, read 5,000 at a time. */
const EXPORT_PAGES = 4
const EXPORT_PAGE_SIZE = 5000
const NO_FILTERS = { kind: '', agent: '', operator: '', status: '', verification: '' }

/** The rows come newest first and only some are loaded, so no column sorts them. */
const COLUMNS: readonly ReportColumn<TrafficEventEntry>[] = ([
  { key: 'when', label: 'When', width: 'w-[170px]', value: row => row.tsHour, render: row => <span className="font-normal whitespace-nowrap text-secondary">{formatSweepHour(row.tsHour)}</span> },
  { key: 'who', label: 'Who', width: 'w-[190px]', value: row => identityOf(row), render: row => <span className="block truncate" title={identityOf(row)}>{identityOf(row)}</span> },
  { key: 'company', label: 'Company', width: 'w-[130px]', more: true, value: row => row.operator },
  { key: 'why', label: 'Why', width: 'w-[180px]', value: row => eventKindLabel(row.kind) },
  { key: 'page', label: 'Page', value: row => missingPathLabel(pathOf(row)), render: row => <span className="block truncate text-copy-15 text-primary" title={missingPathLabel(pathOf(row))}>{missingPathLabel(pathOf(row))}</span> },
  { key: 'result', label: 'Result', width: 'w-[130px]', value: row => trafficResultLabel(row.status).label, render: row => {
    const { label, quiet } = trafficResultLabel(row.status)
    return <span className={quiet ? undefined : 'text-primary'}>{label}</span>
  } },
  { key: 'status', label: 'Status code', width: 'w-[160px]', more: true, value: row => statusCodeLabel(row.status) },
  { key: 'verified', label: 'Verified', width: 'w-[120px]', more: true, help: 'Yes when the request came from an address on the list the bot’s company publishes. Visits by people have none.', value: row => verificationLabel(verificationOf(row)) },
  { key: 'hits', label: 'Requests', width: 'w-[110px]', number: true, align: 'right', value: row => row.hits },
] satisfies ReportColumn<TrafficEventEntry>[]).map(column => ({ ...column, sortable: false }))

/** Every request AI companies and the people they sent made, newest first. The filters read the whole period, not only the loaded rows. */
export function ServerTrafficRequests({ project, kinds, range, tabs }: {
  project: string
  /** The kinds of traffic this page is about, comma-separated. */
  kinds: string
  range: { since: string; until: string }
  tabs: ReactNode
}) {
  const client = useQueryClient()
  const [filters, setFilters] = useState(NO_FILTERS)
  const [search, setSearch] = useState('')
  const columns = useReportColumns('server-requests', COLUMNS)
  const query: ServerTrafficEventsFilters = {
    kind: filters.kind || kinds, range,
    agent: filters.agent || undefined, operator: filters.operator || undefined, status: filters.status || undefined, verification: filters.verification || undefined,
  }
  const read = useServerTrafficEventsInfinite(project, { ...query, limit: PAGE_SIZE })
  // What there is to filter by in this period, whatever is filtered now.
  const split = useServerTrafficEvents(project, {
    kind: kinds, range, limit: 5000,
    groupBy: [TrafficEventGroupFields.agent, TrafficEventGroupFields.operator, TrafficEventGroupFields.status, TrafficEventGroupFields.verification].join(','),
  }, { keepPreviousData: true })
  const choices = useMemo(() => {
    const groups = split.data?.groups?.entries ?? []
    const list = (values: (string | undefined)[], label = (value: string) => value): Choice<string>[] =>
      [...new Set(values.filter(value => value !== undefined))].map(value => ({ value, label: label(value) })).sort((a, b) => a.label.localeCompare(b.label))
    return {
      agent: list(groups.map(group => group.agent)),
      operator: list(groups.map(group => group.operator)),
      status: list(groups.map(group => group.status?.toString()), value => statusCodeLabel(Number(value))),
      kind: list(groups.map(group => group.kind), value => eventKindLabel(value as TrafficEventEntry['kind'])),
      verified: groups.some(group => group.verification),
    }
  }, [split.data])
  const loaded = useMemo(() => read.data?.pages.flatMap(page => page.events) ?? [], [read.data?.pages])
  const rows = useMemo(() => filterTrafficEvents(loaded, { query: search }, 'hour'), [loaded, search])
  const table = useReportTable(rows, columns.shown)
  const total = read.data?.pages[0]?.eventRows.total ?? 0
  const filtered = Object.values(filters).some(Boolean)

  const menu = (key: keyof typeof NO_FILTERS, label: string, any: string, options: readonly Choice<string>[]) => (options.length > 1 || filters[key]) && (
    <ChoiceMenu label={label} value={filters[key]} options={[{ value: '', label: any }, ...options]} onChange={value => setFilters({ ...filters, [key]: value })} />
  )
  async function everyRow() {
    const all: TrafficEventEntry[] = []
    let cursor: string | undefined
    let matching = 0
    for (let page = 0; page < EXPORT_PAGES; page++) {
      const answer = await client.fetchQuery({
        ...getApiV1ProjectsByNameTrafficEventsOptions({ client: heyClient, path: { name: project }, query: {
          kind: query.kind, since: range.since, until: range.until, agent: query.agent, operator: query.operator, status: query.status, verification: query.verification,
          limit: String(EXPORT_PAGE_SIZE), ...(cursor && { cursor }),
        } }),
        gcTime: 0,
      })
      all.push(...answer.events)
      matching = answer.eventRows.total
      cursor = answer.eventRows.nextCursor ?? undefined
      if (!cursor) break
    }
    const found = filterTrafficEvents(all, { query: search }, 'hour')
    // A search can only say how many it found in what it read.
    return { rows: found, total: cursor ? matching : found.length }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        {tabs}
        <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
          {(loaded.length > REPORT_ROWS || search) && <DataTableSearch value={search} onChange={setSearch} label="Find a page or a crawler" placeholder="Find a page or a crawler" />}
          <ColumnsMenu columns={columns} />
          <ExportRows project={project} name="server-requests" columns={COLUMNS} rows={rows} load={everyRow} />
        </div>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {menu('agent', 'Bot', 'All bots', choices.agent)}
        {menu('operator', 'Company', 'All companies', choices.operator)}
        {menu('status', 'Status code', 'All status codes', choices.status)}
        {(choices.verified || filters.verification) && menu('verification', 'Verified', 'Verified or not', [
          { value: VerificationStatuses.verified, label: 'Verified', description: 'From an address its company publishes' },
          { value: `${VerificationStatuses.claimed_unverified},${VerificationStatuses.unknown_ai_like}`, label: 'Not proven', description: 'Only its name says so' },
        ])}
        {menu('kind', 'Why', 'Any reason', choices.kind)}
        {filtered && <Button type="button" variant="ghost" size="lg" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>}
        {filtered && read.data && <span role="status" className="text-copy-14 tabular-nums text-secondary">{total.toLocaleString('en-US')} {total === 1 ? 'row' : 'rows'}</span>}
      </div>
      {read.isError ? <FailedReads reads={[read]}>Could not load requests.</FailedReads>
        : read.isPending ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading requests…</p>
          : rows.length === 0 ? (
            <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">
              {search && read.hasNextPage ? 'No matches in the newest rows. Pick a filter or a shorter period to look further back.' : 'No matches'}
            </p>
          ) : (
            <ReportRows table={table} label="Requests" itemLabel="rows" rowKey={(row, index) => `${row.kind}:${row.sourceId}:${row.tsHour}:${index}`}
              further={!search && read.hasNextPage ? { loading: read.isFetchingNextPage, load: () => { void read.fetchNextPage() } } : undefined} />
          )}
    </>
  )
}

/** Kinds whose sender can be checked against a company's list. */
export const BOT_KINDS = `${TrafficEventKinds.crawler},${TrafficEventKinds['ai-user-fetch']}`

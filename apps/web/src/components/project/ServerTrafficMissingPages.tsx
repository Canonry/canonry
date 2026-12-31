import { useMemo, useState, type ReactNode } from 'react'
import { classifyMissingPath, MissingPathKinds, VerificationStatuses, type MissingPathKind, type TrafficEventGroup } from '@canonry/canonry-contracts'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { statusCodeLabel } from '../../lib/traffic-event-filter.js'
import { CountTabs } from '../shared/CountTabs.js'
import { DataTableSearch, matchesSearch } from '../shared/DataTableControls.js'
import { REPORT_ROWS, ReportRows, useReportTable, type ReportColumn } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'

interface MissingPage {
  path: string
  kind: MissingPathKind
  bots: string[]
  verified: 'Yes' | 'Some' | 'Not proven'
  statuses: number[]
  lastAsked: string
  hits: number
}

const KIND_LABELS: Record<MissingPathKind, string> = { page: 'Page', 'site-file': 'Site file', probe: 'Probe' }
const KIND_TABS: Record<MissingPathKind, string> = { page: 'Pages', 'site-file': 'Site files', probe: 'Probes' }
const KIND_ADVICE: Record<MissingPathKind, string> = {
  page: 'Worth fixing. If the page moved, redirect the old address so AI bots reach the new one.',
  'site-file': 'Small files, pictures and scripts that bots and browsers ask for by habit. Usually safe to ignore.',
  probe: 'Someone looking for passwords, backups or a login. Your site answered that nothing is there. The name of an AI bot is often borrowed.',
}
const KINDS = Object.values(MissingPathKinds)

export function missingPathLabel(path: string): string {
  return path === '(not set)' ? 'Page not recorded' : path
}

/** One row an address, whoever asked for it and whichever of the two codes it got. */
export function missingPages(groups: readonly TrafficEventGroup[]): MissingPage[] {
  const byPath = new Map<string, TrafficEventGroup[]>()
  for (const group of groups) {
    const path = group.path ?? '(not set)'
    byPath.set(path, [...byPath.get(path) ?? [], group])
  }
  return [...byPath].map(([path, asked]): MissingPage => {
    const proven = asked.filter(group => group.verification === VerificationStatuses.verified).length
    // The groups come strongest first, so the bot that asked most is named first.
    return {
      path,
      kind: classifyMissingPath(path),
      bots: [...new Set(asked.flatMap(group => group.agent ?? []))],
      verified: proven === asked.length ? 'Yes' : proven > 0 ? 'Some' : 'Not proven',
      statuses: [...new Set(asked.flatMap(group => group.status ?? []))].sort((a, b) => a - b),
      lastAsked: asked.map(group => group.lastHour).sort().at(-1)!,
      hits: asked.reduce((sum, group) => sum + group.hits, 0),
    }
  }).sort((a, b) => b.hits - a.hits || a.path.localeCompare(b.path))
}

const COLUMNS: readonly ReportColumn<MissingPage>[] = [
  { key: 'path', label: 'Address', value: row => missingPathLabel(row.path), render: row => <span className="block truncate" title={missingPathLabel(row.path)}>{missingPathLabel(row.path)}</span> },
  { key: 'kind', label: 'What it is', width: 'w-[120px]', value: row => KIND_LABELS[row.kind] },
  { key: 'bots', label: 'Asked for by', width: 'w-[220px]', more: true, value: row => row.bots.join(', ') || null },
  { key: 'verified', label: 'Verified', width: 'w-[130px]', more: true, help: 'Yes when every request carried the bot’s signature or came from an address on the list its company publishes', value: row => row.verified },
  { key: 'status', label: 'Status code', width: 'w-[150px]', more: true, value: row => row.statuses.map(statusCodeLabel).join(', ') },
  { key: 'last', label: 'Last asked', width: 'w-[130px]', first: 'desc', value: row => row.lastAsked, render: row => <time dateTime={row.lastAsked} className="whitespace-nowrap">{formatSweepDay(row.lastAsked)}</time> },
  { key: 'hits', label: 'Requests', width: 'w-[120px]', number: true, align: 'right', value: row => row.hits },
]

/** The addresses AI bots asked for and the site does not have: what each was, and with every column who asked and what they were told. */
export function ServerTrafficMissingPages({ project, pages, truncated, tabs }: {
  project: string
  pages: readonly MissingPage[]
  /** The server cut the list, so rarer addresses are left out. */
  truncated: boolean
  /** The tabs of the lists, which stand in one line with this list's own controls. */
  tabs: ReactNode
}) {
  const [picked, setKind] = useState<MissingPathKind | 'all'>('all')
  const [search, setSearch] = useState('')
  const columns = useReportColumns('missing-pages', COLUMNS)
  const kinds = KINDS.filter(kind => pages.some(page => page.kind === kind))
  const kind = picked !== 'all' && kinds.includes(picked) ? picked : 'all'
  const rows = useMemo(() => pages.filter(page => (kind === 'all' || page.kind === kind)
    && matchesSearch(`${page.path} ${missingPathLabel(page.path)} ${page.bots.join(' ')}`, search)), [pages, kind, search])
  const table = useReportTable(rows, columns.shown, { initialOrder: { key: 'hits', dir: 'desc' } })
  const asked = pages.reduce((sum, page) => sum + page.hits, 0)

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        {tabs}
        <div className="flex flex-wrap items-center gap-3 max-sm:w-full">
          {(pages.length > REPORT_ROWS || search) && <DataTableSearch value={search} onChange={setSearch} label="Find an address" placeholder="Find an address" />}
          <ColumnsMenu columns={columns} />
          <ExportRows project={project} name="missing-pages" columns={COLUMNS} rows={rows} />
        </div>
      </div>
      <p className="mb-3 text-copy-15 text-secondary">
        AI bots asked for {pages.length === 1 ? 'this address' : `these ${pages.length.toLocaleString('en-US')} addresses`} and your site answered that {pages.length === 1 ? 'it doesn’t' : 'they don’t'} exist,{' '}
        {asked === 1 ? 'once' : `${asked.toLocaleString('en-US')} times in all`}
      </p>
      {kinds.length > 1 && (
        <CountTabs className="mb-2" label="Kinds of missing pages" value={kind} onChange={setKind} tabs={[
          { key: 'all' as const, label: 'All', count: pages.length },
          ...kinds.map(key => ({ key, label: KIND_TABS[key], count: pages.filter(page => page.kind === key).length })),
        ]} />
      )}
      {rows.length === 0 ? <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">No matches</p> : (
        <ReportRows table={table} label="Missing pages" itemLabel="addresses" rowKey={row => row.path}
          note={truncated ? `The ${pages.length.toLocaleString('en-US')} addresses asked for most` : undefined} />
      )}
      <dl className="mt-8 grid gap-6 sm:grid-cols-3">
        {(kind === 'all' ? kinds : [kind]).map(key => (
          <div key={key}>
            <dt className="text-copy-14 font-medium text-primary">{KIND_TABS[key]}</dt>
            <dd className="mt-1 text-copy-14 text-secondary">{KIND_ADVICE[key]}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

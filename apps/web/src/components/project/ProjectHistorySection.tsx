import { useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  CitationStates, formatModelName, formatPercent, measurementRunManifestV1Schema, openRouterRouteModel, RunKinds, RunStatuses, RunTriggers,
  type CitationState, type SnapshotDiffRow,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameHealthHistoryOptions,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameSnapshotsDiffOptions,
} from '@canonry/canonry-api-client/react-query'

import { heyClient, isDashboardManagedSweeps } from '../../api.js'
import { MANAGED_SWEEPS_COPY } from './ManagedSweepStatus.js'
import { AuditHistoryPanel } from '../shared/AuditHistoryPanel.js'
import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatTimestamp } from '../../lib/format-helpers.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../shared/DataTableControls.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'

type HistoryView = 'changes' | 'health' | 'compare'

function HistoryError({ title, query }: { title: string; query: { error: unknown; refetch: () => Promise<unknown>; isFetching: boolean } }) {
  return (
    <Card className="surface-card empty-card mt-4" role="alert">
      <h3>{title}</h3>
      <p>{extractErrorMessage(query.error)}</p>
      <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Try again</Button>
    </Card>
  )
}

function citationValue(state: CitationState | null, unchecked?: boolean, snapshotId?: string | null) {
  if (unchecked) return 'Unchecked'
  switch (state) {
    case CitationStates.cited: return true
    case CitationStates['not-cited']: return false
    case CitationStates['not-measured']: return CITATION_NOT_MEASURED.label
    case null: return snapshotId ? 'Unknown' : 'No answer'
  }
}

function SignalChange({ before, after, changed }: { before: boolean | string; after: boolean | string; changed: boolean }) {
  const label = (value: boolean | string) => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value
  const result = before === after ? label(before) : `${label(before)} → ${label(after)}`
  if (!changed || typeof before !== 'boolean' || typeof after !== 'boolean') {
    return <span className="text-copy-13 text-secondary">{result}</span>
  }
  return <ToneBadge tone={after ? 'positive' : 'negative'} className="whitespace-nowrap text-label-13">{result}</ToneBadge>
}

function slotLocations(manifest: unknown) {
  const slots = measurementRunManifestV1Schema.safeParse(manifest).data?.expectedSlots ?? []
  return new Map(slots.map(({ executionId, provider, context }) => [
    JSON.stringify([executionId, provider]),
    context ? [...new Set([context.label, context.city, context.region, context.country, context.timezone].filter(Boolean))].join(' · ') : 'No provider location',
  ]))
}

function ComparisonTable({ rows, locations }: {
  rows: SnapshotDiffRow[]
  locations: { earlier: Map<string, string>; later: Map<string, string> }
}) {
  // Only group the presentation. Each Advanced engine/model pair has its own
  // result, while Simple already combines engines per query on the server.
  const groups = new Map<string, SnapshotDiffRow[]>()
  for (const [index, row] of rows.entries()) {
    const scope = row.measurement
    const key = JSON.stringify([
      row.queryId, row.query ?? row.queryId ?? index, scope?.targetKey, scope?.revision, scope?.marketKeys, scope?.queryClass,
    ])
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  const advanced = rows.some(row => row.measurement)
  // Keep every engine for a query and scope on the same page, even for a model search.
  const table = useClientTable({
    rows: Array.from(groups),
    pageSize: 8,
    getSearchText: ([, group]) => group.map(({ query, measurement: plan }) => [
      query, plan?.label, plan?.targetKey, plan?.marketKeys.join(' '), plan?.queryClass,
      plan && providerDisplayName(plan.provider), plan?.model,
    ].join(' ')).join(' '),
  })
  const tableRef = useRef<HTMLTableElement>(null)
  const signalCell = 'w-36 text-right max-sm:w-[30%] max-sm:px-1'
  return (
    <div className="mt-4 space-y-3">
      {(groups.size > table.pageSize || table.hasQuery) && <DataTableSearch
        label="Search compared queries" value={table.query} onChange={table.setQuery}
        placeholder={advanced ? 'Find a query, property or engine' : 'Find a query'}
        className="w-full sm:max-w-sm"
      />}
      {!table.totalRows ? <p role="status" className="text-copy-14 text-secondary">No results match your search.</p> : (
        <div className="data-table-wrapper">
          <table ref={tableRef} tabIndex={-1} className="data-table table-fixed scroll-mt-24">
            <thead><tr>
              <th scope="col" className="max-sm:px-2">{advanced ? 'Query and engine' : 'Query · Across engines'}</th>
              <th scope="col" className={signalCell}>Mentioned</th>
              <th scope="col" className={signalCell}>Cited</th>
            </tr></thead>
            {table.rows.map(([key, group]) => {
              const first = group[0]!
              const scope = first.measurement
              const query = first.query ?? 'Archived query'
              return (
                <tbody key={key} className="border-b border-default last:border-0">
                  {scope && <tr>
                    <th scope="rowgroup" colSpan={3} className="wrap-anywhere max-sm:px-2">
                      <span className="block text-copy-14-strong text-primary">{query}</span>
                      <span className="mt-1 block text-copy-13 text-secondary">
                        {scope.label ?? scope.targetKey ?? 'Property unavailable'} · {scope.marketKeys.length ? `${scope.marketKeys.length === 1 ? 'Market ID' : 'Market IDs'} · ${scope.marketKeys.join(', ')}` : 'No market recorded'} · {scope.queryClass ?? 'Unclassified'}
                      </span>
                    </th>
                  </tr>}
                  {group.map(row => {
                    const plan = row.measurement
                    const slot = JSON.stringify([plan?.executionId, plan?.provider.toLowerCase()])
                    const location = plan?.run2SnapshotId ? locations.later.get(slot) : locations.earlier.get(slot)
                    return (
                      <tr key={JSON.stringify([key, plan?.executionChecksum, plan?.executionId, plan?.provider, plan?.model, plan?.run1SnapshotId, plan?.run2SnapshotId])}>
                        <th scope="row" className="wrap-anywhere max-sm:px-2">
                          <span className="flex flex-wrap items-center gap-x-2 text-copy-13 text-secondary">
                            <span className="text-copy-14 text-primary">{plan ? providerDisplayName(plan.provider) : query}</span>
                            {plan && <>
                              {(!plan.model || plan.model !== openRouterRouteModel(plan.provider)) && <span title={plan.model ?? undefined}>{plan.model ? (openRouterRouteModel(plan.provider) ? formatModelName(plan.model) : plan.model) : 'Model unknown'}</span>}
                              <InfoTooltip text={`Requested model · ${plan.model ?? 'Unknown'}. Property · ${plan.targetKey ?? 'Unknown'}. Plan revision · ${plan.revision ?? 'Unknown'}.`} />
                              <span className="sm:ml-auto">{location ?? 'Location unavailable'}</span>
                            </>}
                          </span>
                          {!plan && advanced && <span className="block text-copy-13 text-secondary">Across engines</span>}
                        </th>
                        <td className={signalCell}>
                          <SignalChange
                            before={row.run1AnswerMentioned ?? (plan && !plan.run1SnapshotId ? 'No answer' : 'Unknown')}
                            after={row.run2AnswerMentioned ?? (plan && !plan.run2SnapshotId ? 'No answer' : 'Unknown')}
                            changed={row.visibilityChanged}
                          />
                        </td>
                        <td className={signalCell}>
                          <SignalChange
                            before={citationValue(row.run1State, plan?.run1Unchecked, plan?.run1SnapshotId)}
                            after={citationValue(row.run2State, plan?.run2Unchecked, plan?.run2SnapshotId)}
                            changed={row.changed}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              )
            })}
          </table>
        </div>
      )}
      {table.totalPages > 1 && <DataTablePagination page={table.page} pageSize={table.pageSize}
        visibleRows={table.rows.length} totalRows={table.totalRows} onPageChange={page => {
          table.setPage(page)
          tableRef.current?.focus({ preventScroll: true })
          if (typeof tableRef.current?.scrollIntoView === 'function') tableRef.current.scrollIntoView({ block: 'start' })
        }}
        itemLabel={advanced ? 'query groups' : 'queries'} />}
    </div>
  )
}

export function ProjectHistorySection({ projectName }: { projectName: string }) {
  const tabsId = useId()
  const [view, setView] = useState<HistoryView>('changes')
  const [selection, setSelection] = useState<{ earlier: string; later: string } | null>(null)

  const healthQuery = useQuery({
    ...getApiV1ProjectsByNameHealthHistoryOptions({ client: heyClient, path: { name: projectName }, query: { limit: 30 } }),
    enabled: view === 'health',
  })
  const runsQuery = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { kind: RunKinds['answer-visibility'], limit: 100 },
    }),
    enabled: view === 'compare',
  })
  const runs = (runsQuery.data ?? [])
    .filter(run => (run.status === RunStatuses.completed || run.status === RunStatuses.partial) && run.trigger !== RunTriggers.probe)
    .map(run => ({ ...run, time: Date.parse(run.startedAt ?? run.createdAt) }))
    .filter(run => Number.isFinite(run.time))
    .sort((a, b) => b.time - a.time)
  // If a retained check disappears, use the latest available pair together.
  const pinnedEarlier = runs.find(run => run.id === selection?.earlier)
  const pinnedLater = runs.find(run => run.id === selection?.later)
  const pinned = pinnedEarlier && pinnedLater && pinnedEarlier.time < pinnedLater.time
  const later = pinned ? pinnedLater : runs.at(0)
  const earlierOptions = runs.filter(run => later && run.time < later.time && run.id !== later.id)
  const earlier = pinned ? pinnedEarlier : earlierOptions.at(0)
  const locations = useMemo(() => ({
    earlier: slotLocations(earlier?.measurementManifest),
    later: slotLocations(later?.measurementManifest),
  }), [earlier?.measurementManifest, later?.measurementManifest])
  const diffQuery = useQuery({
    ...getApiV1ProjectsByNameSnapshotsDiffOptions({
      client: heyClient,
      path: { name: projectName },
      query: { run1: earlier?.id ?? '', run2: later?.id ?? '' },
    }),
    enabled: view === 'compare' && !runsQuery.isError && !!earlier && !!later,
  })
  const healthRows = healthQuery.data ?? []
  const diff = diffQuery.data?.diff ?? []
  // On publication the diff returns a Simple row and separate Advanced rows.
  // Neither side is a loss, gain or unchanged result across the boundary.
  const differentPlans = (earlier?.measurementPlanVersionId ?? null) !== (later?.measurementPlanVersionId ?? null)
  const changedRows = differentPlans ? [] : diff.filter(row => (row.changed || row.visibilityChanged)
    && (!row.measurement || (row.measurement.run1SnapshotId && row.measurement.run2SnapshotId)))
  const unpaired = differentPlans ? diff : diff.filter(row => row.measurement && (!row.measurement.run1SnapshotId || !row.measurement.run2SnapshotId))

  return (
    <div className="mt-3">
      <WorkspaceTabs
        id={tabsId}
        label="Project history views"
        value={view}
        onChange={setView}
        className="flex flex-wrap gap-x-4 border-b border-default sm:gap-x-6"
        tabClassName="min-h-11 cursor-pointer border-b-2 text-button-14 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mono-400"
        activeTabClassName="border-strong text-primary"
        inactiveTabClassName="border-transparent text-secondary hover:text-primary"
        options={[
          ['changes', 'Changes'],
          ['health', 'Coverage history'],
          ['compare', 'Compare runs'],
        ]}
      />
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${view}`} tabIndex={0}>
        {view === 'changes' && <AuditHistoryPanel key={projectName} projectName={projectName} />}

        {view === 'health' && (
          <section className="mt-5" aria-labelledby="coverage-history-heading">
            <div className="flex items-center gap-2">
              <h2 id="coverage-history-heading" className="text-heading-16 text-heading">Mention and citation coverage</h2>
              <InfoTooltip text="Independent answer-text mentions and source citations across completed checks." />
            </div>
            {healthQuery.isError ? <HistoryError title="Coverage history unavailable" query={healthQuery} />
              : healthQuery.isLoading ? <p className="supporting-copy mt-4" role="status">Loading coverage history…</p>
              : healthRows.length === 0 ? (
                <Card className="surface-card empty-card mt-4">
                  <h3>No coverage history yet</h3>
                  <p>{isDashboardManagedSweeps() ? MANAGED_SWEEPS_COPY : 'Complete an AI Visibility check to create the first snapshot.'}</p>
                </Card>
              ) : (
                <>
                  <p className="mt-1 text-copy-13 text-secondary">All query classes · Project-wide results by query and engine</p>
                  <div className="data-table-wrapper mt-4">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col" className="max-sm:px-2">Date</th>
                          <th scope="col" className="text-right max-sm:px-2">Mentioned</th>
                          <th scope="col" className="text-right max-sm:px-2">Cited</th>
                        </tr>
                      </thead>
                      <tbody>
                        {healthRows.map(snapshot => (
                          <tr key={snapshot.id} className="tabular-nums">
                            <td className="text-secondary max-sm:px-2">{formatTimestamp(snapshot.createdAt)}</td>
                            <td className="text-right text-strong max-sm:px-2">
                              <span className="mr-2 text-secondary max-sm:mr-0 max-sm:block">{snapshot.mentionedPairs}/{snapshot.totalPairs}</span>
                              {formatPercent(snapshot.overallMentionRate)}
                              <span className="sr-only"> · All query classes</span>
                            </td>
                            <td className="text-right text-strong max-sm:px-2">
                              <span className="mr-2 text-secondary max-sm:mr-0 max-sm:block">{snapshot.citedPairs}/{snapshot.totalPairs - snapshot.citationNotMeasuredPairs}</span>
                              {snapshot.overallCitedRate === null ? CITATION_NOT_MEASURED.label : formatPercent(snapshot.overallCitedRate)}
                              <span className="sr-only"> · All query classes</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
          </section>
        )}

        {view === 'compare' && (
          <section className="mt-5" aria-labelledby="compare-runs-heading">
            <div className="flex items-center gap-2">
              <h2 id="compare-runs-heading" className="text-heading-16 text-heading">Compare answer visibility runs</h2>
              <InfoTooltip text="See which tracked queries changed mention or citation state between two checks." />
            </div>
            {runsQuery.isError ? <HistoryError title="Run history unavailable" query={runsQuery} />
              : runsQuery.isLoading ? <p className="supporting-copy mt-4" role="status">Loading runs…</p>
              : !earlier || !later ? (
                <Card className="surface-card empty-card mt-4">
                  <h3>Two checks with different start times are required</h3>
                  <p>{isDashboardManagedSweeps() ? MANAGED_SWEEPS_COPY : 'Run another AI Visibility check before comparing historical evidence.'}</p>
                </Card>
              ) : (
                <>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {(['earlier', 'later'] as const).map(side => {
                      const options = side === 'earlier' ? earlierOptions : runs.filter(run => run.time > earlier.time && run.id !== earlier.id)
                      const allowed = new Set(options.map(run => run.id))
                      return (
                        <label key={side} className="min-w-0 text-label-13 text-secondary">
                          {side === 'earlier' ? 'Earlier run' : 'Later run'}
                          <select
                            value={side === 'earlier' ? earlier.id : later.id}
                            onChange={event => {
                              const id = event.target.value
                              if (allowed.has(id)) setSelection({ earlier: earlier.id, later: later.id, [side]: id })
                            }}
                            className="run-filter-control mt-1 block w-full pointer-coarse:min-h-11"
                          >
                            {runs.map(run => <option key={run.id} value={run.id} disabled={!allowed.has(run.id)}>
                              {[formatTimestamp(run.startedAt ?? run.createdAt), run.location, run.measurementScope && 'Spot check', run.status === RunStatuses.partial && 'Partial'].filter(Boolean).join(' · ')}
                            </option>)}
                          </select>
                        </label>
                      )
                    })}
                  </div>
                  {runsQuery.data?.length === 100 && <p className="mt-2 text-copy-13 text-secondary">Showing eligible checks from the latest 100 runs.</p>}
                  {diffQuery.isError ? <HistoryError title="Comparison unavailable" query={diffQuery} />
                    : diffQuery.isLoading ? <p className="supporting-copy mt-4" role="status">Comparing runs…</p>
                    : changedRows.length > 0 ? <ComparisonTable rows={changedRows} locations={locations} />
                    : diff.length === unpaired.length ? (
                      <Card className="surface-card empty-card mt-4">
                        <h3>No comparable answers</h3>
                        <p>{differentPlans ? 'These checks used different measurement plans. Choose two checks from the same plan.' : unpaired.length ? 'Choose checks with the same plan revision, engines and models.' : 'Choose checks with saved answers to the same queries.'}</p>
                      </Card>
                    ) : (
                      <Card className="surface-card empty-card mt-4">
                        <h3>No mention or citation changes</h3>
                        <p>No changes were recorded for the comparable results.</p>
                      </Card>
                    )}
                  {!diffQuery.isError && unpaired.length > 0 && (
                    <details className="mt-4">
                      <summary className="cursor-pointer py-2 text-label-14-strong text-primary">Unpaired answers</summary>
                      <p className="text-copy-13 text-secondary">{differentPlans ? 'Results from different measurement plans are shown separately.' : 'These results appear in only one check and do not count as gains or losses.'}</p>
                      <ComparisonTable rows={unpaired} locations={locations} />
                    </details>
                  )}
                </>
              )}
          </section>
        )}
      </div>
    </div>
  )
}

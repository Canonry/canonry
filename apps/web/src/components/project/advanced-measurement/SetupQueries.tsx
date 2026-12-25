import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'

import { cn } from '../../../lib/utils.js'
import { ActionMenu } from '../../shared/ActionMenu.js'
import { DataTableSearch, ShowMoreRows } from '../../shared/DataTableControls.js'
import { FoldRow, FoldRows } from '../../shared/Fold.js'
import { Notice } from '../../shared/Notice.js'
import { Field } from '../../shared/SettingRows.js'
import { Button } from '../../ui/button.js'
import { AddQueries, type QueryForProperty } from './AddQueries.js'
import { AudienceSelect, EngineSelect, PropertyPicker } from './AssignmentChoices.js'
import { SetupMarkets, type SetupMarketRouting } from './SetupMarkets.js'
import { useFocusAfter, useRebase, useUnsavedInput } from './setup-forms.js'
import {
  audiencePropertyIds, changeSelection, coverageLabels, queryText, sameValues, withChanges, withOpenRow,
  type SetupAssignmentImpact, type SetupAudience, type SetupEngine, type SetupGroup, type SetupMarket, type SetupMarketAssignment, type SetupMarketInput,
  type SetupNewQueries, type SetupQuery,
} from './setup-model.js'
import {
  ACTION, BAR_FIRST_LINE, CELL, CountedFilter, HEAD_CELL, HEAD_ROW, LIST_UNDER_BAR, OpenPoint, ROW, SelectionBar, StepActions, StepHeading, TABLE, TICKED_CELL,
  TickAllHead, TickAllLine, TickCell, ViewerNotice, type AdvancedMeasurementAccess,
} from './setup-parts.js'
import { counted, countedProperties, listed } from './setup-text.js'

type NamedProperty = { id: string; name: string }

export interface AdvancedMeasurementQueriesStepProps {
  access?: AdvancedMeasurementAccess
  /** The project's tracked queries are read apart from the setup, so they can still load or fail on their own. */
  availability: 'ready' | 'loading' | 'failed'
  onRetryQueries?: () => void
  /** The Properties the setup measures. */
  properties: readonly NamedProperty[]
  groups: readonly SetupGroup[]
  queries: readonly SetupQuery[]
  selectedQueryIds: readonly string[]
  onSelectedQueryIdsChange: (queryIds: readonly string[]) => void
  audience: SetupAudience
  onAudienceChange: (audience: SetupAudience) => void
  engines: readonly SetupEngine[]
  engineId: string
  onEngineChange: (engineId: string) => void
  /** Nothing can be assigned until the project has an engine, or one is chosen here. */
  needsEngine: boolean
  /** What assigning the ticked queries adds. Null until the server has answered for exactly this choice. */
  assignmentImpact: SetupAssignmentImpact | null
  assignmentError: ReactNode
  onRetryAssignment: () => void
  onAssign: () => void
  isAssigning: boolean
  /** Checks one query for exactly these Properties. Answers with what went wrong, or null. */
  onSetProperties: (queryId: string, propertyIds: readonly string[]) => Promise<string | null>
  onUnassign: (queryId: string) => Promise<void>
  onAddQueries?: (texts: readonly string[]) => Promise<string | null>
  onAddQueryPerProperty?: (queries: readonly QueryForProperty[]) => Promise<string | null>
  onManageProjectQueries?: () => void
  markets: readonly SetupMarket[]
  marketAssignments: readonly SetupMarketAssignment[]
  marketRouting: SetupMarketRouting
  onSaveMarket: (market: SetupMarketInput) => Promise<string | null>
  isBusy: boolean
  onBack: () => void
  onContinue: () => void
}

const QUERY_ROWS = 50

type QueryFilter = 'all' | 'assigned' | 'open'

/** Properties nothing is measured for yet, by the group they share where there is one. */
function unmeasuredLine(open: readonly NamedProperty[], total: number, groups: readonly SetupGroup[]): string {
  if (open.length === total) return total === 1 ? `${open[0]!.name} has no queries yet.` : 'No Property has a query yet.'
  if (open.length <= 3) return `${listed(open.map(property => property.name))} ${open.length === 1 ? 'has' : 'have'} no queries yet.`
  const group = groups.find(candidate => open.every(property => candidate.propertyIds.includes(property.id)))
  return `${countedProperties(open.length)}${group ? ` in ${group.name}` : ''} have no queries yet.`
}

function impactLine({ addedAssignments, addedProviderCalls, fullRunProviderCalls }: SetupAssignmentImpact): string {
  if (addedProviderCalls > 0) return `Adds ${counted(addedProviderCalls, 'request')} to each run, ${fullRunProviderCalls.toLocaleString('en-US')} in total`
  return `${addedAssignments > 0 ? 'No extra requests' : 'Already assigned'}, ${counted(fullRunProviderCalls, 'request')} in each run`
}

export function AdvancedMeasurementQueriesStep({
  access,
  availability,
  onRetryQueries,
  properties,
  groups,
  queries,
  selectedQueryIds,
  onSelectedQueryIdsChange,
  audience,
  onAudienceChange,
  engines,
  engineId,
  onEngineChange,
  needsEngine,
  assignmentImpact,
  assignmentError,
  onRetryAssignment,
  onAssign,
  isAssigning,
  onSetProperties,
  onUnassign,
  onAddQueries,
  onAddQueryPerProperty,
  onManageProjectQueries,
  markets,
  marketAssignments,
  marketRouting,
  onSaveMarket,
  isBusy,
  onBack,
  onContinue,
}: AdvancedMeasurementQueriesStepProps) {
  const [filterId, setFilterId] = useState<QueryFilter>('all')
  const [search, setSearch] = useState('')
  const [rowLimit, setRowLimit] = useState(QUERY_ROWS)
  const [adding, setAdding] = useState(false)
  const [newQueries, setNewQueries] = useState<SetupNewQueries>({ text: '', pattern: '' })
  const [openRowId, setOpenRowId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLButtonElement | null>(null)
  const hadSelection = useRef(false)
  const viewer = access === 'viewer'

  const assigned = queries.filter(query => query.propertyIds.length > 0)
  const filters: { id: QueryFilter; label: string; rows: readonly SetupQuery[] }[] = [
    { id: 'all', label: 'All', rows: queries },
    { id: 'assigned', label: 'Assigned', rows: assigned },
    { id: 'open', label: 'Not assigned', rows: queries.filter(query => query.propertyIds.length === 0) },
  ]
  const filter = filters.find(option => option.id === filterId)!
  const wanted = search.trim().toLocaleLowerCase()
  const matching = filter.rows.filter(query => queryText(query).toLocaleLowerCase().includes(wanted))
  const shown = withOpenRow(matching.slice(0, rowLimit), queries, openRowId)
  const tickable = shown.filter(query => query.text !== null).map(query => query.id)
  const allShownTicked = tickable.length > 0 && tickable.every(id => selectedQueryIds.includes(id))
  const measured = new Set(queries.flatMap(query => query.propertyIds))
  const unmeasured = properties.filter(property => !measured.has(property.id))
  const hasSelection = selectedQueryIds.length > 0
  const editingId = queries.some(query => query.id === openRowId) ? openRowId : null
  // The form in the list has the floor: ticks and the bar for them wait until it closes.
  const editing = editingId !== null
  useUnsavedInput(Boolean(newQueries.text.trim() || newQueries.pattern.trim()))
  useFocusAfter(editing, menuRef, listRef)

  // The bar goes with the selection it acted on, so the list takes the focus the bar had.
  useEffect(() => {
    if (hadSelection.current && !hasSelection && document.activeElement === document.body) listRef.current?.focus()
    hadSelection.current = hasSelection
  }, [hasSelection])

  function tickShown(tick: boolean) {
    onSelectedQueryIdsChange(tick
      ? [...selectedQueryIds, ...tickable.filter(id => !selectedQueryIds.includes(id))]
      : selectedQueryIds.filter(id => !tickable.includes(id)))
  }

  /** The row can leave the list that is shown, and takes its menu with it. */
  async function unassign(queryId: string) {
    await onUnassign(queryId)
    listRef.current?.focus()
  }

  if (availability !== 'ready') {
    return (
      <section aria-labelledby="advanced-measurement-queries-title" className="space-y-6">
        <StepHeading id="advanced-measurement-queries-title">Queries</StepHeading>
        {availability === 'loading' ? <p role="status" className="text-copy-15 text-secondary">Loading the project’s queries…</p> : (
          <Notice tone="negative" role="alert" action={onRetryQueries ? <Button type="button" variant="outline" className={ACTION} onClick={onRetryQueries}>Try again</Button> : undefined}>
            <p>Could not load the project’s queries.</p>
          </Notice>
        )}
      </section>
    )
  }

  const addPanelOpen = adding || queries.length === 0

  return (
    <section aria-labelledby="advanced-measurement-queries-title" aria-busy={isBusy} className="space-y-6">
      <StepHeading
        id="advanced-measurement-queries-title"
        description={viewer ? undefined : 'Tick queries, then choose which Properties to check them for.'}
        actions={viewer || !onAddQueries || queries.length === 0 ? undefined : (
          <Button type="button" variant="outline" className={ACTION} aria-expanded={adding} onClick={() => setAdding(open => !open)}>
            <Plus className="size-4" aria-hidden="true" />Add queries
          </Button>
        )}
      >
        Queries
      </StepHeading>

      {viewer ? <ViewerNotice /> : null}
      {viewer || !onAddQueries || !addPanelOpen ? null : (
        <div className="rounded-xl border border-(--line-control) bg-(--card) p-5 sm:p-6">
          <AddQueries
            value={newQueries}
            onChange={setNewQueries}
            properties={properties}
            groups={groups}
            engines={engines}
            engineId={engineId}
            onEngineChange={onEngineChange}
            isBusy={isBusy}
            onAdd={onAddQueries}
            onAddPerProperty={onAddQueryPerProperty}
            onManage={onManageProjectQueries}
          />
        </div>
      )}

      {queries.length === 0 ? (
        <p className="text-copy-15 text-secondary">{viewer || !onAddQueries ? 'This project has no queries yet.' : 'This project has no queries yet. Add the ones you want to track.'}</p>
      ) : (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CountedFilter
              label="Show queries"
              options={filters.map(({ id, label, rows }) => ({ id, label, count: rows.length }))}
              value={filterId}
              onChange={id => { setFilterId(id); setRowLimit(QUERY_ROWS) }}
            />
            <DataTableSearch
              label="Search queries"
              placeholder="Search queries"
              value={search}
              onChange={value => { setSearch(value); setRowLimit(QUERY_ROWS) }}
            />
          </div>

          <div ref={listRef} tabIndex={-1} className={cn('stack-table mt-3 outline-none has-[[role=menu]]:z-15', LIST_UNDER_BAR)}>
            {shown.length === 0 ? (
              <p className="border-t border-(--line-control) py-10 text-copy-15 text-secondary">
                {wanted ? 'No queries match this search.' : filterId === 'assigned' ? 'No query is assigned yet.' : 'Every query is assigned.'}
              </p>
            ) : <>
              {viewer || tickable.length === 0 ? null : <TickAllLine label="Select all shown" checked={allShownTicked} disabled={isBusy || editing} onChange={tickShown} />}
              <table className={TABLE} aria-label="Queries">
                <thead>
                  <tr className={HEAD_ROW}>
                    {viewer ? null : <TickAllHead label="Select all shown queries" checked={allShownTicked} disabled={isBusy || editing || tickable.length === 0} onChange={tickShown} />}
                    <th scope="col" className={HEAD_CELL}>Query</th>
                    <th scope="col" className={cn(HEAD_CELL, 'w-[28%]')}>Checked for</th>
                    <th scope="col" className={cn(HEAD_CELL, 'w-[16%]')}>Properties</th>
                    {viewer ? null : <th scope="col" className="h-11 w-11"><span className="sr-only">Change</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {shown.map(query => (
                    <QueryRow
                      key={query.id}
                      query={query}
                      viewer={viewer}
                      ticked={selectedQueryIds.includes(query.id)}
                      onTick={checked => onSelectedQueryIdsChange(changeSelection(selectedQueryIds, query.id, checked))}
                      checkedFor={coverageLabels(query.propertyIds, properties, groups)}
                      disabled={isBusy || editing}
                      needsEngine={needsEngine}
                      onUnassign={() => { void unassign(query.id) }}
                      onEdit={menu => { menuRef.current = menu; setOpenRowId(query.id) }}
                      editor={editingId === query.id ? (
                        <QueryProperties
                          query={query}
                          properties={properties}
                          engines={engines}
                          engineId={engineId}
                          onEngineChange={onEngineChange}
                          isBusy={isBusy}
                          onSave={onSetProperties}
                          onClose={() => setOpenRowId(null)}
                        />
                      ) : null}
                    />
                  ))}
                </tbody>
              </table>
            </>}
          </div>
          <ShowMoreRows
            visibleCount={Math.min(rowLimit, matching.length)}
            totalCount={matching.length}
            itemLabel="queries"
            initialLimit={QUERY_ROWS}
            onShowMore={() => setRowLimit(limit => limit + 100)}
          />
          {unmeasured.length > 0 ? <div className="mt-5"><OpenPoint>{unmeasuredLine(unmeasured, properties.length, groups)}</OpenPoint></div> : null}
        </div>
      )}

      {viewer || (markets.length === 0 && marketAssignments.length === 0) ? null : (
        <FoldRows>
          <FoldRow summary={markets.length > 0 ? `Markets (${markets.length})` : 'Markets (optional)'}>
            <SetupMarkets
              markets={markets}
              assignments={marketAssignments}
              groups={groups}
              engines={engines}
              routing={marketRouting}
              isBusy={isBusy}
              onSaveMarket={onSaveMarket}
            />
          </FoldRow>
        </FoldRows>
      )}

      {viewer || editing || !hasSelection ? null : (
        <SelectionBar label="Selected queries" wide onClear={() => onSelectedQueryIdsChange([])}>
          {audience.kind === 'specific' ? (
            <PropertyPicker
              className="basis-full border-b border-(--line-row) pb-3"
              label="Properties to check for"
              properties={properties}
              value={audience.propertyIds}
              disabled={isBusy}
              onChange={propertyIds => onAudienceChange({ kind: 'specific', propertyIds })}
            />
          ) : null}
          <div className={cn('min-w-0 sm:flex-1 sm:basis-64', BAR_FIRST_LINE)}>
            <p className="text-copy-15-strong text-primary">{selectedQueryIds.length} selected</p>
            {needsEngine ? <p className="text-copy-14 text-secondary">Connect an engine to assign queries.</p> : assignmentError ? (
              <p role="alert" className="text-copy-14 text-negative">
                {assignmentError}{' '}
                <button type="button" className="rounded-sm font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)" onClick={onRetryAssignment}>Try again</button>
              </p>
            ) : (
              <p role="status" className="text-copy-14 text-secondary">
                {audience.kind === 'none' ? 'Choose which Properties to check for.'
                  : audience.kind === 'specific' && audience.propertyIds.length === 0 ? 'Tick at least one Property.'
                    : assignmentImpact ? impactLine(assignmentImpact) : 'Checking what this adds…'}
              </p>
            )}
          </div>
          <div className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5 text-copy-14 text-secondary sm:flex sm:w-auto sm:flex-wrap">
            Check for
            <AudienceSelect label="Check for" properties={properties} groups={groups} value={audience} disabled={isBusy} onChange={onAudienceChange} />
            {engines.length > 0 ? <>
              on
              <EngineSelect label="Answer engine" engines={engines} value={engineId} disabled={isBusy} onChange={onEngineChange} />
            </> : null}
          </div>
          <Button type="button" className={cn(ACTION, 'max-sm:w-full')} disabled={isBusy || needsEngine || !assignmentImpact} onClick={onAssign}>
            {isAssigning ? 'Assigning…' : 'Assign'}
          </Button>
        </SelectionBar>
      )}

      {viewer ? null : (
        <StepActions pinned={!editing && !hasSelection}>
          <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={onBack}>Back</Button>
          <Button type="button" variant={hasSelection ? 'outline' : 'default'} className={ACTION} disabled={isBusy || assigned.length === 0} onClick={onContinue}>
            {assigned.length === 0 ? 'Assign a query to continue' : 'Continue'}
          </Button>
        </StepActions>
      )}
    </section>
  )
}

/** One query, what it is checked for, and under it the form that changes that. */
function QueryRow({ query, viewer, ticked, onTick, checkedFor, disabled, needsEngine, onUnassign, onEdit, editor }: {
  query: SetupQuery
  viewer: boolean
  ticked: boolean
  onTick: (ticked: boolean) => void
  checkedFor: readonly string[]
  disabled: boolean
  needsEngine: boolean
  onUnassign: () => void
  /** Gets the button that opened it, which takes the focus back. */
  onEdit: (menu: HTMLButtonElement | null) => void
  editor: ReactNode
}) {
  const menuRef = useRef<HTMLButtonElement>(null)
  const editing = editor !== null
  const count = query.propertyIds.length

  return (
    <Fragment>
      <tr className={cn(ROW, editing && 'border-transparent')}>
        {viewer ? null : query.text === null ? <td aria-hidden="true" /> : (
          <TickCell label={`Select ${query.text}`} checked={ticked} disabled={disabled} onChange={onTick} />
        )}
        <td className={cn(CELL, 'font-medium', !viewer && TICKED_CELL)}>{queryText(query)}</td>
        <td data-label="Checked for" className={cn(CELL, checkedFor.length === 0 && 'text-secondary')}>
          {checkedFor.length > 0 ? listed(checkedFor) : count > 0 ? 'A Property that is left out' : 'Not assigned'}
        </td>
        <td data-label={count > 0 ? 'Properties' : undefined} className={cn(CELL, 'text-secondary', count === 0 && '@max-[760px]:hidden')}>
          {count > 0 ? countedProperties(count) : null}
        </td>
        {viewer ? null : (
          <td className="py-2 text-right">
            {query.text === null && count === 0 ? null : (
              <ActionMenu
                dots
                align="right"
                triggerRef={menuRef}
                label={`Change ${queryText(query)}`}
                menuLabel={`Change ${queryText(query)}`}
                disabled={disabled}
                items={[
                  ...(query.text === null ? [] : [{
                    key: 'properties',
                    label: count > 0 ? 'Change Properties' : 'Choose Properties',
                    description: needsEngine ? 'Connect an engine first.' : undefined,
                    disabled: needsEngine,
                    onSelect: () => onEdit(menuRef.current),
                  }]),
                  ...(count > 0 ? [{ key: 'unassign', label: 'Unassign', onSelect: onUnassign }] : []),
                ]}
              />
            )}
          </td>
        )}
      </tr>
      {editing ? (
        <tr className="border-b border-(--line-row)">
          <td colSpan={5} className="pt-2 pb-8 sm:pl-15">{editor}</td>
        </tr>
      ) : null}
    </Fragment>
  )
}

/** Sets the Properties of one query, in place of ticking it and assigning it once more. */
function QueryProperties({ query, properties, engines, engineId, onEngineChange, isBusy, onSave, onClose }: {
  query: SetupQuery
  properties: readonly NamedProperty[]
  engines: readonly SetupEngine[]
  engineId: string
  onEngineChange: (engineId: string) => void
  isBusy: boolean
  onSave: (queryId: string, propertyIds: readonly string[]) => Promise<string | null>
  onClose: () => void
}) {
  const saved = audiencePropertyIds({ kind: 'specific', propertyIds: query.propertyIds }, properties, [])
  const [propertyIds, setPropertyIds] = useState<readonly string[]>(saved)
  const [error, setError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => { formRef.current?.querySelector('input')?.focus() }, [])
  useUnsavedInput(!sameValues(propertyIds, saved))
  useRebase(saved, (before, latest) => setPropertyIds(mine => withChanges(before, mine, latest)))

  async function save() {
    setError(null)
    const failure = await onSave(query.id, propertyIds)
    setError(failure)
    if (failure === null) onClose()
  }

  return (
    <form
      ref={formRef}
      aria-label={`Properties for ${queryText(query)}`}
      className="max-w-[664px] space-y-5"
      onSubmit={event => { event.preventDefault(); void save() }}
    >
      <PropertyPicker label="Properties to check for" properties={properties} value={propertyIds} disabled={isBusy} onChange={setPropertyIds} />
      {engines.length > 0 ? (
        <Field label="Answer engine" help="Properties that already have this query keep their engine unless you choose one here.">
          <EngineSelect label="Answer engine" engines={engines} value={engineId} disabled={isBusy} onChange={onEngineChange} />
        </Field>
      ) : null}
      {error ? <p role="alert" className="text-copy-15 text-negative">{error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={isBusy || propertyIds.length === 0}>
          {propertyIds.length === 0 ? 'Tick a Property' : `Check for ${countedProperties(propertyIds.length)}`}
        </Button>
        <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={onClose}>Cancel</Button>
      </div>
    </form>
  )
}

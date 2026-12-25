import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { hostOf } from '@canonry/canonry-contracts'

import { useKeepInWindow } from '../../../hooks/use-keep-in-window.js'
import { addToast } from '../../../lib/toast-store.js'
import { cn } from '../../../lib/utils.js'
import { ActionMenu } from '../../shared/ActionMenu.js'
import { DataTableSearch, ShowMoreRows } from '../../shared/DataTableControls.js'
import { Fold } from '../../shared/Fold.js'
import { Notice } from '../../shared/Notice.js'
import { Field, Fields } from '../../shared/SettingRows.js'
import { Button } from '../../ui/button.js'
import { AddPropertyForm } from './AddPropertyForm.js'
import { DraftNamesForm } from './DraftNamesForm.js'
import { GroupMembershipImportPanel, type GroupMembershipImport } from './GroupMembershipImport.js'
import { useFocusAfter, useRebase, useUnsavedInput } from './setup-forms.js'
import {
  changeSelection, domainsIn, sameValues, withChanges, withOpenRow,
  type SetupGroup, type SetupGroupInput, type SetupNewProperty, type SetupProperty, type SetupPropertyNames,
} from './setup-model.js'
import {
  ACTION, BAR_FIRST_LINE, CELL, CountedFilter, HEAD_CELL, HEAD_ROW, LIST_UNDER_BAR, ROW, SelectionBar, StepActions, StepHeading, TABLE, TICKED_CELL,
  TickAllHead, TickAllLine, TickCell, ViewerNotice, type AdvancedMeasurementAccess,
} from './setup-parts.js'
import { counted, countedProperties, countNamesLabel, listed, pageAddress } from './setup-text.js'

export interface AdvancedMeasurementPropertiesStepProps {
  access?: AdvancedMeasurementAccess
  properties: readonly SetupProperty[]
  groups: readonly SetupGroup[]
  brandNames: readonly string[]
  membershipImport: GroupMembershipImport
  isBusy: boolean
  onAddProperty: (property: SetupNewProperty) => Promise<string | null>
  onSaveNames: (names: readonly SetupPropertyNames[]) => Promise<string | null>
  /** Counts the own names of these Properties as mentions. */
  onCountNames: (propertyIds: readonly string[]) => Promise<boolean>
  /** Measures these Properties, or leaves them out of the setup, its groups and its queries. */
  onSetIncluded: (propertyIds: readonly string[], included: boolean) => Promise<boolean>
  /** A new page is one of the Properties the setup already has, at another address. */
  onMatchProperty: (propertyId: string, existingId: string) => Promise<boolean>
  onSaveGroup: (group: SetupGroupInput) => Promise<string | null>
  onRemoveGroup: (groupId: string) => Promise<boolean>
  onBack: () => void
  onContinue: () => void
}

const PROPERTY_ROWS = 50

function matchesSearch(property: SetupProperty, search: string): boolean {
  const wanted = search.trim().toLocaleLowerCase()
  return !wanted || [property.name, ...property.aliases, ...property.identityAliases, ...property.urls].join(' ').toLocaleLowerCase().includes(wanted)
}

/** What to do about pages that are not in the setup yet. */
function newPagesLine(pages: readonly SetupProperty[]): string {
  const one = pages.length === 1
  const next = pages.some(page => page.matches.length > 0)
    ? `${one ? 'It may be a Property' : 'Some may be Properties'} you already have, at a new address.`
    : `Add ${one ? 'it, or leave it out' : 'them, or leave them out'}.`
  return `${counted(pages.length, 'new page')} ${one ? 'is' : 'are'} not in the setup yet. ${next}`
}

/** Why these names wait, and what to think of before they count. */
function uncountedNamesLine(properties: readonly SetupProperty[]): string {
  const example = `“${properties[0]?.name}”`
  return properties.length === 1
    ? `${example} does not include your brand, so it does not count as a mention yet. An answer about another business can use the same name.`
    : `${properties.length} names do not include your brand, so they do not count as mentions yet. An answer about another business can use a name like ${example} too.`
}

function PropertyPages({ urls, withHost }: { urls: readonly string[]; withHost: boolean }) {
  const [first] = urls
  if (!first) return null
  if (urls.length === 1) return <span className="block text-copy-14 font-normal text-secondary">{pageAddress(first, withHost)}</span>
  return (
    <Fold className="font-normal" summary={`${urls.length} pages`}>
      <ul className="space-y-1">{urls.map(url => <li key={url}>{url}</li>)}</ul>
    </Fold>
  )
}

function MentionNames({ property }: { property: SetupProperty }) {
  const names = [...property.aliases, ...property.identityAliases]
  return <>
    {names.length > 0 ? names.join(', ') : 'No names yet'}
    {property.isUncounted ? <span className="block text-copy-14 text-secondary">“{property.name}” does not include your brand</span> : null}
    {property.sharedNames.map(({ name, others }) => (
      <span key={name} className="block text-copy-14 text-caution">{name} is also used by {listed(others)}</span>
    ))}
  </>
}

function groupsOf(property: SetupProperty, groups: readonly SetupGroup[]): ReactNode {
  if (property.state === 'left-out') return <span className="text-secondary">Left out</span>
  if (property.state === 'new') return property.matches.length > 0 ? `New page, maybe ${listed([...new Set(property.matches.map(match => match.name))])}` : 'New page'
  const names = groups.filter(group => property.groupIds.includes(group.id)).map(group => group.name)
  return names.length > 0 ? names.join(', ') : <span className="text-secondary">No group</span>
}

export function AdvancedMeasurementPropertiesStep({
  access,
  properties,
  groups,
  brandNames,
  membershipImport,
  isBusy,
  onAddProperty,
  onSaveNames,
  onCountNames,
  onSetIncluded,
  onMatchProperty,
  onSaveGroup,
  onRemoveGroup,
  onBack,
  onContinue,
}: AdvancedMeasurementPropertiesStepProps) {
  const [filterId, setFilterId] = useState('all')
  const [search, setSearch] = useState('')
  const [rowLimit, setRowLimit] = useState(PROPERTY_ROWS)
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([])
  const [panel, setPanel] = useState<'add' | 'import' | null>(null)
  const [openRowId, setOpenRowId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const editRef = useRef<HTMLButtonElement | null>(null)
  const viewer = access === 'viewer'

  const included = properties.filter(property => property.state === 'included')
  const newPages = properties.filter(property => property.state === 'new')
  const unnamed = included.filter(property => property.aliases.length === 0)
  const uncounted = unnamed.filter(property => property.isUncounted)
  const filters: { id: string; label: string; rows: readonly SetupProperty[]; group?: SetupGroup }[] = [
    { id: 'all', label: 'All', rows: properties },
    ...groups.map(group => ({ id: `group:${group.id}`, label: group.name, group, rows: properties.filter(property => property.groupIds.includes(group.id)) })),
    ...(groups.length > 0 ? [{ id: 'no-group', label: 'No group', rows: included.filter(property => property.groupIds.length === 0) }] : []),
    ...(unnamed.length > 0 ? [{ id: 'no-names', label: 'No names', rows: unnamed }] : []),
    { id: 'left-out', label: 'Left out', rows: properties.filter(property => property.state === 'left-out') },
    ...(newPages.length > 0 ? [{ id: 'new', label: 'New', rows: newPages }] : []),
  ]
  // A filter goes with the group it is for, or with the last row in it.
  const filter = filters.find(option => option.id === filterId) ?? filters[0]!
  const matching = filter.rows.filter(property => matchesSearch(property, search))
  const shown = withOpenRow(matching.slice(0, rowLimit), properties, openRowId)
  const selected = new Set(selectedIds)
  const picked = properties.filter(property => selected.has(property.id))
  const allShownPicked = shown.length > 0 && shown.every(property => selected.has(property.id))
  const hosts = properties.flatMap(property => property.urls.slice(0, 1)).map(url => hostOf(url))
  const severalHosts = hosts.some(host => host !== hosts[0])
  const editingId = properties.some(property => property.id === openRowId) ? openRowId : null
  // The form in the list has the floor: ticks and the bar for them wait until it closes.
  const editing = editingId !== null
  useFocusAfter(editing, editRef, listRef)

  function pickShown(pick: boolean) {
    const ids = shown.map(property => property.id)
    setSelectedIds(current => pick ? [...current, ...ids.filter(id => !current.includes(id))] : current.filter(id => !ids.includes(id)))
  }

  /** The bar closes with the selection it acted on, so the list takes the focus. */
  function finishSelection(done?: string) {
    setSelectedIds([])
    listRef.current?.focus()
    if (done) addToast({ title: done, tone: 'positive' })
  }

  async function setIncluded(ids: readonly string[], include: boolean) {
    if (!await onSetIncluded(ids, include)) return
    finishSelection(include
      ? `${countedProperties(ids.length)} included.`
      : `${countedProperties(ids.length)} left out of this setup, its groups and its queries.`)
  }

  async function countNames(chosen: readonly SetupProperty[]) {
    if (await onCountNames(chosen.filter(property => property.isUncounted).map(property => property.id))) finishSelection()
  }

  async function matchProperty(property: SetupProperty, existing: { id: string; name: string }) {
    if (await onMatchProperty(property.id, existing.id)) finishSelection(`${existing.name} now has the new page.`)
  }

  async function saveGroup(group: Omit<SetupGroupInput, 'propertyIds' | 'addedIds'>, members: readonly string[] = []) {
    const ids = picked.map(property => property.id)
    const failure = await onSaveGroup({ ...group, propertyIds: [...members, ...ids.filter(id => !members.includes(id))], addedIds: ids })
    if (failure === null) finishSelection(`${countedProperties(ids.length)} added to ${group.name.trim()}.`)
    return failure
  }

  async function saveNames(names: readonly SetupPropertyNames[]) {
    const failure = await onSaveNames(names)
    if (failure === null) setOpenRowId(null)
    return failure
  }

  async function removeGroup(group: SetupGroup) {
    if (await onRemoveGroup(group.id)) finishSelection(`${group.name} removed. Its Properties stay in the setup.`)
  }

  async function removeFromGroup(group: SetupGroup) {
    const removed = picked.filter(property => group.propertyIds.includes(property.id))
    const failure = await onSaveGroup({
      id: group.id,
      name: group.name,
      propertyIds: group.propertyIds.filter(id => !selected.has(id)),
    })
    if (failure !== null) addToast({ title: failure, tone: 'negative' })
    else finishSelection(`${countedProperties(removed.length)} removed from ${group.name}.`)
  }

  function closePanel() {
    setPanel(null)
    addRef.current?.focus()
  }

  return (
    <section aria-labelledby="advanced-measurement-properties-heading" aria-busy={isBusy} className="space-y-6">
      <StepHeading
        id="advanced-measurement-properties-heading"
        description={viewer ? undefined : 'Tick Properties to put them in a group or leave them out.'}
        actions={viewer ? undefined : <>
          <Button ref={addRef} type="button" variant="outline" className={ACTION} aria-expanded={panel === 'add'} onClick={() => setPanel(panel === 'add' ? null : 'add')}>
            <Plus className="size-4" aria-hidden="true" />Add Property
          </Button>
          <Button type="button" variant="outline" className={ACTION} aria-expanded={panel === 'import'} onClick={() => setPanel(panel === 'import' ? null : 'import')}>
            Import groups from CSV
          </Button>
        </>}
      >
        Properties
      </StepHeading>

      {viewer ? <ViewerNotice /> : null}
      {viewer || panel === null ? null : (
        <div className="rounded-xl border border-(--line-control) bg-(--card) p-5 sm:p-6">
          {panel === 'add'
            ? <AddPropertyForm onAdd={onAddProperty} onClose={closePanel} />
            : <GroupMembershipImportPanel value={membershipImport} />}
        </div>
      )}
      {viewer || newPages.length === 0 ? null : (
        <Notice
          tone="caution"
          action={<Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => { void setIncluded(newPages.map(property => property.id), true) }}>
            Add {newPages.length === 1 ? 'it' : `all ${newPages.length}`}
          </Button>}
        >
          <p>{newPagesLine(newPages)}</p>
        </Notice>
      )}
      {viewer || uncounted.length === 0 ? null : (
        <Notice
          tone="caution"
          action={<Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => { void countNames(uncounted) }}>{countNamesLabel(uncounted.length)}</Button>}
        >
          <p>{uncountedNamesLine(uncounted)}</p>
        </Notice>
      )}

      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CountedFilter
            label="Show Properties"
            options={filters.map(({ id, label, rows }) => ({ id, label, count: rows.length }))}
            value={filter.id}
            onChange={id => { setFilterId(id); setRowLimit(PROPERTY_ROWS) }}
          />
          <DataTableSearch
            label="Search Properties"
            placeholder="Search Properties"
            value={search}
            onChange={value => { setSearch(value); setRowLimit(PROPERTY_ROWS) }}
          />
        </div>

        {filter.group ? (
          <GroupCard key={filter.group.id} group={filter.group} readOnly={viewer} isBusy={isBusy} onSave={onSaveGroup} onRemove={() => { void removeGroup(filter.group!) }} />
        ) : null}

        <div ref={listRef} tabIndex={-1} className={cn('stack-table mt-3 outline-none has-[[role=menu]]:z-15', LIST_UNDER_BAR)}>
          {shown.length === 0 ? (
            <p className="border-t border-(--line-control) py-10 text-copy-15 text-secondary">
              {search.trim() ? 'No Properties match this search.' : filter.id === 'left-out' ? 'No Property is left out.' : 'No Properties here yet.'}
            </p>
          ) : <>
            {viewer ? null : <TickAllLine label="Select all shown" checked={allShownPicked} disabled={isBusy || editing} onChange={pickShown} />}
            <table className={TABLE} aria-label="Properties">
              <thead>
                <tr className={HEAD_ROW}>
                  {viewer ? null : <TickAllHead label="Select all shown Properties" checked={allShownPicked} disabled={isBusy || editing} onChange={pickShown} />}
                  <th scope="col" className={HEAD_CELL}>Property</th>
                  <th scope="col" className={cn(HEAD_CELL, 'w-[35%]')}>Counts as a mention</th>
                  <th scope="col" className={cn(HEAD_CELL, 'w-[20%]')}>Group</th>
                  {viewer ? null : <th scope="col" className="h-11 w-28"><span className="sr-only">Change</span></th>}
                </tr>
              </thead>
              <tbody>
                {shown.map(property => {
                  const isOpen = editingId === property.id
                  return <Fragment key={property.id}>
                    <tr className={cn(ROW, isOpen && 'border-transparent')}>
                      {viewer ? null : (
                        <TickCell
                          label={`Select ${property.name}`}
                          checked={selected.has(property.id)}
                          disabled={isBusy || editing}
                          onChange={checked => setSelectedIds(current => changeSelection(current, property.id, checked))}
                        />
                      )}
                      <td className={cn(CELL, 'font-medium', !viewer && TICKED_CELL)}>{property.name}<PropertyPages urls={property.urls} withHost={severalHosts} /></td>
                      <td data-label="Counts as a mention" className={cn(CELL, 'text-secondary')}><MentionNames property={property} /></td>
                      <td data-label="Group" className={CELL}>{groupsOf(property, groups)}</td>
                      {viewer ? null : (
                        <td className="py-2 text-right">
                          {property.state === 'new' ? (
                            <ActionMenu
                              align="right"
                              label="Choose"
                              menuLabel={`What ${property.name} is`}
                              disabled={isBusy}
                              items={[
                                ...property.matches.map(match => ({
                                  key: match.id,
                                  label: `Same Property as ${match.name}`,
                                  description: match.url && pageAddress(match.url, severalHosts),
                                  onSelect: () => { void matchProperty(property, match) },
                                })),
                                { key: 'add', label: 'Add as a new Property', onSelect: () => { void setIncluded([property.id], true) } },
                                { key: 'leave-out', label: 'Leave out', onSelect: () => { void setIncluded([property.id], false) } },
                              ]}
                            />
                          ) : property.state === 'left-out' ? (
                            <Button type="button" size="sm" variant="ghost" className="-mr-3" disabled={isBusy} aria-label={`Include ${property.name}`} onClick={() => { void setIncluded([property.id], true) }}>Include</Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="-mr-3"
                              disabled={isBusy || editing}
                              aria-expanded={isOpen}
                              aria-label={`Edit names for ${property.name}`}
                              onClick={event => { editRef.current = event.currentTarget; setOpenRowId(property.id) }}
                            >
                              Edit
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                    {isOpen ? (
                      <tr className="border-b border-(--line-row)">
                        <td colSpan={5} className="pt-2 pb-8 sm:pl-15">
                          <DraftNamesForm properties={[property]} brandNames={brandNames} onSave={saveNames} onCancel={() => setOpenRowId(null)} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                })}
              </tbody>
            </table>
          </>}
        </div>
        <ShowMoreRows
          visibleCount={Math.min(rowLimit, matching.length)}
          totalCount={matching.length}
          itemLabel="Properties"
          initialLimit={PROPERTY_ROWS}
          onShowMore={() => setRowLimit(limit => limit + 100)}
        />
      </div>

      {viewer || editing || picked.length === 0 ? null : (
        <SelectionBar label="Selected Properties" onClear={() => finishSelection()}>
          <span className={cn('mr-1 text-copy-15-strong text-primary', BAR_FIRST_LINE)}>{picked.length} selected</span>
          <AddToGroup groups={groups} count={picked.length} disabled={isBusy} onSave={saveGroup} />
          {filter.group ? (
            <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => { void removeFromGroup(filter.group!) }}>Remove from {filter.group.name}</Button>
          ) : null}
          {picked.some(property => property.isUncounted) ? (
            <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => { void countNames(picked) }}>Count as mentions</Button>
          ) : null}
          {picked.some(property => property.state !== 'included') ? (
            <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => { void setIncluded(picked.map(property => property.id), true) }}>Include</Button>
          ) : null}
          {picked.some(property => property.state !== 'left-out') ? (
            <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => { void setIncluded(picked.map(property => property.id), false) }}>Leave out</Button>
          ) : null}
        </SelectionBar>
      )}

      {viewer ? null : (
        <StepActions pinned={!editing && picked.length === 0}>
          <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={onBack}>Back</Button>
          <Button type="button" className={ACTION} disabled={isBusy || included.length === 0} onClick={onContinue}>
            {included.length === 0 ? 'Include a Property to continue' : `Continue with ${countedProperties(included.length)}`}
          </Button>
        </StepActions>
      )}
    </section>
  )
}

/** The ticked Properties' way into a group: one that is there, or a new one made in the same place. */
function AddToGroup({ groups, count, disabled, onSave }: {
  groups: readonly SetupGroup[]
  count: number
  disabled: boolean
  onSave: (group: Omit<SetupGroupInput, 'propertyIds' | 'addedIds'>, members?: readonly string[]) => Promise<string | null>
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [competitorDomains, setCompetitorDomains] = useState('')
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useKeepInWindow(panelRef, open)

  useEffect(() => {
    if (!open) return
    panelRef.current?.querySelector<HTMLElement>('button, input')?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  async function createGroup() {
    setError(null)
    setError(await onSave({ name, competitorDomains }))
  }

  return (
    // Focus that goes nowhere stays in the panel: Safari does not focus a clicked button, so closing then would lose the click.
    <div
      ref={rootRef}
      className="relative inline-flex"
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
      onKeyDown={event => { if (open && event.key === 'Escape') { event.preventDefault(); setOpen(false); triggerRef.current?.focus() } }}
    >
      <Button ref={triggerRef} type="button" className={ACTION} disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(current => !current)}>
        Add to group<ChevronDown className="ml-1 size-3.5" aria-hidden="true" />
      </Button>
      {open ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Add to group"
          className="absolute bottom-[calc(100%+12px)] left-0 z-50 max-h-[calc(100dvh-13rem)] w-82 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-(--line-control) bg-(--card) p-2.5 shadow-xl"
        >
          {groups.length > 0 ? (
            <div role="group" aria-label="Groups" className="mb-2.5 max-h-60 overflow-y-auto border-b border-(--line-row) pb-2.5">
              {groups.map(group => (
                <button
                  key={group.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => { void onSave({ id: group.id, name: group.name }, group.propertyIds).then(setError) }}
                  className="flex min-h-10 w-full items-baseline justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none disabled:opacity-50 pointer-coarse:min-h-11"
                >
                  <span className="min-w-0 text-copy-15-strong text-primary wrap-anywhere">{group.name}</span>
                  <span className="shrink-0 text-copy-14 text-secondary">
                    {countedProperties(group.propertyIds.length)}{group.competitors.length > 0 ? `, ${counted(group.competitors.length, 'competitor')}` : ''}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          <form className="space-y-4 p-2.5" onSubmit={event => { event.preventDefault(); void createGroup() }}>
            <p className="text-copy-15-strong text-primary">New group</p>
            <Fields one>
              <Field label="Group name">
                <input required value={name} disabled={disabled} onChange={event => setName(event.target.value)} />
              </Field>
              <Field label="Competitor domains (optional)">
                <input value={competitorDomains} disabled={disabled} onChange={event => setCompetitorDomains(event.target.value)} placeholder="one.example, two.example" />
              </Field>
            </Fields>
            {error ? <p role="alert" className="text-copy-14 text-negative">{error}</p> : null}
            <Button type="submit" className={cn(ACTION, 'w-full')} disabled={disabled || !name.trim()}>Create and add {count}</Button>
          </form>
        </div>
      ) : null}
    </div>
  )
}

/** The group whose Properties are shown: who it is compared with, and where its name and competitors change. */
function GroupCard({ group, readOnly, isBusy, onSave, onRemove }: {
  group: SetupGroup
  readOnly: boolean
  isBusy: boolean
  onSave: (group: SetupGroupInput) => Promise<string | null>
  onRemove: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(group.name)
  const [competitorDomains, setCompetitorDomains] = useState('')
  const [error, setError] = useState<string | null>(null)
  const editRef = useRef<HTMLButtonElement>(null)
  useFocusAfter(editing, editRef)
  useUnsavedInput(editing && (name.trim() !== group.name || !sameValues(domainsIn(competitorDomains), group.competitors)))
  useRebase({ name: group.name, competitors: group.competitors }, (before, latest) => {
    setName(mine => mine === before.name ? latest.name : mine)
    setCompetitorDomains(mine => withChanges(before.competitors, domainsIn(mine), latest.competitors).join(', '))
  })

  function edit() {
    setName(group.name)
    setCompetitorDomains(group.competitors.join(', '))
    setError(null)
    setEditing(true)
  }

  async function saveGroup() {
    setError(null)
    const failure = await onSave({ id: group.id, name, propertyIds: group.propertyIds, competitorDomains })
    setError(failure)
    if (failure === null) setEditing(false)
  }

  return (
    <div className="mt-5 rounded-xl border border-(--line-control) bg-(--card) px-5 py-4">
      {editing && !readOnly ? (
        <form aria-label={`Edit ${group.name}`} className="max-w-[664px] space-y-5" onSubmit={event => { event.preventDefault(); void saveGroup() }}>
          <Fields one>
            <Field label="Group name">
              <input autoFocus required value={name} disabled={isBusy} onChange={event => setName(event.target.value)} />
            </Field>
            <Field label="Competitor domains (optional)">
              <input value={competitorDomains} disabled={isBusy} onChange={event => setCompetitorDomains(event.target.value)} placeholder="one.example, two.example" />
            </Field>
          </Fields>
          {error ? <p role="alert" className="text-copy-15 text-negative">{error}</p> : null}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" className={ACTION} disabled={isBusy || !name.trim()}>Save group</Button>
            <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h3 className="text-copy-15-strong text-primary wrap-anywhere">{group.name}</h3>
            <p className="text-copy-15 text-secondary wrap-anywhere">
              {group.competitors.length > 0 ? `Compared with ${listed(group.competitors, group.competitors.length)}` : 'No competitors yet'}
            </p>
            {group.hasSubgroups && !readOnly ? <p className="text-copy-14 text-secondary">Other groups sit inside this one, so it cannot be removed.</p> : null}
          </div>
          {readOnly ? null : (
            <div className="flex flex-wrap gap-2">
              <Button ref={editRef} type="button" size="sm" variant="outline" disabled={isBusy} onClick={edit}>Edit group</Button>
              <Button type="button" size="sm" variant="ghost" disabled={isBusy || group.hasSubgroups} onClick={onRemove}>Remove group</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

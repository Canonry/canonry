import { useId, useState } from 'react'

import { cn } from '../../../lib/utils.js'
import { ShowMoreRows } from '../../shared/DataTableControls.js'
import { Tick } from '../../shared/SettingRows.js'
import { audiencePropertyIds, changeSelection, type SetupAudience, type SetupEngine, type SetupGroup } from './setup-model.js'
import { FormSearch, SELECT } from './setup-parts.js'
import { counted } from './setup-text.js'

type NamedProperty = { id: string; name: string }

const PICKER_ROWS = 50

/** Which Properties to check for: all of them, a group, or single ones picked in a `PropertyPicker`. */
export function AudienceSelect({ label, properties, groups, value, disabled, onChange }: {
  label: string
  properties: readonly NamedProperty[]
  groups: readonly SetupGroup[]
  value: SetupAudience
  disabled?: boolean
  onChange: (audience: SetupAudience) => void
}) {
  return (
    <select
      aria-label={label}
      className={SELECT}
      disabled={disabled}
      value={value.kind === 'none' ? '' : value.kind === 'group' ? `group:${value.groupId}` : value.kind}
      onChange={event => {
        const choice = event.currentTarget.value
        onChange(choice === 'all' ? { kind: 'all' }
          : choice === 'specific' ? { kind: 'specific', propertyIds: [] }
            : { kind: 'group', groupId: choice.slice('group:'.length) })
      }}
    >
      <option value="" disabled>Choose Properties</option>
      <option value="all">Every Property ({properties.length})</option>
      {groups.length > 0 ? (
        <optgroup label="Groups">
          {groups.map(group => {
            const members = audiencePropertyIds({ kind: 'group', groupId: group.id }, properties, groups).length
            return <option key={group.id} value={`group:${group.id}`} disabled={members === 0}>{group.name} ({members})</option>
          })}
        </optgroup>
      ) : null}
      <option value="specific">Specific Properties…</option>
    </select>
  )
}

/** The engine for these assignments. Without a choice, saved ones keep theirs and new ones use the project's. */
export function EngineSelect({ label, engines, value, disabled, onChange }: {
  label: string
  engines: readonly SetupEngine[]
  value: string
  disabled?: boolean
  onChange: (engineId: string) => void
}) {
  return (
    <select aria-label={label} className={SELECT} disabled={disabled} value={value} onChange={event => onChange(event.currentTarget.value)}>
      <option value="">Default engines</option>
      {engines.map(engine => <option key={engine.id} value={engine.id}>{engine.label}</option>)}
    </select>
  )
}

/** One list of a `TickPicker`: what can be ticked, and what is. */
export interface TickList {
  id: string
  /** Stands above the list where a picker has several. */
  heading?: string
  /** What ticking one of these brings with it, beside the heading. */
  note?: string
  options: readonly NamedProperty[]
  value: readonly string[]
  onChange: (value: string[]) => void
}

/** Ticks in one or more lists that can be long, so they are searched together and shown 50 at a time. */
export function TickPicker({ label, searchLabel, noMatch, itemLabel, summary, lists, disabled, className }: {
  label: string
  searchLabel: string
  noMatch: string
  itemLabel?: string
  /** How many are ticked, in words. */
  summary: string
  lists: readonly TickList[]
  disabled?: boolean
  className?: string
}) {
  const id = useId()
  const [search, setSearch] = useState('')
  const [rowLimit, setRowLimit] = useState(PICKER_ROWS)
  const wanted = search.trim().toLocaleLowerCase()
  const matching = lists.flatMap(list => list.options
    .filter(option => option.name.toLocaleLowerCase().includes(wanted))
    .map(option => ({ list, option })))
  const shown = matching.slice(0, rowLimit)

  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className="sr-only">{label}</legend>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FormSearch
          label={searchLabel}
          placeholder={searchLabel}
          value={search}
          onChange={next => { setSearch(next); setRowLimit(PICKER_ROWS) }}
        />
        <span className="text-copy-14 text-secondary">{summary}</span>
      </div>
      <div className="mt-3 max-h-64 overflow-y-auto border-y border-(--line-row)">
        {lists.filter(list => shown.some(row => row.list === list)).map(list => (
          <div key={list.id} role={list.heading ? 'group' : undefined} aria-labelledby={list.heading ? `${id}-${list.id}` : undefined}>
            {list.heading ? (
              <p className="pt-3 text-copy-14 text-secondary">
                <span id={`${id}-${list.id}`}>{list.heading}</span>{list.note ? `, ${list.note}` : null}
              </p>
            ) : null}
            <div className="grid gap-x-8 pl-0.5 sm:grid-cols-2">
              {shown.filter(row => row.list === list).map(({ option }) => (
                <Tick
                  key={option.id}
                  label={option.name}
                  checked={list.value.includes(option.id)}
                  disabled={disabled}
                  onChange={checked => list.onChange(changeSelection(list.value, option.id, checked))}
                />
              ))}
            </div>
          </div>
        ))}
        {shown.length === 0 ? <p className="py-4 text-copy-15 text-secondary">{noMatch}</p> : null}
        <ShowMoreRows
          className="pt-2 pb-3"
          visibleCount={shown.length}
          totalCount={matching.length}
          itemLabel={itemLabel}
          initialLimit={PICKER_ROWS}
          onShowMore={() => setRowLimit(limit => limit + 100)}
        />
      </div>
    </fieldset>
  )
}

/** Single Properties, for a choice that no group makes. */
export function PropertyPicker({ label, properties, value, disabled, className, onChange }: {
  label: string
  properties: readonly NamedProperty[]
  value: readonly string[]
  disabled?: boolean
  className?: string
  onChange: (propertyIds: string[]) => void
}) {
  const ticked = audiencePropertyIds({ kind: 'specific', propertyIds: value }, properties, [])
  return (
    <TickPicker
      label={label}
      searchLabel="Find a Property"
      noMatch="No Properties match this search."
      itemLabel="Properties"
      summary={`${ticked.length} of ${counted(properties.length, 'Property', 'Properties')} ticked`}
      lists={[{ id: 'properties', options: properties, value: ticked, onChange }]}
      disabled={disabled}
      className={className}
    />
  )
}

import { useState } from 'react'

import { cn } from '../../../lib/utils.js'
import { DataTableSearch, ShowMoreRows } from '../../shared/DataTableControls.js'
import { Tick } from '../../shared/SettingRows.js'
import { audiencePropertyIds, changeSelection, type SetupAudience, type SetupEngine, type SetupGroup } from './setup-model.js'
import { SELECT } from './setup-parts.js'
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

/** Single Properties, for a choice that no group makes. */
export function PropertyPicker({ label, properties, value, disabled, className, onChange }: {
  label: string
  properties: readonly NamedProperty[]
  value: readonly string[]
  disabled?: boolean
  className?: string
  onChange: (propertyIds: string[]) => void
}) {
  const [search, setSearch] = useState('')
  const [rowLimit, setRowLimit] = useState(PICKER_ROWS)
  const wanted = search.trim().toLocaleLowerCase()
  const matching = properties.filter(property => property.name.toLocaleLowerCase().includes(wanted))
  const shown = matching.slice(0, rowLimit)
  const ticked = audiencePropertyIds({ kind: 'specific', propertyIds: value }, properties, [])

  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className="sr-only">{label}</legend>
      <div className="flex flex-wrap items-center justify-between gap-3 max-sm:pr-9">
        <DataTableSearch
          label="Find a Property"
          placeholder="Find a Property"
          value={search}
          onChange={next => { setSearch(next); setRowLimit(PICKER_ROWS) }}
        />
        <span className="text-copy-14 text-secondary">{ticked.length} of {counted(properties.length, 'Property', 'Properties')} ticked</span>
      </div>
      <div className="mt-3 max-h-64 overflow-y-auto border-y border-(--line-row)">
        <div className="grid gap-x-8 pl-0.5 sm:grid-cols-2">
          {shown.map(property => (
            <Tick
              key={property.id}
              label={property.name}
              checked={value.includes(property.id)}
              disabled={disabled}
              onChange={checked => onChange(changeSelection(ticked, property.id, checked))}
            />
          ))}
        </div>
        {shown.length === 0 ? <p className="py-4 text-copy-15 text-secondary">No Properties match this search.</p> : null}
        <ShowMoreRows
          className="pt-2 pb-3"
          visibleCount={shown.length}
          totalCount={matching.length}
          itemLabel="Properties"
          initialLimit={PICKER_ROWS}
          onShowMore={() => setRowLimit(limit => limit + 100)}
        />
      </div>
    </fieldset>
  )
}

import { useEffect, useRef, useState } from 'react'

import { cn } from '../../../lib/utils.js'
import { Field, Fields, TickBox } from '../../shared/SettingRows.js'
import { Button } from '../../ui/button.js'
import { useFocusAfter, useRebase, useUnsavedInput } from './setup-forms.js'
import {
  changeSelection, sameValues, withChanges,
  type SetupEngine, type SetupGroup, type SetupMarket, type SetupMarketAssignment, type SetupMarketInput, type SetupMarketRoutingImpact,
} from './setup-model.js'
import { ACTION, FormSearch } from './setup-parts.js'
import { counted } from './setup-text.js'

/** Moves one saved market to another answer engine. */
export interface SetupMarketRouting {
  marketId: string
  onMarketChange: (marketId: string) => void
  engineId: string
  onEngineChange: (engineId: string) => void
  impact: SetupMarketRoutingImpact | null
  isPreviewing: boolean
  isSaving: boolean
  error: string | null
  onRetry: () => void
  onSave: () => void
}

export interface SetupMarketsProps {
  markets: readonly SetupMarket[]
  assignments: readonly SetupMarketAssignment[]
  groups: readonly SetupGroup[]
  engines: readonly SetupEngine[]
  routing: SetupMarketRouting
  isBusy: boolean
  /** Answers with what went wrong, or null. */
  onSaveMarket: (market: SetupMarketInput) => Promise<string | null>
}

export function SetupMarkets({ markets, assignments, groups, engines, routing, isBusy, onSaveMarket }: SetupMarketsProps) {
  return (
    <div className="space-y-10">
      <MarketEditor markets={markets} assignments={assignments} groups={groups} disabled={isBusy} onSave={onSaveMarket} />
      {markets.length > 0 && engines.length > 0 ? <MarketRouting markets={markets} engines={engines} isBusy={isBusy} routing={routing} /> : null}
    </div>
  )
}

function MarketEditor({ markets, assignments, groups, onSave, disabled }: {
  markets: readonly SetupMarket[]
  assignments: readonly SetupMarketAssignment[]
  groups: readonly SetupGroup[]
  onSave: (market: SetupMarketInput) => Promise<string | null>
  disabled: boolean
}) {
  const [editing, setEditing] = useState<SetupMarketInput | null>(null)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const isOpen = editing !== null
  const currentMarket = markets.find(market => market.id === editing?.id)
  const saved = currentMarket && { name: currentMarket.label, assignmentIds: currentMarket.assignmentIds }
  const group = groups.find(candidate => candidate.id === currentMarket?.groupId)
  const eligible = assignments.filter(assignment => !currentMarket?.groupId || assignment.groupIds.includes(currentMarket.groupId))
  const filtered = eligible.filter(assignment => `${assignment.property} ${assignment.query} ${assignment.context} ${assignment.queryClass}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const selected = editing?.assignmentIds ?? []
  useUnsavedInput(editing !== null && (editing.name.trim() !== (saved?.name ?? '') || !sameValues(selected, saved?.assignmentIds ?? [])))
  useRebase(saved, (before, latest) => {
    if (before && latest) setEditing(mine => mine && {
      ...mine,
      name: mine.name === before.name ? latest.name : mine.name,
      assignmentIds: withChanges(before.assignmentIds, mine.assignmentIds, latest.assignmentIds),
    })
  })
  useEffect(() => { if (isOpen) nameRef.current?.focus() }, [isOpen])
  useFocusAfter(isOpen, addRef)

  function open(market: SetupMarketInput) {
    setEditing(market)
    setSearch('')
    setError(null)
  }

  async function save() {
    if (!editing) return
    setSaving(true)
    setError(null)
    try {
      const failure = await onSave(editing)
      setError(failure)
      if (failure === null) setEditing(null)
    } finally {
      setSaving(false)
    }
  }

  return <div className="space-y-5">
    <p className="max-w-[640px] text-copy-15 text-secondary">A market reports on the specific Property, query, engine, and location assignments you select.</p>
    {markets.length > 0 ? <ul className="border-t border-(--line-control)">
      {markets.map(market => <li key={market.id} className="flex min-h-14 items-center justify-between gap-3 border-b border-(--line-row) py-2">
        <span className="text-copy-15 text-primary">{market.label} <span className="text-secondary">· {counted(market.measurementCount, 'assignment')}</span></span>
        <Button type="button" size="sm" variant="ghost" disabled={disabled || isOpen} aria-label={`Edit ${market.label} market`} onClick={() => open({ id: market.id, name: market.label, assignmentIds: market.assignmentIds })}>Edit</Button>
      </li>)}
    </ul> : null}
    {assignments.length === 0 ? <p className="max-w-[640px] text-copy-15 text-secondary">Publish this setup, then return here to choose its saved assignments for a market.</p> : editing ? <form className="space-y-5" onSubmit={event => { event.preventDefault(); void save() }}>
      <Field size="wide" label="Market name">
        <input ref={nameRef} required value={editing.name} disabled={disabled || saving} onChange={event => setEditing({ ...editing, name: event.target.value })} />
      </Field>
      {group ? <p className="text-copy-14 text-secondary">Linked group: {group.name}</p> : null}
      <FormSearch label="Find assignments" placeholder="Find assignments" value={search} onChange={setSearch} />
      <fieldset disabled={disabled || saving}>
        <legend className="text-copy-14 text-secondary">{counted(selected.length, 'assignment')} selected</legend>
        <div className="mt-2 max-h-80 overflow-y-auto border-t border-(--line-control)">
          {filtered.map(assignment => <label key={assignment.id} className="flex min-h-12 cursor-pointer items-start gap-3 border-b border-(--line-row) py-3 pl-0.5 text-copy-15 text-primary">
            <span className="grid h-6 shrink-0 place-items-center"><TickBox checked={selected.includes(assignment.id)} onChange={checked => setEditing({ ...editing, assignmentIds: changeSelection(selected, assignment.id, checked) })} /></span>
            <span><span className="block font-medium">{assignment.property} · {assignment.query}</span><span className="text-copy-14 text-secondary">{assignment.context} · {assignment.queryClass}</span></span>
          </label>)}
          {filtered.length === 0 ? <p className="py-4 text-copy-15 text-secondary">No matching assignments.</p> : null}
        </div>
      </fieldset>
      {error ? <p role="alert" className="text-copy-15 text-negative">{error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={disabled || saving || !editing.name.trim() || selected.length === 0}>{saving ? 'Saving market…' : 'Save market'}</Button>
        <Button type="button" variant="outline" className={ACTION} disabled={saving} onClick={() => setEditing(null)}>Cancel</Button>
      </div>
    </form> : <Button ref={addRef} type="button" variant="outline" className={ACTION} disabled={disabled} onClick={() => open({ name: '', assignmentIds: [] })}>Add market</Button>}
  </div>
}

function MarketRouting({ markets, engines, isBusy, routing }: {
  markets: readonly SetupMarket[]
  engines: readonly SetupEngine[]
  isBusy: boolean
  routing: SetupMarketRouting
}) {
  const { impact } = routing
  return (
    <fieldset>
      <legend className="text-heading-18 text-primary">Move a market to another engine</legend>
      <p className="mt-1 max-w-[640px] text-copy-15 text-secondary">Its locations stay as they are.</p>
      <Fields className="mt-4">
        <Field label="Market">
          <select value={routing.marketId} onChange={event => routing.onMarketChange(event.currentTarget.value)}>
            <option value="">Choose a market</option>
            {markets.map(market => <option key={market.id} value={market.id}>{market.label} · {counted(market.measurementCount, 'assignment')}</option>)}
          </select>
        </Field>
        <Field label="Answer engine">
          <select value={routing.engineId} onChange={event => routing.onEngineChange(event.currentTarget.value)}>
            <option value="">Choose an answer engine</option>
            {engines.map(engine => <option key={engine.id} value={engine.id}>{engine.label}</option>)}
          </select>
        </Field>
      </Fields>
      <Button type="button" className={cn(ACTION, 'mt-5')} disabled={isBusy || !impact || impact.changedMeasurements === 0} onClick={() => routing.onSave()}>
        {routing.isSaving ? 'Moving market…' : 'Move market'}
      </Button>
      <div className="mt-2 min-h-5 text-copy-14 text-secondary">
        {routing.isPreviewing ? <p role="status">Checking what this changes…</p> : routing.error ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-negative">{routing.error}</p>
            <Button type="button" size="sm" variant="outline" onClick={routing.onRetry}>Try again</Button>
          </div>
        ) : impact ? (
          <p>
            {impact.changedMeasurements} of {counted(impact.matchedMeasurements, 'assignment')} will change.
            {' '}Adds {counted(impact.addedProviderCalls, 'request')} to each run, {impact.fullRunProviderCalls.toLocaleString('en-US')} in total.
          </p>
        ) : null}
      </div>
    </fieldset>
  )
}

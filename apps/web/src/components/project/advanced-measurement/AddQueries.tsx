import { useId, useState } from 'react'

import { addToast } from '../../../lib/toast-store.js'
import { Fold } from '../../shared/Fold.js'
import { Field } from '../../shared/SettingRows.js'
import { Button } from '../../ui/button.js'
import { AudienceSelect, EngineSelect, PropertyPicker } from './AssignmentChoices.js'
import { audiencePropertyIds, type SetupAudience, type SetupEngine, type SetupGroup, type SetupNewQueries } from './setup-model.js'
import { ACTION } from './setup-parts.js'
import { counted } from './setup-text.js'

/** One query written for one Property. */
export interface QueryForProperty {
  propertyId: string
  text: string
}

export interface AddQueriesProps {
  /** What is typed. The step keeps it, so that it is still there when this panel is closed and opened again. */
  value: SetupNewQueries
  onChange: (value: SetupNewQueries) => void
  properties: readonly { id: string; name: string }[]
  groups: readonly SetupGroup[]
  engines: readonly SetupEngine[]
  engineId: string
  onEngineChange: (engineId: string) => void
  isBusy: boolean
  /** Both answer with what went wrong, or null. The typed text stays until a save works. */
  onAdd: (texts: readonly string[]) => Promise<string | null>
  /** Adds a query for each Property and assigns it to that Property alone. Not there without an engine. */
  onAddPerProperty?: (queries: readonly QueryForProperty[]) => Promise<string | null>
  /** Opens the project's own page for queries, for anything setup does not cover. */
  onManage?: () => void
}

/** "Best {property} tours" is one query per Property. Any word in braces stands for the Property's name. */
function queriesFromPattern(pattern: string, properties: readonly { id: string; name: string }[]): QueryForProperty[] {
  return properties.map(property => ({ propertyId: property.id, text: pattern.trim().replace(/\{[a-z][\w-]*\}/gi, () => property.name) }))
}

export function AddQueries({ value, onChange, properties, groups, engines, engineId, onEngineChange, isBusy, onAdd, onAddPerProperty, onManage }: AddQueriesProps) {
  const fieldId = useId()
  const { text, pattern } = value
  const [audience, setAudience] = useState<SetupAudience>({ kind: 'all' })
  const [saving, setSaving] = useState<'list' | 'pattern' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const texts = [...new Set(text.split('\n').map(line => line.trim()).filter(Boolean))]
  const patternIsComplete = /\{[a-z][\w-]*\}/i.test(pattern)
  const covered = new Set(audiencePropertyIds(audience, properties, groups))
  const perProperty = patternIsComplete ? queriesFromPattern(pattern, properties.filter(property => covered.has(property.id))) : []
  const locked = isBusy || saving !== null

  async function save(kind: 'list' | 'pattern', run: () => Promise<string | null>, saved: string) {
    setSaving(kind)
    setError(null)
    try {
      const failure = await run()
      setError(failure)
      if (failure !== null) return
      addToast({ title: saved, tone: 'positive' })
      onChange({ ...value, [kind === 'list' ? 'text' : 'pattern']: '' })
    } finally {
      setSaving(null)
    }
  }

  function addList() {
    return save('list', () => onAdd(texts), `${counted(texts.length, 'query', 'queries')} added. Tick ${texts.length === 1 ? 'it' : 'them'} to choose which Properties to check for.`)
  }

  async function addPattern() {
    if (!onAddPerProperty) return
    await save('pattern', () => onAddPerProperty(perProperty), `${counted(perProperty.length, 'query', 'queries')} added, each checked for its own Property.`)
  }

  return (
    <div className="max-w-[664px]">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void addList() }}>
        <Field size="wide" label="New queries" htmlFor={`${fieldId}-list`} help="One per line. They are added to the project.">
          <textarea
            id={`${fieldId}-list`}
            rows={4}
            value={text}
            disabled={locked}
            onChange={event => onChange({ ...value, text: event.currentTarget.value })}
            placeholder={'best tools for team collaboration\nhow to compare project management software'}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className={ACTION} disabled={locked || texts.length === 0}>
            {saving === 'list' ? 'Adding…' : texts.length === 0 ? 'Add queries' : `Add ${counted(texts.length, 'query', 'queries')}`}
          </Button>
          {onManage ? <Button type="button" variant="ghost" className={ACTION} disabled={locked} onClick={onManage}>Manage project queries</Button> : null}
        </div>
      </form>

      {onAddPerProperty ? (
        <Fold strong className="mt-6" summary="Write one query for every Property">
          <form className="space-y-5 pb-2" onSubmit={event => { event.preventDefault(); void addPattern() }}>
            <Field
              size="wide"
              label="Query pattern"
              htmlFor={`${fieldId}-pattern`}
              help={<>Put <code className="rounded bg-(--picked) px-1">{'{property}'}</code> where the Property’s name belongs. Each query is checked only for the Property it names.</>}
            >
              <input id={`${fieldId}-pattern`} value={pattern} disabled={locked} onChange={event => onChange({ ...value, pattern: event.target.value })} placeholder="How does {property} compare with alternatives?" />
            </Field>
            <div className="flex flex-wrap items-center gap-2.5 text-copy-14 text-secondary">
              Check for
              <AudienceSelect label="Properties to write for" properties={properties} groups={groups} value={audience} disabled={locked} onChange={setAudience} />
              {engines.length > 0 ? <>
                on
                <EngineSelect label="Answer engine for these queries" engines={engines} value={engineId} disabled={locked} onChange={onEngineChange} />
              </> : null}
            </div>
            {audience.kind === 'specific' ? (
              <PropertyPicker
                label="Specific Properties to write for"
                properties={properties}
                value={audience.propertyIds}
                disabled={locked}
                onChange={propertyIds => setAudience({ kind: 'specific', propertyIds })}
              />
            ) : null}
            {pattern.trim() && !patternIsComplete ? (
              <p className="text-copy-15 text-caution">Add {'{property}'} to the pattern, or add it above as a single query.</p>
            ) : perProperty.length > 0 ? (
              <ul aria-label="Queries this pattern writes" className="space-y-0.5 text-copy-15 text-primary">
                {perProperty.slice(0, 3).map(query => <li key={query.propertyId}>{query.text}</li>)}
                {perProperty.length > 3 ? <li className="text-secondary">and {perProperty.length - 3} more</li> : null}
              </ul>
            ) : null}
            <Button type="submit" variant="outline" className={ACTION} disabled={locked || perProperty.length === 0}>
              {saving === 'pattern' ? 'Adding…' : perProperty.length === 0 ? 'Add queries' : `Add ${counted(perProperty.length, 'query', 'queries')}`}
            </Button>
          </form>
        </Fold>
      ) : null}

      {error ? <p role="alert" className="mt-4 text-copy-15 text-negative">{error}</p> : null}
    </div>
  )
}

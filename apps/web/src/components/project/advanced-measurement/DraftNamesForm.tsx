import { useEffect, useId, useRef, useState } from 'react'
import { measurementTargetNameIssues, renamedMeasurementTarget } from '@canonry/canonry-contracts'

import { cn } from '../../../lib/utils.js'
import { Button } from '../../ui/button.js'
import { Fold } from '../../shared/Fold.js'
import { Field, Fields } from '../../shared/SettingRows.js'
import { NameIssues } from './NameIssues.js'
import { useRebase, useUnsavedInput } from './setup-forms.js'
import { sameValues, withChanges, type SetupProperty, type SetupPropertyNames } from './setup-model.js'
import { ACTION } from './setup-parts.js'
import { listed } from './setup-text.js'

/** The names of one Property as typed, with the lists as one name per line. */
interface TypedNames {
  name: string
  aliases: string
  qualified: string
}

function lines(value: string): string[] {
  return value.split('\n').map(line => line.trim()).filter(Boolean)
}

function typedNames({ name, aliases, identityAliases }: SetupProperty): TypedNames {
  return { name, aliases: aliases.join('\n'), qualified: identityAliases.join('\n') }
}

function changedNames(property: SetupProperty, typed: TypedNames | undefined): SetupPropertyNames[] {
  if (!typed) return []
  const names = { id: property.id, name: typed.name.trim(), aliases: lines(typed.aliases), identityAliases: lines(typed.qualified) }
  return names.name === property.name && sameValues(names.aliases, property.aliases) && sameValues(names.identityAliases, property.identityAliases) ? [] : [names]
}

/** Edits the names that count for Properties: the draft's own matching names, not a label made from a URL. */
export function DraftNamesForm({ properties, brandNames, onSave, onCancel }: {
  properties: readonly SetupProperty[]
  /** The project's brand names, which a name is checked against. */
  brandNames: readonly string[]
  /** Gets the Properties whose names changed, and answers with what went wrong, or null. */
  onSave: (names: readonly SetupPropertyNames[]) => Promise<string | null>
  onCancel: () => void
}) {
  const formRef = useRef<HTMLFormElement>(null)
  // Only what was typed in. The rest shows the saved names, also when those change.
  const [typed, setTyped] = useState<Readonly<Record<string, TypedNames>>>({})
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const changed = properties.flatMap(property => changedNames(property, typed[property.id]))
  const unnamed = changed.some(names => !names.name)

  useUnsavedInput(changed.length > 0)
  useEffect(() => { formRef.current?.querySelector('input')?.focus() }, [])

  async function save() {
    setSaving(true)
    setError(null)
    try {
      setError(await onSave(changed))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      ref={formRef}
      aria-label={`Names for ${listed(properties.map(property => property.name))}`}
      aria-busy={saving}
      className="space-y-6"
      onSubmit={event => { event.preventDefault(); void save() }}
    >
      <div className={cn('grid gap-x-8 gap-y-10', properties.length > 1 && 'lg:grid-cols-2')}>
        {properties.map(property => (
          <PropertyNames
            key={property.id}
            property={property}
            brandNames={brandNames}
            value={typed[property.id] ?? typedNames(property)}
            disabled={saving}
            onChange={next => setTyped(current => ({ ...current, [property.id]: next }))}
          />
        ))}
      </div>
      {error ? <p role="alert" className="text-copy-15 text-negative">{error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={saving || unnamed}>{saving ? 'Saving…' : 'Save names'}</Button>
        <Button type="button" variant="outline" className={ACTION} disabled={saving} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}

function PropertyNames({ property, brandNames, value, disabled, onChange }: {
  property: SetupProperty
  brandNames: readonly string[]
  value: TypedNames
  disabled: boolean
  onChange: (value: TypedNames) => void
}) {
  const fieldId = useId()
  const typedAliases = lines(value.aliases)
  // Without names of its own yet, a Property counts under a new name that includes the brand.
  const [countedName] = typedAliases.length > 0 || property.aliases.length > 0 ? []
    : renamedMeasurementTarget({ label: property.name, aliases: [] }, value.name.trim(), brandNames).aliases
  const issues = measurementTargetNameIssues({ aliases: typedAliases, identityAliases: lines(value.qualified), brandNames })
  const nameIssues = issues.filter(issue => issue.field === 'aliases')
  const qualifiedIssues = issues.filter(issue => issue.field === 'identityAliases')

  useRebase({ name: property.name, aliases: property.aliases, identityAliases: property.identityAliases }, (before, latest) => onChange({
    name: value.name.trim() === before.name ? latest.name : value.name,
    aliases: withChanges(before.aliases, lines(value.aliases), latest.aliases).join('\n'),
    qualified: withChanges(before.identityAliases, lines(value.qualified), latest.identityAliases).join('\n'),
  }))

  return (
    <fieldset className="min-w-0 max-w-[664px]">
      <legend className="sr-only">{property.name}</legend>
      <Fields one>
        <Field label="Property name" htmlFor={`${fieldId}-name`}>
          <input id={`${fieldId}-name`} required value={value.name} disabled={disabled} onChange={event => onChange({ ...value, name: event.target.value })} />
        </Field>
        <Field
          label="Names that count as a mention"
          htmlFor={`${fieldId}-names`}
          help={<span id={`${fieldId}-names-help`}>One name per line. Use names for this specific Property; a shared brand name also matches other Properties.</span>}
        >
          <textarea
            id={`${fieldId}-names`}
            rows={3}
            value={value.aliases}
            disabled={disabled}
            onChange={event => onChange({ ...value, aliases: event.target.value })}
            aria-describedby={`${fieldId}-names-help${nameIssues.length > 0 ? ` ${fieldId}-names-issues` : ''}`}
          />
          <NameIssues id={`${fieldId}-names-issues`} issues={nameIssues} />
          <p role="status" className="mt-2 text-copy-14 text-secondary empty:hidden">{countedName ? `“${countedName}” will count as a mention.` : null}</p>
        </Field>
        <Fold strong open={property.identityAliases.length > 0} summary="Qualified names (optional)">
          <Field size="wide" label="Longer names that distinguish this Property when a plain name is shared." htmlFor={`${fieldId}-qualified`}>
            <textarea
              id={`${fieldId}-qualified`}
              rows={3}
              value={value.qualified}
              disabled={disabled}
              onChange={event => onChange({ ...value, qualified: event.target.value })}
              aria-describedby={qualifiedIssues.length > 0 ? `${fieldId}-qualified-issues` : undefined}
            />
            <NameIssues id={`${fieldId}-qualified-issues`} issues={qualifiedIssues} />
          </Field>
        </Fold>
      </Fields>
    </fieldset>
  )
}

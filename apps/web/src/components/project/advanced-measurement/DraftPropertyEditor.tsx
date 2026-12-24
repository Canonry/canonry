import { useEffect, useId, useRef, useState } from 'react'
import { measurementTargetNameIssues } from '@canonry/canonry-contracts'

import { Button } from '../../ui/button.js'
import { Fold } from '../../shared/Fold.js'
import { Field, Fields } from '../../shared/SettingRows.js'
import { NameIssues } from './NameIssues.js'
import type { SetupProperty, SetupPropertyInput } from './setup-model.js'
import { ACTION } from './setup-parts.js'

function lines(value: string): string[] {
  return value.split('\n').map(line => line.trim()).filter(Boolean)
}

/**
 * Adds a Property by its page, or edits the names that count for a saved one. It works on the draft's
 * actual matching names, not on a display label inferred from a URL. `onSave` answers with what went wrong, or null.
 */
export function DraftPropertyEditor({ property, brandNames = [], takeFocus = true, onSave, onCancel }: {
  property?: SetupProperty
  /** The project's brand names, which a name is checked against. */
  brandNames?: readonly string[]
  /** Of several forms that open together, one starts with the focus. */
  takeFocus?: boolean
  onSave: (input: SetupPropertyInput) => Promise<string | null>
  onCancel: () => void
}) {
  const fieldId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const returnFocusRef = useRef(false)
  const [name, setName] = useState(property?.name ?? '')
  const [aliases, setAliases] = useState(property?.aliases.join('\n') ?? '')
  const [qualified, setQualified] = useState(property?.identityAliases.join('\n') ?? '')
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState(false)
  const issues = measurementTargetNameIssues({ aliases: lines(aliases), identityAliases: lines(qualified), brandNames })
  const nameIssues = issues.filter(issue => issue.field === 'aliases')
  const qualifiedIssues = issues.filter(issue => issue.field === 'identityAliases')

  useEffect(() => { if (takeFocus) nameRef.current?.focus() }, [takeFocus])
  useEffect(() => {
    if (!saving && returnFocusRef.current) {
      returnFocusRef.current = false
      nameRef.current?.focus()
    }
  }, [saving, name])

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const failure = await onSave({
        name: name.trim(),
        aliases: property ? lines(aliases) : [name.trim()],
        identityAliases: lines(qualified),
        urls: property ? [...property.urls] : [url.trim()],
      })
      setError(failure)
      if (failure === null && !property) {
        setAdded(true)
        setName('')
        setUrl('')
        returnFocusRef.current = true
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      aria-label={property ? `Names for ${property.name}` : 'Add a Property'}
      aria-busy={saving}
      className="max-w-[664px] space-y-6"
      onSubmit={event => { event.preventDefault(); void save() }}
    >
      <Fields one>
        <Field label="Property name" htmlFor={`${fieldId}-name`}>
          <input ref={nameRef} id={`${fieldId}-name`} required value={name} disabled={saving} onChange={event => setName(event.target.value)} />
        </Field>
        {property ? <>
          <Field
            label="Names that count as a mention"
            htmlFor={`${fieldId}-names`}
            help={<span id={`${fieldId}-names-help`}>One name per line. Use names for this specific Property; a shared brand name also matches other Properties.</span>}
          >
            <textarea
              id={`${fieldId}-names`}
              rows={3}
              value={aliases}
              disabled={saving}
              onChange={event => setAliases(event.target.value)}
              aria-describedby={`${fieldId}-names-help${nameIssues.length > 0 ? ` ${fieldId}-names-issues` : ''}`}
            />
            <NameIssues id={`${fieldId}-names-issues`} issues={nameIssues} />
          </Field>
          <Fold strong open={property.identityAliases.length > 0} summary="Qualified names (optional)">
            <Field size="wide" label="Longer names that distinguish this Property when a plain name is shared." htmlFor={`${fieldId}-qualified`}>
              <textarea
                id={`${fieldId}-qualified`}
                rows={3}
                value={qualified}
                disabled={saving}
                onChange={event => setQualified(event.target.value)}
                aria-describedby={qualifiedIssues.length > 0 ? `${fieldId}-qualified-issues` : undefined}
              />
              <NameIssues id={`${fieldId}-qualified-issues`} issues={qualifiedIssues} />
            </Field>
          </Fold>
        </> : (
          <Field
            label="Property page URL"
            htmlFor={`${fieldId}-url`}
            help="The name matches mentions; the page URL matches citations. You can change the names afterwards."
          >
            <input id={`${fieldId}-url`} type="url" pattern="https?://.*" title="Enter a full http or https page URL" required value={url} disabled={saving} onChange={event => setUrl(event.target.value)} placeholder="https://example.com/products/example" />
          </Field>
        )}
      </Fields>
      {error ? <p role="alert" className="text-copy-15 text-negative">{error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={saving || !name.trim()}>{saving ? 'Saving…' : property ? 'Save names' : 'Add Property'}</Button>
        <Button type="button" variant="outline" className={ACTION} disabled={saving} onClick={onCancel}>{added ? 'Done' : 'Cancel'}</Button>
      </div>
    </form>
  )
}

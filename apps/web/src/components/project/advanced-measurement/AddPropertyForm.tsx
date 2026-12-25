import { useId, useLayoutEffect, useRef, useState } from 'react'

import { Button } from '../../ui/button.js'
import { Field, Fields } from '../../shared/SettingRows.js'
import { useUnsavedInput } from './setup-forms.js'
import type { SetupNewProperty } from './setup-model.js'
import { ACTION } from './setup-parts.js'

/** Adds Properties by their page, one after the other. */
export function AddPropertyForm({ onAdd, onClose }: {
  /** Answers with what went wrong, or null. */
  onAdd: (property: SetupNewProperty) => Promise<string | null>
  onClose: () => void
}) {
  const fieldId = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [added, setAdded] = useState(false)

  useUnsavedInput(Boolean(name.trim() || url.trim()))
  // While a Property is added the fields are disabled, and lose the focus. A layout effect gives it back at once, so it
  // cannot take the focus from the button that closed this form.
  useLayoutEffect(() => { if (!saving) nameRef.current?.focus() }, [saving])

  async function add() {
    setSaving(true)
    setError(null)
    try {
      const failure = await onAdd({ name: name.trim(), url: url.trim() })
      setError(failure)
      if (failure !== null) return
      setAdded(true)
      setName('')
      setUrl('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form aria-label="Add a Property" aria-busy={saving} className="max-w-[664px] space-y-6" onSubmit={event => { event.preventDefault(); void add() }}>
      <Fields one>
        <Field label="Property name" htmlFor={`${fieldId}-name`}>
          <input ref={nameRef} id={`${fieldId}-name`} required value={name} disabled={saving} onChange={event => setName(event.target.value)} />
        </Field>
        <Field
          label="Property page URL"
          htmlFor={`${fieldId}-url`}
          help="The name matches mentions; the page URL matches citations. You can change the names afterwards."
        >
          <input id={`${fieldId}-url`} type="url" pattern="https?://.*" title="Enter a full http or https page URL" required value={url} disabled={saving} onChange={event => setUrl(event.target.value)} placeholder="https://example.com/products/example" />
        </Field>
      </Fields>
      {error ? <p role="alert" className="text-copy-15 text-negative">{error}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={saving || !name.trim()}>{saving ? 'Saving…' : 'Add Property'}</Button>
        <Button type="button" variant="outline" className={ACTION} disabled={saving} onClick={onClose}>{added ? 'Done' : 'Cancel'}</Button>
      </div>
    </form>
  )
}

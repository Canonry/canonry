import { useId, useState } from 'react'

import { updateBingSettings } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { Button } from '../ui/button.js'

/** Saves this server's own OAuth client from Bing Webmaster Tools. */
export function BingOAuthConfigForm({ redirectUri, onSaved }: { redirectUri: string | null; onSaved: () => void }) {
  const id = useId()
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    setSaving(true)
    setError('')
    try {
      await updateBingSettings({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the Bing OAuth client.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3">
      <p className="max-w-prose text-copy-14 text-secondary">
        In <a href="https://www.bing.com/webmasters/" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Bing Webmaster Tools</a>, open Settings, API Access, OAuth Client.{' '}
        {redirectUri ? <>Register this redirect address: <code className="break-all text-copy-14-mono text-heading">{redirectUri}</code></> : 'Set publicUrl in config.yaml and restart Canonry first, to get the redirect address.'}
      </p>
      <div>
        <label htmlFor={`${id}-id`} className="block text-label-13 text-secondary">Client ID</label>
        <input id={`${id}-id`} className="setup-input mt-1 h-9 w-full" autoComplete="off" value={clientId} onChange={event => setClientId(event.target.value)} />
      </div>
      <div>
        <label htmlFor={`${id}-secret`} className="block text-label-13 text-secondary">Client secret</label>
        <input id={`${id}-secret`} type="password" className="setup-input mt-1 h-9 w-full" autoComplete="off" value={clientSecret} onChange={event => setClientSecret(event.target.value)} />
      </div>
      {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
      <Button type="button" size="sm" disabled={!clientId.trim() || !clientSecret.trim() || saving} onClick={asyncHandler(save)}>{saving ? 'Saving…' : 'Save OAuth client'}</Button>
    </div>
  )
}

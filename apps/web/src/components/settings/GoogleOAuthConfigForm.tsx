import { useEffect, useState } from 'react'
import { describeError } from '@canonry/canonry-contracts'

import { Field, Fields, Saves } from '../shared/SettingRows.js'
import {
  buildGoogleMarketingRedirectUri,
  buildGoogleRedirectUri,
  resolveLocalGooglePublicUrl,
  updateGoogleAuthConfig,
} from '../../api.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'

export function GoogleOAuthConfigForm({ onSaved, onCancel, onDirtyChange, onBusyChange }: {
  onSaved: () => void
  onCancel?: () => void
  onDirtyChange?: (dirty: boolean) => void
  onBusyChange?: (busy: boolean) => void
}) {
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  useEffect(() => { onDirtyChange?.(Boolean(clientId || clientSecret)) }, [clientId, clientSecret, onDirtyChange])
  const canSave = clientId.trim().length > 0 && clientSecret.trim().length > 0
  const localPublicUrl = typeof window === 'undefined'
    ? undefined
    : resolveLocalGooglePublicUrl(window.location, window.__CANONRY_CONFIG__?.basePath)
  const redirectUri = localPublicUrl ? buildGoogleRedirectUri(localPublicUrl) : undefined
  const marketingRedirectUri = localPublicUrl ? buildGoogleMarketingRedirectUri(localPublicUrl) : undefined

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    onBusyChange?.(true)
    setError(null)
    setSuccess(false)
    try {
      await updateGoogleAuthConfig({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
      })
      setClientId('')
      setClientSecret('')
      setSuccess(true)
      addToast({
        title: 'Google OAuth app updated',
        detail: 'Dashboard Google credentials were saved.',
        tone: 'positive',
        dedupeKey: 'settings:google-oauth',
        dedupeMode: 'replace',
      })
      onSaved()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setSaving(false)
      onBusyChange?.(false)
    }
  }

  return (
    <div className="grid gap-5">
      <Fields>
        <Field
          label="Client ID"
          htmlFor="google-client-id"
          help={<a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Google Cloud {'\u2197'}</a>}
        >
          <input id="google-client-id" type="text" autoComplete="off" disabled={saving} placeholder="Google OAuth client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} />
        </Field>
        <Field label="Client secret" htmlFor="google-client-secret">
          <input id="google-client-secret" type="password" autoComplete="new-password" disabled={saving} placeholder="Google OAuth client secret" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        </Field>
      </Fields>
      {redirectUri && marketingRedirectUri && (
        <div className="text-copy-14">
          <p className="text-copy-15-strong text-primary">Authorized redirect URIs</p>
          <dl className="mt-1 grid gap-2">
            <div>
              <dt className="text-secondary">Search Console, Analytics and Business Profile</dt>
              <dd><code className="block break-all font-mono text-primary">{redirectUri}</code></dd>
            </div>
            <div>
              <dt className="text-secondary">Google Ads and Tag Manager</dt>
              <dd><code className="block break-all font-mono text-primary">{marketingRedirectUri}</code></dd>
            </div>
          </dl>
        </div>
      )}
      <Saves
        primaryLabel={saving ? 'Saving…' : 'Save Google OAuth app'}
        saving={saving}
        disabled={!canSave}
        onSave={asyncHandler(handleSave)}
        onCancel={onCancel}
        status={error ?? (success ? 'Google OAuth credentials updated.' : undefined)}
        statusTone={error ? 'negative' : 'positive'}
      />
    </div>
  )
}

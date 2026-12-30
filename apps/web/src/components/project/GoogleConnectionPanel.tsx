import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { GoogleApps } from '@canonry/canonry-contracts'
import { fetchGaProperties, fetchGaStatus, fetchGoogleConnections, fetchGoogleProperties, fetchSettings, connectGa, saveGoogleProperty, triggerGaSync, triggerGscSync, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'
import { googleSignInApp } from '../../lib/google-sign-in.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { Button } from '../ui/button.js'
import { ToneBadge } from '../shared/ToneBadge.js'

type Source = 'gsc' | 'ga4'
type Property = { id: string; label: string }
const labels: Record<Source, string> = { gsc: 'Google Search Console', ga4: 'Google Analytics 4' }

/** Explicit operator action: consent, choose a property, then request its first sync. */
export function GoogleConnectionPanel({ projectName, sources = ['gsc', 'ga4'], onConnected }: {
  projectName: string
  sources?: readonly Source[]
  onConnected?: () => void
}) {
  const { isAdmin, canWrite } = useAccount()
  const [open, setOpen] = useState(false)
  if (!isAdmin || !canWrite || isEmbed() || isPublicDemo()) return null
  return (
    <div className="space-y-3">
      <p className="text-copy-14 text-secondary">Connect Google to give your agents search and site traffic data. Read-only sign-in needs no Google Cloud project.</p>
      <Button size="sm" variant="outline" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        {open ? 'Hide Google connections' : 'Connect Google'}
      </Button>
      {open && <GoogleConnectionsBody key={projectName} projectName={projectName} sources={sources} onConnected={onConnected} />}
    </div>
  )
}

function GoogleConnectionsBody({ projectName, sources, onConnected }: { projectName: string; sources: readonly Source[]; onConnected?: () => void }) {
  const settings = useQuery({ queryKey: ['google-connection-settings'], queryFn: fetchSettings, retry: false })
  const connections = useQuery({ queryKey: ['google-connection-panel', projectName], queryFn: () => fetchGoogleConnections(projectName), retry: false })
  const ga = useQuery({ queryKey: ['google-connection-ga', projectName], queryFn: () => fetchGaStatus(projectName), enabled: sources.includes('ga4'), retry: false })
  if (settings.isPending || connections.isPending || (sources.includes('ga4') && ga.isPending)) return <p role="status" className="text-copy-14 text-secondary">Checking Google connections…</p>
  if (settings.isError || connections.isError || ga.isError) return <p role="alert" className="text-copy-14 text-negative">Could not load Google connections. <Button variant="outline" size="sm" onClick={() => { void settings.refetch(); void connections.refetch(); if (sources.includes('ga4')) void ga.refetch() }}>Retry</Button></p>
  return (
    <div className="space-y-3 divide-y divide-default">
      {sources.map(source => {
        const grant = connections.data?.find(item => item.connectionType === source)
        const property = source === 'ga4' ? ga.data?.propertyId : grant?.propertyId
        return <GoogleSourceRow key={source} source={source} projectName={projectName} property={property ?? null} granted={Boolean(grant)}
          app={googleSignInApp(settings.data?.google, source)}
          onChanged={async () => { await connections.refetch(); if (source === 'ga4') await ga.refetch() }} onConnected={onConnected} />
      })}
      <p className="pt-3 text-copy-13 text-muted">Built-in sign-in is read-only. Tokens stay on your install after exchange; Google reports never pass through Canonry's sign-in service. <a href="https://canonry.ai/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">Privacy</a>.</p>
    </div>
  )
}

function GoogleSourceRow({ source, projectName, property, granted, app, onChanged, onConnected }: {
  source: Source; projectName: string; property: string | null; granted: boolean
  app: ReturnType<typeof googleSignInApp>; onChanged: () => Promise<void>; onConnected?: () => void
}) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [properties, setProperties] = useState<Property[] | null>(null)
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  async function authorize() {
    setBusy(true); setError(''); setNotice('')
    setProperties(null); setSelected('')
    try {
      const mode = await startGoogleOAuthPopup(projectName, source, completed => {
        setBusy(false)
        setNotice(completed ? 'Google authorized. Choose your property.' : 'Sign-in closed. Check your Google connection.')
        void onChanged()
      })
      if (mode === 'popup') setNotice('Finish Google consent in the popup.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start Google sign-in.'); setBusy(false) }
  }
  async function listProperties() {
    setBusy(true); setError(''); setSelected('')
    try {
      const rows = source === 'gsc'
        ? (await fetchGoogleProperties(projectName)).sites.map(site => ({ id: site.siteUrl, label: site.siteUrl }))
        : (await fetchGaProperties(projectName)).properties.map(item => ({ id: item.propertyId, label: item.accountName + ' · ' + item.displayName + ' (' + item.propertyId + ')' }))
      setProperties(rows)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not list properties.') }
    finally { setBusy(false) }
  }
  async function sync(select: boolean) {
    setBusy(true); setError(''); setNotice('')
    try {
      if (select && selected) {
        if (source === 'gsc') await saveGoogleProperty(projectName, 'gsc', selected)
        else await connectGa(projectName, { propertyId: selected })
        await onChanged()
      }
      if (source === 'gsc') await triggerGscSync(projectName)
      else await triggerGaSync(projectName)
      setNotice('Sync requested. Reports will update when it finishes.')
      await invalidateProjectQueryDomain(queryClient, 'google')
      await onChanged()
      onConnected?.()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not connect or sync.') }
    finally { setBusy(false) }
  }
  return (
    <section className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-heading-14 text-heading">{labels[source]}</h4>
        <ToneBadge tone={property ? 'positive' : 'neutral'}>{property ? 'Connected' : granted ? 'Choose property' : 'Not connected'}</ToneBadge>
      </div>
      {property ? <>
        <p className="text-copy-13 text-secondary">Property: {property}</p>
        <Button variant="outline" size="sm" disabled={busy} onClick={asyncHandler(() => sync(false))}>Sync now</Button>
      </> : <>
        {granted ? <Button size="sm" variant="outline" disabled={busy} onClick={asyncHandler(listProperties)}>List properties</Button> : app ? (
          <Button size="sm" disabled={busy} onClick={asyncHandler(authorize)}>{app === GoogleApps.canonry ? 'Sign in with Google' : 'Connect Google'}</Button>
        ) : <p className="text-copy-14 text-secondary">Configure your Google OAuth app in <Link to="/settings" className="text-link hover:underline">Settings</Link>.</p>}
        {properties && (properties.length ? <>
          <label className="block text-label-14 text-heading">{labels[source]} property
            <select className="setup-input mt-1 w-full" value={selected} onChange={event => setSelected(event.target.value)} disabled={busy}>
              <option value="">Choose a property</option>
              {properties.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={!selected || busy} onClick={asyncHandler(() => sync(true))}>Connect & sync</Button>
        </> : <p className="text-copy-14 text-secondary">No properties found. Verify property access in Google.</p>)}
        {granted && app && <Button size="sm" variant="ghost" disabled={busy} onClick={asyncHandler(authorize)}>Reconnect Google</Button>}
      </>}
      {notice && <p role="status" className="text-copy-13 text-secondary">{notice}</p>}
      {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
    </section>
  )
}

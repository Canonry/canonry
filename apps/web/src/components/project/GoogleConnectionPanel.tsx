import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { GoogleApps, RunStatuses, formatRunErrorOneLine, isSitemapOwnedByProperty, type GoogleApp } from '@canonry/canonry-contracts'

import { connectGa, fetchGaProperties, fetchGoogleProperties, getPublicBase, isEmbed, isPublicDemo, saveGoogleProperty, shouldShowDashboardLocalAgentSetup, triggerGaSync, triggerGscSync } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { GOOGLE_SYNC_KINDS, latestGoogleSyncOptions, useGoogleSources, useLatestGoogleSync, type GoogleSource, type GoogleSourceState } from '../../hooks/use-google-sources.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'
import { googleAgentPrompt } from '../../lib/google-agent-prompt.js'
import { googleSignInApp } from '../../lib/google-sign-in.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { invalidateQueriesForRunKind } from '../../queries/run-invalidations.js'
import { GoogleOAuthConfigForm } from '../settings/GoogleOAuthConfigForm.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { GoogleMark } from '../shared/GoogleMark.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import { Ga4ServiceAccountForm } from './Ga4ServiceAccountForm.js'

export const GOOGLE_SOURCES: readonly GoogleSource[] = ['gsc', 'ga4']
export const ANALYTICS_ONLY: readonly GoogleSource[] = ['ga4']

const SOURCE_COPY = {
  gsc: { name: 'Search Console', purpose: 'Searches, clicks and indexed pages.', property: 'Search Console property', report: '/projects/$projectName/search-console' },
  ga4: { name: 'Google Analytics', purpose: 'Visits from AI answers and search.', property: 'Google Analytics property', report: '/projects/$projectName/activity' },
} as const satisfies Record<GoogleSource, { name: string; purpose: string; property: string; report: string }>

interface PropertyChoice { id: string; label: string; matches: boolean }

/** Only an administrator connects Google, and never from an embed or the public demo. */
export function useCanConnectGoogle(): boolean {
  const { isAdmin, canWrite } = useAccount()
  return isAdmin && canWrite && !isEmbed() && !isPublicDemo()
}

function searchPropertyCoversSite(siteUrl: string, domain: string): boolean {
  return [domain, `www.${domain}`].some(host => isSitemapOwnedByProperty(`https://${host}/sitemap.xml`, siteUrl, domain))
}

async function readProperties(source: GoogleSource, projectName: string, domain: string | undefined): Promise<PropertyChoice[]> {
  if (source === 'gsc') {
    const { sites } = await fetchGoogleProperties(projectName)
    return sites.map(({ siteUrl }) => ({
      id: siteUrl,
      label: siteUrl.replace(/^sc-domain:/, ''),
      matches: domain !== undefined && searchPropertyCoversSite(siteUrl, domain),
    }))
  }
  const { properties } = await fetchGaProperties(projectName)
  return properties.map(({ propertyId, displayName, accountName }) => ({
    id: propertyId,
    label: `${displayName} · ${accountName} (${propertyId})`,
    matches: domain !== undefined && displayName.toLowerCase().includes(domain),
  }))
}

/**
 * One place to connect a project's Google data: sign in, choose the property, sync.
 * Your own Google Cloud project, or an agent that does it, sits below, closed until someone asks for it.
 */
export function GoogleConnectionPanel({ projectName, domain, sources = GOOGLE_SOURCES, ownAppForm = true, onConnected }: {
  projectName: string
  /** The project's website, to suggest the property that covers it. */
  domain?: string
  sources?: readonly GoogleSource[]
  /** False where the page has its own row for your own Google app (Settings). */
  ownAppForm?: boolean
  onConnected?: () => void
}) {
  const allowed = useCanConnectGoogle()
  const google = useGoogleSources(projectName, sources, allowed)
  if (!allowed) return null
  if (google.loading) return <p role="status" className="text-copy-14 text-secondary">Checking Google connections…</p>
  if (google.failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3">
        <p className="text-copy-14 text-negative">Could not load Google connections.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => { void google.refresh() }}>Retry</Button>
      </div>
    )
  }
  const oneClick = sources.some(source => googleSignInApp(google.settings, source) === GoogleApps.canonry)
  const unavailable = sources.every(source => googleSignInApp(google.settings, source) === null)
  const toConnect = google.sources.filter(state => state.property === null).map(state => state.source)
  return (
    <div>
      <ul className="divide-y divide-default">
        {google.sources.map(state => (
          <GoogleSourceRow
            key={state.source}
            state={state}
            projectName={projectName}
            domain={domain}
            app={googleSignInApp(google.settings, state.source)}
            refresh={google.refresh}
            onConnected={onConnected}
          />
        ))}
      </ul>
      {oneClick && !google.connected && (
        <p className="mt-2 max-w-prose text-copy-13 text-secondary">
          Read-only access. Sign-in goes through connect.canonry.ai.{' '}
          <a href="https://canonry.ai/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">Privacy</a>
        </p>
      )}
      {unavailable && (
        <p className="mt-2 max-w-prose text-copy-14 text-secondary">
          {google.settings?.builtInSources?.length
            ? 'One-click sign-in works at an https address, or at localhost on the computer that runs Canonry. Open Canonry there, or use your own Google Cloud project.'
            : 'One-click sign-in is turned off on this server. Use your own Google Cloud project.'}
        </p>
      )}
      <SetUpYourself
        projectName={projectName}
        ownApp={ownAppForm ? { saved: google.settings?.configured === true } : null}
        serviceAccount={google.sources.some(state => state.source === 'ga4' && state.property === null)}
        prompt={toConnect.length === 0 ? null : googleAgentPrompt({
          projectName,
          domain,
          sources: toConnect,
          instanceUrl: `${window.location.origin}${getPublicBase()}`.replace(/\/$/, ''),
          commandLine: shouldShowDashboardLocalAgentSetup(),
        })}
        startOpen={unavailable}
        onSaved={() => { void google.refresh() }}
        onConnected={async () => { await google.refresh(); onConnected?.() }}
      />
    </div>
  )
}

function GoogleSourceRow({ state, projectName, domain, app, refresh, onConnected }: {
  state: GoogleSourceState
  projectName: string
  domain: string | undefined
  app: GoogleApp | null
  refresh: () => Promise<GoogleSourceState[]>
  onConnected?: () => void
}) {
  const { source, signedIn, property } = state
  const copy = SOURCE_COPY[source]
  const queryClient = useQueryClient()
  const selectId = useId()
  const [busy, setBusy] = useState<'signing-in' | 'listing' | 'syncing' | null>(null)
  const [choices, setChoices] = useState<PropertyChoice[] | null>(null)
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const { latest, running } = useLatestGoogleSync(projectName, source, property !== null)
  const syncing = busy === 'syncing' || running
  const wasRunning = useRef(false)

  // The run, not the request that queued it, says when the sync ended.
  useEffect(() => {
    if (wasRunning.current && !running) {
      if (latest?.status === RunStatuses.completed) setNotice('Sync finished.')
      if (latest?.status === RunStatuses.partial) setNotice('Sync finished, but some data is missing.')
      invalidateQueriesForRunKind(queryClient, GOOGLE_SYNC_KINDS[source], projectName)
    }
    wasRunning.current = running
  }, [running, latest?.status, queryClient, source, projectName])

  async function attempt(step: NonNullable<typeof busy>, fallback: string, work: () => Promise<void>) {
    setBusy(step)
    setError('')
    setNotice('')
    try { await work() } catch (cause) { setError(cause instanceof Error ? cause.message : fallback) } finally { setBusy(null) }
  }

  const listProperties = () => attempt('listing', 'Could not read your properties.', async () => {
    const next = await readProperties(source, projectName, domain)
    setChoices(next)
    setSelected((next.find(choice => choice.matches) ?? (next.length === 1 ? next[0] : undefined))?.id ?? '')
  })

  async function finishSignIn(completed: boolean) {
    setBusy(null)
    setNotice('')
    const latest = (await refresh()).find(item => item.source === source)
    // Closing the window can hide a sign-in that did finish, so the saved state decides.
    if (latest?.property) { onConnected?.(); return }
    if (latest?.signedIn && (completed || !signedIn)) { await listProperties(); return }
    if (!completed) setNotice('The Google window closed before the sign-in finished.')
  }

  async function signIn() {
    setBusy('signing-in')
    setError('')
    setNotice('')
    setChoices(null)
    try {
      await startGoogleOAuthPopup(projectName, source, completed => { void finishSignIn(completed) })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start the Google sign-in.')
      setBusy(null)
    }
  }

  const connectAndSync = (choice: string | null) => attempt('syncing', 'Could not connect or sync.', async () => {
    if (choice !== null) {
      await (source === 'gsc' ? saveGoogleProperty(projectName, 'gsc', choice) : connectGa(projectName, { propertyId: choice }))
      await refresh()
    }
    const { queryKey } = latestGoogleSyncOptions(projectName, source)
    if (source === 'gsc') {
      // Search Console answers with a queued run, Analytics once its sync is done.
      const run = await triggerGscSync(projectName)
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, [run])
    } else {
      try {
        await triggerGaSync(projectName)
        setNotice('Sync finished.')
      } finally {
        await queryClient.invalidateQueries({ queryKey })
      }
    }
    await invalidateProjectQueryDomain(queryClient, source === 'gsc' ? 'google' : 'ga')
    onConnected?.()
  })

  let action: ReactNode = null
  if (property !== null) {
    action = (
      <>
        <ToneBadge tone="positive">Connected</ToneBadge>
        <Button type="button" variant="outline" size="sm" disabled={busy !== null || syncing} onClick={asyncHandler(() => connectAndSync(null))}>{syncing ? 'Syncing…' : 'Sync now'}</Button>
      </>
    )
  } else if (signedIn && !choices) {
    action = <Button type="button" variant="secondary" size="sm" disabled={busy !== null} onClick={asyncHandler(listProperties)}>{busy === 'listing' ? 'Reading properties…' : 'Choose property'}</Button>
  } else if (!signedIn && app) {
    const label = busy === 'signing-in' ? 'Waiting for Google…' : 'Sign in with Google'
    action = (
      <Button type="button" variant="secondary" aria-label={`${label} for ${copy.name}`} disabled={busy !== null} onClick={asyncHandler(signIn)}>
        <GoogleMark />
        {label}
      </Button>
    )
  }

  return (
    <li className="py-4 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 grow basis-52">
          <p className="text-label-14-strong text-heading">{copy.name}</p>
          {property === null
            ? <p className="mt-0.5 text-copy-14 text-secondary">{copy.purpose}</p>
            : (
              <p className="mt-0.5 break-words text-copy-14 text-secondary">
                {source === 'gsc' ? property.replace(/^sc-domain:/, '') : `Property ${property}`}
                {' · '}
                <Link to={copy.report} params={{ projectName }} className="text-link hover:underline">Open report</Link>
              </p>
            )}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>button]:flex-1">{action}</div>}
      </div>
      {property === null && choices && (
        choices.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="min-w-0 grow basis-64">
              <label htmlFor={selectId} className="block text-label-13 text-secondary">{copy.property}</label>
              <select id={selectId} className="setup-input mt-1 h-9 w-full py-0" value={selected} disabled={busy !== null} onChange={event => setSelected(event.target.value)}>
                <option value="">Choose a property</option>
                {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
              </select>
            </div>
            <Button type="button" className="max-sm:w-full" disabled={selected === '' || busy !== null} onClick={asyncHandler(() => connectAndSync(selected))}>
              {busy === 'syncing' ? 'Connecting…' : 'Connect and sync'}
            </Button>
          </div>
        ) : <p className="mt-3 text-copy-14 text-secondary">This Google account has no {copy.name} properties.</p>
      )}
      {property === null && signedIn && app && (
        <Button type="button" variant="ghost" size="sm" className="-ml-3 mt-2" disabled={busy !== null} onClick={asyncHandler(signIn)}>{busy === 'signing-in' ? 'Waiting for Google…' : 'Use another Google account'}</Button>
      )}
      {property !== null && syncing
        ? <p role="status" className="mt-2 text-copy-13 text-secondary">The report fills in when the sync finishes.</p>
        : notice && <p role="status" className="mt-2 text-copy-13 text-secondary">{notice}</p>}
      {!error && !syncing && latest?.status === RunStatuses.failed && (
        <p role="alert" className="mt-2 text-copy-14 text-negative">The last sync failed{latest.error ? `: ${formatRunErrorOneLine(latest.error)}` : '.'}</p>
      )}
      {error && <p role="alert" className="mt-2 text-copy-14 text-negative">{error}</p>}
    </li>
  )
}

/** The ways in for people who keep Google access in their own Google Cloud project, or have an AI agent connect it. */
function SetUpYourself({ projectName, ownApp, serviceAccount, prompt, startOpen, onSaved, onConnected }: {
  projectName: string
  ownApp: { saved: boolean } | null
  serviceAccount: boolean
  /** What to paste into an AI agent. Null once every source is connected. */
  prompt: string | null
  startOpen: boolean
  onSaved: () => void
  onConnected: () => Promise<void>
}) {
  const [form, setForm] = useState<'own-app' | 'service-account' | null>(null)
  const toggle = (next: NonNullable<typeof form>) => setForm(current => current === next ? null : next)
  const ownProject = ownApp !== null || serviceAccount
  if (!ownProject && prompt === null) return null
  return (
    <details className="group mt-3" open={startOpen || undefined}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 text-label-14 text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        {!ownProject ? 'Use your AI agent' : prompt === null ? 'Use your own Google Cloud project' : 'Use your AI agent or your own Google Cloud project'}
      </summary>
      <ul className="mt-2 divide-y divide-default border-t border-default">
        {prompt !== null && (
          <li className="py-3">
            <CopyPrompt title="Your AI agent" detail="Paste this into Claude Code, Codex or another agent." prompt={prompt} />
          </li>
        )}
        {ownApp && (
          <ManualOption
            title="Your own Google app"
            detail="Also submits sitemaps, requests indexing, and connects Business Profile, Google Ads and Tag Manager."
            action={ownApp.saved ? 'Update app' : 'Add your app'}
            badge={ownApp.saved ? <ToneBadge tone="neutral">Configured</ToneBadge> : null}
            open={form === 'own-app'}
            onToggle={() => toggle('own-app')}
          >
            <GoogleOAuthConfigForm onSaved={() => { setForm(null); onSaved() }} />
          </ManualOption>
        )}
        {serviceAccount && (
          <ManualOption
            title="Analytics service account"
            detail="Reads Google Analytics with a key file from your Google Cloud project."
            action="Add key file"
            open={form === 'service-account'}
            onToggle={() => toggle('service-account')}
          >
            <Ga4ServiceAccountForm projectName={projectName} onConnected={() => { setForm(null); void onConnected() }} />
          </ManualOption>
        )}
      </ul>
    </details>
  )
}

function ManualOption({ title, detail, action, badge, open, onToggle, children }: {
  title: string; detail: string; action: string; badge?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode
}) {
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-52">
          <p className="text-label-14 text-heading">{title}</p>
          <p className="mt-0.5 max-w-prose text-copy-14 text-secondary">{detail}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {badge}
          <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={onToggle}>{open ? 'Cancel' : action}</Button>
        </div>
      </div>
      {open && <div className="mt-3">{children}</div>}
    </li>
  )
}

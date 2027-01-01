import { useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { getApiV1ProjectsByNameGoogleConnectionsByTypeSignInsOptions } from '@canonry/canonry-api-client/react-query'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { GoogleApps, RunStatuses, formatRunErrorOneLine, isGscPlatformProperty, isSitemapOwnedByProperty, type GoogleApp, type GoogleReusableSignIn } from '@canonry/canonry-contracts'

import { connectGa, fetchGaProperties, fetchGoogleProperties, getPublicBase, heyClient, isEmbed, isPublicDemo, reuseGoogleSignIn, saveGoogleProperty, shouldShowDashboardLocalAgentSetup, triggerGaSync, triggerGscSync } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { GOOGLE_SYNC_KINDS, latestGoogleSyncOptions, useGoogleSources, type GoogleSource, type GoogleSourceState } from '../../hooks/use-google-sources.js'
import { useLatestSync } from '../../hooks/use-latest-sync.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'
import { googleAgentPrompt } from '../../lib/google-agent-prompt.js'
import { googleSignInApp } from '../../lib/google-sign-in.js'
import { trackRun } from '../../lib/run-tracker-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { invalidateQueriesForRunKind } from '../../queries/run-invalidations.js'
import { GoogleOAuthConfigForm } from '../settings/GoogleOAuthConfigForm.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { GoogleMark } from '../shared/GoogleMark.js'
import { Field } from '../shared/SettingRows.js'
import { ManualOption, SetUpYourselfList } from '../shared/SetUpYourself.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import { Ga4ServiceAccountForm } from './Ga4ServiceAccountForm.js'

export const GOOGLE_SOURCES: readonly GoogleSource[] = ['gsc', 'ga4']
export const SEARCH_CONSOLE_ONLY: readonly GoogleSource[] = ['gsc']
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
    // A YouTube channel or another social account can never be the project's website.
    return sites.filter(({ siteUrl }) => !isGscPlatformProperty(siteUrl)).map(({ siteUrl }) => ({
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
export function GoogleConnectionPanel({ projectName, domain, sources = GOOGLE_SOURCES, ownAppForm = true, agentPrompt = true, onConnected }: {
  projectName: string
  /** The project's website, to suggest the property that covers it. */
  domain?: string
  sources?: readonly GoogleSource[]
  /** False where the page has its own row for your own Google app (Settings). */
  ownAppForm?: boolean
  /** False where the setting around it already has a prompt for the person's agent. */
  agentPrompt?: boolean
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
        <Button type="button" variant="outline" size="lg" onClick={() => { void google.refresh() }}>Retry</Button>
      </div>
    )
  }
  const oneClick = sources.some(source => googleSignInApp(google.settings, source) === GoogleApps.canonry)
  const unavailable = sources.every(source => googleSignInApp(google.settings, source) === null)
  const toConnect = google.sources.filter(state => state.property === null).map(state => state.source)
  const analytics = google.sources.find(state => state.source === 'ga4')
  return (
    <div>
      <ul className="divide-y divide-(--line-row)">
        {google.sources.map(state => (
          <GoogleSourceRow
            key={state.source}
            state={state}
            projectName={projectName}
            domain={domain}
            named={sources.length > 1}
            app={googleSignInApp(google.settings, state.source)}
            refresh={google.refresh}
            onConnected={onConnected}
          />
        ))}
      </ul>
      {oneClick && !google.connected && (
        <p className="mt-3 text-copy-14 text-secondary">
          Read-only access. Sign-in goes through connect.canonry.ai.{' '}
          <a href="https://canonry.ai/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">Privacy</a>
        </p>
      )}
      {unavailable && (
        <p className="mt-3 max-w-[640px] text-copy-14 text-secondary">
          {google.settings?.builtInSources?.length
            ? 'One-click sign-in works at an https address, or at localhost on the computer that runs Canonry. Open Canonry there, or use your own Google Cloud project.'
            : 'One-click sign-in is turned off on this server. Use your own Google Cloud project.'}
        </p>
      )}
      <SetUpYourself
        projectName={projectName}
        ownApp={ownAppForm ? { saved: google.settings?.configured === true } : null}
        serviceAccount={analytics?.property === null ? { revision: analytics.revision } : null}
        prompt={!agentPrompt || toConnect.length === 0 ? null : googleAgentPrompt({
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

function GoogleSourceRow({ state, projectName, domain, named, app, refresh, onConnected }: {
  state: GoogleSourceState
  projectName: string
  domain: string | undefined
  /** False where this is the only source, so the page or the setting around it already names it. */
  named: boolean
  app: GoogleApp | null
  refresh: () => Promise<GoogleSourceState[]>
  onConnected?: () => void
}) {
  const { source, signedIn, property, revision } = state
  const copy = SOURCE_COPY[source]
  const queryClient = useQueryClient()
  const selectId = useId()
  const [busy, setBusy] = useState<'signing-in' | 'reusing' | 'listing' | 'syncing' | null>(null)
  const [choices, setChoices] = useState<PropertyChoice[] | null>(null)
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const reusable = useQuery({
    ...getApiV1ProjectsByNameGoogleConnectionsByTypeSignInsOptions({ client: heyClient, path: { name: projectName, type: source } }),
    enabled: property === null,
    // Other projects connect and disconnect, so a saved answer is soon wrong.
    staleTime: 0,
  })
  const signIns = reusable.data?.signIns ?? []
  // Once this website signs in, its own account leaves the list.
  const refreshSource = async () => (await Promise.all([refresh(), reusable.refetch()]))[0]
  const { latest, running } = useLatestSync(projectName, GOOGLE_SYNC_KINDS[source], property !== null, setNotice)
  const syncing = busy === 'syncing' || running

  async function attempt(step: NonNullable<typeof busy>, fallback: string, work: () => Promise<void>) {
    setBusy(step)
    setError('')
    setNotice('')
    try { await work() } catch (cause) { setError(cause instanceof Error ? cause.message : fallback) } finally { setBusy(null) }
  }

  async function reuseAccount(fromProject: string) {
    setChoices(null)
    let connected = false
    await attempt('reusing', 'Could not use that Google account.', async () => {
      // After a refusal, the account may be gone, so the list is read again too.
      try { await reuseGoogleSignIn(projectName, source, fromProject) } finally { await refreshSource() }
      connected = true
    })
    if (connected) await listProperties()
  }

  const listProperties = () => attempt('listing', 'Could not read your properties.', async () => {
    const next = await readProperties(source, projectName, domain)
    setChoices(next)
    setSelected((next.find(choice => choice.matches) ?? (next.length === 1 ? next[0] : undefined))?.id ?? '')
  })

  async function finishSignIn(completed: boolean) {
    setBusy(null)
    setNotice('')
    const latest = (await refreshSource()).find(item => item.source === source)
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
      // After a refusal, someone else may have connected a property, so the saved state is read again too.
      try {
        await (source === 'gsc' ? saveGoogleProperty(projectName, 'gsc', choice) : connectGa(projectName, { propertyId: choice, expectedRevision: revision }))
      } finally { await refresh() }
    }
    const { queryKey } = latestGoogleSyncOptions(projectName, source)
    if (source === 'gsc') {
      // Search Console answers with a queued run, Analytics once its sync is done.
      const run = await triggerGscSync(projectName)
      // Followed to its end wherever the person goes next.
      trackRun({ id: run.id, projectId: run.projectId, kind: run.kind, projectLabel: projectName, sourceAction: 'gsc-sync' })
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, [run])
    } else {
      try {
        await triggerGaSync(projectName)
        setNotice('Sync finished.')
      } finally {
        invalidateQueriesForRunKind(queryClient, GOOGLE_SYNC_KINDS.ga4, projectName)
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
        <Button type="button" variant="outline" size="lg" disabled={busy !== null || syncing} onClick={asyncHandler(() => connectAndSync(null))}>{syncing ? 'Syncing…' : 'Sync now'}</Button>
      </>
    )
  } else if (signedIn && !choices) {
    action = <Button type="button" variant="secondary" size="lg" disabled={busy !== null} onClick={asyncHandler(listProperties)}>{busy === 'listing' ? 'Reading properties…' : 'Choose property'}</Button>
  } else if (!signedIn && app) {
    const label = busy === 'signing-in' ? 'Waiting for Google…' : 'Sign in with Google'
    action = (
      <Button type="button" variant="secondary" size="lg" aria-label={`${label} for ${copy.name}`} disabled={busy !== null} onClick={asyncHandler(signIn)}>
        <GoogleMark />
        {label}
      </Button>
    )
  }

  return (
    <li className="py-4 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0 grow basis-52">
          {named && <p className="text-copy-15-strong text-primary">{copy.name}</p>}
          {property === null
            ? <p className="text-copy-14 text-secondary">{copy.purpose}</p>
            : (
              <p className="break-words text-copy-14 text-secondary">
                {source === 'gsc' ? property.replace(/^sc-domain:/, '') : `Property ${property}`}
                {' · '}
                <Link to={copy.report} params={{ projectName }} className="text-link hover:underline">Open report</Link>
              </p>
            )}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-3 max-sm:w-full max-sm:[&>button]:flex-1">{action}</div>}
      </div>
      {property === null && choices && (
        choices.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <Field label={copy.property} htmlFor={selectId} className="w-auto min-w-0 grow basis-64">
              <select id={selectId} value={selected} disabled={busy !== null} onChange={event => setSelected(event.target.value)}>
                <option value="">Choose a property</option>
                {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
              </select>
            </Field>
            <Button type="button" size="lg" className="max-sm:w-full" disabled={selected === '' || busy !== null} onClick={asyncHandler(() => connectAndSync(selected))}>
              {busy === 'syncing' ? 'Connecting…' : 'Connect and sync'}
            </Button>
          </div>
        ) : <p className="mt-4 text-copy-14 text-secondary">This Google account has no {copy.name} properties.</p>
      )}
      {property === null && signedIn && app && (
        <Button type="button" variant="ghost" size="lg" className="-ml-4 mt-2" disabled={busy !== null} onClick={asyncHandler(signIn)}>{busy === 'signing-in' ? 'Waiting for Google…' : 'Use another Google account'}</Button>
      )}
      {property === null && signIns.length > 0 && (
        <ReuseGoogleAccount
          signIns={signIns}
          source={copy.name}
          busy={busy === 'reusing'}
          disabled={busy !== null}
          onUse={asyncHandler(reuseAccount)}
        />
      )}
      {property !== null && syncing
        ? <p role="status" className="mt-2 text-copy-14 text-secondary">The report fills in when the sync finishes.</p>
        : notice && <p role="status" className="mt-2 text-copy-14 text-secondary">{notice}</p>}
      {!error && !syncing && latest?.status === RunStatuses.failed && (
        <p role="alert" className="mt-2 text-copy-14 text-negative">The last sync failed{latest.error ? `: ${formatRunErrorOneLine(latest.error)}` : '.'}</p>
      )}
      {error && <p role="alert" className="mt-2 text-copy-14 text-negative">{error}</p>}
    </li>
  )
}

/** Uses the Google account of another website, so this one needs no new sign-in. Canonry stores no email address, so the websites name it. */
function ReuseGoogleAccount({ signIns, source, busy, disabled, onUse }: {
  signIns: readonly GoogleReusableSignIn[]
  source: string
  busy: boolean
  disabled: boolean
  onUse: (fromProject: string) => void
}) {
  const selectId = useId()
  const [chosen, setChosen] = useState('')
  const selected = signIns.find(signIn => signIn.project === chosen) ?? signIns[0]
  if (!selected) return null
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      {signIns.length === 1
        ? <p className="min-w-0 break-words text-copy-14 text-secondary">Already connected: {websitesLabel(selected.websites)}</p>
        : (
          <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:w-full">
            <label htmlFor={selectId} className="text-copy-14 text-secondary">Already connected</label>
            <select id={selectId} className="h-10 min-w-0 rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you) disabled:opacity-50 max-sm:w-full" value={selected.project} disabled={disabled} onChange={event => setChosen(event.target.value)}>
              {signIns.map(signIn => <option key={signIn.project} value={signIn.project}>{websitesLabel(signIn.websites)}</option>)}
            </select>
          </div>
        )}
      <Button type="button" variant="outline" size="lg" className="max-sm:w-full sm:ml-auto" aria-label={`Use the same Google account for ${source}`} disabled={disabled} onClick={() => onUse(selected.project)}>
        {busy ? 'Connecting…' : 'Use the same Google account'}
      </Button>
    </div>
  )
}

function websitesLabel(websites: readonly string[]): string {
  return websites.length > 2 ? `${websites[0]} and ${websites.length - 1} other websites` : websites.join(' and ')
}

/** The ways in for people who keep Google access in their own Google Cloud project, or have an AI agent connect it. */
function SetUpYourself({ projectName, ownApp, serviceAccount, prompt, startOpen, onSaved, onConnected }: {
  projectName: string
  ownApp: { saved: boolean } | null
  /** The Analytics connection that a key file would replace. Null where Analytics is connected or not offered. */
  serviceAccount: { revision: string | undefined } | null
  /** What to paste into an AI agent. Null once every source is connected. */
  prompt: string | null
  startOpen: boolean
  onSaved: () => void
  onConnected: () => Promise<void>
}) {
  const [form, setForm] = useState<'own-app' | 'service-account' | null>(null)
  const toggle = (next: NonNullable<typeof form>) => setForm(current => current === next ? null : next)
  const ownProject = ownApp !== null || serviceAccount !== null
  if (!ownProject && prompt === null) return null
  return (
    <SetUpYourselfList
      startOpen={startOpen}
      summary={!ownProject ? 'Use your AI agent' : prompt === null ? 'Use your own Google Cloud project' : 'Use your AI agent or your own Google Cloud project'}
    >
      {prompt !== null && (
        <li className="py-4">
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
          <Ga4ServiceAccountForm projectName={projectName} expectedRevision={serviceAccount.revision} onConnected={() => { setForm(null); void onConnected() }} />
        </ManualOption>
      )}
    </SetUpYourselfList>
  )
}

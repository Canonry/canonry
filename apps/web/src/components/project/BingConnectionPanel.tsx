import { useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { BingAuthMethods, BingOneClickStates, RunKinds, RunStatuses, bingProjectSiteUrl, formatRunErrorOneLine } from '@canonry/canonry-contracts'

import { bingConnect, bingSetSite, fetchBingSites, getPublicBase, shouldShowDashboardLocalAgentSetup, triggerBingSync, type ApiBingSite } from '../../api.js'
import { useBingConnection } from '../../hooks/use-bing-connection.js'
import { latestSyncOptions, useLatestSync } from '../../hooks/use-latest-sync.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { bingAgentPrompt } from '../../lib/bing-agent-prompt.js'
import { startBingOAuthPopup } from '../../lib/bing-oauth-popup.js'
import { trackRun } from '../../lib/run-tracker-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { BingOAuthConfigForm } from '../settings/BingOAuthConfigForm.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { Field } from '../shared/SettingRows.js'
import { ManualOption, SetUpYourselfList } from '../shared/SetUpYourself.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import { useCanConnectGoogle } from './GoogleConnectionPanel.js'

/**
 * One place to connect a project's Bing data: sign in, then the first sync starts
 * by itself, or once a site is chosen when Canonry cannot tell which one it is.
 * An API key, your own OAuth client or an agent that does it sits below.
 */
export function BingConnectionPanel({ projectName, domain, agentPrompt = true, onConnected }: {
  projectName: string
  /** The project's website, to suggest the site that covers it. */
  domain?: string
  /** False where the setting around it already has a prompt for the person's agent. */
  agentPrompt?: boolean
  onConnected?: () => void
}) {
  const allowed = useCanConnectGoogle()
  const bing = useBingConnection(projectName, allowed)
  const queryClient = useQueryClient()
  const selectId = useId()
  const [busy, setBusy] = useState<'signing-in' | 'listing' | 'connecting' | 'syncing' | null>(null)
  const [sites, setSites] = useState<ApiBingSite[] | null>(null)
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const { siteUrl, signedIn } = bing
  const { latest, running } = useLatestSync(projectName, RunKinds['bing-sync'], siteUrl !== null, setNotice)
  const syncing = busy === 'syncing' || running

  if (!allowed) return null
  if (bing.loading) return <p role="status" className="text-copy-14 text-secondary">Checking the Bing connection…</p>
  if (bing.failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3">
        <p className="text-copy-14 text-negative">Could not load the Bing connection.</p>
        <Button type="button" variant="outline" size="lg" onClick={() => { void bing.refresh() }}>Retry</Button>
      </div>
    )
  }

  const ownClient = bing.oauth?.configured === true
  const oneClick = !ownClient && bing.oauth?.oneClick === BingOneClickStates.ready
  const canSignIn = ownClient || oneClick

  /** Whether the work succeeded. A failure is shown here. */
  async function attempt(step: NonNullable<typeof busy>, fallback: string, work: () => Promise<void>): Promise<boolean> {
    setBusy(step)
    setError('')
    setNotice('')
    try {
      await work()
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback)
      return false
    } finally { setBusy(null) }
  }

  function showSites(all: ApiBingSite[]) {
    const verified = all.filter(site => site.verified)
    const own = domain ? bingProjectSiteUrl(domain) : null
    setSites(verified)
    setSelected((verified.find(site => own !== null && bingProjectSiteUrl(site.url) === own) ?? (verified.length === 1 ? verified[0] : undefined))?.url ?? '')
  }

  const listSites = () => attempt('listing', 'Could not read your Bing sites.', async () => { showSites((await fetchBingSites(projectName)).sites) })

  const sync = () => attempt('syncing', 'Could not start the sync.', async () => {
    const run = await triggerBingSync(projectName)
    // Followed to its end wherever the person goes next.
    trackRun({ id: run.id, projectId: run.projectId, kind: RunKinds['bing-sync'], projectLabel: projectName, sourceAction: 'bing-sync' })
    const { queryKey } = latestSyncOptions(projectName, RunKinds['bing-sync'])
    await queryClient.cancelQueries({ queryKey })
    queryClient.setQueryData(queryKey, [run])
    await invalidateProjectQueryDomain(queryClient, 'bing')
    onConnected?.()
  })

  /** Reads what was saved, then starts the first sync or asks for the site. */
  async function continueConnected(knownSites?: ApiBingSite[]) {
    const status = await bing.refresh()
    if (status?.siteUrl) await sync()
    else if (status?.connected && knownSites) showSites(knownSites)
    else if (status?.connected) await listSites()
    return status?.connected === true
  }

  async function finishSignIn(completed: boolean) {
    setBusy(null)
    // Closing the window can hide a sign-in that did finish, so the saved state decides.
    if (!completed && signedIn) return
    if (!await continueConnected() && !completed) setNotice('The Bing window closed before the sign-in finished.')
  }

  async function signIn() {
    setBusy('signing-in')
    setError('')
    setNotice('')
    setSites(null)
    try {
      await startBingOAuthPopup(projectName, completed => { void finishSignIn(completed) })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start the Bing sign-in.')
      setBusy(null)
    }
  }

  const connectWithKey = (apiKey: string) => attempt('connecting', 'Could not connect with this key.', async () => {
    const { availableSites } = await bingConnect(projectName, apiKey || undefined)
    await continueConnected(availableSites)
  })

  const chooseSite = () => attempt('connecting', 'Could not select the site.', async () => {
    await bingSetSite(projectName, selected)
    setSites(null)
    await continueConnected()
  })

  const waiting = busy === 'signing-in'
  let action: ReactNode = null
  if (siteUrl !== null) {
    action = (
      <>
        <ToneBadge tone="positive">Connected</ToneBadge>
        <Button type="button" variant="outline" size="lg" disabled={busy !== null || syncing} onClick={asyncHandler(sync)}>{syncing ? 'Syncing…' : 'Sync now'}</Button>
      </>
    )
  } else if (signedIn && !sites) {
    action = <Button type="button" variant="secondary" size="lg" disabled={busy !== null} onClick={asyncHandler(listSites)}>{busy === 'listing' ? 'Reading sites…' : 'Choose site'}</Button>
  } else if (!signedIn && canSignIn) {
    action = <Button type="button" variant="secondary" size="lg" disabled={busy !== null} onClick={asyncHandler(signIn)}>{waiting ? 'Waiting for Bing…' : 'Sign in to Bing'}</Button>
  }
  const lastFailed = !syncing && latest?.status === RunStatuses.failed
  // A sign-in can end at Bing's side, and only signing in again brings it back.
  const signInAgain = canSignIn && signedIn && (siteUrl === null || (lastFailed && bing.authMethod === BingAuthMethods.oauth))

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <p className="min-w-0 grow basis-52 break-words text-copy-14 text-secondary">
          {siteUrl === null ? 'Searches, clicks and indexed pages in Bing.' : (
            <>
              {siteUrl}
              {' · '}
              <Link to="/projects/$projectName/search-console" params={{ projectName }} search={{ searchEngine: 'bing' }} className="text-link hover:underline">Open report</Link>
            </>
          )}
        </p>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-3 max-sm:w-full max-sm:[&>button]:flex-1">{action}</div>}
      </div>
      {siteUrl === null && sites && (
        sites.length > 0 ? (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <Field label="Bing site" htmlFor={selectId} className="w-auto min-w-0 grow basis-64">
              <select id={selectId} value={selected} disabled={busy !== null} onChange={event => setSelected(event.target.value)}>
                <option value="">Choose a site</option>
                {sites.map(site => <option key={site.url} value={site.url}>{site.url}</option>)}
              </select>
            </Field>
            <Button type="button" size="lg" className="max-sm:w-full" disabled={selected === '' || busy !== null} onClick={asyncHandler(chooseSite)}>{busy === 'connecting' ? 'Connecting…' : 'Connect and sync'}</Button>
          </div>
        ) : (
          <p className="mt-4 text-copy-14 text-secondary">
            This Bing account has no verified site. Verify yours in{' '}
            <a href="https://www.bing.com/webmasters/" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Bing Webmaster Tools</a>, then{' '}
            <button type="button" className="text-link hover:underline" disabled={busy !== null} onClick={asyncHandler(listSites)}>check again</button>.
          </p>
        )
      )}
      {signInAgain && (
        <Button type="button" variant="ghost" size="lg" className="-ml-4 mt-2" disabled={busy !== null} onClick={asyncHandler(signIn)}>{waiting ? 'Waiting for Bing…' : siteUrl === null ? 'Use another Bing account' : 'Sign in again'}</Button>
      )}
      {siteUrl !== null && syncing
        ? <p role="status" className="mt-2 text-copy-14 text-secondary">The report fills in when the sync finishes.</p>
        : notice && <p role="status" className="mt-2 text-copy-14 text-secondary">{notice}</p>}
      {!error && lastFailed && <p role="alert" className="mt-2 text-copy-14 text-negative">The last sync failed{latest.error ? `: ${formatRunErrorOneLine(latest.error)}` : '.'}</p>}
      {error && <p role="alert" className="mt-2 text-copy-14 text-negative">{error}</p>}
      {oneClick && !signedIn && (
        <p className="mt-3 text-copy-14 text-secondary">
          Read-only access. Sign-in goes through connect.canonry.ai.{' '}
          <a href="https://canonry.ai/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">Privacy</a>
        </p>
      )}
      {!canSignIn && !signedIn && (
        <p className="mt-3 max-w-[640px] text-copy-14 text-secondary">
          {bing.oauth?.oneClick === BingOneClickStates['needs-safe-address']
            ? 'One-click sign-in works at an https address, or at localhost on the computer that runs Canonry. Set publicUrl to one of these, or use an API key.'
            : 'One-click sign-in is turned off on this server. Use an API key.'}
        </p>
      )}
      <SetUpBingYourself
        prompt={!agentPrompt || siteUrl !== null || !canSignIn ? null : bingAgentPrompt({
          projectName,
          domain,
          instanceUrl: `${window.location.origin}${getPublicBase()}`.replace(/\/$/, ''),
          commandLine: shouldShowDashboardLocalAgentSetup(),
        })}
        keyInUse={bing.authMethod === BingAuthMethods['api-key']}
        ownClient={ownClient}
        redirectUri={bing.oauth?.redirectUri ?? null}
        startOpen={!canSignIn && !signedIn}
        connecting={busy === 'connecting'}
        onKey={connectWithKey}
        onClientSaved={() => { void bing.refresh() }}
      />
    </div>
  )
}

/** The ways in for people who use a key or an OAuth client of their own, or have an AI agent connect it. */
function SetUpBingYourself({ prompt, keyInUse, ownClient, redirectUri, startOpen, connecting, onKey, onClientSaved }: {
  /** What to paste into an AI agent. Null once a site is connected, or when nobody can sign in here. */
  prompt: string | null
  keyInUse: boolean
  ownClient: boolean
  redirectUri: string | null
  startOpen: boolean
  connecting: boolean
  /** Whether the key connected. */
  onKey: (apiKey: string) => Promise<boolean>
  onClientSaved: () => void
}) {
  const keyId = useId()
  const [form, setForm] = useState<'api-key' | 'own-client' | null>(null)
  const [apiKey, setApiKey] = useState('')
  const toggle = (next: NonNullable<typeof form>) => setForm(current => current === next ? null : next)
  return (
    <SetUpYourselfList startOpen={startOpen} summary={prompt === null ? 'Use an API key or your own OAuth client' : 'Use your AI agent, an API key or your own OAuth client'}>
      {prompt !== null && (
        <li className="py-4">
          <CopyPrompt title="Your AI agent" detail="Paste this into Claude Code, Codex or another agent." prompt={prompt} />
        </li>
      )}
      <ManualOption
        title="API key"
        detail="Also submits pages and sitemaps to Bing."
        action={keyInUse ? 'Change key' : 'Use a key'}
        badge={keyInUse ? <ToneBadge tone="neutral">In use</ToneBadge> : null}
        open={form === 'api-key'}
        onToggle={() => toggle('api-key')}
      >
        <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
          event.preventDefault()
          // A refused key stays: with the field empty, the same button would connect with the key in Settings.
          void onKey(apiKey.trim()).then(connected => { if (connected) setApiKey('') })
        }}>
          <Field label="API key" htmlFor={keyId} className="w-auto min-w-0 grow basis-64">
            <input id={keyId} type="password" autoComplete="off" placeholder="Leave blank to use the key in Settings" value={apiKey} onChange={event => setApiKey(event.target.value)} />
          </Field>
          <Button type="submit" size="lg" disabled={connecting}>{connecting ? 'Connecting…' : apiKey.trim() ? 'Connect' : 'Connect with saved key'}</Button>
        </form>
        <p className="mt-2 text-copy-14 text-secondary">
          Find it in <a href="https://www.bing.com/webmasters/" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Bing Webmaster Tools</a> under Settings, API Access.
        </p>
      </ManualOption>
      <ManualOption
        title="Your own OAuth client"
        detail="Signs in with your own Bing app. Also submits pages and sitemaps."
        action={ownClient ? 'Update client' : 'Add your client'}
        badge={ownClient ? <ToneBadge tone="neutral">Configured</ToneBadge> : null}
        open={form === 'own-client'}
        onToggle={() => toggle('own-client')}
      >
        <BingOAuthConfigForm redirectUri={redirectUri} onSaved={() => { setForm(null); onClientSaved() }} />
      </ManualOption>
    </SetUpYourselfList>
  )
}

import { useState } from 'react'
import { normalizeProjectDomain } from '@canonry/canonry-contracts'

import { Button } from '../components/ui/button.js'
import { GoogleConnectionPanel } from '../components/project/GoogleConnectionPanel.js'
import { AdminOnly } from '../components/shared/AccessControls.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { ProviderConnectionsSection } from '../components/settings/ProviderConfigForm.js'
import { BingConnectionPanel } from '../components/project/BingConnectionPanel.js'
import { GoogleOAuthConfigForm } from '../components/settings/GoogleOAuthConfigForm.js'
import { updateBingSettings } from '../api.js'
import { CdpConfigCard } from '../components/settings/CdpConfigCard.js'
import { DashboardPasswordSection } from '../components/settings/DashboardPasswordSection.js'
import { SettingsConnectionRow } from '../components/settings/SettingsConnectionRow.js'
import { asyncHandler } from '../lib/async-handler.js'
import { CHECKING_HEALTH_SNAPSHOT, serviceStatusTooltip } from '../lib/health-helpers.js'
import { toneFromService } from '../lib/tone-helpers.js'
import { addToast } from '../lib/toast-store.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
import { useHealth } from '../queries/use-health.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'

/**
 * Settings holds provider credentials, the Google/Bing connections and the API
 * keys. The server refuses this whole surface to a view-only account; the
 * wrapper below is so a viewer gets an explanation rather than an empty page.
 */
export function SettingsPage() {
  return (
    <AdminOnly title="Settings">
      <SettingsPageBody />
    </AdminOnly>
  )
}

function SettingsPageBody() {
  const contextDashboard = useInitialDashboard()
  const { dashboard, settingsError, refetch } = useDashboard(undefined, { includeOverviews: false })
  const settings = dashboard?.settings ?? contextDashboard?.dashboard?.settings
  const enableLiveStatus = !contextDashboard
  const healthQuery = useHealth(enableLiveStatus, contextDashboard?.health, Boolean(settings))
  const healthSnapshot = healthQuery.data ?? contextDashboard?.health ?? CHECKING_HEALTH_SNAPSHOT

  const [googleProject, setGoogleProject] = useState('')
  const [configuringGoogle, setConfiguringGoogle] = useState(false)
  const [bingProject, setBingProject] = useState('')
  const [configuringBing, setConfiguringBing] = useState(false)
  const [bingApiKey, setBingApiKey] = useState('')
  const [bingSaving, setBingSaving] = useState(false)
  const [bingError, setBingError] = useState<string | null>(null)

  if (!settings) return null
  if (settings.providersKnown === false) {
    return settingsError ? (
      <div className="page-container" role="alert">
        <p>Could not load settings.</p>
        <Button type="button" variant="outline" onClick={() => { void refetch() }}>Retry</Button>
      </div>
    ) : <div className="page-skeleton" aria-busy="true"><div className="skeleton-text w-32" /></div>
  }
  const projects = dashboard?.projects ?? contextDashboard?.dashboard?.projects ?? []
  const googleReady = settings.google.state === 'ready'
  const bingReady = settings.bing.state === 'ready'
  const googleProjectInfo = (projects.find(item => item.project.name === googleProject) ?? projects[0])?.project
  const bingProjectInfo = (projects.find(item => item.project.name === bingProject) ?? projects[0])?.project
  const projectPicker = (label: string, value: string, onChange: (name: string) => void) => (
    <label className="flex items-center gap-2 text-label-14 text-secondary">
      Project
      <select aria-label={label} className="setup-input h-8 max-w-56 py-0" value={value} onChange={event => onChange(event.target.value)}>
        {projects.map(item => <option key={item.project.name} value={item.project.name}>{item.project.displayName ?? item.project.name}</option>)}
      </select>
    </label>
  )

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Settings</h1>
        </div>
      </div>

      <div className="space-y-8">
        <div className="space-y-2">
          <ProviderConnectionsSection projects={projects.map(project => project.project)} />
          <div className="border-t border-default"><CdpConfigCard /></div>
        </div>

        <section aria-labelledby="search-connections-title" className="border-t border-default pt-6">
          <div className="section-head">
            <h2 id="search-connections-title" className="text-heading-16 text-heading">Google and Bing</h2>
          </div>
          <div className="divide-y divide-default">
            <SettingsConnectionRow
              id="google"
              title="Google Search Console and Analytics"
              purpose={googleProjectInfo ? null : 'Create a project, then sign in with Google to connect it.'}
              status={null}
              action={googleProjectInfo && projects.length > 1 ? projectPicker('Project for Google', googleProjectInfo.name, setGoogleProject) : null}
            >
              {googleProjectInfo && (
                <div className="mt-4">
                  <GoogleConnectionPanel key={googleProjectInfo.name} projectName={googleProjectInfo.name} domain={normalizeProjectDomain(googleProjectInfo.canonicalDomain)} ownAppForm={false} />
                </div>
              )}
            </SettingsConnectionRow>

            <SettingsConnectionRow
              id="google-app"
              title="Your own Google app"
              purpose={<>Only for sitemaps, indexing, Business Profile, Ads and Tag Manager. <InfoTooltip text="Once saved, new Google sign-ins use your app instead of connect.canonry.ai." /></>}
              status={googleReady ? <ToneBadge tone="neutral">Configured</ToneBadge> : null}
              action={(
                <Button type="button" variant="outline" size="sm" aria-expanded={configuringGoogle} onClick={() => setConfiguringGoogle(!configuringGoogle)}>
                  {configuringGoogle ? 'Cancel' : googleReady ? 'Update app' : 'Add your app'}
                </Button>
              )}
            >
              {configuringGoogle && <GoogleOAuthConfigForm onSaved={() => { setConfiguringGoogle(false) }} />}
            </SettingsConnectionRow>

            <SettingsConnectionRow
              id="bing"
              title="Bing Webmaster Tools"
              purpose={bingProjectInfo ? null : 'Create a project, then sign in to Bing to connect it.'}
              status={null}
              action={bingProjectInfo && projects.length > 1 ? projectPicker('Project for Bing', bingProjectInfo.name, setBingProject) : null}
            >
              {bingProjectInfo && (
                <div className="mt-4">
                  <BingConnectionPanel key={bingProjectInfo.name} projectName={bingProjectInfo.name} domain={normalizeProjectDomain(bingProjectInfo.canonicalDomain)} />
                </div>
              )}
            </SettingsConnectionRow>

            <SettingsConnectionRow
              title="Shared Bing API key"
              purpose="Optional, instead of signing in."
              status={bingReady ? <ToneBadge tone="neutral">Configured</ToneBadge> : null}
              action={(
                <Button type="button" variant="outline" size="sm" onClick={() => setConfiguringBing(!configuringBing)}>
                  {configuringBing ? 'Cancel' : bingReady ? 'Update API key' : 'Add API key'}
                </Button>
              )}
            >
              {configuringBing && (
                <div className="mt-3 max-w-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-label-14 text-secondary" htmlFor="bing-api-key">API key</label>
                    <a
                      href="https://www.bing.com/webmasters/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-label-14 text-secondary hover:text-neutral underline underline-offset-2"
                    >
                      Bing Webmaster Tools
                    </a>
                  </div>
                  <input
                    id="bing-api-key"
                    type="password"
                    className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                    placeholder="Bing Webmaster Tools API key"
                    value={bingApiKey}
                    onChange={(e) => setBingApiKey(e.target.value)}
                  />
                  {bingError && <p role="alert" className="text-copy-14 text-negative-400">{bingError}</p>}
                  <Button type="button" size="sm" disabled={!bingApiKey.trim() || bingSaving} onClick={asyncHandler(async () => {
                    if (!bingApiKey.trim()) return
                    setBingSaving(true)
                    setBingError(null)
                    try {
                      await updateBingSettings({ apiKey: bingApiKey.trim() })
                      setBingApiKey('')
                      setConfiguringBing(false)
                      addToast({
                        title: 'Bing API key updated',
                        detail: 'Dashboard Bing credentials were saved.',
                        tone: 'positive',
                        dedupeKey: 'settings:bing',
                        dedupeMode: 'replace',
                      })
                    } catch (err) {
                      setBingError(err instanceof Error ? err.message : 'Failed to update Bing API key')
                    } finally {
                      setBingSaving(false)
                    }
                  })}>
                    {bingSaving ? 'Saving…' : 'Save Bing API key'}
                  </Button>
                </div>
              )}
            </SettingsConnectionRow>
          </div>
        </section>

        <DashboardPasswordSection />

        <section aria-labelledby="service-health-title" className="border-t border-default pt-6">
          <div className="section-head">
            <h2 id="service-health-title" className="text-heading-16 text-heading">Service health</h2>
          </div>
          <div className="divide-y divide-default">
            <div className="health-row py-3">
              <div>
                <p className="text-copy-14-strong text-heading">API</p>
                {healthSnapshot.apiStatus.state !== 'ok' && (
                  <p className="mt-1 whitespace-pre-line text-copy-14 text-secondary">{serviceStatusTooltip(healthSnapshot.apiStatus)}</p>
                )}
              </div>
              <ToneBadge tone={toneFromService(healthSnapshot.apiStatus)} title={serviceStatusTooltip(healthSnapshot.apiStatus)}>
                {healthSnapshot.apiStatus.state === 'ok' ? 'Healthy' : 'Attention'}
              </ToneBadge>
            </div>
            <div className="health-row py-3">
              <div>
                <p className="text-copy-14-strong text-heading">Worker</p>
                {healthSnapshot.workerStatus.state !== 'ok' && (
                  <p className="mt-1 whitespace-pre-line text-copy-14 text-secondary">{serviceStatusTooltip(healthSnapshot.workerStatus)}</p>
                )}
              </div>
              <ToneBadge tone={toneFromService(healthSnapshot.workerStatus)} title={serviceStatusTooltip(healthSnapshot.workerStatus)}>
                {healthSnapshot.workerStatus.state === 'ok' ? 'Healthy' : healthSnapshot.workerStatus.state === 'disabled' ? 'Disabled' : 'Attention'}
              </ToneBadge>
            </div>
          </div>
        </section>

        {/* File locations and storage are diagnostics, not settings, so they stay closed. */}
        <details className="border-t border-default pt-6">
          <summary className="cursor-pointer text-label-14 text-secondary hover:text-strong">Self-hosting details</summary>
          <div className="mt-3 max-w-prose">
            <ul className="detail-list">
              {settings.selfHostNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <p className="supporting-copy">{settings.bootstrapNote}</p>
          </div>
        </details>
      </div>
    </div>
  )
}

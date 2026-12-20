import { useContext, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { ArrowRight, ArrowUpRight, Check, CircleCheck, Database, Globe, Monitor, Search, Server } from 'lucide-react'
import { getApiV1ProjectsByNameSeoContextOptions, getApiV1ProjectsByNameSeoProfilesOptions } from '@canonry/canonry-api-client/react-query'
import { describeError, ProviderKinds, ProviderNames, SeoCapabilities, type SeoCapability } from '@canonry/canonry-contracts'

import { Button } from '../components/ui/button.js'
import { AdminOnly } from '../components/shared/AccessControls.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { ConnectionMark } from '../components/settings/ConnectionMark.js'
import { ProviderConnectionsSection, type SettingsDestination } from '../components/settings/ProviderConfigForm.js'
import { GoogleOAuthConfigForm } from '../components/settings/GoogleOAuthConfigForm.js'
import { heyClient, updateBingApiKey } from '../api.js'
import { CdpConfigCard } from '../components/settings/CdpConfigCard.js'
import { asyncHandler } from '../lib/async-handler.js'
import { CHECKING_HEALTH_SNAPSHOT, serviceStatusTooltip } from '../lib/health-helpers.js'
import { toneFromService } from '../lib/tone-helpers.js'
import { addToast } from '../lib/toast-store.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
import { useHealth } from '../queries/use-health.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard, WorkspaceProjectName } from '../contexts/dashboard-context.js'

export function SettingsPage() {
  return <AdminOnly title="Settings"><SettingsPageBody /></AdminOnly>
}

type EditorControls = Parameters<SettingsDestination['render']>[0]

function BingForm({ setDirty, setBusy, close }: EditorControls) {
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return <form className="mt-5 space-y-3" onSubmit={asyncHandler(async (event: React.FormEvent) => {
    event.preventDefault()
    if (!key.trim() || saving) return
    setSaving(true)
    setBusy(true)
    setError(null)
    try {
      await updateBingApiKey(key.trim())
      setKey('')
      setDirty(false)
      addToast({ title: 'Bing API key updated', tone: 'positive', dedupeKey: 'settings:bing', dedupeMode: 'replace' })
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
      setSaving(false)
    }
  })}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="text-label-14 text-heading" htmlFor="bing-api-key">API key</label>
      <a href="https://www.bing.com/webmasters/" target="_blank" rel="noopener noreferrer" className="text-label-14 text-link hover:underline">Bing Webmaster Tools ↗</a>
    </div>
    <input id="bing-api-key" type="password" autoComplete="new-password" className="setup-input w-full" disabled={saving}
      placeholder="Bing Webmaster Tools API key" value={key} onChange={event => { setKey(event.target.value); setDirty(Boolean(event.target.value)) }} />
    {error && <p role="alert" className="text-copy-14 text-negative">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={!key.trim() || saving}>{saving ? 'Saving…' : 'Save Bing API key'}</Button>
      <Button type="button" variant="outline" disabled={saving} onClick={close}>Cancel</Button>
    </div>
  </form>
}

const reportNames: Record<SeoCapability, string> = {
  [SeoCapabilities['keyword-metrics']]: 'Search demand',
  [SeoCapabilities['domain-intelligence']]: 'Domain comparison',
  [SeoCapabilities['ranked-keywords']]: 'Searches you rank for',
  [SeoCapabilities['market-rankings']]: 'Market rankings',
  [SeoCapabilities['competitor-discovery']]: 'Organic competitors',
  [SeoCapabilities['keyword-gaps']]: 'Search gaps',
}

/** Reading these project-scoped summaries never starts a refresh or asks for a host credential. */
function SearchData({ projectName }: { projectName: string }) {
  const options = { client: heyClient, path: { name: projectName } }
  const context = useQuery(getApiV1ProjectsByNameSeoContextOptions(options))
  const profiles = useQuery(getApiV1ProjectsByNameSeoProfilesOptions(options))
  const connections = context.data?.connections ?? []
  return <>
    <div className="space-y-5">
      {context.isPending && <p role="status" className="text-copy-14 text-secondary">Loading SEO sources…</p>}
      {context.isError && <div className="space-y-2"><p role="alert" className="text-copy-14 text-negative">Could not load SEO sources.</p><Button type="button" size="sm" variant="outline" onClick={() => { void context.refetch() }}>Retry sources</Button></div>}
      {context.data && !context.data.available && <p className="text-copy-14 text-secondary">{context.data.reason ?? 'Ask your administrator to configure a source on the host.'}</p>}
      {connections.map(source => <section key={source.id}>
        <h3 className="text-heading-16 text-heading">{source.label}</h3>
        <ul className="mt-3 grid gap-x-4 @[580px]/seo:grid-cols-2">{source.capabilities.map(report => <li key={report} className="flex items-center gap-2 border-t border-default py-3 text-copy-14 text-primary">
          <Check className="size-4 shrink-0 text-secondary" aria-hidden="true" />{reportNames[report]}
        </li>)}</ul>
      </section>)}
    </div>
    <section className="space-y-3 border-t border-default pt-5">
      <h3 className="text-heading-16 text-heading">Project profiles</h3>
      {profiles.isPending ? <p role="status" className="text-copy-14 text-secondary">Loading profiles…</p>
        : profiles.isError ? <div className="space-y-2"><p role="alert" className="text-copy-14 text-negative">Could not load SEO profiles.</p><Button type="button" size="sm" variant="outline" onClick={() => { void profiles.refetch() }}>Retry profiles</Button></div>
        : profiles.data.profiles.length ? <ul className="divide-y divide-default">{profiles.data.profiles.map(profile => {
          const source = connections.find(item => item.id === profile.connectionId)
          const scope = context.data?.scopes.find(item => item.kind === profile.scope.kind
            && item.key === (profile.scope.key ?? null) && item.planRevision === profile.scope.expectedPlanRevision)
          const scopeLabel = scope?.label ?? [profile.scope.kind, profile.scope.key,
            profile.scope.expectedPlanRevision !== undefined && `plan revision ${profile.scope.expectedPlanRevision}`,
          ].filter(Boolean).join(' · ')
          return <li key={profile.id}>
            <Link to="/projects/$projectName/seo-data" params={{ projectName }} search={{ seoProfileId: profile.id }} className="flex items-center justify-between gap-2 py-3 text-copy-14 text-heading hover:underline">
              <span className="min-w-0">{profile.name}<span className="mt-1 block text-copy-13 text-secondary">{[source?.label, scopeLabel, profile.languageCode].filter(Boolean).join(' · ')}</span></span>
              <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
            </Link>
          </li>
        })}</ul> : <p className="text-copy-14 text-secondary">No saved profiles for this project.</p>}
      <Button asChild size="sm" variant="outline"><Link to="/projects/$projectName/seo-data" params={{ projectName }}>View SEO profiles <ArrowRight className="size-4" aria-hidden="true" /></Link></Button>
    </section>
  </>
}

function SettingsPageBody() {
  const contextDashboard = useInitialDashboard()
  const { dashboard, settingsError, refetch } = useDashboard(undefined, { includeOverviews: false })
  const settings = dashboard?.settings ?? contextDashboard?.dashboard?.settings
  const hash = useLocation({ select: location => location.hash })
  const navigate = useNavigate()
  const healthQuery = useHealth(!contextDashboard && Boolean(settings), contextDashboard?.health, hash === 'service-health')
  const health = healthQuery.data ?? contextDashboard?.health ?? CHECKING_HEALTH_SNAPSHOT
  const { canWrite } = useAccount()
  const workspaceProject = useContext(WorkspaceProjectName)
  const [projectName, setProjectName] = useState('')

  if (!settings || settings.providersKnown === false) {
    return settingsError ? (
      <div className="page-container" role="alert">
        <p>Could not load settings.</p>
        <Button type="button" variant="outline" onClick={() => { void refetch() }}>Retry</Button>
      </div>
    ) : <div className="page-skeleton" aria-busy="true"><div className="skeleton-text w-32" /></div>
  }

  const projects = (dashboard?.projects ?? contextDashboard?.dashboard?.projects ?? []).map(item => item.project)
  const currentProject = projects.find(item => item.name === workspaceProject)
  const project = projects.find(item => item.name === projectName) ?? currentProject ?? projects.at(0)
  // Gateways and services have their own project picker and contextual link.
  const selectedProvider = settings.providerStatuses.find(provider => hash === `provider-${provider.name}`)
  const hasProjectPicker = selectedProvider?.kind === ProviderKinds['model-gateway']
    || selectedProvider?.kind === ProviderKinds['answer-service'] || selectedProvider?.name === ProviderNames.openrouter
  const destinations: SettingsDestination[] = [
    {
      id: 'seo-sources', title: 'Search data', group: 'SEO sources', keywords: 'profiles rankings DataForSEO search demand market locations', icon: Database,
      render: ({ readOnly }) => <div className="@container/seo space-y-5">
        <div className="flex flex-wrap items-center gap-3"><Database className="size-7 text-secondary" aria-hidden="true" /><h2 className="text-heading-20 text-heading">Search data</h2><ToneBadge tone="neutral">Managed by host</ToneBadge></div>
        <p className="text-copy-14 text-secondary">The host manages the account and spending limits. Each project sets its reports, targets, markets and languages.</p>
        {project ? <>
          <label className="flex flex-wrap items-center justify-between gap-2 text-label-14 text-heading">Project
            <select className="setup-input max-w-full" value={project.name} onChange={event => setProjectName(event.target.value)}>
              {projects.map(item => <option key={item.name} value={item.name}>{item.displayName ?? item.name}</option>)}
            </select>
          </label>
          <SearchData key={project.name} projectName={project.name} />
        </> : readOnly ? <p className="text-copy-14 text-secondary">No projects available.</p> : <Link className="text-label-14 text-link" to="/setup">Create a project</Link>}
      </div>,
    },
    ...(['google', 'bing'] as const).map((name): SettingsDestination => {
      const configured = settings[name].state === 'ready'
      const google = name === 'google'
      const title = google ? 'Google OAuth' : 'Bing Webmaster Tools'
      const status = configured ? 'Configured' : 'Not configured'
      return {
        id: name, title, group: 'Search and browser', icon: google ? Globe : Search, status,
        keywords: google ? 'Search Console Analytics GA4 Business Profile Ads Tag Manager' : 'search indexing',
        render: controls => <>
          <div className="flex items-center gap-4">
            <ConnectionMark id={name} fallback={google ? Globe : Search} large />
            <div className="min-w-0 space-y-1">
              <h2 className="text-heading-20 text-heading">{title}</h2>
              <p className="text-copy-13 text-secondary">{status}</p>
            </div>
          </div>
          <p className="mt-3 text-copy-14 text-secondary">{google ? 'One app credential for Search Console, Google Analytics 4, Business Profile, Google Ads and Tag Manager. Select each project’s Analytics property in Project settings.' : 'One API key for project Bing connections.'}</p>
          {!controls.readOnly && (google
            ? <GoogleOAuthConfigForm onDirtyChange={controls.setDirty} onBusyChange={controls.setBusy} onSaved={() => controls.setDirty(false)} onCancel={controls.close} />
            : <BingForm {...controls} />)}
        </>,
      }
    }),
    {
      id: 'browser-connection', title: 'ChatGPT in Chrome', group: 'Search and browser', icon: Monitor, keywords: 'browser',
      render: controls => <CdpConfigCard readOnly={controls.readOnly} onDirtyChange={controls.setDirty} onBusyChange={controls.setBusy} request={controls.request} />,
    },
    {
      id: 'service-health', title: 'Service health', group: 'System', icon: CircleCheck, keywords: 'API worker',
      render: () => <section aria-labelledby="service-health-title">
        <h2 id="service-health-title" className="text-heading-20 text-heading">Service health</h2>
        <div className="mt-4 divide-y divide-default">
          {[health.apiStatus, health.workerStatus].map(status => <div key={status.label} className="health-row py-3">
            <div className="min-w-0">
              <p className="text-copy-14-strong text-heading">{status.label}</p>
              {status.state !== 'ok' && <p className="mt-1 whitespace-pre-line text-copy-14 text-secondary">{serviceStatusTooltip(status)}</p>}
            </div>
            <ToneBadge tone={toneFromService(status)} title={serviceStatusTooltip(status)}>
              {status.state === 'ok' ? 'Healthy' : status.state === 'checking' ? 'Checking' : status.state === 'disabled' ? 'Disabled' : 'Attention'}
            </ToneBadge>
          </div>)}
        </div>
        {healthQuery.isError && <Button type="button" size="sm" variant="outline" onClick={() => { void healthQuery.refetch() }}>Retry service health</Button>}
      </section>,
    },
    {
      id: 'self-hosting', title: 'Self-hosting', group: 'System', icon: Server, keywords: 'configuration reload storage',
      render: ({ reload }) => <section className="space-y-4">
        <h2 className="text-heading-20 text-heading">Self-hosting details</h2>
        <ul className="detail-list">{settings.selfHostNotes.map(note => <li key={note}>{note}</li>)}</ul>
        <p className="supporting-copy">{settings.bootstrapNote}</p>
        {reload}
      </section>,
    },
  ]
  return (
    <div className="page-container">
      <div className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <h1 className="page-title">Settings</h1>
          {canWrite && currentProject && !hasProjectPicker && (
            <Link to="/projects/$projectName/settings" params={{ projectName: currentProject.name }}
              title={currentProject.displayName || currentProject.name}
              aria-label={`Project settings for ${currentProject.displayName || currentProject.name}`}
              className="inline-flex min-h-9 items-center gap-1 text-label-14 text-secondary hover:text-heading pointer-coarse:min-h-11">
              Project settings <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          )}
        </div>
        <p className="page-subtitle">Connections are shared across projects.</p>
      </div>
      {hash !== 'service-health' && [health.apiStatus, health.workerStatus].map(status =>
        status.state !== 'ok' && status.state !== 'checking' && status.state !== 'disabled' && (
          <div key={status.label} className="mb-3 flex flex-wrap items-baseline gap-2 text-copy-14 text-secondary">
            <ToneBadge tone={toneFromService(status)} title={serviceStatusTooltip(status)}>{status.label}</ToneBadge>
            <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{serviceStatusTooltip(status)}</span>
          </div>
        ))}
      <ProviderConnectionsSection projects={projects} destinations={destinations} hash={hash}
        navigate={id => { void navigate({ to: '/settings', hash: id, resetScroll: false, hashScrollIntoView: false }) }} />
    </div>
  )
}

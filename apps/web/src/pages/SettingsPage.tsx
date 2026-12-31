import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { Globe, Link2, Search, Server } from 'lucide-react'
import {
  getApiV1ProjectsByNameSeoContextOptions,
  getApiV1TelemetryOptions,
  getApiV1TelemetryQueryKey,
  putApiV1TelemetryMutation,
} from '@canonry/canonry-api-client/react-query'
import {
  CANONRY_COMMUNITY_LINKS,
  ProviderNames,
  normalizeProjectDomain,
  type ProjectDto,
  type SettingsDto,
} from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../lib/extract-error-message.js'

import {
  dashboardShowsWhatsNewOnly,
  fetchBacklinksStatus,
  fetchLatestReleaseSync,
  fetchReleaseSyncs,
  fetchSettings,
  getPublicBase,
  hasExplicitBrowserApiKey,
  heyClient,
  installBacklinks,
  isEmbed,
  isPublicDemo,
  reloadProviderConnections,
  shouldShowDashboardCommunityLinks,
  shouldShowDashboardFeedback,
  shouldShowDashboardResourceLinks,
  triggerReleaseSync,
  updateBingSettings,
  type BacklinksInstallStatusDto,
  type CcReleaseSyncDto,
} from '../api.js'
import { WhatsNewDialog } from '../components/layout/ReleaseNotesBadge.js'
import { BingConnectionPanel } from '../components/project/BingConnectionPanel.js'
import { GoogleConnectionPanel } from '../components/project/GoogleConnectionPanel.js'
import { ServerTrafficSection } from '../components/project/ServerTrafficSection.js'
import { ApiKeysSection } from '../components/settings/ApiKeysSection.js'
import { ConnectionMark } from '../components/settings/ConnectionMark.js'
import { DashboardPasswordRow } from '../components/settings/DashboardPasswordRow.js'
import { GoogleOAuthConfigForm } from '../components/settings/GoogleOAuthConfigForm.js'
import { ProviderConnectionsSection } from '../components/settings/ProviderConfigForm.js'
import { SeoAccountsPanel } from '../components/settings/SeoAccountsPanel.js'
import { AdminOnly } from '../components/shared/AccessControls.js'
import { AuditHistoryPanel } from '../components/shared/AuditHistoryPanel.js'
import { SettingAgentIntro, SettingAgentProvider } from '../components/shared/SettingAgent.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../components/shared/SegmentedRadioGroup.js'
import { CopyBox, Field, Fields, Saves, SettingRow, SettingSection, Tick, Ticks } from '../components/shared/SettingRows.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { Button } from '../components/ui/button.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard, WorkspaceProjectName } from '../contexts/dashboard-context.js'
import { asyncHandler } from '../lib/async-handler.js'
import { DOCS_LINKS } from '../lib/docs-links.js'
import { formatSweepDay } from '../lib/format-helpers.js'
import { CHECKING_HEALTH_SNAPSHOT, serviceStatusTooltip } from '../lib/health-helpers.js'
import { addToast } from '../lib/toast-store.js'
import { toneFromService } from '../lib/tone-helpers.js'
import { forgetProviderConnectionTests } from '../queries/provider-connection-tests.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
import { useHealth } from '../queries/use-health.js'
import { invalidateProjectQueryDomain } from '../queries/query-invalidation.js'
import { AgentsSettingsTab } from './AgentSetupPage.js'

type SettingsTab = 'engines' | 'sources' | 'agents' | 'history' | 'system'

function resolveInitialLocation(searchStr: string, hash: string, isAdmin: boolean, demo: boolean): { tab: SettingsTab; open: string | null } {
  const params = new URLSearchParams(searchStr)
  const rawReport = params.get('report')
  const rawOpen = params.get('open')

  if (hash) {
    if (hash === 'providers') return { tab: 'engines', open: null }
    if (hash === 'browser-connection') return { tab: 'engines', open: `e-${ProviderNames.cdpChatgpt}` }
    if (hash.startsWith('provider-')) {
      const name = hash.slice('provider-'.length)
      return { tab: 'engines', open: `e-${name}` }
    }
    if (hash === 'google') return { tab: 'sources', open: 's-google' }
    if (hash === 'google-app') return { tab: 'sources', open: 's-google-app' }
    if (hash === 'bing') return { tab: 'sources', open: 's-bing' }
    if (hash === 'seo-sources') return { tab: 'sources', open: 's-seo' }
    if (hash === 'server-logs' || hash === 'traffic') return { tab: 'sources', open: 's-logs' }
    if (hash === 'backlinks') return { tab: 'sources', open: 's-links' }
    if (hash === 'keys' || hash === 'api-keys') return { tab: 'agents', open: 'k-new' }
    if (hash === 'agents') return { tab: 'agents', open: null }
    if (hash === 'changes' || hash === 'history') return { tab: 'history', open: null }
    if (hash === 'service-health') return { tab: 'system', open: 'y-health' }
    if (hash === 'self-hosting') return { tab: 'system', open: 'y-files' }
    if (hash === 'version') return { tab: 'system', open: 'y-version' }
    if (hash === 'dashboard-password') return { tab: 'system', open: 'y-password' }
    if (hash === 'telemetry' || hash === 'usage') return { tab: 'system', open: 'y-use' }
    if (hash === 'help' || hash === 'community') return { tab: 'system', open: 'y-help' }
    if (hash === 'system') return { tab: 'system', open: null }
  }

  if (rawReport === 'engines' || rawReport === 'sources' || rawReport === 'agents' || rawReport === 'history' || rawReport === 'system') {
    return { tab: rawReport, open: rawOpen || null }
  }

  if (!isAdmin) return { tab: demo ? 'history' : 'agents', open: rawOpen || null }
  return { tab: 'engines', open: rawOpen || null }
}

function releaseName(release: string): string {
  const match = /(\d{4})-(\w+)-\w+-(\w+)$/.exec(release)
  if (!match) return release
  const up = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const year = match[1]!
  const currentYear = String(new Date().getFullYear())
  return `${up(match[2]!)} to ${up(match[3]!)}${year === currentYear ? '' : ` ${year}`}`
}

/** Picks the project that a sign-in or a log source belongs to. Nothing to pick with one project. */
function ProjectField({ id, projects, value, onChange }: {
  id: string
  projects: readonly ProjectDto[]
  value: string
  onChange: (name: string) => void
}) {
  if (projects.length < 2) return null
  return (
    <Fields>
      <Field label="Project" htmlFor={id}>
        <select id={id} value={value} onChange={event => onChange(event.target.value)}>
          {projects.map(project => (
            <option key={project.id} value={project.name}>{project.displayName ?? project.name}</option>
          ))}
        </select>
      </Field>
    </Fields>
  )
}

function DataSourcesTab({
  settings,
  projects,
  openRow,
  onToggleRow,
  registerButtonRef,
}: {
  settings: { google: { state: string }; bing: { state: string } }
  projects: readonly ProjectDto[]
  openRow: string | null
  onToggleRow: (id: string, nextOpen: boolean) => void
  registerButtonRef: (id: string, el: HTMLButtonElement | null) => void
}) {
  const { canWrite, isAdmin } = useAccount()
  const readOnly = !canWrite || isPublicDemo() || isEmbed()
  const demo = isPublicDemo()
  const queryClient = useQueryClient()
  const workspaceProject = useContext(WorkspaceProjectName)

  const [bingKey, setBingKey] = useState('')
  const [bingSaving, setBingSaving] = useState(false)
  const [bingError, setBingError] = useState<string | null>(null)

  const firstProject = projects.find(p => p.name === workspaceProject) ?? projects.at(0)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const projectFor = (rowId: string) => projects.find(p => p.name === picked[rowId]) ?? firstProject
  const pickProject = (rowId: string) => (name: string) => setPicked(current => ({ ...current, [rowId]: name }))
  const googleProject = projectFor('s-google')
  const bingProject = projectFor('s-bing')
  const logsProject = projectFor('s-logs')

  const seoContextQuery = useQuery({
    ...getApiV1ProjectsByNameSeoContextOptions({ client: heyClient, path: { name: firstProject?.name ?? '' } }),
    enabled: Boolean(firstProject?.name),
    retry: false,
  })

  const backlinksStatusQuery = useQuery<BacklinksInstallStatusDto>({
    queryKey: ['backlinks', 'status'],
    queryFn: fetchBacklinksStatus,
    enabled: !demo,
    retry: false,
  })
  const backlinksSyncsQuery = useQuery<CcReleaseSyncDto[]>({
    queryKey: ['backlinks', 'syncs'],
    queryFn: fetchReleaseSyncs,
    enabled: !demo,
    retry: false,
  })
  const backlinksLatestQuery = useQuery<CcReleaseSyncDto | null>({
    queryKey: ['backlinks', 'latest'],
    queryFn: fetchLatestReleaseSync,
    enabled: !demo,
    retry: false,
  })

  const [installingDuckdb, setInstallingDuckdb] = useState(false)
  const [syncingBacklinks, setSyncingBacklinks] = useState(false)
  const [backlinksError, setBacklinksError] = useState<string | null>(null)

  const seoAvailable = seoContextQuery.data?.available === true

  const latestReadySync = useMemo(
    () => (backlinksSyncsQuery.data ?? []).find(sync => sync.status === 'ready') ?? (backlinksLatestQuery.data?.status === 'ready' ? backlinksLatestQuery.data : null),
    [backlinksSyncsQuery.data, backlinksLatestQuery.data],
  )
  const latestSync = backlinksLatestQuery.data ?? backlinksSyncsQuery.data?.[0] ?? null

  async function saveBing() {
    if (!bingKey.trim() || bingSaving) return
    setBingSaving(true)
    setBingError(null)
    try {
      await updateBingSettings({ apiKey: bingKey.trim() })
      setBingKey('')
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
      addToast({ title: 'Bing API key updated', tone: 'positive', dedupeKey: 'settings:bing', dedupeMode: 'replace' })
      onToggleRow('s-bing-key', false)
    } catch (cause) {
      setBingError(extractErrorMessage(cause))
    } finally {
      setBingSaving(false)
    }
  }

  async function handleInstallDuckdb() {
    setInstallingDuckdb(true)
    setBacklinksError(null)
    try {
      await installBacklinks()
      await backlinksStatusQuery.refetch()
      addToast({ title: 'DuckDB installed', tone: 'positive' })
    } catch (cause) {
      setBacklinksError(extractErrorMessage(cause))
    } finally {
      setInstallingDuckdb(false)
    }
  }

  async function handleTriggerBacklinks() {
    setSyncingBacklinks(true)
    setBacklinksError(null)
    try {
      const sync = await triggerReleaseSync()
      await Promise.all([backlinksLatestQuery.refetch(), backlinksSyncsQuery.refetch()])
      addToast({ title: `Queued release sync for ${releaseName(sync.release)}`, tone: 'positive' })
    } catch (cause) {
      setBacklinksError(extractErrorMessage(cause))
    } finally {
      setSyncingBacklinks(false)
    }
  }

  return (
    <SettingSection>
      <SettingRow
        id="s-google"
        name="Google Search Console and Analytics"
        mark={<ConnectionMark id="google" fallback={Globe} />}
        open={openRow === 's-google'}
        onToggle={next => onToggleRow('s-google', next)}
        buttonRef={el => registerButtonRef('s-google', el)}
      >
        {readOnly ? <p>View only</p> : googleProject ? (
          <>
            <ProjectField id="settings-google-project" projects={projects} value={googleProject.name} onChange={pickProject('s-google')} />
            <div className="max-w-[640px]">
              <GoogleConnectionPanel key={googleProject.name} projectName={googleProject.name} domain={normalizeProjectDomain(googleProject.canonicalDomain)}
                ownAppForm={false} agentPrompt={false} />
            </div>
          </>
        ) : <p>Create a project, then sign in with Google to connect it.</p>}
      </SettingRow>

      <SettingRow
        id="s-google-app"
        name="Your own Google app"
        mark={<ConnectionMark id="google" fallback={Globe} />}
        value={settings.google.state === 'ready' ? 'Configured' : undefined}
        quiet={settings.google.state === 'ready' ? undefined : 'Optional'}
        open={openRow === 's-google-app'}
        onToggle={next => onToggleRow('s-google-app', next)}
        buttonRef={el => registerButtonRef('s-google-app', el)}
      >
        <p>Only for sitemaps, indexing, Business Profile, Ads and Tag Manager. Once saved, new Google sign-ins use your app instead of connect.canonry.ai.</p>
        {!readOnly ? (
          <GoogleOAuthConfigForm
            onSaved={() => {
              void queryClient.invalidateQueries({ queryKey: ['settings'] })
              onToggleRow('s-google-app', false)
            }}
            onCancel={() => onToggleRow('s-google-app', false)}
          />
        ) : <p>View only</p>}
      </SettingRow>

      <SettingRow
        id="s-bing"
        name="Bing Webmaster Tools"
        mark={<ConnectionMark id="bing" fallback={Search} />}
        open={openRow === 's-bing'}
        onToggle={next => onToggleRow('s-bing', next)}
        buttonRef={el => registerButtonRef('s-bing', el)}
      >
        {readOnly ? <p>View only</p> : bingProject ? (
          <>
            <ProjectField id="settings-bing-project" projects={projects} value={bingProject.name} onChange={pickProject('s-bing')} />
            <div className="max-w-[640px]">
              <BingConnectionPanel key={bingProject.name} projectName={bingProject.name} domain={normalizeProjectDomain(bingProject.canonicalDomain)} agentPrompt={false} />
            </div>
          </>
        ) : <p>Create a project, then sign in to Bing to connect it.</p>}
      </SettingRow>

      <SettingRow
        id="s-bing-key"
        name="Shared Bing API key"
        mark={<ConnectionMark id="bing" fallback={Search} />}
        value={settings.bing.state === 'ready' ? 'Configured' : undefined}
        quiet={settings.bing.state === 'ready' ? undefined : 'Optional, instead of signing in'}
        open={openRow === 's-bing-key'}
        onToggle={next => onToggleRow('s-bing-key', next)}
        buttonRef={el => registerButtonRef('s-bing-key', el)}
      >
        <p>One API key for every project</p>
        {!readOnly ? (
          <form className="grid gap-6" onSubmit={asyncHandler(async event => { event.preventDefault(); await saveBing() })}>
            <Fields>
              <Field
                label="API key"
                help={settings.bing.state === 'ready' ? 'Saved. Leave empty to keep it' : <a href="https://www.bing.com/webmasters/" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Bing Webmaster Tools ↗</a>}
              >
                <input
                  type="password"
                  autoComplete="new-password"
                  disabled={bingSaving}
                  placeholder="Bing Webmaster Tools API key"
                  value={bingKey}
                  onChange={event => setBingKey(event.target.value)}
                />
              </Field>
            </Fields>
            {bingError && <p role="alert" className="text-copy-14 text-negative">{bingError}</p>}
            <Saves
              primaryLabel={bingSaving ? 'Saving…' : 'Save Bing API key'}
              primaryType="submit"
              saving={bingSaving}
              disabled={!bingKey.trim()}
              onCancel={() => { setBingKey(''); setBingError(null); onToggleRow('s-bing-key', false) }}
            />
          </form>
        ) : <p>View only</p>}
      </SettingRow>

      <SettingRow
        id="s-seo"
        name="Search data"
        mark={<Search className="size-5" aria-hidden="true" />}
        value={seoAvailable ? 'Connected' : undefined}
        open={openRow === 's-seo'}
        onToggle={next => onToggleRow('s-seo', next)}
        buttonRef={el => registerButtonRef('s-seo', el)}
      >
        <p>Rankings, search demand and gaps. Each project picks between these accounts in its own settings, under Connections.</p>
        {isAdmin ? <SeoAccountsPanel /> : <p>View only</p>}
      </SettingRow>

      <SettingRow
        id="s-logs"
        name="Server logs"
        mark={<Server className="size-5" aria-hidden="true" />}
        open={openRow === 's-logs'}
        onToggle={next => onToggleRow('s-logs', next)}
        buttonRef={el => registerButtonRef('s-logs', el)}
      >
        {!logsProject ? (
          <p className="text-copy-14 text-secondary">No projects yet.</p>
        ) : (
          <div className="grid gap-4">
            <ProjectField id="settings-logs-project" projects={projects} value={logsProject.name} onChange={pickProject('s-logs')} />
            <ServerTrafficSection key={logsProject.name} projectName={logsProject.name} view="sources" />
          </div>
        )}
      </SettingRow>

      {!demo && (
        <SettingRow
          id="s-links"
          name="Backlinks"
          mark={<Link2 className="size-5" aria-hidden="true" />}
          value={latestReadySync ? releaseName(latestReadySync.release) : undefined}
          quiet={latestReadySync?.projectsProcessed != null ? `${latestReadySync.projectsProcessed} ${latestReadySync.projectsProcessed === 1 ? 'project' : 'projects'}` : undefined}
          open={openRow === 's-links'}
          onToggle={next => onToggleRow('s-links', next)}
          buttonRef={el => registerButtonRef('s-links', el)}
        >
          <p>From Common Crawl, a free public copy of the web. A new release comes out about once a month</p>
          {latestSync && (latestSync.status === 'downloading' || latestSync.status === 'querying' || latestSync.status === 'queued') && (
            <p role="status" className="text-copy-14 text-secondary">
              {releaseName(latestSync.release)} · {latestSync.phaseDetail ?? latestSync.status}
            </p>
          )}
          {latestSync?.status === 'failed' && latestSync.error && (
            <p role="alert" className="text-copy-14 text-negative">{latestSync.error}</p>
          )}
          {(backlinksSyncsQuery.data ?? []).length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-copy-14">
                <thead>
                  <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
                    <th scope="col" className="pr-4 font-normal">Release</th>
                    <th scope="col" className="w-[120px] px-4 text-right font-normal">Projects</th>
                    <th scope="col" className="w-[140px] px-4 text-right font-normal">Sites found</th>
                    <th scope="col" className="w-[140px] pl-4 text-right font-normal">Added</th>
                  </tr>
                </thead>
                <tbody>
                  {(backlinksSyncsQuery.data ?? []).map(row => (
                    <tr key={row.id} className="h-12 border-b border-(--line-row) text-primary last:border-b-0">
                      <td className="pr-4">{releaseName(row.release)}</td>
                      <td className="px-4 text-right tabular-nums text-secondary">{row.projectsProcessed ?? '—'}</td>
                      <td className="px-4 text-right tabular-nums text-secondary">{row.domainsDiscovered ?? '—'}</td>
                      <td className="pl-4 text-right tabular-nums text-secondary">
                        {row.queryFinishedAt ? formatSweepDay(row.queryFinishedAt) : row.createdAt ? formatSweepDay(row.createdAt) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {backlinksError && <p role="alert" className="text-copy-14 text-negative">{backlinksError}</p>}
          {backlinksStatusQuery.data && !backlinksStatusQuery.data.duckdbInstalled ? (
            <div className="grid gap-3">
              <p className="text-copy-14 text-secondary">
                {canWrite && isAdmin ? 'Install the local query engine (DuckDB) to enable release syncs.' : 'An administrator needs to install DuckDB to enable release syncs.'}
              </p>
              {canWrite && isAdmin && (
                <Saves
                  primaryLabel={installingDuckdb ? 'Installing…' : 'Install DuckDB'}
                  saving={installingDuckdb}
                  onSave={asyncHandler(handleInstallDuckdb)}
                  cancel={false}
                />
              )}
            </div>
          ) : canWrite && isAdmin ? (
            <Saves
              primaryLabel={syncingBacklinks ? 'Queuing…' : 'Get the newest release'}
              saving={syncingBacklinks}
              disabled={!backlinksStatusQuery.data?.duckdbInstalled}
              onSave={asyncHandler(handleTriggerBacklinks)}
              cancel={false}
            />
          ) : null}
        </SettingRow>
      )}
    </SettingSection>
  )
}

function SystemTab({
  openRow,
  onToggleRow,
  registerButtonRef,
}: {
  openRow: string | null
  onToggleRow: (id: string, nextOpen: boolean) => void
  registerButtonRef: (id: string, el: HTMLButtonElement | null) => void
}) {
  const { account, canWrite, isAdmin } = useAccount()
  const contextDashboard = useInitialDashboard()
  const queryClient = useQueryClient()
  const readOnly = !canWrite || isPublicDemo() || isEmbed()
  const resourceLinksVisible = useMemo(shouldShowDashboardResourceLinks, [])
  const communityLinksVisible = useMemo(shouldShowDashboardCommunityLinks, [])
  const feedbackPointersVisible = useMemo(shouldShowDashboardFeedback, [])
  const whatsNewOnly = useMemo(dashboardShowsWhatsNewOnly, [])

  const healthQuery = useHealth(!contextDashboard, contextDashboard?.health, openRow === 'y-health')
  const health = healthQuery.data ?? contextDashboard?.health ?? CHECKING_HEALTH_SNAPSHOT
  const [documentBuild] = useState(() => typeof window === 'undefined' ? undefined : window.__CANONRY_CONFIG__?.build)
  const serviceStatus = health.apiStatus
  const displayVersion = documentBuild?.version ?? serviceStatus.version
  const updateAvailable = !whatsNewOnly ? serviceStatus.updateAvailable : undefined

  const settingsQuery = useQuery<SettingsDto>({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    enabled: isAdmin,
    staleTime: 60_000,
  })
  const connections = settingsQuery.data?.providerConnections
  const unavailable = settingsQuery.data?.providerConnectionsUnavailable
  const canReload = isAdmin && !readOnly && Boolean(unavailable || connections?.some(item => item.capabilities.reload))
  const [reloading, setReloading] = useState(false)
  const [reloadError, setReloadError] = useState<string | null>(null)

  const telemetryAllowed = isAdmin && hasExplicitBrowserApiKey() && !isPublicDemo() && !isEmbed()
  const telemetryQuery = useQuery({
    ...getApiV1TelemetryOptions({ client: heyClient }),
    enabled: telemetryAllowed,
    retry: false,
  })
  const telemetryMutation = useMutation(putApiV1TelemetryMutation())
  const telemetryEnabled = typeof telemetryQuery.data?.enabled === 'boolean' ? telemetryQuery.data.enabled : false
  const [draftTelemetry, setDraftTelemetry] = useState(telemetryEnabled)
  const [telemetryError, setTelemetryError] = useState<string | null>(null)
  useEffect(() => {
    if (typeof telemetryQuery.data?.enabled === 'boolean') {
      setDraftTelemetry(telemetryQuery.data.enabled)
    }
  }, [telemetryQuery.data?.enabled])

  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  const updateNoticeKey = `canonry:installed-update:${JSON.stringify([getPublicBase(), account?.name ?? null])}`

  const bothOk = health.apiStatus.state === 'ok' && health.workerStatus.state === 'ok'
  const checking = health.apiStatus.state === 'checking' || health.workerStatus.state === 'checking'
  const healthSummary = checking
    ? 'Checking…'
    : bothOk
      ? 'API and worker running'
      : [health.apiStatus, health.workerStatus]
          .filter(status => status.state !== 'ok')
          .map(status => `${status.label}: ${status.state === 'disabled' ? 'Disabled' : 'Needs attention'}`)
          .join(' · ')

  const helpLinks = [
    ...(resourceLinksVisible ? [{ label: 'Documentation', href: DOCS_LINKS.home }] : []),
    ...(communityLinksVisible ? [{ label: 'Discord', href: CANONRY_COMMUNITY_LINKS.discord }] : []),
    ...(resourceLinksVisible ? [{ label: 'GitHub', href: 'https://github.com/Canonry/canonry' }] : []),
    ...(communityLinksVisible ? [
      { label: 'X', href: CANONRY_COMMUNITY_LINKS.x },
      { label: 'YouTube', href: CANONRY_COMMUNITY_LINKS.youtube },
    ] : []),
  ]

  async function handleReloadConfig() {
    if (reloading) return
    setReloading(true)
    setReloadError(null)
    try {
      await reloadProviderConnections()
      forgetProviderConnectionTests(queryClient)
      await queryClient.resetQueries({ queryKey: ['settings'] })
      void invalidateProjectQueryDomain(queryClient, 'runAdmission')
      addToast('Connections reloaded from the config file', 'positive')
    } catch (cause) {
      setReloadError(extractErrorMessage(cause))
    } finally {
      setReloading(false)
    }
  }

  async function handleSaveTelemetry() {
    setTelemetryError(null)
    try {
      const result = await telemetryMutation.mutateAsync({ client: heyClient, body: { enabled: draftTelemetry } })
      queryClient.setQueryData(getApiV1TelemetryQueryKey({ client: heyClient }), result)
      addToast('Saved', 'positive')
      onToggleRow('y-use', false)
    } catch (cause) {
      setTelemetryError(extractErrorMessage(cause))
    }
  }

  return (
    <>
      <SettingSection>
        <SettingRow
          id="y-health"
          name="Health"
          value={healthSummary}
          open={openRow === 'y-health'}
          onToggle={next => onToggleRow('y-health', next)}
          buttonRef={el => registerButtonRef('y-health', el)}
        >
          {bothOk ? (
            <p>Both answered in the last minute</p>
          ) : (
            <div className="grid max-w-[640px] divide-y divide-(--line-row)">
              {[health.apiStatus, health.workerStatus].map(status => (
                <div key={status.label} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="text-copy-15-strong text-primary">{status.label}</p>
                    {status.state !== 'ok' && (
                      <p className="mt-1 whitespace-pre-line text-copy-14 text-secondary">{serviceStatusTooltip(status)}</p>
                    )}
                  </div>
                  <ToneBadge tone={toneFromService(status)} title={serviceStatusTooltip(status)}>
                    {status.state === 'ok' ? 'Healthy' : status.state === 'checking' ? 'Checking' : status.state === 'disabled' ? 'Disabled' : 'Attention'}
                  </ToneBadge>
                </div>
              ))}
            </div>
          )}
          {healthQuery.isError && (
            <Saves primaryLabel="Retry" onSave={() => { void healthQuery.refetch() }} cancel={false} />
          )}
        </SettingRow>

        <SettingRow
          id="y-version"
          name="Version"
          value={!whatsNewOnly && displayVersion && displayVersion !== 'unknown' ? displayVersion : undefined}
          open={openRow === 'y-version'}
          onToggle={next => onToggleRow('y-version', next)}
          buttonRef={el => registerButtonRef('y-version', el)}
        >
          {updateAvailable ? (
            <div className="grid gap-3">
              <p className="text-copy-15 text-secondary">
                New version v{updateAvailable.latest} available.{' '}
                <a href={updateAvailable.url} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
                  View release ↗
                </a>
              </p>
              {updateAvailable.upgradeCommand && <CopyBox value={updateAvailable.upgradeCommand} />}
            </div>
          ) : (
            <p>The newest version</p>
          )}
          <Saves primaryLabel="What’s new" onSave={() => setWhatsNewOpen(true)} cancel={false} />
        </SettingRow>

        {isAdmin && !readOnly && (
          <DashboardPasswordRow
            open={openRow === 'y-password'}
            onToggle={next => onToggleRow('y-password', next)}
            buttonRef={el => registerButtonRef('y-password', el)}
          />
        )}

        {isAdmin && (
          <SettingRow
            id="y-files"
            name="Where things are stored"
            value="On this server"
            open={openRow === 'y-files'}
            onToggle={next => onToggleRow('y-files', next)}
            buttonRef={el => registerButtonRef('y-files', el)}
          >
            <p>Settings, keys and sign-ins are in config.yaml. Everything else is in data.db. Both are in the config folder, ~/.canonry by default</p>
            <p>After you edit config.yaml by hand, read it again. That makes no calls to the AI engines</p>
            {reloadError && <p role="alert" className="text-copy-14 text-negative">{reloadError}</p>}
            {canReload && (
              <Saves
                primaryLabel={reloading ? 'Reading…' : 'Read the file again'}
                saving={reloading}
                onSave={asyncHandler(handleReloadConfig)}
                cancel={false}
              />
            )}
          </SettingRow>
        )}

        {telemetryAllowed && (
          <SettingRow
            id="y-use"
            name="Usage statistics"
            value={telemetryQuery.isPending ? 'Checking…' : telemetryEnabled ? 'On' : 'Off'}
            open={openRow === 'y-use'}
            onToggle={next => onToggleRow('y-use', next)}
            buttonRef={el => registerButtonRef('y-use', el)}
          >
            <p>Anonymous counts of what is used. They help decide what to improve, and never hold addresses, queries, answers or keys</p>
            <Ticks>
              <Tick
                label="Share usage statistics"
                checked={draftTelemetry}
                disabled={telemetryMutation.isPending}
                onChange={setDraftTelemetry}
              />
            </Ticks>
            {telemetryError && <p role="alert" className="text-copy-14 text-negative">{telemetryError}</p>}
            <Saves
              primaryLabel={telemetryMutation.isPending ? 'Saving…' : 'Save'}
              saving={telemetryMutation.isPending}
              disabled={draftTelemetry === telemetryEnabled}
              onSave={asyncHandler(handleSaveTelemetry)}
              onCancel={() => {
                setDraftTelemetry(telemetryEnabled)
                setTelemetryError(null)
                onToggleRow('y-use', false)
              }}
            />
          </SettingRow>
        )}

        {helpLinks.length > 0 && (
          <SettingRow
            id="y-help"
            name="Help and community"
            value={helpLinks.map(link => link.label).join(', ')}
            open={openRow === 'y-help'}
            onToggle={next => onToggleRow('y-help', next)}
            buttonRef={el => registerButtonRef('y-help', el)}
          >
            <div className="flex flex-wrap gap-3">
              {helpLinks.map(link => (
                <a
                  key={link.label}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                >
                  {link.label}
                </a>
              ))}
            </div>
          </SettingRow>
        )}
      </SettingSection>

      <WhatsNewDialog
        open={whatsNewOpen}
        onOpenChange={setWhatsNewOpen}
        build={{ version: displayVersion && displayVersion !== 'unknown' ? displayVersion : '8.0.0' }}
        storageKey={updateNoticeKey}
        showResourceLinks={resourceLinksVisible}
        whatsNewOnly={whatsNewOnly}
        canWrite={canWrite}
        showFeedback={feedbackPointersVisible}
      />
    </>
  )
}

export function SettingsPage() {
  const { isAdmin } = useAccount()
  const demo = isPublicDemo()
  const contextDashboard = useInitialDashboard()
  const { dashboard, settingsError, refetch } = useDashboard(undefined, { includeOverviews: false })
  const settings = dashboard?.settings ?? contextDashboard?.dashboard.settings
  const projects = (dashboard?.projects ?? contextDashboard?.dashboard.projects ?? []).map(item => item.project)

  const searchStr = useLocation({ select: location => location.searchStr })
  const hash = useLocation({ select: location => location.hash })
  const initialLocation = useMemo(() => resolveInitialLocation(searchStr, hash, isAdmin, demo), [searchStr, hash, isAdmin, demo])

  const [tab, setTab] = useState<SettingsTab>(initialLocation.tab)
  const [openRow, setOpenRow] = useState<string | null>(initialLocation.open)
  const buttonRefs = useRef(new Map<string, HTMLButtonElement | null>())
  const lastLocationKey = useRef(`${searchStr}#${hash}`)

  useEffect(() => {
    const key = `${searchStr}#${hash}`
    if (key === lastLocationKey.current) return
    lastLocationKey.current = key
    const resolved = resolveInitialLocation(searchStr, hash, isAdmin, demo)
    setTab(resolved.tab)
    setOpenRow(resolved.open)
  }, [searchStr, hash, isAdmin, demo])

  const syncUrl = useCallback((nextTab: SettingsTab, nextOpen: string | null) => {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    url.hash = ''
    url.searchParams.set('report', nextTab)
    if (nextOpen) url.searchParams.set('open', nextOpen)
    else url.searchParams.delete('open')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`)
  }, [])

  const registerButtonRef = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) buttonRefs.current.set(id, el)
    else buttonRefs.current.delete(id)
  }, [])

  const handleTabChange = (nextTab: SettingsTab) => {
    setTab(nextTab)
    setOpenRow(null)
    syncUrl(nextTab, null)
  }

  const handleToggleRow = useCallback((id: string, nextOpen: boolean) => {
    const next = nextOpen ? id : null
    setOpenRow(next)
    syncUrl(tab, next)
    if (!nextOpen) {
      queueMicrotask(() => {
        buttonRefs.current.get(id)?.focus({ preventScroll: true })
      })
    } else if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        const row = document.getElementById(id)
        if (row && typeof row.scrollIntoView === 'function') {
          row.scrollIntoView({ block: 'nearest' })
        }
        const panel = document.getElementById(`${id}-panel`)
        const firstField = panel?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
        if (firstField && !panel?.contains(document.activeElement)) {
          firstField.focus({ preventScroll: true })
        }
      })
    }
  }, [tab, syncUrl])

  const healthQuery = useHealth(!contextDashboard && Boolean(settings), contextDashboard?.health, tab === 'system' && openRow === 'y-health')
  const health = healthQuery.data ?? contextDashboard?.health ?? CHECKING_HEALTH_SNAPSHOT

  const tabOptions: SegmentedRadioOption<SettingsTab>[] = [
    ...(isAdmin ? [
      { value: 'engines', label: 'AI engines' } as const,
      { value: 'sources', label: 'Data sources' } as const,
    ] : []),
    ...(!demo ? [{ value: 'agents', label: 'Agents' } as const] : []),
    { value: 'history', label: 'Workspace changes' },
    { value: 'system', label: 'System' },
  ]

  const isRestrictedTab = !isAdmin && (tab === 'engines' || tab === 'sources')

  if ((tab === 'engines' || tab === 'sources') && isAdmin && (!settings || settings.providersKnown === false)) {
    return settingsError ? (
      <div className="page-room" role="alert">
        <p className="text-copy-15 text-primary">Could not load settings.</p>
        <Button type="button" variant="outline" className="mt-3" onClick={() => { void refetch() }}>Retry</Button>
      </div>
    ) : (
      <div className="page-room" aria-busy="true">
        <div className="skeleton-text w-32" />
      </div>
    )
  }

  return (
    <div className="page-room">
      <header className="mb-7">
        <h1 className="text-heading-30 text-primary">Settings</h1>
        <p className="mt-1 text-copy-15 text-secondary">For every project</p>
      </header>

      {(tab !== 'system' || openRow !== 'y-health') && [health.apiStatus, health.workerStatus].map(status =>
        status.state !== 'ok' && status.state !== 'checking' && status.state !== 'disabled' && (
          <div key={status.label} className="mb-4 flex flex-wrap items-baseline gap-2 text-copy-14 text-secondary">
            <ToneBadge tone={toneFromService(status)} title={serviceStatusTooltip(status)}>{status.label}</ToneBadge>
            <span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{serviceStatusTooltip(status)}</span>
          </div>
        ),
      )}

      <div className="mb-9 flex flex-wrap items-center gap-3">
        <SegmentedRadioGroup
          label="Settings"
          options={tabOptions}
          value={tab}
          onChange={handleTabChange}
        />
      </div>

      <SettingAgentProvider>
        {!isRestrictedTab && tab !== 'agents' && tab !== 'history' ? <SettingAgentIntro /> : null}
        {isRestrictedTab ? (
          <AdminOnly title="Settings">{null}</AdminOnly>
        ) : tab === 'engines' ? (
          <ProviderConnectionsSection
            projects={projects}
            openRow={openRow}
            onToggleRow={handleToggleRow}
            registerButtonRef={registerButtonRef}
          />
        ) : tab === 'sources' && settings ? (
          <DataSourcesTab
            settings={settings}
            projects={projects}
            openRow={openRow}
            onToggleRow={handleToggleRow}
            registerButtonRef={registerButtonRef}
          />
        ) : tab === 'agents' && !demo ? (
          <>
            <AgentsSettingsTab
              openRow={openRow}
              onToggleRow={handleToggleRow}
              registerButtonRef={registerButtonRef}
            />
            <ApiKeysSection
              projects={projects}
              openRow={openRow}
              onToggleRow={handleToggleRow}
              registerButtonRef={registerButtonRef}
            />
          </>
        ) : tab === 'history' ? (
          <AuditHistoryPanel />
        ) : (
          <SystemTab
            openRow={openRow}
            onToggleRow={handleToggleRow}
            registerButtonRef={registerButtonRef}
          />
        )}
      </SettingAgentProvider>
    </div>
  )
}

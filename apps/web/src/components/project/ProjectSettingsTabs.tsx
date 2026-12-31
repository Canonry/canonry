import { useEffect, useMemo, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { patchApiV1ProjectsByName } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import {
  heyClient,
  invokeWeb,
  isEmbed,
  isPublicDemo,
  type ApiProject,
  type ProjectSettingsPatch,
} from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { SettingAgentIntro, SettingAgentProvider } from '../shared/SettingAgent.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../shared/SegmentedRadioGroup.js'
import { ClientViewTab } from './ClientViewTab.js'
import { NotificationsSection } from './NotificationsSection.js'
import { ProjectConnectionsTab } from './ProjectConnectionsTab.js'
import { ProjectEngineSettingsSection } from './ProjectEngineSettingsSection.js'
import { ProjectSettingsSection } from './ProjectSettingsSection.js'
import { ScheduleSection } from './ScheduleSection.js'

export type ProjectSettingsTab = 'project' | 'checks' | 'connections' | 'alerts' | 'client'

export interface ProjectSettingsTabsProps {
  project: ApiProject
  onUpdateProject: (projectName: string, updates: ProjectSettingsPatch) => Promise<void>
  onDeleteProject?: () => Promise<void>
  hasPageTitle?: boolean
}

const HASH_TARGETS: Record<string, { tab: ProjectSettingsTab; open?: string }> = {
  project: { tab: 'project' },
  'project-details': { tab: 'project', open: 'p-name' },
  'tracking-results': { tab: 'project', open: 'p-file' },
  'delete-project': { tab: 'project', open: 'p-gone' },
  checks: { tab: 'checks' },
  'ai-checks': { tab: 'checks' },
  'answer-engines': { tab: 'checks', open: 'g-all' },
  measurement: { tab: 'checks', open: 'm-props' },
  connections: { tab: 'connections' },
  analytics: { tab: 'connections', open: 'c-ga' },
  ga4: { tab: 'connections', open: 'c-ga' },
  gsc: { tab: 'connections', open: 'c-gsc' },
  'search-console': { tab: 'connections', open: 'c-gsc' },
  bing: { tab: 'connections', open: 'c-bing' },
  gbp: { tab: 'connections', open: 'c-gbp' },
  local: { tab: 'connections', open: 'c-gbp' },
  'google-ads': { tab: 'connections', open: 'c-ads' },
  gtm: { tab: 'connections', open: 'c-gtm' },
  'server-logs': { tab: 'connections', open: 'c-logs' },
  'seo-data': { tab: 'connections', open: 'c-seo' },
  alerts: { tab: 'alerts' },
  'schedule-and-alerts': { tab: 'alerts' },
  'scheduled-runs': { tab: 'alerts' },
  'audit-scans': { tab: 'alerts', open: 't-site-audit' },
  notifications: { tab: 'alerts', open: 'w-new' },
  client: { tab: 'client' },
  'client-view': { tab: 'client' },
}

function parseTabName(raw: unknown): ProjectSettingsTab | undefined {
  if (typeof raw !== 'string') return undefined
  const key = raw.trim().toLowerCase()
  if (key === 'project' || key === 'checks' || key === 'connections' || key === 'alerts' || key === 'client') {
    return key
  }
  return HASH_TARGETS[key]?.tab
}

function resolveHashTarget(hash: string): { tab: ProjectSettingsTab; open?: string } | null {
  const cleaned = hash.replace(/^#/, '').trim().toLowerCase()
  if (!cleaned) return null
  return HASH_TARGETS[cleaned] ?? null
}

interface Selection { tab: ProjectSettingsTab; open: string | null }

/** The tab and row that the page's address names: a link such as `#ga4`, or what the last click left there. */
function addressSelection({ search, hash }: { search: unknown; hash: string }): Selection {
  const target = resolveHashTarget(hash)
  if (target) return { tab: target.tab, open: target.open ?? null }
  const { report, open } = (search ?? {}) as { report?: unknown; open?: unknown }
  return { tab: parseTabName(report) ?? 'project', open: typeof open === 'string' ? open : null }
}

export function ProjectSettingsTabs({
  project,
  onUpdateProject,
  onDeleteProject,
  hasPageTitle = false,
}: ProjectSettingsTabsProps) {
  const { canWrite } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const showOperatorTabs = canWrite && !embed && !demo

  const router = useRouter()
  const queryClient = useQueryClient()

  const [selection, setSelection] = useState(() => addressSelection(router.state.location))
  // The address decides, so Back, a reload and a link all show what it names.
  useEffect(() => router.subscribe('onResolved', () => setSelection(addressSelection(router.state.location))), [router])

  const allowed = showOperatorTabs || (selection.tab !== 'connections' && selection.tab !== 'client')
  const activeTab = allowed ? selection.tab : 'project'
  const activeOpenRow = allowed ? selection.open : null

  // Scroll an opened row into view when arriving via deep-link/hash.
  useEffect(() => {
    if (!activeOpenRow || typeof document === 'undefined') return undefined
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(activeOpenRow)?.scrollIntoView?.({ block: 'nearest' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeOpenRow, activeTab])

  const tabOptions = useMemo<readonly SegmentedRadioOption<ProjectSettingsTab>[]>(() => {
    const base: SegmentedRadioOption<ProjectSettingsTab>[] = [
      { value: 'project', label: 'Project' },
      { value: 'checks', label: 'AI checks' },
    ]
    if (showOperatorTabs) {
      base.push({ value: 'connections', label: 'Connections' })
    }
    base.push({ value: 'alerts', label: 'Schedule and alerts' })
    if (showOperatorTabs) {
      base.push({ value: 'client', label: 'Client view' })
    }
    return base
  }, [showOperatorTabs])

  /** A row opens at once. Another tab waits for the router, which asks first when typed input would be lost. */
  const select = (next: Selection) => {
    const sameTab = next.tab === activeTab
    if (sameTab) setSelection(next)
    void router.navigate({
      search: ((prev: Record<string, unknown> | undefined) => ({
        ...(prev ?? {}),
        report: next.tab === 'project' ? undefined : next.tab,
        open: next.open ?? undefined,
      })) as never,
      replace: true,
      hash: '',
      ignoreBlocker: sameTab,
    })
  }
  const handleTabChange = (tab: ProjectSettingsTab) => select({ tab, open: null })
  const handleOpenRowChange = (open: string | null) => select({ tab: activeTab, open })

  const normalizedProject = useMemo(
    () => ({
      ...project,
      displayName: project.displayName ?? project.name,
      defaultLocation: project.defaultLocation ?? null,
    }),
    [project],
  )

  return (
    <div data-project-settings className="min-w-0">
      {!hasPageTitle && (
        <header className="mb-6">
          <h2 className="text-heading-30 text-primary">Project settings</h2>
          <p className="mt-1 text-copy-15 text-secondary" data-quote="">
            {project.canonicalDomain}
          </p>
        </header>
      )}

      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <SegmentedRadioGroup
          options={tabOptions}
          value={activeTab}
          onChange={handleTabChange}
          label="Project settings sections"
        />
      </div>

      <SettingAgentProvider projectName={project.name}>
        {activeTab === 'client' ? null : <SettingAgentIntro />}
        {activeTab === 'project' ? (
          <ProjectSettingsSection
            key={project.id}
            hasPageTitle
            project={normalizedProject}
            onUpdateProject={onUpdateProject}
            onDeleteProject={onDeleteProject}
            openRowId={activeOpenRow}
            onOpenRowChange={handleOpenRowChange}
          />
        ) : activeTab === 'checks' ? (
          <ProjectEngineSettingsSection
            key={project.id}
            project={project}
            onSave={async next => {
              const updated = await invokeWeb<ApiProject>(() =>
                patchApiV1ProjectsByName({
                  client: heyClient,
                  path: { name: project.name },
                  body: {
                    providers: next.providers,
                    providerModels: next.providerModels,
                    expectedConfigRevision: next.expectedConfigRevision ?? project.configRevision,
                  },
                }),
              )
              queryClient.setQueryData(
                getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: project.name } }),
                updated,
              )
              queryClient.setQueryData<ApiProject[]>(
                getApiV1ProjectsQueryKey({ client: heyClient }),
                items => items?.map(item => (item.name === updated.name ? updated : item)),
              )
            }}
            showMeasuring
            openRowId={activeOpenRow}
            onOpenRowChange={handleOpenRowChange}
          />
        ) : activeTab === 'connections' && showOperatorTabs ? (
          <ProjectConnectionsTab
            key={project.id}
            project={project}
            onUpdateProject={onUpdateProject}
            openRowId={activeOpenRow}
            onOpenRowChange={handleOpenRowChange}
          />
        ) : activeTab === 'alerts' ? (
          <div className="grid gap-14">
            <ScheduleSection
              key={`schedule-${project.id}`}
              projectName={project.name}
              project={project}
              onUpdateProject={onUpdateProject}
              openRowId={activeOpenRow}
              onOpenRowChange={handleOpenRowChange}
            />
            <NotificationsSection
              key={`notifications-${project.id}`}
              projectName={project.name}
              project={project}
              onUpdateProject={onUpdateProject}
              openRowId={activeOpenRow}
              onOpenRowChange={handleOpenRowChange}
            />
          </div>
        ) : activeTab === 'client' && showOperatorTabs ? (
          <ClientViewTab
            key={`client-${project.id}`}
            projectName={project.name}
            openRowId={activeOpenRow}
            onOpenRowChange={handleOpenRowChange}
          />
        ) : null}
      </SettingAgentProvider>
    </div>
  )
}

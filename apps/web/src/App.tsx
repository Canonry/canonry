import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'

import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  House,
  ListChecks,
  Menu,
  Rocket,
  Search,
  Settings,
  X,
} from 'lucide-react'

import { embedProjectTabsError, formatRunErrorOneLine, RunKinds } from '@canonry/canonry-contracts'

import {
  aeroAllowedFor,
  getEmbedConfig,
  dashboardShowsWhatsNewOnly,
  isAeroPreview,
  isPublicDemo,
  heyClient,
  shouldShowDashboardAgentBar,
  shouldShowDashboardResourceLinks,
  type ApiProject,
  type ApiRun,
} from './api.js'
import { useAccount } from './contexts/account-context.js'
import {
  embedTabToRemember,
  embedTabToRestore,
  embedThemeMode,
  embedThemeStyle,
  embedViewIdForPath,
  readEmbedTabMemory,
  writeEmbedTabMemory,
} from './embed.js'
import { getApiV1ProjectsOptions, getApiV1RunsOptions } from '@canonry/canonry-api-client/react-query'
import { addToast, type ToastTone } from './lib/toast-store.js'
import {
  getRunTrackerState,
  isTerminalRunStatus,
  removeTrackedBatch,
  removeTrackedRun,
  selectStaleTrackedRuns,
  STALE_TRACKED_RUN_MS,
  subscribeRunTracker,
  summarizeBatchStatuses,
} from './lib/run-tracker-store.js'

import { Button } from './components/ui/button.js'
import { BrandLockup } from './components/shared/BrandLockup.js'
import { Drawer } from './components/layout/Drawer.js'
import { AccountMenu } from './components/layout/AccountMenu.js'
import { EditMenuPanel } from './components/layout/EditMenuPanel.js'
import { JobLine } from './components/layout/JobLine.js'
import { SearchPanel } from './components/layout/SearchPanel.js'
import { ProjectSidebarLinks, projectNavigation, sectionIcons } from './components/layout/ProjectSidebarLinks.js'
import { TrackedProjects, type ProjectScroll, type ProjectSearch } from './components/layout/TrackedProjects.js'
import { resolveProjectNameFromPathname } from './lib/project-route.js'
import { useDashboardOverview as useDashboard } from './queries/use-dashboard-overview.js'
import { useDrawer } from './hooks/use-drawer.js'
import { ProjectNavigationSlot, useInitialDashboard, WorkspaceProjectName } from './contexts/dashboard-context.js'
import { Toaster } from './components/layout/Toaster.js'
import { DemoNotice } from './components/layout/DemoNotice.js'
import { DOCS_LINKS } from './lib/docs-links.js'
import { readFeatureTour, subscribeFeatureTour } from './lib/feature-tour.js'
import { RUNS_STALE_MS } from './queries/query-client.js'
import { invalidateQueriesForRunKind } from './queries/run-invalidations.js'
import { formatTrackedRunKind } from './lib/run-labels.js'

import { Outlet, Link, lazyRouteComponent, useLocation, useNavigate } from '@tanstack/react-router'

const AeroBarHost = lazyRouteComponent(() => import('./components/shared/AeroBar.js'), 'AeroBarHost')
const EvidenceDrawer = lazyRouteComponent(() => import('./components/layout/EvidenceDetailModal.js'), 'EvidenceDrawer')
const AnswerMarkdown = lazyRouteComponent(() => import('./components/shared/AnswerMarkdown.js'), 'AnswerMarkdown')
const FeatureTour = lazyRouteComponent(() => import('./components/setup/FeatureTour.js'), 'FeatureTour')

/** The shortcut of Search, as this computer writes it. */
const SEARCH_KEYS = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'

/** The server-rendered fixtures cannot wait for a suspended drawer or agent bar. */
export function preloadShellDetails() {
  return Promise.all([AeroBarHost.preload?.(), EvidenceDrawer.preload?.(), AnswerMarkdown.preload?.()])
}

function terminalToneForRun(status: string): ToastTone {
  if (status === 'completed') return 'positive'
  if (status === 'partial') return 'caution'
  return 'negative'
}

function terminalTitleForRun(run: ApiRun) {
  const kindLabel = formatTrackedRunKind(run.kind)
  if (run.status === 'completed') return `${kindLabel} completed`
  if (run.status === 'partial') return `${kindLabel} completed with partial results`
  if (run.status === 'cancelled') return `${kindLabel} cancelled`
  return `${kindLabel} failed`
}

function terminalDetailForRun(run: ApiRun, projectLabel: string) {
  if (run.error) {
    return `${projectLabel}: ${formatRunErrorOneLine(run.error)}`
  }
  if (run.location) {
    return `${projectLabel} · ${run.location}`
  }
  return projectLabel
}

function resolveProjectLabel(projectId: string, trackedLabel: string | undefined, projects: ApiProject[]) {
  if (trackedLabel) return trackedLabel
  const project = projects.find((candidate) => candidate.id === projectId)
  return project?.displayName || project?.name || projectId
}

function batchDetail(summary: ReturnType<typeof summarizeBatchStatuses>, skippedCount: number) {
  const parts = [
    summary.completed > 0 ? `${summary.completed} completed` : null,
    summary.partial > 0 ? `${summary.partial} partial` : null,
    summary.failed > 0 ? `${summary.failed} failed` : null,
    summary.cancelled > 0 ? `${summary.cancelled} cancelled` : null,
    skippedCount > 0 ? `${skippedCount} skipped at queue time` : null,
  ].filter(Boolean)

  return parts.join(', ')
}

function batchTone(summary: ReturnType<typeof summarizeBatchStatuses>): ToastTone {
  if (summary.failed > 0 || summary.cancelled > 0) return 'negative'
  if (summary.partial > 0) return 'caution'
  return 'positive'
}

/**
 * The /setup crumb names the page as its heading does: adding a project, one
 * project's setup, or setup itself (the first setup and the legacy wizard).
 */
function setupBreadcrumb(
  search: { project?: string; setupProject?: string; onboarding?: string; experience?: string },
  projectCount: number,
): string {
  if (search.experience === 'legacy') return 'Setup'
  if (search.project ?? search.setupProject) return search.onboarding === undefined ? 'Project setup' : 'Setup'
  return search.experience === 'platform' && projectCount > 0 ? 'Add a project' : 'Setup'
}

export function RunNotificationObserver() {
  const queryClient = useQueryClient()
  const trackedState = useSyncExternalStore(subscribeRunTracker, getRunTrackerState, getRunTrackerState)
  const hasPendingTracking = Object.keys(trackedState.runs).length > 0 || Object.keys(trackedState.batches).length > 0
  const runsQuery = useQuery({
    ...getApiV1RunsOptions({ client: heyClient }),
    // Keep notification polling live whenever this browser session is tracking runs,
    // even if the app was bootstrapped with initial dashboard context.
    enabled: hasPendingTracking,
    staleTime: RUNS_STALE_MS,
    refetchInterval: 3000,
  })
  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: hasPendingTracking,
  })
  const prevStatusesRef = useRef<Record<string, string>>({})
  const refetchRuns = useCallback(() => {
    void runsQuery.refetch()
  }, [runsQuery.refetch])

  useEffect(() => {
    if (!hasPendingTracking) return
    refetchRuns()
  }, [hasPendingTracking, refetchRuns])

  useEffect(() => {
    if (!hasPendingTracking || typeof window === 'undefined') return

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refetchRuns()
      }
    }

    window.addEventListener('focus', refetchRuns)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('focus', refetchRuns)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [hasPendingTracking, refetchRuns])

  useEffect(() => {
    const runs = runsQuery.data ?? []
    const projects = projectsQuery.data ?? []
    const runsById = Object.fromEntries(runs.map((run) => [run.id, run]))
    const nextStatuses = Object.fromEntries(runs.map((run) => [run.id, run.status]))

    for (const trackedRun of Object.values(trackedState.runs)) {
      const run = runsById[trackedRun.runId]
      if (!run || !isTerminalRunStatus(run.status)) continue

      const previousStatus = prevStatusesRef.current[run.id] ?? trackedRun.lastAnnouncedStatus
      if (previousStatus === run.status) continue

      const project = projects.find((candidate) => candidate.id === run.projectId)
      const projectName = project?.name ?? trackedRun.projectName
      if (projectName) {
        invalidateQueriesForRunKind(queryClient, run.kind, projectName)
      }

      if (trackedRun.sourceAction === 'run-all') {
        removeTrackedRun(run.id)
        continue
      }

      const projectLabel = resolveProjectLabel(run.projectId, trackedRun.projectLabel, projects)
      addToast({
        title: terminalTitleForRun(run),
        detail: terminalDetailForRun(run, projectLabel),
        tone: terminalToneForRun(run.status),
        dedupeKey: `run:${run.id}`,
        dedupeMode: 'replace',
        cta: run.kind === RunKinds['seo-sync'] && projectName
          ? { label: 'View refresh', intent: 'view-seo-refresh', projectName, runId: run.id }
          : { label: 'View run', intent: 'open-run-drawer', runId: run.id },
      })
      removeTrackedRun(run.id)
    }

    // Give up on tracked runs that have aged out of the capped GET /runs window
    // (see STALE_TRACKED_RUN_MS). Such a run never reappears, so the loop above
    // never sees it reach a terminal status and its trigger button would wedge
    // on "Syncing…"/"Running…" forever. Only reconcile once /runs has actually
    // loaded (`data` defined), so a not-yet-loaded list is never misread as
    // "absent"; the TTL additionally protects a just-queued run that hasn't hit
    // the list yet. Refresh the kind's queries with whatever is current, then
    // drop the tracked run so its button re-enables.
    if (runsQuery.data !== undefined) {
      const presentRunIds = new Set(runs.map((r) => r.id))
      const staleRuns = selectStaleTrackedRuns(
        Object.values(trackedState.runs),
        presentRunIds,
        Date.now(),
        STALE_TRACKED_RUN_MS,
      )
      for (const trackedRun of staleRuns) {
        const project = projects.find((candidate) => candidate.id === trackedRun.projectId)
        const projectName = project?.name ?? trackedRun.projectName
        if (projectName) {
          invalidateQueriesForRunKind(queryClient, trackedRun.kind, projectName)
        }
        if (trackedRun.sourceAction !== 'run-all') {
          addToast({
            title: `${formatTrackedRunKind(trackedRun.kind)} status unavailable`,
            detail: resolveProjectLabel(trackedRun.projectId, trackedRun.projectLabel, projects),
            tone: 'neutral',
            dedupeKey: `run-stale:${trackedRun.runId}`,
            dedupeMode: 'replace',
          })
        }
        removeTrackedRun(trackedRun.runId)
      }
    }

    for (const batch of Object.values(trackedState.batches)) {
      const summary = summarizeBatchStatuses(batch.runIds, runsById)
      if (!summary.finished) continue

      addToast({
        title: 'Run-all batch finished',
        detail: batchDetail(summary, batch.skippedCount),
        tone: batchTone(summary),
        dedupeKey: `batch:${batch.batchId}`,
        dedupeMode: 'replace',
        cta: {
          label: 'View runs',
          intent: 'go-to-runs',
        },
      })
      removeTrackedBatch(batch.batchId)
    }

    prevStatusesRef.current = nextStatuses
  }, [projectsQuery.data, runsQuery.data, trackedState, queryClient])

  return null
}

/* ────────────────────────────────────────────
   Root layout — renders the shell + <Outlet />
   ──────────────────────────────────────────── */

// The project header may wrap with large type or a narrow viewport.
// Report controls stick directly below it. Embeds have no header.
function measureTopbar(header: HTMLElement | null) {
  const area = header?.parentElement
  if (!area || !header || typeof ResizeObserver === 'undefined') return
  const update = () => area.style.setProperty('--topbar-height', `${header.offsetHeight}px`)
  const observer = new ResizeObserver(update)
  update()
  observer.observe(header)
  return () => {
    observer.disconnect()
    area.style.removeProperty('--topbar-height')
  }
}

export function RootLayout() {
  // ── Who is signed in ──
  const { account, canWrite, isAdmin } = useAccount()

  // ── Context-based initial data (tests inject via DashboardProvider) ──
  const contextDashboard = useInitialDashboard()
  const embed = useMemo(() => getEmbedConfig(), [])
  const deploymentServesAgentBar = useMemo(shouldShowDashboardAgentBar, [])
  const agentBarVisible = isAeroPreview() || (deploymentServesAgentBar && aeroAllowedFor({ isAdmin, account }))
  const whatsNewOnly = useMemo(dashboardShowsWhatsNewOnly, [])

  const location = useLocation()
  const navigate = useNavigate()
  const embedTabRestored = useRef(false)
  useEffect(() => {
    if (!embed) return
    if (!embedTabRestored.current) {
      embedTabRestored.current = true
      const target = embedTabToRestore(location.pathname, readEmbedTabMemory())
      if (target) {
        void navigate({ to: target, replace: true })
        return
      }
    }
    writeEmbedTabMemory(embedTabToRemember(location.pathname))
  }, [embed, location.pathname, navigate])

  const { dashboard, isLoading, isError, refetch: refreshData } = useDashboard(undefined, {
    includeSettings: false,
    includeOverviews: false,
    pauseProjectPolling: location.pathname === '/setup',
  })
  const [pageShown, setPageShown] = useState(!isLoading)
  useEffect(() => {
    if (!isLoading) setPageShown(true)
  }, [isLoading])
  const [documentBuild] = useState(() => typeof window === 'undefined' ? undefined : window.__CANONRY_CONFIG__?.build)

  // ── Router state (Read Answer sheet only; ?runId= is handled inline on /runs) ──
  const { evidenceId, evidenceTab, closeDrawer } = useDrawer()
  const detailOpener = useRef<HTMLElement | null>(null)
  const openDetailId = useRef(evidenceId)
  useLayoutEffect(() => {
    if (evidenceId && !openDetailId.current) {
      const focused = document.activeElement
      detailOpener.current = focused instanceof HTMLElement && focused !== document.body ? focused : null
    }
    openDetailId.current = evidenceId
  }, [evidenceId])
  const restoreDetailFocus = () => {
    if (!openDetailId.current && detailOpener.current?.isConnected) detailOpener.current.focus()
  }

  // ── UI state ──
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [editMenuOpen, setEditMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const tourOpen = useSyncExternalStore(subscribeFeatureTour, readFeatureTour, readFeatureTour) !== null
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [projectSlot, setProjectSlot] = useState<HTMLDivElement | null>(null)
  const [closedMobileSlot, setClosedMobileSlot] = useState<HTMLDivElement | null>(null)
  const [layout, setLayout] = useState<'desktop' | 'mobile' | null>(null)
  const desktop = layout === 'desktop'
  const mobileLayout = layout === 'mobile'
  useLayoutEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(min-width: 64rem)')
    const resize = () => {
      setLayout(media.matches ? 'desktop' : 'mobile')
      if (media.matches) setMobileNavOpen(false)
    }
    resize()
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])
  const projectScroll = useRef<ProjectScroll | null>(null)
  const projectSearch = useRef<ProjectSearch>(null)
  const mobilePickerOpener = useRef<HTMLButtonElement | null>(null)
  const [projectsCollapsed, setProjectsCollapsed] = useState(() => {
    try { return window.localStorage.getItem('canonry:projectsCollapsed') === 'true' } catch { return false }
  })
  function toggleProjects() {
    setProjectsCollapsed(!projectsCollapsed)
    try {
      window.localStorage.setItem('canonry:projectsCollapsed', String(!projectsCollapsed))
    } catch {
      // Storage unavailable.
    }
  }

  // Close mobile nav on navigation
  useEffect(() => {
    setMobileNavOpen(false)
  }, [location.pathname])

  // Escape key closes Read Answer sheet
  useEffect(() => {
    if (typeof window === 'undefined' || mobileNavOpen || !evidenceId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void closeDrawer()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [evidenceId, closeDrawer, mobileNavOpen])

  const safeDashboard = dashboard ?? contextDashboard?.dashboard ?? null

  const isSetupRoute = location.pathname === '/setup'
  const isEmptySetup = isSetupRoute
    && safeDashboard !== null
    && safeDashboard.portfolioOverview.projects.length === 0
  const isExplicitFirstRunSetup = isSetupRoute
    && (location.search.onboarding === 'site-health'
      || location.search.onboarding === 'first-run'
      || location.search.onboarding === 'complete')
  const [firstRunSetupLatched, setFirstRunSetupLatched] = useState(isEmptySetup)
  useEffect(() => {
    if (!isSetupRoute) {
      setFirstRunSetupLatched(false)
    } else if (isEmptySetup) {
      setFirstRunSetupLatched(true)
    }
  }, [isEmptySetup, isSetupRoute])
  const isSetupReadinessUnknown = isSetupRoute && safeDashboard === null
  const isFocusedSetup = isSetupRoute
    && (isExplicitFirstRunSetup || isEmptySetup || firstRunSetupLatched || isSetupReadinessUnknown)
  const focusSetup = isFocusedSetup || (isSetupRoute && location.search.experience === 'platform')
  const shellModifier = focusSetup ? 'app-shell-sidebar-hidden' : ''

  const currentProjectName = useMemo(
    () => resolveProjectNameFromPathname(location.pathname, safeDashboard),
    [location.pathname, safeDashboard],
  )
  const [lastProjectId, setLastProjectId] = useState<string | null>(null)
  // Setup names its project in the search, not in the path.
  const namedProject = currentProjectName ?? (isSetupRoute ? location.search.project ?? location.search.setupProject : undefined)
  const projectIndex = safeDashboard?.projects.findIndex(({ project }) =>
    namedProject ? project.name === namedProject : project.id === lastProjectId) ?? -1
  const sidebarIndex = currentProjectName ? projectIndex : Math.max(0, projectIndex)
  const routeProject = currentProjectName ? safeDashboard?.projects[projectIndex]?.project : undefined
  const mobileProject = mobileLayout && !focusSetup ? routeProject : undefined
  const sidebarProject = desktop && !focusSetup ? safeDashboard?.projects[sidebarIndex]?.project : undefined
  const fallbackProjectName = safeDashboard?.projects[sidebarIndex]?.project.name ?? safeDashboard?.projects[0]?.project.name ?? null
  const namedProjectId = namedProject ? safeDashboard?.projects[projectIndex]?.project.id : undefined
  useEffect(() => {
    if (namedProjectId) setLastProjectId(namedProjectId)
  }, [namedProjectId])

  // Derive breadcrumb label from current location
  const breadcrumbLabel = (() => {
    const path = location.pathname
    if (path === '/') return 'Overview'
    if (path === '/projects') return 'Projects'
    if (path === '/runs') return 'Runs'
    if (path === '/history') return 'History'
    if (path === '/settings') return 'Settings'
    if (path === '/setup') return setupBreadcrumb(location.search, safeDashboard?.projects.length ?? 0)
    if (path === '/agent-setup') return 'Agent setup'
    if (path === '/backlinks') return 'Backlink data'
    if (path === '/traffic') return 'Traffic sources'
    if (path.startsWith('/traffic/')) return 'Traffic sources'
    if (path.startsWith('/projects/')) {
      return routeProject?.displayName || currentProjectName || 'Projects'
    }
    return 'Not found'
  })()

  const editMenuProject = sidebarProject ?? safeDashboard?.projects[0]?.project
  const editMenuItems = useMemo(() => {
    if (!editMenuProject || embed) return []
    const nav = projectNavigation(editMenuProject.name, { account, canWrite })
    return [...nav.items, ...nav.overflowItems]
      .filter(item => item.key !== 'settings')
      .map(item => ({ key: item.key, label: item.label, icon: sectionIcons[item.key] ?? House }))
  }, [account, canWrite, editMenuProject, embed])

  // When set, render chromeless: only the requested view,
  // with NO sidebar / topbar / mobile nav / footer / drawers / run observer /
  // toaster / AeroBar. The view allowlist is a presentational gate — a
  // non-allowlisted route renders an unavailable state instead of the page, so
  // surfaces like /settings are never reachable inside the iframe. Placed after
  // every hook above so the Rules of Hooks hold on both render paths.
  if (embed) {
    const projectTabsError = embedProjectTabsError(embed.projectTabs)
    const viewAllowed = !embed.views || embed.views.includes(embedViewIdForPath(location.pathname))
    return (
      <div
        className="app-shell app-shell-embed"
        data-theme={embedThemeMode(embed.theme)}
        style={embedThemeStyle(embed.theme)}
      >
        <a className="skip-link" href="#content">
          Skip to content
        </a>
        <main id="content" className="page-shell">
          {projectTabsError ? (
            <div className="embed-view-unavailable" role="status">
              This embed uses the retired Report tab. Update its allowed tabs to show AI Visibility.
            </div>
          ) : viewAllowed ? (
            <Outlet />
          ) : (
            <div className="embed-view-unavailable" role="status">
              This view is not available in embed mode.
            </div>
          )}
        </main>
      </div>
    )
  }

  const navigationVersion = whatsNewOnly ? undefined : documentBuild?.version
  const loadingAnswer = evidenceId ? (
    <Drawer open title="Loading answer" subtitle="Query evidence" onClose={closeDrawer} onClosed={restoreDetailFocus}>
      <p role="status" className="text-copy-14 text-secondary">Loading answer…</p>
    </Drawer>
  ) : null

  const closeMobileNav = () => setMobileNavOpen(false)
  const navigation = (mobile: boolean) => {
    const compact = mobile ? mobileProject : sidebarProject
    return (
      <div className="sidebar-nav">
        <nav aria-label="Dashboard" className="sidebar-destinations">
          <div className="sidebar-group">
            {isFocusedSetup && <Link to="/setup" search={location.search} onClick={mobile ? closeMobileNav : undefined} className="sidebar-link sidebar-link-active" aria-current="page"><Rocket className="sidebar-icon" />Setup</Link>}
            <Link to="/" onClick={mobile ? closeMobileNav : undefined} className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }} activeOptions={{ exact: true, includeSearch: false }}>
              <House className="sidebar-icon" />Overview
            </Link>
            {!isFocusedSetup && <Link to="/runs" onClick={mobile ? closeMobileNav : undefined} className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }} activeOptions={{ exact: true, includeSearch: false }}>
              <ListChecks className="sidebar-icon" />Runs
            </Link>}
          </div>
        </nav>
        {safeDashboard ? (
          safeDashboard.projects.length > 0 && (
            <TrackedProjects projects={safeDashboard.projects} currentProjectName={currentProjectName}
              compactIndex={compact ? sidebarIndex : undefined}
              searchRef={compact ? projectSearch : undefined}
              collapsed={projectsCollapsed} onToggle={toggleProjects} scrollPosition={projectScroll} />
          )
        ) : isError || pageShown ? (
          <div className="tracked-projects items-start gap-2 px-2">
            <p role="status" className="text-copy-13 text-secondary">Could not load projects.</p>
            <Button type="button" size="sm" variant="secondary" aria-disabled={isLoading}
              onClick={() => { if (!isLoading) void refreshData() }}>
              {isLoading ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        ) : (
          <div className="tracked-projects" aria-busy="true">
            <p className="px-2 py-2 text-label-13-strong text-secondary">Tracked projects</p>
            {[1, 2, 3].map(i => (
              <div key={i} className="sidebar-skeleton-item"><span className="skeleton-text flex-1" /></div>
            ))}
          </div>
        )}
        {(mobile ? mobileLayout : desktop) && currentProjectName && <div ref={setProjectSlot} className="shrink-0 empty:hidden" />}
        {!mobile && sidebarProject && !currentProjectName &&
          <ProjectSidebarLinks {...projectNavigation(sidebarProject.name, { account, canWrite })} />}
        <div className="sidebar-group sidebar-foot mt-auto shrink-0 pt-5">
          {isAdmin && <Link to="/settings" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }}>
            <Settings className="sidebar-icon" />Settings
          </Link>}
          {shouldShowDashboardResourceLinks() && <a href={DOCS_LINKS.home} target="_blank" rel="noopener noreferrer" className="sidebar-link">
            <BookOpen className="sidebar-icon" aria-hidden="true" />Docs<ArrowUpRight className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
          </a>}
          <AccountMenu mobile={mobile} onEditMenu={() => setEditMenuOpen(true)} />
        </div>
      </div>
    )
  }
  const menuTrigger = (
    <Dialog.Trigger asChild>
      <Button className={focusSetup ? 'size-11' : 'size-11 shrink-0 lg:hidden'}
        variant="ghost" size="icon" type="button" aria-label="Open navigation">
        <Menu className="size-[19px]" aria-hidden="true" />
      </Button>
    </Dialog.Trigger>
  )
  const mobileContext = location.pathname === '/' ? 'Overview' : location.pathname === '/settings' ? 'Settings' : breadcrumbLabel

  return (
    <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
    <a className="skip-link" href="#content">
      Skip to content
    </a>
    <DemoNotice />
    <div className={`app-shell ${shellModifier}${isPublicDemo() ? ' app-shell-demo' : ''}`}>

      {/* ── Sidebar (desktop) ── */}
      {!mobileLayout && !focusSetup && (
      <aside id="desktop-sidebar" className="sidebar" aria-label="Primary navigation">
        <div className="sidebar-brand">
          <BrandLockup version={navigationVersion} />
        </div>

        {navigation(false)}
      </aside>
      )}

      {/* ── Main area ── */}
      <div className="main-area">
        {mobileLayout && currentProjectName && <div hidden ref={setClosedMobileSlot} />}
        {/* Topbar (72px: crumb + JobLine + Search + Ask Aero) */}
        <header className="topbar" ref={measureTopbar}>
          <div className={focusSetup ? 'topbar-left' : 'topbar-left max-lg:min-w-28 max-lg:flex-1'}>
            {focusSetup ? <BrandLockup compact /> : (
              <div className="-ml-1.5 flex min-w-0 items-center gap-1 lg:hidden">
                {menuTrigger}
                {mobileProject ? (
                  <Button variant="ghost" size="sm" className="min-w-0 gap-1 px-1 text-label-12-strong text-strong"
                    aria-label={`Switch project from ${breadcrumbLabel}`} aria-haspopup="dialog" onClick={event => {
                      mobilePickerOpener.current = event.currentTarget
                      setMobileNavOpen(true)
                    }}>
                    <span className="truncate">{breadcrumbLabel}</span><ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                  </Button>
                ) : mobileLayout && <span className="truncate text-label-13-strong text-strong">{mobileContext}</span>}
              </div>
            )}
            <nav className="breadcrumb" aria-label="Breadcrumb">
              {location.pathname === '/' ? null : (
                <>
                  <Link to="/">
                    Overview
                  </Link>
                  <ChevronRight className="breadcrumb-sep size-3" />
                </>
              )}
              {sidebarProject && currentProjectName ? (
                <Button size="sm" variant="ghost" className="min-w-0 gap-1.5 px-1 text-label-13-strong"
                  aria-label={`Switch project from ${breadcrumbLabel}`} onClick={event => projectSearch.current?.open(event.currentTarget)}>
                  <span className="breadcrumb-current">{breadcrumbLabel}</span><ChevronDown className="size-3.5 shrink-0" />
                </Button>
              ) : <span className="breadcrumb-current">{breadcrumbLabel}</span>}
            </nav>
          </div>

          <div className="topbar-actions">
            {!focusSetup && <JobLine projectId={routeProject?.id ?? null} />}
            {!focusSetup && (
              <Button
                ref={searchTriggerRef}
                variant="ghost"
                size="sm"
                type="button"
                className="gap-2 text-secondary hover:text-primary"
                aria-label="Search"
                aria-keyshortcuts="Meta+K Control+K"
                onClick={() => setSearchOpen(true)}
              >
                <Search className="size-4" aria-hidden="true" />
                <span className="hidden sm:inline">Search</span>
                <kbd className="hidden font-sans text-label-13 text-secondary sm:inline pointer-coarse:hidden" aria-hidden="true">{SEARCH_KEYS}</kbd>
              </Button>
            )}
            {agentBarVisible && !focusSetup ? (
              <Suspense fallback={null}>
                <AeroBarHost fallbackProjectName={fallbackProjectName} />
              </Suspense>
            ) : null}
            {focusSetup && safeDashboard && safeDashboard.projects.length > 0 && (
              <Button asChild variant="ghost" size="sm"><Link to="/">Exit setup</Link></Button>
            )}
            {focusSetup && menuTrigger}
          </div>
        </header>

        {/* Mobile nav overlay */}
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40" />
          <Dialog.Content className="mobile-nav" aria-describedby={undefined}
            onEscapeKeyDown={event => {
              // Radix handles Escape during capture. Let an expanded picker
              // or disclosure close and return focus before dismissing the menu.
              if (event.target instanceof Element && event.target.closest('details[open], [data-project-picker-open]')) {
                event.preventDefault()
              }
            }}
            onOpenAutoFocus={event => {
              if (!mobilePickerOpener.current || !projectSearch.current) return
              event.preventDefault()
              projectSearch.current.open()
            }}
            onCloseAutoFocus={event => {
              const opener = mobilePickerOpener.current
              mobilePickerOpener.current = null
              if (!opener?.isConnected) return
              event.preventDefault()
              opener.focus()
            }}>
          <Dialog.Title className="sr-only">Navigation</Dialog.Title>
          <Dialog.Close asChild>
          <Button
            className="mobile-nav-close size-11"
            variant="ghost"
            size="icon"
            type="button"
          >
            <X className="size-5" />
            <span className="sr-only">Close navigation</span>
          </Button>
          </Dialog.Close>
          {navigation(true)}
          </Dialog.Content>
        </Dialog.Portal>

        {/* Page content */}
        <main
          id="content"
          className="page-shell"
        >
          {isLoading && !contextDashboard && !pageShown ? (
            <div className="page-skeleton">
              <div className="page-skeleton-header">
                <div className="skeleton-text h-6 w-40" />
                <div className="skeleton-text-sm w-72" />
              </div>
              <div className="page-skeleton-grid">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="page-skeleton-card">
                    <div className="skeleton-text w-24" />
                    <div className="skeleton-text w-full" />
                    <div className="skeleton-text-sm w-3/4" />
                  </div>
                ))}
              </div>
              <div className="page-skeleton-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                {[1, 2].map((i) => (
                  <div key={i} className="page-skeleton-card">
                    <div className="skeleton-text w-20" />
                    <div className="space-y-2">
                      {[1, 2, 3].map((j) => (
                        <div key={j} className="skeleton-text-sm w-full" />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <WorkspaceProjectName value={safeDashboard?.projects[sidebarIndex]?.project.name}>
              <ProjectNavigationSlot value={projectSlot ?? closedMobileSlot}><Outlet /></ProjectNavigationSlot>
            </WorkspaceProjectName>
          )}
        </main>
      </div>

      {/* ── Overlays ── */}
      {!focusSetup && (
        <>
          <SearchPanel
            open={searchOpen}
            onOpenChange={setSearchOpen}
            projects={safeDashboard?.projects}
            currentProjectName={currentProjectName}
            activeProject={routeProject ?? sidebarProject ?? null}
            returnFocusTo={searchTriggerRef}
          />
          <EditMenuPanel
            open={editMenuOpen}
            onOpenChange={setEditMenuOpen}
            availableItems={editMenuItems}
          />
        </>
      )}

      {evidenceId ? (
        <Suspense fallback={loadingAnswer}>
          <EvidenceDrawer
            key={JSON.stringify([evidenceId, evidenceTab])}
            initialTab={evidenceTab}
            evidenceId={evidenceId}
            projectName={currentProjectName}
            dashboard={safeDashboard}
            loading={loadingAnswer}
            onClose={closeDrawer}
            onClosed={restoreDetailFocus}
          />
        </Suspense>
      ) : null}

      <RunNotificationObserver />
      {tourOpen && <Suspense fallback={null}><FeatureTour /></Suspense>}
      <Toaster />
    </div>
    </Dialog.Root>
  )
}

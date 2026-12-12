import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'

import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  History as HistoryIcon,
  House,
  ListChecks,
  Link2,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radar,
  Rocket,
  Search,
  Settings,
  Terminal,
  X,
} from 'lucide-react'

import { CitationStates, formatModelName, openRouterRouteModel, RunKinds, RunStatuses, embedProjectTabsError, formatRunErrorOneLine } from '@canonry/canonry-contracts'

import { asyncHandler } from './lib/async-handler.js'
import { ANSWER_CITATION_LABEL, formatErrorLog } from './lib/format-helpers.js'
import { viewerRoleLabel,
  aeroAllowedFor,
  getEmbedConfig,
  getPublicBase,
  dashboardShowsWhatsNewOnly,
  isAeroPreview,
  isPublicDemo,
  heyClient,
  shouldShowDashboardAgentBar,
  shouldShowDashboardCommunityLinks,
  shouldShowDashboardFeedback,
  shouldShowDashboardResourceLinks,
  shouldShowDashboardUpdateNotification,
  signOutOfAccount,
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
import { Badge } from './components/ui/badge.js'
import { BrandLockup } from './components/shared/BrandLockup.js'
import { ProviderBadge } from './components/shared/ProviderBadge.js'
import { ThemeSelector } from './components/shared/ThemeSelector.js'
import { StatusBadge } from './components/shared/StatusBadge.js'
import { Drawer } from './components/layout/Drawer.js'
import { ProjectSidebarLinks, SidebarMore, projectNavigation } from './components/layout/ProjectSidebarLinks.js'
import { TrackedProjects, type ProjectScroll, type ProjectSearch } from './components/layout/TrackedProjects.js'
import { FooterLinks } from './components/layout/FooterLinks.js'
import { SourceLink } from './components/shared/SourceLink.js'
import { resolveProjectNameFromPathname } from './lib/project-route.js'
import { findEvidenceForModal, findRunById } from './mock-data.js'
import { useDashboardOverview as useDashboard } from './queries/use-dashboard-overview.js'
import { useProjectDashboard } from './queries/use-project-dashboard.js'
import { useHealth } from './queries/use-health.js'
import { useRunDetail } from './queries/use-run-detail.js'
import { useDrawer } from './hooks/use-drawer.js'
import { ProjectNavigationSlot, useInitialDashboard, WorkspaceProjectName } from './contexts/dashboard-context.js'
import { Toaster } from './components/layout/Toaster.js'
import { AvailableUpdateBadge, ReleaseNotesBadge } from './components/layout/ReleaseNotesBadge.js'
import { DemoNotice } from './components/layout/DemoNotice.js'
import { TaskCenter } from './components/layout/TaskCenter.js'
import { RUNS_STALE_MS } from './queries/query-client.js'
import { invalidateQueriesForRunKind } from './queries/run-invalidations.js'
import { formatTrackedRunKind } from './lib/run-labels.js'
import { toRunListItem } from './build-dashboard.js'

import { Outlet, Link, lazyRouteComponent, useLocation, useNavigate } from '@tanstack/react-router'

const AeroBarHost = lazyRouteComponent(() => import('./components/shared/AeroBar.js'), 'AeroBarHost')
const EvidenceDetailModal = lazyRouteComponent(() => import('./components/layout/EvidenceDetailModal.js'), 'EvidenceDetailModal')
const AnswerMarkdown = lazyRouteComponent(() => import('./components/shared/AnswerMarkdown.js'), 'AnswerMarkdown')

/** The server-rendered fixtures cannot wait for a suspended drawer or agent bar. */
export function preloadShellDetails() {
  return Promise.all([AeroBarHost.preload?.(), EvidenceDetailModal.preload?.(), AnswerMarkdown.preload?.()])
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
  // Full access on an install with no accounts, which is what every screen
  // already assumed before accounts existed.
  const { account, canWrite, isAdmin } = useAccount()

  // ── Context-based initial data (tests inject via DashboardProvider) ──
  const contextDashboard = useInitialDashboard()
  // Read-only embed mode (#716). The injected config is fixed for the page lifetime.
  const embed = useMemo(() => getEmbedConfig(), [])
  const resourceLinksVisible = useMemo(shouldShowDashboardResourceLinks, [])
  const feedbackPointersVisible = useMemo(shouldShowDashboardFeedback, [])
  const communityLinksVisible = useMemo(shouldShowDashboardCommunityLinks, [])
  const deploymentServesAgentBar = useMemo(shouldShowDashboardAgentBar, [])
  // Two independent conditions: the deployment still serves the agent at all,
  // and this account may use it: an administrator, or a signed-in viewer on an
  // install that opened Aero to viewers.
  // The public demo has neither, and shows the bar as a scripted preview.
  const agentBarVisible = isAeroPreview() || (deploymentServesAgentBar && aeroAllowedFor({ isAdmin, account }))
  const updateNotificationVisible = useMemo(shouldShowDashboardUpdateNotification, []) && !isPublicDemo()
  const whatsNewOnly = useMemo(dashboardShowsWhatsNewOnly, [])

  // Router state is also a data-fetching input: setup owns the project-create
  // mutation and invalidates the list itself, so the global zero-project poll
  // would only duplicate that request every two seconds while the form is open.
  const location = useLocation()

  // The host page re-loads an embedded dashboard every few minutes to refresh its
  // access, and each reload lands on the project's first tab. Reopen the tab the
  // client was on, then keep remembering where they are.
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

  // ── Data fetching via TanStack Query ──
  const { dashboard, isLoading, isError, refetch: refreshData } = useDashboard(undefined, {
    // The sidebar needs project identities. Pages own their settings and analytics.
    includeSettings: false,
    includeOverviews: false,
    pauseProjectPolling: location.pathname === '/setup',
  })
  // Once a page has rendered, keep it mounted. A project list that failed to
  // load retries through `pending`, and swapping the page back for the shell
  // skeleton remounted it, whose mount retried the read at once: a request
  // loop that never let the page show its own error state.
  const [pageShown, setPageShown] = useState(!isLoading)
  useEffect(() => {
    if (!isLoading) setPageShown(true)
  }, [isLoading])
  const [documentBuild] = useState(() => typeof window === 'undefined' ? undefined : window.__CANONRY_CONFIG__?.build)
  const showAvailableUpdates = updateNotificationVisible && !whatsNewOnly && !embed
  // Unstamped development or older documents can still show the service version in navigation.
  const needsShellHealth = showAvailableUpdates || (!documentBuild && !whatsNewOnly && !embed)
  const healthQuery = useHealth(needsShellHealth && !contextDashboard, contextDashboard?.health)
  const serviceStatus = (healthQuery.data ?? contextDashboard?.health)?.apiStatus
  const updateNoticeKey = `canonry:installed-update:${JSON.stringify([getPublicBase(), account?.name ?? null])}`

  // ── Router state ──
  const { runId, evidenceId, evidenceTab, closeDrawer } = useDrawer()
  const detailId = evidenceId ?? runId
  const detailOpener = useRef<HTMLElement | null>(null)
  const openDetailId = useRef(detailId)
  useLayoutEffect(() => {
    // Keep the original control while a loading drawer becomes saved detail.
    if (detailId && !openDetailId.current) {
      const focused = document.activeElement
      detailOpener.current = focused instanceof HTMLElement && focused !== document.body ? focused : null
    }
    openDetailId.current = detailId
  }, [detailId])
  const restoreDetailFocus = () => {
    if (!openDetailId.current && detailOpener.current?.isConnected) detailOpener.current.focus()
  }

  // ── UI state ──
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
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
  const privacyButton = useRef<HTMLButtonElement>(null)
  const restorePrivacyFocus = useRef(false)
  const [projectsCollapsed, setProjectsCollapsed] = useState(() => {
    try { return window.localStorage.getItem('canonry:projectsCollapsed') === 'true' } catch { return false }
  })
  function toggleProjects() {
    setProjectsCollapsed(!projectsCollapsed)
    try {
      window.localStorage.setItem('canonry:projectsCollapsed', String(!projectsCollapsed))
    } catch {
      // The in-memory preference still works when the browser blocks storage.
    }
  }
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem('canonry:sidebarHidden') === 'true'
    } catch {
      return false
    }
  })
  // Per-version dismiss for the update pill. Read once on mount; updates only
  // when the user clicks ×. When a newer version ships, the dismissed value
  // no longer matches `updateAvailable.latest`, so the pill reappears.
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    try {
      return window.localStorage.getItem('canonry:dismissedUpdateVersion')
    } catch {
      return null
    }
  })
  // Dev affordance: `?force-update=<version>` synthesizes a fake
  // updateAvailable payload so the bubble can be previewed in `pnpm dev:web`
  // without editing package.json or waiting on npm. Example:
  //   http://localhost:5173/?force-update=99.0.0
  // Read once on mount.
  const [forceUpdateVersion] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null
    return new URLSearchParams(window.location.search).get('force-update')
  })
  const updateAvailable = forceUpdateVersion
    ? {
        current: documentBuild?.version ?? serviceStatus?.version ?? '0.0.0',
        latest: forceUpdateVersion,
        url: 'https://www.npmjs.com/package/@canonry/canonry',
        upgradeCommand: 'npm install -g @canonry/canonry',
      }
    : serviceStatus?.updateAvailable
  const showUpdatePill = showAvailableUpdates && updateAvailable && updateAvailable.latest !== dismissedUpdateVersion
  const dismissUpdatePill = () => {
    if (!updateAvailable) return
    try {
      window.localStorage.setItem('canonry:dismissedUpdateVersion', updateAvailable.latest)
    } catch {
      // best-effort — Safari private mode etc.
    }
    setDismissedUpdateVersion(updateAvailable.latest)
  }
  const availableUpdateBadge = showUpdatePill && updateAvailable
    ? <AvailableUpdateBadge update={updateAvailable} onDismiss={dismissUpdatePill} />
    : null
  useLayoutEffect(() => {
    if (restorePrivacyFocus.current) {
      privacyButton.current?.focus()
      restorePrivacyFocus.current = false
    }
  }, [sidebarHidden])
  const toggleSidebar = () => {
    restorePrivacyFocus.current = true
    const next = !sidebarHidden
    try {
      if (next) {
        window.localStorage.setItem('canonry:sidebarHidden', 'true')
      } else {
        window.localStorage.removeItem('canonry:sidebarHidden')
      }
    } catch {
      // Best-effort persistence. The control still works for this session.
    }
    setSidebarHidden(next)
  }

  // ── Run detail for drawer ──
  const runDetailQuery = useRunDetail(runId)
  const runDetail = runDetailQuery.data ?? null
  const runDetailLoading = runDetailQuery.isLoading

  // When run finishes, refresh dashboard data
  useEffect(() => {
    if (!runDetail) return
    if (runDetail.status !== 'running' && runDetail.status !== 'queued') {
      void refreshData()
    }
  }, [runDetail?.status, refreshData])

  // Close mobile nav on navigation
  useEffect(() => {
    setMobileNavOpen(false)
  }, [location.pathname])

  // Escape key closes drawer
  useEffect(() => {
    if (typeof window === 'undefined' || mobileNavOpen || (!runId && !evidenceId)) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void closeDrawer()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [runId, evidenceId, closeDrawer, mobileNavOpen])

  // While loading or dashboard not yet available, use context data or null (no mock fallback)
  const safeDashboard = dashboard ?? contextDashboard?.dashboard ?? null

  // Focus the first-run setup visit, then keep it focused while creation makes
  // the project list non-empty. A later /setup visit by an existing operator
  // retains the normal shell and navigation.
  const isSetupRoute = location.pathname === '/setup'
  const isEmptySetup = isSetupRoute
    && safeDashboard !== null
    && safeDashboard.portfolioOverview.projects.length === 0
  // First-run handoffs keep this marker in the URL. It is authoritative after
  // project creation and on a cold reload, when the now-nonempty project list
  // no longer identifies the visit as first-run setup. Ordinary project-scoped
  // setup has no marker and retains the operator shell.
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
  // A cold /setup load does not know whether projects exist until the first
  // project read succeeds. Keep the focused shell through loading and failure
  // so an unavailable install-state read cannot expose operator navigation.
  const isSetupReadinessUnknown = isSetupRoute && safeDashboard === null
  const isFocusedSetup = isSetupRoute
    && (isExplicitFirstRunSetup || isEmptySetup || firstRunSetupLatched || isSetupReadinessUnknown)
  const focusSetup = isFocusedSetup || (isSetupRoute && location.search.experience === 'platform')
  const shellModifier = sidebarHidden || focusSetup ? 'app-shell-sidebar-hidden' : ''

  const selectedRun = runId
    ? (runDetail?.id === runId
        ? toRunListItem(
            runDetail,
            safeDashboard?.projects.find((project) => project.project.id === runDetail.projectId)?.project.displayName
              ?? safeDashboard?.projects.find((project) => project.project.id === runDetail.projectId)?.project.name
              ?? 'Unknown project',
          )
        : undefined) ?? (safeDashboard ? findRunById(safeDashboard, runId) : undefined)
    : undefined

  // The slim portfolio model has no answer evidence. Load it only while a
  // drawer is requested; an idle shell must not start the full history read.
  const currentProjectName = useMemo(
    () => resolveProjectNameFromPathname(location.pathname, safeDashboard),
    [location.pathname, safeDashboard],
  )
  // Workspace pages keep the last project visited in this session. Never
  // carry an old identity across a change to the authorized list.
  const [lastProjectId, setLastProjectId] = useState<string | null>(null)
  const projectIndex = safeDashboard?.projects.findIndex(({ project }) =>
    currentProjectName ? project.name === currentProjectName : project.id === lastProjectId) ?? -1
  const sidebarIndex = currentProjectName ? projectIndex : Math.max(0, projectIndex)
  const routeProject = currentProjectName ? safeDashboard?.projects[projectIndex]?.project : undefined
  const mobileProject = mobileLayout && !focusSetup ? routeProject : undefined
  const sidebarProject = desktop && !sidebarHidden && !focusSetup ? safeDashboard?.projects[sidebarIndex]?.project : undefined
  useEffect(() => {
    if (routeProject) setLastProjectId(routeProject.id)
  }, [routeProject?.id])
  const { commandCenter: currentProjectCommandCenter, evidenceLoading, evidenceError, isError: evidenceProjectError, refetch: refetchEvidence } = useProjectDashboard(evidenceId ? currentProjectName : null, { evidence: true })

  const selectedEvidenceContext = useMemo(() => {
    if (!evidenceId) return undefined
    return findEvidenceForModal(currentProjectCommandCenter, safeDashboard, evidenceId)
  }, [evidenceId, currentProjectCommandCenter, safeDashboard])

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

  const navigationVersion = whatsNewOnly ? undefined : documentBuild?.version ?? serviceStatus?.version
  const loadingAnswer = evidenceId ? (
    <Drawer open title="Loading answer" subtitle="Query evidence" onClose={closeDrawer} onClosed={restoreDetailFocus}>
      <p role="status" className="text-copy-14 text-secondary">Loading answer…</p>
    </Drawer>
  ) : null
  const footer = (showVersion: boolean) => {
    const version = showVersion && navigationVersion !== 'unknown' ? navigationVersion : undefined
    if (!resourceLinksVisible && !version) return null
    return (
      <footer className="footer">
        {resourceLinksVisible && <FooterLinks showCommunity={communityLinksVisible} />}
        {version && <span className="footer-version">v{version}</span>}
      </footer>
    )
  }

  const accountControls = (mobile: boolean) => account && (
    <div className="sidebar-account">
      <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full border border-default bg-surface-inset text-label-12-strong uppercase">
        {Array.from(account.name).slice(0, 2).join('')}
      </span>
      <div className="sidebar-account-identity">
        <span className="sidebar-account-name">{account.name}</span>
        <span className="sidebar-account-role">{isAdmin ? 'Workspace admin' : viewerRoleLabel()}</span>
      </div>
      <Button type="button" variant="ghost" size={mobile ? 'sm' : 'icon'} className="shrink-0" title="Sign out"
        data-testid={mobile ? 'mobile-sign-out' : undefined}
        onClick={asyncHandler(async () => {
          await signOutOfAccount()
          window.location.reload()
        })}>
        {mobile ? 'Sign out' : <><LogOut className="size-4" aria-hidden="true" /><span className="sr-only">Sign out</span></>}
      </Button>
    </div>
  )

  const workspaceTools = (
    <>
      {!isFocusedSetup && <>
        <Link to="/history" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }} activeOptions={{ exact: true, includeSearch: false }}>
          <HistoryIcon className="sidebar-icon" />History
        </Link>
        <Link to="/traffic" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }}>
          <Radar className="sidebar-icon" />Traffic sources
        </Link>
        {!isPublicDemo() && <Link to="/backlinks" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }}>
          <Link2 className="sidebar-icon" />Backlink data
        </Link>}
      </>}
      {!isPublicDemo() && <Link to="/agent-setup" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }}>
        <Terminal className="sidebar-icon" />Agent setup
      </Link>}
    </>
  )
  const workspaceToolActive = ['/history', '/traffic', '/backlinks', '/agent-setup'].some(path =>
    location.pathname === path || location.pathname.startsWith(`${path}/`))
  const privacyToggle = (
    <Button ref={privacyButton} className="hidden size-8 lg:inline-flex" variant="ghost" size="icon" type="button"
      aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
      aria-controls={sidebarHidden ? undefined : 'desktop-sidebar'}
      aria-expanded={!sidebarHidden}
      title={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
      onClick={toggleSidebar}>
      {sidebarHidden ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
    </Button>
  )
  const navigation = (mobile: boolean) => {
    const compact = mobile ? mobileProject : sidebarProject
    return (
      <div className="sidebar-nav">
        <nav aria-label="Dashboard" className="sidebar-destinations">
          <div className="sidebar-group">
            {isFocusedSetup && <Link to="/setup" search={location.search} className="sidebar-link sidebar-link-active" aria-current="page"><Rocket className="sidebar-icon" />Setup</Link>}
            <Link to="/" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }} activeOptions={{ exact: true, includeSearch: false }}>
              <House className="sidebar-icon" />Overview
            </Link>
            <Link to="/projects" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }} activeOptions={{ exact: true, includeSearch: false }}>
              <FolderOpen className="sidebar-icon" />Projects
            </Link>
            {!isFocusedSetup && <Link to="/runs" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }} activeOptions={{ exact: true, includeSearch: false }}>
              <ListChecks className="sidebar-icon" />Runs
            </Link>}
            {mobile && !compact && workspaceTools}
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
        {(!mobile || compact || isAdmin) && <nav aria-label="Workspace tools" className="sidebar-group mt-auto shrink-0 pt-5">
          {(!mobile || compact) && <SidebarMore label="Workspace tools" active={workspaceToolActive}>{workspaceTools}</SidebarMore>}
          {isAdmin && canWrite && !isPublicDemo() && !focusSetup && safeDashboard && (
            safeDashboard.projects.length === 0
              ? <Link to="/setup" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }}>
                  <Rocket className="sidebar-icon" />Setup
                </Link>
              : <Link to="/setup" search={{ experience: 'platform' }} className="sidebar-link">
                  <Plus className="sidebar-icon" />Add project
                </Link>
          )}
          {isAdmin && <Link to="/settings" className="sidebar-link" activeProps={{ className: 'sidebar-link-active' }}>
            <Settings className="sidebar-icon" />Settings
          </Link>}
        </nav>}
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
  const mobileContext = location.pathname === '/' ? 'Portfolio' : location.pathname === '/settings' ? 'Administration' : breadcrumbLabel

  return (
    <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
    <a className="skip-link" href="#content">
      Skip to content
    </a>
    <DemoNotice />
    <div className={`app-shell ${shellModifier}${isPublicDemo() ? ' app-shell-demo' : ''}`}>

      {/* ── Sidebar (desktop) ── */}
      {!mobileLayout && !sidebarHidden && !focusSetup && (
      <aside id="desktop-sidebar" className="sidebar" aria-label="Primary navigation">
        <div className="sidebar-brand">
          <BrandLockup version={navigationVersion} />
          {privacyToggle}
        </div>

        {navigation(false)}
        {accountControls(false)}
        {footer(false)}
      </aside>
      )}

      {/* ── Main area ── */}
      <div className="main-area">
        {/* Radix unmounts the closed dialog. Keep its project links out of
            the tab order without switching the page back to inline tabs. */}
        {mobileLayout && currentProjectName && <div hidden ref={setClosedMobileSlot} />}
        {/* Topbar */}
        <header className="topbar" ref={measureTopbar}>
          <div className={focusSetup ? 'topbar-left' : 'topbar-left max-lg:min-w-28 max-lg:flex-1'}>
            {!focusSetup && sidebarHidden && privacyToggle}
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
            {location.pathname === '/' && <span className="hidden items-center gap-3 text-label-13 text-secondary lg:flex">
              Workspace <ChevronRight className="breadcrumb-sep size-3.5" aria-hidden="true" />
            </span>}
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
            {sidebarProject && <Button variant="ghost" size="icon" type="button" className="size-8"
              aria-label="Search projects" title="Search projects" onClick={event => projectSearch.current?.open(event.currentTarget)}>
              <Search className="size-4" aria-hidden="true" />
            </Button>}
            {agentBarVisible && currentProjectName ? <Suspense fallback={null}><AeroBarHost /></Suspense> : null}
            {updateNotificationVisible && documentBuild ? (
              <ReleaseNotesBadge
                key={JSON.stringify([updateNoticeKey, documentBuild.version, resourceLinksVisible, whatsNewOnly, canWrite, feedbackPointersVisible])}
                storageKey={updateNoticeKey}
                availableUpdate={availableUpdateBadge}
                build={documentBuild}
                showResourceLinks={resourceLinksVisible}
                whatsNewOnly={whatsNewOnly}
                canWrite={canWrite}
                showFeedback={feedbackPointersVisible}
              />
            ) : availableUpdateBadge}
            <ThemeSelector />
            <TaskCenter />
            {focusSetup && safeDashboard && safeDashboard.projects.length > 0 && (
              <Button asChild variant="ghost" size="sm"><Link to="/projects">Exit setup</Link></Button>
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
          {accountControls(true)}
          {footer(true)}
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

      {/* ── Drawers ── */}
      {runId && !selectedRun && runDetailLoading ? (
        <Drawer open title="Loading run details" subtitle="Saved run" onClose={closeDrawer} onClosed={restoreDetailFocus}>
          <p className="text-copy-14 text-muted" role="status">Loading run details…</p>
        </Drawer>
      ) : null}
      {runId && !selectedRun && runDetailQuery.isError ? (
        <Drawer open title="Run unavailable" subtitle="The run could not be loaded" onClose={closeDrawer} onClosed={restoreDetailFocus}>
          <p className="text-copy-14 text-negative">{runDetailQuery.error instanceof Error ? runDetailQuery.error.message : 'Run details are unavailable.'}</p>
        </Drawer>
      ) : null}
      {selectedRun ? (
        <Drawer
          open
          title={selectedRun.summary}
          subtitle={selectedRun.projectName}
          onClose={closeDrawer}
          onClosed={restoreDetailFocus}
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-label-14">
            <StatusBadge status={selectedRun.status} />
            <span className="text-secondary">{selectedRun.startedAt}</span>
            <span className="text-muted">{selectedRun.duration}</span>
            <span className="text-faint">{selectedRun.triggerLabel}</span>
          </div>
          {selectedRun.status === 'failed' && selectedRun.statusDetail && (
            <p className="mt-2 text-copy-14 text-negative">{selectedRun.statusDetail}</p>
          )}

          {/* Run activity log */}
          <div className="mt-4">
            <p className="text-label-12-strong normal-case text-muted mb-2">Activity log</p>
            {runDetailLoading ? (
              <p className="text-copy-14 text-muted">Loading run details…</p>
            ) : runDetail?.snapshots && runDetail.snapshots.length > 0 ? (
              <div className="space-y-2">
                {runDetail.snapshots.map((snap) => (
                  <div key={snap.id} className="material-base p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2 mb-1">
                      <p className="text-copy-14-strong text-strong truncate">{snap.query ?? 'Unknown query'}</p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <ProviderBadge provider={snap.provider} />
                        <Badge variant={snap.citationState === CitationStates.cited ? 'success' : 'neutral'}>
                          {ANSWER_CITATION_LABEL[snap.citationState]}
                        </Badge>
                        <Badge variant={snap.answerMentioned === true ? 'success' : 'neutral'}>
                          {snap.answerMentioned === true ? 'Mentioned' : snap.answerMentioned === false ? 'Not mentioned' : 'Mention not measured'}
                        </Badge>
                      </div>
                    </div>
                    {snap.model && snap.model !== openRouterRouteModel(snap.provider) && (
                      <p className="text-copy-13 text-secondary" title={snap.model}>{openRouterRouteModel(snap.provider) ? formatModelName(snap.model) : snap.model}</p>
                    )}
                    {snap.citedDomains.length > 0 && (
                      <p className="text-copy-13 text-muted mt-1">
                        <span className="text-secondary">Sources:</span> {snap.citedDomains.join(', ')}
                      </p>
                    )}
                    {snap.citedCompetitorDomains.length > 0 && (
                      <p className="text-copy-13 text-negative-400/80 mt-0.5">
                        Competitor cited: {snap.citedCompetitorDomains.join(', ')}
                      </p>
                    )}
                    {snap.mentionedCompetitorDomains.length > 0 && (
                      <p className="text-copy-13 text-negative-400/80 mt-0.5">
                        Competitor mentioned: {snap.mentionedCompetitorDomains.join(', ')}
                      </p>
                    )}
                    {snap.groundingSources && snap.groundingSources.length > 0 && (
                      <details className="mt-2">
                        <summary className="text-label-12 text-muted cursor-pointer hover:text-secondary">
                          {snap.groundingSources.length} grounding source{snap.groundingSources.length !== 1 ? 's' : ''}
                        </summary>
                        <ul className="mt-2 space-y-3">
                          {snap.groundingSources.map((src, i) => (
                            <li key={i} className="min-w-0"><SourceLink url={src.uri} title={src.title} /></li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {snap.answerText && (
                      <details className="mt-1">
                        <summary className="text-label-12 text-muted cursor-pointer hover:text-secondary">Answer preview</summary>
                        <div className="mt-2 text-copy-14 text-secondary">
                          <Suspense fallback={<span role="status">Loading answer…</span>}>
                            <AnswerMarkdown>{snap.answerText}</AnswerMarkdown>
                          </Suspense>
                        </div>
                      </details>
                    )}
                  </div>
                ))}
                {runDetail.status === RunStatuses.running && (
                  <div className="flex items-center gap-2 p-3 text-label-14 text-muted">
                    <span className="inline-block h-2 w-2 rounded-full bg-caution-500 animate-pulse" />
                    Running remaining queries…
                  </div>
                )}
              </div>
            ) : runDetail && runDetail.status === RunStatuses.running ? (
              <div className="flex items-center gap-2 p-3 text-label-14 text-muted">
                <span className="inline-block h-2 w-2 rounded-full bg-caution-500 animate-pulse" />
                {runDetail.kind === RunKinds['answer-visibility'] ? 'Waiting for first query result…' : 'Run is in progress…'}
              </div>
            ) : runDetail && runDetail.status === RunStatuses.queued ? (
              <div className="flex items-center gap-2 p-3 text-label-14 text-muted">
                <span className="inline-block h-2 w-2 rounded-full bg-mono-500 animate-pulse" />
                Run queued, waiting for execution slot…
              </div>
            ) : runDetail && runDetail.error ? (
              <div className="rounded-md border border-negative-800/40 bg-negative-950/20 p-3">
                <p className="text-copy-14-strong text-negative mb-2">Run failed</p>
                <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-copy-13-mono text-negative">{formatErrorLog(runDetail.error)}</pre>
              </div>
            ) : selectedRun.kind !== RunKinds['answer-visibility'] ? (
              <p className="text-copy-14 text-secondary">
                {selectedRun.status === RunStatuses.completed ? 'Run completed.'
                  : selectedRun.status === RunStatuses.partial ? 'Run completed with partial results.'
                  : selectedRun.status === RunStatuses.cancelled ? 'Run cancelled.'
                  : selectedRun.status === RunStatuses.failed ? 'Run failed.'
                  : 'No run details available.'}
              </p>
            ) : (
              <p className="text-copy-14 text-muted">No snapshot data available.</p>
            )}
          </div>
        </Drawer>
      ) : null}

      {evidenceId ? (
        <Suspense fallback={loadingAnswer}>
          {selectedEvidenceContext ? (
            <EvidenceDetailModal key={JSON.stringify([evidenceId, evidenceTab])} initialTab={evidenceTab} evidence={selectedEvidenceContext.evidence} project={selectedEvidenceContext.project} onClose={closeDrawer} onClosed={restoreDetailFocus} />
          ) : evidenceLoading ? loadingAnswer : (
            <Drawer open title="Answer unavailable" subtitle="Query evidence" onClose={closeDrawer} onClosed={restoreDetailFocus}>
              <p role="alert" className="text-copy-14 text-secondary">{evidenceError || evidenceProjectError ? 'Could not load this answer.' : 'This answer is not in the available query evidence.'}</p>
              <Button type="button" variant="outline" onClick={() => { void refetchEvidence() }}>Retry</Button>
            </Drawer>
          )}
        </Suspense>
      ) : null}

      <RunNotificationObserver />
      <Toaster />
    </div>
    </Dialog.Root>
  )
}

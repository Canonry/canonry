import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Sparkles } from 'lucide-react'
import {
  AiVisibilitySetupBlockers,
  ONBOARDING_FLOW_VERSION,
  RunKinds,
  RunStatuses,
  SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
  SetupTrackStates,
  bucketOnboardingCount,
  describeError,
  formatLocaleLabel,
  normalizeProjectDomain,
  providerConnectionName,
  providerFailureRemedy,
  agentReadinessDiagnosticLines,
  siteAuditRunPhaseSchema,
  type AgentReadinessSetupTrack,
  type AiVisibilitySetupBlocker,
  type AiVisibilitySetupTrack,
  type ProjectSetupDto,
  type RunKind,
  type SetupTrackState,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameOptions,
  getApiV1ProjectsByNameSetupOptions,
  getApiV1ProjectsByNameSetupQueryKey,
  getApiV1RunsQueryKey,
  postApiV1RunsByIdCancelMutation,
} from '@canonry/canonry-api-client/react-query'

import { heyClient, isDashboardManagedSweeps } from '../api.js'
import { extractApiErrorInfo } from '../lib/extract-error-message.js'
import { canShowFeatureTour, openFeatureTour, showFeatureTourOnce } from '../lib/feature-tour.js'
import { GOOGLE_SOURCES, GoogleConnectionPanel, useCanConnectGoogle } from '../components/project/GoogleConnectionPanel.js'
import { BingConnectionPanel } from '../components/project/BingConnectionPanel.js'
import { useBingConnection } from '../hooks/use-bing-connection.js'
import { GOOGLE_SYNC_KINDS, useGoogleSources } from '../hooks/use-google-sources.js'
import { useNewestSync } from '../hooks/use-latest-sync.js'
import { Button } from '../components/ui/button.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { JobProgress } from '../components/shared/JobProgress.js'
import { NextSteps } from '../components/shared/NextSteps.js'
import { Notice } from '../components/shared/Notice.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { SetupTrackBadge, SetupTrackerList, SetupTrackerRow, setupRowMark } from '../components/setup/SetupTracker.js'
import { AiVisibilitySetupPanel, type SetupPanelStep } from '../components/setup/AiVisibilitySetupPanel.js'
import { CheckResult } from '../components/setup/CheckResult.js'
import { useAccount } from '../contexts/account-context.js'
import { useOnboardingTelemetry } from '../hooks/use-onboarding-telemetry.js'
import { formatSweepInstant } from '../lib/format-helpers.js'
import { markOnboardingRunHandled, markOnboardingRunLaunched, onboardingErrorReason, readOnboardingLaunchedRun } from '../lib/onboarding-telemetry.js'
import { providerDisplayName } from '../lib/visibility-trend-helpers.js'
import { useTriggerSiteAudit } from '../queries/mutations.js'

/** The tracker row a link opens: the URL holds which row is open, never progress. */
export type SetupTrackName = 'agent-readiness' | 'ai-visibility'

/** What the quick scan does, beside the line that asks for it: pressing its button approves this crawl. */
export const crawlConsentHelp = (domain: string): string => `This Canonry server reads public pages on ${domain} only and stores them with this project. It also checks for dead links.`

const ScanPhases = siteAuditRunPhaseSchema.enum

function isActive(state: SetupTrackState): boolean {
  return state === SetupTrackStates.queued || state === SetupTrackStates.running
}

/** A row whose next step starts something: never run, cancelled, or failed. */
function needsStart(state: SetupTrackState): boolean {
  return state === SetupTrackStates.not_started || state === SetupTrackStates.cancelled || state === SetupTrackStates.failed
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * One project's setup as a tracker: Website, Agent Readiness, and AI Visibility,
 * in that order, each read from `GET /projects/{name}/setup`. The two tracks are
 * independent: starting one never hides or misstates the other, and a row says
 * what the server says, never what the browser guessed from a step position.
 */
export function ProjectSetupTracker({
  projectName,
  firstRun,
  track,
}: {
  projectName: string
  /** First setup of the install: the page says so. */
  firstRun: boolean
  track?: SetupTrackName
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { canWrite, isAdmin } = useAccount()
  const setupQuery = useQuery({
    ...getApiV1ProjectsByNameSetupOptions({ client: heyClient, path: { name: projectName } }),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    // Fast while a job runs; slowly while setup is unfinished, so work started
    // from the CLI or an agent shows up without a reload. A finished setup reads
    // again when the window regains focus.
    refetchInterval: ({ state }) => {
      const data = state.data
      if (data && (isActive(data.tracks.agentReadiness.state) || isActive(data.tracks.aiVisibility.state))) return 3_000
      return data?.complete ? false : 15_000
    },
  })
  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    retry: false,
  })
  const canConnectGoogle = useCanConnectGoogle()
  const google = useGoogleSources(projectName, GOOGLE_SOURCES, canConnectGoogle)
  const bing = useBingConnection(projectName, canConnectGoogle)
  const searchSync = useNewestSync(projectName, GOOGLE_SYNC_KINDS.gsc, canConnectGoogle && google.connected).latest
  const analyticsSync = useNewestSync(projectName, GOOGLE_SYNC_KINDS.ga4, canConnectGoogle && google.connected).latest
  const bingSync = useNewestSync(projectName, RunKinds['bing-sync'], canConnectGoogle && bing.siteUrl !== null).latest
  const googleSynced = google.connected && searchSync?.status === RunStatuses.completed && analyticsSync?.status === RunStatuses.completed
  const bingSynced = bing.siteUrl !== null && bingSync?.status === RunStatuses.completed
  const [aiPanelStep, setAiPanelStep] = useState<SetupPanelStep | null>(null)
  /**
   * A check queued from the panel, with the run the setup read listed when it
   * was queued. It reads as starting only while the read still lists that
   * run: once it lists any other (this check, or a newer one started from the
   * CLI or an agent), the read is current again.
   */
  const [pendingCheck, setPendingCheck] = useState<{ runId: string; listedRunId: string | null } | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const deepLinkHandled = useRef(false)
  const aiTrack = setupQuery.data?.tracks.aiVisibility
  useEffect(() => {
    if (!aiTrack) return
    // A check that started anywhere (here, the CLI, an agent) closes the panel,
    // so it cannot reopen on its own when that check ends.
    if (isActive(aiTrack.state)) {
      deepLinkHandled.current = true
      setAiPanelStep(null)
      return
    }
    // A link that names the AI Visibility row opens its panel once, at the step
    // the server's blocker calls for.
    if (track === 'ai-visibility' && !deepLinkHandled.current) {
      deepLinkHandled.current = true
      setAiPanelStep(panelStepFor(aiTrack.blockedBy))
    }
  }, [track, aiTrack])

  const refreshSetup = () => queryClient.invalidateQueries({
    queryKey: getApiV1ProjectsByNameSetupQueryKey({ client: heyClient, path: { name: projectName } }),
  })
  const reportRunStarted = useRunOutcomeTelemetry(projectName, setupQuery.data)
  useRunsListRefreshOnFinish(setupQuery.data)
  const loaded = setupQuery.isSuccess
  useEffect(() => {
    if (loaded) headingRef.current?.focus({ preventScroll: true })
  }, [loaded])
  // Setup that ends while this page is open introduces the rest of Canonry once.
  const setupData = setupQuery.data
  const unfinishedProject = useRef<string | null>(null)
  useEffect(() => {
    if (!setupData || !canWrite) return
    if (!setupData.complete) {
      unfinishedProject.current = projectName
    } else if (unfinishedProject.current === projectName) {
      unfinishedProject.current = null
      showFeatureTourOnce({ projectName, domain: normalizeProjectDomain(setupData.project.canonicalDomain) })
    }
  }, [setupData, projectName, canWrite])
  const setOpenTrack = (next: SetupTrackName | undefined) => {
    void navigate({ to: '/setup', search: prev => ({ ...prev, track: next }), replace: true, resetScroll: false })
  }
  const openAiPanel = (step: SetupPanelStep) => {
    // Updating ?track after a click must not replace the user's step with the server's blocker.
    deepLinkHandled.current = true
    setAiPanelStep(step)
    setOpenTrack('ai-visibility')
  }
  const closeAiPanel = () => {
    setAiPanelStep(null)
    setOpenTrack(undefined)
  }

  if (setupQuery.isPending) return <SetupTrackerSkeleton />
  if (setupQuery.isError) {
    const notFound = extractApiErrorInfo(setupQuery.error).code === 'NOT_FOUND'
    return (
      <div className="page-room setup-room">
        <h1 className="text-heading-30 text-primary">{firstRun ? 'Set up your first project' : 'Project setup'}</h1>
        <div className="mt-8">
          <Notice
            tone="negative"
            role="alert"
            action={notFound
              ? <Button asChild variant="outline" size="lg"><Link to="/projects">View projects</Link></Button>
              : <Button type="button" variant="outline" size="lg" onClick={() => { void setupQuery.refetch() }}>Retry</Button>}
          >
            <p>{notFound ? `No project named ${projectName}.` : 'Setup status could not be loaded.'}</p>
          </Notice>
        </div>
      </div>
    )
  }

  const setup = setupQuery.data
  const project = projectQuery.data
  const brand = setup.project.displayName || setup.project.name
  const domain = normalizeProjectDomain(setup.project.canonicalDomain)
  const locale = project ? formatLocaleLabel(project.country, project.language) : null
  const scan = setup.tracks.agentReadiness
  const ai = setup.tracks.aiVisibility
  const projectData: ProjectData[] = [
    ...google.sources.filter(source => source.property !== null).map(({ source }) => source),
    ...(bing.siteUrl !== null ? ['bing' as const] : []),
    ...(scan.result ? ['scan' as const] : []),
    ...(ai.result?.answers ? ['check' as const] : []),
  ]
  const exit = projectExit(projectData)
  const onOpenProject = (event: MouseEvent) => {
    // The project may open in another tab, where this page's tour would not follow.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (canWrite) showFeatureTourOnce({ projectName, domain })
  }
  const checkStarting = pendingCheck !== null && ai.runId === pendingCheck.listedRunId && ai.runId !== pendingCheck.runId
  const aiPanelOpen = canWrite && aiPanelStep !== null && !isActive(ai.state)
  // One primary per view: the open panel owns it; then the way out, once search
  // or visitor data is in the project; otherwise the first row, in order, whose next step
  // starts something.
  const hasSourceData = projectData.some(source => source === 'gsc' || source === 'ga4' || source === 'bing')
  const primaryRow: SetupTrackName | null = aiPanelOpen || !canWrite || hasSourceData
    ? null
    : needsStart(scan.state)
      ? 'agent-readiness'
      : needsStart(ai.state) && !checkStarting
        ? 'ai-visibility'
        : null

  return (
    <div className="page-room setup-room">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 ref={headingRef} tabIndex={-1} className="text-heading-30 text-primary outline-none">{firstRun ? 'Set up your first project' : 'Project setup'}</h1>
          <p className="mt-1.5 text-copy-15 text-secondary">{setup.complete ? 'Setup complete · ' : null}{brand} · {domain}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canWrite && canShowFeatureTour() ? (
            <Button type="button" variant="outline" size="lg" onClick={() => openFeatureTour({ projectName, domain })}>
              <Sparkles className="size-4" aria-hidden="true" />
              See what Canonry can do
            </Button>
          ) : null}
          {setup.complete ? <Button asChild size="lg"><Link {...exit} params={{ projectName }} onClick={onOpenProject}>Open project</Link></Button> : null}
        </div>
      </header>

      <SetupTrackerList label="Setup progress">
        <SetupTrackerRow
          id="setup-website"
          title="Website"
          mark="done"
          summary={locale ? `${domain} · ${locale}` : domain}
          trailing={canWrite ? (
            <Link
              className="shrink-0 text-copy-15 text-link hover:underline"
              to="/projects/$projectName/settings"
              params={{ projectName }}
            >
              Edit<span className="sr-only"> website</span>
            </Link>
          ) : null}
        />
        <AgentReadinessRow
          projectName={projectName}
          projectId={project?.id ?? null}
          canonicalDomain={setup.project.canonicalDomain}
          brand={brand}
          track={scan}
          primary={primaryRow === 'agent-readiness'}
          canWrite={canWrite}
          onStarted={async (runId) => {
            reportRunStarted(runId, RunKinds['site-audit'])
            await refreshSetup()
          }}
          onCancelled={refreshSetup}
        />
        {canConnectGoogle ? (
          <DataSourceRow
            id="setup-google"
            title="Google Search Console and Analytics"
            name="Google"
            connected={google.connected}
            synced={googleSynced}
            summary={googleSynced ? 'Your search and visitor data is in.' : google.connected ? null : 'Adds your search and visitor data.'}
          >
            <GoogleConnectionPanel projectName={projectName} domain={domain} />
          </DataSourceRow>
        ) : null}
        {canConnectGoogle ? (
          <DataSourceRow
            id="setup-bing"
            title="Bing Webmaster Tools"
            name="Bing"
            connected={bing.siteUrl !== null}
            synced={bingSynced}
            summary={bingSynced ? 'Your Bing search data is in.' : null}
          >
            <BingConnectionPanel projectName={projectName} domain={domain} />
          </DataSourceRow>
        ) : null}
        <AiVisibilityRow
          projectName={projectName}
          brand={brand}
          domain={domain}
          track={ai}
          panelStep={aiPanelOpen ? aiPanelStep : null}
          onOpenPanel={openAiPanel}
          onClosePanel={closeAiPanel}
          starting={checkStarting}
          onLaunched={(runId) => {
            reportRunStarted(runId, RunKinds['answer-visibility'])
            setPendingCheck({ runId, listedRunId: ai.runId })
            closeAiPanel()
            void refreshSetup()
          }}
          onCancelled={refreshSetup}
          primary={primaryRow === 'ai-visibility'}
          canWrite={canWrite}
          isAdmin={isAdmin}
        />
      </SetupTrackerList>
      {setup.complete ? null : (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 grow basis-64">
            <p className="text-copy-15-strong text-primary">{!canWrite ? 'Setup is not finished.' : projectData.length > 0 ? 'Your project is ready.' : 'You can finish these steps later.'}</p>
            {isAdmin && canWrite ? (
              <p className="mt-0.5 text-copy-14 text-secondary">
                {projectData.length > 0 ? 'Finish the rest later, and set up other projects' : 'Set up other projects'} any time in{' '}
                <Link to="/projects" className="text-link hover:underline">Projects</Link>.
              </p>
            ) : null}
          </div>
          <Button asChild size="lg" variant={hasSourceData && !aiPanelOpen ? 'default' : 'outline'} className="max-sm:w-full">
            <Link {...exit} params={{ projectName }} onClick={onOpenProject}>
              Open project
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      )}
      {/* Screen readers hear each track's state when it changes, never each progress tick. */}
      {canConnectGoogle && google.connected ? <p role="status" className="sr-only">{googleSynced ? 'Google data synced.' : null}</p> : null}
      {canConnectGoogle && bing.siteUrl !== null ? <p role="status" className="sr-only">{bingSynced ? 'Bing data synced.' : null}</p> : null}
      <p role="status" className="sr-only">{scanStatusLine(scan)}</p>
      <p role="status" className="sr-only">{checkStatusLine(ai, checkStarting ? SetupTrackStates.queued : ai.state)}</p>

      {setup.complete ? (
        <NextSteps
          projectName={projectName}
          omit={canConnectGoogle ? ['search-console', 'analytics'] : []}
        />
      ) : null}
    </div>
  )
}

/** What this project already has data from. */
type ProjectData = 'gsc' | 'ga4' | 'bing' | 'scan' | 'check'

/** Where leaving setup lands: the first project page that already has data, so nobody meets an empty report. */
function projectExit(sources: readonly ProjectData[]) {
  if (sources.includes('check')) return { to: '/projects/$projectName' } as const
  if (sources.includes('gsc')) return { to: '/projects/$projectName/search-console' } as const
  if (sources.includes('ga4')) return { to: '/projects/$projectName/activity' } as const
  if (sources.includes('bing')) return { to: '/projects/$projectName/search-console', search: { searchEngine: 'bing' } } as const
  if (sources.includes('scan')) return { to: '/projects/$projectName/agent-readiness' } as const
  return { to: '/projects/$projectName' } as const
}

/** A data source's row. It folds to one line only when nothing is left to read or fix: connected, and the last sync complete. */
function DataSourceRow({ id, title, name, connected, synced, summary, children }: {
  id: string
  title: string
  /** Names the source to screen readers on the Details button. */
  name: string
  connected: boolean
  synced: boolean
  summary: string | null
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const folded = synced && !open
  const toggleRef = useRef<HTMLButtonElement>(null)
  const hadFocus = useRef(false)
  useEffect(() => {
    // Folding hides the control that had focus, so focus moves to the one that opens it again.
    if (folded && hadFocus.current && document.activeElement === document.body) toggleRef.current?.focus()
    if (folded) hadFocus.current = false
  }, [folded])
  return (
    <SetupTrackerRow
      id={id}
      title={title}
      mark={connected ? 'done' : 'idle'}
      summary={synced && open ? null : summary}
      trailing={synced ? (
        <div className="flex shrink-0 items-center gap-2">
          {folded ? <span className="max-sm:hidden"><ToneBadge tone="positive">Connected</ToneBadge></span> : null}
          <Button ref={toggleRef} type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={`${id}-details`} onClick={() => setOpen(current => !current)}>
            {open ? 'Hide' : 'Details'}<span className="sr-only"> for {name}</span>
          </Button>
        </div>
      ) : null}
      folded={folded}
    >
      {/* Hidden, never unmounted: a sync that is still running keeps its state. */}
      <div
        id={`${id}-details`}
        hidden={folded}
        onFocus={() => { hadFocus.current = true }}
        onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) hadFocus.current = false }}
      >
        {children}
      </div>
    </SetupTrackerRow>
  )
}

/**
 * Onboarding telemetry for the runs started from this tracker: each run's start
 * and its outcome, once, on the surface its funnel has always used (the audit
 * scan on `site_health`, the AI Visibility check on `wizard`). The tracker
 * remembers the runs it started; after a reload, the session's launched-run
 * marker still names the last one.
 */
function useRunOutcomeTelemetry(projectName: string, setup: ProjectSetupDto | undefined) {
  const { emit: emitScan, onboardingSessionId: scanSession } = useOnboardingTelemetry('site_health')
  const { emit: emitCheck, onboardingSessionId: checkSession } = useOnboardingTelemetry('wizard')
  const started = useRef(new Map<string, RunKind>())
  useEffect(() => {
    const marker = readOnboardingLaunchedRun(projectName)
    if (marker?.kind) started.current.set(marker.runId, marker.kind)
  }, [projectName])

  useEffect(() => {
    if (!setup) return
    const tracks: Array<{ runId: string | null; state: SetupTrackState; kind: RunKind; answers: number | null }> = [
      { ...setup.tracks.agentReadiness, kind: RunKinds['site-audit'], answers: null },
      { ...setup.tracks.aiVisibility, kind: RunKinds['answer-visibility'], answers: setup.tracks.aiVisibility.result?.answers ?? null },
    ]
    for (const { runId, state, kind, answers } of tracks) {
      if (!runId || started.current.get(runId) !== kind) continue
      const telemetry = kind === RunKinds['site-audit']
        ? { emit: emitScan, onboardingSessionId: scanSession }
        : { emit: emitCheck, onboardingSessionId: checkSession }
      // A check that finished without saving an answer produced nothing to read.
      const succeeded = (state === SetupTrackStates.completed || state === SetupTrackStates.partial) && answers !== 0
      const reasonCode = state === SetupTrackStates.cancelled
        ? 'run_cancelled' as const
        : state === SetupTrackStates.failed || ((state === SetupTrackStates.completed || state === SetupTrackStates.partial) && answers === 0)
          ? 'run_failed' as const
          : null
      if (succeeded) {
        telemetry.emit({
          flowVersion: ONBOARDING_FLOW_VERSION,
          onboardingSessionId: telemetry.onboardingSessionId,
          event: 'onboarding.step_completed',
          step: 'run',
          method: 'automatic',
          ...(answers === null ? {} : { countBucket: bucketOnboardingCount(answers) }),
        }, `onboarding.step_completed:run:${runId}`)
      } else if (reasonCode) {
        telemetry.emit({
          flowVersion: ONBOARDING_FLOW_VERSION,
          onboardingSessionId: telemetry.onboardingSessionId,
          event: 'onboarding.blocked',
          step: 'run',
          action: 'retry_run',
          reasonCode,
        }, `onboarding.blocked:run:${runId}:${reasonCode}`)
      } else {
        continue
      }
      // Reported once: a later read or a remount does not report it again.
      started.current.delete(runId)
      markOnboardingRunHandled(runId)
    }
  }, [checkSession, emitCheck, emitScan, scanSession, setup])

  return (runId: string, kind: RunKind) => {
    started.current.set(runId, kind)
    if (kind === RunKinds['site-audit']) {
      markOnboardingRunLaunched(projectName, runId, kind)
      emitScan({
        flowVersion: ONBOARDING_FLOW_VERSION,
        onboardingSessionId: scanSession,
        event: 'onboarding.started',
        step: 'run',
        resumed: false,
      }, `onboarding.started:${runId}`)
    }
  }
}

/**
 * The top bar's task list and the run notices read the runs list on their own
 * clock. When this tracker sees a scan or check finish, read the list now, so
 * the top bar never says Running beside a row that already finished.
 */
function useRunsListRefreshOnFinish(setup: ProjectSetupDto | undefined) {
  const queryClient = useQueryClient()
  const scan = setup?.tracks.agentReadiness.state
  const check = setup?.tracks.aiVisibility.state
  const previous = useRef<{ scan?: SetupTrackState; check?: SetupTrackState }>({})
  useEffect(() => {
    const before = previous.current
    previous.current = { scan, check }
    const finished = (from: SetupTrackState | undefined, to: SetupTrackState | undefined) =>
      from !== undefined && to !== undefined && isActive(from) && !isActive(to)
    if (finished(before.scan, scan) || finished(before.check, check)) {
      void queryClient.invalidateQueries({ queryKey: getApiV1RunsQueryKey({ client: heyClient }) })
    }
  }, [scan, check, queryClient])
}

/**
 * Stops a queued or running scan or check once the operator confirms in place:
 * every one of its runs, so a sweep over every location stops as one check.
 * Stopping is final, so the confirmation says what it means for results (the
 * caller's `note`) and its first button keeps the job running.
 */
function CancelRunAction({ runIds, noun, note, onCancelled }: { runIds: readonly string[]; noun: 'scan' | 'check'; note: string; onCancelled: () => Promise<unknown> }) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancel = useMutation({ ...postApiV1RunsByIdCancelMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  // The question and its answers swap places in this component alone, so it
  // moves focus itself: to Keep running when asked, back to the question after.
  const askRef = useRef<HTMLButtonElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(false)
  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    ;(confirming ? keepRef : askRef).current?.focus()
  }, [confirming])
  const toggle = (next: boolean) => {
    moveFocus.current = true
    setError(null)
    setConfirming(next)
  }
  const stop = async () => {
    if (cancel.isPending) return
    setError(null)
    const outcomes = await Promise.allSettled(runIds.map(id => cancel.mutateAsync({ path: { id } })))
    // A run of the check that already finished needs no stopping.
    const failure = outcomes.find((outcome): outcome is PromiseRejectedResult =>
      outcome.status === 'rejected' && extractApiErrorInfo(outcome.reason).code !== 'RUN_NOT_CANCELLABLE')
    if (failure) setError(`The ${noun} could not be stopped. ${describeError(failure.reason)}`)
    // Read setup either way: a job that could not be stopped may have just finished.
    await onCancelled()
  }
  if (!confirming) {
    // The row never lands focus here on its own: after a start, a stray Enter must not begin stopping the job.
    return <Button ref={askRef} type="button" variant="ghost" size="lg" data-focus-skip onClick={() => toggle(true)}>Cancel {noun}</Button>
  }
  return (
    <div role="group" aria-label={`Stop the ${noun}`} className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      <p className="text-copy-14 text-secondary">Stop the {noun}? {note}</p>
      {/* Stay focusable while stopping (aria-disabled), so focus never drops to the page. */}
      <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
        <Button ref={keepRef} type="button" variant="ghost" size="lg" aria-disabled={cancel.isPending || undefined} onClick={() => { if (!cancel.isPending) toggle(false) }}>Keep running</Button>
        <Button type="button" variant="outline" size="lg" aria-disabled={cancel.isPending || undefined} onClick={() => { void stop() }}>
          {cancel.isPending ? 'Stopping…' : `Stop ${noun}`}
        </Button>
      </div>
      {error ? <p role="alert" className="w-full text-right text-copy-14 text-negative">{error}</p> : null}
    </div>
  )
}

function SetupTrackerSkeleton() {
  return (
    <div className="page-room setup-room" aria-busy="true">
      <div className="skeleton-text h-8 w-56" />
      <div className="skeleton-text-sm mt-3 w-56" />
      <div className="mt-8 grid gap-4">
        {[1, 2, 3].map(row => (
          <div key={row} className="flex items-center justify-between gap-4 rounded-xl border border-(--line-control) px-4 py-5 sm:px-6">
            <div className="space-y-2">
              <div className="skeleton-text w-32" />
              <div className="skeleton-text-sm w-64" />
            </div>
            <div className="skeleton h-5 w-20 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** The audit scan's state in one sentence for screen readers; nothing before it starts. */
function scanStatusLine(track: AgentReadinessSetupTrack): string {
  switch (track.state) {
    case SetupTrackStates.not_started:
      return ''
    case SetupTrackStates.queued:
      return 'Agent Readiness audit scan queued.'
    case SetupTrackStates.running:
      return 'Agent Readiness audit scan running.'
    case SetupTrackStates.completed:
    case SetupTrackStates.partial: {
      const head = track.state === SetupTrackStates.partial ? 'Agent Readiness audit scan stopped partway.' : 'Agent Readiness audit scan complete.'
      const score = track.result?.score ?? null
      const result = score === null ? head : `${head} Score ${Math.round(score)} of 100.`
      return [result, ...agentReadinessDiagnosticLines(track)].join(' ')
    }
    case SetupTrackStates.failed:
      return track.error ? `Agent Readiness audit scan failed. ${track.error}` : 'Agent Readiness audit scan failed.'
    case SetupTrackStates.cancelled:
      return 'Agent Readiness audit scan cancelled.'
    default: {
      const exhaustive: never = track.state
      return exhaustive
    }
  }
}

/** The AI Visibility check's state in one sentence for screen readers; nothing before it starts. */
function checkStatusLine(track: AiVisibilitySetupTrack, state: SetupTrackState): string {
  switch (state) {
    case SetupTrackStates.not_started:
      return ''
    case SetupTrackStates.queued:
      return 'AI Visibility check queued.'
    case SetupTrackStates.running:
      return 'AI Visibility check running.'
    case SetupTrackStates.completed:
    case SetupTrackStates.partial: {
      const head = state === SetupTrackStates.partial ? 'AI Visibility check stopped partway.' : 'AI Visibility check complete.'
      const result = track.result
      return result ? `${head} ${plural(result.answers, 'answer', 'answers')} from ${plural(result.engines, 'engine', 'engines')}.` : head
    }
    case SetupTrackStates.failed:
      return 'AI Visibility check failed.'
    case SetupTrackStates.cancelled:
      return 'AI Visibility check cancelled.'
    default: {
      const exhaustive: never = state
      return exhaustive
    }
  }
}

/** What the audit scan is doing now, from the server's exact progress. */
function scanProgressLine(track: AgentReadinessSetupTrack): { phase: string; count: string | null; done: number | null; total: number | null } {
  const progress = track.progress
  if (!progress) {
    return { phase: track.state === SetupTrackStates.queued ? 'Waiting to start' : 'Starting the scan', count: null, done: null, total: null }
  }
  switch (progress.phase) {
    case ScanPhases.queued:
      return { phase: 'Waiting to start', count: null, done: null, total: null }
    case ScanPhases.discovering:
      return { phase: 'Finding pages', count: progress.pagesFound === null ? null : `${progress.pagesFound} found`, done: null, total: null }
    case ScanPhases.checking: {
      // Against the pages found so far, once fewer than the cap: a bar measured
      // against the cap could never fill on a site smaller than it.
      const found = progress.pagesFound
      const limit = progress.pageLimit
      if (found !== null && (limit === null || found < limit)) {
        return { phase: 'Checking pages', count: `${progress.pagesChecked} of ${found}`, done: progress.pagesChecked, total: found }
      }
      return {
        phase: 'Checking pages',
        count: limit === null ? `${progress.pagesChecked} checked` : `${progress.pagesChecked} of up to ${limit}`,
        done: progress.pagesChecked,
        total: limit,
      }
    }
    case ScanPhases['arranging-map']:
      return { phase: 'Building the score', count: plural(progress.pagesChecked, 'page checked', 'pages checked'), done: null, total: null }
    case ScanPhases.completed:
    case ScanPhases.partial:
    case ScanPhases.failed:
    case ScanPhases.cancelled:
      // The run's status catches up on the next read.
      return { phase: 'Finishing', count: null, done: null, total: null }
    default: {
      const exhaustive: never = progress.phase
      return exhaustive
    }
  }
}

function AgentReadinessRow({
  projectName,
  projectId,
  canonicalDomain,
  brand,
  track,
  primary,
  canWrite,
  onStarted,
  onCancelled,
}: {
  projectName: string
  projectId: string | null
  canonicalDomain: string
  brand: string
  track: AgentReadinessSetupTrack
  primary: boolean
  canWrite: boolean
  onStarted: (runId: string) => Promise<void>
  onCancelled: () => Promise<unknown>
}) {
  const siteAudit = useTriggerSiteAudit()
  const { onboardingSessionId, emit } = useOnboardingTelemetry('platform')
  const [startError, setStartError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const state = track.state
  const pageLimit = track.quickScanPageLimit ?? SITE_AUDIT_ONBOARDING_PAGE_LIMIT
  const purpose = (
    <p className="text-copy-15 text-secondary">
      Reads up to {plural(pageLimit, 'public page', 'public pages')}{pageLimit < SITE_AUDIT_ONBOARDING_PAGE_LIMIT ? ', your saved limit' : ''}. No AI engine needed.{' '}
      <InfoTooltip text={crawlConsentHelp(normalizeProjectDomain(canonicalDomain))} className="align-middle" />
    </p>
  )

  const start = async () => {
    if (!projectId || starting) return
    setStartError(null)
    setStarting(true)
    try {
      const started = await siteAudit.mutateAsync({
        projectName,
        projectId,
        projectLabel: brand,
        suppressErrorToast: true,
        // The row shows the queued scan; a toast would repeat it.
        suppressQueuedToast: true,
        // The first look reads the main domain only, so its page budget is not
        // split across extra sites a project may have saved.
        body: { expectedMainDomain: canonicalDomain, checkDeadLinks: true, maxPages: pageLimit, sites: [] },
      })
      // A crawl has no engines and no queries, so the zero buckets are honest.
      emit({
        flowVersion: ONBOARDING_FLOW_VERSION,
        onboardingSessionId,
        event: 'run.requested',
        origin: 'dashboard_setup',
        result: 'queued',
        kind: 'site_health',
        providerCountBucket: '0',
        queryCountBucket: '0',
      })
      await onStarted(started.runId)
    } catch (error) {
      setStartError(`The audit scan could not start. ${describeError(error)}`)
      emit({
        flowVersion: ONBOARDING_FLOW_VERSION,
        onboardingSessionId,
        event: 'run.requested',
        origin: 'dashboard_setup',
        result: 'rejected',
        kind: 'site_health',
        providerCountBucket: '0',
        queryCountBucket: '0',
        reasonCode: onboardingErrorReason(error, 'run_rejected'),
      })
    } finally {
      setStarting(false)
    }
  }

  // While starting, the button stays enabled (aria-disabled) so it keeps focus
  // until the row swaps it for progress; `start` ignores a second press.
  const startButton = (label: string) => canWrite ? (
    <Button
      type="button"
      size="lg"
      variant={primary ? 'default' : 'outline'}
      disabled={!projectId}
      aria-disabled={starting || undefined}
      className={starting ? 'opacity-50' : undefined}
      onClick={() => { void start() }}
    >
      {starting ? 'Starting…' : label}
    </Button>
  ) : null

  let summary: ReactNode = null
  let body: ReactNode = null
  let action: ReactNode = null
  switch (state) {
    case SetupTrackStates.not_started:
    case SetupTrackStates.cancelled:
      summary = state === SetupTrackStates.cancelled ? <><p>The last scan was cancelled.</p>{purpose}</> : purpose
      action = startButton(state === SetupTrackStates.cancelled ? 'Run audit scan again' : 'Run audit scan')
      break
    case SetupTrackStates.queued:
    case SetupTrackStates.running: {
      const line = scanProgressLine(track)
      const progress = track.progress
      body = (
        <>
          <JobProgress
            label="Agent Readiness audit scan progress"
            noun="scan"
            phase={line.phase}
            count={line.count}
            done={line.done}
            total={line.total}
            startedAt={track.startedAt}
          />
          {progress ? (
            <details className="mt-2">
              <summary className="cursor-pointer py-1 text-label-14 text-secondary">Scan details</summary>
              <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
                {([
                  ['Pages found', progress.pagesFound],
                  ['Pages checked', progress.pagesChecked],
                  ['Links found', progress.linksFound],
                  ['Pages failed', progress.pagesFailed],
                ] as const).map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-label-13 text-secondary">{label}</dt>
                    <dd className="text-label-14-strong tabular-nums text-heading">{value === null ? 'Unavailable' : value.toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : null}
        </>
      )
      action = canWrite && track.runId ? <CancelRunAction key={track.runId} runIds={[track.runId]} noun="scan" note="It saves no score." onCancelled={onCancelled} /> : null
      break
    }
    case SetupTrackStates.completed:
    case SetupTrackStates.partial: {
      const result = track.result
      summary = agentReadinessDiagnosticLines(track).join(' ') || null
      // The score carries the same weight as the AI Visibility figures beside it.
      body = result ? (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {result.score !== null && <span className="text-heading-20 tabular-nums text-heading">{Math.round(result.score)}</span>}
          <span className="text-label-14 text-secondary">
            {result.score === null ? 'Score unavailable' : state === SetupTrackStates.partial ? 'of 100 so far' : 'of 100'}
            {' · '}{plural(result.pagesScored, 'page scored', 'pages scored')}
          </span>
        </p>
      ) : <p className="text-copy-14 text-secondary">The scan finished.</p>
      action = (
        <Button asChild variant="ghost" size="lg">
          <Link to="/projects/$projectName/agent-readiness" params={{ projectName }} search={{ siteHealthRunId: track.runId ?? undefined }}>
            Open Agent Readiness
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </Button>
      )
      break
    }
    case SetupTrackStates.failed:
      // A setup error puts its next step on its own line.
      summary = <span className="whitespace-pre-line">{`The scan did not finish.${track.error ? ` ${track.error}` : ''}`}</span>
      body = purpose
      action = startButton('Run audit scan again')
      break
    default: {
      const exhaustive: never = state
      return exhaustive
    }
  }

  return (
    <SetupTrackerRow
      id="setup-agent-readiness"
      title="Agent Readiness"
      mark={setupRowMark(state)}
      summary={summary}
      trailing={<SetupTrackBadge state={state} />}
      action={action}
    >
      {body}
      {startError ? <p role="alert" className={`${body ? 'mt-3 ' : ''}text-copy-14 text-negative`}>{startError}</p> : null}
    </SetupTrackerRow>
  )
}

/** The AI Visibility panel step that clears the server's blocker; an unpublished plan is published elsewhere. */
function panelStepFor(blockedBy: AiVisibilitySetupBlocker | null): SetupPanelStep | null {
  switch (blockedBy) {
    case null:
      return 'first-check'
    case AiVisibilitySetupBlockers.no_engine:
    case AiVisibilitySetupBlockers.engines_failing:
      return 'engine'
    case AiVisibilitySetupBlockers.no_queries:
      return 'queries'
    case AiVisibilitySetupBlockers.plan_unpublished:
      return null
    default: {
      const exhaustive: never = blockedBy
      return exhaustive
    }
  }
}

/** The AI Visibility row's line and action when no check is running. */
function aiVisibilityNextStep(track: AiVisibilitySetupTrack, brand: string, domain: string): { line: string; action: string; step: SetupPanelStep | 'plan' } {
  const purpose = `Whether AI answers mention ${brand} and cite ${domain}.`
  // Once a check has a result, the next one is no longer the first.
  const first = track.baselineRunId === null
  switch (track.blockedBy) {
    case AiVisibilitySetupBlockers.no_engine:
      return {
        line: track.mode === 'advanced'
          ? track.nextCheckQueryCount === undefined
            ? 'Connect an engine before assigning queries and publishing the plan.'
            : `${plural(track.nextCheckQueryCount, 'query', 'queries')} in this check · Connect an engine from the published plan.`
          : track.queries.total
            ? `${plural(track.queries.total, 'query', 'queries')} saved · Connect an engine to check ${track.queries.total === 1 ? 'it' : 'them'}.`
            : `${purpose} Needs an AI engine.`,
        action: 'Connect an AI engine', step: 'engine',
      }
    case AiVisibilitySetupBlockers.no_queries:
      return { line: `${purpose} Add queries to check.`, action: 'Add queries', step: 'queries' }
    case AiVisibilitySetupBlockers.plan_unpublished:
      return { line: `Publish the measurement plan before the ${first ? 'first' : 'next'} check.`, action: 'Open measurement plan', step: 'plan' }
    case AiVisibilitySetupBlockers.engines_failing:
      return { line: `${purpose} The AI engine connection needs attention.`, action: 'Repair connection', step: 'engine' }
    case null: {
      const engines = track.engines.length
      return {
        line: track.mode === 'advanced'
          ? track.nextCheckQueryCount === undefined ? 'Review the published plan.'
            : `${plural(track.nextCheckQueryCount, 'query', 'queries')} in this check · ${plural(engines, 'engine', 'engines')}${track.unassignedQueryCount ? ` · ${track.unassignedQueryCount} saved but unassigned` : ''}`
          : `Asks ${plural(engines, 'engine', 'engines')} your ${plural(track.queries.total, 'query', 'queries')}.`,
        action: first ? 'Review first check' : 'Review check',
        step: 'first-check',
      }
    }
    default: {
      const exhaustive: never = track.blockedBy
      return exhaustive
    }
  }
}

function AiVisibilityRow({
  projectName,
  brand,
  domain,
  track,
  panelStep,
  onOpenPanel,
  onClosePanel,
  onLaunched,
  onCancelled,
  starting,
  primary,
  canWrite,
  isAdmin,
}: {
  projectName: string
  brand: string
  domain: string
  track: AiVisibilitySetupTrack
  panelStep: SetupPanelStep | null
  onOpenPanel: (step: SetupPanelStep) => void
  onClosePanel: () => void
  onLaunched: (runId: string) => void
  onCancelled: () => Promise<unknown>
  /** A check queued here that the setup read does not list yet. */
  starting: boolean
  primary: boolean
  canWrite: boolean
  isAdmin: boolean
}) {
  const state = starting ? SetupTrackStates.queued : track.state
  const variant = primary ? 'default' : 'outline'
  if (panelStep !== null) {
    return (
      <SetupTrackerRow id="setup-ai-visibility" title="AI Visibility" mark={setupRowMark(state)} trailing={<SetupTrackBadge state={state} />} childrenManageFocus>
        <AiVisibilitySetupPanel
          projectName={projectName}
          initialStep={panelStep}
          needsPublication={track.mode === 'advanced' && track.nextCheckQueryCount === undefined}
          hasBaseline={track.baselineRunId !== null}
          onClose={onClosePanel}
          onLaunched={onLaunched}
        />
      </SetupTrackerRow>
    )
  }

  let summary: ReactNode = null
  let body: ReactNode = null
  let action: ReactNode = null
  switch (state) {
    case SetupTrackStates.not_started:
    case SetupTrackStates.cancelled: {
      const next = aiVisibilityNextStep(track, brand, domain)
      summary = state === SetupTrackStates.cancelled ? `The last check was cancelled. ${next.line}` : next.line
      if (canWrite) {
        const step = next.step
        action = step === 'plan'
          ? <Button asChild variant={variant} size="lg"><Link to="/projects/$projectName/portfolio" params={{ projectName }}>{next.action}</Link></Button>
          : <>
            {track.blockedBy === AiVisibilitySetupBlockers.no_engine ? (
              track.mode === 'advanced'
                ? <Button asChild variant="ghost" size="lg"><Link to="/projects/$projectName/portfolio" params={{ projectName }}>Open measurement plan</Link></Button>
                : <Button type="button" variant="ghost" size="lg" onClick={() => onOpenPanel('queries')}>{track.queries.total ? 'Edit queries' : 'Add queries first'}</Button>
            ) : null}
            <Button type="button" variant={variant} size="lg" onClick={() => onOpenPanel(step)}>{next.action}</Button>
          </>
      }
      break
    }
    case SetupTrackStates.queued:
    case SetupTrackStates.running: {
      const progress = track.progress
      const count = progress
        ? progress.answersPlanned !== null && progress.answersSaved <= progress.answersPlanned
          ? `${progress.answersSaved} of ${plural(progress.answersPlanned, 'answer', 'answers')} saved`
          : `${plural(progress.answersSaved, 'answer', 'answers')} saved`
        : null
      body = (
        <>
          <JobProgress
            label="AI Visibility check progress"
            noun="check"
            phase={state === SetupTrackStates.queued ? 'Waiting to start' : 'Asking engines'}
            count={count}
            done={progress?.answersSaved ?? null}
            total={progress?.answersPlanned ?? null}
            startedAt={track.startedAt}
          />
          {/* An engine failing now, said before the check ends rather than after minutes of waiting. */}
          {Object.entries(track.providerFailures ?? {}).map(([provider, failure]) => (
            <div key={provider} role="status" className="mt-3 rounded-md border border-caution px-3 py-2">
              <p className="text-copy-14 text-primary">
                {providerDisplayName(provider)}: {plural(failure.failedQueries, 'query', 'queries')} failed{failure.stopped ? ', so this check stopped asking it' : ''}.
              </p>
              <details className="mt-1">
                <summary className="cursor-pointer text-label-13 text-secondary">Engine message</summary>
                <p className="mt-1 break-words text-copy-13 text-secondary">{failure.message}</p>
              </details>
            </div>
          ))}
          <details className="mt-2">
            <summary className="cursor-pointer py-1 text-label-14 text-secondary">Check details</summary>
            <dl className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2">
              <div>
                <dt className="text-label-13 text-secondary">Engines</dt>
                <dd className="text-label-14 text-heading">{track.engines.length > 0 ? track.engines.map(name => providerDisplayName(name)).join(', ') : 'Unavailable'}</dd>
              </div>
              <div>
                <dt className="text-label-13 text-secondary">Queries</dt>
                <dd className="text-label-14 tabular-nums text-heading">
                  {plural(track.queries.nonBrand, 'non-brand', 'non-brand')} · {plural(track.queries.branded, 'branded', 'branded')}
                </dd>
              </div>
            </dl>
          </details>
        </>
      )
      // A check queued here and not listed yet has no run of its own to stop.
      // Where the Canonry team runs the checks, no role here can stop one.
      action = canWrite && !isDashboardManagedSweeps() && !starting && track.runId
        ? <CancelRunAction key={track.runId} runIds={track.runIds} noun="check" note={track.baselineRunId === null ? 'It saves no baseline.' : 'Earlier results stay as they are.'} onCancelled={onCancelled} />
        : null
      break
    }
    case SetupTrackStates.completed:
    case SetupTrackStates.partial: {
      const result = track.result
      // The row shows the latest check: the baseline only when the server names it so.
      const isBaseline = track.runId !== null && track.runId === track.baselineRunId
      summary = result
        ? `${state === SetupTrackStates.partial ? 'Partial results' : isBaseline ? 'Baseline' : 'Latest check'} · ${plural(result.answers, 'answer', 'answers')} from ${plural(result.engines, 'engine', 'engines')}${track.finishedAt ? ` · ${formatSweepInstant(track.finishedAt)}` : ''}`
        : 'The check finished.'
      body = result ? <CheckResult key={track.runId} projectName={projectName} track={track} result={result} isBaseline={isBaseline} /> : null
      action = (
        <Button asChild variant="ghost" size="lg">
          <Link to="/projects/$projectName" params={{ projectName }}>
            Open AI Visibility
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </Button>
      )
      break
    }
    case SetupTrackStates.failed: {
      summary = track.baselineRunId === null ? 'The check did not finish. No baseline was saved.' : 'The check did not finish. Earlier results are unchanged.'
      const adminNote = isAdmin ? null : <p className="text-copy-14 text-secondary">Ask an administrator to check the AI engine connection.</p>
      const failedEngines = track.failedEngines ?? []
      // Engine by engine: what to do first, the engine's own words one step away.
      body = failedEngines.length > 0 ? (
        <div className="space-y-2">
          {failedEngines.map((engine) => {
            const name = providerDisplayName(engine.provider)
            // The account belongs to the connection: a routed model's credit is OpenRouter's.
            const remedy = providerFailureRemedy(engine.code, providerDisplayName(providerConnectionName(engine.provider)))
            return (
              <div key={engine.provider} className="rounded-md border border-caution px-3 py-2">
                {remedy ? (
                  <>
                    <p className="text-copy-14 text-primary">{remedy}</p>
                    <details className="mt-1">
                      <summary className="cursor-pointer text-label-13 text-secondary">Engine message</summary>
                      <p className="mt-1 break-words text-copy-13 text-secondary">{name}: {engine.message}</p>
                    </details>
                  </>
                ) : <p className="break-words text-copy-14 text-primary">{name}: {engine.message}</p>}
              </div>
            )
          })}
          {adminNote}
        </div>
      ) : track.error ? (
        <div className="rounded-md border border-caution px-3 py-2">
          <p className="break-words text-copy-14 text-primary">{track.error}</p>
          {adminNote ? <div className="mt-1">{adminNote}</div> : null}
        </div>
      ) : null
      if (canWrite) {
        action = (
          <>
            {isAdmin ? <Button type="button" variant="ghost" size="lg" onClick={() => onOpenPanel('engine')}>Change AI engines</Button> : null}
            <Button type="button" variant={variant} size="lg" onClick={() => onOpenPanel('first-check')}>Run check again</Button>
          </>
        )
      }
      break
    }
    default: {
      const exhaustive: never = state
      return exhaustive
    }
  }

  return (
    <SetupTrackerRow
      id="setup-ai-visibility"
      title="AI Visibility"
      mark={setupRowMark(state)}
      summary={summary}
      trailing={<SetupTrackBadge state={state} />}
      action={action}
    >
      {body}
    </SetupTrackerRow>
  )
}

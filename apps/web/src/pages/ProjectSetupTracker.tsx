import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import {
  AiVisibilitySetupBlockers,
  EngineModelSources,
  ONBOARDING_FLOW_VERSION,
  ProviderErrorCodes,
  RunKinds,
  SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
  SchedulableRunKinds,
  SetupTrackStates,
  bucketOnboardingCount,
  checkWorthRepeating,
  classifyProviderErrorMessage,
  describeError,
  engineHoldNote,
  engineStillAnswers,
  formatLocaleLabel,
  formatSiteAuditPageBudget,
  formatZonedTimestamp,
  isCanonryDailyLimit,
  missingAnswersRetry,
  newCheckHelps,
  normalizeProjectDomain,
  providerConnectionName,
  providerFailureRemedy,
  agentReadinessDiagnosticLines,
  scanWorthRepeating,
  siteAuditRunPhaseSchema,
  timeZoneOrUtc,
  weeklyRecurrenceFrom,
  type AgentReadinessSetupTrack,
  type AiVisibilitySetupBlocker,
  type AiVisibilitySetupTrack,
  type EngineModelSource,
  type OnboardingNextAction,
  type ProjectSetupDto,
  type RunKind,
  type SetupTrackSchedule,
  type SetupTrackState,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameOptions,
  getApiV1ProjectsByNameQueriesOptions,
  getApiV1ProjectsByNameSchedulesQueryKey,
  getApiV1ProjectsByNameSetupOptions,
  getApiV1ProjectsByNameSetupQueryKey,
  getApiV1RunsByIdOptions,
  getApiV1RunsQueryKey,
  postApiV1RunsByIdCancelMutation,
  putApiV1ProjectsByNameScheduleMutation,
} from '@canonry/canonry-api-client/react-query'

import { heyClient, isDashboardManagedRunKind, isEmbed, isLoopbackHostname, isPublicDemo } from '../api.js'
import { extractApiErrorInfo, extractErrorMessage } from '../lib/extract-error-message.js'
import { Button } from '../components/ui/button.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { JobProgress } from '../components/shared/JobProgress.js'
import { NextSteps, canWriteFromNextSteps, type LocalAgentWorkflows } from '../components/shared/NextSteps.js'
import { connectionUsesProviderAccount } from '../components/settings/ProviderConnectionTest.js'
import { SetupTrackBadge, SetupTrackerList, SetupTrackerRow, setupRowMark } from '../components/setup/SetupTracker.js'
import { AiVisibilitySetupPanel, type SetupPanelStep } from '../components/setup/AiVisibilitySetupPanel.js'
import { FeaturedAnswer, FirstResultTable, featuredSetupAnswer } from '../components/setup/FirstResult.js'
import { useAccount } from '../contexts/account-context.js'
import { useOnboardingTelemetry } from '../hooks/use-onboarding-telemetry.js'
import { formatSweepInstant, scheduleTimingLabel } from '../lib/format-helpers.js'
import { markOnboardingRunHandled, markOnboardingRunLaunched, onboardingErrorReason, readOnboardingLaunchedRun } from '../lib/onboarding-telemetry.js'
import { providerDisplayName } from '../lib/visibility-trend-helpers.js'
import { useTriggerSiteAudit } from '../queries/mutations.js'

/** The tracker row a link opens: the URL holds which row is open, never progress. */
export type SetupTrackName = 'agent-readiness' | 'ai-visibility'

export const CRAWL_CONSENT_HELP = `Public pages only, read by this Canonry server and stored with this project. The first scan reads up to ${SITE_AUDIT_ONBOARDING_PAGE_LIMIT} pages, then stops.`

const ScanPhases = siteAuditRunPhaseSchema.enum

function isActive(state: SetupTrackState): boolean {
  return state === SetupTrackStates.queued || state === SetupTrackStates.running
}

function hasResult(state: SetupTrackState): boolean {
  return state === SetupTrackStates.completed || state === SetupTrackStates.partial
}

/** A row whose next step starts something: never run, cancelled, or failed. */
function needsStart(state: SetupTrackState): boolean {
  return state === SetupTrackStates.not_started || state === SetupTrackStates.cancelled || state === SetupTrackStates.failed
}

/**
 * Whether any Agent Readiness audit scan has finished. The read names only the
 * latest one: while a newer scan runs or after it fails, a first result that
 * AI Visibility does not own is still the earlier scan's.
 */
export function anyScanFinished(
  setupComplete: boolean,
  latestScanFinished: boolean,
  hasFirstResult: boolean,
  aiHasResult: boolean,
): boolean {
  return setupComplete || latestScanFinished || (hasFirstResult && !aiHasResult)
}

/**
 * What a local agent can do about Agent Readiness now. A first scan already
 * under way, or a viewer with no result to read, leaves nothing to offer. A
 * scan that scored no page has no issues to inspect, only a reason to find.
 */
export function auditWorkflow(
  canWrite: boolean,
  scanActive: boolean,
  scanHasResult: boolean,
  scanScoredNothing: boolean,
): LocalAgentWorkflows['audit'] {
  if (scanScoredNothing) return 'diagnose'
  if (scanHasResult) return 'inspect'
  return canWrite && !scanActive ? 'run' : null
}

/** What a local agent can do about AI Visibility now, by the same rule. */
export function visibilityWorkflow(
  canWrite: boolean,
  checkActive: boolean,
  aiHasResult: boolean,
  needsQueries: boolean,
): LocalAgentWorkflows['visibility'] {
  if (aiHasResult) return canWrite ? 'review-gaps' : 'summarize'
  if (!canWrite || checkActive) return null
  return needsQueries ? 'suggest-queries' : 'first-check'
}

/** True when this account can schedule at least one primary setup track in Settings. */
export function canScheduleInSetup(
  canWrite: boolean,
  visibilityManaged: boolean,
  scanManaged: boolean,
  isAdmin: boolean,
): boolean {
  return canWrite && (!visibilityManaged || !(scanManaged && !isAdmin))
}

/**
 * Which schedule kind the setup tracker preselects in Settings (`undefined`
 * opens the check): one that already repeats and this account may change, else
 * the one the finished track calls for. Never `site-audit` when that scan
 * schedule is managed and read-only for the current account.
 */
export function setupScheduleKind(
  scanHasResult: boolean,
  aiHasResult: boolean,
  scanScheduled: boolean,
  checkScheduled: boolean,
  visibilityManaged: boolean,
  scanManaged: boolean,
  isAdmin: boolean,
): 'site-audit' | undefined {
  if (scanManaged && !isAdmin) return undefined
  if (checkScheduled && !visibilityManaged) return undefined
  return scanScheduled || (scanHasResult && !aiHasResult) || visibilityManaged
    ? SchedulableRunKinds['site-audit']
    : undefined
}

/**
 * What a finished track says about repeating it: the schedule it has, on or
 * paused, or the offer of a weekly one. Nothing when the server does not report
 * schedules or the deployment runs this job on its own timing.
 */
export function repeatState(
  reported: boolean,
  managed: boolean,
  scheduled: boolean,
  enabled: boolean,
  canWrite: boolean,
  worthRepeating: boolean,
): 'on' | 'paused' | 'offer' | null {
  if (!reported || managed) return null
  if (scheduled) return enabled ? 'on' : 'paused'
  return canWrite && worthRepeating ? 'offer' : null
}

/**
 * What must change before a check's missing answers can come: whether another
 * model is all of it, and where. The connections hold the keys, endpoints and
 * daily limits; missing models are replaced where they were chosen, when one
 * place holds them all. An engine on hold that still answers comes last: only
 * once nothing else needs a repair. Null when nothing must change: each engine
 * that failed also answered and is not on hold, or no engine is to blame. Null
 * too while a fill adds them, since it settles what is still needed.
 */
function neededRepair(track: AiVisibilitySetupTrack): { model: boolean; place: EngineModelSource } | null {
  if (track.filling) return null
  const failed = track.failedEngines ?? []
  const broken = failed.filter(engine => !engineStillAnswers(engine))
  const engines = broken.length > 0 ? broken : failed.filter(engine => engine.heldUntil)
  // Canonry's own daily limit, or an old check's one line about an engine it does not name.
  const unnamed = track.error !== null && (isCanonryDailyLimit(track.error)
    || (track.failedEngines === null && classifyProviderErrorMessage(track.error) !== ProviderErrorCodes.UNKNOWN))
  if (engines.length === 0 && !unnamed) return null
  const model = !unnamed && engines.every(engine => engine.code === ProviderErrorCodes.MODEL_UNAVAILABLE)
  const [place, ...others] = new Set(engines.map(engine => engine.modelChosenIn))
  return { model, place: model && place && others.length === 0 ? place : EngineModelSources.connection }
}

/** The repair this account can make: a measurement plan is any writer's to edit, engines and their models an administrator's. */
export function repairOffer(canWrite: boolean, isAdmin: boolean, place: EngineModelSource | null): EngineModelSource | null {
  return canWrite && (isAdmin || place === EngineModelSources.plan) ? place : null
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
  const { onboardingSessionId: finishSession, emit: emitFinish } = useOnboardingTelemetry('platform')
  const setupQuery = useQuery({
    ...getApiV1ProjectsByNameSetupOptions({ client: heyClient, path: { name: projectName } }),
    retry: false,
    // Fast while a job runs; slowly while setup is unfinished, so work started
    // from the CLI or an agent shows up without a reload. A finished setup reads
    // again when the window regains focus, until a read that failed succeeds, and
    // while it names a command that completes a check from a terminal.
    refetchInterval: ({ state }) => {
      const { complete, tracks } = state.data ?? {}
      if (tracks && (isActive(tracks.agentReadiness.state) || isActive(tracks.aiVisibility.state) || tracks.aiVisibility.filling)) return 3_000
      return complete && !state.error && !tracks?.aiVisibility.fillable ? false : 15_000
    },
    refetchOnWindowFocus: 'always',
  })
  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    retry: false,
  })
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
  /** Setup read again after a schedule was saved here, and what it says repeats the track. Settings reads the project's schedules on its own. */
  const refreshSchedule = async (kind: 'answer-visibility' | 'site-audit') => {
    const [read] = await Promise.all([
      setupQuery.refetch(),
      queryClient.invalidateQueries({ queryKey: getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: projectName } }) }),
    ])
    if (!read.isSuccess) return undefined
    const { agentReadiness, aiVisibility } = read.data.tracks
    return (kind === SchedulableRunKinds['site-audit'] ? agentReadiness : aiVisibility).schedule
  }
  const reportRunStarted = useRunOutcomeTelemetry(projectName, setupQuery.data)
  useRunsListRefreshOnFinish(setupQuery.data)
  const loaded = setupQuery.data !== undefined
  useEffect(() => {
    if (loaded) headingRef.current?.focus({ preventScroll: true })
  }, [loaded])
  const setOpenTrack = (next: SetupTrackName | undefined) => {
    void navigate({ to: '/setup', search: prev => ({ ...prev, track: next }), replace: true })
  }
  const openAiPanel = (step: SetupPanelStep) => {
    // The address names the row next, which must not read as a link and replace the step asked for.
    deepLinkHandled.current = true
    setAiPanelStep(step)
    setOpenTrack('ai-visibility')
  }
  const closeAiPanel = () => {
    setAiPanelStep(null)
    setOpenTrack(undefined)
  }

  if (setupQuery.isPending) return <SetupTrackerSkeleton />
  const notFound = setupQuery.isError && extractApiErrorInfo(setupQuery.error).code === 'NOT_FOUND'
  // A read that fails later keeps the page, and any open step in it.
  if (notFound || !setupQuery.data) {
    return (
      <div className="page-container max-w-3xl">
        <h1 className="text-heading-24 text-heading">{firstRun ? 'Set up Canonry' : 'Project setup'}</h1>
        <div role="alert" className="mt-6 rounded-md border border-negative bg-negative-soft p-4">
          <p className="text-copy-14-strong text-heading">{notFound ? `No project named ${projectName}.` : 'Setup status could not be loaded.'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {notFound
              ? <Button asChild variant="secondary" size="sm"><Link to="/projects">View projects</Link></Button>
              : <Button type="button" variant="secondary" size="sm" onClick={() => { void setupQuery.refetch() }}>Retry</Button>}
          </div>
        </div>
      </div>
    )
  }

  const setup = setupQuery.data
  const retryRead = async () => {
    // The button goes with the notice, so focus returns to the heading.
    if ((await setupQuery.refetch()).isSuccess) headingRef.current?.focus({ preventScroll: true })
  }
  const project = projectQuery.data
  const brand = setup.project.displayName || setup.project.name
  const domain = normalizeProjectDomain(setup.project.canonicalDomain)
  const locale = project ? formatLocaleLabel(project.country, project.language) : null
  const scan = setup.tracks.agentReadiness
  const ai = setup.tracks.aiVisibility
  const checkStarting = pendingCheck !== null && ai.runId === pendingCheck.listedRunId && ai.runId !== pendingCheck.runId
  const aiPanelOpen = canWrite && aiPanelStep !== null && !isActive(ai.state)
  // A run stored without a finish time cannot date the first result; complete still means there is one.
  const hasFirstResult = setup.complete || setup.firstResultAt !== null
  const aiHasResult = setup.complete || ai.baselineRunId !== null || hasResult(ai.state)
  const scanHasResult = anyScanFinished(setup.complete, hasResult(scan.state), hasFirstResult, aiHasResult)
  const visibilityManaged = isDashboardManagedRunKind(SchedulableRunKinds['answer-visibility'])
  const scanManaged = isDashboardManagedRunKind(SchedulableRunKinds['site-audit'])
  const canSchedule = canScheduleInSetup(canWrite, visibilityManaged, scanManaged, isAdmin)
  const canSaveSchedule = canWriteFromNextSteps(canWrite, isEmbed(), isPublicDemo())
  const scheduleKind = setupScheduleKind(scanHasResult, aiHasResult, Boolean(scan.schedule), Boolean(ai.schedule), visibilityManaged, scanManaged, isAdmin)
  const reportFinishAction = (nextAction: OnboardingNextAction) => {
    if (!hasFirstResult) return
    emitFinish({
      flowVersion: ONBOARDING_FLOW_VERSION,
      onboardingSessionId: finishSession,
      event: 'onboarding.step_completed',
      step: 'finish',
      method: 'manual',
      nextAction,
    }, `onboarding.step_completed:finish:${nextAction}`)
  }
  /** What a track's row says about repeating it, if anything. */
  const weeklyRepeat = ({ schedule, managed, worthRepeating, ...row }: {
    kind: 'answer-visibility' | 'site-audit'
    /** What repeats this track now; undefined from a server that does not say. */
    schedule: SetupTrackSchedule | null | undefined
    /** The deployment runs this job on its own timing, which this account cannot change. */
    managed: boolean
    worthRepeating: boolean
    size: string
  }) => {
    const state = repeatState(schedule !== undefined, managed, Boolean(schedule), schedule?.enabled === true, canSaveSchedule, worthRepeating)
    return state === null ? null : (
      <WeeklyRepeat
        {...row}
        projectName={projectName}
        state={state}
        schedule={schedule ?? null}
        canWrite={canSaveSchedule}
        onChanged={() => refreshSchedule(row.kind)}
        onScheduled={() => reportFinishAction('set_schedule')}
      />
    )
  }
  // One primary per view: the open panel owns it; otherwise the first row, in
  // order, whose next step starts something.
  const primaryRow: SetupTrackName | null = aiPanelOpen || !canWrite
    ? null
    : needsStart(scan.state)
      ? 'agent-readiness'
      : needsStart(ai.state) && !checkStarting
        ? 'ai-visibility'
        : null

  return (
    <div className="page-container max-w-3xl">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 ref={headingRef} tabIndex={-1} className="text-heading-24 text-heading outline-none">{firstRun ? 'Set up Canonry' : 'Project setup'}</h1>
          <p className="mt-1 text-copy-14 text-secondary">{setup.complete ? 'Setup complete · ' : null}{brand} · {domain}</p>
        </div>
        <Button asChild variant={setup.complete ? 'default' : 'ghost'} className="shrink-0">
          <Link
            to="/projects/$projectName"
            params={{ projectName }}
            onClick={() => reportFinishAction('open_project')}
          >
            Open project
            {setup.complete ? null : <ArrowRight className="size-4" aria-hidden="true" />}
          </Link>
        </Button>
      </header>

      {setupQuery.isError ? (
        <div role="alert" className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-caution px-3 py-2">
          <p className="min-w-0 flex-1 basis-64 text-copy-14 text-primary">Setup status could not be refreshed, so this page may be out of date.</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => { void retryRead() }}>Retry</Button>
        </div>
      ) : null}

      <SetupTrackerList label="Setup progress">
        <SetupTrackerRow
          id="setup-website"
          title="Website"
          mark="done"
          summary={locale ? `${domain} · ${locale}` : domain}
          trailing={canWrite ? (
            <Link
              className="shrink-0 text-label-14 text-secondary underline underline-offset-4 hover:text-primary"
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
          brand={brand}
          track={scan}
          primary={primaryRow === 'agent-readiness'}
          canWrite={canWrite}
          onStarted={async (runId) => {
            reportRunStarted(runId, RunKinds['site-audit'])
            await refreshSetup()
          }}
          onCancelled={refreshSetup}
          onOpenResult={() => reportFinishAction('review_page_health')}
          repeat={weeklyRepeat({
            kind: SchedulableRunKinds['site-audit'],
            schedule: scan.schedule,
            managed: scanManaged && !isAdmin,
            // Without how much a weekly scan reads there is nothing to agree to.
            worthRepeating: scan.schedulePageLimit !== undefined && scanWorthRepeating(scan),
            size: weeklyScanSize(scan.schedulePageLimit ?? null),
          })}
        />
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
          onOpenResult={() => reportFinishAction('open_project')}
          repeat={weeklyRepeat({
            kind: SchedulableRunKinds['answer-visibility'],
            schedule: ai.schedule,
            managed: visibilityManaged,
            worthRepeating: checkWorthRepeating(ai),
            size: weeklyCheckSize(ai),
          })}
          managed={visibilityManaged}
          primary={primaryRow === 'ai-visibility'}
          canWrite={canWrite}
          isAdmin={isAdmin}
        />
      </SetupTrackerList>
      {/* Screen readers hear each track's state when it changes, never each progress tick. */}
      <p role="status" className="sr-only">{scanStatusLine(scan)}</p>
      <p role="status" className="sr-only">{checkStatusLine(ai, checkStarting ? SetupTrackStates.queued : ai.state)}</p>

      {hasFirstResult ? (
        <NextSteps
          projectName={projectName}
          onboardingSurface="platform"
          scheduleKind={scheduleKind}
          canWrite={canWrite}
          canSchedule={canSchedule}
          hasSchedule={Boolean(scheduleKind === SchedulableRunKinds['site-audit'] ? scan.schedule : ai.schedule)}
          inlineAgent={{
            // Only a finished scan carries a result, so a rescan under way never reads as one that scored nothing.
            audit: auditWorkflow(canWrite, isActive(scan.state), scanHasResult, scan.result?.pagesScored === 0),
            visibility: visibilityWorkflow(
              canWrite,
              isActive(ai.state) || checkStarting,
              aiHasResult,
              // An Advanced project takes its queries from the measurement plan, not this list.
              ai.mode !== 'advanced' && ai.queries.total === 0,
            ),
          }}
        />
      ) : null}
    </div>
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
    if (failure) setError(`The ${noun} could not be stopped. ${extractErrorMessage(failure.reason)}`)
    // Read setup either way: a job that could not be stopped may have just finished.
    await onCancelled()
  }
  if (!confirming) {
    // The row never lands focus here on its own: after a start, a stray Enter must not begin stopping the job.
    return <Button ref={askRef} type="button" variant="ghost" data-focus-skip onClick={() => toggle(true)}>Cancel {noun}</Button>
  }
  return (
    <div role="group" aria-label={`Stop the ${noun}`} className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
      <p className="text-copy-14 text-secondary">Stop the {noun}? {note}</p>
      {/* Stay focusable while stopping (aria-disabled), so focus never drops to the page. */}
      <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
        <Button ref={keepRef} type="button" variant="ghost" aria-disabled={cancel.isPending || undefined} onClick={() => { if (!cancel.isPending) toggle(false) }}>Keep running</Button>
        <Button type="button" variant="secondary" aria-disabled={cancel.isPending || undefined} onClick={() => { void stop() }}>
          {cancel.isPending ? 'Stopping…' : `Stop ${noun}`}
        </Button>
      </div>
      {error ? <p role="alert" className="w-full text-right text-copy-14 text-negative">{error}</p> : null}
    </div>
  )
}

/** How much one weekly scan reads: up to the page budget saved with the project, null for the full site. */
function weeklyScanSize(maxPages: number | null): string {
  return `Scans ${maxPages === null ? 'the' : 'up to'} ${formatSiteAuditPageBudget(maxPages)} each week. No AI engine needed.`
}

/** What one weekly check asks, and whose account it uses. A measurement plan's own size is known here only by what the last check saved. */
function weeklyCheckSize(track: AiVisibilitySetupTrack): string {
  const engines = plural(track.engines.length, 'engine', 'engines')
  const asks = track.mode === 'advanced'
    ? `Runs your measurement plan on ${engines} each week (${plural(track.result?.answers ?? 0, 'answer', 'answers')} last time)`
    : `Asks ${engines} your ${plural(track.queries.total, 'query', 'queries')} each week`
  return `${asks}${track.engines.some(connectionUsesProviderAccount) ? ', using your provider account' : ''}.`
}

/**
 * Below a finished track's result: one button that repeats it every week, with
 * the size of each run said first. Once a schedule exists, its timing and where
 * to change it, whatever the latest run came to. Nothing repeats until someone
 * presses the button.
 */
function WeeklyRepeat({ projectName, kind, state, schedule, canWrite, size, onChanged, onScheduled }: {
  projectName: string
  kind: 'answer-visibility' | 'site-audit'
  state: NonNullable<ReturnType<typeof repeatState>>
  schedule: SetupTrackSchedule | null
  canWrite: boolean
  size: string
  /** Reads setup again, so the row shows the schedule the server holds: null when there is none, undefined when it could not be read. */
  onChanged: () => Promise<SetupTrackSchedule | null | undefined>
  onScheduled: () => void
}) {
  const save = useMutation({ ...putApiV1ProjectsByNameScheduleMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isScan = kind === SchedulableRunKinds['site-audit']
  const noun = isScan ? 'scan' : 'check'
  // The schedule takes the pressed button's place, so focus and what a screen reader hears go with it.
  const timingRef = useRef<HTMLDivElement>(null)
  const moveFocus = useRef(false)
  useEffect(() => {
    if (!moveFocus.current || !timingRef.current) return
    moveFocus.current = false
    if (document.activeElement === null || document.activeElement === document.body) timingRef.current.focus()
  }, [state])

  const repeatWeekly = async () => {
    if (saving) return
    setSaving(true)
    setError(null)
    const timezone = timeZoneOrUtc(Intl.DateTimeFormat().resolvedOptions().timeZone)
    let conflict = false
    try {
      await save.mutateAsync({
        path: { name: projectName },
        body: {
          kind,
          recurrence: weeklyRecurrenceFrom(new Date(), timezone),
          timezone,
          enabled: true,
          providers: [],
          // The first scan here checks links; a repeat that did not would read as links nobody checked.
          ...(isScan ? { siteAudit: { checkDeadLinks: true } } : {}),
          // Create only: a schedule someone else made first is shown, never replaced.
          expectedUpdatedAt: null,
        },
      })
      onScheduled()
    } catch (caught) {
      conflict = extractApiErrorInfo(caught).code === 'SCHEDULE_VERSION_CONFLICT'
      if (!conflict) {
        setError(`The weekly ${noun} could not be turned on. ${extractErrorMessage(caught)}`)
        setSaving(false)
        return
      }
    }
    moveFocus.current = true
    if (await onChanged() === null) {
      // Nothing took the button's place, so focus stays on it.
      moveFocus.current = false
      if (conflict) setError('Another schedule was saved first and has since been removed. Try again.')
    }
    setSaving(false)
  }

  if (state === 'offer' || !schedule) {
    return (
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 first:mt-0">
        <p className="min-w-0 flex-1 basis-64 text-copy-14 text-secondary">{size}</p>
        <Button type="button" variant="secondary" className="max-sm:w-full" aria-disabled={saving || undefined} onClick={() => { void repeatWeekly() }}>
          {saving ? 'Saving…' : isScan ? 'Scan every week' : 'Check every week'}
        </Button>
        {error ? <p role="alert" className="w-full text-copy-14 text-negative">{error}</p> : null}
      </div>
    )
  }
  const next = schedule.nextRunAt ? formatZonedTimestamp(schedule.nextRunAt, schedule.timezone) : null
  return (
    <div className="mt-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 first:mt-0">
      <div ref={timingRef} tabIndex={-1} className="min-w-0 flex-1 basis-64 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 focus-visible:ring-offset-2 focus-visible:ring-offset-bg">
        <p className="text-copy-14 text-primary">{state === 'on' ? 'Repeats' : 'Paused'} · {scheduleTimingLabel(schedule)}</p>
        {next ? (
          <p className="mt-1 text-copy-13 text-secondary">
            Next {noun}: {next}.
            {/* Canonry starts a missed run once it is back. A server someone else runs is theirs to keep up. */}
            {isLoopbackHostname(window.location.hostname) ? ` If Canonry is stopped, the ${noun} waits for it.` : null}
          </p>
        ) : null}
      </div>
      {canWrite ? (
        <Link
          className="shrink-0 text-label-14 text-secondary underline underline-offset-4 hover:text-primary"
          to="/projects/$projectName/settings"
          params={{ projectName }}
          search={{ scheduleKind: kind }}
          hash="scheduled-runs"
        >
          Change<span className="sr-only">{` ${noun} schedule`}</span>
        </Link>
      ) : null}
    </div>
  )
}

function SetupTrackerSkeleton() {
  return (
    <div className="page-container max-w-3xl" aria-busy="true">
      <div className="skeleton-text h-6 w-40" />
      <div className="skeleton-text-sm mt-2 w-56" />
      <div className="material-base mt-6 space-y-6 p-5">
        {[1, 2, 3].map(row => (
          <div key={row} className="flex items-center justify-between gap-4">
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
  brand,
  track,
  primary,
  canWrite,
  onStarted,
  onCancelled,
  onOpenResult,
  repeat,
}: {
  projectName: string
  projectId: string | null
  brand: string
  track: AgentReadinessSetupTrack
  primary: boolean
  canWrite: boolean
  onStarted: (runId: string) => Promise<void>
  onCancelled: () => Promise<unknown>
  onOpenResult: () => void
  /** What the row says about repeating the scan, null for nothing. */
  repeat: ReactNode
}) {
  const siteAudit = useTriggerSiteAudit()
  const { onboardingSessionId, emit } = useOnboardingTelemetry('platform')
  const [startError, setStartError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const state = track.state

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
        body: { checkDeadLinks: true, maxPages: SITE_AUDIT_ONBOARDING_PAGE_LIMIT, sites: [] },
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
      variant={primary ? 'default' : 'secondary'}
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
      summary = (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {state === SetupTrackStates.cancelled ? 'The last scan was cancelled. ' : null}
          Reads up to {SITE_AUDIT_ONBOARDING_PAGE_LIMIT} public pages. No AI engine needed.
          <InfoTooltip text={CRAWL_CONSENT_HELP} />
        </span>
      )
      body = repeat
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
      body = (
        <>
          {result ? (
            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-heading-20 tabular-nums text-heading">{result.score === null ? '–' : Math.round(result.score)}</span>
              <span className="text-label-14 text-secondary">
                {result.score === null ? 'Score unavailable' : state === SetupTrackStates.partial ? 'of 100 so far' : 'of 100'}
                {' · '}{plural(result.pagesScored, 'page scored', 'pages scored')}
              </span>
            </p>
          ) : <p className="text-copy-14 text-secondary">The scan finished.</p>}
          {repeat}
        </>
      )
      action = (
        <Button asChild variant="ghost">
          <Link
            to="/projects/$projectName/agent-readiness"
            params={{ projectName }}
            search={{ siteHealthRunId: track.runId ?? undefined }}
            onClick={onOpenResult}
          >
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
      body = repeat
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
      return { line: `${purpose} Needs an AI engine.`, action: 'Connect an AI engine', step: 'engine' }
    case AiVisibilitySetupBlockers.no_queries:
      return { line: `${purpose} Add queries to check.`, action: 'Add queries', step: 'queries' }
    case AiVisibilitySetupBlockers.plan_unpublished:
      return { line: `Publish the measurement plan before the ${first ? 'first' : 'next'} check.`, action: 'Open measurement plan', step: 'plan' }
    case AiVisibilitySetupBlockers.engines_failing:
      return { line: `${purpose} The AI engine connection needs attention.`, action: 'Repair connection', step: 'engine' }
    case null: {
      const engines = track.engines.length
      return {
        line: `Asks ${plural(engines, 'engine', 'engines')} your ${plural(track.queries.total, 'query', 'queries')}.`,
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
  onOpenResult,
  repeat,
  managed,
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
  onOpenResult: () => void
  /** What the row says about repeating the check, null for nothing. */
  repeat: ReactNode
  /** The deployment starts the checks, so nobody is offered or told to run one. */
  managed: boolean
  /** A check queued here that the setup read does not list yet. */
  starting: boolean
  primary: boolean
  canWrite: boolean
  isAdmin: boolean
}) {
  const state = starting ? SetupTrackStates.queued : track.state
  const variant = primary ? 'default' : 'secondary'
  const repair = neededRepair(track)
  if (panelStep !== null) {
    return (
      <SetupTrackerRow id="setup-ai-visibility" title="AI Visibility" mark={setupRowMark(state)} trailing={<SetupTrackBadge state={state} />} childrenManageFocus>
        <AiVisibilitySetupPanel
          projectName={projectName}
          initialStep={panelStep}
          // The project's own engines are listed beside the check.
          replaceModels={repair?.place === EngineModelSources.project}
          hasBaseline={track.baselineRunId !== null}
          onClose={onClosePanel}
          onLaunched={onLaunched}
        />
      </SetupTrackerRow>
    )
  }

  const failed = state === SetupTrackStates.failed
  const failedEngines = track.failedEngines ?? []
  // A failed check's one line repeats what its engines say; a partial one's names only what no engine is to blame for.
  const reason = failed && failedEngines.length > 0 ? null : track.error
  const retry = canWrite && !managed ? missingAnswersRetry(track) : 'none'
  const offer = repairOffer(canWrite, isAdmin, repair?.place ?? null)
  // Engine by engine: what to do first, the engine's own words one step away.
  const failure = failedEngines.length > 0 || reason ? (
    <div className="space-y-2">
      {failedEngines.map((engine) => {
        const name = providerDisplayName(engine.provider)
        // The account belongs to the connection: a routed model's credit is OpenRouter's. Answers being added now may settle what to do.
        const remedy = track.filling ? null : providerFailureRemedy(engine, providerDisplayName(providerConnectionName(engine.provider)), retry)
        const hold = track.filling ? null : engineHoldNote(engine, retry, formatSweepInstant)
        // Only the engine's message says what went wrong, which model and why, or which requests it refused.
        const showMessageOpen = engine.code === ProviderErrorCodes.UNKNOWN || engine.code === ProviderErrorCodes.MODEL_UNAVAILABLE
          || (engine.code === ProviderErrorCodes.PROVIDER_AUTH && engineStillAnswers(engine))
        return (
          <div key={engine.provider} className="rounded-md border border-caution px-3 py-2">
            {remedy
              ? <p className="text-copy-14 text-primary">{remedy}</p>
              : <p className="break-words text-copy-14 text-primary">{name}: {engine.message}</p>}
            {hold ? <p className="mt-1 text-copy-14 text-secondary">{hold}</p> : null}
            {remedy ? (
              <details open={showMessageOpen || undefined} className="mt-1">
                <summary className="cursor-pointer text-label-13 text-secondary">Engine message</summary>
                <p className="mt-1 break-words text-copy-13 text-secondary">{name}: {engine.message}</p>
              </details>
            ) : null}
          </div>
        )
      })}
      {reason ? <p className="break-words rounded-md border border-caution px-3 py-2 text-copy-14 text-primary">{reason}</p> : null}
      {retry === 'fill' && track.runId ? (
        <p className="text-copy-14 text-secondary">
          Fill in the missing answers from a terminal: <code className="break-all text-copy-13-mono text-heading">{`cnry run fill ${track.runId}`}</code>
        </p>
      ) : null}
      {track.filling ? <p className="text-copy-14 text-secondary">The missing answers are being added now.</p> : null}
      {repair && offer === null ? (
        <p className="text-copy-14 text-secondary">Ask an administrator to {repair.model ? 'choose another model' : 'check the AI engine settings'}.</p>
      ) : null}
    </div>
  ) : null
  const again = canWrite && !managed && newCheckHelps(track)
  const repairActions = offer || again ? (
    <>
      {offer === EngineModelSources.plan
        ? <Button asChild variant="outline"><Link to="/projects/$projectName/portfolio" params={{ projectName }}>Open measurement plan</Link></Button>
        : offer
          ? <Button type="button" variant="outline" onClick={() => onOpenPanel(offer === EngineModelSources.project ? 'first-check' : 'engine')}>Change AI engines</Button>
          : null}
      {again ? <Button type="button" variant={variant} onClick={() => onOpenPanel(panelStepFor(track.blockedBy) ?? 'first-check')}>Run check again</Button> : null}
    </>
  ) : null

  let summary: ReactNode = null
  let body: ReactNode = null
  let action: ReactNode = null
  switch (state) {
    case SetupTrackStates.not_started:
    case SetupTrackStates.cancelled: {
      const next = aiVisibilityNextStep(track, brand, domain)
      summary = state === SetupTrackStates.cancelled ? `The last check was cancelled. ${next.line}` : next.line
      body = repeat
      if (canWrite) {
        const step = next.step
        action = step === 'plan'
          ? <Button asChild variant={variant}><Link to="/projects/$projectName/portfolio" params={{ projectName }}>{next.action}</Link></Button>
          : <Button type="button" variant={variant} onClick={() => onOpenPanel(step)}>{next.action}</Button>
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
      action = canWrite && !starting && track.runId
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
      body = result || failure ? (
        <>
          {result ? (
            <>
              <FirstResultTable
                byClass={result.queryCountsByClass}
                pooled={result.queryCounts}
                caption={isBaseline ? undefined : 'Latest AI Visibility check by query class'}
              />
              {isBaseline ? <p className="mt-3 text-copy-13 text-secondary">Later checks are compared with this baseline.</p> : null}
              {track.runId ? <ExampleAnswer runId={track.runId} projectName={projectName} /> : null}
            </>
          ) : null}
          {failure ? <div className="mt-4">{failure}</div> : null}
          {repeat}
        </>
      ) : repeat
      action = (
        <>
          {repairActions}
          <Button asChild variant="ghost">
            <Link to="/projects/$projectName" params={{ projectName }} onClick={onOpenResult}>
              Open AI Visibility
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
        </>
      )
      break
    }
    case SetupTrackStates.failed: {
      summary = track.baselineRunId === null ? 'The check did not finish. No baseline was saved.' : 'The check did not finish. Earlier results are unchanged.'
      body = failure && repeat ? <>{failure}{repeat}</> : failure ?? repeat
      action = repairActions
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

/** One saved answer from the check the row shows, read only when the operator opens it. */
function ExampleAnswer({ runId, projectName }: { runId: string; projectName: string }) {
  const [open, setOpen] = useState(false)
  const run = useQuery({
    ...getApiV1RunsByIdOptions({ client: heyClient, path: { id: runId } }),
    enabled: open,
  })
  const queries = useQuery({
    ...getApiV1ProjectsByNameQueriesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: open,
  })
  const featured = run.data
    ? featuredSetupAnswer(run.data.snapshots ?? [], queryId => queries.data?.find(query => query.id === queryId)?.queryClass)
    : undefined
  return (
    <details className="mt-3" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 text-label-14 text-link">Example answer</summary>
      <div className="mt-3 border-t border-default pt-4">
        {run.isPending
          ? <p role="status" className="text-copy-14 text-secondary">Loading the answer…</p>
          : run.isError
            ? <p role="alert" className="text-copy-14 text-negative">The answer could not be loaded.</p>
            : featured
              ? <FeaturedAnswer answer={featured} />
              : <p className="text-copy-14 text-secondary">This check saved no answer text.</p>}
      </div>
    </details>
  )
}
